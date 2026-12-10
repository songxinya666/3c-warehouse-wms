/**
 * PDA 首页 — 手持作业入口
 *
 * 只暴露「手上真会去干的 5 件事」：收货、上架、拣货、复核、盘点。
 * 桌面端才有的建单、审核、报表不放到手持端，避免作业员误触。
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { store } from '../../core/store.js?v=1.0.17';
import { dateStr, dateTime } from '../../core/format.js?v=1.0.17';
import { getTodoCounts } from '../../services/statsService.js?v=1.0.17';
import { pdaPage, setPdaView, exitPda, emptyBox } from './pdaKit.js?v=1.0.17';

const TILES = [
  {
    name: '收货登记', desc: '扫码到货 · 录入实到 · 质检', path: '/pda/receive',
    icon: 'receive', badgeKey: 'receivingTodo',
  },
  {
    name: '上架作业', desc: '按推荐库位逐箱入位', path: '/pda/putaway',
    icon: 'putaway', badgeKey: 'putawayPending',
  },
  {
    name: '拣货作业', desc: '按库位顺序取货 · 扫 IMEI', path: '/pda/pick',
    icon: 'pick', badgeKey: 'pickingPending',
  },
  {
    name: '出库复核', desc: '逐单核对数量与序列号', path: '/pda/check',
    icon: 'check', badgeKey: 'checkPending',
  },
  {
    name: '盘点录入', desc: '扫库位录实盘数', path: '/pda/stocktake',
    icon: 'count', badgeKey: 'stocktakeCounting', wide: true,
  },
];

const ICONS = {
  receive: '<path d="M10 3v8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M6.4 8.2L10 11.8l3.6-3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 14.5v1.2a1.3 1.3 0 0 0 1.3 1.3h10.4a1.3 1.3 0 0 0 1.3-1.3v-1.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  putaway: '<path d="M10 16.5V8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M6.4 11.8L10 8.2l3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 5.5V4.3A1.3 1.3 0 0 1 4.8 3h10.4a1.3 1.3 0 0 1 1.3 1.3v1.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  pick: '<path d="M3.5 10h9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M9.5 6.4L13.1 10l-3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.5 4.5v11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  check: '<path d="M4.5 10.5l3.6 3.6L15.5 6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  count: '<rect x="4.5" y="3" width="11" height="14" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7.4 7.4h5.2M7.4 10.4h5.2M7.4 13.4h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
};

export default {
  title: 'PDA 手持作业',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '手持作业', back: null, right: dateStr(new Date()) });

    let counts = {};
    try {
      counts = await getTodoCounts();
    } catch (e) {
      console.warn('[pda] 待办计数失败', e);
    }

    const user = store.get('user');
    const role = store.get('role');
    const totalTodo = (counts.receivingTodo || 0) + (counts.putawayPending || 0)
      + (counts.pickingPending || 0) + (counts.checkPending || 0) + (counts.stocktakeCounting || 0);

    /* ---------- 问候卡 ---------- */
    const hello = h('div', { class: 'pda-home__hello' },
      h('div', { class: 'pda-home__hello-name' }, `${user ? user.user_name : '作业员'}，开工了`),
      h('div', { class: 'pda-home__hello-sub' },
        `${role ? role.role_name : '未选择角色'} · ${dateTime(new Date()).slice(5, 16)} · 今日待办 ${totalTodo} 项`),
      h('div', { class: 'pda-home__hello-stats' },
        h('div', { class: 'pda-home__stat' }, h('b', {}, String(counts.pickingPending || 0)), h('span', {}, '待拣货')),
        h('div', { class: 'pda-home__stat' }, h('b', {}, String(counts.putawayPending || 0)), h('span', {}, '待上架')),
        h('div', { class: 'pda-home__stat' }, h('b', {}, String(counts.checkPending || 0)), h('span', {}, '待复核')),
        h('div', { class: 'pda-home__stat' }, h('b', {}, String(counts.stocktakeCounting || 0)), h('span', {}, '待盘点'))));

    /* ---------- 作业入口 ---------- */
    const grid = h('div', { class: 'pda-grid' }, TILES.map(t => {
      const n = counts[t.badgeKey] || 0;
      return h('div', {
        class: 'pda-tile' + (t.wide ? ' pda-tile--wide' : ''),
        on: { click: () => ctx.navigate(t.path) },
      },
      h('span', { class: 'pda-tile__icon', html: `<svg viewBox="0 0 20 20" width="19" height="19">${ICONS[t.icon]}</svg>` }),
      h('span', { class: 'pda-tile__name' }, t.name),
      h('span', { class: 'pda-tile__desc' }, t.desc),
      n > 0 ? h('span', { class: 'pda-tile__badge' }, n > 99 ? '99+' : String(n)) : null);
    }));

    /* ---------- 底部说明（一行带过，别把入口挤出屏幕） ---------- */
    const tips = h('div', {
      class: 'pda-card__sn',
      style: { textAlign: 'center', marginTop: '10px', lineHeight: 1.7 },
    }, '与桌面端共用同一套数据 · 收货质检后自动生成上架任务 · 数量差异自动开异常单');

    // 直接用 .pda-body 滚动，不再套一层 .pda-home（否则会出现嵌套滚动条）
    ui.body.appendChild(hello);
    ui.body.appendChild(grid);
    ui.body.appendChild(tips);

    if (!totalTodo) {
      ui.body.appendChild(emptyBox('当前没有待办作业。可先回桌面端「数据工具」一键生成演示数据。', '返回桌面端', () => exitPda('/dashboard')));
    }

    /* ---------- 底部操作 ---------- */
    if (ui.foot) {
      const back = h('button', { class: 'btn', type: 'button' }, '返回桌面端');
      back.addEventListener('click', () => exitPda('/dashboard'));
      const refresh = h('button', { class: 'btn btn--primary', type: 'button' }, '刷新待办');
      refresh.addEventListener('click', () => ctx.refresh());
      ui.foot.appendChild(back);
      ui.foot.appendChild(refresh);
    }
  },

  unmount() {
    setPdaView(false);
  },
};
