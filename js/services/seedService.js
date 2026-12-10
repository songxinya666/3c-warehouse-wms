/**
 * seedService.js — 基础主数据初始化
 *
 * 严格遵循初始化规则：
 *  - 8/11/15/6 个 SKU（手机 20% / 耳机 27.5% / 配件 37.5% / 智能手表 15%）
 *  - SKU 编码：类目-产品(品牌)-属性-规格-序号，如 PH-XM-SN-STD-001
 *  - 库区只有收货区（8 暂存位）+ 存储区（144 库位），拣货/发货不设库位
 *  - 不生成初始库存与历史业务流水（只有档案）
 */

import { db, cloud } from '../data/datastore.js?v=1.0.17';
import { DEFAULT_ROLES, APP } from '../core/config.js?v=1.0.17';
import { mulberry32, randInt, randFloat, pickOne } from '../core/rand.js?v=1.0.17';
import { dateStr, addDays } from '../core/format.js?v=1.0.17';

const SEED = 20261026;

/* ============================ 主数据定义 ============================ */

const PHONE_MODELS = [
  ['Xiaomi', 'Redmi K80', 1999], ['Xiaomi', 'Xiaomi 15', 4299], ['HUAWEI', 'nova 13', 2699],
  ['HUAWEI', 'Mate 70', 5499], ['OPPO', 'Find X8', 3999], ['vivo', 'X200', 3799],
  ['Apple', 'iPhone 16', 5999], ['Honor', 'Magic7', 4399],
];

const EARPHONE_MODELS = [
  ['Apple', 'AirPods 4', 1299], ['HUAWEI', 'FreeBuds 6i', 399], ['Xiaomi', 'Buds 6', 249],
  ['OPPO', 'Enco Air4', 199], ['Sony', 'WF-C710N', 749], ['Edifier', 'LolliPods Pro', 179],
  ['Baseus', 'AeQur G10', 129], ['QCY', 'T13 ANC', 89], ['JBL', 'Tune Buds', 549],
  ['Honor', 'Earbuds X7', 159], ['vivo', 'TWS 4', 329],
];

const CHARGER_MODELS = [
  ['Anker', '65W GaN 充电器', 129], ['Baseus', '30W 快充头', 45], ['Xiaomi', '33W 充电器', 39],
  ['HUAWEI', '66W 超级快充', 99], ['Apple', '20W USB-C', 145], ['UGREEN', '100W 氮化镓', 189],
  ['PISEN', '22.5W 充电头', 29], ['ROMOSS', '20000mAh 充电宝', 139], ['Anker', '磁吸充电宝', 199],
  ['Baseus', 'USB-C 数据线 1m', 19], ['UGREEN', 'Lightning 线 1m', 35], ['Xiaomi', '车载充电器', 49],
  ['HUAWEI', '无线充电板', 159], ['OPPO', '65W 车充', 89], ['PISEN', '三合一数据线', 15],
];

const WATCH_MODELS = [
  ['Apple', 'Watch SE 3', 1999], ['HUAWEI', 'Watch GT5', 1488],
  ['Xiaomi', 'Watch S4', 999], ['Amazfit', 'GTR 4', 1099],
  ['Honor', 'Watch GS4', 899], ['OPPO', 'Watch X2', 2299],
];

const SUPPLIERS = [
  ['SUP001', '深圳华强北电子供应链有限公司', '张海', '0755-8823-1101', 3],
  ['SUP002', '东莞立讯精密贸易有限公司', '李文', '0769-6612-3302', 5],
  ['SUP003', '苏州恒信数码科技有限公司', '王磊', '0512-6788-2203', 2],
  ['SUP004', '上海联创通讯设备有限公司', '陈静', '021-5432-8804', 4],
  ['SUP005', '惠州TCL通讯供应链有限公司', '刘洋', '0752-2288-1105', 6],
  ['SUP006', '深圳倍思科技代理商', '赵敏', '0755-2311-7706', 3],
  ['SUP007', '广州飞毛腿电源科技有限公司', '孙强', '020-8811-9907', 4],
  ['SUP008', '昆山仁宝电子配件有限公司', '周涛', '0512-5566-3308', 2],
];

