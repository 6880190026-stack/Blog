// ทะเบียนซอฟต์แวร์ / ใบอนุญาตใช้งาน — ผูกกับเครื่องในทะเบียนครุภัณฑ์ด้วยเลข Sticker
// เส้นทางอยู่ใต้ /api/v1/software (รูปแบบตอบกลับ {data, meta} และ error handler ของ API v1)
//   GET    /software            รายการ (กรอง q, provinceId, siteId, status, linked, equipmentId)
//   GET    /software/summary    สรุปตามซอฟต์แวร์/สถานะ/การจับคู่
//   GET    /software/export     ส่งออก Excel (นำเข้ากลับได้)
//   POST   /software/import     นำเข้า Excel (ไฟล์ "รายละเอียดการติดตั้งซอฟต์แวร์" หรือไฟล์ที่ส่งออก) ?dryRun=true ตรวจอย่างเดียว
//   POST   /software/rematch    จับคู่รายการที่ยังไม่ผูกเครื่องใหม่ (หลังนำเข้าครุภัณฑ์เพิ่ม)
//   PATCH  /software/:id        แก้ไข / ผูกเครื่องเอง (assetTag)
//   DELETE /software/:id
// ไม่เก็บรหัสผ่าน: คอลัมน์ที่หัวตารางมีคำว่า password / รหัสผ่าน จะถูกข้ามและแจ้งในผลนำเข้า
// ข้อมูลอ่อนไหว (ชื่อผู้ถือครอง ตำแหน่ง โทรศัพท์ IP Address บัญชี License) เห็นและแก้ได้เฉพาะ Central Admin
//   ผู้ใช้อื่นได้ค่า null จาก API ค้นหาด้วยค่าเหล่านี้ไม่ได้ ไฟล์ส่งออกไม่มีคอลัมน์เหล่านี้ และนำเข้าไฟล์ไม่ได้
import express from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, tx } from './db.js';
import { config } from './config.js';
import { requirePerm } from './auth.js';
import { isCentralAdmin } from './changes.js';

export const SW_STATUS = { INSTALLED: 'ติดตั้งแล้ว', ALLOCATED: 'จัดสรรแล้ว รอติดตั้ง', REMOVED: 'ถอนการติดตั้ง' };
/** ประเภทเครื่องที่ติดตั้งซอฟต์แวร์ได้ (ใช้เลือกเมื่อเลขเดียวกันตรงกับหลายประเภท เช่น C.6302-0311 กับ M.6302-0311) */
const HOST_TYPES = ['C', 'NB', 'AIO', 'MAC', 'TB', 'SE', 'TS', 'PP'];
const MAX_ROWS = 20000;

// ------------------------------------------------------------------ อ่านไฟล์
const HEADERS = [
  ['password', /password|รหัสผ่าน/i],
  ['sticker', /^sticker|เลข\s*sticker|เลขครุภัณฑ์ที่เครื่อง|^รหัสครุภัณฑ์$/i],
  ['assetTag', /^เลขครุภัณฑ์ในระบบ$|^asset\s*tag$/i],
  ['area', /^พื้นที่$/],
  ['siteCode', /^รหัสอาคาร$/],
  ['province', /^จังหวัด$/],
  ['org', /^หน่วยงาน$/],
  ['address', /^ที่อยู่$/],
  ['category', /^ประเภทรายการ$|^ประเภทซอฟต์แวร์$/],
  ['vendor', /^ยี่ห้อ$|^ผู้ผลิต$|^vendor$/i],
  ['product', /^รุ่น$|^ชื่อซอฟต์แวร์$|^ซอฟต์แวร์$|^product$/i],
  ['ip', /^ip(\s*address)?$/i],
  ['account', /^e-?mail$|^อีเมล|^บัญชี/i],
  ['user', /^ผู้ใช้งาน$|^ผู้ใช้$/],
  ['position', /^ตำแหน่ง$/],
  ['installedOn', /^วันที่ติดตั้ง$/],
  ['expiresOn', /^วันที่สิ้นสุด$|^วันสิ้นสุด|^วันหมดอายุ|^หมดอายุ$/],
  ['phone', /^โทรศัพท์$|^เบอร์โทร/],
  ['status', /^สถานะ$/],
  ['note', /^หมายเหตุ$/],
];
/** คีย์ของหัวคอลัมน์ทะเบียนซอฟต์แวร์ หรือ null (ตัดวงเล็บท้ายแบบเดียวกับตอนนำเข้า) */
export const swHeaderKey = (text) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().replace(/\s*\(.*\)\s*$/, '');
  return HEADERS.find(([, re]) => re.test(t))?.[0] || null;
};
/** หัวคอลัมน์มาตรฐานของแต่ละคีย์ (ผ่าน regex ของ HEADERS) สำหรับเขียนไฟล์ที่จับคู่แล้ว */
export const SW_LABELS = {
  sticker: 'Sticker No.', assetTag: 'เลขครุภัณฑ์ในระบบ', area: 'พื้นที่', siteCode: 'รหัสอาคาร', province: 'จังหวัด', org: 'หน่วยงาน',
  address: 'ที่อยู่', category: 'ประเภทรายการ', vendor: 'ยี่ห้อ', product: 'ชื่อซอฟต์แวร์', ip: 'IP Address', account: 'E-Mail',
  user: 'ผู้ใช้งาน', position: 'ตำแหน่ง', installedOn: 'วันที่ติดตั้ง', expiresOn: 'วันที่สิ้นสุด', phone: 'โทรศัพท์', status: 'สถานะ', note: 'หมายเหตุ',
};
const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const TH_MON_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const STATUS_BY_TEXT = Object.fromEntries(Object.entries(SW_STATUS).flatMap(([k, v]) => [[k, k], [v, k]]));
// สะกดผิดที่พบบ่อยในไฟล์ต้นทาง
const PRODUCT_FIX = [[/\bAcobat\b/gi, 'Acrobat']];

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    return '';
  }
  return String(v).trim();
}
const clean = (v) => cellText(v).replace(/\s+/g, ' ').trim();

