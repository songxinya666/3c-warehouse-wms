/**
 * schema.js — 数据表定义（43 张）
 *
 * 约定：
 *  - keyPath 为字符串时是单字段主键；为数组时是复合主键
 *  - autoIncrement 用于流水/日志/轨迹类表（只增不改）
 *  - indexes: { name, keyPath, unique }
 *  - IDB 不建立真实外键，引用完整性由服务层校验
 */

export const TABLES = [
  /* ==================== A. 主数据（8） ==================== */
  {
    name: 'zone', cn: '库区档案', keyPath: 'zone_code',
    fields: ['zone_code', 'zone_name', 'zone_type', 'capacity_max', 'capacity_uom', 'remark', 'is_active'],
    indexes: [{ name: 'zone_type', keyPath: 'zone_type' }],
  },
  {
    name: 'location', cn: '库位档案', keyPath: 'location_code',
    fields: ['location_code', 'zone_code', 'zone_type', 'loc_type', 'aisle', 'rack', 'level', 'bin',
      'capacity_qty', 'capacity_vol', 'allow_mix_sku', 'pick_seq', 'status', 'remark', 'is_active'],
    indexes: [
      { name: 'zone_code', keyPath: 'zone_code' },
      { name: 'zone_pick', keyPath: ['zone_code', 'pick_seq'] },
      { name: 'status', keyPath: 'status' },
      { name: 'loc_type', keyPath: 'loc_type' },
    ],
  },
  {
    name: 'sku', cn: '商品档案', keyPath: 'sku_code',
    fields: ['sku_code', 'sku_name', 'category', 'brand', 'model', 'uom', 'pack_qty', 'barcode',
      'spec', 'unit_cost', 'unit_volume', 'is_valuable', 'is_serial', 'safety_stock',
      'stocktake_cycle', 'abc_class', 'shelf_life_days', 'status', 'created_at'],
    indexes: [
      { name: 'category', keyPath: 'category' },
      { name: 'barcode', keyPath: 'barcode' },
      { name: 'cat_abc', keyPath: ['category', 'abc_class'] },
      { name: 'is_serial', keyPath: 'is_serial' },
      { name: 'status', keyPath: 'status' },
    ],
  },
  {
    name: 'supplier', cn: '供应商档案', keyPath: 'supplier_code',
    fields: ['supplier_code', 'supplier_name', 'contact', 'phone', 'lead_time_days', 'status', 'remark'],
    indexes: [{ name: 'status', keyPath: 'status' }],
  },
  {
    name: 'customer', cn: '客户档案', keyPath: 'customer_code',
    fields: ['customer_code', 'customer_name', 'channel', 'contact', 'phone', 'address', 'priority', 'status'],
    indexes: [{ name: 'channel', keyPath: 'channel' }, { name: 'status', keyPath: 'status' }],
  },
  {
    name: 'carrier', cn: '承运商档案', keyPath: 'carrier_code',
    fields: ['carrier_code', 'carrier_name', 'service_type', 'cutoff_time', 'avg_lead_hours', 'status'],
    indexes: [{ name: 'status', keyPath: 'status' }],
  },
  {
    name: 'user', cn: '用户', keyPath: 'user_code',
    fields: ['user_code', 'user_name', 'role_code', 'dept', 'phone', 'status', 'last_login_at'],
    indexes: [{ name: 'role_code', keyPath: 'role_code' }, { name: 'status', keyPath: 'status' }],
  },
  {
    name: 'role', cn: '角色权限', keyPath: 'role_code',
    fields: ['role_code', 'role_name', 'description', 'perms', 'is_system'],
    indexes: [],
  },

  /* ==================== B. 入库（8） ==================== */
  {
    name: 'purchase_order', cn: '采购订单(头)', keyPath: 'po_no',
    fields: ['po_no', 'supplier_code', 'supplier_name', 'order_date', 'expected_arrival_date',
      'line_count', 'total_qty', 'received_qty', 'putaway_qty', 'amount', 'status',
      'buyer', 'remark', 'created_by', 'created_at'],
    indexes: [
      { name: 'supplier_code', keyPath: 'supplier_code' },
      { name: 'status', keyPath: 'status' },
      { name: 'expected_arrival_date', keyPath: 'expected_arrival_date' },
      { name: 'created_at', keyPath: 'created_at' },
    ],
  },
  {
    name: 'purchase_order_line', cn: '采购订单行', keyPath: ['po_no', 'line_no'],
    fields: ['po_no', 'line_no', 'sku_code', 'sku_name', 'batch_no', 'order_qty', 'received_qty',
      'putaway_qty', 'unit_cost', 'expected_date', 'remark'],
    indexes: [{ name: 'po_no', keyPath: 'po_no' }, { name: 'sku_code', keyPath: 'sku_code' }],
  },
  {
    name: 'asn', cn: 'ASN 预约单(头)', keyPath: 'asn_no',
    fields: ['asn_no', 'po_no', 'supplier_code', 'supplier_name', 'expected_arrival_at',
      'dock_no', 'staging_location', 'carrier_code', 'driver', 'plate_no', 'carton_qty',
      'line_count', 'total_qty', 'received_qty', 'status', 'remark', 'created_by', 'created_at'],
    indexes: [
      { name: 'po_no', keyPath: 'po_no' },
      { name: 'supplier_code', keyPath: 'supplier_code' },
      { name: 'status', keyPath: 'status' },
      { name: 'expected_arrival_at', keyPath: 'expected_arrival_at' },
    ],
  },
  {
    name: 'asn_line', cn: 'ASN 预约单行', keyPath: ['asn_no', 'line_no'],
    fields: ['asn_no', 'line_no', 'po_line_no', 'sku_code', 'sku_name', 'batch_no',
      'expected_qty', 'carton_qty', 'unit_cost'],
    indexes: [{ name: 'asn_no', keyPath: 'asn_no' }, { name: 'sku_code', keyPath: 'sku_code' }],
  },
  {
    name: 'receipt', cn: '收货单(头)', keyPath: 'receipt_no',
    fields: ['receipt_no', 'asn_no', 'po_no', 'supplier_code', 'supplier_name', 'arrive_at',
      'receipt_type', 'line_count', 'expected_qty', 'actual_qty', 'diff_qty', 'diff_rate',
      'qc_status', 'qc_done_at', 'staging_location', 'status', 'suspended_reason',
      'operator', 'created_at'],
    indexes: [
      { name: 'asn_no', keyPath: 'asn_no' },
      { name: 'po_no', keyPath: 'po_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'arrive_at', keyPath: 'arrive_at' },
    ],
  },
  {
    name: 'receipt_line', cn: '收货单行(含质检)', keyPath: ['receipt_no', 'line_no'],
    fields: ['receipt_no', 'line_no', 'asn_line_no', 'sku_code', 'sku_name', 'batch_no',
      'expected_qty', 'actual_qty', 'diff_qty', 'diff_rate',
      'qc_result', 'qc_qty_ok', 'qc_qty_ng', 'qc_reason', 'qc_at', 'inspector',
      'staging_location', 'serial_collected', 'status', 'remark'],
    indexes: [
      { name: 'receipt_no', keyPath: 'receipt_no' },
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'status', keyPath: 'status' },
    ],
  },
  {
    name: 'putaway_task', cn: '上架任务(头)', keyPath: 'putaway_no',
    fields: ['putaway_no', 'receipt_no', 'asn_no', 'supplier_code', 'wave_type',
      'line_count', 'total_qty', 'done_qty', 'status', 'assignee', 'start_at', 'finish_at',
      'created_at'],
    indexes: [
      { name: 'receipt_no', keyPath: 'receipt_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'assignee', keyPath: 'assignee' },
    ],
  },
  {
    name: 'putaway_task_line', cn: '上架任务行', keyPath: ['putaway_no', 'line_no'],
    fields: ['putaway_no', 'line_no', 'receipt_no', 'sku_code', 'sku_name', 'batch_no',
      'qty', 'from_location', 'suggest_location', 'target_location', 'actual_qty',
      'serial_count', 'status', 'remark'],
    indexes: [
      { name: 'putaway_no', keyPath: 'putaway_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'sku_code', keyPath: 'sku_code' },
    ],
  },

  /* ==================== C. 出库（9） ==================== */
  {
    name: 'sales_order', cn: '出库订单(头)', keyPath: 'order_no',
    fields: ['order_no', 'customer_code', 'customer_name', 'order_type', 'priority',
      'order_date', 'promised_ship_at', 'carrier_code', 'waybill_no',
      'line_count', 'total_qty', 'allocated_qty', 'picked_qty', 'checked_qty', 'shipped_qty',
      'amount', 'status', 'exception_flag', 'wave_no', 'cancel_reason',
      'created_by', 'created_at'],
    indexes: [
      { name: 'customer_code', keyPath: 'customer_code' },
      { name: 'status', keyPath: 'status' },
      { name: 'promised_ship_at', keyPath: 'promised_ship_at' },
      { name: 'wave_no', keyPath: 'wave_no' },
      { name: 'exception_flag', keyPath: 'exception_flag' },
      { name: 'created_at', keyPath: 'created_at' },
    ],
  },
  {
    name: 'sales_order_line', cn: '出库订单行', keyPath: ['order_no', 'line_no'],
    fields: ['order_no', 'line_no', 'sku_code', 'sku_name', 'batch_no', 'require_qty',
      'allocated_qty', 'picked_qty', 'checked_qty', 'shipped_qty', 'unit_price', 'amount',
      'status', 'remark'],
    indexes: [{ name: 'order_no', keyPath: 'order_no' }, { name: 'sku_code', keyPath: 'sku_code' }],
  },
  {
    name: 'outbound_allocation', cn: '出库分配/锁定明细', keyPath: ['order_no', 'line_no', 'alloc_seq'],
    fields: ['order_no', 'line_no', 'alloc_seq', 'sku_code', 'sku_name', 'batch_no',
      'location_code', 'stock_status', 'qty_alloc', 'qty_picked', 'qty_checked', 'qty_shipped',
      'serial_sns', 'status', 'wave_no', 'picking_no', 'lock_at', 'release_at', 'release_reason'],
    indexes: [
      { name: 'order_no', keyPath: 'order_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'sku_status', keyPath: ['sku_code', 'status'] },
      { name: 'wave_no', keyPath: 'wave_no' },
      { name: 'picking_no', keyPath: 'picking_no' },
      { name: 'lot', keyPath: ['sku_code', 'batch_no', 'location_code'] },
    ],
  },
  {
    name: 'wave', cn: '波次任务(头)', keyPath: 'wave_no',
    fields: ['wave_no', 'wave_date', 'wave_type', 'order_count', 'line_count', 'sku_count',
      'total_qty', 'picked_qty', 'checked_qty', 'shipped_qty', 'pick_zones',
      'status', 'planner', 'released_at', 'finished_at', 'created_at'],
    indexes: [{ name: 'status', keyPath: 'status' }, { name: 'wave_date', keyPath: 'wave_date' }],
  },
  {
    name: 'wave_order', cn: '波次订单关联', keyPath: ['wave_no', 'order_no'],
    fields: ['wave_no', 'order_no', 'seq', 'status'],
    indexes: [{ name: 'wave_no', keyPath: 'wave_no' }, { name: 'order_no', keyPath: 'order_no' }],
  },
  {
    name: 'picking_task', cn: '拣货作业(头)', keyPath: 'picking_no',
    fields: ['picking_no', 'wave_no', 'assignee', 'pick_mode', 'line_count', 'total_qty',
      'picked_qty', 'diff_qty', 'start_at', 'finish_at', 'status', 'device', 'remark'],
    indexes: [
      { name: 'wave_no', keyPath: 'wave_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'assignee', keyPath: 'assignee' },
    ],
  },
  {
    name: 'picking_task_line', cn: '拣货作业行', keyPath: ['picking_no', 'line_no'],
    fields: ['picking_no', 'line_no', 'wave_no', 'order_no', 'order_line_no', 'alloc_seq',
      'sku_code', 'sku_name', 'batch_no', 'location_code', 'require_qty', 'actual_qty',
      'diff_qty', 'serial_sns', 'pick_seq', 'status', 'remark', 'finished_at'],
    indexes: [
      { name: 'picking_no', keyPath: 'picking_no' },
      { name: 'order_no', keyPath: 'order_no' },
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'location_code', keyPath: 'location_code' },
      { name: 'wave_no', keyPath: 'wave_no' },
    ],
  },
  {
    name: 'check_pack', cn: '复核打包', keyPath: 'check_no',
    fields: ['check_no', 'order_no', 'customer_name', 'check_type', 'expected_qty',
      'checked_qty', 'diff_qty', 'serial_check', 'carton_count', 'weight', 'volume',
      'pack_material', 'result', 'fail_reason', 'status', 'checker', 'check_at', 'pack_at', 'remark'],
    indexes: [
      { name: 'order_no', keyPath: 'order_no' },
      { name: 'status', keyPath: 'status' },
      { name: 'check_at', keyPath: 'check_at' },
    ],
  },
  {
    name: 'shipment', cn: '发运单', keyPath: 'shipment_no',
    fields: ['shipment_no', 'order_no', 'customer_name', 'carrier_code', 'carrier_name',
      'waybill_no', 'carton_count', 'total_qty', 'plan_ship_at', 'shipped_at',
      'receiver', 'sign_at', 'status', 'operator', 'remark'],
    indexes: [
      { name: 'order_no', keyPath: 'order_no' },
      { name: 'carrier_code', keyPath: 'carrier_code' },
      { name: 'status', keyPath: 'status' },
      { name: 'shipped_at', keyPath: 'shipped_at' },
    ],
  },

  /* ==================== D. 库存（10） ==================== */
  {
    name: 'inventory_lot', cn: '库存台账', keyPath: ['sku_code', 'batch_no', 'location_code', 'stock_status'],
    fields: ['sku_code', 'sku_name', 'category', 'batch_no', 'location_code', 'zone_code',
      'stock_status', 'qty_on_hand', 'qty_locked', 'qty_frozen', 'qty_available',
      'unit_cost', 'amount', 'receive_at', 'expire_at', 'last_move_at',
      'supplier_code', 'po_no', 'serial_count', 'remark'],
    indexes: [
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'location_code', keyPath: 'location_code' },
      { name: 'batch_no', keyPath: 'batch_no' },
      { name: 'stock_status', keyPath: 'stock_status' },
      { name: 'sku_status', keyPath: ['sku_code', 'stock_status'] },
      { name: 'zone_code', keyPath: 'zone_code' },
    ],
  },
  {
    name: 'inventory_ledger', cn: '库存流水', keyPath: 'id',
    autoIncrement: true,
    fields: ['id', 'seq_no', 'biz_type', 'doc_type', 'doc_no', 'doc_line_no',
      'sku_code', 'sku_name', 'batch_no', 'location_code', 'zone_code', 'stock_status',
      'qty_change', 'qty_after', 'locked_change', 'frozen_change', 'serial_sn',
      'operator', 'created_at', 'remark'],
    indexes: [
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'sku_created', keyPath: ['sku_code', 'created_at'] },
      { name: 'doc_no', keyPath: 'doc_no' },
      { name: 'loc_created', keyPath: ['location_code', 'created_at'] },
      { name: 'biz_created', keyPath: ['biz_type', 'created_at'] },
      { name: 'serial_sn', keyPath: 'serial_sn' },
    ],
  },
  {
    name: 'stock_freeze', cn: '库存冻结台账', keyPath: 'freeze_no',
    fields: ['freeze_no', 'scope_type', 'scope_value', 'sku_code', 'sku_name', 'batch_no',
      'location_code', 'freeze_qty', 'released_qty', 'reason', 'doc_ref',
      'status', 'operator', 'freeze_at', 'release_at', 'release_by'],
    indexes: [
      { name: 'status', keyPath: 'status' },
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'batch_no', keyPath: 'batch_no' },
      { name: 'location_code', keyPath: 'location_code' },
    ],
  },
  {
    name: 'move_order', cn: '移库单(头)', keyPath: 'move_no',
    fields: ['move_no', 'move_type', 'line_count', 'total_qty', 'status',
      'applicant', 'approver', 'apply_at', 'execute_at', 'remark'],
    indexes: [{ name: 'status', keyPath: 'status' }, { name: 'apply_at', keyPath: 'apply_at' }],
  },
  {
    name: 'move_order_line', cn: '移库单行', keyPath: ['move_no', 'line_no'],
    fields: ['move_no', 'line_no', 'sku_code', 'sku_name', 'batch_no', 'stock_status',
      'from_location', 'to_location', 'qty', 'actual_qty', 'from_zone', 'to_zone',
      'status', 'fail_reason'],
    indexes: [
      { name: 'move_no', keyPath: 'move_no' },
      { name: 'from_location', keyPath: 'from_location' },
      { name: 'to_location', keyPath: 'to_location' },
    ],
  },
  {
    name: 'adjust_order', cn: '库存调整单(头)', keyPath: 'adjust_no',
    fields: ['adjust_no', 'adjust_type', 'reason_code', 'line_count', 'total_qty', 'amount',
      'status', 'applicant', 'approver', 'apply_at', 'approve_at', 'execute_at', 'remark'],
    indexes: [{ name: 'status', keyPath: 'status' }, { name: 'adjust_type', keyPath: 'adjust_type' }],
  },
  {
    name: 'adjust_order_line', cn: '库存调整单行', keyPath: ['adjust_no', 'line_no'],
    fields: ['adjust_no', 'line_no', 'sku_code', 'sku_name', 'batch_no', 'location_code',
      'stock_status', 'book_qty', 'actual_qty', 'diff_qty', 'unit_cost', 'amount',
      'reason', 'remark'],
    indexes: [{ name: 'adjust_no', keyPath: 'adjust_no' }, { name: 'sku_code', keyPath: 'sku_code' }],
  },
  {
    name: 'return_order', cn: '退货单(头)', keyPath: 'return_no',
    fields: ['return_no', 'return_type', 'supplier_code', 'supplier_name', 'po_no', 'receipt_no',
      'asn_no', 'exception_no', 'total_qty', 'total_amount', 'exchange_qty', 'replaced_qty',
      'status', 'reason', 'created_at', 'created_by', 'replaced_at', 'closed_at', 'remark'],
    indexes: [
      { name: 'status', keyPath: 'status' },
      { name: 'supplier_code', keyPath: 'supplier_code' },
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'po_no', keyPath: 'po_no' },
    ],
  },
  {
    name: 'return_order_line', cn: '退货单行', keyPath: ['return_no', 'line_no'],
    fields: ['return_no', 'line_no', 'sku_code', 'sku_name', 'batch_no', 'location_code',
      'stock_status', 'qty', 'unit_cost', 'amount', 'remark'],
    indexes: [{ name: 'return_no', keyPath: 'return_no' }, { name: 'sku_code', keyPath: 'sku_code' }],
  },
  {
    name: 'stocktake_task', cn: '盘点任务(头)', keyPath: 'stocktake_no',
    fields: ['stocktake_no', 'take_type', 'scope_type', 'scope_value', 'plan_date',
      'line_count', 'counted_count', 'diff_count', 'gain_qty', 'loss_qty', 'diff_rate',
      'status', 'creator', 'assignee', 'start_at', 'finish_at', 'remark', 'created_at'],
    indexes: [
      { name: 'status', keyPath: 'status' },
      { name: 'plan_date', keyPath: 'plan_date' },
      { name: 'take_type', keyPath: 'take_type' },
    ],
  },
  {
    name: 'stocktake_line', cn: '盘点明细', keyPath: ['stocktake_no', 'line_no'],
    fields: ['stocktake_no', 'line_no', 'location_code', 'zone_code', 'sku_code', 'sku_name',
      'batch_no', 'stock_status', 'abc_class', 'unit_cost', 'book_qty', 'count_qty',
      'diff_qty', 'diff_rate', 'diff_level', 'handle_type', 'count_at', 'counter', 'remark'],
    indexes: [
      { name: 'stocktake_no', keyPath: 'stocktake_no' },
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'location_code', keyPath: 'location_code' },
      { name: 'diff_level', keyPath: 'diff_level' },
    ],
  },
  /* ==================== E. 异常（3） ==================== */
  {
    name: 'exception_ticket', cn: '异常工单', keyPath: 'exception_no',
    fields: ['exception_no', 'exc_type', 'exc_cat', 'exc_sub', 'source', 'level',
      'doc_type', 'doc_no', 'doc_line_no', 'sku_code', 'sku_name', 'batch_no', 'location_code',
      'expect_qty', 'actual_qty', 'diff_qty', 'diff_rate', 'description',
      'status', 'owner', 'creator', 'created_at', 'claim_at', 'closed_at', 'duration_min',
      'handle_type', 'handle_remark', 'inventory_action_done', 'remark'],
    indexes: [
      { name: 'status', keyPath: 'status' },
      { name: 'doc', keyPath: ['doc_type', 'doc_no'] },
      { name: 'exc_type', keyPath: 'exc_type' },
      { name: 'status_created', keyPath: ['status', 'created_at'] },
      { name: 'owner', keyPath: 'owner' },
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'sku_code', keyPath: 'sku_code' },
    ],
  },
  {
    name: 'exception_action', cn: '异常处理轨迹', keyPath: ['exception_no', 'seq'],
    fields: ['exception_no', 'seq', 'action', 'handle_type', 'params', 'inventory_effect',
      'operator', 'created_at', 'remark'],
    indexes: [{ name: 'exception_no', keyPath: 'exception_no' }],
  },
  {
    name: 'alert_record', cn: '预警记录', keyPath: 'alert_no',
    fields: ['alert_no', 'alert_type', 'level', 'object_type', 'object_key', 'object_name',
      'threshold', 'current_value', 'message', 'status', 'created_at', 'resolved_at'],
    indexes: [
      { name: 'status_type', keyPath: ['status', 'alert_type'] },
      { name: 'object', keyPath: ['object_type', 'object_key'] },
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'status', keyPath: 'status' },
    ],
  },

  /* ==================== F. 序列号（2） ==================== */
  {
    name: 'serial_number', cn: '序列号台账', keyPath: 'sn',
    fields: ['sn', 'sku_code', 'sku_name', 'category', 'batch_no', 'po_no', 'asn_no',
      'receipt_no', 'location_code', 'stock_status', 'sn_status', 'order_no', 'shipment_no',
      'customer_code', 'inbound_at', 'outbound_at', 'qc_result', 'warranty_start', 'remark'],
    indexes: [
      { name: 'sku_code', keyPath: 'sku_code' },
      { name: 'sku_status', keyPath: ['sn_status', 'sku_code'] },
      { name: 'location_code', keyPath: 'location_code' },
      { name: 'order_no', keyPath: 'order_no' },
      { name: 'shipment_no', keyPath: 'shipment_no' },
      { name: 'batch_no', keyPath: 'batch_no' },
    ],
  },
  {
    name: 'serial_event', cn: '序列号事件轨迹', keyPath: 'id',
    autoIncrement: true,
    fields: ['id', 'sn', 'event_type', 'doc_type', 'doc_no', 'from_location', 'to_location',
      'from_status', 'to_status', 'operator', 'created_at', 'remark'],
    indexes: [
      { name: 'sn_created', keyPath: ['sn', 'created_at'] },
      { name: 'doc_no', keyPath: 'doc_no' },
      { name: 'sn', keyPath: 'sn' },
      { name: 'created_at', keyPath: 'created_at' },
    ],
  },

  /* ==================== G. 系统（4） ==================== */
  {
    name: 'operation_log', cn: '操作日志', keyPath: 'id',
    autoIncrement: true,
    fields: ['id', 'request_id', 'user_code', 'user_name', 'role_code', 'module', 'action',
      'table_name', 'row_key', 'doc_no', 'before', 'after', 'result', 'error_msg',
      'duration_ms', 'created_at', 'remark'],
    indexes: [
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'user_created', keyPath: ['user_code', 'created_at'] },
      { name: 'table_row', keyPath: ['table_name', 'row_key'] },
      { name: 'request_id', keyPath: 'request_id' },
    ],
  },
  {
    name: 'doc_status_log', cn: '单据状态流水', keyPath: 'id',
    autoIncrement: true,
    fields: ['id', 'doc_type', 'doc_no', 'from_status', 'to_status', 'action',
      'operator', 'operator_role', 'reason', 'created_at'],
    indexes: [
      { name: 'doc', keyPath: ['doc_type', 'doc_no'] },
      { name: 'created_at', keyPath: 'created_at' },
      { name: 'to_status', keyPath: ['to_status', 'created_at'] },
    ],
  },
  {
    name: 'kpi_snapshot', cn: 'KPI 快照', keyPath: ['stat_date', 'metric_key'],
    fields: ['stat_date', 'metric_key', 'metric_value', 'numerator', 'denominator',
      'unit', 'dimension', 'calc_at'],
    indexes: [
      { name: 'stat_date', keyPath: 'stat_date' },
      { name: 'metric_date', keyPath: ['metric_key', 'stat_date'] },
    ],
  },
  {
    name: 'system_config', cn: '系统参数', keyPath: 'config_key',
    fields: ['config_key', 'config_value', 'value_type', 'group', 'description', 'updated_at', 'updated_by'],
    indexes: [{ name: 'group', keyPath: 'group' }],
  },
];

/** 表名 → 定义 */
export const SCHEMA = Object.fromEntries(TABLES.map(t => [t.name, t]));

/** 只读表（禁止业务代码写） */
export const READONLY_TABLES = ['inventory_ledger', 'operation_log', 'doc_status_log', 'serial_event'];

export const TABLE_NAMES = TABLES.map(t => t.name);

/** 表中文名 */
export const TABLE_CN = Object.fromEntries(TABLES.map(t => [t.name, t.cn]));

export const TABLE_COUNT = TABLES.length;