const CUSTOMERS = [
  ['CUS001', '京东商城（华东仓配）', 'ECOM', '上海市嘉定区京东亚洲一号', 1],
  ['CUS002', '天猫苏宁易购旗舰店', 'ECOM', '南京市雨花台区苏宁物流中心', 1],
  ['CUS003', '拼多多数码专营店', 'ECOM', '杭州市余杭区菜鸟产业园', 2],
  ['CUS004', '苏州观前街小米之家', 'STORE', '苏州市姑苏区观前街 128 号', 2],
  ['CUS005', '苏州园区华为体验店', 'STORE', '苏州市工业园区星海街 66 号', 2],
  ['CUS006', '无锡恒隆广场 Apple 授权店', 'STORE', '无锡市梁溪区人民中路 1 号', 3],
  ['CUS007', '南京华强电子批发商行', 'DEALER', '南京市玄武区珠江路 588 号', 3],
  ['CUS008', '杭州数码港经销商', 'DEALER', '杭州市西湖区文三路 200 号', 3],
  ['CUS009', '苏州电信营业厅', 'STORE', '苏州市吴中区东吴北路 33 号', 2],
  ['CUS010', '抖音电商华东仓', 'ECOM', '上海市青浦区华新镇抖音仓', 1],
  ['CUS011', '合肥移动营业厅', 'STORE', '合肥市蜀山区长江西路 99 号', 3],
  ['CUS012', '宁波甬江数码城经销商', 'DEALER', '宁波市江北区人民路 77 号', 4],
];

const CARRIERS = [
  ['CAR001', '顺丰速运', '快递', '18:00', 18],
  ['CAR002', '京东物流', '自营配送', '20:00', 12],
  ['CAR003', '德邦物流', '零担', '16:00', 36],
  ['CAR004', '中通快运', '快运', '17:30', 30],
];

const USERS = [
  ['U001', '宋忻亚', 'SUPERVISOR', '仓储部'],
  ['U002', '李梅', 'KEEPER', '仓储部'],
  ['U003', '陈晓东', 'RECEIVER', '收货组'],
  ['U004', '赵强', 'PICKER', '拣货组'],
  ['U005', '刘芳', 'PICKER', '拣货组'],
  ['U006', '周涛', 'KEEPER', '库存组'],
  ['U007', '孙倩', 'CHECKER', '复核组'],
  ['U008', '吴敏', 'VIEWER', '质量部'],
];

/* ============================ 生成逻辑 ============================ */

/** 品类编码段 */
const CAT_CODE = { PHONE: 'PH', WATCH: 'WT', EARPHONE: 'EP', CHARGER: 'CG' };

/** 品牌编码段（电商 SKU 习惯用两位品牌助记码） */
const BRAND_CODE = {
  Xiaomi: 'XM', HUAWEI: 'HW', OPPO: 'OP', vivo: 'VV', Apple: 'AP', Honor: 'HN',
  Sony: 'SO', Edifier: 'ED', Baseus: 'BS', QCY: 'QC', JBL: 'JB', Anker: 'AN',
  UGREEN: 'UG', PISEN: 'PI', ROMOSS: 'RO', Amazfit: 'AM',
};

/**
 * 电商标准 SKU 编码：类目-产品-属性-规格-序号
 *   类目 PH/WT/EP/CG · 产品=品牌助记码 · 属性 SN(序列号管理)/VL(贵重品)/GD(普通)
 *   规格 STD(标准)/42MM · 序号为品类内 3 位流水
 * 示例：PH-XM-SN-STD-001（小米手机 · 序列号管理 · 标准版 · 001）
 */
function buildSkuCode(cat, brand, attr, specCode, seq) {
  return [CAT_CODE[cat] || cat.slice(0, 2).toUpperCase(), BRAND_CODE[brand] || 'GN', attr, specCode, String(seq).padStart(3, '0')].join('-');
}

