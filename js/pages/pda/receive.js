/**
 * PDA 收货 — 扫 ASN → 录入实到 → 质检 → 生成上架任务
 *
 * 手持端收货的三个动作和桌面端一致，只是把「一次填完 20 行」拆成
 * 「扫单 → 逐行数数 → 逐行验机」，符合现场边走边扫的节奏。
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import {
  pdaPage, setPdaView, scanBox, stepper, flash, msgArea, emptyBox, card, kv, footBtn, stepsEl,
} from './pdaKit.js?v=1.0.17';

const STEPS = ['扫码选单', '录入实到', '到货质检', '生成任务'];

export default {
  title: 'PDA 收货',

  async mount(root, ctx) {
    const ui = pdaPage(root, { title: '收货登记', back: '/pda' });
    const tip = msgArea();

    let step = 0;
    let asn = null;
    let asnLines = [];
    let receipt = null;
    let receiptLines = [];
    let counts = new Map();   // line_no -> 实到
    let qcMap = new Map();    // line_no -> { ok, reason }

    const setFoot = (...btns) => {
      clear(ui.foot);
      btns.filter(Boolean).forEach(b => ui.foot.appendChild(b));
      if (ui.foot) ui.foot.hidden = btns.filter(Boolean).length === 0;
    };

    const setStep = n => {
      step = n;
      ui.rightEl.textContent = `${Math.min(n + 1, 4)}/4 ${STEPS[Math.min(n, 3)]}`;
    };

    /* ============================ 1. 选单 ============================ */
    async function renderList() {
      setStep(0);
      setFoot(footBtn('刷新列表', { onClick: () => ctx.refresh() }));
      clear(ui.body);
      ui.body.appendChild(tip.el);

      const allAsns = (await db.all('asn', { where: { status: 'SUBMITTED' } }))
        .sort((a, b) => String(a.expected_arrival_at || '').localeCompare(String(b.expected_arrival_at || '')));

      const scan = scanBox({
        placeholder: '扫 ASN 预约单号',
        hint: '扫到即进入录入；也可从下方列表点选',
        onScan: code => {
          const hit = allAsns.find(a => String(a.asn_no).toLowerCase() === code.toLowerCase());
          if (hit) openAsn(hit.asn_no);
          else {
            flash('err');
            tip.show(`未找到待收货的 ASN：${code}`, 'err');
          }
        },
      });
      ui.body.appendChild(scan.el);

      ui.body.appendChild(h('div', { class: 'pda-card__seq', style: { margin: '4px 2px 8px' } },
        `待收货 ASN：${allAsns.length} 张`));

      if (!allAsns.length) {
        ui.body.appendChild(emptyBox(
          '当前没有待收货的 ASN 预约单。需先在桌面端「入库管理 → 新增 ASN 预约单」提交预约。',
          '刷新', () => ctx.refresh()));
        scan.focus();
        return;
      }

      for (const a of allAsns) {
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc' }, a.asn_no),
            h('span', { class: 'pda-card__seq' }, a.dock_no ? `月台 ${a.dock_no}` : ''),
            h('span', { class: 'tag tag--warn', style: { marginLeft: 'auto' } }, '待收货')),
          kv('供应商', a.supplier_name || a.supplier_code || '-'),
          kv('预约到货', a.expected_arrival_at ? dateTime(a.expected_arrival_at).slice(5, 16) : '-'),
          h('div', { class: 'pda-card__row' },
            h('span', { class: 'pda-card__k' }, '预约数量'),
            h('span', { class: 'pda-card__qty' }, `${num(a.total_qty)} 件`),
            h('span', { class: 'pda-card__k' }, `${num(a.line_count)} 行`)),
        ], { onClick: () => openAsn(a.asn_no) }));
      }

      scan.focus();
    }

    /* ============================ 2. 录实到 ============================ */
    async function openAsn(asnNo) {
      asn = await db.get('asn', asnNo);
      if (!asn) { flash('err'); tip.show('ASN 不存在', 'err'); return; }
      asnLines = (await db.all('asn_line', { where: { asn_no: asnNo } }))
        .sort((a, b) => num(a.line_no) - num(b.line_no));
      counts = new Map(asnLines.map(l => [num(l.line_no), num(l.expected_qty)]));
      tip.clear();
      renderCount();
    }

    function renderCount() {
      setStep(1);
      clear(ui.body);
      ui.body.appendChild(tip.el);

      ui.body.appendChild(stepsEl(STEPS.slice(1), 0));
      ui.body.appendChild(h('div', { class: 'pda-card' },
        h('div', { class: 'pda-card__hd' },
          h('span', { class: 'pda-card__loc' }, asn.asn_no),
          h('span', { class: 'pda-card__seq' }, asn.supplier_name || ''),
          h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `暂存位 ${asn.staging_location || '-'}`))));

      const sumEl = h('div', { class: 'pda-card', style: { background: 'var(--c-surface-3)' } });

      const paintSum = () => {
        clear(sumEl);
        const exp = asnLines.reduce((a, l) => a + num(l.expected_qty), 0);
        const act = asnLines.reduce((a, l) => a + (counts.get(num(l.line_no)) || 0), 0);
        const diff = act - exp;
        const rate = exp ? Math.abs(diff) / exp : 0;
        const over = rate > 0.05;
        sumEl.appendChild(kv('合计应到', `${exp} 件`));
        sumEl.appendChild(kv('合计实到', `${act} 件`));
        sumEl.appendChild(kv('差异', `${diff > 0 ? '+' : ''}${diff} 件 · ${pct(rate)}`, over ? 't-danger' : (diff ? 't-warn' : 't-success')));
        if (over) {
          sumEl.appendChild(h('div', { class: 'pda-msg pda-msg--err', style: { marginTop: '8px', marginBottom: 0 } },
            `差异率超过 5% 阈值，提交后将自动生成到货差异异常工单并暂停上架，需回桌面端处理。`));
        }
      };
      paintSum();

      for (const l of asnLines) {
        const st = stepper({
          value: num(l.expected_qty),
          min: 0,
          max: Math.max(num(l.expected_qty) * 3, 10),
          onChange: v => { counts.set(num(l.line_no), v); paintSum(); },
        });
        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc', style: { fontSize: 'var(--fs-sm)' } }, l.sku_code),
            h('span', { class: 'pda-card__seq' }, `批次 ${l.batch_no || '-'}`),
            h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `应到 ${num(l.expected_qty)}`)),
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          st.el,
        ]));
      }

      ui.body.appendChild(sumEl);
      ui.body.scrollTop = 0;

      setFoot(
        footBtn('取消', { onClick: () => { asn = null; tip.clear(); renderList(); } }),
        footBtn('提交到货', { primary: true, onClick: submitArrive }),
      );
    }

    async function submitArrive() {
      const lines = asnLines.map(l => ({
        line_no: num(l.line_no),
        actual_qty: counts.get(num(l.line_no)) || 0,
      }));
      try {
        const res = await command('inbound.arrive', { asn_no: asn.asn_no, lines });
        receipt = await db.get('receipt', res.receiptNo);
        receiptLines = (await db.all('receipt_line', { where: { receipt_no: res.receiptNo } }))
          .sort((a, b) => num(a.line_no) - num(b.line_no));
        qcMap = new Map(receiptLines.map(l => [num(l.line_no), { ok: num(l.actual_qty), reason: '' }]));
        flash('ok');

        if (res.exceptionCount > 0) {
          renderBlocked(res);
        } else {
          renderQc(`收货单 ${res.receiptNo} 已生成，进入质检`);
        }
      } catch (e) {
        flash('err');
        tip.show(`提交失败：${e.message}`, 'err');
        ui.body.insertBefore(tip.el, ui.body.firstChild);
      }
    }

    function renderBlocked(res) {
      setStep(3);
      clear(ui.body);
      ui.body.appendChild(tip.el);
      ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--err' },
        `到货差异超阈值，已生成 ${res.exceptionCount} 张异常工单：${res.exceptions.join('、')}`));
      ui.body.appendChild(h('div', { class: 'pda-card' },
        h('div', { class: 'pda-card__hd' }, h('span', { class: 'pda-card__loc' }, res.receiptNo)),
        kv('收货单状态', '已挂起（暂停上架）', 't-danger'),
        kv('预约单', asn.asn_no),
        kv('后续处理', '需在桌面端「异常管理 → 异常处理执行」闭环后释放'),
        h('div', { class: 'pda-card__sn' }, '本单已收货入库到暂存位，库存数量已记账，但不可上架、不可分配出库'),
      ));
      setFoot(
        footBtn('返回列表', { onClick: () => renderList() }),
        footBtn('去异常页（桌面）', { primary: true, onClick: () => ctx.navigate('/exception/handle') }),
      );
    }

    /* ============================ 3. 质检 ============================ */
    function renderQc(hint = '') {
      setStep(2);
      clear(ui.body);
      ui.body.appendChild(tip.el);

      if (hint) ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--ok' }, hint));
      ui.body.appendChild(stepsEl(STEPS.slice(1), 1));

      const sumEl = h('div', { class: 'pda-card', style: { background: 'var(--c-surface-3)' } });
      const paintSum = () => {
        clear(sumEl);
        const act = receiptLines.reduce((a, l) => a + num(l.actual_qty), 0);
        const ok = receiptLines.reduce((a, l) => a + (qcMap.get(num(l.line_no))?.ok || 0), 0);
        sumEl.appendChild(kv('实到合计', `${act} 件`));
        sumEl.appendChild(kv('合格 / 不合格', `${ok} / ${act - ok} 件`, act - ok ? 't-danger' : 't-success'));
        if (act - ok > 0) {
          sumEl.appendChild(h('div', { class: 'pda-card__sn' }, '不合格品将转为不良品库存并自动生成质检异常工单'));
        }
      };
      paintSum();

      for (const l of receiptLines) {
        const cur = qcMap.get(num(l.line_no));
        const ngEl = h('span', { class: 'pda-card__v t-danger' }, '0');
        const st = stepper({
          value: num(l.actual_qty),
          min: 0,
          max: num(l.actual_qty),
          onChange: v => {
            const item = qcMap.get(num(l.line_no));
            item.ok = v;
            ngEl.textContent = String(num(l.actual_qty) - v);
            paintSum();
          },
        });

        const reason = h('input', {
          class: 'input',
          placeholder: '不合格原因（选填）',
          style: { width: '100%', height: '36px', marginTop: '6px' },
          on: { input: e => { qcMap.get(num(l.line_no)).reason = e.target.value; } },
        });

        ui.body.appendChild(card([
          h('div', { class: 'pda-card__hd' },
            h('span', { class: 'pda-card__loc', style: { fontSize: 'var(--fs-sm)' } }, l.sku_code),
            h('span', { class: 'pda-card__seq' }, `批次 ${l.batch_no || '-'}`),
            h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, `实到 ${num(l.actual_qty)}`)),
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__v', style: { fontWeight: 600 } }, l.sku_name || l.sku_code)),
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__k' }, '合格数量')),
          st.el,
          h('div', { class: 'pda-card__row' }, h('span', { class: 'pda-card__k' }, '不合格'), ngEl),
          reason,
        ]));
      }

      ui.body.appendChild(sumEl);
      ui.body.scrollTop = 0;

      setFoot(
        footBtn('全部合格', {
          onClick: () => {
            for (const l of receiptLines) qcMap.get(num(l.line_no)).ok = num(l.actual_qty);
            renderQc('已全部置为合格，确认后提交');
          },
        }),
        footBtn('提交质检', { primary: true, onClick: submitQc }),
      );
    }

    async function submitQc() {
      const lines = receiptLines.map(l => {
        const it = qcMap.get(num(l.line_no)) || { ok: num(l.actual_qty), reason: '' };
        return {
          line_no: num(l.line_no),
          qc_qty_ok: num(it.ok),
          qc_qty_ng: num(l.actual_qty) - num(it.ok),
          qc_reason: it.reason || '',
        };
      });
      try {
        const res = await command('inbound.qc', { receipt_no: receipt.receipt_no, lines });
        flash('ok');
        renderDone(res);
      } catch (e) {
        flash('err');
        tip.show(`质检提交失败：${e.message}`, 'err');
        ui.body.insertBefore(tip.el, ui.body.firstChild);
      }
    }

    /* ============================ 4. 完成 ============================ */
    function renderDone(res) {
      setStep(3);
      clear(ui.body);
      ui.body.appendChild(tip.el);
      ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--ok' },
        res.putawayNo ? `质检完成，已自动生成上架任务 ${res.putawayNo}` : '质检完成，但没有合格品可上架'));
      if (res.snErrors && res.snErrors.length) {
        ui.body.appendChild(h('div', { class: 'pda-msg pda-msg--err' }, res.snErrors.join('；')));
      }
      ui.body.appendChild(card([
        h('div', { class: 'pda-card__hd' }, h('span', { class: 'pda-card__loc' }, receipt.receipt_no)),
        kv('ASN 预约单', asn.asn_no),
        kv('上架任务', res.putawayNo || '无'),
        kv('下一步', '按推荐库位逐箱上架'),
      ]));

      setFoot(
        footBtn('继续收货', { onClick: () => { tip.clear(); asn = null; renderList(); } }),
        footBtn('去上架', { primary: true, onClick: () => ctx.navigate('/pda/putaway') }),
      );
    }

    /* ============================ 启动 ============================ */
    ui.body.appendChild(tip.el);
    await renderList();
  },

  unmount() {
    setPdaView(false);
  },
};
