/**
 * SKU 档案 — 3C 数码商品主数据
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal, buildForm } from '../../ui/components/form.js?v=1.0.17';
import { openModal, confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { abcTag, boolTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { money, num, dateStr, nowIso } from '../../core/format.js?v=1.0.17';
import { parseCsv, pickFile, toCsv } from '../../core/csv.js?v=1.0.17';
import { downloadText } from '../../core/utils.js?v=1.0.17';
import { CATEGORY_DICT, TONE } from '../../core/enums.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { log } from '../../services/auditService.js?v=1.0.17';

const CATEGORY_OPTIONS = Object.entries(CATEGORY_DICT).map(([value, label]) => ({ value, label }));
const ABC_OPTIONS = [{ value: 'A', label: 'A 类' }, { value: 'B', label: 'B 类' }, { value: 'C', label: 'C 类' }];
const CYCLE_OPTIONS = [{ value: 7, label: '7 天' }, { value: 14, label: '14 天' }, { value: 30, label: '30 天' }, { value: 90, label: '90 天' }];

const FORM_FIELDS = [
  { type: 'section', label: '基础信息' },
  { key: 'sku_code', label: 'SKU 编码', required: true, placeholder: '如 PH-XM-SN-STD-001', hint: '电商标准编码：类目-产品(品牌)-属性-规格-序号', span: 1 },
  { key: 'sku_name', label: '商品名称', required: true, placeholder: '如 Xiaomi 15', span: 1 },
  { key: 'category', label: '品类', type: 'select', options: CATEGORY_OPTIONS, required: true },
  { key: 'brand', label: '品牌', required: true },
  { key: 'model', label: '型号规格', placeholder: '如 标准版 / 42mm' },
  { key: 'barcode', label: '条码', placeholder: '13 位商品条码' },
  { key: 'uom', label: '计量单位', default: '台', required: true },
  { type: 'section', label: '库存与计价' },
  { key: 'unit_cost', label: '单件成本（元）', type: 'number', required: true, min: 0, step: 0.01 },
  { key: 'unit_volume', label: '单件体积（m³）', type: 'number', min: 0, step: 0.00001, default: 0.0003 },
  { key: 'safety_stock', label: '安全库存', type: 'number', required: true, min: 0, default: 20 },
  { key: 'pack_qty', label: '装箱数（件/箱）', type: 'number', min: 1, default: 10 },
  { type: 'section', label: '管理策略' },
  { key: 'abc_class', label: 'ABC 分类', type: 'select', options: ABC_OPTIONS, required: true, default: 'C' },
  { key: 'stocktake_cycle', label: '盘点周期', type: 'select', options: CYCLE_OPTIONS, required: true, default: 30 },
  { key: 'is_serial', label: '序列号管理', type: 'checkbox', checkboxLabel: '一物一码（IMEI）', hint: '手机、智能手表必须开启' },
  { key: 'is_valuable', label: '贵重品', type: 'checkbox', checkboxLabel: '是', hint: '贵重品默认高频盘点' },
  { key: 'shelf_life_days', label: '保质期（天）', type: 'number', min: 0, default: 0, hint: '0 表示无保质期' },
  { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '启用' }, { value: 'DISABLED', label: '停用' }], default: 'ACTIVE' },
];

export default {
  title: 'SKU 档案',

  async mount(root) {
    let inst = null;

    inst = createListPage(root, {
      title: 'SKU 档案',
      desc: '3C 数码商品主数据 · 品类 / 成本 / 安全库存 / ABC 分类 / 序列号管理',
      pageSize: 20,
      selectable: 'single',
      rowKey: 'sku_code',
      defaultSort: { field: 'sku_code', dir: 'asc' },

      filters: [
        { key: 'kw', label: 'SKU / 名称 / 条码', type: 'text', width: 180, placeholder: '输入编码或名称' },
        { key: 'category', label: '品类', type: 'select', options: CATEGORY_OPTIONS },
        { key: 'abc', label: 'ABC 分类', type: 'select', options: ABC_OPTIONS },
        { key: 'serial', label: '序列号管理', type: 'select', options: [{ value: '1', label: '是' }, { value: '0', label: '否' }] },
        { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '启用' }, { value: 'DISABLED', label: '停用' }] },
      ],

      columns: [
        { key: 'sku_code', title: 'SKU 编码', width: 118, sortable: true, fixed: 'left', render: r => h('span', { class: 't-mono' }, r.sku_code) },
        { key: 'sku_name', title: '商品名称', width: 190, sortable: true },
        { key: 'category', title: '品类', width: 96, render: r => CATEGORY_DICT[r.category] || r.category },
        { key: 'brand', title: '品牌', width: 80 },
        { key: 'uom', title: '单位', width: 56, align: 'center' },
        { key: 'unit_cost', title: '单件成本', width: 96, align: 'right', sortable: true, render: r => money(r.unit_cost) },
        { key: 'safety_stock', title: '安全库存', width: 84, align: 'right', sortable: true },
        { key: 'abc_class', title: 'ABC', width: 62, align: 'center', render: r => abcTag(r.abc_class) },
        { key: 'stocktake_cycle', title: '盘点周期', width: 84, align: 'center', render: r => `${r.stocktake_cycle} 天` },
        { key: 'is_serial', title: '序列号', width: 74, align: 'center', render: r => boolTag(r.is_serial, '一物一码', '否', TONE.INFO) },
        { key: 'is_valuable', title: '贵重品', width: 72, align: 'center', render: r => boolTag(r.is_valuable, '是', '否', TONE.DANGER) },
        { key: 'status', title: '状态', width: 68, align: 'center', render: r => toneTag(r.status === 'ACTIVE' ? '启用' : '停用', r.status === 'ACTIVE' ? TONE.SUCCESS : TONE.NEUTRAL, { noDot: true }) },
        {
          key: '_op', title: '操作', width: 76, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const b1 = h('button', { class: 'btn btn--text' }, '编辑');
            b1.addEventListener('click', e => { e.stopPropagation(); editSku(row); });
            box.appendChild(b1);
            return box;
          },
        },
      ],

      empty: { title: '暂无 SKU 档案', hint: '点击底部「新增 SKU」创建，或用「导入 CSV」批量导入' },

      async fetchAll(f) {
        const where = {};
        if (f.category) where.category = f.category;
        if (f.abc) where.abc_class = f.abc;
        if (f.status) where.status = f.status;
        if (f.serial === '1') where.is_serial = true;
        if (f.serial === '0') where.is_serial = false;
        if (f.kw) {
          where.$or = [
            { sku_code: { like: f.kw } },
            { sku_name: { like: f.kw } },
            { barcode: { like: f.kw } },
          ];
        }
        return db.all('sku', { where, orderBy: [{ field: 'sku_code', dir: 'asc' }] });
      },

      primaryActions: ctx => [
        { text: '新增 SKU', type: 'primary', perm: 'base.sku.write', onClick: () => editSku(null) },
        {
          text: '编辑选中', perm: 'base.sku.write',
          disabled: () => false,
          onClick: ctx2 => {
            const code = ctx2.selection[0];
            if (!code) return toast.warn('请先勾选一条 SKU 记录');
            const row = ctx2.rows.find(r => r.sku_code === code);
            editSku(row);
          },
        },
        { text: '导入 CSV', perm: 'base.sku.write', onClick: () => importCsv(ctx) },
        { text: '下载模板', onClick: () => downloadTemplate() },
      ],

      footerActions: ctx => [
        { text: '导出全部结果', onClick: () => exportAll(ctx) },
      ],

      hint: ctx => `共 ${ctx.rows.length} 个 SKU · 手机/手表开启一物一码，贵重品默认高频盘点`,
    });

    async function editSku(row) {
      try {
        assertPerm('base.sku.write');
      } catch (e) { toast.err(e.message); return; }

      const isNew = !row;
      const values = row ? { ...row } : { status: 'ACTIVE', abc_class: 'C', stocktake_cycle: 30, uom: '台', safety_stock: 20, pack_qty: 10, unit_volume: 0.0003, shelf_life_days: 0, is_serial: false, is_valuable: false };

      const fields = FORM_FIELDS.map(f => ({ ...f }));
      const form = await openFormModal({
        title: isNew ? '新增 SKU' : `编辑 SKU · ${row.sku_code}`,
        sub: '序列号管理开启后，该 SKU 在入库时需逐台采集 IMEI',
        fields,
        values,
        width: 780,
        notice: isNew ? '品类占比建议：手机 15~20%、耳机 25~30%、配件 35~40%、智能手表 10~15%' : '',
      });
      if (!form) return;

      if (isNew) {
        const exists = await db.get('sku', form.sku_code);
        if (exists) { toast.err(`SKU 编码 ${form.sku_code} 已存在`); return; }
      }

      const rec = {
        ...form,
        unit_cost: Number(form.unit_cost) || 0,
        unit_volume: Number(form.unit_volume) || 0,
        safety_stock: Number(form.safety_stock) || 0,
        pack_qty: Number(form.pack_qty) || 1,
        stocktake_cycle: Number(form.stocktake_cycle) || 30,
        shelf_life_days: Number(form.shelf_life_days) || 0,
        is_serial: !!form.is_serial,
        is_valuable: !!form.is_valuable,
      };

      await db.transaction(['sku', 'operation_log'], 'readwrite', async tx => {
        const before = isNew ? null : await tx.get('sku', form.sku_code);
        await tx.put('sku', rec);
        await log(tx, {
          module: '基础资料', action: isNew ? '新增 SKU' : '编辑 SKU',
          tableName: 'sku', rowKey: form.sku_code, before, after: rec,
        });
      });

      toast.ok(isNew ? `SKU ${form.sku_code} 已创建` : '已保存');
      inst.refresh();
    }

    async function importCsv(ctx) {
      const files = await pickFile();
      if (!files.length) return;
      const { rows } = parseCsv(files[0].text);
      if (!rows.length) { toast.err('文件中没有可解析的数据行'); return; }

      const required = ['SKU 编码', '商品名称', '品类', '单件成本', '安全库存'];
      const missing = required.filter(k => !(k in rows[0]));
      if (missing.length) {
        toast.err('缺少必要列：' + missing.join('、'), { detail: '请先「下载模板」，按模板表头填写后再导入' });
        return;
      }

      const catReverse = Object.fromEntries(Object.entries(CATEGORY_DICT).map(([k, v]) => [v, k]));
      const errors = [];
      const records = [];

      rows.forEach((r, i) => {
        const code = r['SKU 编码'];
        const name = r['商品名称'];
        const cat = catReverse[r['品类']] || r['品类'];
        if (!code) { errors.push(`第 ${i + 2} 行：SKU 编码为空`); return; }
        if (!name) { errors.push(`第 ${i + 2} 行：商品名称为空`); return; }
        if (!CATEGORY_DICT[cat]) { errors.push(`第 ${i + 2} 行：品类「${r['品类']}」无法识别`); return; }
        records.push({
          sku_code: code,
          sku_name: name,
          category: cat,
          brand: r['品牌'] || '',
          model: r['型号规格'] || '',
          uom: r['计量单位'] || '台',
          pack_qty: Number(r['装箱数']) || 10,
          barcode: r['条码'] || '',
          spec: '',
          unit_cost: Number(r['单件成本']) || 0,
          unit_volume: Number(r['单件体积']) || 0.0003,
          is_valuable: String(r['贵重品'] || '').includes('是') || cat === 'PHONE',
          is_serial: String(r['序列号管理'] || '').includes('是') || cat === 'PHONE' || cat === 'WATCH',
          safety_stock: Number(r['安全库存']) || 0,
          stocktake_cycle: Number(String(r['盘点周期'] || '30').replace(/[^\d]/g, '')) || 30,
          abc_class: (r['ABC 分类'] || 'C').toUpperCase().slice(0, 1),
          shelf_life_days: 0,
          status: 'ACTIVE',
          created_at: nowIso(),
        });
      });

      if (errors.length) {
        openModal({
          title: '导入校验未通过',
          sub: `共 ${errors.length} 行有问题，未导入任何数据`,
          body: h('div', { class: 'check-list' }, errors.slice(0, 30).map(e => h('div', { class: 'check-item is-bad' }, e))),
          width: 620,
        });
        return;
      }

      const okImport = await confirmDialog({
        title: '确认导入',
        message: `将导入 ${records.length} 个 SKU，已存在同编码的记录会被覆盖。`,
        type: 'warn',
        okText: '确认导入',
      });
      if (!okImport) return;

      await db.insertMany('sku', records);
      await db.transaction(['operation_log'], 'readwrite', async tx => {
        await log(tx, { module: '基础资料', action: 'CSV 导入 SKU', tableName: 'sku', rowKey: `${records.length} 条`, after: { count: records.length, file: files[0].name } });
      });
      toast.ok(`已导入 ${records.length} 个 SKU`);
      inst.refresh();
    }

    function downloadTemplate() {
      const cols = [
        { title: 'SKU 编码', key: 'a' }, { title: '商品名称', key: 'b' }, { title: '品类', key: 'c' },
        { title: '品牌', key: 'd' }, { title: '型号规格', key: 'e' }, { title: '计量单位', key: 'f' },
        { title: '装箱数', key: 'g' }, { title: '条码', key: 'h' }, { title: '单件成本', key: 'i' },
        { title: '单件体积', key: 'j' }, { title: '安全库存', key: 'k' }, { title: '盘点周期', key: 'l' },
        { title: 'ABC 分类', key: 'm' }, { title: '序列号管理', key: 'n' }, { title: '贵重品', key: 'o' },
      ];
      const sample = [{
        a: 'PH-VV-SN-STD-001', b: 'vivo X200 Pro', c: '手机', d: 'vivo', e: '标准版', f: '台',
        g: '5', h: '6901234567890', i: '4599', j: '0.0006', k: '25', l: '7 天',
        m: 'A', n: '是', o: '是',
      }];
      downloadText('SKU档案导入模板.csv', toCsv(sample, cols), 'text/csv;charset=utf-8');
      toast.info('模板已下载，品类请填写：手机 / 智能手表 / 耳机 / 充电器/配件');
    }

    function exportAll(ctx) {
      const cols = [
        { title: 'SKU 编码', key: 'sku_code' }, { title: '商品名称', key: 'sku_name' },
        { title: '品类', key: 'category', exportValue: r => CATEGORY_DICT[r.category] || r.category },
        { title: '品牌', key: 'brand' }, { title: '型号规格', key: 'model' },
        { title: '计量单位', key: 'uom' }, { title: '条码', key: 'barcode' },
        { title: '单件成本', key: 'unit_cost' }, { title: '单件体积', key: 'unit_volume' },
        { title: '安全库存', key: 'safety_stock' }, { title: '盘点周期(天)', key: 'stocktake_cycle' },
        { title: 'ABC 分类', key: 'abc_class' },
        { title: '序列号管理', key: 'is_serial', exportValue: r => (r.is_serial ? '是' : '否') },
        { title: '贵重品', key: 'is_valuable', exportValue: r => (r.is_valuable ? '是' : '否') },
        { title: '状态', key: 'status', exportValue: r => (r.status === 'ACTIVE' ? '启用' : '停用') },
      ];
      downloadText(`SKU档案_${dateStr(new Date())}.csv`, toCsv(ctx.rows, cols), 'text/csv;charset=utf-8');
      toast.ok(`已导出 ${ctx.rows.length} 行`);
    }
  },

  unmount() {},
};
