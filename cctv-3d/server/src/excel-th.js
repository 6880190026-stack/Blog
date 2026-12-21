// แบบฟอร์ม Excel ภาษาไทยสำหรับอัปโหลดครุภัณฑ์ (Pattern เดียวกับไฟล์ทะเบียนจากผังกรมธนารักษ์)
//   - ระบุอาคารด้วยรหัสอาคารในผัง 3 มิติ (เช่น KKN) และตำแหน่งด้วย โซน/จุด (เช่น 1A2 / 5) ไม่ต้องรู้รหัสสถานที่
//   - ช่องว่าง = ใช้ค่าเดิมของรายการที่มีอยู่แล้ว (แก้เฉพาะช่องที่กรอก)
//   - แปลงเป็นแถวมาตรฐานแล้วส่งเข้า runImport ตัวเดิม (ตรวจทุกแถวก่อน ผิดแถวเดียวไม่บันทึกอะไรเลย)
import ExcelJS from 'exceljs';
import { q } from './db.js';

/** คอลัมน์ของแบบฟอร์ม: [หัวคอลัมน์, คีย์, ความกว้าง, คำอธิบาย] คีย์ขึ้นต้นด้วย _ = แสดงอย่างเดียว ไม่นำเข้า */
export const TH_COLS = [
  ['จังหวัด', '_province', 14, 'แสดงอย่างเดียว'],
  ['รหัสอาคาร', 'site', 11, 'บังคับ · รหัสอาคารในผัง 3 มิติ เช่น KBI, KKN-2 (ดูชีต "อาคาร")'],
  ['อาคาร', '_building', 36, 'แสดงอย่างเดียว'],
  ['รหัสครุภัณฑ์', 'asset_tag', 18, 'บังคับ · ไม่ซ้ำทั้งระบบ เช่น C.6302-0310 · ตรงกับที่มีอยู่ = ปรับปรุง'],
  ['รหัสประเภท', 'type_code', 9, 'บังคับสำหรับรายการใหม่ · ดูชีต "ประเภทอุปกรณ์" เช่น C, M, U, PL'],
  ['ประเภท', '_type', 20, 'แสดงอย่างเดียว'],
  ['ชื่ออุปกรณ์', 'equipment_name', 30, 'ว่าง = "<ประเภท> จุด <โซน>-<จุด>"'],
  ['โซน', 'zone', 7, 'เช่น 1A2 (ตัวเลขแรก = ชั้น) ใช้ทำสถานที่และรหัสจุด'],
  ['จุด', 'point', 6, 'เลขจุดบนผัง เช่น 5 → รหัสจุด 1A2-5'],
  ['ชั้น (บนผัง)', 'pos_floor', 8, 'ชั้นของผังที่ใช้วาง ว่าง = ตามโซน'],
  ['IP', 'ip', 15, 'ไม่ซ้ำทั้งระบบ'],
  ['x (ม.)', 'pos_x_m', 7, 'ตำแหน่งบนผัง (เมตรจากมุมซ้ายบน) ต้องกรอกคู่กับ y'],
  ['y (ม.)', 'pos_y_m', 7, ''],
  ['รหัสหน่วยงาน', 'owner_org_unit_code', 12, 'ต้องมีในระบบแล้ว (ดูชีต "หน่วยงาน")'],
  ['หน่วยงาน', '_org', 30, 'แสดงอย่างเดียว'],
  ['หมายเหตุ', 'description', 36, ''],
  ['สถานะการนำเข้า', '_status', 26, 'ข้อความ "ไม่ได้นำเข้า…" = ข้ามแถวนี้ ลบข้อความออกเมื่อแก้แล้ว'],
  ['Serial Number', 'serial_number', 16, ''],
  ['ยี่ห้อ', 'manufacturer', 14, 'ต้องมีในข้อมูลอ้างอิง › ผู้ผลิต'],
  ['รุ่น', 'model', 16, ''],
  ['MAC', 'mac', 17, ''],
  ['สถานะ', 'lifecycle', 12, 'ใช้งาน / อยู่ในคลัง / ส่งซ่อม / ปลดระวาง … รายการใหม่ว่าง = ใช้งาน'],
  ['ความสำคัญ', 'criticality', 10, 'ต่ำ / ปานกลาง / สูง / วิกฤต'],
  ['วันที่ซื้อ', 'purchase_date', 11, 'YYYY-MM-DD'],
  ['วันหมดประกัน', 'warranty_end_date', 11, 'YYYY-MM-DD'],
  ['ราคา (บาท)', 'purchase_cost', 11, ''],
];
const ALIASES = {
  'ชั้น': 'pos_floor', 'x': 'pos_x_m', 'y': 'pos_y_m', 'serial': 'serial_number', 'ผู้ผลิต': 'manufacturer', 'สถานะวงจรชีวิต': 'lifecycle', 'สถานะ life cycle': 'lifecycle', 'life cycle': 'lifecycle',
  'รหัสจุด': 'point_code', 'site_code': 'site', 'asset tag': 'asset_tag',
};
const LC = { 'ใช้งาน': 'DEPLOYED', 'ติดตั้งใช้งาน': 'DEPLOYED', 'อยู่ในคลัง': 'IN_STOCK', 'คลัง': 'IN_STOCK', 'ส่งซ่อม': 'IN_MAINTENANCE', 'ซ่อมบำรุง': 'IN_MAINTENANCE',
  'วางแผน': 'PLANNED', 'สั่งซื้อแล้ว': 'ORDERED', 'รับมอบแล้ว': 'RECEIVED', 'โอนย้าย': 'TRANSFERRED', 'ปลดระวาง': 'RETIRED', 'จำหน่าย': 'DISPOSED', 'จำหน่ายแล้ว': 'DISPOSED' };
