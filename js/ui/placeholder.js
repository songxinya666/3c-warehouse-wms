/**
 * placeholder.js — 未实现页面的占位（保证任何路由都不白屏）
 */

import { h } from '../core/utils.js?v=1.0.17';

export function renderPlaceholder(root, route) {
  const groupName = route.groupName || '';
  const features = route.features || [];

  root.appendChild(h('div', { class: 'placeholder' },
    h('div', { class: 'placeholder__badge' }, '本页面在该批次中建设中'),
    h('div', { class: 'placeholder__title' }, route.title),
    h('div', { class: 'placeholder__desc' },
      groupName ? `所属模块：${groupName}。` : '',
      route.desc || ''),
    features.length
      ? h('ul', { class: 'placeholder__list' }, features.map(f => h('li', {}, f)))
      : null,
    h('div', { class: 't-xs t-muted mt-2' },
      '菜单与路由已就绪，业务逻辑将在对应里程碑批次接入真实数据。'),
  ));
}
