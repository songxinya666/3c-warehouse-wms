/**
 * PDA 拣货 — 选任务 → 按库位顺序取货 → 扫 IMEI → 确认拣货
 *
 * 手持端把拣货行按 pick_seq（库位拣货顺序）排好，作业员只要从上往下走。
 * 扫库位定位当前行，扫 IMEI 累加到当前行，实拣 < 应拣会立刻提示将要开异常。
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import {
  pdaPage, setPdaView, scanBox, stepper, flash, msgArea, emptyBox, card, kv, footBtn, ringEl,
} from './pdaKit.js?v=1.0.17';

export default {
  title: 'PDA 拣货',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '拣货作业', back: '/pda' });
    const tip = msgArea();

    let task = null;
    let lines = [];
    let inputs = new Map();   // line_no -> { actual, sns: [] }
    let skuMap = new Map();
    let activeLineNo = null;

    const setFoot = (...btns) => {
      clear(ui.foot);
      const list = btns.filter(Boolean);
      list.forEach(b => ui.foot.appendChild(b));
      if (ui.foot) ui.foot.hidden = list.length === 0;
    };

    /* ============================ 列表 ============================ */
    async function renderList() {
      setFoot(footBtn('刷新列表', { onClick: () => ctx.refresh() }));
      task = null;
      clear(ui.body);
      ui.body.appendChild(tip.el);
      ui.rightEl.textContent = '待拣任务';

      const tasks = (await db.all('picking_task'))
        .filter(t => ['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'].includes(t.status))
        .sort((a, b) => String(a.picking_no || '').localeCompare(String(b.picking_no || '')));

      const scan = scanBox({
        placeholder: '扫描拣货单号',
        hint: '扫到即打开拣货任务；也可点选下方列表',
        onScan: code => {
          const hit = tasks.find(t => String(t.picking_no).toLowerCase() === code.toLowerCase());
          if (hit) openTask(hit.picking_no);
          else { flash('err'); tip.show(`未找到待拣货任务：${code}`, 'err'); }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(h('div', { class: 'pda-card__seq', style: { margin: '4px 2px 8px' } },
        `待拣货任务：${tasks.length} 张`));

      if (!tasks.length) {
        ui.body.appendChild(emptyBox(
          '当前没有待拣货任务。\n需先在桌面端「出库管理 → 生成拣货波次」下发任务。',
          '刷新', () => ctx.refresh()));
        scan.focus();
        return;
      }

      for (const t of tasks) {
        const ratio = num(t.total_qty) ? num(t.picked_qty) / num(t.total_qty) : 0;
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, t.picking_no),
            h('span', { class: 'pda-card__seq' }, t.wave_no || ''),
            h('span', { class: 'tag ' + (t.status === 'SHORT_PICKED' ? 'tag--danger' : 'tag--warn'), style: { marginLeft: 'auto' } },
              t.status === 'SHORT_PICKED' ? '短拣' : '待拣')),
          kv('应拣总量', `${num(t.total_qty)} 件 · ${num(t.line_count)} 行`),
          kv('已拣', `${num(t.picked_qty)} 件（${Math.round(ratio * 100)}%）`),
          kv('拣货方式', t.pick_mode === 'ORDER' ? '按单拣货' : '批量拣货'),
        ], { onClick: () => openTask(t.picking_no) }));
      }

      scan.focus();
    }

    /* ============================ 任务详情 ============================ */
    async function openTask(no) {
      task = await db.get('picking_task', no);
      lines = (await db.all('picking_task_line', { where: { picking_no: no } }))
        .sort((a, b) => num(a.pick_seq, 999) - num(b.pick_seq, 999) || num(a.line_no) - num(b.line_no));
      inputs = new Map(lines.map(l => [num(l.line_no), { actual: num(l.require_qty), sns: [] }]));
      skuMap = new Map((await db.all('sku')).map(s => [s.sku_code, s]));
      activeLineNo = lines.length ? num(lines[0].line_no) : null;
      tip.clear();
      renderTask();
    }

    function renderTask() {
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const cardEls = new Map();
      const lineOf = no => lines.find(l => num(l.line_no) === num(no));

      const focusLine = no => {
        const l = lineOf(no);
        if (!l) return;
        activeLineNo = num(l.line_no);
        const el = cardEls.get(num(l.line_no));
        if (el) {
          el.classList.add('is-active');
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      };

      const scan = scanBox({
        placeholder: '扫库位 / 扫 IMEI',
        hint: '扫库位定位到行，扫 IMEI 累加到当前行',
        onScan: code => handleScan(code),
      });
      ui.body.appendChild(scan.el);

      /* ---------- 头部进度 ---------- */
      const total = lines.reduce((a, l) => a + num(l.require_qty), 0);
      const picked = () => lines.reduce((a, l) => a + num(inputs.get(num(l.line_no)).actual), 0);
      const headCard = card([
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, task.picking_no),
          h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `${lines.length} 行`)),
        kv('波次', task.wave_no || '-'),
        kv('应拣总量', `${total} 件`),
      ]);
      ui.body.appendChild(headCard);

      const ringHost = h('div', {});
      const paintRing = () => {
        clear(ringHost);
        const now = picked();
        ringHost.appendChild(ringEl(total ? now / total : 0, `${Math.round((total ? now / total : 0) * 100)}%`,
          `本次录入 ${now} / ${total} 件`));
      };
      paintRing();
      ui.body.appendChild(ringHost);

      /* ---------- 行卡片 ---------- */
      for (const l of lines) {
        const input = inputs.get(num(l.line_no));
        const sku = skuMap.get(l.sku_code);
        const isSerial = !!(sku && sku.is_serial);

        const snHost = h('div', {});
        const paintSns = () => {
          clear(snHost);
          if (!isSerial) return;
          const need = num(input.actual);
          snHost.appendChild(h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__k' }, 'IMEI 已采集'),
            h('span', { class: 'pda-card__v ' + (input.sns.length >= need ? 't-success' : 't-warn') },
              `${input.sns.length} / ${need} 台`)));
          if (input.sns.length) {
            snHost.appendChild(h('div', { class: 'pda-card__sn' }, input.sns.slice(-6).join(' · ')));
          }
        };

        const st = stepper({
          value: input.actual,
          min: 0,
          max: Math.max(num(l.require_qty), 10),
          onChange: v => { input.actual = v; paintRing(); paintSns(); paintWarn(); },
        });

        const warnHost = h('div', {});
        const paintWarn = () => {
          clear(warnHost);
          if (num(input.actual) < num(l.require_qty)) {
            warnHost.appendChild(h('div', { class: 'pda-msg pda-msg--err', style: { margin: '6px 0 0' } },
              `短拣 ${num(l.require_qty) - num(input.actual)} 件，提交后将生成拣货差异异常并锁定订单`));
          }
        };

        paintSns();
        paintWarn();

        const el = card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, l.location_code || '-'),
            h('span', { class: 'pda-card__seq' }, `#${l.line_no}${l.pick_seq ? ' · 序号 ' + l.pick_seq : ''}`),
            h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `应拣 ${num(l.require_qty)}`)),
          h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          kv('SKU / 批次', `${l.sku_code} · ${l.batch_no || '-'}`, 't-xs'),
          kv('订单', l.order_no || '-', 't-xs'),
          st.el,
          snHost,
          warnHost,
        ], { onClick: () => focusLine(l.line_no) });

        cardEls.set(num(l.line_no), el);
        ui.body.appendChild(el);
      }

      if (activeLineNo) focusLine(activeLineNo);
      ui.body.scrollTop = 0;
      scan.focus();   // 每扫一次重建页面后都要把焦点还给扫码框，否则下一枪扫不进来

      if (task.status === 'SHORT_PICKED') {
        ui.body.insertBefore(h('div', { class: 'pda-msg pda-msg--err', style: { marginTop: '8px' } },
          '该任务已提交过拣货且存在差异，为避免重复扣减库存，手持端不再重复拣货；差异需在桌面端「异常处理」闭环。'), ui.body.firstChild.nextSibling);
        setFoot(footBtn('返回列表', { onClick: () => renderList() }));
        return;
      }

      setFoot(
        footBtn('返回', { onClick: () => renderList() }),
        footBtn('确认拣货', { primary: true, onClick: submitPick }),
      );
    }

    /* ============================ 扫码分发 ============================ */
    async function handleScan(code) {
      const upper = code.toUpperCase();

      // 1) 库位码：定位到该库位上的第一个待拣行
      const byLoc = lines.filter(l => String(l.location_code || '').toUpperCase() === upper);
      if (byLoc.length) {
        const first = byLoc.find(l => num(inputs.get(num(l.line_no)).actual) < num(l.require_qty)) || byLoc[0];
        flash('ok');
        activeLineNo = num(first.line_no);
        tip.show(`库位 ${upper}：${byLoc.length} 行待拣，已定位第 ${first.line_no} 行`, 'ok');
        renderTask();
        return;
      }

      // 2) IMEI：累加到当前行
      if (/^\d{12,16}$/.test(code)) {
        const line = lines.find(l => num(l.line_no) === num(activeLineNo));
        if (!line) {
          flash('err');
          tip.show('请先扫库位定位作业行，再扫 IMEI', 'err');
          return;
        }
        const input = inputs.get(num(line.line_no));
        if (input.sns.includes(code)) {
          flash('err');
          tip.show(`IMEI ${code} 已采集过，请勿重复扫描`, 'err');
          return;
        }
        const sn = await db.get('serial_number', code);
        if (!sn) { flash('err'); tip.show(`序列号不存在：${code}`, 'err'); return; }
        if (sn.sku_code !== line.sku_code) {
          flash('err'); tip.show(`${code} 属于 ${sn.sku_name || sn.sku_code}，与当前行 ${line.sku_name} 不符`, 'err'); return;
        }
        if (sn.sn_status !== 'IN_STOCK') {
          flash('err'); tip.show(`${code} 当前状态为 ${sn.sn_status}，不可拣货`, 'err'); return;
        }
        if (sn.location_code !== line.location_code) {
          flash('err'); tip.show(`${code} 不在此库位（实际在 ${sn.location_code || '已出库'}）`, 'err'); return;
        }
        if (input.sns.length >= num(line.require_qty)) {
          flash('err'); tip.show(`本行应拣 ${num(line.require_qty)} 台，已采集 ${input.sns.length} 台`, 'err'); return;
        }

        input.sns.push(code);
        flash('ok');
        tip.show(`${code} 已采集（${input.sns.length}/${num(line.require_qty)}）`, 'ok');
        renderTask();
        return;
      }

      // 3) SKU 码：定位
      const bySku = lines.find(l => String(l.sku_code).toUpperCase() === upper);
      if (bySku) {
        flash('ok');
        activeLineNo = num(bySku.line_no);
        tip.show(`已定位到 ${upper} 的拣货行`, 'ok');
        renderTask();
        return;
      }

      flash('err');
      tip.show(`无法识别的条码：${code}（既不是库位、SKU，也不是 IMEI）`, 'err');
    }

    /* ============================ 提交 ============================ */
    async function submitPick() {
      const payloadLines = lines.map(l => {
        const input = inputs.get(num(l.line_no));
        const sns = input.sns.length ? input.sns.slice(0, num(input.actual)) : [];
        return { line_no: num(l.line_no), actual_qty: num(input.actual), sns };
      });

      const shortLines = payloadLines.filter(pl => {
        const l = lines.find(x => num(x.line_no) === num(pl.line_no));
        return num(pl.actual_qty) < num(l.require_qty);
      });
      if (shortLines.length) {
        const ok = await confirmShort(shortLines.length);
        if (!ok) return;
      }

      try {
        const res = await command('outbound.confirmPicking', { picking_no: task.picking_no, lines: payloadLines });
        flash('ok');
        renderDone(res);
      } catch (e) {
        flash('err');
        tip.show(`拣货提交失败：${e.message}`, 'err');
        ui.body.scrollTop = 0;
      }
    }

    function confirmShort(n) {
      return new Promise(resolve => {
        const box = h('div', { class: 'pda-card', style: { borderColor: 'var(--c-danger)' } },
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__v t-danger' }, `有 ${n} 行实拣少于应拣`)),
          h('div', { class: 'pda-card__sn' }, '提交后会生成拣货差异异常工单，并锁定对应出库订单，需人工处理'),
          h('div', { class: 'flex gap-2', style: { marginTop: '10px' } }));
        const foot = box.lastChild;
        const cancel = h('button', { class: 'btn', style: { flex: 1, height: '42px' } }, '再核对一下');
        const go = h('button', { class: 'btn btn--danger', style: { flex: 1, height: '42px' } }, '确认短拣提交');
        cancel.addEventListener('click', () => { box.remove(); resolve(false); });
        go.addEventListener('click', () => { box.remove(); resolve(true); });
        foot.appendChild(cancel);
        foot.appendChild(go);
        ui.body.insertBefore(box, ui.body.firstChild ? ui.body.firstChild.nextSibling : null);
        ui.body.scrollTop = 0;
      });
    }

    function renderDone(res) {
      clear(ui.body);
      ui.body.appendChild(tip.el);
      const diff = num(res.diffQty);
      ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--ok' }, `拣货完成，已出库 ${num(res.pickedQty)} 件`));
      if (diff) {
        ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--err' },
          `其中 ${diff} 件差异已生成异常工单，订单已锁定，需在桌面端「异常处理」闭环`));
      }
      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' }, h('span', { class: 'pda-card__loc' }, task.picking_no)),
        kv('任务状态', res.task ? (res.task.status === 'PICKED' ? '已拣货' : '短拣') : '-'),
        kv('下一步', '整单去复核（桌面端复核页或 PDA 复核）'),
      ]));

      setFoot(
        footBtn('继续拣货', { onClick: () => renderList() }),
        footBtn('去复核', { primary: true, onClick: () => ctx.navigate('/pda/check') }),
      );
    }

    await renderList();
  },

  unmount() {
    setPdaView(false);
  },
};
