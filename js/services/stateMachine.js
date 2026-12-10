/**
 * stateMachine.js — 表驱动状态机
 *
 * 设计原则：
 *  1. 所有合法流转必须在 EDGES 中声明，页面不得自行 if (status === ...) 判断
 *  2. 终态必须声明 releaseOn，由 transition() 统一执行资源释放
 *  3. 非法流转抛 ILLEGAL_TRANSITION
 */

import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { STATUS_DICT } from '../core/enums.js?v=1.0.17';

const E = (from, action, to, note = '') => ({ from, action, to, note });

/** 各单据类型的流转表 */
export const EDGES = {
  PO: [
    E('DRAFT', 'RELEASE', 'RELEASED', '下达采购订单'),
    E('DRAFT', 'CANCEL', 'CANCELLED'),
    E('RELEASED', 'RECEIVE', 'PARTIALLY_RECEIVED', '部分到货'),
    E('RELEASED', 'RECEIVE_ALL', 'RECEIVED', '全部到货'),
    E('PARTIALLY_RECEIVED', 'RECEIVE', 'PARTIALLY_RECEIVED'),
    E('PARTIALLY_RECEIVED', 'RECEIVE_ALL', 'RECEIVED'),
    E('RECEIVED', 'CLOSE', 'CLOSED', '全部上架后关闭'),
    E('PARTIALLY_RECEIVED', 'CLOSE', 'CLOSED', '短收结案'),
    E('RELEASED', 'CANCEL', 'CANCELLED'),
  ],
  ASN: [
    E('DRAFT', 'SUBMIT', 'SUBMITTED', '提交预约并预分配暂存位'),
    E('DRAFT', 'CANCEL', 'CANCELLED'),
    E('SUBMITTED', 'ARRIVE', 'ARRIVED', '入库预检'),
    E('SUBMITTED', 'CANCEL', 'CANCELLED'),
    E('SUBMITTED', 'HOLD', 'EXCEPTION_HOLD', '到货差异超阈值'),
    E('ARRIVED', 'START_RECEIVE', 'RECEIVING', '开始收货质检'),
    E('ARRIVED', 'HOLD', 'EXCEPTION_HOLD'),
    E('EXCEPTION_HOLD', 'RELEASE_HOLD', 'ARRIVED', '异常关闭后恢复'),
    E('RECEIVING', 'FINISH', 'RECEIVED', '收货完成'),
    E('RECEIVED', 'CLOSE', 'CLOSED'),
    // 反审核：收货单作废后，预约单退回「已预约」等待重新预检
    E('ARRIVED', 'RESET', 'SUBMITTED', '收货作废回退预约'),
    E('RECEIVING', 'RESET', 'SUBMITTED', '收货作废回退预约'),
    E('EXCEPTION_HOLD', 'RESET', 'SUBMITTED', '收货作废回退预约'),
    E('RECEIVED', 'RESET', 'SUBMITTED', '收货作废回退预约'),
  ],
  RECEIPT: [
    E('CREATED', 'START_QC', 'IN_QC', '开始质检'),
    E('IN_QC', 'QC_DONE', 'QC_DONE', '质检完成'),
    E('CREATED', 'QC_DONE', 'QC_DONE'),
    E('QC_DONE', 'TO_PUTAWAY', 'PUTAWAY_PENDING', '生成上架任务'),
    E('PUTAWAY_PENDING', 'PART_PUTAWAY', 'PUTAWAY_PARTIAL'),
    E('PUTAWAY_PENDING', 'COMPLETE', 'COMPLETED'),
    E('PUTAWAY_PARTIAL', 'COMPLETE', 'COMPLETED'),
    E('CREATED', 'SUSPEND', 'SUSPENDED', '差异挂起'),
    E('IN_QC', 'SUSPEND', 'SUSPENDED'),
    E('SUSPENDED', 'RESUME', 'IN_QC', '异常关闭后恢复'),
    E('SUSPENDED', 'CANCEL', 'CANCELLED', '整单拒收'),
    // 作废收货单：仅限未上架阶段（库存还停在收货暂存位）
    E('CREATED', 'CANCEL', 'CANCELLED', '作废收货单（未上架）'),
    E('IN_QC', 'CANCEL', 'CANCELLED', '作废收货单（未上架）'),
    E('QC_DONE', 'CANCEL', 'CANCELLED', '作废收货单（未上架）'),
  ],
  PUTAWAY: [
    E('CREATED', 'START', 'IN_PROGRESS'),
    E('IN_PROGRESS', 'COMPLETE', 'COMPLETED'),
    E('CREATED', 'SUSPEND', 'SUSPENDED'),
    E('IN_PROGRESS', 'SUSPEND', 'SUSPENDED'),
    E('SUSPENDED', 'RESUME', 'IN_PROGRESS'),
    E('CREATED', 'CANCEL', 'CANCELLED'),
  ],
  SO: [
    E('DRAFT', 'ALLOCATE', 'ALLOCATED', '确认并锁定库存'),
    E('DRAFT', 'CANCEL', 'CANCELLED'),
    E('ALLOCATED', 'JOIN_WAVE', 'WAVED', '加入波次'),
    E('ALLOCATED', 'CANCEL', 'CANCELLED', '取消并释放锁定'),
    E('WAVED', 'START_PICK', 'PICKING', '开始拣货'),
    E('WAVED', 'CANCEL', 'CANCELLED'),
    E('PICKING', 'PICKED', 'PICKED', '拣货完成'),
    E('PICKING', 'HOLD', 'EXCEPTION_HOLD', '拣货差异锁单'),
    E('PICKED', 'HOLD', 'EXCEPTION_HOLD'),
    E('PICKED', 'CHECK', 'CHECKED', '复核通过'),
    E('CHECKED', 'PACK', 'PACKED', '打包完成'),
    E('PACKED', 'SHIP', 'SHIPPED', '发运确认'),
    E('SHIPPED', 'CLOSE', 'CLOSED'),
    E('EXCEPTION_HOLD', 'RELEASE_HOLD', 'PICKED', '异常关闭后恢复'),
  ],
  WAVE: [
    E('CREATED', 'RELEASE', 'RELEASED', '下发波次并生成拣货任务'),
    E('CREATED', 'CANCEL', 'CANCELLED'),
    E('RELEASED', 'START_PICK', 'PICKING'),
    E('PICKING', 'PICKED', 'PICKED'),
    E('PICKED', 'CHECKING', 'CHECKING'),
    E('CHECKING', 'COMPLETE', 'COMPLETED'),
    E('COMPLETED', 'CLOSE', 'CLOSED'),
  ],
  PICKING: [
    E('CREATED', 'ASSIGN', 'ASSIGNED'),
    E('ASSIGNED', 'START', 'PICKING'),
    E('CREATED', 'START', 'PICKING'),
    E('PICKING', 'FINISH', 'PICKED'),
    E('PICKING', 'SHORT', 'SHORT_PICKED', '存在拣货差异'),
    E('SHORT_PICKED', 'RESUME', 'PICKING', '补拣后继续'),
    E('SHORT_PICKED', 'FINISH', 'PICKED', '按实拣完成'),
  ],
  CHECK: [
    E('CREATED', 'START', 'CHECKING'),
    E('CHECKING', 'PASS', 'CHECKED', '复核通过'),
    E('CHECKING', 'REJECT', 'REJECTED', '复核不符'),
    E('REJECTED', 'RECHECK', 'CHECKING', '重新复核'),
    E('CHECKED', 'PACK', 'PACKED'),
    E('PACKED', 'COMPLETE', 'COMPLETED'),
  ],
  SHIPMENT: [
    E('CREATED', 'SHIP', 'SHIPPED', '发运确认（正式扣减库存）'),
    E('CREATED', 'CANCEL', 'CANCELLED'),
    E('SHIPPED', 'SIGN', 'SIGNED', '客户签收'),
  ],
  EXCEPTION: [
    E('OPEN', 'CLAIM', 'CLAIMED', '领取工单'),
    E('OPEN', 'CLOSE', 'CLOSED', '直接处理并关闭'),
    E('OPEN', 'CANCEL', 'CANCELLED', '误报作废'),
    E('CLAIMED', 'PROCESS', 'PROCESSING'),
    E('CLAIMED', 'CLOSE', 'CLOSED'),
    E('PROCESSING', 'VERIFY', 'PENDING_VERIFY', '转人工核查'),
    E('PROCESSING', 'CLOSE', 'CLOSED', '处理完成关闭'),
    E('PENDING_VERIFY', 'CLOSE', 'CLOSED', '核查后关闭'),
    E('PENDING_VERIFY', 'REOPEN', 'PROCESSING', '核查后重新处理'),
  ],
  STOCKTAKE: [
    E('CREATED', 'ASSIGN', 'ASSIGNED'),
    E('CREATED', 'START', 'COUNTING'),
    E('ASSIGNED', 'START', 'COUNTING'),
    E('COUNTING', 'SUBMIT', 'COUNTED', '提交实盘数量'),
    E('COUNTED', 'REVIEW', 'REVIEWED', '差异审核完成'),
    E('REVIEWED', 'POST', 'ADJUSTED', '过账调整'),
    E('ADJUSTED', 'CLOSE', 'CLOSED'),
    E('COUNTING', 'CANCEL', 'CANCELLED'),
  ],
  FREEZE: [
    E('ACTIVE', 'RELEASE', 'RELEASED', '解冻'),
  ],
  MOVE: [
    E('DRAFT', 'SUBMIT', 'SUBMITTED'),
    E('SUBMITTED', 'EXECUTE', 'EXECUTED'),
    E('DRAFT', 'EXECUTE', 'EXECUTED'),
    E('DRAFT', 'CANCEL', 'CANCELLED'),
    E('SUBMITTED', 'CANCEL', 'CANCELLED'),
  ],
  ADJUST: [
    E('DRAFT', 'SUBMIT', 'SUBMITTED'),
    E('SUBMITTED', 'APPROVE', 'APPROVED'),
    E('SUBMITTED', 'REJECT', 'REJECTED'),
    E('APPROVED', 'EXECUTE', 'EXECUTED'),
    E('DRAFT', 'CANCEL', 'CANCELLED'),
  ],
  ALERT: [
    E('OPEN', 'RESOLVE', 'RESOLVED'),
    E('OPEN', 'IGNORE', 'IGNORED'),
  ],
};

