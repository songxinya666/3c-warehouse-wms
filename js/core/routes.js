/**
 * routes.js — 路由表 + 菜单树（同源，避免"加了页面忘了加菜单"）
 *
 * 页面模块契约：
 *   export default {
 *     title, breadcrumb,
 *     async mount(root, ctx) {}   // ctx: { route, params, query, navigate, refresh }
 *     unmount() {}
 *   }
 */

const p = m => () => import(`../pages/${m}.js?v=1.0.17`);

export const MENU = [
  {
    key: 'dashboard',
    name: '工作台',
    icon: 'home',
    items: [
      { path: '/dashboard', title: '仓储工作台', short: '工作台', perm: null, load: p('dashboard/dashboard'), desc: '全局 KPI 概览与今日待办' },
    ],
  },
  {
    key: 'base',
    name: '基础资料',
    icon: 'box',
    items: [
      {
        path: '/base/sku', title: 'SKU 档案', short: 'SKU 档案', perm: 'base.sku.view', load: p('base/sku'),
        desc: '3C 数码商品主数据：品类、成本、安全库存、ABC 分类、序列号管理标识',
      },
      {
        path: '/base/location', title: '库位档案', short: '库位档案', perm: 'base.location.view', load: p('base/location'),
        desc: '收货区暂存位与存储区货位，容量与拣货序号',
      },
      {
        path: '/base/partner', title: '往来单位与用户', short: '往来单位', perm: 'base.user.view', load: p('base/partner'),
        desc: '供应商、客户、承运商档案与用户角色权限',
      },
    ],
  },
  {
    key: 'inbound',
    name: '入库管理',
    icon: 'in',
    items: [
      {
        path: '/inbound/po', title: '采购订单录入', short: '采购订单', perm: 'inbound.po.view', load: p('inbound/po'),
        desc: '入库源头单据。创建后状态为待到货，不影响正式库存',
      },
      {
        path: '/inbound/asn', title: '新增 ASN 预约单', short: 'ASN 预约', perm: 'inbound.asn.view', load: p('inbound/asn'),
        desc: '到货预约，提交后预分配收货区暂存库位',
      },
      {
        path: '/inbound/arrival', title: '入库预检', short: '入库预检', perm: 'inbound.arrival.view', load: p('inbound/arrival'),
        desc: '登记实到数量并做收货质检；差异超 ±5% 自动生成异常并暂停上架',
      },
      {
        path: '/inbound/putaway', title: '上架作业', short: '上架作业', perm: 'inbound.putaway.view', load: p('inbound/putaway'),
        desc: '生成上架任务、推荐存储库位、确认上架后正式入账',
      },
      {
        path: '/inbound/return', title: '退货单', short: '退货单', perm: 'inbound.return.view', load: p('inbound/return'),
        desc: '退货换新生成的 RTV 单据，跟踪供应商待补发；换新货到仓走 ASN 正常入库',
      },
    ],
  },
  {
    key: 'outbound',
    name: '出库管理',
    icon: 'out',
    items: [
      {
        path: '/outbound/order', title: '新增出库订单', short: '出库订单', perm: 'outbound.order.view', load: p('outbound/order'),
        desc: '提交即校验可用库存，按 FIFO 锁定批次并绑定库位',
      },
      {
        path: '/outbound/wave', title: '生成拣货波次', short: '拣货波次', perm: 'outbound.wave.view', load: p('outbound/wave'),
        desc: '勾选多张待分配订单合并成波次，汇总拣货总量并生成拣货任务',
      },
      {
        path: '/outbound/picking', title: '拣货完成确认', short: '拣货确认', perm: 'outbound.picking.view', load: p('outbound/picking'),
        desc: '录入实拣数量；实拣≠应拣自动生成异常并锁定订单，禁止进入复核',
      },
      {
        path: '/outbound/check', title: '出库复核', short: '出库复核', perm: 'outbound.check.view', load: p('outbound/check'),
        desc: '比对订单与实拣数量，序列号逐台校验',
      },
      {
        path: '/outbound/pack', title: '打包确认', short: '打包确认', perm: 'outbound.check.view', load: p('outbound/pack'),
        desc: '录入耗材、箱数与重量，生成打包记录',
      },
      {
        path: '/outbound/ship', title: '发运确认', short: '发运确认', perm: 'outbound.ship.view', load: p('outbound/ship'),
        desc: '唯一正式扣减库存的入口：扣台账、释放锁定、写流水、刷 KPI',
      },
    ],
  },
  {
    key: 'inventory',
    name: '在库管理',
    icon: 'stack',
    items: [
      {
        path: '/inventory/move', title: '新增移库单', short: '移库', perm: 'inventory.move.view', load: p('inventory/move'),
        desc: '校验源库位库存与目标库位容量，生成移库异动记录',
      },
      {
        path: '/inventory/stocktake-generate', title: '循环盘点任务生成', short: '盘点生成', perm: 'inventory.stocktake.view', load: p('inventory/stocktake-generate'),
        desc: '按库区 / 品类 / ABC 分类 / 盘点周期生成任务，自动带出账存数量',
      },
      {
        path: '/inventory/stocktake-count', title: '盘点单录入', short: '盘点录入', perm: 'inventory.stocktake.view', load: p('inventory/stocktake-count'),
        desc: '录入实盘数量，自动计算账实差异与差异率',
      },
      {
        path: '/inventory/stocktake-exec', title: '循环盘点执行', short: '盘点审核', perm: 'inventory.stocktake.view', load: p('inventory/stocktake-exec'),
        desc: '按 ABC 分级审核差异，通过后过账并重算盘点准确率',
      },
      {
        path: '/inventory/freeze', title: '库存冻结', short: '库存冻结', perm: 'inventory.freeze.view', load: p('inventory/freeze'),
        desc: '按 SKU + 批次 + 库位冻结，只扣可用库存，不动在库与库位占用',
      },
      {
        path: '/inventory/unfreeze', title: '库存解冻', short: '库存解冻', perm: 'inventory.freeze.view', load: p('inventory/unfreeze'),
        desc: '解冻后恢复可用状态，重新参与订单分配',
      },
      {
        path: '/inventory/adjust', title: '库存调整单', short: '库存调整', perm: 'inventory.adjust.view', load: p('inventory/adjust'),
        desc: '报损 / 报溢 / 纠错，审批通过后执行并生成调整流水',
      },
    ],
  },
  {
    key: 'exception',
    name: '异常管理',
    icon: 'alert',
    items: [
      {
        path: '/exception/register', title: '异常单登记', short: '异常登记', perm: 'exception.ticket.view', load: p('exception/register'),
        desc: '手动登记异常，与系统自动触发共用同一工单池',
      },
      {
        path: '/exception/handle', title: '异常处理执行', short: '异常处理', perm: 'exception.ticket.view', load: p('exception/handle'),
        desc: '7 种预设处理方式，执行后自动解锁关联单据并同步库存',
      },
    ],
  },
  {
    key: 'query',
    name: '查询统计',
    icon: 'chart',
    items: [
      {
        path: '/query/picking', title: '拣货结果查询', short: '拣货结果', perm: 'query.picking.view', load: p('query/picking'),
        desc: '按波次号、订单号、SKU、时间、作业状态筛选',
      },
      {
        path: '/query/check', title: '客户订单复核结果查询', short: '复核/打包查询', perm: 'query.check.view', load: p('query/check'),
        desc: '按订单号、客户、时间、复核状态筛选',
      },
      {
        path: '/query/move', title: '移库历史查询', short: '移库历史', perm: 'query.move.view', load: p('query/move'),
        desc: '按 SKU、库区、时间筛选',
      },
      {
        path: '/query/exception', title: '异常记录查询', short: '异常记录', perm: 'query.exception.view', load: p('query/exception'),
        desc: '按类型、状态、时间筛选异常工单明细',
      },
      {
        path: '/query/exception-stat', title: '异常统计报表', short: '异常统计', perm: 'query.exception.view', load: p('query/exception-stat'),
        desc: '按异常类型、处理状态、处理时效统计',
      },
      {
        path: '/query/kpi', title: '仓储 KPI 看板', short: 'KPI 看板', perm: 'query.kpi.view', load: p('query/kpi'),
        desc: '全局自动联动刷新的 8 项核心指标，每项标注口径公式',
      },
      {
        path: '/query/ledger', title: '出入库流水总报表', short: '流水总报表', perm: 'query.ledger.view', load: p('query/ledger'),
        desc: '全量库存异动流水，含变动后结存',
      },
      {
        path: '/query/sn', title: '序列号追溯', short: '序列号追溯', perm: 'query.sn.view', load: p('query/sn'),
        desc: '扫 IMEI 查看从收货到发运的完整轨迹',
      },
    ],
  },
  {
    key: 'system',
    name: '系统管理',
    icon: 'gear',
    items: [
      {
        path: '/system/log', title: '操作日志', short: '操作日志', perm: 'system.log.view', load: p('system/log'),
        desc: '全量写操作留痕，可查看字段级 before / after',
      },
      {
        path: '/system/data', title: '数据工具', short: '数据工具', perm: 'system.data.view', load: p('system/data'),
        desc: '一键生成演示数据、重置、对账自检、导入导出',
      },
      {
        path: '/system/integrity', title: '数据对账自检', short: '对账自检', perm: 'system.data.view', load: p('system/integrity'),
        desc: '锁定守恒 / 流水守恒 / 序列号守恒 等 5 项不变式校验',
      },
    ],
  },
];