const LC_TH = { DEPLOYED: 'ใช้งาน', IN_STOCK: 'อยู่ในคลัง', IN_MAINTENANCE: 'ส่งซ่อม', PLANNED: 'วางแผน', ORDERED: 'สั่งซื้อแล้ว', RECEIVED: 'รับมอบแล้ว',
  TRANSFERRED: 'โอนย้าย', RETIRED: 'ปลดระวาง', DISPOSED: 'จำหน่าย' };
const CR = { 'ต่ำ': 'LOW', 'ปานกลาง': 'MEDIUM', 'สูง': 'HIGH', 'วิกฤต': 'CRITICAL' };
const CR_TH = { LOW: 'ต่ำ', MEDIUM: 'ปานกลาง', HIGH: 'สูง', CRITICAL: 'วิกฤต' };
const ZONE = /^(\d+)([A-Z])(\d+)$/i;
const norm = (h) => String(h || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const HEAD = new Map([...TH_COLS.map(([h, k]) => [norm(h), k]), ...Object.entries(ALIASES).map(([h, k]) => [norm(h), k])]);

/** ชีตนี้เป็นแบบฟอร์มภาษาไทยหรือไม่ (มีคอลัมน์รหัสอาคารและรหัสครุภัณฑ์) */
/** คีย์ของหัวคอลัมน์แบบฟอร์มไทย (รวมชื่อเรียกแทน) หรือ null — ใช้ร่วมกับการจับคู่คอลัมน์ด้วย AI */
export const thHeaderKey = (text) => HEAD.get(norm(text)) || null;
export function thHeader(ws, cellText) {
  const header = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, i) => { header[i] = HEAD.get(norm(cellText(cell.value))) || null; });
  return header.includes('site') && header.includes('asset_tag') ? header : null;
}
/** เลือกชีตที่จะนำเข้า: "อุปกรณ์" → "ครุภัณฑ์ทั้งหมด" → ชีตแรกที่เป็นแบบฟอร์ม (ไม่รวมชีตรายจังหวัดซ้ำกัน) */
export function pickThSheet(wb, cellText) {
  for (const name of ['อุปกรณ์', 'ครุภัณฑ์ทั้งหมด']) {
    const ws = wb.getWorksheet(name);
    const h = ws && thHeader(ws, cellText);
    if (h) return { ws, header: h };
  }
  for (const ws of wb.worksheets) { const h = thHeader(ws, cellText); if (h) return { ws, header: h }; }
  return null;
}

