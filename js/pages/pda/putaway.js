/**
 * PDA 上架 — 选任务 → 扫库位确认目标位 → 逐行核数量 → 一次性确认上架
 *
 * 上架命令一次处理整张任务（未传数量的行按应上数量处理），
 * 所以手持端也按「整单确认」设计，避免分次提交导致库位重复累加。
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';
import {
  pdaPage, setPdaView, scanBox, stepper, flash, msgArea, emptyBox, card, kv, footBtn, stepsEl,
} from './pdaKit.js?v=1.0.17';

const STEPS = ['选任务', '逐行入位', '完成'];

export default {
  title: 'PDA 上架',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '上架作业', back: '/pda' });
    const tip = msgArea();

    let task = null;
    let lines = [];
    let inputs = new Map();   // line_no -> { target, actual }

    const setFoot = (...btns) => {
      clear(ui.foot);
      const list = btns.filter(Boolean);
      list.forEach(b => ui.foot.appendChild(b));
      if (ui.foot) ui.foot.hidden = list.length === 0;
    };
    const setStep = (n, label) => { ui.rightEl.textContent = `${Math.min(n + 1, 3)}/3 ${label || STEPS[Math.min(n, 2)]}`; };

    /* ============================ 列表 ============================ */
    async function renderList() {
      setStep(0);
      setFoot(footBtn('刷新列表', { onClick: () => ctx.refresh() }));
      task = null;
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const tasks = (await db.all('putaway_task'))
        .filter(t => ['CREATED', 'IN_PROGRESS'].includes(t.status))
        .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));

      const scan = scanBox({
        placeholder: '扫描上架任务号',
        hint: '扫到即打开任务；也可点选下方列表',
        onScan: code => {
          const hit = tasks.find(t => String(t.putaway_no).toLowerCase() === code.toLowerCase());
          if (hit) openTask(hit.putaway_no);
          else { flash('err'); tip.show(`未找到待上架任务：${code}`, 'err'); }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(h('div', { class: 'pda-card__seq', style: { margin: '4px 2px 8px' } },
        `待上架任务：${tasks.length} 张`));

      if (!tasks.length) {
        ui.body.appendChild(emptyBox(
          '当前没有待上架任务。\n收货并完成质检后，系统会自动生成上架任务。',
          '刷新', () => ctx.refresh()));
        scan.focus();
        return;
      }

      for (const t of tasks) {
        const progress = num(t.total_qty) ? num(t.done_qty) / num(t.total_qty) : 0;
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, t.putaway_no),
            h('span', { class: 'pda-card__seq' }, t.receipt_no || ''),
            h('span', {
              class: 'tag ' + (t.status === 'CREATED' ? 'tag--warn' : 'tag--info'),
              style: { marginLeft: 'auto' },
            }, t.status === 'CREATED' ? '待开始' : '上架中')),
          kv('收货单', t.receipt_no || '-'),
          kv('总数量', `${num(t.total_qty)} 件 · ${num(t.line_count)} 行`),
          kv('已上架', `${num(t.done_qty)} 件（${Math.round(progress * 100)}%）`),
          h('div', { class: 'pda-card__sn' }, t.created_at ? '生成于 ' + dateTime(t.created_at).slice(5, 16) : ''),
        ], { onClick: () => openTask(t.putaway_no) }));
      }

      scan.focus();
    }

    /* ============================ 任务详情 ============================ */
    async function openTask(no) {
      task = await db.get('putaway_task', no);
      lines = (await db.all('putaway_task_line', { where: { putaway_no: no } }))
        .sort((a, b) => num(a.line_no) - num(b.line_no));
      inputs = new Map(lines.map(l => [num(l.line_no), {
        target: l.target_location || l.suggest_location || '',
        actual: num(l.qty),
      }]));
      tip.clear();
      renderTask();
    }

    function renderTask() {
      setStep(1);
      clear(ui.body);
      ui.body.appendChild(tip.el);
      ui.body.appendChild(stepsEl(STEPS, 1));

      const cardEls = new Map();

      const scan = scanBox({
        placeholder: '扫库位条码 / SKU 编码',
        hint: '扫库位把该行目标位改成实放库位；扫 SKU 直接定位到该行',
        onScan: code => {
          const byLoc = lines.find(l => String(l.suggest_location).toUpperCase() === code.toUpperCase());
          const bySku = lines.find(l => String(l.sku_code).toUpperCase() === code.toUpperCase());
          const hit = byLoc || bySku;
          if (!hit) { flash('err'); tip.show(`任务内没有匹配的库位或 SKU：${code}`, 'err'); return; }
          if (byLoc) {
            inputs.get(num(hit.line_no)).target = code.toUpperCase();
            flash('ok');
            tip.show(`第 ${hit.line_no} 行目标位已改为 ${code.toUpperCase()}`, 'ok');
          } else {
            flash('ok');
          }
          const el = cardEls.get(num(hit.line_no));
          if (el) {
            el.classList.add('is-active');
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            setTimeout(() => el.classList.remove('is-active'), 1200);
          }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, task.putaway_no),
          h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, task.status === 'CREATED' ? '待开始' : '上架中')),
        kv('收货单', task.receipt_no || '-'),
        kv('应上架', `${num(task.total_qty)} 件 · ${num(task.line_count)} 行`),
      ]));

      const sumEl = h('div', { class: 'pda-card', style: { background: 'var(--c-surface-3)' } });
      const paintSum = () => {
        clear(sumEl);
        const total = lines.reduce((a, l) => a + num(l.qty), 0);
        const now = lines.reduce((a, l) => a + num(inputs.get(num(l.line_no)).actual), 0);
        sumEl.appendChild(kv('应上架', `${total} 件`));
        sumEl.appendChild(kv('本次上架', `${now} 件`, now === total ? 't-success' : 't-warn'));
        if (now !== total) {
          sumEl.appendChild(h('div', { class: 'pda-card__sn' }, `差额 ${total - now} 件将留在收货暂存位，任务不会结束`));
        }
      };

      for (const l of lines) {
        const input = inputs.get(num(l.line_no));
        const targetEl = h('input', {
          class: 'input',
          value: input.target,
          style: { width: '100%', height: '40px', fontFamily: 'var(--font-mono)', letterSpacing: '.5px' },
          on: { input: e => { input.target = e.target.value.trim().toUpperCase(); } },
        });

        const st = stepper({
          value: input.actual,
          min: 0,
          max: Math.max(num(l.qty), 10),
          onChange: v => { input.actual = v; paintSum(); },
        });

        const el = card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__seq' }, `#${l.line_no}`),
            h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `建议 ${l.suggest_location || '-'}`)),
          h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          kv('SKU / 批次', `${l.sku_code} · ${l.batch_no || '-'}`, 't-xs'),
          kv('从（暂存位）', l.from_location || '-'),
          h('div', { class: 'pda-card__row', style: { marginTop: '6px' } }, h('span', { class: 'pda-card__k' }, '目标库位')),
          targetEl,
          h('div', { class: 'pda-card__row', style: { marginTop: '6px' } }, h('span', { class: 'pda-card__k' }, '上架数量')),
          st.el,
        ]);
        cardEls.set(num(l.line_no), el);
        ui.body.appendChild(el);
      }

      paintSum();
      ui.body.appendChild(sumEl);
      ui.body.scrollTop = 0;

      setFoot(
        footBtn('返回', { onClick: () => renderList() }),
        footBtn('全部按推荐上架', { primary: true, onClick: () => submitAll(true) }),
      );
    }

    async function submitAll(useSuggest) {
      const payloadLines = lines.map(l => {
        const input = inputs.get(num(l.line_no));
        const target = useSuggest ? (l.suggest_location || input.target) : (input.target || l.suggest_location);
        return {
          line_no: num(l.line_no),
          target_location: target,
          actual_qty: useSuggest ? num(l.qty) : num(input.actual),
        };
      });

      const missing = payloadLines.filter(pl => !pl.target_location);
      if (missing.length) {
        flash('err');
        tip.show(`第 ${missing.map(m => m.line_no).join('、')} 行没有目标库位，请先扫码或手动输入`, 'err');
        ui.body.scrollTop = 0;
        return;
      }

      try {
        const res = await command('inbound.putaway', { putaway_no: task.putaway_no, lines: payloadLines });
        flash('ok');
        renderDone(res);
      } catch (e) {
        flash('err');
        tip.show(`上架失败：${e.message}`, 'err');
        ui.body.scrollTop = 0;
      }
    }

    function renderDone(res) {
      setStep(2);
      clear(ui.body);
      ui.body.appendChild(tip.el);
      const done = num(res.doneQty);
      ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--ok' }, `本次上架 ${done} 件，库存已入账`));

      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' }, h('span', { class: 'pda-card__loc' }, task.putaway_no)),
        kv('本次上架', `${done} 件`),
        kv('任务状态', res.task && res.task.status === 'COMPLETED' ? '已完成' : '上架中（仍有剩余）',
          res.task && res.task.status === 'COMPLETED' ? 't-success' : 't-warn'),
      ]));

      const rows = h('div', { class: 'pda-card' }, (res.results || [])
        .filter(r => !r.skipped)
        .map(r => kv(`#${r.line_no} → ${r.target}`, `${r.qty} 件`)));
      ui.body.appendChild(rows);

      setFoot(
        footBtn('继续上架', { onClick: () => renderList() }),
        footBtn('去拣货', { primary: true, onClick: () => ctx.navigate('/pda/pick') }),
      );
    }

    await renderList();
  },

  unmount() {
    setPdaView(false);
  },
};
