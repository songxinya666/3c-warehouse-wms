/**
 * 工作台 — 全局 KPI 概览 + 今日待办 + 库区占用 + 近 7 天出入库
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';
import { num, money, compactNum, dateStr, dateTime } from '../../core/format.js?v=1.0.17';
import { computeMetrics, getOverview } from '../../services/kpiService.js?v=1.0.17';
import { getTodoCounts } from '../../services/statsService.js?v=1.0.17';
import { kpiCard } from '../../ui/components/kpiCard.js?v=1.0.17';
import { lineChart, barChart, donutChart, PALETTE } from '../../ui/charts/charts.js?v=1.0.17';
import { store } from '../../core/store.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import { toast, ok, err } from '../../ui/components/toast.js?v=1.0.17';
import { generateDemo } from '../../services/demoDataService.js?v=1.0.17';

const TODO_DEFS = [
  { key: 'receivingTodo', label: '待收货/质检', path: '/inbound/arrival', icon: 'in', tone: '' },
  { key: 'putawayPending', label: '待上架', path: '/inbound/putaway', icon: 'in', tone: '' },
  { key: 'soAllocated', label: '待排波订单', path: '/outbound/wave', icon: 'out', tone: '' },
  { key: 'pickingPending', label: '待拣货', path: '/outbound/picking', icon: 'out', tone: '' },
  { key: 'checkPending', label: '待复核', path: '/outbound/check', icon: 'out', tone: 'is-warn' },
  { key: 'shipPending', label: '待发运', path: '/outbound/ship', icon: 'out', tone: 'is-warn' },
  { key: 'stocktakeCounting', label: '待盘点', path: '/inventory/stocktake-count', icon: 'stack', tone: '' },
  { key: 'exceptionOpen', label: '未关闭异常', path: '/exception/handle', icon: 'alert', tone: 'is-danger' },
];

const ICON_SVG = {
  in: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M9 3h3.2A1.8 1.8 0 0 1 14 4.8v6.4A1.8 1.8 0 0 1 12.2 13H9" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M2.5 8h7M7 5.4L9.6 8 7 10.6" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  out: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M7 3H3.8A1.8 1.8 0 0 0 2 4.8v6.4A1.8 1.8 0 0 0 3.8 13H7" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M6.4 8h7M11 5.4L13.5 8 11 10.6" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stack: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="2.2" y="2.6" width="11.6" height="3.2" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/><rect x="2.2" y="6.8" width="11.6" height="3.2" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/><rect x="2.2" y="11" width="11.6" height="2.6" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>',
  alert: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2.4l6 11H2l6-11z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/><path d="M8 6.4v3.2M8 11.4v.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
};

export default {
  title: '仓储工作台',

  async mount(root) {
    clear(root);
    const user = store.get('user');
    const role = store.get('role');

    const head = h('div', { class: 'dash-head' },
      h('div', {},
        h('div', { class: 'dash-head__greet' }, `${greetWord()}，${user ? user.user_name : ''}`),
        h('div', { class: 'dash-head__sub' },
          `${role ? role.role_name : ''} · 苏州 3C 成品仓 SUZ-01 · ${dateStr(new Date())}`),
      ),
      h('div', { class: 'dash-head__right' },
        h('span', { class: 'kpi-note' }, 'KPI 数据随业务操作自动联动刷新'),
        h('button', { class: 'btn btn--sm', on: { click: () => load() } }, '刷新'),
      ),
    );
    root.appendChild(head);

    const wrap = h('div', { class: 'dash-wrap' });
    root.appendChild(wrap);

    /* 空库引导：新环境（尤其是刚发布的线上链接）打开时业务表是空的，
       所有 KPI 都是 0、待办全是 0，很容易被当成页面坏了。这里给两条出路。 */
    function buildEmptyGuide() {
      async function seedDemo() {
        const go = await confirmDialog({
          title: '生成演示数据',
          message: '将清空当前业务单据（SKU、库位等主数据保留），并自动跑一遍完整仓储链路。',
          detail: '一次性完成：3 批到货收货质检 → 上架入库 → 10 张销售订单分配/拣货/复核/发运 → 移库 → 带差异循环盘点 → 报损 → 异常工单。',
          okText: '开始生成',
        });
        if (!go) return;
        const close = toast('正在生成演示数据…', 'info', { timeout: 600000 });
        try {
          const res = await generateDemo({ orders: 10 });
          close();
          const s = res.summary || {};
          ok('演示数据已生成', {
            detail: `订单 ${s.orders} 张 · 发运 ${s.shipments} 单 · 序列号 ${s.serials} 台 · 流水 ${s.ledger} 条 · 异常 ${s.exceptions} 张`,
            timeout: 6000,
          });
          await load();
        } catch (e) {
          close();
          err('生成失败：' + (e && e.message ? e.message : '未知错误'));
        }
      }

      return h('div', { class: 'empty-guide' },
        h('div', { class: 'empty-guide__icon' }, h('span', {}, '空')),
        h('div', { class: 'empty-guide__body' },
          h('div', { class: 'empty-guide__title' }, '这是一个全新的空库'),
          h('div', { class: 'empty-guide__desc' },
            '下面的 KPI 和待办都是 0，因为还没有任何业务单据——不是页面坏了。先选一条路开始：'),
          h('div', { class: 'empty-guide__actions' },
            h('button', { class: 'btn btn--primary', on: { click: seedDemo } }, '一键生成演示数据'),
            h('button', { class: 'btn', on: { click: () => navigate('/inbound/po') } }, '从零开始：先建采购单'),
          ),
          h('div', { class: 'empty-guide__hint' },
            '演示数据约 2 秒生成完，会留下待收货 ASN、上架中任务、待盘点单，方便接着在 PDA 端练手。'),
        ),
      );
    }

    async function load() {
      clear(wrap);
      wrap.appendChild(h('div', { class: 't-sm t-muted', style: { padding: '20px' } }, '正在计算指标…'));

      let overview = {};
      let metrics = {};
      let todos = {};
      try {
        [overview, metrics, todos] = await Promise.all([
          getOverview(), computeMetrics(), getTodoCounts(),
        ]);
      } catch (e) {
        console.error('[dashboard] 指标计算失败', e);
      }

      clear(wrap);

      /* ---------- 空库引导：一进来全是 0 会让人以为系统坏了 ---------- */
      // 注意：这里的 num() 是千分位格式化函数，返回字符串，不能直接用来判零
      const isZero = v => !Number(v || 0);
      const nothingYet = isZero(overview.stockQty) && isZero(overview.lotCount)
        && TODO_DEFS.every(d => isZero(todos[d.key]));
      if (nothingYet) wrap.appendChild(buildEmptyGuide());

      /* ---------- 概览四卡 ---------- */
      wrap.appendChild(h('div', { class: 'dash-section' },
        h('div', { class: 'dash-section__title' }, '库存概览'),
        h('div', { class: 'kpi-grid' },
          statBox('在库总数量', compactNum(overview.stockQty || 0), '件', `共 ${overview.lotCount || 0} 条库存记录`),
          statBox('库存总金额', money(overview.stockAmount || 0), '', `SKU ${overview.skuCount || 0} 个 · 库位 ${overview.locCount || 0} 个`),
          statBox('已锁定', compactNum(overview.lockedQty || 0), '件', '被出库订单占用，不可再用'),
          statBox('已冻结', compactNum(overview.frozenQty || 0), '件', '冻结期间禁止出库与移库', (overview.frozenQty || 0) > 0 ? 'var(--c-freeze)' : ''),
        ),
      ));

      /* ---------- 今日待办 ---------- */
      const todoGrid = h('div', { class: 'todo-grid' });
      for (const def of TODO_DEFS) {
        const n = todos[def.key] || 0;
        const item = h('div', { class: 'todo-item', on: { click: () => navigate(def.path) } },
          h('div', { class: `todo-item__icon ${def.tone}` , html: ICON_SVG[def.icon] }),
          h('div', { class: 'todo-item__meta' },
            h('div', { class: 'todo-item__label' }, def.label),
            h('div', { class: `todo-item__value ${n ? '' : 'is-zero'}` }, String(n)),
          ),
        );
        todoGrid.appendChild(item);
      }
      wrap.appendChild(h('div', { class: 'dash-section' },
        h('div', { class: 'dash-section__title' }, '今日待办'),
        todoGrid,
      ));

      /* ---------- KPI 卡片 ---------- */
      const kpiGrid = h('div', { class: 'kpi-grid' });
      Object.values(metrics).forEach(m => kpiGrid.appendChild(kpiCard(m)));
      wrap.appendChild(h('div', { class: 'dash-section' },
        h('div', { class: 'dash-section__title' },
          '核心 KPI',
          h('span', { class: 't-xs t-muted', style: { marginLeft: '8px', fontWeight: 400 } }, '鼠标悬停卡片可查看口径公式')),
        kpiGrid,
      ));

      /* ---------- 图表区 ---------- */
      const trendLabels = Object.keys(overview.trend || {});
      const inData = trendLabels.map(d => overview.trend[d].in);
      const outData = trendLabels.map(d => overview.trend[d].out);

      const trendCanvas = h('canvas');
      const trendBox = h('div', { class: 'card' },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' }, '近 7 天出入库数量'),
          h('div', { class: 'card__head-right' },
            legend('入库', PALETTE[0]), legend('出库', PALETTE[1]),
          ),
        ),
        h('div', { class: 'card__body', style: { padding: '8px 10px 4px' } },
          h('div', { class: 'chart-wrap', style: { height: '200px' } }, trendCanvas)),
      );

      const zoneRows = Object.entries(overview.zoneUsage || {});
      const zoneNames = { 'Z-RCV': '收货区', 'Z-STO': '存储区' };
      const zoneMax = { 'Z-RCV': 6400, 'Z-STO': 60000 };
      const zoneBox = h('div', { class: 'card' },
        h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '库区占用'),
          h('div', { class: 'card__head-right', on: { click: () => navigate('/base/location') }, style: { cursor: 'pointer', color: 'var(--c-primary)', fontSize: '11px' } }, '查看库位 →')),
        h('div', { class: 'card__body' },
          h('div', { class: 'zone-bars' },
            ['Z-RCV', 'Z-STO'].map(zc => {
              const qty = overview.zoneUsage?.[zc]?.qty || 0;
              const max = zoneMax[zc] || 1;
              const rate = Math.min(1, qty / max);
              return h('div', { class: 'zone-bar' },
                h('div', { class: 'zone-bar__name' }, zoneNames[zc] || zc),
                h('div', { class: 'zone-bar__track' },
                  h('div', { class: `zone-bar__fill ${rate > 0.9 ? 'is-high' : ''}`, style: { width: Math.max(rate * 100, qty ? 2 : 0) + '%' } })),
                h('div', { class: 'zone-bar__txt' }, `${num(qty)} / ${compactNum(max)}`),
              );
            })),
          h('div', { class: 't-xs t-muted mt-3', style: { lineHeight: 1.7 } },
            `库存分布于 ${zoneRows.length} 个库区 · 库位利用率 ${((metrics.loc_utilization?.value || 0) * 100).toFixed(1)}%`),
        ),
      );

      wrap.appendChild(h('div', { class: 'dash-section' },
        h('div', { class: 'grid-2' }, trendBox, zoneBox),
      ));

      /* ---------- 排行 + 异常结构 ---------- */
      const top = overview.topSku || [];
      const maxQty = Math.max(...top.map(t => t.qty), 1);
      const rankBox = h('div', { class: 'card' },
        h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '近 7 天出库 TOP SKU')),
        h('div', { class: 'card__body' },
          top.length
            ? h('div', { class: 'rank-list' }, top.map((t, i) => h('div', { class: 'rank-item' },
              h('div', { class: 'rank-item__no' }, String(i + 1)),
              h('div', { class: 'rank-item__name', title: t.sku_name }, t.sku_name),
              h('div', { class: 'rank-item__track' }, h('div', { class: 'rank-item__fill', style: { width: (t.qty / maxQty * 100) + '%' } })),
              h('div', { class: 'rank-item__val' }, num(t.qty)),
            )))
            : h('div', { class: 't-sm t-muted', style: { padding: '24px', textAlign: 'center' } }, '暂无出库数据'),
        ),
      );

      const donutCanvas = h('canvas');
      const excBox = h('div', { class: 'card' },
        h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '异常工单结构')),
        h('div', { class: 'card__body' },
          h('div', { class: 'chart-wrap', style: { height: '170px' } }, donutCanvas)),
      );

      wrap.appendChild(h('div', { class: 'dash-section' }, h('div', { class: 'grid-2' }, rankBox, excBox)));

      /* ---------- 绘制 ---------- */
      requestAnimationFrame(() => {
        lineChart(trendCanvas, {
          labels: trendLabels.map(d => d.slice(5)),
          series: [
            { name: '入库', data: inData, color: PALETTE[0] },
            { name: '出库', data: outData, color: PALETTE[1] },
          ],
          height: 200,
        });
      });

      // 异常结构（按大类聚合）
      let excItems = [];
      try {
        const excs = await db.all('exception_ticket');
        const byCat = {};
        for (const e of excs) byCat[e.exc_cat || 'INVENTORY'] = (byCat[e.exc_cat || 'INVENTORY'] || 0) + 1;
        const catName = { INBOUND: '入库异常', OUTBOUND: '出库异常', INVENTORY: '在库异常' };
        excItems = Object.entries(byCat).map(([k, v], i) => ({ name: catName[k] || k, value: v, color: PALETTE[i] }));
      } catch { /* ignore */ }

      requestAnimationFrame(() => {
        donutChart(donutCanvas, {
          items: excItems,
          height: 170,
          centerValue: String(excItems.reduce((a, b) => a + b.value, 0)),
          centerLabel: '工单总数',
        });
      });

      function statBox(label, value, unit, foot, tone) {
        return h('div', { class: 'kpi-card' },
          h('div', { class: 'kpi-card__label' }, h('span', {}, label)),
          h('div', {}, h('span', { class: 'kpi-card__value', style: tone ? { color: tone } : null }, value),
            unit ? h('span', { class: 'kpi-card__unit' }, unit) : null),
          h('div', { class: 'kpi-card__foot' }, h('span', {}, foot)),
        );
      }

      function legend(text, color) {
        return h('span', { class: 'flex items-center gap-1 t-xs t-muted' },
          h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: color, display: 'inline-block' } }),
          text);
      }
    }

    function greetWord() {
      const hh = new Date().getHours();
      if (hh < 6) return '凌晨好';
      if (hh < 12) return '上午好';
      if (hh < 14) return '中午好';
      if (hh < 18) return '下午好';
      return '晚上好';
    }

    await load();
  },

  unmount() {},
};
