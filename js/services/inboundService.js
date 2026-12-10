/**
 * inboundService.js — 入库链路业务命令
 * 采购订单 → ASN → 入库预检 → 质检 → 上架
 */

import { registerCommand, db } from '../data/datastore.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { docNo } from '../core/idGen.js?v=1.0.17';
import { THRESHOLDS } from '../core/config.js?v=1.0.17';
import { dateStr, nowBiz } from '../core/format.js?v=1.0.17';
import { assertTransition } from './stateMachine.js?v=1.0.17';
import * as inv from './inventoryService.js?v=1.0.17';
import * as excel from './exceptionService.js?v=1.0.17';
import * as serial from './serialService.js?v=1.0.17';
import { log, logStatus } from './auditService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';

const nowIso = () => new Date().toISOString();

/* ============================ 采购订单 ============================ */

registerCommand('inbound.createPo', async (payload, tx) => {
  const operator = operatorName();
  const poNo = await docNo(tx, 'PO');
  const supplier = await tx.get('supplier', payload.supplier_code);
  if (!supplier) throw new BizError(ERR.NOT_FOUND, `供应商 ${payload.supplier_code} 不存在`);

  const lines = (payload.lines || []).filter(l => l.sku_code && num(l.order_qty) > 0);
  if (!lines.length) throw new BizError(ERR.VALIDATION, '至少需要一行有效明细（SKU + 数量）');

  let totalQty = 0;
  let amount = 0;
  const lineRows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    const sku = await tx.get('sku', l.sku_code);
    if (!sku) throw new BizError(ERR.NOT_FOUND, `SKU ${l.sku_code} 不存在`);
    totalQty += num(l.order_qty);
    const cost = num(l.unit_cost) || num(sku.unit_cost);
    amount += cost * num(l.order_qty);
    lineRows.push({
      po_no: poNo,
      line_no: i + 1,
      sku_code: l.sku_code,
      sku_name: sku.sku_name,
      batch_no: l.batch_no || '',
      order_qty: num(l.order_qty),
      received_qty: 0,
      putaway_qty: 0,
      unit_cost: cost,
      expected_date: l.expected_date || payload.expected_arrival_date || '',
      remark: l.remark || '',
    });
  }

  const release = payload.release !== false;
  const po = {
    po_no: poNo,
    supplier_code: supplier.supplier_code,
    supplier_name: supplier.supplier_name,
    order_date: payload.order_date || dateStr(new Date()),
    expected_arrival_date: payload.expected_arrival_date || '',
    line_count: lineRows.length,
    total_qty: totalQty,
    received_qty: 0,
    putaway_qty: 0,
    amount: Number(amount.toFixed(2)),
    status: release ? 'RELEASED' : 'DRAFT',
    buyer: payload.buyer || operator,
    remark: payload.remark || '',
    created_by: operator,
    created_at: nowIso(),
  };

  await tx.put('purchase_order', po);
  for (const l of lineRows) await tx.put('purchase_order_line', l);
  await logStatus(tx, { docType: 'PO', docNo: poNo, from: '', to: po.status, action: release ? '创建并下达' : '创建草稿' });
  await log(tx, { module: '入库管理', action: '创建采购订单', tableName: 'purchase_order', rowKey: poNo, after: po });

  return { po, events: [['doc:changed', { docType: 'PO', docNo: poNo }]] };
});

registerCommand('inbound.releasePo', async ({ poNo: poNoVal }, tx) => {
  const po = await tx.get('purchase_order', poNoVal);
  if (!po) throw new BizError(ERR.NOT_FOUND, '采购订单不存在');
  const to = assertTransition('PO', po.status, 'RELEASE');
  const next = { ...po, status: to };
  await tx.put('purchase_order', next);
  await logStatus(tx, { docType: 'PO', docNo: po.po_no, from: po.status, to, action: '下达' });
  return { po: next, events: [['doc:changed', { docType: 'PO', docNo: po.po_no }]] };
});

/* ============================ ASN ============================ */

async function pickStagingLocation(tx) {
  const locs = await tx.getByIndex('location', 'loc_type', 'STAGING');
  const sorted = locs.filter(l => l.status === 'AVAILABLE').sort((a, b) => a.location_code.localeCompare(b.location_code));
  for (const l of sorted) {
    const occ = await inv.locationOccupancy(tx, l.location_code);
    if (occ < num(l.capacity_qty)) return l.location_code;
  }
  return sorted[0] ? sorted[0].location_code : null;
}