/** แปลงแถวแบบฟอร์มไทย → แถวมาตรฐาน + สถานที่ที่ต้องสร้าง (โซน/ชั้น) */
export async function thToRows(ws, header, cellText, user) {
  const raw = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const o = { _row: n };
    row.eachCell({ includeEmpty: true }, (cell, i) => { if (header[i]) o[header[i]] = cellText(cell.value); });
    if (Object.entries(o).some(([k, v]) => !k.startsWith('_') && v !== '')) raw.push(o);
  });
  const skipped = raw.filter((o) => /^ไม่ได้นำเข้า/.test(o._status || ''));
  const list = raw.filter((o) => !/^ไม่ได้นำเข้า/.test(o._status || ''));
  // อาคาร → สถานที่ระดับอาคารที่ผูกกับผัง
  const codes = [...new Set(list.map((o) => o.site).filter(Boolean).map((x) => x.toUpperCase()))];
  const sites = new Map((await q(`SELECT s.id, upper(s.code) AS code, s.province_id, p.name AS province,
      (SELECT l.location_code FROM locations l WHERE l.site_id=s.id ORDER BY (l.location_type='BUILDING') DESC, l.location_code LIMIT 1) AS loc
    FROM sites s JOIN provinces p ON p.id=s.province_id WHERE upper(s.code) = ANY($1) AND NOT s.archived`, [codes])).rows.map((x) => [x.code, x]));
  const tags = list.map((o) => o.asset_tag).filter(Boolean);
  const existing = new Map((await q(`SELECT lower(e.asset_tag) AS k, e.*, t.type_code, t.type_name, m.manufacturer_name,
      (SELECT location_code FROM locations WHERE location_id=e.location_id) AS location_code
    FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN manufacturers m USING (manufacturer_id)
    WHERE lower(e.asset_tag) = ANY($1)`, [tags.map((t) => t.toLowerCase())])).rows.map((x) => [x.k, x]));
  const types = new Map((await q('SELECT upper(type_code) AS k, type_name FROM equipment_types')).rows.map((x) => [x.k, x.type_name]));
  const locSheet = [], madeLoc = new Set(), preErrors = [];
  const addLoc = (l) => { if (!madeLoc.has(l.location_code.toLowerCase())) { madeLoc.add(l.location_code.toLowerCase()); locSheet.push({ _row: 0, _sheet: 'auto', ...l }); } };
  const rows = [];
  for (const o of list) {
    const err = (m) => preErrors.push({ row: o._row, assetTag: o.asset_tag || null, errors: [{ field: 'site', message: m }] });
    const ex = existing.get(String(o.asset_tag || '').toLowerCase());
    const site = o.site ? sites.get(o.site.toUpperCase()) : null;
    if (!o.site) { err('ต้องกรอกรหัสอาคาร'); continue; }
    if (!site || (user.province_ids && !user.province_ids.includes(site.province_id))) { err(`ไม่พบอาคาร ${o.site} หรือไม่มีสิทธิ์`); continue; }
    const r = { _row: o._row };
    for (const k of ['asset_tag', 'type_code', 'equipment_name', 'ip', 'mac', 'serial_number', 'manufacturer', 'model', 'description',
      'owner_org_unit_code', 'purchase_date', 'warranty_end_date', 'purchase_cost', 'pos_floor', 'pos_x_m', 'pos_y_m']) r[k] = o[k] ?? '';
    r.type_code = (r.type_code || ex?.type_code || '').toUpperCase();
    // ตำแหน่ง: โซน → สถานที่ <อาคาร>-<โซน> ภายใต้ <อาคาร>-F<ชั้น>
    const zone = (o.zone || '').toUpperCase();
    let floorOfZone = null;
    if (zone) {
      const zm = ZONE.exec(zone);
      if (!zm) { err(`โซน "${o.zone}" ต้องเป็นรูปแบบ <ชั้น><อักษร><เลข> เช่น 1A2`); continue; }
      floorOfZone = Number(zm[1]);
      const parent = site.loc;
      if (!parent) addLoc({ location_code: `${site.code}-B1`, location_name: `อาคาร ${site.code}`, location_type: 'BUILDING', province: site.province, site_code: site.code });
      const bld = parent || `${site.code}-B1`;
      addLoc({ location_code: `${site.code}-F${floorOfZone}`, location_name: `ชั้น ${floorOfZone}`, location_type: 'FLOOR', parent_code: bld });
      addLoc({ location_code: `${site.code}-${zone}`, location_name: `โซน ${zone}`, location_type: 'ROOM', parent_code: `${site.code}-F${floorOfZone}` });
      r.location_code = `${site.code}-${zone}`;
    } else if (!ex) {
      if (!site.loc) addLoc({ location_code: `${site.code}-B1`, location_name: `อาคาร ${site.code}`, location_type: 'BUILDING', province: site.province, site_code: site.code });
      r.location_code = site.loc || `${site.code}-B1`;
    } else r.location_code = '';   // ว่าง = สถานที่เดิม
    r.point_code = o.point_code || (zone && o.point ? `${zone}-${o.point}` : '');
    if ((r.pos_x_m || r.pos_y_m) && !r.pos_floor) r.pos_floor = floorOfZone != null ? String(floorOfZone) : '';
    const lc = s(o.lifecycle);
    r.lifecycle_status = lc ? (LC[lc] || lc.toUpperCase()) : (ex ? '' : 'DEPLOYED');
    const cr = s(o.criticality);
    r.criticality = cr ? (CR[cr] || cr.toUpperCase()) : '';
    // ช่องว่าง = ค่าเดิม
    if (ex) {
      const keep = { equipment_name: ex.equipment_name, serial_number: ex.serial_number, manufacturer: ex.manufacturer_name, model: ex.model,
        description: ex.description, criticality: ex.criticality, purchase_date: day(ex.purchase_date), warranty_end_date: day(ex.warranty_end_date),
        purchase_cost: ex.purchase_cost, point_code: ex.point_code };
      for (const [k, v] of Object.entries(keep)) if (r[k] === '' && v !== null && v !== undefined) r[k] = String(v);
      if (r.pos_x_m === '' && r.pos_y_m === '' && ex.pos_floor !== null) {
        r.pos_floor = String(ex.pos_floor); r.pos_x_m = String(ex.pos_x_m); r.pos_y_m = String(ex.pos_y_m);
      }
    }
    if (!r.equipment_name) r.equipment_name = `${types.get(r.type_code) || r.type_code}${r.point_code ? ` จุด ${r.point_code}` : ''}`;
    if (!r.criticality) r.criticality = 'MEDIUM';
    rows.push(r);
  }
  return { rows, locSheet, preErrors, skipped: skipped.length };
}
const s = (v) => (v === undefined || v === null ? '' : String(v).trim());
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ?? null);