/** วันที่: Date ของ Excel, YYYY-MM-DD, D/M/YYYY (พ.ศ. หรือ ค.ศ.), "20 พฤษภาคม 2569", "20 พ.ค. 69" */
export function parseThaiDate(v) {
  if (v instanceof Date) {
    // Excel ที่พิมพ์ปี พ.ศ. ลงช่องวันที่ จะได้ปี 25xx → แปลงเป็น ค.ศ.
    const y = v.getUTCFullYear();
    return (y > 2400 ? new Date(Date.UTC(y - 543, v.getUTCMonth(), v.getUTCDate())) : v).toISOString().slice(0, 10);
  }
  const x = clean(v);
  if (!x || /^[-–—.]+$|^n\/?a$|^ไม่มี$/i.test(x)) return null;   // "-" = ไม่ระบุ
  const iso = (y, m, d) => {
    if (y < 100) y += 2500;
    if (y > 2400) y -= 543;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : undefined;
  };
  let m = x.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = x.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = x.match(/^(\d{1,2})\s*(\S+?)\s*(\d{2,4})$/);
  if (m) {
    let mi = TH_MONTHS.indexOf(m[2]);
    if (mi < 0) mi = TH_MON_SHORT.indexOf(m[2]);
    if (mi >= 0) return iso(+m[3], mi + 1, +m[1]);
  }
  return undefined; // อ่านไม่ได้
}
/** เบอร์โทรที่ Excel เก็บเป็นตัวเลขจะหาย 0 นำหน้า (912584269 → 0912584269) */
function phoneText(v) {
  const x = clean(v);
  if (/^\d{8,9}$/.test(x)) return `0${x}`;
  return x.slice(0, 50);
}
const keyOf = (r) => [r.vendor, r.product, r.account, r.sticker].map((x) => String(x || '').toLowerCase()).join('|');
const tagSuffix = (tag) => { const m = String(tag).match(/^[A-Za-z]{1,6}\s?\.?\s?(\d.*)$/); return m ? m[1].toLowerCase() : null; };

/** อ่านทุกชีตที่มีหัวตารางซอฟต์แวร์ คืน { rows, ignoredColumns, sheets } */
export function readWorkbook(wb) {
  const rows = [], ignored = new Set(), sheets = [];
  wb.eachSheet((ws) => {
    let hdrRow = 0, cols = null;
    for (let r = 1; r <= Math.min(ws.rowCount, 8) && !cols; r++) {
      const map = {};
      ws.getRow(r).eachCell((c, ci) => {
        const t = clean(c.value).replace(/\s*\(.*\)\s*$/, '');
        const h = HEADERS.find(([, re]) => re.test(t));
        // บางไฟล์ใช้หัว "วันที่ติดตั้ง" ซ้ำสองคอลัมน์ คอลัมน์ที่สองคือวันที่สิ้นสุด
        if (h && h[0] === 'installedOn' && map.installedOn && !map.expiresOn) { map.expiresOn = ci; return; }
        if (h && !(h[0] in map && h[0] !== 'password')) {
          if (h[0] === 'password') ignored.add(clean(c.value));
          else map[h[0]] = ci;
        }
      });
      if ((map.product || map.vendor) && (map.sticker || map.account)) { hdrRow = r; cols = map; }
    }
    if (!cols) return;
    sheets.push(ws.name);
    const get = (row, k) => (cols[k] ? row.getCell(cols[k]).value : null);
    for (let r = hdrRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const product = clean(get(row, 'product'));
      const vendor = clean(get(row, 'vendor'));
      const sticker = clean(get(row, 'sticker')).replace(/\s+/g, '').replace(/^[-–—.]+$/, '');
      const account = clean(get(row, 'account'));
      if (!product && !vendor && !sticker && !account) continue;
      rows.push({
        sheet: ws.name, rowNo: r, product: PRODUCT_FIX.reduce((s, [re, to]) => s.replace(re, to), product), productRaw: product, vendor,
        sticker, account, assetTag: clean(get(row, 'assetTag')), area: clean(get(row, 'area')), siteCode: clean(get(row, 'siteCode')).toUpperCase(),
        province: clean(get(row, 'province')), org: clean(get(row, 'org')), address: clean(get(row, 'address')), category: clean(get(row, 'category')),
        ip: clean(get(row, 'ip')), user: clean(get(row, 'user')), position: clean(get(row, 'position')), installedRaw: get(row, 'installedOn'), expiresRaw: get(row, 'expiresOn'),
        phone: phoneText(get(row, 'phone')), status: clean(get(row, 'status')), note: clean(get(row, 'note')),
      });
    }
  });
  return { rows, ignoredColumns: [...ignored], sheets };
}