registerCommand('inbound.createAsn', async (payload, tx) => {
  const operator = operatorName();
  const po = await tx.get('purchase_order', payload.po_no);
  if (!po) throw new BizError(ERR.NOT_FOUND, '采购订单不存在');
  if (!['RELEASED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
    throw new BizError(ERR.VALIDATION, `采购订单当前状态为 ${po.status}，只有待到货/部分到货才能预约到货`);
  }

  const poLines = await tx.getByIndex('purchase_order_line', 'po_no', po.po_no);
  const asnNo = await docNo(tx, 'ASN');
  const asnLines = [];
  let totalQty = 0;
  let carton = 0;

  for (const pl of poLines) {
    const remain = num(pl.order_qty) - num(pl.received_qty);
    if (remain <= 0) continue;
    const sku = await tx.get('sku', pl.sku_code);
    const qty = num(payload.qty_map && payload.qty_map[pl.sku_code]) || remain;
    const useQty = Math.min(qty, remain);
    if (useQty <= 0) continue;
    totalQty += useQty;
    carton += Math.ceil(useQty / Math.max(1, num(sku?.pack_qty) || 1));
    asnLines.push({
      asn_no: asnNo,
      line_no: asnLines.length + 1,
      po_line_no: pl.line_no,
      sku_code: pl.sku_code,
      sku_name: pl.sku_name,
      batch_no: payload.batch_map?.[pl.sku_code] || pl.batch_no || `B${dateStr(payload.expected_arrival_at || new Date()).replace(/-/g, '')}${String(pl.line_no).padStart(2, '0')}`,
      expected_qty: useQty,
      carton_qty: Math.ceil(useQty / Math.max(1, num(sku?.pack_qty) || 1)),
      unit_cost: num(pl.unit_cost),
    });
  }

  if (!asnLines.length) throw new BizError(ERR.VALIDATION, '该采购订单已全部到货，无法再预约');

  const asn = {
    asn_no: asnNo,
    po_no: po.po_no,
    supplier_code: po.supplier_code,
    supplier_name: po.supplier_name,
    expected_arrival_at: payload.expected_arrival_at || `${dateStr(new Date())} 10:00`,
    dock_no: payload.dock_no || '',
    staging_location: '',
    carrier_code: payload.carrier_code || '',
    driver: payload.driver || '',
    plate_no: payload.plate_no || '',
    carton_qty: carton,
    line_count: asnLines.length,
    total_qty: totalQty,
    received_qty: 0,
    status: 'DRAFT',
    remark: payload.remark || '',
    created_by: operator,
    created_at: nowIso(),
  };

  await tx.put('asn', asn);
  for (const l of asnLines) await tx.put('asn_line', l);

  let finalAsn = asn;
  if (payload.submit !== false) {
    const staging = await pickStagingLocation(tx);
    const to = assertTransition('ASN', 'DRAFT', 'SUBMIT');
    finalAsn = { ...asn, status: to, staging_location: staging || '' };
    await tx.put('asn', finalAsn);
    await logStatus(tx, { docType: 'ASN', docNo: asnNo, from: 'DRAFT', to, action: '提交预约（预分配暂存位）' });
  }
  await log(tx, { module: '入库管理', action: '创建 ASN 预约单', tableName: 'asn', rowKey: asnNo, after: finalAsn });

  return { asn: finalAsn, events: [['doc:changed', { docType: 'ASN', docNo: asnNo }]] };
});

/* ============================ 入库预检 ============================ */

registerCommand('inbound.arrive', async (payload, tx) => {
  const operator = operatorName();
  const asn = await tx.get('asn', payload.asn_no);
  if (!asn) throw new BizError(ERR.NOT_FOUND, 'ASN 预约单不存在');
  if (asn.status !== 'SUBMITTED') {
    throw new BizError(ERR.VALIDATION, `ASN 当前状态不允许入库预检（${asn.status}）`);
  }

  const asnLines = await tx.getByIndex('asn_line', 'asn_no', asn.asn_no);
  const inputMap = new Map((payload.lines || []).map(l => [num(l.line_no), l]));
  const staging = asn.staging_location || await pickStagingLocation(tx);
  if (!staging) throw new BizError(ERR.VALIDATION, '收货区没有可用暂存库位');

  const receiptNo = await docNo(tx, 'RECEIPT');
  // 业务时间统一用本地时间字符串，避免 UTC 与本地混用导致看板显示差 8 小时
  const arriveAt = payload.arrive_at || nowBiz();

  let expectedQty = 0;
  let actualQty = 0;
  const receiptLines = [];

  for (const al of asnLines) {
    const inp = inputMap.get(num(al.line_no)) || {};
    const actual = inp.actual_qty === undefined ? num(al.expected_qty) : num(inp.actual_qty);
    expectedQty += num(al.expected_qty);
    actualQty += actual;
    const diff = actual - num(al.expected_qty);
    receiptLines.push({
      receipt_no: receiptNo,
      line_no: al.line_no,
      asn_line_no: al.line_no,
      sku_code: al.sku_code,
      sku_name: al.sku_name,
      batch_no: al.batch_no,
      expected_qty: num(al.expected_qty),
      actual_qty: actual,
      diff_qty: diff,
      diff_rate: num(al.expected_qty) ? Number(Math.abs(diff / num(al.expected_qty)).toFixed(4)) : 0,
      qc_result: '',
      qc_qty_ok: 0,
      qc_qty_ng: 0,
      qc_reason: '',
      qc_at: '',
      inspector: '',
      staging_location: staging,
      serial_collected: 0,
      status: 'CREATED',
      remark: '',
    });
  }

  const diffQty = actualQty - expectedQty;
  const diffRate = expectedQty ? Math.abs(diffQty) / expectedQty : 0;

  const receipt = {
    receipt_no: receiptNo,
    asn_no: asn.asn_no,
    po_no: asn.po_no,
    supplier_code: asn.supplier_code,
    supplier_name: asn.supplier_name,
    arrive_at: arriveAt,
    receipt_type: 'NORMAL',
    line_count: receiptLines.length,
    expected_qty: expectedQty,
    actual_qty: actualQty,
    diff_qty: diffQty,
    diff_rate: Number(diffRate.toFixed(4)),
    qc_status: '',
    qc_done_at: '',
    staging_location: staging,
    status: 'CREATED',
    suspended_reason: '',
    operator,
    created_at: nowIso(),
  };

  await tx.put('receipt', receipt);
  for (const l of receiptLines) await tx.put('receipt_line', l);

  // 货进暂存位（不增加可分配库存，仅增加在库）
  await inv.receiveToStaging(tx, { receipt, lines: receiptLines, operator });

  // ASN → ARRIVED
  const asnTo = assertTransition('ASN', 'SUBMITTED', 'ARRIVE');
  let nextAsn = { ...asn, status: asnTo, received_qty: num(asn.received_qty) + actualQty, staging_location: staging };
  await tx.put('asn', nextAsn);
  await logStatus(tx, { docType: 'ASN', docNo: asn.asn_no, from: asn.status, to: asnTo, action: '入库预检' });

  // 采购订单已到货数量
  const po = await tx.get('purchase_order', asn.po_no);
  if (po) {
    const nextReceived = num(po.received_qty) + actualQty;
    const allReceived = nextReceived >= num(po.total_qty);
    const poTo = allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
    await tx.put('purchase_order', { ...po, received_qty: nextReceived, status: poTo });
    await logStatus(tx, { docType: 'PO', docNo: po.po_no, from: po.status, to: poTo, action: '入库预检回写' });
    // 行级回写
    const poLines = await tx.getByIndex('purchase_order_line', 'po_no', po.po_no);
    for (const pl of poLines) {
      const rl = receiptLines.find(r => r.sku_code === pl.sku_code && num(r.asn_line_no) === num(pl.line_no));
      if (rl) await tx.put('purchase_order_line', { ...pl, received_qty: num(pl.received_qty) + num(rl.actual_qty) });
    }
  }

  // 差异校验（超过阈值 → 自动异常 + 挂起）
  const threshold = THRESHOLDS.inboundDiffRate;
  const exceptions = [];
  for (const rl of receiptLines) {
    if (rl.diff_rate > threshold && rl.diff_qty !== 0) {
      const t = await excel.raise(tx, {
        excType: 'INBOUND_DIFF',
        docType: 'RECEIPT',
        docNo: receiptNo,
        docLineNo: rl.line_no,
        skuCode: rl.sku_code,
        batchNo: rl.batch_no,
        locationCode: staging,
        expectQty: rl.expected_qty,
        actualQty: rl.actual_qty,
        description: `${rl.sku_name} 实到与预约差异 ${(rl.diff_rate * 100).toFixed(1)}%（阈值 ${(threshold * 100).toFixed(0)}%）：应到 ${rl.expected_qty}，实到 ${rl.actual_qty}`,
        source: 'AUTO',
      });
      exceptions.push(t);
    }
  }

  if (exceptions.length) {
    const susTo = assertTransition('RECEIPT', 'CREATED', 'SUSPEND');
    await tx.put('receipt', {
      ...receipt,
      status: susTo,
      suspended_reason: `${exceptions.length} 行到货差异超阈值，已生成异常工单：${exceptions.map(e => e.exception_no).join('、')}`,
    });
    const asnHold = assertTransition('ASN', 'ARRIVED', 'HOLD');
    await tx.put('asn', { ...nextAsn, status: asnHold });
    await logStatus(tx, { docType: 'ASN', docNo: asn.asn_no, from: 'ARRIVED', to: asnHold, action: '差异超阈值挂起' });
    nextAsn = { ...nextAsn, status: asnHold };
  } else {
    const qcTo = assertTransition('RECEIPT', 'CREATED', 'START_QC');
    await tx.put('receipt', { ...receipt, status: qcTo });
    await logStatus(tx, { docType: 'RECEIPT', docNo: receiptNo, from: 'CREATED', to: qcTo, action: '到货完成进入质检' });
    const asnRecv = assertTransition('ASN', 'ARRIVED', 'START_RECEIVE');
    await tx.put('asn', { ...nextAsn, status: asnRecv });
    nextAsn = { ...nextAsn, status: asnRecv };
  }

  await log(tx, { module: '入库管理', action: '入库预检', tableName: 'receipt', rowKey: receiptNo, after: receipt });

  return {
    receiptNo,
    diffRate,
    exceptionCount: exceptions.length,
    exceptions: exceptions.map(e => e.exception_no),
    events: [
      ['doc:changed', { docType: 'RECEIPT', docNo: receiptNo }],
      ['doc:changed', { docType: 'ASN', docNo: asn.asn_no }],
      ['inventory:changed', { reason: 'receive' }],
      ...(exceptions.length ? [['doc:changed', { docType: 'EXCEPTION' }]] : []),
    ],
  };
});

/* ============================ 质检 ============================ */

registerCommand('inbound.qc', async (payload, tx) => {
  const operator = operatorName();
  const receipt = await tx.get('receipt', payload.receipt_no);
  if (!receipt) throw new BizError(ERR.NOT_FOUND, '收货单不存在');
  if (!['IN_QC', 'CREATED'].includes(receipt.status)) {
    throw new BizError(ERR.VALIDATION, `收货单当前状态为 ${receipt.status}，不能进行质检`);
  }
  if (receipt.status === 'IN_QC') {
    await excel.assertNoOpen(tx, 'RECEIPT', receipt.receipt_no, '进入质检');
  }

  const lines = await tx.getByIndex('receipt_line', 'receipt_no', receipt.receipt_no);
  const inputMap = new Map((payload.lines || []).map(l => [num(l.line_no), l]));

  const updated = [];
  let ngTotal = 0;
  for (const l of lines) {
    const inp = inputMap.get(num(l.line_no));
    const ok = inp ? num(inp.qc_qty_ok) : num(l.actual_qty);
    const ng = inp ? num(inp.qc_qty_ng) : 0;
    if (ok + ng !== num(l.actual_qty)) {
      throw new BizError(ERR.VALIDATION, `${l.sku_name} 质检数量不匹配：合格 ${ok} + 不合格 ${ng} ≠ 实到 ${l.actual_qty}`);
    }
    ngTotal += ng;
    updated.push({
      ...l,
      qc_qty_ok: ok,
      qc_qty_ng: ng,
      qc_result: ng === 0 ? 'PASS' : (ok === 0 ? 'REJECT' : 'PARTIAL'),
      qc_reason: inp?.qc_reason || '',
      qc_at: nowIso(),
      inspector: inp?.inspector || operator,
      status: 'QC_DONE',
    });
  }

  // 序列号采集（可选）
  const snErrors = [];
  for (const l of updated) {
    const inp = inputMap.get(num(l.line_no));
    const sns = (inp && inp.sns) || [];
    if (sns.length) {
      const sku = await tx.get('sku', l.sku_code);
      const bad = sns.filter(s => !serial.checkImei(s).ok);
      if (bad.length) {
        snErrors.push(`${l.sku_name}：${bad.length} 个 IMEI 校验不通过（示例 ${bad[0]}）`);
      }
      const { created } = await serial.registerSerials(tx, {
        sns: sns.filter(s => serial.checkImei(s).ok),
        sku: l.sku_code, skuName: l.sku_name, category: sku?.category,
        batch: l.batch_no, location: l.staging_location,
        poNo: receipt.po_no, asnNo: receipt.asn_no, receiptNo: receipt.receipt_no,
        stockStatus: 'GOOD', operator,
      });
      l.serial_collected = created.length;
    }
  }

  // 质检库存动作
  await inv.applyQc(tx, { receipt, lines: updated, operator });

  for (const l of updated) {
    await tx.put('receipt_line', l);
    if (num(l.qc_qty_ng) > 0) {
      await excel.raise(tx, {
        excType: 'QC_NG',
        docType: 'RECEIPT',
        docNo: receipt.receipt_no,
        docLineNo: l.line_no,
        skuCode: l.sku_code,
        batchNo: l.batch_no,
        locationCode: l.staging_location,
        expectQty: num(l.actual_qty),
        actualQty: num(l.qc_qty_ok),
        description: `${l.sku_name} 质检不合格 ${l.qc_qty_ng} 件（${l.qc_reason || '未填写原因'}），已转不良品`,
        source: 'AUTO',
      });
    }
  }

  const qcTo = assertTransition('RECEIPT', receipt.status, 'QC_DONE');
  let nextReceipt = { ...receipt, status: qcTo, qc_status: ngTotal ? 'PARTIAL' : 'PASS', qc_done_at: nowIso() };
  await tx.put('receipt', nextReceipt);
  await logStatus(tx, { docType: 'RECEIPT', docNo: receipt.receipt_no, from: receipt.status, to: qcTo, action: '质检完成' });

  // 自动生成上架任务
  const putawayNo = await docNo(tx, 'PUTAWAY');
  const putawayLines = [];
  const reserved = new Map(); // 本次任务内已占用的库位数量，避免多行抢同一库位
  let seq = 1;
  for (const l of updated) {
    if (num(l.qc_qty_ok) <= 0) continue;
    const sku = await tx.get('sku', l.sku_code);
    const suggest = await suggestStorageLocation(tx, l.sku_code, sku?.category, num(l.qc_qty_ok), reserved);
    putawayLines.push({
      putaway_no: putawayNo,
      line_no: seq,
      receipt_no: receipt.receipt_no,
      sku_code: l.sku_code,
      sku_name: l.sku_name,
      batch_no: l.batch_no,
      qty: num(l.qc_qty_ok),
      from_location: l.staging_location,
      suggest_location: suggest.location_code,
      target_location: suggest.location_code,
      actual_qty: num(l.qc_qty_ok),
      serial_count: num(l.serial_collected),
      status: 'CREATED',
      remark: suggest.reason,
    });
    seq += 1;
  }

  if (putawayLines.length) {
    const task = {
      putaway_no: putawayNo,
      receipt_no: receipt.receipt_no,
      asn_no: receipt.asn_no,
      supplier_code: receipt.supplier_code,
      wave_type: 'AUTO',
      line_count: putawayLines.length,
      total_qty: putawayLines.reduce((a, l) => a + num(l.qty), 0),
      done_qty: 0,
      status: 'CREATED',
      assignee: '',
      start_at: '',
      finish_at: '',
      created_at: nowIso(),
    };
    await tx.put('putaway_task', task);
    for (const l of putawayLines) await tx.put('putaway_task_line', l);
    const toPutaway = assertTransition('RECEIPT', qcTo, 'TO_PUTAWAY');
    nextReceipt = { ...nextReceipt, status: toPutaway };
    await tx.put('receipt', nextReceipt);
    await logStatus(tx, { docType: 'RECEIPT', docNo: receipt.receipt_no, from: qcTo, to: toPutaway, action: '生成上架任务' });
    await logStatus(tx, { docType: 'PUTAWAY', docNo: putawayNo, from: '', to: 'CREATED', action: '自动生成' });
  }

  return {
    receipt: nextReceipt,
    putawayNo: putawayLines.length ? putawayNo : null,
    snErrors,
    events: [
      ['doc:changed', { docType: 'RECEIPT', docNo: receipt.receipt_no }],
      ['doc:changed', { docType: 'PUTAWAY', docNo: putawayNo }],
      ['inventory:changed', { reason: 'qc' }],
      ['kpi:dirty', {}],
    ],
  };
});

/**
 * 推荐存储库位：同类就近 + 重下轻上（层数越低容量越大）+ 剩余容量足够
 * @param {Map<string,number>} reserved 本次任务内已分配给其它行的库位数量（避免同一库位被多行抢空）
 */
async function suggestStorageLocation(tx, skuCode, category, qty, reserved = null) {
  const locs = await tx.getByIndex('location', 'zone_code', 'Z-STO');
  const allLots = await tx.getAll('inventory_lot');
  const occMap = new Map();
  const sameSkuLocs = new Set();
  for (const l of allLots) {
    if (num(l.qty_on_hand) <= 0) continue;
    occMap.set(l.location_code, (occMap.get(l.location_code) || 0) + num(l.qty_on_hand));
    if (l.sku_code === skuCode) sameSkuLocs.add(l.location_code);
  }

  const freeOf = code => num(locs.find(x => x.location_code === code)?.capacity_qty)
    - (occMap.get(code) || 0)
    - (reserved ? (reserved.get(code) || 0) : 0);

  const AISLE_ORDER = ['A', 'B', 'C', 'D'];
  const candidates = [];
  for (const loc of locs) {
    if (loc.status !== 'AVAILABLE') continue;
    const occ = occMap.get(loc.location_code) || 0;
    const free = freeOf(loc.location_code);
    if (free < qty) continue;
    if (!loc.allow_mix_sku && occ > 0 && !sameSkuLocs.has(loc.location_code)) continue;
    let score = 0;
    if (sameSkuLocs.has(loc.location_code)) score += 100; // 同类就近合并
    if (occ === 0 && !(reserved && reserved.get(loc.location_code))) score += 30; // 空库位优先，尽量避免混放多 SKU
    score += (4 - num(loc.level)) * 10;                    // 重下轻上
    const ai = AISLE_ORDER.indexOf(String(loc.aisle));
    score += ai >= 0 ? (AISLE_ORDER.length - ai) : 0;     // 巷道靠前（A 巷道优先）
    score += (10 - num(loc.rack));                         // 排号靠前
    candidates.push({ loc, score, occ, free });
  }

  if (!candidates.length) {
    const all = locs.filter(l => l.status === 'AVAILABLE').map(loc => ({
      loc, occ: occMap.get(loc.location_code) || 0, free: freeOf(loc.location_code),
    })).sort((a, b) => b.free - a.free);
    if (all[0]) return { location_code: all[0].loc.location_code, reason: '无单库位可容纳整批，取剩余容量最大库位（建议拆分上架）' };
    return { location_code: '', reason: '无可上架库位' };
  }

  candidates.sort((a, b) => b.score - a.score || a.loc.location_code.localeCompare(b.loc.location_code));
  const best = candidates[0];
  if (reserved) reserved.set(best.loc.location_code, (reserved.get(best.loc.location_code) || 0) + qty);
  return {
    location_code: best.loc.location_code,
    reason: `${best.occ === 0 ? '空库位' : '同类就近'} + 重下轻上（${best.loc.level} 层，剩余容量 ${best.free}）`,
  };
}

/* ============================ 上架 ============================ */

registerCommand('inbound.putaway', async (payload, tx) => {
  const operator = operatorName();
  const task = await tx.get('putaway_task', payload.putaway_no);
  if (!task) throw new BizError(ERR.NOT_FOUND, '上架任务不存在');
  if (!['CREATED', 'IN_PROGRESS'].includes(task.status)) {
    throw new BizError(ERR.VALIDATION, `上架任务状态为 ${task.status}，不可上架`);
  }
  await excel.assertNoOpen(tx, 'PUTAWAY', task.putaway_no, '上架确认');

  const receipt = await tx.get('receipt', task.receipt_no);
  const lines = await tx.getByIndex('putaway_task_line', 'putaway_no', task.putaway_no);
  const inputMap = new Map((payload.lines || []).map(l => [num(l.line_no), l]));

  let doneQty = 0;
  const results = [];
  for (const l of lines) {
    // 已上架完成的行必须跳过：PDA / 桌面端都可能对同一张任务补录剩余行，
    // 重复处理已完成行会把同一批货在库位上再加一遍。
    if (l.status === 'COMPLETED') { results.push({ line_no: l.line_no, skipped: true }); continue; }
    const inp = inputMap.get(num(l.line_no)) || {};
    const target = inp.target_location || l.target_location || l.suggest_location;
    const actual = inp.actual_qty === undefined ? num(l.qty) : num(inp.actual_qty);
    if (actual <= 0) { results.push({ line_no: l.line_no, skipped: true }); continue; }

    const lineWithTarget = { ...l, target_location: target, actual_qty: actual };
    await inv.putawayLine(tx, { line: lineWithTarget, operator, receipt, putawayNo: task.putaway_no });

    // 序列号随货上架：从收货暂存位移到目标库位
    // 不做这一步，出库拣货按「库位」取机器时会取不到，序列号会永远停在暂存位
    const skuRow = await tx.get('sku', l.sku_code);
    if (skuRow && skuRow.is_serial) {
      const staging = receipt ? receipt.staging_location : '';
      const availSns = await serial.listInStockSerials(tx, {
        sku: l.sku_code, batch: l.batch_no, location: staging, limit: actual,
      });
      for (const s of availSns) {
        await serial.moveSerial(tx, {
          sn: s.sn,
          toStatus: 'IN_STOCK',
          toLocation: target,
          docType: 'PUTAWAY',
          docNo: task.putaway_no,
          eventType: 'PUTAWAY',
          operator,
          remark: `上架入位 ${staging || '暂存位'} → ${target}`,
        });
      }
    }

    await tx.put('putaway_task_line', {
      ...lineWithTarget,
      status: 'COMPLETED',
    });
    doneQty += actual;
    results.push({ line_no: l.line_no, target, qty: actual });
  }

  if (!doneQty) throw new BizError(ERR.VALIDATION, '本次没有上架任何数量');

  const totalDone = num(task.done_qty) + doneQty;
  // 以「行是否全部完成」为准判断任务收口：允许分次上架（首次只上一部分行），
  // 全部行落位后才把任务置为完成。
  const refreshedLines = await tx.getByIndex('putaway_task_line', 'putaway_no', task.putaway_no);
  const allLinesDone = refreshedLines.length > 0 && refreshedLines.every(x => x.status === 'COMPLETED');
  const allDone = allLinesDone || totalDone >= num(task.total_qty);

  let nextTask;
  if (task.status === 'CREATED') {
    const toProgress = assertTransition('PUTAWAY', 'CREATED', 'START');
    await tx.put('putaway_task', { ...task, status: toProgress, start_at: nowIso(), assignee: operator });
  }
  if (allDone) {
    const toDone = assertTransition('PUTAWAY', 'IN_PROGRESS', 'COMPLETE');
    nextTask = { ...task, status: toDone, done_qty: totalDone, finish_at: nowIso(), assignee: operator };
    await tx.put('putaway_task', nextTask);
    await logStatus(tx, { docType: 'PUTAWAY', docNo: task.putaway_no, from: 'IN_PROGRESS', to: toDone, action: '上架完成' });
  } else {
    nextTask = { ...task, status: 'IN_PROGRESS', done_qty: totalDone };
    await tx.put('putaway_task', nextTask);
  }

  // 回写收货单 / 采购订单已上架数量
  if (receipt) {
    const receiptLines = await tx.getByIndex('receipt_line', 'receipt_no', receipt.receipt_no);
    let allPutaway = true;
    for (const rl of receiptLines) {
      const pl = lines.find(x => x.sku_code === rl.sku_code && x.batch_no === rl.batch_no);
      const add = results.filter(r => r.line_no === pl?.line_no && !r.skipped).reduce((a, r) => a + r.qty, 0);
      if (add > 0) {
        await tx.put('receipt_line', { ...rl, status: num(rl.qc_qty_ok) <= add ? 'PUTAWAY_DONE' : 'PUTAWAY_PARTIAL' });
      }
      const refreshed = await tx.get('receipt_line', [rl.receipt_no, rl.line_no]);
      if (refreshed && refreshed.status !== 'PUTAWAY_DONE') allPutaway = false;
    }

    const recTo = allPutaway
      ? assertTransition('RECEIPT', receipt.status, 'COMPLETE')
      : (receipt.status === 'PUTAWAY_PENDING' ? assertTransition('RECEIPT', receipt.status, 'PART_PUTAWAY') : receipt.status);
    await tx.put('receipt', { ...receipt, status: recTo });
    await logStatus(tx, { docType: 'RECEIPT', docNo: receipt.receipt_no, from: receipt.status, to: recTo, action: '上架回写' });

    const po = await tx.get('purchase_order', receipt.po_no);
    if (po) {
      const nextPutaway = num(po.putaway_qty) + doneQty;
      const completed = nextPutaway >= num(po.received_qty) && num(po.received_qty) >= num(po.total_qty) * 0.95;
      const newStatus = completed ? 'CLOSED' : po.status;
      await tx.put('purchase_order', { ...po, putaway_qty: nextPutaway, status: newStatus });
      if (completed && po.status !== 'CLOSED') {
        await logStatus(tx, { docType: 'PO', docNo: po.po_no, from: po.status, to: 'CLOSED', action: '全部到货上架完成' });
      }
    }
  }

  await log(tx, { module: '入库管理', action: '上架确认', tableName: 'putaway_task', rowKey: task.putaway_no, after: { doneQty, results } });

  return {
    task: nextTask,
    doneQty,
    results,
    events: [
      ['inventory:changed', { reason: 'putaway', qty: doneQty }],
      ['doc:changed', { docType: 'PUTAWAY', docNo: task.putaway_no }],
      ['kpi:dirty', {}],
    ],
  };
});

/* ============================ 作废收货单（反审核） ============================ */

/**
 * 为什么是「作废」而不是「删除」
 *   库存是资产账，已过账的记录只能冲销、不能抹除，否则账实无法追溯。
 *   作废会一次性回滚五处痕迹：
 *     ① 暂存位库存（按质检状态分别从 PENDING_PUTAWAY / GOOD / DAMAGED 扣回）
 *     ② 收货单与行（置 CANCELLED，保留记录）
 *     ③ ASN 已收量 + 状态（退回「已预约」，释放暂存位，可重新预检）
 *     ④ 采购订单已到货量（头 + 行级回冲，状态按剩余量重算）
 *     ⑤ 关联异常工单（未闭环的联动作废）、序列号（置「已退回」）
 *
 * 边界：只允许未上架阶段。货一旦进了正式库位，只能走库存调整或采购退货。
 */
registerCommand('inbound.cancelReceipt', async ({ receipt_no: receiptNo, reason }, tx) => {
  const operator = operatorName();
  const receipt = await tx.get('receipt', receiptNo);
  if (!receipt) throw new BizError(ERR.NOT_FOUND, '收货单不存在');

  const why = String(reason || '').trim();
  if (why.length < 4) throw new BizError(ERR.VALIDATION, '作废原因必填（不少于 4 个字），将写入审计日志与状态流水');

  // 状态机校验：COMPLETED / 已作废等状态会被直接拒绝
  const to = assertTransition('RECEIPT', receipt.status, 'CANCEL');

  // 上架校验：只要生成过上架任务或已有上架行，一律不允许作废
  const tasks = (await tx.getAll('putaway_task'))
    .filter(t => t.receipt_no === receipt.receipt_no && t.status !== 'CANCELLED');
  if (tasks.length) {
    const taskNos = new Set(tasks.map(t => t.putaway_no));
    const taskLines = (await tx.getAll('putaway_task_line')).filter(l => taskNos.has(l.putaway_no));
    const putted = taskLines.filter(l => l.status === 'COMPLETED' || num(l.actual_qty) > 0);
    if (putted.length || tasks.some(t => ['IN_PROGRESS', 'COMPLETED', 'SUSPENDED'].includes(t.status))) {
      throw new BizError(ERR.VALIDATION,
        `收货单 ${receipt.receipt_no} 已进入上架流程（${tasks[0].putaway_no}），不能作废；请改走库存调整或采购退货`);
    }
    throw new BizError(ERR.VALIDATION,
      `收货单 ${receipt.receipt_no} 已生成上架任务 ${tasks[0].putaway_no}，请先在上架作业中取消该任务再作废`);
  }

  const lines = await tx.getByIndex('receipt_line', 'receipt_no', receipt.receipt_no);

  /* ① 暂存位库存回滚：已质检的按合格/不良分别扣，未质检的从待上架扣 */
  let rolledQty = 0;
  for (const l of lines) {
    const okQty = num(l.qc_qty_ok);
    const ngQty = num(l.qc_qty_ng);
    const staging = l.staging_location || receipt.staging_location;
    const base = { sku_code: l.sku_code, batch_no: l.batch_no, location_code: staging };
    const meta = {
      bizType: 'REJECT', docType: 'RECEIPT', docNo: receipt.receipt_no, docLineNo: l.line_no,
      operator, remark: `收货单作废退回暂存位（${why}）`,
    };
    if (okQty + ngQty > 0) {
      if (okQty > 0) await inv.adjustLot(tx, { ...base, stock_status: 'GOOD' }, { onHand: -okQty }, meta);
      if (ngQty > 0) await inv.adjustLot(tx, { ...base, stock_status: 'DAMAGED' }, { onHand: -ngQty }, meta);
    } else if (num(l.actual_qty) > 0) {
      await inv.adjustLot(tx, { ...base, stock_status: 'PENDING_PUTAWAY' }, { onHand: -num(l.actual_qty) }, meta);
    }
    rolledQty += num(l.actual_qty);
    await tx.put('receipt_line', { ...l, status: 'CANCELLED' });
  }

  /* ② 序列号：置「已退回」并保留轨迹，不删台账 */
  const sns = (await tx.getAll('serial_number'))
    .filter(s => s.receipt_no === receipt.receipt_no && s.sn_status !== 'RETURNED');
  for (const s of sns) {
    await tx.put('serial_number', {
      ...s, sn_status: 'RETURNED', location_code: '', remark: `收货单作废退回（${why}）`,
    });
    await serial.addEvent(tx, {
      sn: s.sn, eventType: 'REJECT', docType: 'RECEIPT', docNo: receipt.receipt_no,
      fromLocation: s.location_code || '', toLocation: '',
      fromStatus: s.sn_status, toStatus: 'RETURNED', operator, remark: why,
    });
  }

  /* ③ 收货单置作废 */
  const nextReceipt = { ...receipt, status: to, cancel_reason: why, cancelled_at: nowIso(), cancelled_by: operator };
  await tx.put('receipt', nextReceipt);
  await logStatus(tx, { docType: 'RECEIPT', docNo: receipt.receipt_no, from: receipt.status, to, action: '作废收货单', reason: why });

  /* ④ ASN 退回「已预约」，释放暂存位等下次预检重新分配 */
  const asn = await tx.get('asn', receipt.asn_no);
  if (asn) {
    const asnTo = assertTransition('ASN', asn.status, 'RESET');
    await tx.put('asn', {
      ...asn, status: asnTo,
      received_qty: Math.max(0, num(asn.received_qty) - rolledQty),
      staging_location: '',
    });
    await logStatus(tx, { docType: 'ASN', docNo: asn.asn_no, from: asn.status, to: asnTo, action: '收货作废回退预约', reason: why });
  }

  /* ⑤ 采购订单回冲：头按剩余到货量重算状态，行按 asn_line_no 对应回冲 */
  const po = await tx.get('purchase_order', receipt.po_no);
  if (po) {
    const nextReceived = Math.max(0, num(po.received_qty) - rolledQty);
    const poTo = nextReceived <= 0
      ? 'RELEASED'
      : (nextReceived >= num(po.total_qty) ? 'RECEIVED' : 'PARTIALLY_RECEIVED');
    await tx.put('purchase_order', { ...po, received_qty: nextReceived, status: poTo });
    await logStatus(tx, { docType: 'PO', docNo: po.po_no, from: po.status, to: poTo, action: '收货作废回冲已到货量', reason: why });

    const poLines = await tx.getByIndex('purchase_order_line', 'po_no', po.po_no);
    for (const pl of poLines) {
      const rl = lines.find(r => r.sku_code === pl.sku_code && num(r.asn_line_no) === num(pl.line_no));
      if (!rl) continue;
      await tx.put('purchase_order_line', {
        ...pl, received_qty: Math.max(0, num(pl.received_qty) - num(rl.actual_qty)),
      });
    }
  }

  /* ⑥ 关联异常工单联动作废（已闭环的不动） */
  const excs = (await tx.getAll('exception_ticket'))
    .filter(e => e.doc_no === receipt.receipt_no && !['CLOSED', 'CANCELLED'].includes(e.status));
  for (const e of excs) {
    await tx.put('exception_ticket', {
      ...e, status: 'CANCELLED',
      handle_remark: `收货单 ${receipt.receipt_no} 作废，工单联动关闭：${why}`,
      closed_at: nowIso(), closed_by: operator,
    });
    await logStatus(tx, { docType: 'EXCEPTION', docNo: e.exception_no, from: e.status, to: 'CANCELLED', action: '收货单作废联动作废', reason: why });
  }

  await log(tx, {
    module: '入库管理', action: '作废收货单', tableName: 'receipt', rowKey: receipt.receipt_no,
    docNo: receipt.receipt_no, before: receipt, after: nextReceipt, remark: why,
  });

  return {
    receipt: nextReceipt,
    rolledQty,
    returnedSerials: sns.length,
    cancelledExceptions: excs.map(e => e.exception_no),
    events: [
      ['doc:changed', { docType: 'RECEIPT', docNo: receipt.receipt_no }],
      ['doc:changed', { docType: 'ASN', docNo: receipt.asn_no }],
      ['doc:changed', { docType: 'PO', docNo: receipt.po_no }],
      ['inventory:changed', { reason: 'receipt-cancel', qty: -rolledQty }],
      ...(excs.length ? [['doc:changed', { docType: 'EXCEPTION' }]] : []),
    ],
  };
});

/* ============================ 取消 ============================ */

registerCommand('inbound.cancelAsn', async ({ asn_no: asnNoVal, reason }, tx) => {
  const asn = await tx.get('asn', asnNoVal);
  if (!asn) throw new BizError(ERR.NOT_FOUND, 'ASN 不存在');
  const to = assertTransition('ASN', asn.status, 'CANCEL');
  await tx.put('asn', { ...asn, status: to, remark: reason || asn.remark });
  await logStatus(tx, { docType: 'ASN', docNo: asn.asn_no, from: asn.status, to, action: '取消预约', reason });
  return { asn: { ...asn, status: to }, events: [['doc:changed', { docType: 'ASN', docNo: asn.asn_no }]] };
});

registerCommand('inbound.cancelPo', async ({ po_no: poNoVal, reason }, tx) => {
  const po = await tx.get('purchase_order', poNoVal);
  if (!po) throw new BizError(ERR.NOT_FOUND, '采购订单不存在');
  const asns = await tx.getByIndex('asn', 'po_no', po.po_no);
  const active = asns.filter(a => !['CANCELLED', 'CLOSED'].includes(a.status));
  if (active.length) throw new BizError(ERR.VALIDATION, `该采购订单还有 ${active.length} 张未关闭的 ASN，不能取消`);
  const to = assertTransition('PO', po.status, 'CANCEL');
  await tx.put('purchase_order', { ...po, status: to, remark: reason || po.remark });
  await logStatus(tx, { docType: 'PO', docNo: po.po_no, from: po.status, to, action: '取消采购订单', reason });
  return { po: { ...po, status: to }, events: [['doc:changed', { docType: 'PO', docNo: po.po_no }]] };
});

export { suggestStorageLocation };
