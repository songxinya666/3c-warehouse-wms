/**
 * 异常统计报表 — 查询统计
 *
 * 不从"单据"角度看，而从"问题"角度看：什么类型的异常最多、集中在哪个环节、
 * 平均多久闭环、谁的工单压着没处理。所有口径与 KPI 看板的异常平均处理时长保持一致。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { filterPanel } from '../../ui/components/filterPanel.js?v=1.0.17';
import { dateStr, duration, toDate, pct } from '../../core/format.js?v=1.0.17';
import { donutChart, barChart, PALETTE } from '../../ui/charts/charts.js?v=1.0.17';
import { EXC_TYPE, CAT_DICT, OPEN_STATUS } from './excDict.js?v=1.0.17';

function mount(root, ctx) {
  void ctx;

  /* ---------- 页头 ---------- */
  root.appendChild(h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, '异常统计报表'),
    h('div', { class: 'page-head__desc' }, '按异常类型、处理状态、处理时效统计'),
    h('div', { class: 'page-head__right' },
      h('button', { class: 'btn btn--sm', on: { click: () => load() } }, '刷新'),
    ),
  ));

  /* ---------- 筛选 ---------- */
  const fp = filterPanel({
    fields: [
      {
        key: 'exc_cat', label: '异常大类', type: 'select', width: 140,
        options: [
          { value: 'INBOUND', label: '入库异常' },
          { value: 'OUTBOUND', label: '出库异常' },
          { value: 'INVENTORY', label: '库存异常' },
        ],
      },
      { key: 'range', label: '统计区间', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
    ],
    values: {},
    onChange: () => load(),
  });
  root.appendChild(fp.el);

  /* ---------- 内容区 ---------- */
  const wrap = h('div', { class: 'dash-wrap', style: { paddingTop: 'var(--sp-3)' } });
  root.appendChild(wrap);

  async function load() {
    const f = fp.getValues();
    clear(wrap);
    wrap.appendChild(h('div', { class: 't-sm t-muted', style: { padding: '20px' } }, '正在汇总异常数据…'));

    let tickets = await db.all('exception_ticket');
    if (f.exc_cat) tickets = tickets.filter(t => t.exc_cat === f.exc_cat);
    if (f.startDate || f.endDate) {
      tickets = tickets.filter(t => {
        const d = dateStr(t.created_at || '');
        if (f.startDate && d < f.startDate) return false;
        if (f.endDate && d > f.endDate) return false;
        return true;
      });
    }

    clear(wrap);

    if (!tickets.length) {
      wrap.appendChild(h('div', { class: 'card', style: { padding: '40px', textAlign: 'center' } },
        h('div', { class: 't-sm t-muted' }, '所选区间内没有异常工单'),
        h('div', { class: 't-xs t-muted', style: { marginTop: '6px' } }, '可放宽统计区间，或在业务作业中制造一次数量差异来验证链路'),
      ));
      return;
    }

    /* ---------- 汇总 ---------- */
    const openList = tickets.filter(t => OPEN_STATUS.includes(t.status));
    const closedList = tickets.filter(t => t.status === 'CLOSED');
    const avgMin = closedList.length
      ? Math.round(closedList.reduce((a, t) => a + num(t.duration_min), 0) / closedList.length)
      : 0;
    const within4h = closedList.filter(t => num(t.duration_min) <= 240).length;
    const closedRate = tickets.length ? closedList.length / tickets.length : 0;

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'kpi-grid' },
        statBox('工单总量', String(tickets.length), '单', `区间内登记的异常工单`),
        statBox('未闭环', String(openList.length), '单', '锁定关联单据，禁止发运/过账', openList.length ? 'var(--c-danger)' : ''),
        statBox('闭环率', pct(closedRate), '', `已闭环 ${closedList.length} 单`),
        statBox('平均处理时长', closedList.length ? duration(avgMin) : '—', '', `4 小时内闭环 ${within4h} 单`),
      ),
    ));

    /* ---------- 类型分布 + 大类占比 ---------- */
    const byType = new Map();
    for (const t of tickets) {
      const k = t.exc_type || 'OTHER';
      if (!byType.has(k)) byType.set(k, []);
      byType.get(k).push(t);
    }
    const typeRows = Array.from(byType.entries())
      .map(([code, list]) => {
        const closed = list.filter(t => t.status === 'CLOSED');
        return {
          code,
          name: EXC_TYPE[code]?.name || code,
          cat: CAT_DICT[list[0].exc_cat] || '-',
          count: list.length,
          closed: closed.length,
          avg: closed.length ? Math.round(closed.reduce((a, t) => a + num(t.duration_min), 0) / closed.length) : 0,
          open: list.filter(t => OPEN_STATUS.includes(t.status)).length,
          diff: list.reduce((a, t) => a + Math.abs(num(t.diff_qty)), 0),
        };
      })
      .sort((a, b) => b.count - a.count);

    const maxCount = Math.max(...typeRows.map(r => r.count), 1);
    const rankBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '异常类型分布'),
        h('div', { class: 'card__head-right t-xs t-muted' }, `${typeRows.length} 种类型`),
      ),
      h('div', { class: 'card__body' },
        h('div', { class: 'rank-list' }, typeRows.map((r, i) => h('div', { class: 'rank-item' },
          h('div', { class: 'rank-item__no' }, String(i + 1)),
          h('div', { class: 'rank-item__name', title: `${r.cat} / ${r.name}` }, r.name),
          h('div', { class: 'rank-item__track' },
            h('div', { class: 'rank-item__fill', style: { width: (r.count / maxCount * 100) + '%' } })),
          h('div', { class: 'rank-item__val' }, String(r.count)),
        ))),
      ),
    );

    const catAgg = new Map();
    for (const t of tickets) {
      const k = t.exc_cat || 'INVENTORY';
      catAgg.set(k, (catAgg.get(k) || 0) + 1);
    }
    const catItems = Array.from(catAgg.entries()).map(([k, v], i) => ({
      name: CAT_DICT[k] || k, value: v, color: PALETTE[i % PALETTE.length],
    }));

    const catCanvas = h('canvas');
    const catBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '环节占比')),
      h('div', { class: 'card__body' },
        h('div', { class: 'chart-wrap', style: { height: '170px' } }, catCanvas),
        h('div', { class: 'flex flex-wrap gap-2 mt-2' },
          catItems.map(it => h('span', { class: 'flex items-center gap-1 t-xs t-muted' },
            h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: it.color, display: 'inline-block' } }),
            `${it.name} ${it.value}`))),
      ),
    );

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'grid-2' }, rankBox, catBox),
    ));

    /* ---------- 处理人工作量 ---------- */
    const byOwner = new Map();
    for (const t of tickets) {
      const k = t.owner || '（未领取）';
      if (!byOwner.has(k)) byOwner.set(k, { name: k, total: 0, closed: 0, mins: 0 });
      const o = byOwner.get(k);
      o.total += 1;
      if (t.status === 'CLOSED') { o.closed += 1; o.mins += num(t.duration_min); }
    }
    const ownerRows = Array.from(byOwner.values())
      .map(o => ({ ...o, avg: o.closed ? Math.round(o.mins / o.closed) : 0 }))
      .sort((a, b) => b.closed - a.closed || b.total - a.total)
      .slice(0, 8);

    const ownerCanvas = h('canvas');
    const ownerBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '处理人工作量（已闭环 / 总单量）'),
      ),
      h('div', { class: 'card__body' },
        h('div', { class: 'chart-wrap', style: { height: '180px' } }, ownerCanvas)),
    );

    /* ---------- 按天趋势 ---------- */
    const days = (f.startDate && f.endDate)
      ? Math.min(31, Math.max(1, Math.round((toDate(f.endDate) - toDate(f.startDate)) / 86400000) + 1))
      : 14;
    const labels = [];
    const newData = [];
    const closeData = [];
    const dayMap = new Map();
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = dateStr(new Date(Date.now() - i * 86400000));
      labels.push(d.slice(5));
      dayMap.set(d, { n: 0, c: 0 });
    }
    for (const t of tickets) {
      const d = dateStr(t.created_at || '');
      if (dayMap.has(d)) dayMap.get(d).n += 1;
      const cd = t.closed_at ? dateStr(t.closed_at) : '';
      if (cd && dayMap.has(cd)) dayMap.get(cd).c += 1;
    }
    for (const [, v] of dayMap) { newData.push(v.n); closeData.push(v.c); }

    const trendCanvas = h('canvas');
    const trendBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, `近 ${days} 天新增 / 闭环趋势`),
        h('div', { class: 'card__head-right' },
          legend('新增', PALETTE[4]), legend('闭环', PALETTE[1])),
      ),
      h('div', { class: 'card__body', style: { padding: '8px 10px 4px' } },
        h('div', { class: 'chart-wrap', style: { height: '190px' } }, trendCanvas)),
    );

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'grid-2' }, trendBox, ownerBox),
    ));

    /* ---------- 明细表：类型级指标 ---------- */
    const thead = h('tr', {},
      ['异常类型', '所属环节', '单量', '未闭环', '已闭环', '平均处理时长', '差异量合计'].map((t, i) =>
        h('th', { style: { textAlign: i >= 2 ? 'right' : 'left' } }, t)));
    const tbody = h('tbody', {}, typeRows.map(r => h('tr', {},
      h('td', {}, r.name),
      h('td', {}, h('span', { class: 't-muted t-xs' }, r.cat)),
      h('td', { style: { textAlign: 'right' } }, String(r.count)),
      h('td', { style: { textAlign: 'right' } }, r.open ? h('b', { class: 't-danger' }, String(r.open)) : h('span', { class: 't-muted' }, '0')),
      h('td', { style: { textAlign: 'right' } }, String(r.closed)),
      h('td', { style: { textAlign: 'right' } }, r.avg ? duration(r.avg) : h('span', { class: 't-muted' }, '-')),
      h('td', { style: { textAlign: 'right' } }, r.diff ? String(r.diff) : h('span', { class: 't-muted' }, '-')),
    )));

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'card' },
        h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '类型级指标明细')),
        h('div', { class: 'table-wrap', style: { maxHeight: '320px', overflowY: 'auto' } },
          h('table', { class: 'dt', style: { width: '100%' } },
            h('thead', {}, thead), tbody)),
      ),
    ));

    /* ---------- 绘制 ---------- */
    requestAnimationFrame(() => {
      donutChart(catCanvas, {
        items: catItems, height: 170,
        centerValue: String(tickets.length), centerLabel: '工单总数',
      });
      barChart(ownerCanvas, {
        labels: ownerRows.map(o => o.name.length > 6 ? o.name.slice(0, 6) + '…' : o.name),
        series: [
          { name: '已闭环', data: ownerRows.map(o => o.closed), color: PALETTE[1] },
          { name: '总单量', data: ownerRows.map(o => o.total), color: '#cbd5e1' },
        ],
        height: 180,
      });
      barChart(trendCanvas, {
        labels,
        series: [
          { name: '新增', data: newData, color: PALETTE[4] },
          { name: '闭环', data: closeData, color: PALETTE[1] },
        ],
        height: 190,
      });
    });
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

  function legend(text, color) {
    return h('span', { class: 'flex items-center gap-1 t-xs t-muted' },
      h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: color, display: 'inline-block' } }),
      text);
  }

  load();
}

export default {
  title: '异常统计报表',
  breadcrumb: ['查询统计', '异常统计报表'],
  mount,
  unmount() {},
};
