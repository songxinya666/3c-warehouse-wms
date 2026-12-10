/**
 * 数据工具 — 系统
 *
 * 演示系统的"电源插座"：
 *   · 看数据规模（哪些表有量、哪些是空的）
 *   · 一键生成完整业务链路演示数据（收货→上架→分配→拣货→复核→发运→异常→盘点）
 *   · 全量备份导出 / 导入恢复 / 清空重建
 * 所有破坏性操作都要输入确认文本，避免误点。
 */

import { h, clear, downloadText } from '../../core/utils.js?v=1.0.17';
import { db, sync, cloud, command } from '../../data/datastore.js?v=1.0.17';
import { ensureBootstrap } from '../../services/seedService.js?v=1.0.17';
import { generateDemo } from '../../services/demoDataService.js?v=1.0.17';
import { confirmDialog, dangerConfirm } from '../../ui/components/modal.js?v=1.0.17';
import { toast, ok, err, warn } from '../../ui/components/toast.js?v=1.0.17';
import { dateTime, compactNum } from '../../core/format.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { createCsvCard } from './csvTools.js?v=1.0.17';

/** 业务表分组，便于阅读 */
const GROUP_DICT = {
  base: 'A. 基础档案',
  inbound: 'B. 入库',
  outbound: 'C. 出库',
  inventory: 'D. 库存',
  exception: 'E. 异常',
  serial: 'F. 序列号',
  system: 'G. 系统',
};

const TABLE_GROUP = {
  zone: 'base', location: 'base', sku: 'base', supplier: 'base', customer: 'base', carrier: 'base',
  purchase_order: 'inbound', purchase_order_line: 'inbound', asn: 'inbound', asn_line: 'inbound',
  receipt: 'inbound', receipt_line: 'inbound', putaway_task: 'inbound', putaway_task_line: 'inbound',
  sales_order: 'outbound', sales_order_line: 'outbound', outbound_allocation: 'outbound',
  wave: 'outbound', wave_order: 'outbound', picking_task: 'outbound', picking_task_line: 'outbound',
  check_pack: 'outbound', shipment: 'outbound',
  inventory_lot: 'inventory', inventory_ledger: 'inventory', stock_freeze: 'inventory',
  move_order: 'inventory', move_order_line: 'inventory', adjust_order: 'inventory',
  adjust_order_line: 'inventory', stocktake_task: 'inventory', stocktake_line: 'inventory',
  exception_ticket: 'exception', exception_action: 'exception', alert_record: 'exception',
  serial_number: 'serial', serial_event: 'serial',
  operation_log: 'system', doc_status_log: 'system', system_config: 'system',
  user: 'system', role: 'system',
};

