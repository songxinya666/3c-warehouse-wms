/**
 * PDA 盘点 — 选盘点单 → 扫库位逐行录实盘数 → 提交实盘
 *
 * 提交时必须把所有行都带上实盘数：服务端对「没传的行」按账存 0 处理，
 * 会出现整单重大差异的假账，所以这里默认全部按账面数预填，作业员只改有差异的行。
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { pct } from '../../core/format.js?v=1.0.17';
import {
  pdaPage, setPdaView, scanBox, stepper, flash, msgArea, emptyBox, card, kv, footBtn,
} from './pdaKit.js?v=1.0.17';

const TOL = { A: 0, B: 0.01, C: 0.02 };

export default {
  title: 'PDA 盘点',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '盘点录入', back: '/pda' });
    const tip = msgArea();

    let task = null;
    let lines = [];
    let inputs = new Map();   // line_no -> { count, touched }
    let activeLoc = '';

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
      ui.rightEl.textContent = '盘点单';

      const tasks = (await db.all('stocktake_task'))
        .filter(t => ['CREATED', 'ASSIGNED', 'COUNTING'].includes(t.status))
        .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));

      // 范围字段存的是库区编码（Z-STO），手持端直接给中文名更好认
      const zoneNames = new Map((await db.all('zone')).map(z => [z.zone_code, z.zone_name]));
      const scopeText = t => zoneNames.get(t.scope_value) || t.scope_value || '全部库存';

      const scan = scanBox({
        placeholder: '扫描盘点单号',
        hint: '扫到即打开盘点单；也可点选下方列表',
        onScan: code => {
          const hit = tasks.find(t => String(t.stocktake_no).toLowerCase() === code.toLowerCase());
          if (hit) openTask(hit.stocktake_no);
          else { flash('err'); tip.show(`未找到盘点单：${code}`, 'err'); }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(h('div', { class: 'pda-card__seq', style: { margin: '4px 2px 8px' } },
        `待盘点单据：${tasks.length} 张`));

      if (!tasks.length) {
        ui.body.appendChild(emptyBox(
          '当前没有待录入的盘点单。\n需先在桌面端「在库管理 → 循环盘点任务生成」建单。',
          '刷新', () => ctx.refresh()));
        scan.focus();
        return;
      }

      for (const t of tasks) {
        const done = num(t.counted_count);
        const ratio = num(t.line_count) ? done / num(t.line_count) : 0;
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, t.stocktake_no),
            h('span', { class: 'tag ' + (done ? 'tag--info' : 'tag--warn'), style: { marginLeft: 'auto' } },
              done ? '盘点中' : '待盘点')),
          kv('盘点范围', scopeText(t)),
          kv('行数 / 已盘', `${num(t.line_count)} 行 · 已盘 ${done} 行（${pct(ratio)}）`),
          kv('计划日期', t.plan_date || '-'),
        ], { onClick: () => openTask(t.stocktake_no) }));
      }

      scan.focus();
    }

    /* ============================ 录入 ============================ */
    async function openTask(no) {
      task = await db.get('stocktake_task', no);
      lines = (await db.all('stocktake_line', { where: { stocktake_no: no } }))
        .sort((a, b) => String(a.location_code || '').localeCompare(String(b.location_code || ''))
          || num(a.line_no) - num(b.line_no));
      inputs = new Map(lines.map(l => [num(l.line_no), {
        count: l.count_qty === null || l.count_qty === undefined ? num(l.book_qty) : num(l.count_qty),
        touched: l.count_qty !== null && l.count_qty !== undefined,
      }]));
      activeLoc = lines.length ? String(lines[0].location_code || '') : '';
      tip.clear();
      renderCount();
    }

    function renderCount() {
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const handleScan = code => {
        const upper = code.toUpperCase();
        const byLoc = lines.filter(l => String(l.location_code || '').toUpperCase() === upper);
        if (byLoc.length) {
          flash('ok');
          activeLoc = byLoc[0].location_code;
          tip.show(`库位 ${activeLoc}：${byLoc.length} 行待盘`, 'ok');
          renderCount();
          return;
        }
        const bySku = lines.find(l => String(l.sku_code).toUpperCase() === upper);
        if (bySku) {
          flash('ok');
          activeLoc = bySku.location_code;
          tip.show(`已定位到 ${upper} @ ${bySku.location_code}`, 'ok');
          renderCount();
          return;
        }
        flash('err');
        tip.show(`本盘点单内没有库位或 SKU：${code}`, 'err');
      };

      const scan = scanBox({
        placeholder: '扫库位 / 扫 SKU',
        hint: '扫库位定位到该库位的盘点行',
        onScan: handleScan,
      });
      ui.body.appendChild(scan.el);

      /* ---------- 汇总 ---------- */
      const sumEl = h('div', { class: 'pda-card', style: { background: 'var(--c-surface-3)' } });
      const paintSum = () => {
        clear(sumEl);
        let diffLines = 0;
        let major = 0;
        let absDiff = 0;
        let bookTotal = 0;
        for (const l of lines) {
          const it = inputs.get(num(l.line_no));
          const book = num(l.book_qty);
          const d = num(it.count) - book;
          bookTotal += book;
          absDiff += Math.abs(d);
          if (d !== 0) {
            diffLines += 1;
            const rate = book > 0 ? Math.abs(d) / book : 1;
            if (rate > (TOL[l.abc_class] ?? 0.01)) major += 1;
          }
        }
        sumEl.appendChild(kv('账面合计', `${bookTotal} 件`));
        sumEl.appendChild(kv('差异行数', `${diffLines} 行`, diffLines ? 't-warn' : 't-success'));
        sumEl.appendChild(kv('差异率', pct(bookTotal ? absDiff / bookTotal : 0)));
        if (major) {
          sumEl.appendChild(h('div', { class: 'pda-msg pda-msg--err', style: { margin: '6px 0 0' } },
            `${major} 行超出 ABC 容差（A 0% / B 1% / C 2%），提交后自动开异常单，需闭环后才能过账`));
        }
      };

      /* ---------- 行 ---------- */
      let lastLoc = null;
      for (const l of lines) {
        const it = inputs.get(num(l.line_no));
        const loc = String(l.location_code || '');

        if (loc !== lastLoc) {
          lastLoc = loc;
          ui.body.appendChild(h('div', {
            class: 'pda-card__loc',
            style: { fontSize: 'var(--fs-sm)', margin: '10px 2px 6px' },
          }, `库位 ${loc}`, loc === activeLoc
            ? h('span', { class: 'tag tag--info tag--sm', style: { marginLeft: '6px' } }, '当前')
            : null));
        }

        const diffEl = h('span', { class: 'pda-card__v' }, '0');
        const paintDiff = () => {
          const d = num(it.count) - num(l.book_qty);
          diffEl.textContent = d === 0 ? '无差异' : `${d > 0 ? '+' : ''}${d}`;
          diffEl.className = 'pda-card__v ' + (d === 0 ? 't-success' : 't-danger');
        };
        paintDiff();

        const st = stepper({
          value: it.count,
          min: 0,
          max: Math.max(num(l.book_qty) * 2, 20),
          onChange: v => { it.count = v; it.touched = true; paintDiff(); paintSum(); },
        });

        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__seq' }, `#${l.line_no}`),
            h('span', { class: 'tag tag--neutral tag--sm', style: { marginLeft: 'auto' } },
              `${l.abc_class || '-'} 类`)),
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          kv('SKU / 批次', `${l.sku_code} · ${l.batch_no || '-'}`, 't-xs'),
          kv('账面数量', `${num(l.book_qty)} 件`),
          st.el,
          h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__k' }, '差异'),
            diffEl),
        ]));
      }

      paintSum();
      ui.body.appendChild(sumEl);
      ui.body.scrollTop = 0;
      scan.focus();

      setFoot(
        footBtn('返回', { onClick: () => renderList() }),
        footBtn('提交实盘', { primary: true, onClick: submitCount }),
      );
    }

    async function submitCount() {
      const counts = lines.map(l => ({
        line_no: num(l.line_no),
        count_qty: num(inputs.get(num(l.line_no)).count),
      }));

      try {
        const res = await command('inventory.submitStocktakeCount', {
          stocktake_no: task.stocktake_no,
          counts,
        });
        flash('ok');
        renderDone(res);
      } catch (e) {
        flash('err');
        tip.show(`提交失败：${e.message}`, 'err');
        ui.body.scrollTop = 0;
      }
    }

    function renderDone(res) {
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const hasDiff = num(res.diff_count) > 0;
      ui.body.appendChild(h('div', { class: hasDiff ? 'pda-msg pda-msg--err' : 'pda-msg pda-msg--ok' },
        hasDiff
          ? `实盘已提交：${num(res.diff_count)} 行差异，差异率 ${pct(num(res.diff_rate))}`
          : '实盘已提交，账实一致，可直接在桌面端过账'));

      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, res.stocktake_no),
          h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, '已提交')),
        kv('已盘行数', `${num(res.counted_count)} 行`),
        kv('差异行数', `${num(res.diff_count)} 行`, hasDiff ? 't-warn' : 't-success'),
        kv('盘盈 / 盘亏', `+${num(res.gain_qty)} / -${num(res.loss_qty)} 件`),
        kv('重大差异', `${num(res.major_lines)} 行`, num(res.major_lines) ? 't-danger' : ''),
      ]));

      if (num(res.major_lines)) {
        ui.body.appendChild(h('div', { class: 'pda-card' },
          h('div', { class: 'pda-card__k', style: { marginBottom: '6px' } }, '已自动生成异常工单'),
          (res.tickets || []).map(t => h('div', { class: 'pda-card__sn' }, '· ' + t)),
          h('div', { class: 'pda-card__sn' }, '需在桌面端「异常处理执行」闭环后，才能在盘点执行页过账')));
      }

      setFoot(
        footBtn('继续盘点', { onClick: () => renderList() }),
        footBtn('回首页', { primary: true, onClick: () => ctx.navigate('/pda') }),
      );
    }

    await renderList();
  },

  unmount() {
    setPdaView(false);
  },
};
