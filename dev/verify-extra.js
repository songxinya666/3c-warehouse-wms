/**
 * verify-extra.js — 造几张"停在中间态"的单据，便于查看各工作台（临时文件）
 *   ① 一张 ASN 保持「已预约」→ 到货登记 tab1 有数据
 *   ② 一张收货单停在「质检中」→ tab2 有数据
 */

export async function run() {
  const { command, db } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');

  const skus = await db.all('sku', { orderBy: [{ field: 'sku_code', dir: 'asc' }] });
  const pick = skus.filter(s => s.is_serial === false).slice(0, 2);
  const out = [];

  async function makePoAsn() {
    const po = await command('inbound.createPo', {
      supplier_code: 'SUP003',
      release: true,
      lines: pick.map((s, i) => ({ sku_code: s.sku_code, order_qty: 12 + i * 6 })),
    });
    const asn = await command('inbound.createAsn', { po_no: po.po.po_no, submit: true });
    const lines = await db.all('asn_line', { where: { asn_no: asn.asn.asn_no } });
    return { po: po.po.po_no, asn: asn.asn.asn_no, lines };
  }

  // ① 停在「已预约」
  const a = await makePoAsn();
  out.push({ stage: 'waitingArrival', asn: a.asn });

  // ② 到货登记后停在「质检中」
  const b = await makePoAsn();
  const r = await command('inbound.arrive', {
    asn_no: b.asn,
    lines: b.lines.map(l => ({ line_no: l.line_no, actual_qty: l.expected_qty })),
  });
  out.push({ stage: 'waitingQc', asn: b.asn, receipt: r.receiptNo });

  return out;
}
