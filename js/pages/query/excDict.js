/**
 * excDict.js — 异常查询页共用字典
 *
 * 异常类型、处理方式在多个查询/报表页复用，这里统一转成「码 → 中文」映射，
 * 避免每个页面各写一份，出现口径漂移。
 */

import { EXC_TYPE, TONE } from '../../core/enums.js?v=1.0.17';
import { HANDLE_TYPES } from '../../core/config.js?v=1.0.17';

export { EXC_TYPE, TONE };

/** 处理方式：码 → 名称 */
export const HANDLE_NAMES = Object.fromEntries(HANDLE_TYPES.map(h => [h.code, h.name]));

/** 异常大类 */
export const CAT_DICT = {
  INBOUND: '入库异常',
  OUTBOUND: '出库异常',
  INVENTORY: '库存异常',
};

/** 未闭环状态集合 */
export const OPEN_STATUS = ['OPEN', 'CLAIMED', 'PROCESSING', 'PENDING_VERIFY'];

/** 等级色调 */
export const LEVEL_TONE = { L1: TONE.NEUTRAL, L2: TONE.WARN, L3: TONE.DANGER };