// ------------------------------------------------------------------ จับคู่กับเครื่อง
/** โหลดข้อมูลอ้างอิงสำหรับจับคู่: เครื่องตามเลขท้ายรหัส, สถานที่ → อาคาร, อาคารตามรหัส, จังหวัดตามชื่อ */
export async function loadMatchContext(c) {
  const eqs = (await c.query(`SELECT e.equipment_id, e.asset_tag, e.equipment_name, t.type_code, e.location_id, l.province_id,
      (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP' ORDER BY is_primary DESC LIMIT 1) AS ip
    FROM equipment e JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
    WHERE e.lifecycle_status <> 'DISPOSED'`)).rows;
  const byTag = new Map(), bySuffix = new Map(), byIp = new Map();
  for (const e of eqs) {
    byTag.set(e.asset_tag.toLowerCase(), e);
    if (e.ip && HOST_TYPES.includes(e.type_code)) byIp.set(e.ip, e);
    const sfx = tagSuffix(e.asset_tag);
    if (sfx) { if (!bySuffix.has(sfx)) bySuffix.set(sfx, []); bySuffix.get(sfx).push(e); }
  }
  const locs = (await c.query('SELECT location_id, parent_location_id, site_id, province_id FROM locations')).rows;
  const locById = new Map(locs.map((l) => [l.location_id, l]));
  const siteOfLoc = (id) => { for (let l = locById.get(id), n = 0; l && n < 30; l = locById.get(l.parent_location_id), n++) if (l.site_id) return l.site_id; return null; };
  const sites = (await c.query('SELECT id, code, name, province_id FROM sites WHERE NOT archived')).rows;
  const siteByCode = new Map(sites.map((s) => [s.code.toUpperCase(), s]));
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const provs = (await c.query('SELECT id, name FROM provinces')).rows.sort((a, b) => b.name.length - a.name.length);
  return { byTag, bySuffix, byIp, siteOfLoc, siteByCode, siteById, provs };
}

