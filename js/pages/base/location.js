/**
 * 库位档案 — 四类库区库位，容量规则，占用由库存台账汇总计算（不双写）
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal, buildForm } from '../../ui/components/form.js?v=1.0.17';
import { openModal, confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { LOC_TYPE_DICT, ZONE_TYPE_DICT, TONE } from '../../core/enums.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { log } from '../../services/auditService.js?v=1.0.17';
import { downloadText } from '../../core/utils.js?v=1.0.17';
import { toCsv } from '../../core/csv.js?v=1.0.17';
import { dateStr, pct } from '../../core/format.js?v=1.0.17';

const LOC_TYPE_OPTIONS = Object.entries(LOC_TYPE_DICT).map(([value, label]) => ({ value, label }));
const STATUS_OPTIONS = [{ value: 'AVAILABLE', label: '可用' }, { value: 'FROZEN', label: '冻结' }, { value: 'DISABLED', label: '停用' }];

export default {
  title: '库位档案',

  async mount(root) {
    /* ---------- 先把台账按库位汇总，避免双写 ---------- */
    const occupancy = new Map();
    const lots = await db.all('inventory_lot');
    for (const l of lots) {
      const cur = occupancy.get(l.location_code) || { qty: 0, skus: new Set(), batches: new Set() };
      cur.qty += num(l.qty_on_hand);
      cur.skus.add(l.sku_code);
      cur.batches.add(l.batch_no);
      occupancy.set(l.location_code, cur);
    }

    const zones = await db.all('zone');
    const zoneOptions = zones.map(z => ({ value: z.zone_code, label: `${z.zone_name}（${z.zone_code}）` }));
    const zoneName = new Map(zones.map(z => [z.zone_code, z.zone_name]));

    let inst = null;

    inst = createListPage(root, {
      title: '库位档案',
      desc: '收货暂存位 / 存储位 · 拣货与打包为作业动作，不设库位 · 占用率为台账汇总值',
      pageSize: 50,
      selectable: 'multi',
      rowKey: 'location_code',
      defaultSort: { field: 'location_code', dir: 'asc' },

      filters: [
        { key: 'kw', label: '库位编码', type: 'text', width: 150, placeholder: '如 A-01-1' },
        { key: 'zone_code', label: '库区', type: 'select', options: zoneOptions },
        { key: 'loc_type', label: '库位类型', type: 'select', options: LOC_TYPE_OPTIONS },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'onlyUsed', label: '占用情况', type: 'select', options: [{ value: '1', label: '仅有货' }, { value: '0', label: '仅空位' }] },
      ],

      columns: [
        { key: 'location_code', title: '库位编码', width: 112, sortable: true, fixed: 'left', render: r => h('span', { class: 't-mono' }, r.location_code) },
        { key: 'zone_code', title: '所属库区', width: 96, render: r => zoneName.get(r.zone_code) || r.zone_code },
        { key: 'loc_type', title: '库位类型', width: 100, render: r => LOC_TYPE_DICT[r.loc_type] || r.loc_type },
        { key: 'aisle', title: '巷道', width: 58, align: 'center' },
        { key: 'rack', title: '排', width: 48, align: 'center' },
        { key: 'level', title: '层', width: 48, align: 'center' },
        { key: 'capacity_qty', title: '最大容量', width: 88, align: 'right', sortable: true, render: r => num(r.capacity_qty).toLocaleString() },
        {
          key: '_occ', title: '当前占用', width: 92, align: 'right', sortable: true,
          render: r => num(occupancy.get(r.location_code)?.qty || 0).toLocaleString(),
        },
        {
          key: '_rate', title: '利用率', width: 130, sortable: true,
          render: r => {
            const qty = occupancy.get(r.location_code)?.qty || 0;
            const rate = r.capacity_qty ? qty / r.capacity_qty : 0;
            const cls = rate >= 1 ? 'is-over' : rate >= 0.9 ? 'is-full' : '';
            return h('div', { class: 'bar-mini' },
              h('div', { class: 'bar-mini__track' }, h('div', { class: `bar-mini__fill ${cls}`, style: { width: Math.min(100, rate * 100) + '%' } })),
              h('div', { class: 'bar-mini__txt' }, pct(rate, 0)));
          },
        },
        {
          key: '_sku', title: '存放 SKU', width: 130,
          render: r => {
            const s = occupancy.get(r.location_code);
            if (!s || !s.skus.size) return h('span', { class: 't-muted' }, '-');
            const arr = Array.from(s.skus);
            return h('span', { title: arr.join('、') }, arr.slice(0, 2).join('、') + (arr.length > 2 ? ` +${arr.length - 2}` : ''));
          },
        },
        {
          key: '_batch', title: '存放批次', width: 110,
          render: r => {
            const s = occupancy.get(r.location_code);
            if (!s || !s.batches.size) return h('span', { class: 't-muted' }, '-');
            const arr = Array.from(s.batches);
            return h('span', { class: 't-mono', title: arr.join('、'), style: { fontSize: '11px' } }, arr[0] + (arr.length > 1 ? ` +${arr.length - 1}` : ''));
          },
        },
        { key: 'allow_mix_sku', title: '混SKU', width: 62, align: 'center', render: r => (r.allow_mix_sku ? '允许' : '禁止') },
        { key: 'pick_seq', title: '拣货序号', width: 78, align: 'right', sortable: true },
        {
          key: 'status', title: '状态', width: 70, align: 'center',
          render: r => {
            const map = { AVAILABLE: ['可用', TONE.SUCCESS], FROZEN: ['冻结', TONE.FREEZE], DISABLED: ['停用', TONE.NEUTRAL] };
            const [t, tone] = map[r.status] || ['-', TONE.NEUTRAL];
            return toneTag(t, tone, { noDot: true });
          },
        },
        {
          key: '_op', title: '操作', width: 70, fixed: 'right',
          render: row => {
            const b = h('button', { class: 'btn btn--text' }, '编辑');
            b.addEventListener('click', e => { e.stopPropagation(); editLoc(row); });
            return h('div', { class: 'dt__ops' }, b);
          },
        },
      ],

      empty: { title: '暂无库位', hint: '可以用「批量生成库位」按规则快速铺满仓库' },

      async fetchAll(f) {
        const where = {};
        if (f.zone_code) where.zone_code = f.zone_code;
        if (f.loc_type) where.loc_type = f.loc_type;
        if (f.status) where.status = f.status;
        if (f.kw) where.location_code = { like: f.kw };
        let rows = await db.all('location', { where });
        if (f.onlyUsed === '1') rows = rows.filter(r => (occupancy.get(r.location_code)?.qty || 0) > 0);
        if (f.onlyUsed === '0') rows = rows.filter(r => !(occupancy.get(r.location_code)?.qty || 0));
        return rows;
      },

      primaryActions: () => [
        { text: '新增库位', type: 'primary', perm: 'base.location.write', onClick: () => editLoc(null) },
        { text: '批量生成库位', perm: 'base.location.write', onClick: () => batchGenerate() },
        {
          text: '冻结/解冻', perm: 'base.location.write',
          onClick: ctx => toggleStatus(ctx),
        },
        { text: '导出', onClick: () => exportLocations() },
      ],

      hint: () => `当前占用由库存台账按库位汇总得出，不单独存储，避免双写不一致`,
    });

    async function editLoc(row) {
      try { assertPerm('base.location.write'); } catch (e) { toast.err(e.message); return; }
      const isNew = !row;
      const form = await openFormModal({
        title: isNew ? '新增库位' : `编辑库位 · ${row.location_code}`,
        fields: [
          { key: 'location_code', label: '库位编码', required: true, readonly: !isNew, placeholder: '如 A-01-1 / Z-01' },
          { key: 'zone_code', label: '所属库区', type: 'select', options: zoneOptions, required: true },
          { key: 'loc_type', label: '库位类型', type: 'select', options: LOC_TYPE_OPTIONS, required: true },
          { key: 'aisle', label: '巷道', placeholder: '如 A' },
          { key: 'rack', label: '排', placeholder: '如 01' },
          { key: 'level', label: '层', placeholder: '如 1' },
          { key: 'bin', label: '列', placeholder: '如 1' },
          { key: 'capacity_qty', label: '最大容量（件）', type: 'number', required: true, min: 1 },
          { key: 'capacity_vol', label: '最大体积（m³）', type: 'number', min: 0, step: 0.01 },
          { key: 'pick_seq', label: '拣货序号', type: 'number', required: true, min: 1, hint: '拣货路径按此序号排序，越小越先拣' },
          { key: 'allow_mix_sku', label: '允许混放多 SKU', type: 'checkbox', checkboxLabel: '允许' },
          { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS, default: 'AVAILABLE' },
        ],
        values: row ? { ...row } : { capacity_qty: 400, capacity_vol: 0.5, pick_seq: 1100, allow_mix_sku: true, status: 'AVAILABLE', loc_type: 'STORAGE', zone_code: zones[1]?.zone_code || '' },
        width: 720,
      });
      if (!form) return;

      const rec = {
        ...form,
        capacity_qty: Number(form.capacity_qty) || 1,
        capacity_vol: Number(form.capacity_vol) || 0,
        pick_seq: Number(form.pick_seq) || 1000,
        allow_mix_sku: !!form.allow_mix_sku,
        is_active: form.status !== 'DISABLED',
        zone_type: (zones.find(z => z.zone_code === form.zone_code) || {}).zone_type || 'STORAGE',
      };

      if (isNew) {
        const dup = await db.get('location', rec.location_code);
        if (dup) { toast.err('库位编码已存在'); return; }
      }

      await db.transaction(['location', 'operation_log'], 'readwrite', async tx => {
        const before = isNew ? null : await tx.get('location', rec.location_code);
        await tx.put('location', rec);
        await log(tx, { module: '基础资料', action: isNew ? '新增库位' : '编辑库位', tableName: 'location', rowKey: rec.location_code, before, after: rec });
      });
      toast.ok(isNew ? `库位 ${rec.location_code} 已创建` : '已保存');
      inst.refresh();
    }

    async function batchGenerate() {
      const gen = await openFormModal({
        title: '批量生成库位',
        sub: '按「库区 + 巷道 + 排 + 层」规则批量生成，已存在的库位编码会跳过',
        width: 720,
        fields: [
          { key: 'zone_code', label: '目标库区', type: 'select', options: zoneOptions, required: true, default: zones[1]?.zone_code },
          { key: 'loc_type', label: '库位类型', type: 'select', options: LOC_TYPE_OPTIONS, required: true, default: 'STORAGE' },
          { key: 'aisles', label: '巷道列表', required: true, placeholder: '如 A,B,C', default: 'E,F', hint: '用英文逗号分隔' },
          { key: 'rackFrom', label: '排 起始', type: 'number', required: true, min: 1, default: 1 },
          { key: 'rackTo', label: '排 结束', type: 'number', required: true, min: 1, default: 10 },
          { key: 'levelFrom', label: '层 起始', type: 'number', required: true, min: 1, default: 1 },
          { key: 'levelTo', label: '层 结束', type: 'number', required: true, min: 1, default: 3 },
          { key: 'capacity_qty', label: '单库位容量（件）', type: 'number', required: true, min: 1, default: 400 },
          { key: 'pick_seqStart', label: '拣货序号起始', type: 'number', required: true, min: 1, default: 5000 },
          { key: 'allow_mix_sku', label: '允许混放多 SKU', type: 'checkbox', checkboxLabel: '允许', default: true },
        ],
        notice: '生成规则示例：A-01-1、A-01-2 …… 容量建议按层递减（底层大、高层小）',
      });
      if (!gen) return;

      const aisles = String(gen.aisles || '').split(',').map(s => s.trim()).filter(Boolean);
      const rackFrom = Number(gen.rackFrom), rackTo = Number(gen.rackTo);
      const levelFrom = Number(gen.levelFrom), levelTo = Number(gen.levelTo);
      if (!aisles.length || rackTo < rackFrom || levelTo < levelFrom) {
        toast.err('参数不合法：请检查巷道与排/层区间'); return;
      }
      const preview = aisles.length * (rackTo - rackFrom + 1) * (levelTo - levelFrom + 1);
      const okGen = await confirmDialog({
        title: '确认批量生成',
        message: `将生成最多 ${preview} 个库位（已存在的编码会跳过），确定继续？`,
        type: 'info',
        okText: '开始生成',
      });
      if (!okGen) return;

      const existing = new Set((await db.all('location')).map(l => l.location_code));
      const records = [];
      let seq = Number(gen.pick_seqStart) || 5000;
      for (const a of aisles) {
        for (let r = rackFrom; r <= rackTo; r += 1) {
          for (let l = levelFrom; l <= levelTo; l += 1) {
            const code = `${a}-${String(r).padStart(2, '0')}-${l}`;
            if (existing.has(code)) { seq += 1; continue; }
            records.push({
              location_code: code,
              zone_code: gen.zone_code,
              zone_type: (zones.find(z => z.zone_code === gen.zone_code) || {}).zone_type || 'STORAGE',
              loc_type: gen.loc_type,
              aisle: a, rack: String(r).padStart(2, '0'), level: String(l), bin: '1',
              capacity_qty: Number(gen.capacity_qty) || 400,
              capacity_vol: 0.5,
              allow_mix_sku: !!gen.allow_mix_sku,
              pick_seq: seq,
              status: 'AVAILABLE',
              remark: '批量生成',
              is_active: true,
            });
            seq += 1;
          }
        }
      }
      if (!records.length) { toast.warn('没有新增库位（编码均已存在）'); return; }

      await db.insertMany('location', records);
      await db.transaction(['operation_log'], 'readwrite', async tx => {
        await log(tx, { module: '基础资料', action: '批量生成库位', tableName: 'location', rowKey: `${records.length} 条`, after: { count: records.length, zone: gen.zone_code } });
      });
      toast.ok(`已生成 ${records.length} 个库位`);
      inst.refresh();
    }

    async function toggleStatus(ctx) {
      const codes = ctx.selection;
      if (!codes.length) { toast.warn('请先勾选库位（可多选）'); return; }
      const rows = ctx.rows.filter(r => codes.includes(r.location_code));
      const allFrozen = rows.every(r => r.status === 'FROZEN');
      const okT = await confirmDialog({
        title: allFrozen ? '批量解冻库位' : '批量冻结库位',
        message: `${allFrozen ? '解冻' : '冻结'} ${rows.length} 个库位？`,
        detail: allFrozen ? '解冻后库位恢复可用' : '冻结后该库位不可用于上架与移入',
        type: allFrozen ? 'info' : 'warn',
      });
      if (!okT) return;
      await db.transaction(['location', 'operation_log'], 'readwrite', async tx => {
        for (const r of rows) {
          const next = { ...r, status: allFrozen ? 'AVAILABLE' : 'FROZEN' };
          await tx.put('location', next);
          await log(tx, { module: '基础资料', action: allFrozen ? '解冻库位' : '冻结库位', tableName: 'location', rowKey: r.location_code, before: r, after: next });
        }
      });
      toast.ok(`已${allFrozen ? '解冻' : '冻结'} ${rows.length} 个库位`);
      inst.refresh();
    }

    function exportLocations() {
      const cols = [
        { title: '库位编码', key: 'location_code' }, { title: '库区', key: 'zone_code', exportValue: r => zoneName.get(r.zone_code) || r.zone_code },
        { title: '库位类型', key: 'loc_type', exportValue: r => LOC_TYPE_DICT[r.loc_type] || r.loc_type },
        { title: '巷道', key: 'aisle' }, { title: '排', key: 'rack' }, { title: '层', key: 'level' },
        { title: '最大容量', key: 'capacity_qty' },
        { title: '当前占用', key: '_occ2', exportValue: r => occupancy.get(r.location_code)?.qty || 0 },
        { title: '允许混SKU', key: 'allow_mix_sku', exportValue: r => (r.allow_mix_sku ? '是' : '否') },
        { title: '拣货序号', key: 'pick_seq' }, { title: '状态', key: 'status' },
      ];
      const rows = [];
      const tbl = document.querySelectorAll('.dt tbody tr');
      // 直接导出当前表格数据由 listPage 处理，这里导出全量
      db.all('location').then(all => {
        downloadText(`库位档案_${dateStr(new Date())}.csv`, toCsv(all, cols), 'text/csv;charset=utf-8');
        toast.ok(`已导出 ${all.length} 个库位`);
      });
    }
  },

  unmount() {},
};
