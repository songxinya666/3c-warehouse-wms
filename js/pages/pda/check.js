/**
 * PDA 复核 — 选订单 → 逐行核对数量 → 扫 IMEI 逐台校验 → 复核通过
 *
 * 复核是出库最后一道人工卡口：数量对不上或 IMEI 不属于本单，
 * 一律不放行（服务端会自动开 CHECK_DIFF 异常并锁单），手持端只做「更快地发现」。
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import {
  pdaPage, setPdaView, scanBox, stepper, flash, msgArea, emptyBox, card, kv, footBtn,
} from './pdaKit.js?v=1.0.17';

export default {
  title: 'PDA 复核',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '出库复核', back: '/pda' });
    const tip = msgArea();

    let order = null;
    let lines = [];
    let allocs = [];
    let inputs = new Map();     // line_no -> { actual, sns }
    let cartons = 1;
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
      order = null;
      clear(ui.body);
      ui.body.appendChild(tip.el);
      ui.rightEl.textContent = '待复核订单';

      const orders = (await db.all('sales_order', { where: { status: 'PICKED' } }))
        .sort((a, b) => String(a.promised_ship_at || '').localeCompare(String(b.promised_ship_at || '')));

      const scan = scanBox({
        placeholder: '扫出库订单号',
        hint: '扫到即打开复核；也可点选下方列表',
        onScan: code => {
          const hit = orders.find(o => String(o.order_no).toLowerCase() === code.toLowerCase());
          if (hit) openOrder(hit.order_no);
          else { flash('err'); tip.show(`未找到已拣货订单：${code}`, 'err'); }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(h('div', { class: 'pda-card__seq', style: { margin: '4px 2px 8px' } },
        `待复核订单：${orders.length} 单`));

      if (!orders.length) {
        ui.body.appendChild(emptyBox(
          '当前没有已拣货待复核的订单。\n需先在桌面端完成「拣货确认」，订单才会进入复核队列。',
          '刷新', () => ctx.refresh()));
        scan.focus();
        return;
      }

      for (const o of orders) {
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, o.order_no),
            h('span', { class: 'tag tag--warn', style: { marginLeft: 'auto' } }, '待复核')),
          kv('客户', o.customer_name || o.customer_code || '-'),
          kv('已拣数量', `${num(o.picked_qty)} 件 · ${num(o.line_count)} 行`),
          kv('承诺发运', o.promised_ship_at ? String(o.promised_ship_at).slice(5, 16) : '-'),
        ], { onClick: () => openOrder(o.order_no) }));
      }

      scan.focus();
    }

    /* ============================ 复核详情 ============================ */
    async function openOrder(no) {
      order = await db.get('sales_order', no);
      lines = (await db.all('sales_order_line', { where: { order_no: no } }))
        .sort((a, b) => num(a.line_no) - num(b.line_no));
      allocs = (await db.all('outbound_allocation', { where: { order_no: no } }))
        .filter(a => a.status === 'PICKED' || a.status === 'PARTIAL');

      const pickedOf = l => allocs.filter(a => num(a.line_no) === num(l.line_no))
        .reduce((x, a) => x + num(a.qty_picked), 0);

      inputs = new Map(lines.map(l => [num(l.line_no), { actual: pickedOf(l), sns: [] }]));
      activeLineNo = lines.length ? num(lines[0].line_no) : null;
      cartons = num(order.carton_count) || 1;
      tip.clear();
      renderDetail();
    }

    function renderDetail() {
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const lineOf = no => lines.find(l => num(l.line_no) === num(no));
      const expectedOf = l => allocs.filter(a => num(a.line_no) === num(l.line_no))
        .reduce((x, a) => x + num(a.qty_picked), 0);
      const snsOf = l => allocs.filter(a => num(a.line_no) === num(l.line_no))
        .flatMap(a => a.serial_sns || []);

      const handleScan = code => {
        const upper = code.toUpperCase();

        // 15 位（含）以上纯数字 → IMEI
        if (/^\d{12,16}$/.test(code)) {
          const owner = lines.find(l => snsOf(l).includes(code));
          if (!owner) {
            flash('err');
            tip.show(`${code} 不属于本单任何拣货明细，可能是错发或漏录`, 'err');
            return;
          }
          const input = inputs.get(num(owner.line_no));
          if (input.sns.includes(code)) {
            flash('err');
            tip.show(`${code} 已扫过，请勿重复扫码`, 'err');
            return;
          }
          input.sns.push(code);
          activeLineNo = num(owner.line_no);
          flash('ok');
          tip.show(`${code} 校验通过（第 ${owner.line_no} 行 ${input.sns.length}/${snsOf(owner).length} 台）`, 'ok');
          renderDetail();
          return;
        }

        // 其他码：当作 SKU 定位
        const bySku = lines.find(l => String(l.sku_code).toUpperCase() === upper);
        if (bySku) {
          flash('ok');
          activeLineNo = num(bySku.line_no);
          tip.show(`已定位到 ${upper} 行`, 'ok');
          renderDetail();
          return;
        }
        flash('err');
        tip.show(`无法识别的条码：${code}`, 'err');
      };

      const scan = scanBox({
        placeholder: '扫 IMEI 逐台校验',
        hint: '扫 IMEI 自动匹配到对应明细行；扫 SKU 定位行',
        onScan: handleScan,
      });
      ui.body.appendChild(scan.el);

      /* ---------- 头部 ---------- */
      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, order.order_no),
          h('span', { class: 'tag tag--warn', style: { marginLeft: 'auto' } }, '待复核')),
        kv('客户', order.customer_name || '-'),
        kv('已拣数量', `${num(order.picked_qty)} 件`),
      ]));

      /* ---------- 汇总 ---------- */
      const sumEl = h('div', { class: 'pda-card', style: { background: 'var(--c-surface-3)' } });
      const paintSum = () => {
        clear(sumEl);
        const exp = lines.reduce((a, l) => a + expectedOf(l), 0);
        const act = lines.reduce((a, l) => a + num(inputs.get(num(l.line_no)).actual), 0);
        const scanned = lines.reduce((a, l) => a + inputs.get(num(l.line_no)).sns.length, 0);
        const totalSns = lines.reduce((a, l) => a + snsOf(l).length, 0);
        sumEl.appendChild(kv('应复核', `${exp} 件`));
        sumEl.appendChild(kv('实复核', `${act} 件`, act === exp ? 't-success' : 't-danger'));
        sumEl.appendChild(kv('IMEI 已扫', `${scanned} / ${totalSns} 台`, scanned ? 't-success' : ''));
        if (act !== exp) {
          sumEl.appendChild(h('div', { class: 'pda-msg pda-msg--err', style: { margin: '6px 0 0' } },
            `数量不符 ${act - exp > 0 ? '+' : ''}${act - exp} 件，提交将被判定复核失败并锁单`));
        }
        if (totalSns && scanned < totalSns) {
          sumEl.appendChild(h('div', { class: 'pda-card__sn' },
            `未扫的 ${totalSns - scanned} 台将按拣货记录默认通过（实机作业应全部扫码）`));
        }
      };

      /* ---------- 行 ---------- */
      for (const l of lines) {
        const input = inputs.get(num(l.line_no));
        const exp = expectedOf(l);
        const totalSns = snsOf(l).length;

        const snHost = h('div', {});
        const paintSns = () => {
          clear(snHost);
          if (!totalSns) return;
          snHost.appendChild(h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__k' }, 'IMEI 已扫'),
            h('span', { class: 'pda-card__v ' + (input.sns.length >= totalSns ? 't-success' : 't-warn') },
              `${input.sns.length} / ${totalSns} 台`)));
          if (input.sns.length) snHost.appendChild(h('div', { class: 'pda-card__sn' }, input.sns.slice(-5).join(' · ')));
        };

        const st = stepper({
          value: input.actual,
          min: 0,
          max: Math.max(exp, 10),
          onChange: v => { input.actual = v; paintSum(); },
        });

        paintSns();
        const el = card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__seq' }, `#${l.line_no}`),
            h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `应复核 ${exp}`)),
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          kv('SKU / 批次', `${l.sku_code} · ${l.batch_no || '-'}`, 't-xs'),
          st.el,
          snHost,
        ]);
        if (num(activeLineNo) === num(l.line_no)) el.classList.add('is-active');
        ui.body.appendChild(el);
      }
      paintSum();
      ui.body.appendChild(sumEl);

      /* ---------- 箱数 ---------- */
      const cartonEl = h('div', { class: 'pda-card' },
        h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__k' }, '装箱数')),
        (() => {
          const st = stepper({ value: cartons, min: 1, max: 200, onChange: v => { cartons = v; } });
          return st.el;
        })());
      ui.body.appendChild(cartonEl);

      ui.body.scrollTop = 0;
      scan.focus();

      setFoot(
        footBtn('返回', { onClick: () => renderList() }),
        footBtn('全部通过', { onClick: submitCheck }),
      );
    }

    async function submitCheck() {
      const payloadLines = lines.map(l => {
        const input = inputs.get(num(l.line_no));
        return {
          line_no: num(l.line_no),
          actual_qty: num(input.actual),
          sns: input.sns.slice(),
        };
      });

      try {
        const res = await command('outbound.check', {
          order_no: order.order_no,
          lines: payloadLines,
          carton_count: cartons,
        });
        flash('ok');
        renderDone(res);
      } catch (e) {
        flash('err');
        tip.show(`复核提交失败：${e.message}`, 'err');
        ui.body.scrollTop = 0;
      }
    }

    function renderDone(res) {
      clear(ui.body);
      ui.body.appendChild(tip.el);
      const pass = !!res.pass;

      ui.body.appendChild(h('div', { class: pass ? 'pda-msg pda-msg--ok' : 'pda-msg pda-msg--err' },
        pass ? `复核通过，已生成复核单 ${res.check.check_no}` : '复核不符，订单已锁定并生成异常工单'));

      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, res.check.check_no),
          h('span', { class: 'tag ' + (pass ? 'tag--success' : 'tag--danger'), style: { marginLeft: 'auto' } },
            pass ? 'PASS' : 'FAIL')),
        kv('订单', res.check.order_no),
        kv('应复核 / 实复核', `${num(res.check.expected_qty)} / ${num(res.check.checked_qty)} 件`),
        kv('序列号校验台数', `${num(res.check.serial_check)} 台`),
        kv('装箱数', `${num(res.check.carton_count)} 箱`),
      ]));

      if (!pass && res.problems && res.problems.length) {
        ui.body.appendChild(h('div', { class: 'pda-card' },
          h('div', { class: 'pda-card__k', style: { marginBottom: '6px' } }, '问题明细'),
          res.problems.map(p => h('div', { class: 'pda-card__sn' }, '· ' + p))));
      }

      setFoot(
        footBtn('继续复核', { onClick: () => renderList() }),
        pass
          ? footBtn('回首页', { primary: true, onClick: () => ctx.navigate('/pda') })
          : footBtn('去异常处理', { primary: true, onClick: () => ctx.navigate('/exception/handle') }),
      );
    }

    await renderList();
  },

  unmount() {
    setPdaView(false);
  },
};