/** 扁平路由表 */
export const ROUTES = MENU.flatMap(g =>
  g.items.map(it => ({
    ...it,
    group: g.key,
    groupName: g.name,
    breadcrumb: g.key === 'dashboard' ? ['工作台'] : [g.name, it.title],
  })),
).concat([
  { path: '/login', title: '选择角色登录', perm: null, load: p('common/login'), hidden: true, group: 'common', breadcrumb: ['登录'] },
  { path: '/pda', title: 'PDA 手持作业', perm: null, load: p('pda/home'), hidden: true, group: 'pda', breadcrumb: ['PDA 手持作业'] },
  { path: '/pda/receive', title: 'PDA 收货', perm: null, load: p('pda/receive'), hidden: true, group: 'pda', breadcrumb: ['PDA', '收货'] },
  { path: '/pda/putaway', title: 'PDA 上架', perm: null, load: p('pda/putaway'), hidden: true, group: 'pda', breadcrumb: ['PDA', '上架'] },
  { path: '/pda/pick', title: 'PDA 拣货', perm: null, load: p('pda/pick'), hidden: true, group: 'pda', breadcrumb: ['PDA', '拣货'] },
  { path: '/pda/check', title: 'PDA 复核', perm: null, load: p('pda/check'), hidden: true, group: 'pda', breadcrumb: ['PDA', '复核'] },
  { path: '/pda/stocktake', title: 'PDA 盘点', perm: null, load: p('pda/stocktake'), hidden: true, group: 'pda', breadcrumb: ['PDA', '盘点'] },
]);

export const ROUTE_MAP = new Map(ROUTES.map(r => [r.path, r]));

/** 默认首页 */
export const HOME_PATH = '/dashboard';

export function findRoute(path) {
  return ROUTE_MAP.get(path) || null;
}

/** 菜单项对应的待办计数 key（供左侧红点使用） */
export const TODO_MAP = {
  '/inbound/arrival': ['receivingTodo'],
  '/inbound/putaway': ['putawayPending'],
  '/outbound/wave': ['soAllocated'],
  '/outbound/picking': ['pickingPending'],
  '/outbound/check': ['checkPending'],
  '/outbound/ship': ['shipPending'],
  '/inventory/stocktake-count': ['stocktakeCounting'],
  '/exception/handle': ['exceptionOpen'],
};
