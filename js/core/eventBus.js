/**
 * eventBus.js — 领域事件总线
 * 只允许以下 5 类事件（避免事件泛滥）：
 *   inventory:changed  — 库存台账或流水变化
 *   doc:changed        — 单据状态/内容变化（payload.docType）
 *   exception:closed   — 异常工单关闭（关联单据解锁）
 *   kpi:dirty          — 指标需重算
 *   user:switched      — 切换用户/角色
 */

const handlers = new Map();

export function on(event, fn) {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(fn);
  return () => off(event, fn);
}

export function once(event, fn) {
  const wrap = payload => {
    off(event, wrap);
    fn(payload);
  };
  return on(event, wrap);
}

export function off(event, fn) {
  const set = handlers.get(event);
  if (set) {
    set.delete(fn);
    if (!set.size) handlers.delete(event);
  }
}

export function emit(event, payload) {
  const set = handlers.get(event);
  if (!set) return;
  for (const fn of Array.from(set)) {
    try {
      fn(payload);
    } catch (e) {
      console.error(`[eventBus] handler error on "${event}"`, e);
    }
  }
}

export function clear(event) {
  if (event) handlers.delete(event);
  else handlers.clear();
}

/** 一次性批量派发（事务提交后调用） */
export function emitBatch(events) {
  for (const [event, payload] of events) emit(event, payload);
}
