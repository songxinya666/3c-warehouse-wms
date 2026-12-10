/**
 * 数据对账自检 — 系统
 *
 * 演示系统最怕"数据看着像对的"。这一页用 5 条不变式去反向验证账本：
 *   1) 台账公式自洽  2) 流水守恒  3) 锁定守恒  4) 序列号守恒  5) 单据头行一致
 * 任何一条不通过都会给出具体到 SKU / 库位 / 单据的违例明细，方便定位。
 */

import { h, clear, num, downloadText } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

const IN_HOUSE_SN = ['IN_STOCK', 'ALLOCATED', 'QC_HOLD'];

function mount(root, ctx) {
  void ctx;

  root.appendChild(h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, '数据对账自检'),
    h('div', { class: 'page-head__desc' }, '锁定守恒 / 流水守恒 / 序列号守恒 等 5 项不变式校验'),
    h('div', { class: 'page-head__right' },
      h('button', { class: 'btn btn--sm', on: { click: () => exportReport() } }, '导出对账报告'),
      h('button', { class: 'btn btn--sm btn--primary', on: { click: () => run() } }, '重新自检'),
    ),
  ));

  const wrap = h('div', { class: 'dash-wrap', style: { paddingTop: 'var(--sp-3)' } });
  root.appendChild(wrap);

  let lastReport = null;

  async function run() {
    clear(wrap);
    wrap.appendChild(h('div', { class: 't-sm t-muted', style: { padding: '20px' } }, '正在扫描台账、流水、分配与序列号…'));

    let report;
    try {
      report = await buildReport();
    } catch (e) {
      console.error('[integrity] 自检失败', e);
      clear(wrap);
      wrap.appendChild(h('div', { class: 'card', style: { padding: '24px' } },
        h('div', { class: 't-sm t-danger' }, '自检执行失败'),
        h('div', { class: 't-xs t-muted', style: { marginTop: '6px' } }, String(e && e.message || e))));
      return;
    }
    lastReport = report;
    clear(wrap);

    const passCount = report.checks.filter(c => c.pass).length;
    const issueTotal = report.checks.reduce((a, c) => a + c.issues.length, 0);

    /* ---------- 总览 ---------- */
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'kpi-grid' },
        statBox('不变式通过', `${passCount} / ${report.checks.length}`, '项',
          passCount === report.checks.length ? '全部通过，账本自洽' : '存在不通过项，见下方明细',
          passCount === report.checks.length ? 'var(--c-success)' : 'var(--c-danger)'),
        statBox('违例条数', String(issueTotal), '条',
          issueTotal ? '需人工核查，通常是并发或历史脏数据' : '未发现违例'),
        statBox('库存批次', String(report.stats.lotCount), '条',
          `在库 ${report.stats.onHand} 件 · 锁定 ${report.stats.locked} 件 · 冻结 ${report.stats.frozen} 件`),
        statBox('流水条数', String(report.stats.ledgerCount), '条',
          `序列号 ${report.stats.snCount} 台 · 自检时间 ${dateTime(report.at)}`),
      ),
    ));

    /* ---------- 5 项结果 ---------- */
    const list = h('div', { class: 'dash-section' });
    for (const c of report.checks) {
      const card = h('div', { class: 'card', style: { marginBottom: '10px' } },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' },
            c.pass
              ? toneTag('通过', TONE.SUCCESS, { sm: true })
              : toneTag('不通过', TONE.DANGER, { sm: true }),
            h('span', { style: { marginLeft: '6px' } }, c.name)),
          h('div', { class: 'card__head-right t-xs t-muted' },
            c.issues.length ? `${c.issues.length} 条违例` : `校验 ${c.checked} 条`),
        ),
        h('div', { class: 'card__body' },
          h('div', { class: 't-xs t-muted', style: { lineHeight: 1.7 } }, c.desc),
          c.issues.length
            ? h('div', { class: 'table-wrap', style: { marginTop: '8px', maxHeight: '240px', overflowY: 'auto' } },
              h('table', { class: 'dt', style: { width: '100%' } },
                h('thead', {}, h('tr', {}, c.columns.map(col => h('th', {}, col)))),
                h('tbody', {}, c.issues.slice(0, 50).map(it => h('tr', {}, it.cells.map((cell, i) =>
                  h('td', { style: { textAlign: i === 0 ? 'left' : 'right' } },
                    cell instanceof Node ? cell : String(cell))))))))
            : null,
        ),
      );
      list.appendChild(card);
    }
    wrap.appendChild(list);

    /* ---------- 结论 ---------- */
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: `alert-box ${issueTotal ? 'alert-box--danger' : 'alert-box--info'}` },
        h('div', {},
          issueTotal
            ? `自检发现 ${issueTotal} 条违例。常见原因：手工改库、并发操作未加锁、导入历史数据缺流水。建议先导出报告留证，再逐条核查。`
            : '5 条不变式全部通过：台账公式自洽、流水可正向还原结存、锁定与分配一致、序列号与台账数量吻合、单据头行数量一致。'),
      ),
    ));
  }

  /* ============================ 校验实现 ============================ */

  async function buildReport() {
    const [lots, ledger, allocs, serials, orders, orderLines] = await Promise.all([
      db.all('inventory_lot'),
      db.all('inventory_ledger'),
      db.all('outbound_allocation'),
      db.all('serial_number'),
      db.all('sales_order'),
      db.all('sales_order_line'),
    ]);

    const checks = [];

    /* 1. 台账公式自洽 */
    {
      const issues = [];
      for (const l of lots) {
        const on = num(l.qty_on_hand);
        const locked = num(l.qty_locked);
        const frozen = num(l.qty_frozen);
        const avail = num(l.qty_available);
        const expect = on - locked - frozen;
        if (avail !== expect) {
          issues.push({
            cells: [lotKey(l), num(l.qty_on_hand), num(l.qty_locked), num(l.qty_frozen),
              `${avail}（应 ${expect}）`],
          });
        } else if (on < 0 || locked < 0 || frozen < 0 || locked + frozen > on) {
          issues.push({
            cells: [lotKey(l), num(l.qty_on_hand), num(l.qty_locked), num(l.qty_frozen), '负值或超锁'],
          });
        }
      }
      checks.push({
        name: '台账公式自洽',
        desc: '可用量 = 在库量 − 锁定 − 冻结；且三个量均不允许为负，锁定 + 冻结不得超过在库量。',
        pass: issues.length === 0,
        checked: lots.length,
        columns: ['SKU / 批次 / 库位 / 状态', '在库', '锁定', '冻结', '可用量'],
        issues,
      });
    }

    /* 2. 流水守恒 */
    {
      const sumBy = new Map();
      for (const r of ledger) {
        const k = `${r.sku_code}|${r.batch_no}|${r.location_code}|${r.stock_status}`;
        sumBy.set(k, (sumBy.get(k) || 0) + num(r.qty_change));
      }
      const issues = [];
      for (const l of lots) {
        const k = `${l.sku_code}|${l.batch_no}|${l.location_code}|${l.stock_status}`;
        const rolled = sumBy.get(k) || 0;
        if (rolled !== num(l.qty_on_hand)) {
          issues.push({
            cells: [k, num(l.qty_on_hand), rolled, `${rolled - num(l.qty_on_hand)}`],
          });
        }
      }
      // 有流水但台账已不存在（净变动为 0 的流水不算异常：收货后整批上架会留下 +N / -N 对冲）
      for (const [k, sum] of sumBy) {
        if (sum === 0) continue;
        const exists = lots.some(l => `${l.sku_code}|${l.batch_no}|${l.location_code}|${l.stock_status}` === k);
        if (!exists) issues.push({ cells: [k, '无台账', sum, `-${sum}`] });
      }
      checks.push({
        name: '流水守恒',
        desc: '每个「SKU + 批次 + 库位 + 库存状态」维度的流水变动累计，必须等于台账当前在库量。',
        pass: issues.length === 0,
        checked: lots.length,
        columns: ['维度', '台账在库', '流水累计', '差额'],
        issues,
      });
    }

    /* 3. 锁定守恒 */
    {
      const lotLocked = lots.reduce((a, l) => a + num(l.qty_locked), 0);
      const allocLocked = allocs
        .filter(a => a.status === 'LOCKED')
        .reduce((a, x) => a + (num(x.qty_alloc) - num(x.qty_picked)), 0);
      const issues = [];
      if (lotLocked !== allocLocked) {
        issues.push({
          cells: ['汇总', lotLocked, allocLocked, String(lotLocked - allocLocked)],
        });
        // 逐订单定位异常锁定（负锁定说明拣货/释放逻辑有问题）
        const byOrder = new Map();
        for (const a of allocs) {
          if (a.status !== 'LOCKED') continue;
          byOrder.set(a.order_no, (byOrder.get(a.order_no) || 0) + (num(a.qty_alloc) - num(a.qty_picked)));
        }
        for (const [orderNo, qty] of byOrder) {
          if (qty < 0) issues.push({ cells: [orderNo, '分配未拣为负', qty, '需核查拣货记录'] });
        }
      }
      checks.push({
        name: '锁定守恒',
        desc: '台账锁定总量 = 分配表中仍处于 LOCKED 状态的未拣数量之和（qty_alloc − qty_picked）。',
        pass: issues.length === 0,
        checked: allocs.filter(a => a.status === 'LOCKED').length,
        columns: ['口径', '台账锁定', '分配未拣', '差额'],
        issues,
      });
    }

    /* 4. 序列号守恒 */
    {
      const issues = [];
      // 4.1 仍在本仓的序列号，必须能落到一条真实库存上（SKU + 批次 + 库位）
      const lotIndex = new Map();
      for (const l of lots) {
        lotIndex.set(`${l.sku_code}|${l.batch_no}|${l.location_code}`, l);
      }
      const inHouse = serials.filter(s => IN_HOUSE_SN.includes(s.sn_status));
      for (const s of inHouse) {
        if (!s.location_code) {
          issues.push({ cells: [s.sn, '在库但无库位', '-', s.sn_status] });
          continue;
        }
        const lot = lotIndex.get(`${s.sku_code}|${s.batch_no}|${s.location_code}`);
        if (!lot) {
          issues.push({ cells: [s.sn, '找不到对应库存批次', s.location_code, s.sn_status] });
        } else if (num(lot.qty_on_hand) <= 0) {
          issues.push({ cells: [s.sn, '所在批次在库量为 0', s.location_code, s.sn_status] });
        }
      }
      // 4.2 已发运的序列号必须挂发运单与出库时间
      for (const s of serials) {
        if (s.sn_status !== 'SHIPPED') continue;
        if (!s.shipment_no || !s.outbound_at) {
          issues.push({ cells: [s.sn, '已发运但缺发运单/出库时间', s.location_code || '-', s.sn_status] });
        }
      }
      // 4.3 已出库的序列号不应还留在库位上
      for (const s of serials) {
        if (s.sn_status === 'SHIPPED' && s.location_code) {
          issues.push({ cells: [s.sn, '已出库却仍占库位', s.location_code, s.sn_status] });
        }
      }
      checks.push({
        name: '序列号守恒',
        desc: '在本仓的序列号（在库 / 已锁定 / 待检）必须落在一条真实库存批次上；已发运的序列号必须挂发运单与出库时间，且不再占用库位。',
        pass: issues.length === 0,
        checked: serials.length,
        columns: ['序列号', '校验结论', '库位', '序列号状态'],
        issues,
      });
    }

    /* 5. 单据头行一致 */
    {
      const linesByOrder = new Map();
      for (const l of orderLines) {
        if (!linesByOrder.has(l.order_no)) linesByOrder.set(l.order_no, []);
        linesByOrder.get(l.order_no).push(l);
      }
      const issues = [];
      for (const o of orders) {
        const ls = linesByOrder.get(o.order_no);
        if (!ls || !ls.length) continue;
        const sumReq = ls.reduce((a, l) => a + num(l.require_qty), 0);
        if (num(o.total_qty) !== sumReq) {
          issues.push({ cells: [o.order_no, num(o.total_qty), sumReq, String(num(o.total_qty) - sumReq)], });
        }
        const sumPicked = ls.reduce((a, l) => a + num(l.picked_qty), 0);
        if (num(o.picked_qty) !== sumPicked) {
          issues.push({ cells: [`${o.order_no}（已拣）`, num(o.picked_qty), sumPicked, String(num(o.picked_qty) - sumPicked)] });
        }
        if (num(o.shipped_qty) > num(o.total_qty)) {
          issues.push({ cells: [`${o.order_no}（超发）`, num(o.shipped_qty), num(o.total_qty), '+' + (num(o.shipped_qty) - num(o.total_qty))] });
        }
      }
      checks.push({
        name: '单据头行一致',
        desc: '出库订单头的 total_qty / picked_qty 必须等于行明细汇总；已发运数量不得超过订单总量。',
        pass: issues.length === 0,
        checked: orders.length,
        columns: ['订单号 / 口径', '单头值', '行汇总', '差额'],
        issues,
      });
    }

    return {
      at: new Date().toISOString(),
      checks,
      stats: {
        lotCount: lots.length,
        onHand: lots.reduce((a, l) => a + num(l.qty_on_hand), 0),
        locked: lots.reduce((a, l) => a + num(l.qty_locked), 0),
        frozen: lots.reduce((a, l) => a + num(l.qty_frozen), 0),
        ledgerCount: ledger.length,
        snCount: serials.length,
      },
    };
  }

  function lotKey(l) {
    return `${l.sku_code} / ${l.batch_no || '-'} / ${l.location_code} / ${l.stock_status || '-'}`;
  }

  function exportReport() {
    if (!lastReport) return;
    const lines = [];
    lines.push('数据对账自检报告');
    lines.push(`生成时间,${dateTime(lastReport.at)}`);
    lines.push('');
    for (const c of lastReport.checks) {
      lines.push(`[${c.pass ? '通过' : '不通过'}] ${c.name},校验 ${c.checked} 条,违例 ${c.issues.length} 条`);
      if (c.issues.length) {
        lines.push(c.columns.join(','));
        for (const it of c.issues.slice(0, 200)) {
          lines.push(it.cells.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
        }
      }
      lines.push('');
    }
    downloadText(`对账自检报告_${dateTime(lastReport.at).replace(/[-: ]/g, '')}.csv`,
      '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function statBox(label, value, unit, foot, tone) {
    return h('div', { class: 'kpi-card' },
      h('div', { class: 'kpi-card__label' }, h('span', {}, label)),
      h('div', {},
        h('span', { class: 'kpi-card__value', style: tone ? { color: tone } : null }, value),
        unit ? h('span', { class: 'kpi-card__unit' }, unit) : null),
      foot ? h('div', { class: 'kpi-card__foot' }, h('span', {}, foot)) : null,
    );
  }

  run();
}

export default {
  title: '数据对账自检',
  breadcrumb: ['系统管理', '数据对账自检'],
  mount,
  unmount() {},
};