/** 终态资源释放清单（如取消订单必须释放锁定） */
export const RELEASE_ON = {
  SO: { CANCELLED: ['UNLOCK_INVENTORY'] },
  MOVE: { CANCELLED: [] },
  ADJUST: { CANCELLED: [] },
};

function findEdge(docType, from, action) {
  const list = EDGES[docType];
  if (!list) return null;
  return list.find(e => (e.from === from || e.from === '*') && e.action === action) || null;
}

export function canTransition(docType, from, action) {
  return !!findEdge(docType, from, action);
}

/**
 * 断言并返回目标状态
 * @returns {string} to
 */
export function assertTransition(docType, from, action) {
  if (!STATUS_DICT[docType]) {
    throw new BizError(ERR.VALIDATION, `未知单据类型：${docType}`);
  }
  const edge = findEdge(docType, from, action);
  if (!edge) {
    const fromName = STATUS_DICT[docType]?.[from]?.name || from;
    throw new BizError(
      ERR.ILLEGAL_TRANSITION,
      `单据状态「${fromName}」不允许执行该操作（${docType}.${action}），流程不可逆`,
      { docType, from, action },
    );
  }
  return edge.to;
}

/** 当前状态下所有可用动作 */
export function availableActions(docType, from) {
  return (EDGES[docType] || []).filter(e => e.from === from).map(e => e.action);
}

/** 是否可以执行某动作 */
export function canDo(docType, from, action) {
  return canTransition(docType, from, action);
}

/** 描述某动作目标状态（用于按钮提示） */
export function describeAction(docType, from, action) {
  const e = findEdge(docType, from, action);
  if (!e) return null;
  return { to: e.to, note: e.note };
}

export const STATE_MACHINE = { EDGES, RELEASE_ON, assertTransition, canTransition, availableActions, canDo };