function mount(root, ctx) {
  void ctx;

  root.appendChild(h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, '数据工具'),
    h('div', { class: 'page-head__desc' }, '一键生成演示数据、重置、对账自检、导入导出'),
    h('div', { class: 'page-head__right' },
      h('button', { class: 'btn btn--sm', on: { click: () => navigate('/system/integrity') } }, '前往对账自检'),
      h('button', { class: 'btn btn--sm', on: { click: () => load() } }, '刷新'),
    ),
  ));

  const wrap = h('div', { class: 'dash-wrap', style: { paddingTop: 'var(--sp-3)' } });
  root.appendChild(wrap);

  async function load() {
    clear(wrap);
    wrap.appendChild(h('div', { class: 't-sm t-muted', style: { padding: '20px' } }, '正在统计各表数据量…'));

    const stats = await db.stats();
    clear(wrap);

    const total = stats.reduce((a, s) => a + s.rows, 0);
    const empty = stats.filter(s => !s.rows);
    const businessTables = stats.filter(s => TABLE_GROUP[s.table]);
    const businessRows = businessTables.reduce((a, s) => a + s.rows, 0);

    /* ---------- 概览 ---------- */
    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'kpi-grid' },
        statBox('数据表', String(stats.length), '张', `业务表 ${businessTables.length} 张`),
        statBox('总记录数', compactNum(total), '条', `业务数据 ${compactNum(businessRows)} 条`),
        statBox('空表', String(empty.length), '张',
          empty.length ? empty.slice(0, 3).map(s => s.cn || s.table).join('、') + (empty.length > 3 ? ' 等' : '') : '所有表均有数据',
          empty.length ? 'var(--c-warn, #b47100)' : ''),
        statBox('演示数据', '可用', '',
          '一键跑通收货→上架→分配→拣货→复核→发运，并附带盘点差异与异常闭环'),
      ),
    ));

    /* ---------- 操作卡 ---------- */
    const genCard = h('div', { class: 'card' },
      h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '演示数据生成')),
      h('div', { class: 'card__body' },
        h('div', { class: 't-xs t-muted', style: { lineHeight: 1.8, marginBottom: '10px' } },
          '按真实业务顺序跑通一遍主链路：采购下单 → 到货收货 → 质检 → 上架 → 销售下单 → 分配锁定 → 波次拣货 → 复核打包 → 发运。',
          h('br'),
          '同时制造少量可控异常（短拣、盘亏）与预警，让 KPI 看板、异常报表、序列号追溯都有真实数据可看。'),
        h('div', { class: 'flex gap-2' },
          h('button', {
            class: 'btn btn--primary btn--sm',
            on: { click: () => generateDemoData() },
          }, '生成演示数据'),
          h('button', { class: 'btn btn--sm', on: { click: () => resetBase() } }, '重建基础档案'),
        ),
        h('div', { class: 't-xs t-muted', style: { marginTop: '8px' } },
          '提示：生成演示数据会先清空业务单据，只保留基础档案（SKU / 库位 / 客户 / 供应商）；整个流程约 5~20 秒。'),
      ),
    );

    const fileInput = h('input', {
      type: 'file', accept: '.json,application/json', style: { display: 'none' },
      on: {
        change: e => {
          const f = e.target.files && e.target.files[0];
          if (f) importJson(f);
          e.target.value = '';
        },
      },
    });

    const backupCard = h('div', { class: 'card' },
      h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '备份与恢复')),
      h('div', { class: 'card__body' },
        h('div', { class: 't-xs t-muted', style: { lineHeight: 1.8, marginBottom: '10px' } },
          '导出为 JSON 快照（含全部表），可用于换机演示、答辩留档或回滚到某个状态。'),
        h('div', { class: 'flex gap-2', style: { flexWrap: 'wrap' } },
          h('button', { class: 'btn btn--sm', on: { click: () => exportJson() } }, '导出全量 JSON'),
          h('button', { class: 'btn btn--sm', on: { click: () => fileInput.click() } }, '导入 JSON 恢复'),
          h('button', { class: 'btn btn--sm btn--danger', on: { click: () => clearBusiness() } }, '清空业务数据'),
          h('button', { class: 'btn btn--sm btn--danger', on: { click: () => clearAll() } }, '清空全部数据'),
        ),
        fileInput,
      ),
    );

    const csvCard = createCsvCard({ onDone: () => load() });
    csvCard.style.gridColumn = '1 / -1';   // 通栏，避免右侧留一块空白

    /* ---------- 云端共享 ---------- */
    const s = sync.status();
    const c = cloud.status();
    const syncStateText = s.enabled && s.online
      ? `已连接（局域网共享） · 数据版本 v${s.version} · 本机待推送 ${s.pending} 批操作`
      : c.active
        ? `已连接（WorkBuddy 云服务） · 云端快照 v${c.version}${c.lastPushAt ? ' · 最近上传 ' + dateTime(c.lastPushAt) : ''}`
        : !s.enabled && !c.active
          ? '本地模式：数据仅保存在本机浏览器（离线单文件版 / 未连接任何云端）'
          : `未连接（${s.error || c.error || '网络异常'}）`;
    const cloudCard = h('div', { class: 'card' },
      h('div', { class: 'card__head' },
        h('div', { class: 'card__title' }, '云端共享 · 多人同一份数据'),
        h('div', { class: 'card__head-right t-xs t-muted' },
          (s.enabled && s.online) || c.active
            ? h('span', { style: { color: 'var(--c-success)' } }, '● 在线')
            : h('span', { style: { color: 'var(--c-danger)' } }, '● 离线'))),
      h('div', { class: 'card__body' },
        h('div', { class: 't-xs t-muted', style: { lineHeight: 1.8, marginBottom: '10px' } },
          '通过 node server.js（或 start.bat）打开时，局域网内所有人共享同一份数据，操作约 3 秒互相同步；',
          '线上发布站则通过 WorkBuddy 云服务保存整库快照——换设备打开同一链接，数据自动恢复。',
          h('br'), '当前状态：', h('span', { class: 't-mono' }, syncStateText)),
        h('div', { class: 'flex gap-2' },
          h('button', {
            class: 'btn btn--sm btn--primary',
            on: {
              click: async () => {
                try {
                  if (c.active) {
                    const r = await cloud.syncNow();
                    if (r.ok) { ok(`已上传快照到 WorkBuddy 云服务（v${r.version}，${r.rows} 行）`); load(); }
                    else err(`上传失败：${r.error || r.reason}`);
                  } else {
                    const r = await sync.syncNow();
                    if (r.ok) { ok(`已与局域网云端同步（版本 v${r.version}）`); load(); }
                    else warn('当前是本地模式，没有可同步的云端');
                  }
                } catch (e) { err(`同步失败：${e.message || e}`); }
              },
            },
          }, c.active ? '上传快照到云端' : '立即同步'),
          c.active ? h('button', {
            class: 'btn btn--sm',
            on: {
              click: async () => {
                try {
                  const r = await cloud.pull();
                  if (r.ok) { ok(`已从云端拉取快照（v${r.version}，${r.rows} 行）`); load(); }
                  else if (r.reason === 'EMPTY') warn('云端还没有快照，先上传一份');
                  else err(`拉取失败：${r.error || r.reason}`);
                } catch (e) { err(`拉取失败：${e.message || e}`); }
              },
            },
          }, '从云端拉取') : null,
        ),
      ),
    );
    cloudCard.style.gridColumn = '1 / -1';

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'grid-2' }, genCard, backupCard, cloudCard, csvCard),
    ));

    /* ---------- 分组明细 ---------- */
    const groups = new Map();
    for (const s of stats) {
      const g = TABLE_GROUP[s.table] || 'system';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s);
    }

    const rows = [];
    for (const [g, list] of groups) {
      const gRows = list.reduce((a, s) => a + s.rows, 0);
      rows.push(h('tr', { style: { background: 'var(--c-surface-3)' } },
        h('td', { colSpan: 3 },
          h('b', {}, GROUP_DICT[g] || g),
          h('span', { class: 't-xs t-muted', style: { marginLeft: '8px' } },
            `${list.length} 张表 · ${gRows} 条`))));
      for (const s of list) {
        rows.push(h('tr', {},
          h('td', {}, h('span', { class: 't-mono t-xs' }, s.table)),
          h('td', {}, s.cn || '-'),
          h('td', { style: { textAlign: 'right' } },
            s.rows ? h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, String(s.rows)) : h('span', { class: 't-muted' }, '0'))));
      }
    }

    wrap.appendChild(h('div', { class: 'dash-section' },
      h('div', { class: 'card' },
        h('div', { class: 'card__head' },
          h('div', { class: 'card__title' }, '各表数据量'),
          h('div', { class: 'card__head-right t-xs t-muted' }, `统计时间 ${dateTime(new Date())}`)),
        h('div', { class: 'table-wrap', style: { maxHeight: '360px', overflowY: 'auto' } },
          h('table', { class: 'dt', style: { width: '100%' } },
            h('thead', {}, h('tr', {},
              h('th', {}, '表名'), h('th', {}, '中文名'), h('th', { style: { textAlign: 'right' } }, '记录数'))),
            h('tbody', {}, rows))),
      ),
    ));
  }

  /* ============================ 操作实现 ============================ */

  async function generateDemoData() {
    const go = await confirmDialog({
      title: '生成演示数据',
      message: '将清空现有业务单据（保留 SKU / 库位 / 客户等基础档案），重建一条完整业务链路。',
      detail: '包含：3 批到货上架、10 张出库订单（已发运/待发运/中间态）、移库、带差异的循环盘点、报损调整、异常工单与预警。\n预计耗时 5~20 秒，期间请勿切换页面。',
      okText: '开始生成',
    });
    if (!go) return;

    const close = toast('正在生成演示数据…', 'info', { timeout: 600000 });
    try {
      const res = await generateDemo({ orders: 10 });
      close();
      const s = res.summary || {};
      ok('演示数据生成完成', {
        detail: `订单 ${s.orders} 张 · 发运 ${s.shipments} 单 · 拣货 ${s.pickings} 张 · 序列号 ${s.serials} 台 · 流水 ${s.ledger} 条 · 异常 ${s.exceptions} 张`,
        timeout: 6000,
      });
      await load();
    } catch (e) {
      close();
      console.error('[data] 生成演示数据失败', e);
      err('生成失败', { detail: String(e && e.message || e) });
    }
  }

  async function resetBase() {
    const go = await confirmDialog({
      title: '重建基础档案',
      message: '将重新写入 SKU、库位、客户、供应商、承运商、角色与用户等基础数据（按种子版本覆盖）。',
      detail: '已有业务单据不会被删除，但若其引用的基础档案发生变化，可能造成对账差异。',
      okText: '重建',
    });
    if (!go) return;
    try {
      await ensureBootstrap();
      ok('基础档案已重建');
      await load();
    } catch (e) {
      err('重建失败', { detail: String(e && e.message || e) });
    }
  }

  async function exportJson() {
    try {
      const dump = await db.exportAll();
      const name = `WMS备份_${dateTime(new Date()).replace(/[-: ]/g, '')}.json`;
      downloadText(name, JSON.stringify(dump), 'application/json');
      ok('已导出全量备份', { detail: name });
    } catch (e) {
      err('导出失败', { detail: String(e && e.message || e) });
    }
  }

  async function importJson(file) {
    const go = await dangerConfirm({
      title: '导入备份',
      message: `即将用「${file.name}」覆盖当前全部数据，此操作不可撤销。`,
      expect: 'IMPORT',
      expectLabel: '请输入 IMPORT 以确认',
      okText: '覆盖导入',
    });
    if (!go) return;

    try {
      const text = await file.text();
      const dump = JSON.parse(text);
      if (!dump || !dump.data) throw new Error('文件格式不正确：缺少 data 字段');
      const close = toast('正在导入…', 'info', { timeout: 600000 });
      await db.importAll(dump, { mode: 'replace' });
      close();
      ok('导入完成', { detail: '请刷新页面以重新加载数据', timeout: 5000 });
      await load();
    } catch (e) {
      console.error('[data] 导入失败', e);
      err('导入失败', { detail: String(e && e.message || e) });
    }
  }

  async function clearBusiness() {
    const go = await dangerConfirm({
      title: '清空业务数据（保留基础档案）',
      message: '将删除全部业务数据：库存批次、出入库单据、盘点、异常、序列号流水、KPI 统计与日志，工作台归零。',
      detail: '保留：SKU、库位、用户角色、客户/供应商/承运商等基础档案。\n局域网内其他设备会同步清空；云端快照约 10 秒后自动更新（之后所有数据由你自己在业务页面录入产生）。',
      expect: 'CLEAR',
      expectLabel: '请输入 CLEAR 以确认',
      okText: '清空业务数据',
    });
    if (!go) return;

    try {
      const res = await command('system.clearBusinessData');
      ok(`已清空业务数据（${res.tables} 张表，${res.cleared} 条记录），基础档案已保留`);
      // 立即把空快照推上云端，避免其他设备/下次打开被旧快照回灌
      try {
        if (cloud.active) {
          const r = await cloud.syncNow('clear-business');
          if (r && r.ok) ok(`云端快照已更新（v${r.version}）`);
        }
      } catch { /* 云端推送失败不阻断，markDirty 会重试 */ }
      await load();
    } catch (e) {
      err('清空失败', { detail: String(e && e.message || e) });
    }
  }

  async function clearAll() {
    const go = await dangerConfirm({
      title: '清空全部数据',
      message: '这会删除所有表的数据，包括基础档案与登录用户，页面将回到"首次打开"的空白状态。',
      detail: '建议先导出 JSON 备份。清空后需要重新初始化基础档案才能继续使用。',
      expect: 'RESET',
      expectLabel: '请输入 RESET 以确认',
      okText: '彻底清空',
    });
    if (!go) return;

    try {
      const stats = await db.stats();
      await db.clear(stats.map(s => s.table));
      warn('已清空全部数据，正在重建基础档案…');
      await ensureBootstrap();
      ok('已重置为初始状态', { detail: '基础档案已重建，业务数据为空' });
      await load();
    } catch (e) {
      err('清空失败', { detail: String(e && e.message || e) });
    }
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

  load();
}

export default {
  title: '数据工具',
  breadcrumb: ['系统管理', '数据工具'],
  mount,
  unmount() {},
};
