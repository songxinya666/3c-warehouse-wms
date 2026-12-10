/**
 * 序列号追溯 — 查询统计
 *
 * 3C 成品仓的核心诉求是「一台机器从哪来、到哪去」。
 * 扫一个 IMEI，就能拉出收货 → 上架 → 锁定 → 拣货 → 复核 → 发运的完整轨迹，
 * 并附上该序列号命中的每一条库存流水，可直接与台账结存对账。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { statusTag, snTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, duration, minutesBetween, toDate } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

const EVENT_DICT = {
  INBOUND: { name: '收货入库', tone: TONE.INFO },
  PUTAWAY: { name: '上架入位', tone: TONE.INFO },
  MOVE: { name: '移库转移', tone: TONE.NEUTRAL },
  PICK: { name: '拣货出库位', tone: TONE.WARN },
  CHECK: { name: '复核校验', tone: TONE.WARN },
  SHIP: { name: '发运出库', tone: TONE.SUCCESS },
  ALLOCATED: { name: '出库锁定', tone: TONE.FREEZE },
  RETURNED: { name: '退回入库', tone: TONE.WARN },
  SCRAPPED: { name: '报废', tone: TONE.DANGER },
};

const CATEGORY_DICT = { PHONE: '手机', WATCH: '智能手表', EARPHONE: '耳机', CHARGER: '配件' };

function mount(root, ctx) {
  void ctx;

  root.appendChild(h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, '序列号追溯'),
    h('div', { class: 'page-head__desc' }, '扫 IMEI 查看从收货到发运的完整轨迹'),
    h('div', { class: 'page-head__right' },
      h('span', { class: 't-xs t-muted' }, '支持完整 IMEI，也支持后 6 位模糊匹配'),
    ),
  ));

  /* ---------- 搜索条 ---------- */
  const input = h('input', {
    class: 'input input--search', type: 'text',
    placeholder: '扫描或输入 IMEI 序列号，回车追溯',
    style: { width: '320px' },
  });
  const btn = h('button', { class: 'btn btn--primary btn--sm' }, '追溯');
  const hintEl = h('span', { class: 't-xs t-muted' });

  const searchCard = h('div', {
    class: 'card',
    style: { margin: '0 var(--sp-4) var(--sp-3)', padding: '10px 12px' },
  },
    h('div', { class: 'flex items-center gap-2' }, input, btn, hintEl),
  );
  root.appendChild(searchCard);

  const wrap = h('div', { class: 'dash-wrap' });
  root.appendChild(wrap);

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); doSearch(); }
  });
  btn.addEventListener('click', () => doSearch());

  async function doSearch() {
    const kw = input.value.trim();
    clear(wrap);
    if (!kw) { renderRecent(); return; }

    let sn = kw;
    let row = await db.get('serial_number', kw);
    if (!row) {
      // 模糊匹配：后 6 位（现场经常只报尾号）
      const all = await db.all('serial_number');
      const hit = all.find(r => String(r.sn).toUpperCase().endsWith(kw.toUpperCase()));
      if (hit) { row = hit; sn = hit.sn; }
    }

    if (!row) {
      hintEl.textContent = '';
      wrap.appendChild(h('div', { class: 'card', style: { padding: '40px', textAlign: 'center' } },
        h('div', { class: 't-sm t-danger' }, `未找到序列号 ${kw}`),
        h('div', { class: 't-xs t-muted', style: { marginTop: '6px' } }, '请确认 IMEI 是否正确，或该机器尚未收货采集'),
        h('div', { style: { marginTop: '10px' } },
          h('button', { class: 'btn btn--sm', on: { click: () => { input.value = ''; renderRecent(); } } }, '查看最近轨迹')),
      ));
      return;
    }
    input.value = sn;
    await renderDetail(row);
  }

  /* ---------- 详情 ---------- */
  async function renderDetail(row) {
    const events = (await db.all('serial_event', { where: { sn: row.sn } }))
      .sort((a, b) => num(a.id) - num(b.id));
    // 流水按「批次 + 库位」记账，只有单台作业才会带 serial_sn；
    // 因此先按 IMEI 精确命中，命中不到就退化为该批次流水（页面上会明确标注口径）
    const snLedger = (await db.all('inventory_ledger', { where: { serial_sn: row.sn } }))
      .sort((a, b) => num(a.id) - num(b.id));
    let ledger = snLedger;
    let ledgerScope = '按 IMEI 精确命中';
    if (!ledger.length) {
      ledger = (await db.all('inventory_ledger'))
        .filter(r => r.sku_code === row.sku_code && r.batch_no === row.batch_no)
        .sort((a, b) => num(a.id) - num(b.id));
      ledgerScope = '该序列号所属批次（流水按批次记账）';
    }

    hintEl.textContent = `${events.length} 条轨迹 · ${ledger.length} 条流水`;

    const inAt = toDate(row.inbound_at);
    const outAt = toDate(row.outbound_at);
    const cycle = inAt && outAt ? duration(minutesBetween(inAt, outAt)) : '';
    const ageDays = inAt ? Math.max(0, Math.round((Date.now() - inAt.getTime()) / 86400000)) : 0;

    /* 档案卡 */
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'card' },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' },
            h('span', { class: 't-mono' }, row.sn),
            h('span', { style: { marginLeft: '8px' } }, snTag(row.sn_status))),
          h('div', { class: 'card__head-right' },
            row.sn_status === 'SHIPPED'
              ? h('span', { class: 't-xs t-success' }, `已出库 · 全周期 ${cycle || '-'}`)
              : h('span', { class: 't-xs t-muted' }, `在库 ${ageDays} 天`)),
        ),
        h('div', { class: 'card__body' },
          h('div', { class: 'doc-view__head' },
            desc('SKU', row.sku_code),
            desc('品名', row.sku_name || '-'),
            desc('品类', CATEGORY_DICT[row.category] || row.category || '-'),
            desc('批次', row.batch_no || '-'),
            desc('当前库位', row.location_code || '-'),
            desc('库存状态', statusTag('STOCK', row.stock_status)),
            desc('采购单', row.po_no || '-'),
            desc('收货单', row.receipt_no || '-'),
            desc('入库时间', row.inbound_at ? dateTime(row.inbound_at) : '-'),
            desc('出库时间', row.outbound_at ? dateTime(row.outbound_at) : '-'),
            desc('关联订单', row.order_no || '-'),
            desc('关联发运单', row.shipment_no || '-'),
            desc('客户', row.customer_code || '-'),
            desc('质检结果', row.qc_result || (row.stock_status === 'QC_HOLD' ? '待检' : '合格')),
          ),
        ),
      ),
    ));

    /* 轨迹 + 流水 */
    const timelineCard = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '生命周期轨迹'),
        h('div', { class: 'card__head-right t-xs t-muted' }, `${events.length} 个节点`)),
      h('div', { class: 'card__body' },
        events.length
          ? h('div', { class: 'timeline' }, events.map((e, i) => {
            const dict = EVENT_DICT[e.event_type] || { name: e.event_type, tone: TONE.NEUTRAL };
            const isLast = i === events.length - 1;
            const cls = isLast ? (row.sn_status === 'SHIPPED' ? 'is-done' : 'is-current') : 'is-done';
            return h('div', { class: `timeline__item ${cls}` },
              h('div', { class: 'timeline__dot' }),
              h('div', { class: 'timeline__head' },
                toneTag(dict.name, dict.tone, { sm: true, noDot: true }),
                e.doc_no ? h('span', { class: 't-mono t-xs t-muted' }, e.doc_no) : null,
                h('span', { class: 'timeline__time' }, dateTime(e.created_at))),
              h('div', { class: 'timeline__body' },
                e.from_status && e.to_status && e.from_status !== e.to_status
                  ? h('span', { style: { marginRight: '6px' } },
                    statusTag('SN', e.from_status, { sm: true }), ' → ', statusTag('SN', e.to_status, { sm: true }))
                  : null,
                (e.from_location || e.to_location) && !String(e.remark || '').includes('→')
                  ? h('span', { style: { marginRight: '6px' }, class: 't-mono' },
                    e.from_location && e.to_location && e.from_location !== e.to_location
                      ? `${e.from_location} → ${e.to_location}`
                      : (e.to_location || e.from_location))
                  : null,
                e.remark ? h('span', { class: 't-muted' }, e.remark) : null,
              ),
            );
          }))
          : h('div', { class: 't-sm t-muted', style: { padding: '20px', textAlign: 'center' } }, '该序列号尚无轨迹事件'),
      ),
    );

    const ledgerRows = ledger.map(r => h('tr', {},
      h('td', { style: { whiteSpace: 'nowrap' } },
        h('span', { class: 't-mono t-xs', title: dateTime(r.created_at) }, dateTime(r.created_at).slice(5, 16))),
      h('td', {}, h('span', { class: 't-xs' }, EVENT_DICT[r.biz_type]?.name || r.biz_type)),
      h('td', {}, h('span', { class: 't-mono t-xs', title: r.doc_no || '' },
        r.doc_no ? r.doc_no.slice(-12) : '-')),
      h('td', { style: { textAlign: 'right' } },
        h('span', { style: { color: num(r.qty_change) > 0 ? 'var(--c-success)' : 'var(--c-danger)', fontVariantNumeric: 'tabular-nums' } },
          `${num(r.qty_change) > 0 ? '+' : ''}${num(r.qty_change)}`)),
      h('td', { style: { textAlign: 'right' } },
        h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, String(num(r.qty_after)))),
    ));

    const ledgerCard = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '关联库存流水'),
        h('div', { class: 'card__head-right t-xs t-muted' }, `${ledger.length} 条 · ${ledgerScope}`)),
      h('div', { class: 'card__body', style: { padding: 0 } },
        ledger.length
          ? h('div', { class: 'table-wrap', style: { maxHeight: '360px', overflowY: 'auto' } },
            h('table', { class: 'dt', style: { width: '100%' } },
              h('thead', {}, h('tr', {},
                ['时间', '异动', '单据', '变动', '结存'].map((t, i) =>
                  h('th', { style: { textAlign: i >= 3 ? 'right' : 'left' } }, t)))),
              h('tbody', {}, ledgerRows)))
          : h('div', { class: 't-sm t-muted', style: { padding: '24px', textAlign: 'center' } },
            '该 SKU 的这一批次还没有任何库存流水'),
      ),
    );

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'grid-2' }, timelineCard, ledgerCard),
    ));

    /* 对账提示 */
    const last = ledger[ledger.length - 1];
    const lastEvent = events[events.length - 1];
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'alert-box alert-box--info' },
        h('div', {},
          '序列号当前状态 ', statusTag('SN', row.sn_status),
          '，最后一次轨迹为 ',
          lastEvent
            ? h('span', {},
              toneTag(EVENT_DICT[lastEvent.event_type]?.name || lastEvent.event_type,
                EVENT_DICT[lastEvent.event_type]?.tone || TONE.NEUTRAL, { sm: true, noDot: true }),
              h('span', { class: 't-muted' }, `（${dateTime(lastEvent.created_at)}）`))
            : h('span', { class: 't-muted' }, '无轨迹'),
          last ? h('span', { class: 't-muted' }, `；库存流水末条为 ${EVENT_DICT[last.biz_type]?.name || last.biz_type}`) : null,
          '。'),
      ),
    ));
  }

  /* ---------- 最近轨迹 ---------- */
  async function renderRecent() {
    clear(wrap);
    hintEl.textContent = '';
    const events = (await db.all('serial_event')).sort((a, b) => num(b.id) - num(a.id));
    const recent = events.slice(0, 60);
    const seen = new Set();
    const rows = [];
    for (const e of recent) {
      if (seen.has(e.sn)) continue;
      seen.add(e.sn);
      rows.push(e);
      if (rows.length >= 15) break;
    }

    if (!rows.length) {
      wrap.appendChild(h('div', { class: 'card', style: { padding: '40px', textAlign: 'center' } },
        h('div', { class: 't-sm t-muted' }, '还没有任何序列号轨迹'),
        h('div', { class: 't-xs t-muted', style: { marginTop: '6px' } }, '先在「数据工具」生成演示数据，或在收货采集时扫入 IMEI')));
      return;
    }

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'card' },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' }, '最近发生轨迹的序列号'),
          h('div', { class: 'card__head-right t-xs t-muted' }, '点击任意一行追溯完整生命周期')),
        h('div', { class: 'card__body', style: { padding: 0 } },
          h('div', { class: 'table-wrap' },
            h('table', { class: 'dt', style: { width: '100%' } },
              h('thead', {}, h('tr', {},
                ['IMEI', '事件', '单据', '库位变化', '操作人', '时间'].map(t => h('th', {}, t)))),
              h('tbody', {}, rows.map(e => h('tr', {
                style: { cursor: 'pointer' },
                on: {
                  click: () => {
                    input.value = e.sn;
                    clear(wrap);
                    db.get('serial_number', e.sn).then(r => (r ? renderDetail(r) : renderRecent()));
                  },
                },
              },
                h('td', {}, h('span', { class: 'dt__link t-mono t-xs' }, e.sn)),
                h('td', {}, toneTag(EVENT_DICT[e.event_type]?.name || e.event_type,
                  EVENT_DICT[e.event_type]?.tone || TONE.NEUTRAL, { sm: true, noDot: true })),
                h('td', {}, h('span', { class: 't-mono t-xs' }, e.doc_no || '-')),
                h('td', {}, h('span', { class: 't-mono t-xs' },
                  e.from_location && e.to_location && e.from_location !== e.to_location
                    ? `${e.from_location} → ${e.to_location}`
                    : (e.to_location || e.from_location || '-'))),
                h('td', {}, e.operator || '-'),
                h('td', {}, h('span', { class: 't-mono t-xs' }, dateTime(e.created_at))),
              )))),
          ),
        ),
      ),
    ));
  }

  function desc(label, value) {
    return h('div', { class: 'desc-item' },
      h('div', { class: 'desc-item__k' }, label),
      h('div', { class: 'desc-item__v' }, value instanceof Node ? value : (value ?? '-')));
  }

  renderRecent();
}

export default {
  title: '序列号追溯',
  breadcrumb: ['查询统计', '序列号追溯'],
  mount,
  unmount() {},
};
