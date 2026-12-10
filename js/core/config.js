/**
 * config.js — 全局配置与常量
 */

export const APP = {
  name: '3C 成品仓仓储管理系统',
  shortName: 'WMS',
  version: '1.0.17',
  warehouse: { code: 'SUZ-01', name: '苏州 3C 成品仓', city: '苏州' },
  db: { name: 'wms_db', version: 3, adapter: 'idb' }, // adapter: idb | memory | http
  seedVersion: 'seed-v4',
  devMode: true,
};

/**
 * WorkBuddy 云服务 publicConfig（由平台 activate 返回；publishableKey 仅标识应用、无权限，
 * 服务端按来源域名精确校验，可随前端源码分发）
 */
export const CLOUD = {
  endpoint: 'https://wms-3c-warehouse.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_1XK30SVndRGYOq5Y2uQHL6_PLgNVzu54FiBb41BVQa0NABDCr51zcRY',
};

/** 业务阈值（可在「系统参数」页调整，写入 system_config 后热生效） */
export const THRESHOLDS = {
  /** 收货实到与 ASN 差异超过该比率 → 自动生成入库异常并暂停上架 */
  inboundDiffRate: 0.05,
  /** 盘点差异容差：按 ABC 分类分级判断 */
  stocktakeTolerance: { A: 0.0, B: 0.01, C: 0.02 },
  /** 库位预警占用率 */
  locationWarnRate: 0.9,
  /** 异常超时小时数（用于预警） */
  exceptionTimeoutHours: 24,
  /** 预警低库存系数（低于安全库存的该倍数即预警） */
  lowStockFactor: 1.0,
};

/** 单号前缀 */
export const SEQ_PREFIX = {
  PO: 'PO',
  ASN: 'ASN',
  RECEIPT: 'RCV',
  PUTAWAY: 'PUT',
  RETURN: 'RTV',
  SO: 'SO',
  WAVE: 'WV',
  PICKING: 'PK',
  CHECK: 'CK',
  SHIPMENT: 'SHP',
  MOVE: 'MV',
  ADJUST: 'ADJ',
  STOCKTAKE: 'ST',
  FREEZE: 'FRZ',
  EXCEPTION: 'EXC',
  ALERT: 'ALT',
};

/** 单据类型中文名 */
export const DOC_TYPES = {
  PO: '采购订单',
  ASN: 'ASN 预约单',
  RECEIPT: '收货单',
  PUTAWAY: '上架任务',
  SO: '出库订单',
  WAVE: '拣货波次',
  PICKING: '拣货任务',
  CHECK: '复核单',
  SHIPMENT: '发运单',
  MOVE: '移库单',
  ADJUST: '库存调整单',
  STOCKTAKE: '盘点任务',
  FREEZE: '冻结单',
  EXCEPTION: '异常工单',
};

