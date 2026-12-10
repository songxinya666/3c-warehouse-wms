/**
 * 仓储 KPI 看板 — 查询统计
 *
 * 8 项核心指标全部由真实业务数据实时算出，不存在手工填数。
 * 每张卡片都能展开口径公式与数据来源，答辩时可以直接对账。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { computeMetrics, getOverview, METRICS } from '../../services/kpiService.js?v=1.0.17';
import { kpiCard } from '../../ui/components/kpiCard.js?v=1.0.17';
import { openModal } from '../../ui/components/modal.js?v=1.0.17';
import { lineChart, donutChart, PALETTE } from '../../ui/charts/charts.js?v=1.0.17';
import { num as n2, money, compactNum, pct, dateTime } from '../../core/format.js?v=1.0.17';

function mount(root, ctx) {
  void ctx;

  root.appendChild(h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, '仓储 KPI 看板'),
    h('div', { class: 'page-head__desc' }, '8 项核心指标实时计算，鼠标悬停卡片可查看口径公式'),
    h('div', { class: 'page-head__right' },
      h('button', { class: 'btn btn--sm', on: { click: () => showDict() } }, '口径对照表'),
      h('button', { class: 'btn btn--sm btn--primary', on: { click: () => load() } }, '重新计算'),
    ),
  ));

  const wrap = h('div', { class: 'dash-wrap', style: { paddingTop: 'var(--sp-3)' } });
  root.appendChild(wrap);

  async function load() {
    clear(wrap);
    wrap.appendChild(h('div', { class: 't-sm t-muted', style: { padding: '20px' } }, '正在基于台账与流水重算指标…'));

    let metrics = {};
    let overview = {};
    try {
      [metrics, overview] = await Promise.all([computeMetrics(), getOverview()]);
    } catch (e) {
      console.error('[kpi] 计算失败', e);
    }

    const list = Object.values(metrics);
    const hit = list.filter(m => isHit(m)).length;
    const scored = list.filter(m => m.value !== null && m.value !== undefined).length;

    clear(wrap);

    /* ---------- 达标概览 ---------- */
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'kpi-grid' },
        statBox('已达标指标', `${hit} / ${list.length}`, '项',
          scored < list.length ? `${list.length - scored} 项暂无足够数据` : '全部指标均有数据支撑',
          hit === list.length ? 'var(--c-success)' : ''),
        statBox('在库总数量', compactNum(overview.stockQty || 0), '件', `共 ${overview.lotCount || 0} 条库存批次记录`),
        statBox('库存总金额', money(overview.stockAmount || 0), '', `SKU ${overview.skuCount || 0} 个 · 库位 ${overview.locCount || 0} 个`),
        statBox('未关闭异常', String(overview.exceptionOpen || 0), '单',
          overview.exceptionOpen ? '会拉高异常处理时长指标' : '当前无积压',
          overview.exceptionOpen ? 'var(--c-danger)' : ''),
      ),
    ));

    /* ---------- 8 项 KPI ---------- */
    const kpiGrid = h('div', { class: 'kpi-grid' });
    METRICS.forEach(m => {
      const item = metrics[m.key] || { ...m, value: null };
      kpiGrid.appendChild(kpiCard(item));
    });
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'dash-section__title' },
        '核心指标',
        h('span', { class: 't-xs t-muted', style: { marginLeft: '8px', fontWeight: 400 } },
          '绿色为达标，进度条为与目标值的相对完成度')),
      kpiGrid,
    ));

    /* ---------- 趋势 + 库存结构 ---------- */
    const trendCanvas = h('canvas');
    const trendBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '近 7 天出入库趋势'),
        h('div', { class: 'card__head-right' }, legend('入库', PALETTE[0]), legend('出库', PALETTE[1]))),
      h('div', { class: 'card__body', style: { padding: '8px 10px 4px' } },
        h('div', { class: 'chart-wrap', style: { height: '200px' } }, trendCanvas)),
    );

    // 库存按品类结构
    const skus = await db.all('sku');
    const catMap = new Map(skus.map(s => [s.sku_code, s.category || 'OTHER']));
    const catName = { PHONE: '手机', WATCH: '智能手表', EARPHONE: '耳机', CHARGER: '配件' };
    const lots = await db.all('inventory_lot');
    const catAgg = new Map();
    for (const l of lots) {
      const c = catMap.get(l.sku_code) || 'OTHER';
      catAgg.set(c, (catAgg.get(c) || 0) + num(l.qty_on_hand));
    }
    const catItems = Array.from(catAgg.entries())
      .filter(([, v]) => v > 0)
      .map(([k, v], i) => ({ name: catName[k] || k, value: v, color: PALETTE[i % PALETTE.length] }));

    const catCanvas = h('canvas');
    const catBox = h('div', { class: 'card' },
      h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '库存品类结构')),
      h('div', { class: 'card__body' },
        h('div', { class: 'chart-wrap', style: { height: '170px' } }, catCanvas),
        h('div', { class: 'flex flex-wrap gap-2 mt-2' },
          catItems.map(it => h('span', { class: 'flex items-center gap-1 t-xs t-muted' },
            h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: it.color, display: 'inline-block' } }),
            `${it.name} ${compactNum(it.value)}`))),
      ),
    );

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'grid-2' }, trendBox, catBox),
    ));

    /* ---------- 指标明细（含分子分母，便于对账） ---------- */
    const head = h('tr', {},
      ['指标', '当前值', '目标', '达标', '分子 / 分母', '计算说明'].map((t, i) =>
        h('th', { style: { textAlign: i === 1 || i === 2 || i === 4 ? 'right' : 'left' } }, t)));
    const body = h('tbody', {}, METRICS.map(m => {
      const it = metrics[m.key] || { ...m, value: null };
      const isPct = m.unit === '%';
      const val = it.value === null || it.value === undefined
        ? h('span', { class: 't-muted' }, '—')
        : h('b', {}, isPct ? pct(it.value) : `${n2(it.value, 1)} ${m.unit}`);
      return h('tr', {},
        h('td', {}, h('div', { style: { fontWeight: 500 } }, m.name)),
        h('td', { style: { textAlign: 'right' } }, val),
        h('td', { style: { textAlign: 'right' } },
          h('span', { class: 't-muted t-xs' }, `${m.better === 'down' ? '≤' : '≥'} ${isPct ? pct(m.target, 0) : m.target}${isPct ? '' : ' ' + m.unit}`)),
        h('td', {}, isHit(it)
          ? h('span', { class: 'tag tag--success tag--no-dot tag--sm' }, '达标')
          : h('span', { class: 'tag tag--warn tag--no-dot tag--sm' }, it.value === null ? '无数据' : '未达标')),
        h('td', { style: { textAlign: 'right' } },
          h('span', { class: 't-mono t-xs' },
            (it.num === undefined && it.den === undefined) ? '-' : `${n2(it.num)} / ${n2(it.den)}`)),
        h('td', {}, h('span', { class: 't-xs t-muted' }, it.note || m.formula)),
      );
    }));

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'card' },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' }, '指标对账明细'),
          h('div', { class: 'card__head-right t-xs t-muted' }, `计算时间 ${dateTime(new Date())}`)),
        h('div', { class: 'table-wrap', style: { maxHeight: '340px', overflowY: 'auto' } },
          h('table', { class: 'dt', style: { width: '100%' } }, h('thead', {}, head), body)),
      ),
    ));

    /* ---------- 绘制 ---------- */
    requestAnimationFrame(() => {
      const labels = Object.keys(overview.trend || {});
      lineChart(trendCanvas, {
        labels: labels.map(d => d.slice(5)),
        series: [
          { name: '入库', data: labels.map(d => overview.trend[d].in), color: PALETTE[0] },
          { name: '出库', data: labels.map(d => overview.trend[d].out), color: PALETTE[1] },
        ],
        height: 200,
      });
      donutChart(catCanvas, {
        items: catItems, height: 170,
        centerValue: compactNum(overview.stockQty || 0), centerLabel: '在库件数',
      });
    });
  }

  function isHit(m) {
    if (m.value === null || m.value === undefined) return false;
    if (!m.target) return true;
    return m.better === 'down' ? m.value <= m.target : m.value >= m.target;
  }

  function showDict() {
    const rows = METRICS.map(m => h('div', {
      style: { padding: '10px 0', borderBottom: '1px solid var(--c-border)' },
    },
      h('div', { style: { fontWeight: 600, marginBottom: '3px' } },
        `${m.name}`,
        h('span', { class: 't-xs t-muted', style: { marginLeft: '8px', fontWeight: 400 } },
          `目标 ${m.better === 'down' ? '≤' : '≥'} ${m.unit === '%' ? pct(m.target, 0) : m.target + ' ' + m.unit}`)),
      h('div', { class: 't-xs', style: { lineHeight: 1.7 } },
        h('span', { class: 't-muted' }, '口径：'), m.formula),
      h('div', { class: 't-xs t-muted', style: { lineHeight: 1.7 } },
        '数据来源：', m.source || '-'),
    ));

    openModal({
      title: 'KPI 口径对照表',
      sub: '指标定义与数据来源，全部来自真实业务表，无手工填数',
      width: 720,
      body: h('div', {}, rows),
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
  title: '仓储 KPI 看板',
  breadcrumb: ['查询统计', '仓储 KPI 看板'],
  mount,
  unmount() {},
};
