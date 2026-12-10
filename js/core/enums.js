/**
 * enums.js — 状态枚举、字典、标签配色
 */

/** 标签色调 */
export const TONE = {
  NEUTRAL: 'neutral',
  INFO: 'info',
  WARN: 'warn',
  SUCCESS: 'success',
  DANGER: 'danger',
  FREEZE: 'freeze',
};

const S = (name, tone) => ({ name, tone });

/** 各单据状态字典：{ CODE: {name, tone} } */
export const PO_STATUS = {
  DRAFT: S('草稿', TONE.NEUTRAL),
  RELEASED: S('待到货', TONE.INFO),
  PARTIALLY_RECEIVED: S('部分到货', TONE.WARN),
  RECEIVED: S('已到货', TONE.SUCCESS),
  CLOSED: S('已关闭', TONE.NEUTRAL),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const ASN_STATUS = {
  DRAFT: S('草稿', TONE.NEUTRAL),
  SUBMITTED: S('已预约', TONE.INFO),
  ARRIVED: S('已到货', TONE.INFO),
  RECEIVING: S('收货中', TONE.INFO),
  RECEIVED: S('已收货', TONE.SUCCESS),
  CLOSED: S('已关闭', TONE.NEUTRAL),
  EXCEPTION_HOLD: S('异常挂起', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const RECEIPT_STATUS = {
  CREATED: S('已创建', TONE.NEUTRAL),
  IN_QC: S('质检中', TONE.INFO),
  QC_DONE: S('质检完成', TONE.INFO),
  PUTAWAY_PENDING: S('待上架', TONE.WARN),
  PUTAWAY_PARTIAL: S('部分上架', TONE.WARN),
  COMPLETED: S('已完成', TONE.SUCCESS),
  SUSPENDED: S('异常挂起', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const PUTAWAY_STATUS = {
  CREATED: S('待上架', TONE.WARN),
  IN_PROGRESS: S('上架中', TONE.INFO),
  COMPLETED: S('已上架', TONE.SUCCESS),
  SUSPENDED: S('异常挂起', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const SO_STATUS = {
  DRAFT: S('草稿', TONE.NEUTRAL),
  ALLOCATED: S('待分配', TONE.INFO),
  WAVED: S('已排波', TONE.INFO),
  PICKING: S('拣货中', TONE.INFO),
  PICKED: S('已拣货', TONE.INFO),
  CHECKED: S('已复核', TONE.INFO),
  PACKED: S('待发运', TONE.WARN),
  SHIPPED: S('已发运', TONE.SUCCESS),
  CLOSED: S('已关闭', TONE.NEUTRAL),
  EXCEPTION_HOLD: S('异常锁定', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const WAVE_STATUS = {
  CREATED: S('待拣货', TONE.WARN),
  RELEASED: S('已下发', TONE.INFO),
  PICKING: S('拣货中', TONE.INFO),
  PICKED: S('已拣货', TONE.INFO),
  CHECKING: S('复核中', TONE.INFO),
  COMPLETED: S('已完成', TONE.SUCCESS),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const PICKING_STATUS = {
  CREATED: S('待拣货', TONE.WARN),
  ASSIGNED: S('已分配', TONE.INFO),
  PICKING: S('拣货中', TONE.INFO),
  PICKED: S('已拣货', TONE.SUCCESS),
  SHORT_PICKED: S('短拣异常', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const CHECK_STATUS = {
  CREATED: S('待复核', TONE.WARN),
  CHECKING: S('复核中', TONE.INFO),
  CHECKED: S('复核通过', TONE.SUCCESS),
  PACKED: S('已打包', TONE.SUCCESS),
  COMPLETED: S('已完成', TONE.NEUTRAL),
  REJECTED: S('复核不符', TONE.DANGER),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const SHIPMENT_STATUS = {
  CREATED: S('待发运', TONE.WARN),
  SHIPPED: S('已发运', TONE.SUCCESS),
  SIGNED: S('已签收', TONE.NEUTRAL),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const EXCEPTION_STATUS = {
  OPEN: S('待处理', TONE.WARN),
  CLAIMED: S('已领取', TONE.INFO),
  PROCESSING: S('处理中', TONE.INFO),
  PENDING_VERIFY: S('待核查', TONE.FREEZE),
  CLOSED: S('已关闭', TONE.SUCCESS),
  CANCELLED: S('已作废', TONE.NEUTRAL),
};

export const STOCKTAKE_STATUS = {
  CREATED: S('待盘点', TONE.WARN),
  ASSIGNED: S('已分配', TONE.INFO),
  COUNTING: S('盘点中', TONE.INFO),
  COUNTED: S('初盘完成', TONE.INFO),
  REVIEWED: S('差异已审核', TONE.WARN),
  ADJUSTED: S('已过账', TONE.SUCCESS),
  CLOSED: S('已关闭', TONE.NEUTRAL),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const FREEZE_STATUS = {
  ACTIVE: S('冻结中', TONE.FREEZE),
  RELEASED: S('已解冻', TONE.NEUTRAL),
};

export const MOVE_STATUS = {
  DRAFT: S('草稿', TONE.NEUTRAL),
  SUBMITTED: S('待执行', TONE.WARN),
  EXECUTED: S('已执行', TONE.SUCCESS),
  CANCELLED: S('已取消', TONE.NEUTRAL),
};

export const ADJUST_STATUS = {
  DRAFT: S('草稿', TONE.NEUTRAL),
  SUBMITTED: S('待审批', TONE.WARN),
  APPROVED: S('已审批', TONE.INFO),
  EXECUTED: S('已执行', TONE.SUCCESS),
  REJECTED: S('已驳回', TONE.DANGER),
};

export const ALERT_STATUS = {
  OPEN: S('未处理', TONE.WARN),
  IGNORED: S('已忽略', TONE.NEUTRAL),
  RESOLVED: S('已解除', TONE.SUCCESS),
};

/** 退货单状态（退货换新） */
export const RETURN_STATUS = {
  PENDING: S('待取货/待补发', TONE.WARN),
  REPLACED: S('已换新', TONE.SUCCESS),
  CLOSED: S('已结案', TONE.NEUTRAL),
  CANCELLED: S('已撤销', TONE.NEUTRAL),
};

/** 库存状态（台账维度，非冻结） */
export const STOCK_STATUS = {
  PENDING_PUTAWAY: S('待上架', TONE.WARN),
  QC_HOLD: S('待检', TONE.FREEZE),
  GOOD: S('良品', TONE.SUCCESS),
  DAMAGED: S('不良品', TONE.DANGER),
  RETURN_HOLD: S('退货待检', TONE.FREEZE),
};

/** 序列号状态 */
export const SN_STATUS = {
  IN_STOCK: S('在库', TONE.SUCCESS),
  ALLOCATED: S('已锁定', TONE.FREEZE),
  PICKED: S('已拣', TONE.INFO),
  SHIPPED: S('已出库', TONE.NEUTRAL),
  QC_HOLD: S('待检', TONE.FREEZE),
  RETURNED: S('已退回', TONE.WARN),
  SCRAPPED: S('已报废', TONE.DANGER),
};

/** 异动类型（流水 biz_type） */
export const BIZ_TYPES = {
  RECEIVE: '收货入库',
  PUTAWAY: '上架入账',
  LOCK: '库存锁定',
  UNLOCK: '释放锁定',
  SHIP: '发运出库',
  PICK: '拣货出库',
  MOVE_OUT: '移库移出',
  MOVE_IN: '移库移入',
  FREEZE: '库存冻结',
  UNFREEZE: '库存解冻',
  ADJUST_IN: '盘盈/报溢',
  ADJUST_OUT: '盘亏/报损',
  STOCKTAKE_IN: '盘点盘盈',
  STOCKTAKE_OUT: '盘点盘亏',
  QC_TRANSFER: '质检状态转移',
  REJECT: '拒收退回',
  RETURN_OUT: '退货出库',
};

/** 异常大类枚举 */
export const EXC_TYPE = {
  INBOUND_DIFF: { name: '入库数量差异', cat: 'INBOUND' },
  INBOUND_DAMAGE: { name: '入库外观破损', cat: 'INBOUND' },
  INBOUND_BATCH: { name: '入库批次不符', cat: 'INBOUND' },
  QC_NG: { name: '质检不合格', cat: 'INBOUND' },
  PICK_DIFF: { name: '拣货差异', cat: 'OUTBOUND' },
  CHECK_DIFF: { name: '复核不符', cat: 'OUTBOUND' },
  PACK_DAMAGE: { name: '包装破损', cat: 'OUTBOUND' },
  STOCK_DIFF: { name: '盘点差异', cat: 'INVENTORY' },
  LOC_OVERFLOW: { name: '库位溢出', cat: 'INVENTORY' },
  SLOW_MOVE: { name: '库存呆滞', cat: 'INVENTORY' },
  OTHER: { name: '其他异常', cat: 'INVENTORY' },
};

/** 统一取状态字典 */
export const STATUS_DICT = {
  PO: PO_STATUS,
  ASN: ASN_STATUS,
  RECEIPT: RECEIPT_STATUS,
  PUTAWAY: PUTAWAY_STATUS,
  SO: SO_STATUS,
  WAVE: WAVE_STATUS,
  PICKING: PICKING_STATUS,
  CHECK: CHECK_STATUS,
  SHIPMENT: SHIPMENT_STATUS,
  EXCEPTION: EXCEPTION_STATUS,
  STOCKTAKE: STOCKTAKE_STATUS,
  FREEZE: FREEZE_STATUS,
  MOVE: MOVE_STATUS,
  ADJUST: ADJUST_STATUS,
  RETURN: RETURN_STATUS,
  ALERT: ALERT_STATUS,
  STOCK: STOCK_STATUS,
  SN: SN_STATUS,
};

/** 取状态中文名 */
export function statusName(docType, code) {
  const d = STATUS_DICT[docType];
  return (d && d[code] && d[code].name) || code || '-';
}

/** 取状态色调 */
export function statusTone(docType, code) {
  const d = STATUS_DICT[docType];
  return (d && d[code] && d[code].tone) || TONE.NEUTRAL;
}

/** 按 code 反查名称（通用字典） */
export function dictName(list, code) {
  const item = (list || []).find(x => x.code === code);
  return item ? item.name : (code || '-');
}

export const CATEGORY_DICT = {
  PHONE: '手机',
  WATCH: '智能手表',
  EARPHONE: '耳机',
  CHARGER: '充电器/配件',
};

export const ZONE_TYPE_DICT = {
  RECEIVING: '收货区',
  STORAGE: '存储区',
};

export const LOC_TYPE_DICT = {
  STAGING: '收货暂存位',
  STORAGE: '存储位',
};

export const ABC_DICT = { A: 'A 类', B: 'B 类', C: 'C 类' };

export const CHANNEL_DICT = {
  ECOM: '电商',
  STORE: '门店',
  DEALER: '经销商',
};

export const ADJUST_TYPE_DICT = {
  LOSS: '报损',
  GAIN: '报溢',
  CORRECT: '纠错',
};

export const FREEZE_SCOPE_DICT = {
  SKU: '按 SKU',
  BATCH: '按批次',
  LOCATION: '按库位',
};

export const STOCKTAKE_TYPE_DICT = {
  CYCLE: '循环盘点',
  FULL: '全盘',
  SPOT: '抽盘',
};

export const STOCKTAKE_SCOPE_DICT = {
  ZONE: '按库区',
  CATEGORY: '按品类',
  ABC: '按 ABC 分类',
  LOCATION: '按库位',
  ALL: '全仓',
};