/** 权限点：模块.功能.动作 */
export const PERM_GROUPS = [
  { code: 'base', name: '基础资料', perms: [
    { code: 'base.sku.view', name: '查看 SKU 档案' },
    { code: 'base.sku.write', name: '维护 SKU 档案' },
    { code: 'base.location.view', name: '查看库位档案' },
    { code: 'base.location.write', name: '维护库位档案' },
    { code: 'base.user.view', name: '查看用户与角色' },
    { code: 'base.user.write', name: '维护用户与角色' },
  ]},
  { code: 'inbound', name: '入库管理', perms: [
    { code: 'inbound.po.view', name: '查看采购订单' },
    { code: 'inbound.po.write', name: '录入/下达采购订单' },
    { code: 'inbound.asn.view', name: '查看 ASN 预约单' },
    { code: 'inbound.asn.write', name: '创建 ASN 预约单' },
    { code: 'inbound.arrival.view', name: '查看入库预检' },
    { code: 'inbound.arrival.write', name: '入库预检/质检' },
    { code: 'inbound.putaway.view', name: '查看上架作业' },
    { code: 'inbound.putaway.write', name: '上架确认' },
    { code: 'inbound.return.view', name: '查看退货单' },
    { code: 'inbound.return.write', name: '处理退货单' },
  ]},
  { code: 'outbound', name: '出库管理', perms: [
    { code: 'outbound.order.view', name: '查看出库订单' },
    { code: 'outbound.order.write', name: '创建出库订单' },
    { code: 'outbound.wave.view', name: '查看波次' },
    { code: 'outbound.wave.write', name: '生成波次' },
    { code: 'outbound.picking.view', name: '查看拣货作业' },
    { code: 'outbound.picking.write', name: '拣货确认' },
    { code: 'outbound.check.view', name: '查看复核' },
    { code: 'outbound.check.write', name: '复核/打包' },
    { code: 'outbound.ship.view', name: '查看发运' },
    { code: 'outbound.ship.write', name: '发运确认' },
  ]},
  { code: 'inventory', name: '在库管理', perms: [
    { code: 'inventory.move.view', name: '查看移库' },
    { code: 'inventory.move.write', name: '执行移库' },
    { code: 'inventory.stocktake.view', name: '查看盘点' },
    { code: 'inventory.stocktake.write', name: '盘点录入/过账' },
    { code: 'inventory.freeze.view', name: '查看冻结' },
    { code: 'inventory.freeze.write', name: '冻结/解冻' },
    { code: 'inventory.adjust.view', name: '查看调整' },
    { code: 'inventory.adjust.write', name: '库存调整' },
  ]},
  { code: 'exception', name: '异常管理', perms: [
    { code: 'exception.ticket.view', name: '查看异常工单' },
    { code: 'exception.ticket.write', name: '登记/处理异常' },
  ]},
  { code: 'query', name: '查询统计', perms: [
    { code: 'query.picking.view', name: '拣货结果查询' },
    { code: 'query.check.view', name: '复核结果查询' },
    { code: 'query.move.view', name: '移库历史查询' },
    { code: 'query.exception.view', name: '异常查询统计' },
    { code: 'query.kpi.view', name: '仓储 KPI 看板' },
    { code: 'query.ledger.view', name: '出入库流水报表' },
    { code: 'query.sn.view', name: '序列号追溯' },
  ]},
  { code: 'system', name: '系统管理', perms: [
    { code: 'system.log.view', name: '查看操作日志' },
    { code: 'system.data.view', name: '数据工具' },
    { code: 'system.data.write', name: '生成/重置演示数据' },
  ]},
];

export const ALL_PERMS = PERM_GROUPS.flatMap(g => g.perms.map(p => p.code));

/** 内置角色（首次初始化写入 role 表） */
export const DEFAULT_ROLES = [
  {
    role_code: 'SUPERVISOR',
    role_name: '仓库主管',
    description: '全部业务权限 + 系统配置',
    perms: ['*'],
  },
  {
    role_code: 'RECEIVER',
    role_name: '收货员',
    description: '入库全流程 + 库存查看 + 查询统计',
    perms: [
      'base.sku.view', 'base.location.view',
      'inbound.*',
      'inventory.freeze.view', 'inventory.stocktake.view',
      'exception.ticket.view', 'exception.ticket.write',
      'query.*', 'system.log.view',
    ],
  },
  {
    role_code: 'PICKER',
    role_name: '拣货员',
    description: '出库拣货与复核作业 + 查询统计',
    perms: [
      'outbound.picking.*', 'outbound.check.*', 'outbound.ship.view',
      'inventory.stocktake.view', 'inventory.stocktake.write',
      'exception.ticket.view',
      'query.*',
    ],
  },
  {
    role_code: 'KEEPER',
    role_name: '理货员',
    description: '在库作业 + 异常处理 + 查询统计',
    perms: [
      'base.*.view',
      'inbound.*.view', 'inbound.return.*', 'outbound.*.view',
      'inventory.*',
      'exception.*',
      'query.*', 'system.log.view',
    ],
  },
  {
    role_code: 'CHECKER',
    role_name: '复核员',
    description: '只做复核打包与发运，看不到入库与库存调整',
    perms: [
      'base.sku.view', 'base.location.view',
      'outbound.*.view', 'outbound.check.write', 'outbound.ship.write',
      'exception.ticket.view', 'exception.ticket.write',
      'query.check.view', 'query.picking.view', 'query.sn.view',
    ],
  },
  {
    role_code: 'VIEWER',
    role_name: '只读访客',
    description: '只能看，不能改：报表、查询、序列号追溯',
    perms: [
      'base.*.view',
      'inbound.*.view', 'outbound.*.view', 'inventory.*.view',
      'exception.ticket.view',
      'query.*', 'system.log.view',
    ],
  },
];