function buildSkus(rand) {
  const skus = [];
  const catSeq = { PHONE: 0, WATCH: 0, EARPHONE: 0, CHARGER: 0 };
  const push = (cat, code, brand, model, cost, abc, cycle) => {
    const isSerial = cat === 'PHONE' || cat === 'WATCH';
    const isValuable = cat === 'PHONE' || cost >= 1000;
    const attr = isSerial ? 'SN' : isValuable ? 'VL' : 'GD';
    const spec = cat === 'PHONE' ? '标准版' : cat === 'WATCH' ? '42mm' : '标准装';
    const specCode = spec === '42mm' ? '42MM' : 'STD';
    catSeq[cat] += 1;
    const sku_code = buildSkuCode(cat, brand, attr, specCode, catSeq[cat]);
    const safety = abc === 'A' ? randInt(rand, 20, 40) : abc === 'B' ? randInt(rand, 30, 60) : randInt(rand, 50, 120);
    skus.push({
      sku_code,
      sku_name: `${brand} ${model}`,
      category: cat,
      brand,
      model,
      uom: '台',
      pack_qty: cat === 'CHARGER' ? 20 : cat === 'EARPHONE' ? 10 : 5,
      barcode: `69${String(100000000 + catSeq[cat] * 137).slice(0, 9)}`,
      spec,
      unit_cost: cost,
      unit_volume: Number((cat === 'PHONE' ? 0.0006 : cat === 'WATCH' ? 0.0004 : cat === 'EARPHONE' ? 0.0003 : 0.00015).toFixed(5)),
      is_valuable: isValuable,
      is_serial: isSerial,
      safety_stock: safety,
      stocktake_cycle: cycle,
      abc_class: abc,
      shelf_life_days: 0,
      status: 'ACTIVE',
      created_at: new Date().toISOString(),
    });
  };

  // 手机 8 个：全部贵重品，A/B 类为主
  PHONE_MODELS.forEach(([brand, model, cost], i) => {
    push('PHONE', null, brand, model, cost, i < 5 ? 'A' : 'B', i < 5 ? 7 : 14);
  });
  // 智能手表 6 个
  WATCH_MODELS.forEach(([brand, model, cost], i) => {
    push('WATCH', null, brand, model, cost, i < 2 ? 'A' : 'B', i < 2 ? 7 : 14);
  });
  // 耳机 11 个
  EARPHONE_MODELS.forEach(([brand, model, cost], i) => {
    push('EARPHONE', null, brand, model, cost, i < 3 ? 'B' : 'C', i < 3 ? 14 : 30);
  });
  // 配件 15 个
  CHARGER_MODELS.forEach(([brand, model, cost], i) => {
    push('CHARGER', null, brand, model, cost, i < 4 ? 'B' : 'C', i < 4 ? 30 : 90);
  });
  return skus;
}

function buildLocations() {
  const locations = [];
  // 收货区：8 个暂存位（Z 开头）
  for (let i = 1; i <= 8; i += 1) {
    const code = `Z-${String(i).padStart(2, '0')}`;
    locations.push({
      location_code: code, zone_code: 'Z-RCV', zone_type: 'RECEIVING', loc_type: 'STAGING',
      aisle: 'Z', rack: String(i).padStart(2, '0'), level: '1', bin: '1',
      capacity_qty: 800, capacity_vol: 0.6, allow_mix_sku: true, pick_seq: 900 + i,
      status: 'AVAILABLE', remark: '收货暂存区', is_active: true,
    });
  }
  // 存储区：4 巷道 × 12 排 × 3 层 = 144
  const aisles = ['A', 'B', 'C', 'D'];
  for (const a of aisles) {
    for (let r = 1; r <= 12; r += 1) {
      for (let l = 1; l <= 3; l += 1) {
        const code = `${a}-${String(r).padStart(2, '0')}-${l}`;
        locations.push({
          location_code: code, zone_code: 'Z-STO', zone_type: 'STORAGE', loc_type: 'STORAGE',
          aisle: a, rack: String(r).padStart(2, '0'), level: String(l), bin: '1',
          // 重下轻上：底层容量最大
          capacity_qty: l === 1 ? 600 : l === 2 ? 400 : 240,
          capacity_vol: l === 1 ? 0.8 : l === 2 ? 0.55 : 0.35,
          allow_mix_sku: true,
          pick_seq: 1000 + (aisles.indexOf(a) * 100) + r * 10 + l,
          status: 'AVAILABLE', remark: `${l} 层存储位`, is_active: true,
        });
      }
    }
  }
  // 拣货区 / 发货区不设库位：拣货直接在存储区货位上进行，复核打包在打包台完成后发运
  return locations;
}

function buildZones() {
  return [
    { zone_code: 'Z-RCV', zone_name: '收货区', zone_type: 'RECEIVING', capacity_max: 6400, capacity_uom: '件', remark: '到货暂存与质检', is_active: true },
    { zone_code: 'Z-STO', zone_name: '存储区', zone_type: 'STORAGE', capacity_max: 60000, capacity_uom: '件', remark: '整箱存储，重下轻上', is_active: true },
  ];
}

/* ============================ 初始化 ============================ */

export async function isInitialized() {
  const v = await db.config('seed_version', null);
  return v === APP.seedVersion;
}

/**
 * 保障基础主数据存在（首次打开自动执行）
 */