/** ระยะแก้ไขของตัวเลข (Damerau–Levenshtein แบบสลับหลักติดกันนับ 1) เช่น 6610-0115 กับ 6601-0115 = 1 */
export function digitDistance(a, b) {
  const x = String(a).replace(/\D/g, ''), y = String(b).replace(/\D/g, '');
  const d = Array.from({ length: x.length + 1 }, (_, i) => Array.from({ length: y.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[x.length][y.length];
}

/** หาเครื่องจากเลข Sticker (หรือรหัสครุภัณฑ์เต็ม) คืน { eq, note } */
export function matchEquipment(ctx, sticker, ip, assetTag) {
  if (assetTag) {
    const e = ctx.byTag.get(assetTag.toLowerCase());
    if (e) return { eq: e, note: '' };
  }
  if (!sticker) return { eq: null, note: '' };
  const full = ctx.byTag.get(sticker.toLowerCase());
  if (full) return { eq: full, note: '' };
  const cands = ctx.bySuffix.get(tagSuffix(sticker) || sticker.toLowerCase()) || [];
  if (!cands.length) {
    // เลข Sticker พิมพ์ผิด (สลับหลัก / ผิด 1–2 หลัก) แต่ IP ตรงกับคอมพิวเตอร์เครื่องหนึ่ง → ผูกเครื่องนั้นพร้อมหมายเหตุ
    const byIp = ip ? ctx.byIp?.get(ip) : null;
    if (byIp) {
      const d = digitDistance(sticker, tagSuffix(byIp.asset_tag) || '');
      if (d <= 2) return { eq: byIp, note: `จับคู่จาก IP ${ip}: เลข Sticker ในไฟล์ ${sticker} ต่างจากเลขครุภัณฑ์ ${byIp.asset_tag} ${d} หลัก (คาดว่าพิมพ์ผิด) ตรวจสอบ` };
      return { eq: null, note: `ไม่พบเครื่องเลข ${sticker} ในทะเบียนครุภัณฑ์ · IP ${ip} ตรงกับ ${byIp.asset_tag} แต่เลขต่างกันมาก ตรวจสอบแล้วผูกเอง` };
    }
    return { eq: null, note: `ไม่พบเครื่องเลข ${sticker} ในทะเบียนครุภัณฑ์` };
  }
  const hosts = cands.filter((e) => HOST_TYPES.includes(e.type_code));
  const pool = hosts.length ? hosts : cands;
  if (pool.length === 1) {
    return { eq: pool[0], note: hosts.length ? '' : `เครื่องเลข ${sticker} ในทะเบียนเป็นประเภท ${pool[0].type_code} (ไม่ใช่คอมพิวเตอร์) ตรวจสอบ` };
  }
  const byIp = ip ? pool.filter((e) => e.ip === ip) : [];
  if (byIp.length === 1) return { eq: byIp[0], note: '' };
  return { eq: null, note: `เลข ${sticker} ตรงกับหลายเครื่อง (${pool.map((e) => e.asset_tag).join(', ')}) เลือกเครื่องเอง` };
}

/** จังหวัด/อาคารของรายการ: จากเครื่องที่ผูก → รหัสอาคาร → คำนำหน้าบัญชี (KBI-SW-007@…) → ชื่อจังหวัดในหน่วยงาน/ที่อยู่ → ส่วนกลาง = กรุงเทพฯ */
function resolvePlace(ctx, row, eq) {
  if (eq) {
    const siteId = eq.location_id ? ctx.siteOfLoc(eq.location_id) : null;
    return { siteId, provinceId: eq.province_id ?? ctx.siteById.get(siteId)?.province_id ?? null };
  }
  const code = row.siteCode || (row.account.match(/^([A-Za-z]{3})(?:-\d+)?-SW/i)?.[1] || '').toUpperCase();
  const site = code ? ctx.siteByCode.get(code) : null;
  if (site) return { siteId: site.id, provinceId: site.province_id };
  const text = `${row.province} ${row.org} ${row.address}`.replace(/กรุงเทพฯ/g, 'กรุงเทพมหานคร');
  let p = ctx.provs.find((x) => text.includes(x.name));
  if (!p && /ส่วนกลาง/.test(row.area)) p = ctx.provs.find((x) => x.name === 'กรุงเทพมหานคร');
  const bkk = p?.name === 'กรุงเทพมหานคร' ? ctx.siteByCode.get('BKK') : null;
  return { siteId: bkk?.id ?? null, provinceId: p?.id ?? null };
}

// ------------------------------------------------------------------ แปลงเป็น API
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ?? null);
const SELECT = `SELECT s.*, e.asset_tag, e.equipment_name, t.type_code, st.code AS site_code, st.name AS site_name, p.name AS province_name,
    l.location_name FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id
    LEFT JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
    LEFT JOIN sites st ON st.id=s.site_id LEFT JOIN provinces p ON p.id=s.province_id`;
const IP_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const toApi = (r, user) => {
  const full = isCentralAdmin(user);
  const hide = (v) => (full ? v : null);
  return {
    licenseId: r.license_id, vendor: r.vendor, productName: r.product_name, category: r.category, licenseAccount: hide(r.license_account),
    stickerNo: r.sticker_no, equipmentId: r.equipment_id, assetTag: r.asset_tag ?? null, equipmentName: r.equipment_name ?? null, typeCode: r.type_code ?? null,
    locationName: r.location_name ?? null, siteId: r.site_id, siteCode: r.site_code ?? null, siteName: r.site_name ?? null,
    provinceId: r.province_id, provinceName: r.province_name ?? null, orgUnitName: r.org_unit_name, ipAddress: hide(r.ip_address),
    userName: hide(r.user_name), userPosition: hide(r.user_position), phone: hide(r.phone),
    installedOn: day(r.installed_on), expiresOn: day(r.expires_on), status: r.status, matchNote: full ? r.match_note : r.match_note.replace(IP_RE, '•••'),
    note: r.note, updatedAt: r.updated_at, sensitiveVisible: full,
  };
};

export function createSoftwareRouter(h) {
  const { ok, bad, notFound, s, audit, inScope, ApiError } = h;
  const forbidden = (m) => new ApiError(403, 'FORBIDDEN', m);
  const r = express.Router();
  const read = requirePerm('equipment.read');
  const write = requirePerm('equipment.write');
  const central = (req, _res, next) => next(isCentralAdmin(req.user) ? undefined
    : forbidden('นำเข้าไฟล์ซอฟต์แวร์ได้เฉพาะ Central Admin (มีชื่อผู้ถือครอง IP และบัญชี License)'));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes, files: 1, fields: 5 } });

  function filters(req, params) {
    const where = ['true'];
    if (req.user.province_ids) { params.push(req.user.province_ids); where.push(`s.province_id = ANY($${params.length}::int[])`); }
    const qs = req.query;
    if (s(qs.provinceId)) { params.push(Number(qs.provinceId)); where.push(`s.province_id=$${params.length}`); }
    if (s(qs.siteId)) { params.push(Number(qs.siteId)); where.push(`s.site_id=$${params.length}`); }
    if (s(qs.status)) { params.push(s(qs.status).toUpperCase()); where.push(`s.status=$${params.length}`); }
    if (qs.linked === 'true') where.push('s.equipment_id IS NOT NULL');
    // expiry=expired|30|60|90: หมดอายุแล้ว / หมดใน 0–30 / 31–60 / 61–90 วัน
    const EXPIRY = { expired: 's.expires_on < current_date', 30: 's.expires_on BETWEEN current_date AND current_date + 30',
      60: 's.expires_on BETWEEN current_date + 31 AND current_date + 60', 90: 's.expires_on BETWEEN current_date + 61 AND current_date + 90' };
    if (EXPIRY[s(qs.expiry)]) where.push(EXPIRY[s(qs.expiry)]);
    // expiring=<วัน>: หมดอายุแล้ว หรือจะหมดภายในกี่วัน
    if (s(qs.expiring)) { params.push(Math.max(0, Math.min(3650, Number(qs.expiring) || 0))); where.push(`s.expires_on IS NOT NULL AND s.expires_on <= current_date + $${params.length}::int`); }
    if (qs.linked === 'false') where.push("s.equipment_id IS NULL AND s.sticker_no <> ''");
    if (s(qs.equipmentId)) { params.push(s(qs.equipmentId)); where.push(`s.equipment_id::text=$${params.length}`); }
    if (s(qs.product)) { params.push(s(qs.product)); where.push(`s.product_name=$${params.length}`); }
    if (s(qs.q)) {
      params.push(`%${s(qs.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      const p = `$${params.length}`;
      // ผู้ที่ไม่ใช่ Central Admin ค้นด้วยชื่อผู้ถือครอง / IP / บัญชีไม่ได้ (กันการเดาค่าที่ซ่อนไว้)
      where.push(isCentralAdmin(req.user)
        ? `(s.sticker_no ILIKE ${p} OR s.license_account ILIKE ${p} OR s.user_name ILIKE ${p} OR s.org_unit_name ILIKE ${p}
          OR s.product_name ILIKE ${p} OR s.ip_address ILIKE ${p} OR e.asset_tag ILIKE ${p})`
        : `(s.sticker_no ILIKE ${p} OR s.org_unit_name ILIKE ${p} OR s.product_name ILIKE ${p} OR e.asset_tag ILIKE ${p})`);
    }
    return where.join(' AND ');
  }

  r.get('/', read, async (req, res) => {
    const params = [];
    const where = filters(req, params);
    const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 5000);
    const total = Number((await q(`SELECT count(*) FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE ${where}`, params)).rows[0].count);
    const order = req.query.sort === 'expires' || s(req.query.expiry) || s(req.query.expiring)
      ? 's.expires_on NULLS LAST, p.name NULLS LAST, s.org_unit_name' : 'p.name NULLS LAST, st.code NULLS LAST, s.org_unit_name, s.license_account';
    const rows = (await q(`${SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`, params)).rows;
    ok(req, res, rows.map((x) => toApi(x, req.user)), 200, { total, limit });
  });

  // แจ้งเตือนวันหมดอายุ: จำนวนตามช่วง + รายการที่หมดแล้วหรือใกล้หมดที่สุด (ไม่นับที่ถอนการติดตั้ง)
  r.get('/expiry', read, async (req, res) => {
    const params = [];
    const where = `${filters(req, params)} AND s.status <> 'REMOVED'`;
    const c = (await q(`SELECT count(*) FILTER (WHERE s.expires_on < current_date)::int AS expired,
        count(*) FILTER (WHERE s.expires_on BETWEEN current_date AND current_date + 30)::int AS d30,
        count(*) FILTER (WHERE s.expires_on BETWEEN current_date + 31 AND current_date + 60)::int AS d60,
        count(*) FILTER (WHERE s.expires_on BETWEEN current_date + 61 AND current_date + 90)::int AS d90,
        count(*) FILTER (WHERE s.expires_on IS NULL)::int AS "noDate", min(s.expires_on) FILTER (WHERE s.expires_on >= current_date) AS "nextExpiry"
      FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE ${where}`, params)).rows[0];
    const limit = Math.min(Math.max(Number(req.query.limit) || 15, 1), 100);
    const rows = (await q(`${SELECT} WHERE ${where} AND s.expires_on <= current_date + 90 ORDER BY s.expires_on, p.name NULLS LAST, s.org_unit_name LIMIT ${limit}`, params)).rows;
    ok(req, res, { ...c, nextExpiry: day(c.nextExpiry), soonest: rows.map((x) => toApi(x, req.user)) });
  });

  r.get('/summary', read, async (req, res) => {
    const params = [];
    const where = filters(req, params);
    const rows = (await q(`SELECT s.vendor, s.product_name, count(*)::int AS total,
        count(*) FILTER (WHERE s.status='INSTALLED')::int AS installed, count(*) FILTER (WHERE s.status='ALLOCATED')::int AS allocated,
        count(*) FILTER (WHERE s.equipment_id IS NOT NULL)::int AS linked,
        count(*) FILTER (WHERE s.equipment_id IS NULL AND s.sticker_no <> '')::int AS unlinked,
        count(*) FILTER (WHERE s.expires_on < current_date)::int AS expired,
        count(*) FILTER (WHERE s.expires_on >= current_date AND s.expires_on <= current_date + 60)::int AS expiring
      FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE ${where} GROUP BY 1, 2 ORDER BY 3 DESC`, params)).rows;
    ok(req, res, rows.map((x) => ({ vendor: x.vendor, productName: x.product_name, total: x.total, installed: x.installed, allocated: x.allocated,
      linked: x.linked, unlinked: x.unlinked, expired: x.expired, expiring: x.expiring })));
  });

  r.get('/export', read, async (req, res) => {
    const params = [];
    const rows = (await q(`${SELECT} WHERE ${filters(req, params)} ORDER BY p.name NULLS LAST, st.code NULLS LAST, s.org_unit_name, s.license_account`, params)).rows
      .map((x) => toApi(x, req.user));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('ซอฟต์แวร์', { views: [{ state: 'frozen', ySplit: 1 }] });
    const full = isCentralAdmin(req.user);
    const SENS = ['IP Address', 'E-Mail', 'ผู้ใช้งาน', 'ตำแหน่ง', 'โทรศัพท์'];
    const cols = [
      ['ลำดับ', 7], ['จังหวัด', 16], ['รหัสอาคาร', 10], ['หน่วยงาน', 34], ['ประเภทรายการ', 26], ['ยี่ห้อ', 10], ['รุ่น', 24], ['Sticker No.', 13],
      ['เลขครุภัณฑ์ในระบบ', 16], ['ประเภทเครื่อง', 10], ['IP Address', 15], ['E-Mail', 30], ['ผู้ใช้งาน', 24], ['ตำแหน่ง', 28], ['โทรศัพท์', 13],
      ['วันที่ติดตั้ง', 12], ['วันที่สิ้นสุด', 12], ['สถานะ', 18], ['ผลการจับคู่', 40], ['หมายเหตุ', 30],
    ];
    const keep = cols.map(([hd]) => full || !SENS.includes(hd));
    ws.columns = cols.filter((_, i) => keep[i]).map(([header, width]) => ({ header, width }));
    ws.getRow(1).font = { bold: true };
    rows.forEach((x, i) => ws.addRow([i + 1, x.provinceName || '', x.siteCode || '', x.orgUnitName, x.category, x.vendor, x.productName, x.stickerNo,
      x.assetTag || '', x.typeCode || '', x.ipAddress, x.licenseAccount, x.userName, x.userPosition, x.phone, x.installedOn || '', x.expiresOn || '',
      SW_STATUS[x.status] || x.status, x.matchNote, x.note].filter((_, j) => keep[j])));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'SoftwareLicense', target: `${rows.length} รายการ`,
      detail: { query: req.query, sensitiveColumns: full } });
    res.setHeader('Content-Disposition', `attachment; filename="software-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  r.post('/import', write, central, upload.single('file'), async (req, res) => {
    if (!req.file) throw bad('VALIDATION_ERROR', 'ไม่พบไฟล์');
    if (!(req.file.buffer[0] === 0x50 && req.file.buffer[1] === 0x4b)) throw bad('VALIDATION_ERROR', 'ต้องเป็นไฟล์ .xlsx');
    const dryRun = req.query.dryRun === 'true' || req.body?.dryRun === 'true';
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.file.buffer); } catch { throw bad('VALIDATION_ERROR', 'อ่านไฟล์ Excel ไม่ได้'); }
    const { rows, ignoredColumns, sheets } = readWorkbook(wb);
    if (!sheets.length) throw bad('TEMPLATE_INVALID', 'ไม่พบหัวตารางซอฟต์แวร์ (ต้องมีคอลัมน์ ยี่ห้อ/รุ่น และ Sticker No. หรือ E-Mail)');
    if (!rows.length) throw bad('VALIDATION_ERROR', 'ไม่มีรายการในไฟล์');
    if (rows.length > MAX_ROWS) throw bad('TOO_MANY_ROWS', `นำเข้าได้ครั้งละไม่เกิน ${MAX_ROWS.toLocaleString()} แถว`);

    const summary = await tx(async (c) => {
      const ctx = await loadMatchContext(c);
      const sum = { rows: rows.length, sheets, created: 0, updated: 0, installed: 0, allocated: 0, linked: 0, unlinked: 0, ipDiffers: 0,
        ignoredColumns, productFixed: 0, errors: [], unmatched: [] };
      const seen = new Set();
      for (const row of rows) {
        const where = `${row.sheet} แถว ${row.rowNo}`;
        const err = (m) => sum.errors.push({ row: where, message: m });
        if (!row.vendor && !row.product) { err('ไม่มียี่ห้อ/รุ่นซอฟต์แวร์'); continue; }
        const installedOn = parseThaiDate(row.installedRaw);
        if (installedOn === undefined) { err(`วันที่ติดตั้ง "${clean(row.installedRaw)}" อ่านไม่ได้`); continue; }
        const expiresOn = parseThaiDate(row.expiresRaw);
        if (expiresOn === undefined) { err(`วันที่สิ้นสุด "${clean(row.expiresRaw)}" อ่านไม่ได้`); continue; }
        const key = keyOf(row);
        if (seen.has(key)) { err(`ซ้ำกับแถวก่อนหน้า (บัญชี ${row.account || '–'} เครื่อง ${row.sticker || '–'})`); continue; }
        seen.add(key);
        if (row.product !== row.productRaw) sum.productFixed++;
        const m = matchEquipment(ctx, row.sticker, row.ip, row.assetTag);
        const place = resolvePlace(ctx, row, m.eq);
        if (!inScope(req.user, place.provinceId)) { err('อยู่นอกจังหวัดที่คุณดูแล'); continue; }
        const notes = [m.note];
        if (m.eq && row.ip && m.eq.ip && m.eq.ip !== row.ip) { notes.push(`IP ในทะเบียนซอฟต์แวร์ ${row.ip} ต่างจาก IP ของเครื่อง ${m.eq.ip}`); sum.ipDiffers++; }
        const status = STATUS_BY_TEXT[row.status] || STATUS_BY_TEXT[row.status.toUpperCase()] || (row.sticker || installedOn ? 'INSTALLED' : 'ALLOCATED');
        sum[status === 'INSTALLED' ? 'installed' : 'allocated'] += status === 'REMOVED' ? 0 : 1;
        if (m.eq) sum.linked++;
        else if (row.sticker) { sum.unlinked++; if (sum.unmatched.length < 300) sum.unmatched.push({ row: where, stickerNo: row.sticker, orgUnitName: row.org, reason: m.note }); }
        // บัญชีเดิมที่เคยนำเข้าโดยยังไม่มี Sticker (จัดสรรแล้ว รอติดตั้ง) หรือย้ายไปเครื่องใหม่ → ปรับรายการเดิม ไม่สร้างซ้ำ
        if (row.account && !(await c.query('SELECT 1 FROM software_licenses WHERE uniq_key=$1', [key])).rowCount) {
          const ex = (await c.query(`SELECT license_id, sticker_no FROM software_licenses WHERE lower(vendor)=lower($1) AND lower(product_name)=lower($2)
            AND lower(license_account)=lower($3)`, [row.vendor, row.product, row.account])).rows;
          if (ex.length === 1) {
            if (ex[0].sticker_no && ex[0].sticker_no !== row.sticker) sum.moved = (sum.moved || 0) + 1;
            if (!ex[0].sticker_no && row.sticker) sum.nowInstalled = (sum.nowInstalled || 0) + 1;
            if (!dryRun) {
              await c.query(`UPDATE software_licenses SET uniq_key=$2, sticker_no=$3::varchar,
                equipment_id = CASE WHEN sticker_no = $3::varchar THEN equipment_id ELSE NULL END WHERE license_id=$1`, [ex[0].license_id, key, row.sticker.slice(0, 60)]);
            }
          }
        }
        if (dryRun) continue;
        const vals = [key, row.vendor.slice(0, 100), row.product.slice(0, 200), row.category.slice(0, 200), row.account.slice(0, 255), row.sticker.slice(0, 60),
          m.eq?.equipment_id ?? null, place.siteId, place.provinceId, row.org.slice(0, 255), row.ip.slice(0, 64), row.user.slice(0, 200),
          row.position.slice(0, 200), row.phone, installedOn, status, notes.filter(Boolean).join(' · '), row.note, req.user.id, expiresOn];
        const x = (await c.query(`INSERT INTO software_licenses (uniq_key, vendor, product_name, category, license_account, sticker_no, equipment_id, site_id,
            province_id, org_unit_name, ip_address, user_name, user_position, phone, installed_on, status, match_note, note, created_by, updated_by, expires_on)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19,$20)
          ON CONFLICT (uniq_key) DO UPDATE SET
            -- ไม่พบเครื่องรอบนี้แต่เคยผูกไว้ (เช่น ผู้ดูแลผูกเอง) และ Sticker เดิม → คงการผูกเดิม
            equipment_id = CASE WHEN EXCLUDED.equipment_id IS NOT NULL THEN EXCLUDED.equipment_id
              WHEN software_licenses.sticker_no = EXCLUDED.sticker_no THEN software_licenses.equipment_id END,
            site_id = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
              THEN software_licenses.site_id ELSE coalesce(EXCLUDED.site_id, software_licenses.site_id) END,
            province_id = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
              THEN software_licenses.province_id ELSE coalesce(EXCLUDED.province_id, software_licenses.province_id) END,
            match_note = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
              THEN software_licenses.match_note ELSE EXCLUDED.match_note END,
            -- ช่องที่ไฟล์ใหม่ไม่มี (ว่าง) ใช้ค่าเดิม
            category = coalesce(nullif(EXCLUDED.category, ''), software_licenses.category),
            org_unit_name = coalesce(nullif(EXCLUDED.org_unit_name, ''), software_licenses.org_unit_name),
            ip_address = coalesce(nullif(EXCLUDED.ip_address, ''), software_licenses.ip_address),
            user_name = coalesce(nullif(EXCLUDED.user_name, ''), software_licenses.user_name),
            user_position = coalesce(nullif(EXCLUDED.user_position, ''), software_licenses.user_position),
            phone = coalesce(nullif(EXCLUDED.phone, ''), software_licenses.phone),
            note = coalesce(nullif(EXCLUDED.note, ''), software_licenses.note),
            installed_on = coalesce(EXCLUDED.installed_on, software_licenses.installed_on),
            expires_on = coalesce(EXCLUDED.expires_on, software_licenses.expires_on),
            status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()
          RETURNING (xmax = 0) AS inserted`, vals)).rows[0];
        sum[x.inserted ? 'created' : 'updated']++;
      }
      if (!dryRun) {
        await audit(c, req, { action: 'IMPORT', entity: 'SoftwareLicense', target: req.file.originalname || 'software.xlsx',
          detail: { rows: sum.rows, created: sum.created, updated: sum.updated, linked: sum.linked, unlinked: sum.unlinked, errors: sum.errors.length, ignoredColumns } });
      }
      return sum;
    });
    summary.dryRun = dryRun;
    summary.errors = summary.errors.slice(0, 300);
    ok(req, res, summary);
  });

  r.post('/rematch', write, async (req, res) => {
    const result = await tx(async (c) => {
      const ctx = await loadMatchContext(c);
      const params = [];
      const scope = req.user.province_ids ? (params.push(req.user.province_ids), `AND province_id = ANY($1::int[])`) : '';
      const rows = (await c.query(`SELECT * FROM software_licenses WHERE equipment_id IS NULL AND sticker_no <> '' ${scope}`, params)).rows;
      let linked = 0;
      for (const x of rows) {
        const m = matchEquipment(ctx, x.sticker_no, x.ip_address);
        if (!m.eq) {
          if (m.note !== x.match_note) await c.query('UPDATE software_licenses SET match_note=$2 WHERE license_id=$1', [x.license_id, m.note]);
          continue;
        }
        const place = resolvePlace(ctx, {}, m.eq);
        const note = [m.note, x.ip_address && m.eq.ip && m.eq.ip !== x.ip_address ? `IP ในทะเบียนซอฟต์แวร์ ${x.ip_address} ต่างจาก IP ของเครื่อง ${m.eq.ip}` : ''].filter(Boolean).join(' · ');
        await c.query(`UPDATE software_licenses SET equipment_id=$2, site_id=coalesce($3, site_id), province_id=coalesce($4, province_id), match_note=$5,
          updated_by=$6, updated_at=now() WHERE license_id=$1`, [x.license_id, m.eq.equipment_id, place.siteId, place.provinceId, note, req.user.id]);
        linked++;
      }
      if (linked) await audit(c, req, { action: 'UPDATE', entity: 'SoftwareLicense', target: 'rematch', detail: { checked: rows.length, linked } });
      return { checked: rows.length, linked };
    });
    ok(req, res, result);
  });

  async function loadOne(c, id, user) {
    const x = (await c.query(`${SELECT} WHERE s.license_id::text=$1`, [id])).rows[0];
    if (!x || !inScope(user, x.province_id)) throw notFound('รายการซอฟต์แวร์');
    return x;
  }

  r.patch('/:id', write, async (req, res) => {
    const b = req.body || {};
    const row = await tx(async (c) => {
      const cur = await loadOne(c, req.params.id, req.user);
      const set = {};
      const SENS = ['userName', 'userPosition', 'phone', 'ipAddress', 'licenseAccount'];
      if (!isCentralAdmin(req.user) && SENS.some((k) => b[k] !== undefined)) {
        throw forbidden('แก้ชื่อผู้ถือครอง IP และบัญชี License ได้เฉพาะ Central Admin');
      }
      for (const [k, col, max] of [['userName', 'user_name', 200], ['userPosition', 'user_position', 200], ['phone', 'phone', 50], ['ipAddress', 'ip_address', 64],
        ['note', 'note', 2000], ['licenseAccount', 'license_account', 255], ['orgUnitName', 'org_unit_name', 255]]) {
        if (b[k] !== undefined) set[col] = s(b[k]).slice(0, max);
      }
      if (b.installedOn !== undefined) {
        const d = parseThaiDate(b.installedOn);
        if (d === undefined) throw bad('VALIDATION_ERROR', 'วันที่ติดตั้งไม่ถูกต้อง');
        set.installed_on = d;
      }
      if (b.expiresOn !== undefined) {
        const d = parseThaiDate(b.expiresOn);
        if (d === undefined) throw bad('VALIDATION_ERROR', 'วันที่สิ้นสุดไม่ถูกต้อง');
        set.expires_on = d;
      }
      if (b.status !== undefined) {
        if (!SW_STATUS[s(b.status).toUpperCase()]) throw bad('VALIDATION_ERROR', `สถานะต้องเป็น ${Object.keys(SW_STATUS).join('/')}`);
        set.status = s(b.status).toUpperCase();
      }
      if (b.assetTag !== undefined) {
        const tag = s(b.assetTag);
        if (!tag) Object.assign(set, { equipment_id: null, match_note: 'ยกเลิกการผูกเครื่องโดยผู้ใช้' });
        else {
          const e = (await c.query(`SELECT e.equipment_id, e.location_id, l.province_id FROM equipment e LEFT JOIN locations l ON l.location_id=e.location_id
            WHERE lower(e.asset_tag)=lower($1)`, [tag])).rows[0];
          if (!e) throw bad('VALIDATION_ERROR', `ไม่พบครุภัณฑ์ ${tag}`);
          if (!inScope(req.user, e.province_id)) throw bad('VALIDATION_ERROR', `ครุภัณฑ์ ${tag} อยู่นอกจังหวัดที่คุณดูแล`);
          const ctx = await loadMatchContext(c);
          const place = resolvePlace(ctx, {}, { ...e });
          Object.assign(set, { equipment_id: e.equipment_id, site_id: place.siteId ?? cur.site_id, province_id: place.provinceId ?? cur.province_id,
            match_note: 'ผูกเครื่องโดยผู้ใช้' });
          if (set.status === undefined && cur.status === 'ALLOCATED') set.status = 'INSTALLED';
        }
      }
      const keys = Object.keys(set);
      if (!keys.length) throw bad('VALIDATION_ERROR', 'ไม่มีอะไรให้แก้');
      await c.query(`UPDATE software_licenses SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_by=$${keys.length + 2}, updated_at=now()
        WHERE license_id=$1`, [cur.license_id, ...keys.map((k) => set[k]), req.user.id]);
      await audit(c, req, { action: 'UPDATE', entity: 'SoftwareLicense', recordId: cur.license_id, target: `${cur.product_name} ${cur.license_account}`,
        before: Object.fromEntries(keys.map((k) => [k, cur[k]])), after: set });
      return loadOne(c, cur.license_id, req.user);
    });
    ok(req, res, toApi(row, req.user));
  });

  r.delete('/:id', write, async (req, res) => {
    await tx(async (c) => {
      const cur = await loadOne(c, req.params.id, req.user);
      await c.query('DELETE FROM software_licenses WHERE license_id=$1', [cur.license_id]);
      await audit(c, req, { action: 'DELETE', entity: 'SoftwareLicense', recordId: cur.license_id, target: `${cur.product_name} ${cur.license_account}`,
        before: { sticker_no: cur.sticker_no, asset_tag: cur.asset_tag, user_name: cur.user_name } });
    });
    ok(req, res, { deleted: true });
  });

  return r;
}