/** 库区类型（拣货 / 发货为作业区域，不设库位） */
export const ZONE_TYPES = [
  { code: 'RECEIVING', name: '收货区' },
  { code: 'STORAGE', name: '存储区' },
];

/** 库位类型 */
export const LOC_TYPES = [
  { code: 'STAGING', name: '收货暂存位' },
  { code: 'STORAGE', name: '存储位' },
];

/** 品类 */
export const CATEGORIES = [
  { code: 'PHONE', name: '手机', serial: true },
  { code: 'WATCH', name: '智能手表', serial: true },
  { code: 'EARPHONE', name: '耳机', serial: false },
  { code: 'CHARGER', name: '充电器/配件', serial: false },
];

/** 异常大类 / 细类 */
export const EXC_CATEGORIES = {
  INBOUND: { name: '入库异常', types: ['数量差异', '外观破损', '批次不符', '质检不合格'] },
  OUTBOUND: { name: '出库异常', types: ['拣货差异', '复核不符', '包装破损'] },
  INVENTORY: { name: '在库异常', types: ['盘点差异', '库位溢出', '库存呆滞'] },
};

/**
 * 异常处理方式 → 库存动作映射
 * cat：适用异常大类（INBOUND 入库类 / OUTBOUND 出库类 / BOTH 通用），处理弹窗按此过滤
 */
export const HANDLE_TYPES = [
  { code: 'ACCEPT_AS_IS', name: '按实收上架', desc: '以实收数量入账，差异量结案', needQty: false, cat: 'INBOUND' },
  { code: 'REJECT_RETURN', name: '拒收退回', desc: '按不良品优先扣减，整单退回供应商', needQty: true, cat: 'INBOUND' },
  { code: 'RETURN_EXCHANGE', name: '退换（退货换新）', desc: '不良品退回供应商换新，生成退货单待补发', needQty: true, cat: 'INBOUND' },
  { code: 'REPICK', name: '补拣完成', desc: '从原库位补拣差额，补齐后放行', needQty: true, cat: 'OUTBOUND' },
  { code: 'ORDER_QTY_CHANGE', name: '订单改量', desc: '按实拣数量修改订单并释放差额锁定', needQty: false, cat: 'OUTBOUND' },
  { code: 'SCRAP', name: '报损处理', desc: '按不良品优先扣减，记损失金额', needQty: true, cat: 'BOTH' },
  { code: 'RECONCILE', name: '调账结案', desc: '以实存数量为准过账，生成调整流水', needQty: true, cat: 'BOTH' },
  { code: 'PENDING_CHECK', name: '待核查', desc: '不做库存动作，转人工核查（不可关闭）', needQty: false, cat: 'BOTH' },
];

/**
 * 包装耗材（京东 WMMS 口径）
 * 号数越小规格越小：防水袋 2/3/5/6 号，纸箱 2/3/5/6 号
 * 复核 / 打包一律从这里下拉选择，避免手填导致格式不一
 */
export const CONSUMABLES = [
  { value: '2号防水袋', label: '2号防水袋' },
  { value: '3号防水袋', label: '3号防水袋' },
  { value: '5号防水袋', label: '5号防水袋' },
  { value: '6号防水袋', label: '6号防水袋' },
  { value: '2号箱', label: '2号箱' },
  { value: '3号箱', label: '3号箱' },
  { value: '5号箱', label: '5号箱' },
  { value: '6号箱', label: '6号箱' },
];

/** 默认耗材：中号箱，日常发货最常用 */
export const DEFAULT_CONSUMABLE = '5号箱';

/** 旧耗材名 → 现行耗材（历史单据展示与数据迁移共用） */
export const CONSUMABLE_LEGACY_MAP = {
  '标准纸箱': '5号箱',
  '加厚纸箱': '6号箱',
  '气泡袋': '3号防水袋',
  '气泡袋（小件）': '3号防水袋',
  '防静电袋+纸箱': '3号箱',
  '防静电袋 + 纸箱': '3号箱',
  '防静电袋 + 三层瓦楞纸箱': '3号箱',
  '防水袋': '3号防水袋',
  '纸箱': '5号箱',
};

/** 展示用：把手填或历史遗留的耗材名统一到现行写法 */
export function consumableLabel(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '-';
  return CONSUMABLE_LEGACY_MAP[v] || v;
}