async function bootstrap() {
  // 种子版本升级：旧版主数据（SKU 编码规则 / 库区模型）与新版结构不兼容，
  // 清空重建一次；业务单据随后可用「一键生成演示数据」恢复
  const oldVer = await db.config('seed_version', null);
  if (oldVer === 'seed-v2') {
    // seed-v3：收货暂存位编码 STG-xx → Z-xx（仅档案改名，不清业务数据）
    const locs = await db.all('location');
    let renamed = 0;
    for (const loc of locs) {
      if (loc.zone_code === 'Z-RCV' && String(loc.location_code || '').startsWith('STG-')) {
        const newCode = `Z-${loc.location_code.slice(4)}`;
        await db.remove('location', loc.location_code);
        await db.insert('location', { ...loc, location_code: newCode, aisle: 'Z' });
        renamed += 1;
      }
    }
    // 档案改名不经业务命令，主动触发云端快照更新（LAN 在线时由同步层 op 覆盖）
    if (renamed) cloud.markDirty();
  }
  if (oldVer === 'seed-v2' || oldVer === 'seed-v3') {
    // seed-v4：KEEPER 角色名 仓管员 → 理货员（李梅 / 周涛共用该角色）
    const role = await db.get('role', 'KEEPER');
    if (role && role.role_name === '仓管员') {
      await db.update('role', 'KEEPER', { role_name: '理货员' });
      cloud.markDirty();
    }
  } else if (oldVer && oldVer !== APP.seedVersion) {
    // 跨版本（如 seed-v1）：结构与新版不兼容，清空重建一次
    await db.clear();
  }

  const roleCount = await db.count('role');
  if (!roleCount) {
    await db.insertMany('role', DEFAULT_ROLES.map(r => ({
      ...r,
      perms: r.perms,
      is_system: true,
    })));
  } else {
    // 权限点增量同步：把 DEFAULT_ROLES 里新增的权限点补进已有角色（幂等，不删已有配置）
    // 场景：v1.0.6 新增 inbound.return.view / write，老库里的角色行不会自动带上
    let patched = 0;
    for (const def of DEFAULT_ROLES) {
      const cur = await db.get('role', def.role_code);
      if (!cur) continue;
      let have = cur.perms;
      if (typeof have === 'string') { try { have = JSON.parse(have); } catch { have = []; } }
      if (!Array.isArray(have)) have = [];
      const missing = def.perms.filter(p => !have.includes(p));
      if (missing.length) {
        await db.update('role', def.role_code, { perms: [...have, ...missing] });
        patched += 1;
      }
    }
    if (patched) cloud.markDirty();
  }

  const userCount = await db.count('user');
  if (!userCount) {
    await db.insertMany('user', USERS.map(([code, name, role, dept]) => ({
      user_code: code, user_name: name, role_code: role, dept,
      phone: `138${String(10000000 + Number(code.slice(1)) * 137).slice(0, 8)}`,
      status: 'ACTIVE', last_login_at: '',
    })));
  }

  const zoneCount = await db.count('zone');
  if (!zoneCount) await db.insertMany('zone', buildZones());

  const locCount = await db.count('location');
  if (!locCount) await db.insertMany('location', buildLocations());

  const skuCount = await db.count('sku');
  if (!skuCount) {
    const rand = mulberry32(SEED);
    await db.insertMany('sku', buildSkus(rand));
  }

  const supCount = await db.count('supplier');
  if (!supCount) {
    await db.insertMany('supplier', SUPPLIERS.map(([code, name, contact, phone, lead]) => ({
      supplier_code: code, supplier_name: name, contact, phone, lead_time_days: lead,
      status: 'ACTIVE', remark: '',
    })));
  }

  const cusCount = await db.count('customer');
  if (!cusCount) {
    await db.insertMany('customer', CUSTOMERS.map(([code, name, channel, address, priority]) => ({
      customer_code: code, customer_name: name, channel, address,
      contact: '', phone: '', priority, status: 'ACTIVE',
    })));
  }

  const carCount = await db.count('carrier');
  if (!carCount) {
    await db.insertMany('carrier', CARRIERS.map(([code, name, type, cutoff, lead]) => ({
      carrier_code: code, carrier_name: name, service_type: type,
      cutoff_time: cutoff, avg_lead_hours: lead, status: 'ACTIVE',
    })));
  }

  // 阈值写入 system_config（便于「系统参数」页调参）
  const existing = await db.config('thresholds', null);
  if (!existing) {
    await db.setConfig('thresholds', { inboundDiffRate: 0.05, stocktakeA: 0, stocktakeB: 0.01, stocktakeC: 0.02, lowStockFactor: 1.0 }, 'THRESHOLD', '业务阈值');
  }

  await db.setConfig('seed_version', APP.seedVersion, 'SYSTEM', '基础数据版本');
  await db.setConfig('warehouse', { code: APP.warehouse.code, name: APP.warehouse.name }, 'SYSTEM', '仓库信息');
}

export async function ensureBootstrap() {
  await db.init();
  await bootstrap();
  return true;
}

export { buildSkus, buildLocations, buildZones, USERS, SUPPLIERS, CUSTOMERS, CARRIERS };