const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F0685' } };
const REQ_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB45309' } };
const RO_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6B7280' } };

/** สร้างไฟล์แบบฟอร์ม (data = แถวครุภัณฑ์ปัจจุบันสำหรับส่งออกแก้ไข, ว่าง = แบบฟอร์มเปล่าพร้อมตัวอย่าง) */
export async function buildThWorkbook(user, data = null) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SATS · Smart Asset Tracking System กรมธนารักษ์';
  const params = user.province_ids ? [user.province_ids] : [];
  const sites = (await q(`SELECT s.code, s.name, p.name AS province FROM sites s JOIN provinces p ON p.id=s.province_id
    WHERE NOT s.archived ${user.province_ids ? 'AND s.province_id = ANY($1)' : ''} ORDER BY p.sort_order, s.code`, params)).rows;
  const types = (await q('SELECT type_code, type_name FROM equipment_types WHERE is_active ORDER BY type_code')).rows;
  const orgs = (await q('SELECT org_unit_code, org_unit_name FROM org_units WHERE is_active ORDER BY org_unit_code')).rows;

  const help = wb.addWorksheet('วิธีใช้', { properties: { tabColor: { argb: 'FF1F0685' } } });
  help.columns = [{ width: 22 }, { width: 100 }];
  const lines = [
    ['แบบฟอร์มอัปโหลดครุภัณฑ์', ''],
    ['', ''],
    ['ขั้นตอน', '1) กรอกรายการในชีต "อุปกรณ์" หนึ่งแถวต่อหนึ่งชิ้น (ดูตัวอย่างในชีต "ตัวอย่าง")'],
    ['', '2) ทะเบียนครุภัณฑ์ › IMPORT EXCEL › เลือกไฟล์ › ติ๊ก "ตรวจอย่างเดียว" ก่อน เพื่อดูข้อผิดพลาดรายแถว'],
    ['', '3) ตรวจผ่านแล้วเอาเครื่องหมายออกแล้วกดอีกครั้งเพื่อบันทึก (ผิดแถวเดียว ระบบไม่บันทึกอะไรเลย)'],
    ['หัวคอลัมน์สีส้ม', 'บังคับกรอก'],
    ['หัวคอลัมน์สีเทา', 'แสดงอย่างเดียว ระบบไม่นำเข้า (เว้นว่างได้)'],
    ['รายการที่มีอยู่แล้ว', 'รหัสครุภัณฑ์ตรงกับในระบบ = ปรับปรุง · ช่องว่าง = ใช้ค่าเดิม แก้เฉพาะช่องที่กรอก'],
    ['ตำแหน่งบนผัง', 'กรอก โซน + จุด (เช่น 1A2 / 5) ระบบสร้างสถานที่ "โซน 1A2" และรหัสจุด 1A2-5 ให้ · กรอก x, y (เมตร) เพื่อวางบนผัง 3 มิติ'],
    ['', 'ไม่ทราบ x, y: เว้นว่าง แล้วแจ้งย้ายตำแหน่งจากผัง 3 มิติภายหลัง (คลิกจุด › ย้าย › เลือกบนผัง)'],
    ['ไฟล์ที่ส่งออก', 'ปุ่ม "ส่งออกแบบฟอร์ม" ให้ไฟล์รูปแบบเดียวกันพร้อมข้อมูลปัจจุบัน แก้แล้วอัปโหลดกลับได้ทันที'],
    ['ข้อห้าม', 'ห้ามใส่รหัสผ่านอุปกรณ์ในไฟล์ · ไม่เกิน 20,000 แถวต่อไฟล์'],
    ['', ''],
    ['คอลัมน์', 'คำอธิบาย'],
    ...TH_COLS.map(([h, , , d]) => [h, d]),
  ];
  for (const l of lines) help.addRow(l);
  help.getRow(1).font = { bold: true, size: 16, color: { argb: 'FF1F0685' } };
  help.getRow(14).font = { bold: true };
  help.getColumn(1).font = { bold: true };

  const sheet = (name, cols, rows) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map(([h, , w]) => ({ header: h, width: w }));
    ws.getRow(1).eachCell((c, i) => {
      const k = cols[i - 1][1];
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = ['site', 'asset_tag', 'type_code'].includes(k) ? REQ_FILL : String(k).startsWith('_') ? RO_FILL : HEAD_FILL;
      c.alignment = { vertical: 'middle', wrapText: true };
      if (cols[i - 1][3]) c.note = cols[i - 1][3];
    });
    for (const r of rows) ws.addRow(r);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    return ws;
  };
  const col = (k) => TH_COLS.findIndex((c) => c[1] === k) + 1;
  const validate = (ws, n) => {
    const R = (k) => { const L = ws.getColumn(col(k)).letter; return `${L}2:${L}${n}`; };
    ws.dataValidations.add(R('site'), { type: 'list', allowBlank: true, formulae: [`'อาคาร'!$A$2:$A$${Math.max(2, sites.length + 1)}`] });
    ws.dataValidations.add(R('type_code'), { type: 'list', allowBlank: true, formulae: [`'ประเภทอุปกรณ์'!$A$2:$A$${types.length + 1}`] });
    ws.dataValidations.add(R('lifecycle'), { type: 'list', allowBlank: true, formulae: [`"${Object.values(LC_TH).join(',')}"`] });
    ws.dataValidations.add(R('criticality'), { type: 'list', allowBlank: true, formulae: ['"ต่ำ,ปานกลาง,สูง,วิกฤต"'] });
  };
  const toRow = (x) => TH_COLS.map(([, k]) => x[k] ?? '');
  const main = sheet('อุปกรณ์', TH_COLS, (data || []).map(toRow));
  validate(main, Math.max(1000, (data || []).length + 200));
  if (!data) {
    const ex = sites[0] || { code: 'KBI', name: 'อาคารสำนักงานธนารักษ์พื้นที่กระบี่', province: 'กระบี่' };
    const sample = [
      { site: ex.code, _building: ex.name, _province: ex.province, asset_tag: 'C.6801-0001', type_code: 'C', _type: 'Computer', zone: '1A2', point: '5', ip: '10.0.0.15', pos_x_m: 12.5, pos_y_m: 8.2, description: 'ตัวอย่าง: เครื่องใหม่ จุด 1A2-5', lifecycle: 'ใช้งาน' },
      { site: ex.code, _building: ex.name, _province: ex.province, asset_tag: 'M.6801-1001', type_code: 'M', _type: 'Monitor', zone: '1A2', point: '5', pos_x_m: 12.5, pos_y_m: 8.2, description: 'ตัวอย่าง: ติดตั้งร่วมกับ C.6801-0001' },
      { site: ex.code, _building: ex.name, _province: ex.province, asset_tag: 'U.6801-2001', type_code: 'U', _type: 'UPS', zone: '2B1', point: '3', description: 'ตัวอย่าง: ไม่ทราบ x, y ยังไม่วางบนผัง' },
      { site: ex.code, asset_tag: 'C.6302-0310', ip: '10.0.0.41', description: 'ตัวอย่าง: แก้เฉพาะ IP ของรายการเดิม ช่องอื่นว่าง = ค่าเดิม' },
    ];
    sheet('ตัวอย่าง', TH_COLS, sample.map(toRow));
  }
  sheet('อาคาร', [['รหัสอาคาร', 'code', 12], ['ชื่ออาคาร', 'name', 50], ['จังหวัด', 'province', 16]],
    sites.map((x) => [x.code, x.name, x.province]));
  sheet('ประเภทอุปกรณ์', [['รหัสประเภท', 'type_code', 12], ['ชื่อประเภท', 'type_name', 36]], types.map((x) => [x.type_code, x.type_name]));
  sheet('หน่วยงาน', [['รหัสหน่วยงาน', 'code', 14], ['ชื่อหน่วยงาน', 'name', 60]], orgs.map((x) => [x.org_unit_code, x.org_unit_name]));
  wb.views = [{ activeTab: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** แถวครุภัณฑ์ปัจจุบันในรูปแบบแบบฟอร์ม (สำหรับส่งออกไปแก้แล้วอัปโหลดกลับ) */
export function eqToThRow(x) {
  const [zone, point] = x.point_code && /^\d+[A-Z]\d+-\d+$/i.test(x.point_code) ? x.point_code.split('-') : ['', ''];
  return {
    _province: x.province_name || '', site: x.site_code || '', _building: x.site_name || '', asset_tag: x.asset_tag, type_code: x.type_code, _type: x.type_name,
    equipment_name: x.equipment_name, zone, point, pos_floor: x.pos_floor ?? '', ip: x.ip || '',
    pos_x_m: x.pos_x_m == null ? '' : Number(x.pos_x_m), pos_y_m: x.pos_y_m == null ? '' : Number(x.pos_y_m),
    owner_org_unit_code: x.org_unit_code || '', _org: x.org_unit_name || '', description: x.description || '', serial_number: x.serial_number || '',
    manufacturer: x.manufacturer_name || '', model: x.model || '', mac: x.mac || '', lifecycle: LC_TH[x.lifecycle_status] || x.lifecycle_status,
    criticality: CR_TH[x.criticality] || x.criticality, purchase_date: day(x.purchase_date) || '', warranty_end_date: day(x.warranty_end_date) || '',
    purchase_cost: x.purchase_cost == null ? '' : Number(x.purchase_cost),
  };
}
