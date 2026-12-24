// Enterprise Asset & Infrastructure Management — API v1 (Phase 1: Equipment Registry, Reference Data, Lifecycle, Audit)
// ตามเอกสาร BRD & Technical Design v1.0 Part D: REST/JSON, base path /api/v1, UUID, ISO 8601
// รูปแบบตอบกลับ: { data, meta:{requestId, timestamp} } / { error:{code, message, details}, meta:{requestId} }
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, tx } from './db.js';
import { config } from './config.js';
import { hasPerm, requirePerm } from './auth.js';
import { createInventoryRouter } from './inventory.js';
import { createChangeRouter, isCentralAdmin } from './changes.js';
import { createSoftwareRouter } from './software.js';
import { createHealthRouter } from './health.js';
import { createComplianceRouter } from './compliance.js';
import { createAiRouter } from './ai.js';
import { createTicketRouter, createPublicTicketRouter } from './tickets.js';
import { createPublicStaffRouter, createStaffAdminRouter } from './staff.js';
import { pickThSheet, thToRows, buildThWorkbook, eqToThRow } from './excel-th.js';

// ------------------------------------------------------------------ ค่าคงที่ของโดเมน
export const LIFECYCLE = ['PLANNED', 'ORDERED', 'RECEIVED', 'IN_STOCK', 'DEPLOYED', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED', 'DISPOSED'];
export const OPERATIONAL = ['UNKNOWN', 'ONLINE', 'OFFLINE', 'WARNING', 'ERROR', 'MAINTENANCE'];
export const CRITICALITY = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const IDENTIFIER_TYPES = ['IP', 'MAC', 'HOSTNAME', 'OTHER'];
const LOCATION_TYPES = ['SITE', 'BUILDING', 'FLOOR', 'ROOM', 'OTHER'];
const CATEGORIES = ['IT_NETWORK', 'SECURITY', 'POWER', 'FACILITY', 'IOT', 'OTHER'];

/** Transition Rule ของ Life cycle (ข้อเสนอเบื้องต้น รอยืนยัน lifecycle transition matrix ตาม Screen 5) */
export const TRANSITIONS = {
  PLANNED: ['ORDERED', 'RECEIVED', 'RETIRED'],
  ORDERED: ['RECEIVED', 'PLANNED'],
  RECEIVED: ['IN_STOCK', 'DEPLOYED'],
  IN_STOCK: ['DEPLOYED', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED'],
  DEPLOYED: ['IN_STOCK', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED'],
  IN_MAINTENANCE: ['DEPLOYED', 'IN_STOCK', 'RETIRED'],
  TRANSFERRED: ['DEPLOYED', 'IN_STOCK'],
  RETIRED: ['DISPOSED', 'IN_STOCK'],
  DISPOSED: [],
};
/** สถานะที่ใช้ตอนลงทะเบียนอุปกรณ์ใหม่ได้ (อุปกรณ์เดิมที่ใช้งานอยู่แล้วลงทะเบียนเป็น DEPLOYED ได้ทันที) */
const INITIAL_LIFECYCLE = ['PLANNED', 'ORDERED', 'RECEIVED', 'IN_STOCK', 'DEPLOYED'];
/** สถานะที่ต้องมีตำแหน่งติดตั้งก่อน */
const NEEDS_LOCATION = ['DEPLOYED'];

// ------------------------------------------------------------------ ข้อผิดพลาด
class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
const bad = (code, message, details) => new ApiError(422, code, message, details);
const notFound = (what = 'รายการ') => new ApiError(404, 'NOT_FOUND', `ไม่พบ${what}`);
const conflict = (code, message, details) => new ApiError(409, code, message, details);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (v, what) => { if (!UUID.test(String(v))) throw notFound(what); return String(v).toLowerCase(); };

function ok(req, res, data, status = 200, meta = {}) {
  res.status(status).json({ data, meta: { requestId: req.requestId, timestamp: new Date().toISOString(), ...meta } });
}

// ------------------------------------------------------------------ ตรวจข้อมูลเข้า
const s = (v) => (v === undefined || v === null ? '' : String(v).trim());
function str(errors, field, v, { required = false, max = 255, pattern, label = field } = {}) {
  const x = s(v);
  if (!x) { if (required) errors.push({ field, message: `${label} ต้องกรอก` }); return x || null; }
  if (x.length > max) errors.push({ field, message: `${label} ยาวเกิน ${max} ตัวอักษร` });
  if (pattern && !pattern.test(x)) errors.push({ field, message: `${label} รูปแบบไม่ถูกต้อง` });
  return x;
}
function oneOf(errors, field, v, list, { required = false, def } = {}) {
  const x = s(v).toUpperCase();
  if (!x) { if (required && def === undefined) errors.push({ field, message: `${field} ต้องกรอก` }); return def ?? null; }
  if (!list.includes(x)) errors.push({ field, message: `${field} ต้องเป็น ${list.join('/')}` });
  return x;
}
function dateField(errors, field, v) {
  const x = s(v);
  if (!x) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x) || Number.isNaN(Date.parse(`${x}T00:00:00Z`))) errors.push({ field, message: `${field} ต้องเป็นวันที่ YYYY-MM-DD` });
  return x;
}
function uuidField(errors, field, v, { required = false } = {}) {
  const x = s(v);
  if (!x) { if (required) errors.push({ field, message: `${field} ต้องเลือก` }); return null; }
  if (!UUID.test(x)) errors.push({ field, message: `${field} ไม่ใช่ UUID` });
  return x.toLowerCase();
}
function money(errors, field, v) {
  const x = s(v);
  if (!x) return null;
  const n = Number(x);
  if (!Number.isFinite(n) || n < 0 || n >= 1e16) errors.push({ field, message: `${field} ต้องเป็นจำนวนเงินไม่ติดลบ` });
  return Math.round(n * 100) / 100;
}
const throwIf = (errors) => { if (errors.length) throw bad('VALIDATION_ERROR', errors.map((e) => e.message).join(' · '), errors); };

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const MAC = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
function normIdentifier(errors, type, value, field = 'identifierValue') {
  const t = s(type).toUpperCase();
  let v = s(value);
  if (!IDENTIFIER_TYPES.includes(t)) { errors.push({ field: 'identifierType', message: `identifierType ต้องเป็น ${IDENTIFIER_TYPES.join('/')}` }); return null; }
  if (!v) { errors.push({ field, message: `ค่า ${t} ต้องกรอก` }); return null; }
  if (t === 'IP' && !IPV4.test(v)) errors.push({ field, message: `IP ${v} ไม่ถูกรูปแบบ IPv4` });
  if (t === 'MAC') { if (!MAC.test(v)) errors.push({ field, message: `MAC ${v} ไม่ถูกรูปแบบ` }); v = v.toUpperCase().replace(/-/g, ':'); }
  if (t === 'HOSTNAME' && !HOST.test(v)) errors.push({ field, message: `Hostname ${v} ไม่ถูกรูปแบบ` });
  if (v.length > 255) errors.push({ field, message: 'ค่าตัวระบุยาวเกินไป' });
  return { type: t, value: v };
}

// ------------------------------------------------------------------ สิทธิ์รายจังหวัด
/** เงื่อนไข SQL: ผู้ใช้ที่จำกัดจังหวัดเห็นเฉพาะรายการที่สถานที่อยู่ในจังหวัดของตน */
function scopeSql(user, params, col = 'l.province_id') {
  if (!user.province_ids) return 'true';
  params.push(user.province_ids);
  return `${col} = ANY($${params.length}::int[])`;
}
const inScope = (user, provinceId) => !user.province_ids || (provinceId != null && user.province_ids.includes(provinceId));

// ------------------------------------------------------------------ Audit
async function audit(c, req, { action, entity, recordId, target = '', before = null, after = null, detail = {} }) {
  await c.query(`INSERT INTO audit_log (user_id, username, action, target, detail, ip, entity_name, record_id, before_data, after_data, request_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [req.user?.id ?? null, req.user?.username ?? 'system', action, String(target).slice(0, 200), detail, req.ip || '',
    entity, recordId ? String(recordId) : null, before, after, req.requestId || null]);
}
/** เก็บเฉพาะฟิลด์ที่เปลี่ยนจริงใน before/after */
function diff(before, after) {
  const b = {}, a = {};
  for (const k of Object.keys(after)) {
    const x = before[k] instanceof Date ? before[k].toISOString() : before[k];
    const y = after[k] instanceof Date ? after[k].toISOString() : after[k];
    if (String(x ?? '') !== String(y ?? '')) { b[k] = x ?? null; a[k] = y ?? null; }
  }
  return { b, a, changed: Object.keys(a).length > 0 };
}

/** แถวจากฐานข้อมูลในรูปที่เทียบกับค่าที่ผู้ใช้ส่งมาได้ */
const comparable = (e) => ({ ...e, purchase_date: day(e.purchase_date), warranty_end_date: day(e.warranty_end_date),
  pos_x_m: e.pos_x_m === null ? null : Number(e.pos_x_m), pos_y_m: e.pos_y_m === null ? null : Number(e.pos_y_m),
  purchase_cost: e.purchase_cost === null ? null : Number(e.purchase_cost) });

// ------------------------------------------------------------------ คิวรีอุปกรณ์
const EQ_SELECT = `
  SELECT e.*, t.type_code, t.type_name, t.category, m.manufacturer_name, l.location_code, l.location_name, l.province_id,
         o.org_unit_code, o.org_unit_name, cu.username AS created_by_name, uu.username AS updated_by_name,
         (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP'
            ORDER BY is_primary DESC, identifier_value LIMIT 1) AS primary_ip
    FROM equipment e
    JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id
    LEFT JOIN manufacturers m ON m.manufacturer_id=e.manufacturer_id
    LEFT JOIN locations l ON l.location_id=e.location_id
    LEFT JOIN org_units o ON o.org_unit_id=e.owner_org_unit_id
    LEFT JOIN users cu ON cu.id=e.created_by
    LEFT JOIN users uu ON uu.id=e.updated_by`;

const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ?? null);
const toApi = (r) => ({
  equipmentId: r.equipment_id,
  assetTag: r.asset_tag,
  equipmentName: r.equipment_name,
  serialNumber: r.serial_number,
  equipmentTypeId: r.equipment_type_id,
  typeCode: r.type_code,
  typeName: r.type_name,
  category: r.category,
  manufacturerId: r.manufacturer_id,
  manufacturerName: r.manufacturer_name,
  model: r.model,
  description: r.description,
  criticality: r.criticality,
  lifecycleStatus: r.lifecycle_status,
  operationalStatus: r.operational_status,
  operationalSource: r.operational_source,
  operationalAt: r.operational_at,
  purchaseDate: day(r.purchase_date),
  warrantyEndDate: day(r.warranty_end_date),
  purchaseCost: r.purchase_cost === null ? null : Number(r.purchase_cost),
  currencyCode: r.currency_code,
  locationId: r.location_id,
  locationCode: r.location_code,
  locationName: r.location_name,
  ownerOrgUnitId: r.owner_org_unit_id,
  ownerOrgUnitCode: r.org_unit_code,
  ownerOrgUnitName: r.org_unit_name,
  primaryIp: r.primary_ip,
  pointCode: r.point_code ?? null,
  posFloor: r.pos_floor ?? null,
  posX: r.pos_x_m === null || r.pos_x_m === undefined ? null : Number(r.pos_x_m),
  posY: r.pos_y_m === null || r.pos_y_m === undefined ? null : Number(r.pos_y_m),
  version: r.row_version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  createdBy: r.created_by_name,
  updatedBy: r.updated_by_name,
});

/** โหลดอุปกรณ์ที่ผู้ใช้เห็นได้ ไม่เห็น = 404 */
async function loadEquipment(c, user, id, { lock = false } = {}) {
  const eid = uuidParam(id, 'อุปกรณ์');
  if (lock) await c.query('SELECT 1 FROM equipment WHERE equipment_id=$1 FOR UPDATE', [eid]);
  const r = (await c.query(`${EQ_SELECT} WHERE e.equipment_id=$1`, [eid])).rows[0];
  if (!r || (user.province_ids && !inScope(user, r.province_id))) throw notFound('อุปกรณ์');
  return r;
}

async function locationPath(c, locationId) {
  if (!locationId) return [];
  const r = await c.query(`WITH RECURSIVE up AS (
      SELECT location_id, location_code, location_name, location_type, parent_location_id, 0 AS d FROM locations WHERE location_id=$1
      UNION ALL SELECT l.location_id, l.location_code, l.location_name, l.location_type, l.parent_location_id, up.d+1
        FROM locations l JOIN up ON l.location_id=up.parent_location_id WHERE up.d < 20)
    SELECT location_id, location_code, location_name, location_type FROM up ORDER BY d DESC`, [locationId]);
  return r.rows.map((x) => ({ locationId: x.location_id, locationCode: x.location_code, locationName: x.location_name, locationType: x.location_type }));
}

/** ตรวจว่าค่าอ้างอิงมีอยู่จริงและใช้ได้ คืน province ของสถานที่ */
async function checkRefs(c, user, { typeId, manufacturerId, locationId, orgId }, errors) {
  if (typeId) {
    const t = (await c.query('SELECT is_active FROM equipment_types WHERE equipment_type_id=$1', [typeId])).rows[0];
    if (!t) errors.push({ field: 'equipmentTypeId', message: 'ไม่พบประเภทอุปกรณ์' });
    else if (!t.is_active) errors.push({ field: 'equipmentTypeId', message: 'ประเภทอุปกรณ์นี้ถูกปิดใช้งาน' });
  }
  if (manufacturerId) {
    const m = (await c.query('SELECT is_active FROM manufacturers WHERE manufacturer_id=$1', [manufacturerId])).rows[0];
    if (!m) errors.push({ field: 'manufacturerId', message: 'ไม่พบผู้ผลิต' });
  }
  if (orgId) {
    const o = (await c.query('SELECT is_active FROM org_units WHERE org_unit_id=$1', [orgId])).rows[0];
    if (!o) errors.push({ field: 'ownerOrgUnitId', message: 'ไม่พบหน่วยงาน' });
    else if (!o.is_active) errors.push({ field: 'ownerOrgUnitId', message: 'หน่วยงานนี้ถูกปิดใช้งาน' });
  }
  if (locationId) {
    const l = (await c.query('SELECT is_active, province_id FROM locations WHERE location_id=$1', [locationId])).rows[0];
    if (!l || !inScope(user, l.province_id)) errors.push({ field: 'locationId', message: 'ไม่พบสถานที่ หรือไม่มีสิทธิ์ในสถานที่นี้' });
    else if (!l.is_active) errors.push({ field: 'locationId', message: 'สถานที่นี้ถูกปิดใช้งาน' });
  } else if (user.province_ids) {
    errors.push({ field: 'locationId', message: 'ผู้ใช้ที่ดูแลเฉพาะจังหวัดต้องระบุสถานที่' });
  }
}

/** อ่านฟิลด์ข้อมูลหลักของอุปกรณ์จาก body (camelCase) */
function readMaster(b, errors, { partial = false } = {}) {
  const out = {};
  const has = (k) => !partial || Object.prototype.hasOwnProperty.call(b, k);
  if (has('assetTag')) out.asset_tag = str(errors, 'assetTag', b.assetTag, { required: true, max: 50, pattern: /^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u, label: 'Asset Tag' });
  if (has('equipmentName')) out.equipment_name = str(errors, 'equipmentName', b.equipmentName, { required: true, max: 255, label: 'ชื่ออุปกรณ์' });
  if (has('equipmentTypeId')) out.equipment_type_id = uuidField(errors, 'equipmentTypeId', b.equipmentTypeId, { required: true });
  if (has('serialNumber')) out.serial_number = str(errors, 'serialNumber', b.serialNumber, { max: 100 });
  if (has('manufacturerId')) out.manufacturer_id = uuidField(errors, 'manufacturerId', b.manufacturerId);
  if (has('model')) out.model = str(errors, 'model', b.model, { max: 150 });
  if (has('description')) out.description = s(b.description).slice(0, 4000);
  if (has('criticality')) out.criticality = oneOf(errors, 'criticality', b.criticality, CRITICALITY, { required: true, def: 'MEDIUM' });
  if (has('purchaseDate')) out.purchase_date = dateField(errors, 'purchaseDate', b.purchaseDate);
  if (has('warrantyEndDate')) out.warranty_end_date = dateField(errors, 'warrantyEndDate', b.warrantyEndDate);
  if (has('purchaseCost')) out.purchase_cost = money(errors, 'purchaseCost', b.purchaseCost);
  if (has('pointCode')) out.point_code = str(errors, 'pointCode', b.pointCode, { max: 40, pattern: /^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u, label: 'รหัสจุดติดตั้ง' });
  if (has('posFloor') || has('posX') || has('posY')) {
    const raw = [b.posFloor, b.posX, b.posY].map((v) => s(v));
    if (raw.every((v) => v === '')) { out.pos_floor = null; out.pos_x_m = null; out.pos_y_m = null; }
    else if (raw.some((v) => v === '')) errors.push({ field: 'posFloor', message: 'ตำแหน่งบนผังต้องมีทั้งชั้น, x และ y' });
    else {
      const [f, x, y] = raw.map(Number);
      if (!Number.isInteger(f) || f < -20 || f > 300) errors.push({ field: 'posFloor', message: 'ชั้นต้องเป็นจำนวนเต็ม' });
      if (!(x >= 0 && x <= 5000) || !(y >= 0 && y <= 5000)) errors.push({ field: 'posX', message: 'พิกัด x, y ต้องเป็นเมตร 0–5000' });
      out.pos_floor = f; out.pos_x_m = Math.round(x * 100) / 100; out.pos_y_m = Math.round(y * 100) / 100;
    }
  }
  if (has('currencyCode')) out.currency_code = (str(errors, 'currencyCode', b.currencyCode, { max: 3, pattern: /^[A-Z]{3}$/i }) || 'THB').toUpperCase();
  if (out.purchase_date && out.warranty_end_date && out.warranty_end_date < out.purchase_date) {
    errors.push({ field: 'warrantyEndDate', message: 'วันสิ้นสุดประกันต้องไม่ก่อนวันที่ซื้อ' });
  }
  return out;
}

async function assertUniqueTag(c, tag, exceptId = null) {
  const r = await c.query('SELECT equipment_id FROM equipment WHERE lower(asset_tag)=lower($1) AND ($2::uuid IS NULL OR equipment_id<>$2)', [tag, exceptId]);
  if (r.rowCount) throw conflict('ASSET_TAG_DUPLICATE', `Asset Tag ${tag} มีอยู่แล้ว`, [{ field: 'assetTag', equipmentId: r.rows[0].equipment_id }]);
}

async function addIdentifier(c, equipmentId, { type, value }, isPrimary) {
  const dup = await c.query(`SELECT i.equipment_id, e.asset_tag FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
                             WHERE i.identifier_type=$1 AND lower(i.identifier_value)=lower($2) AND $1<>'OTHER'`, [type, value]);
  if (dup.rowCount) throw conflict('IDENTIFIER_DUPLICATE', `${type} ${value} ถูกใช้กับอุปกรณ์ ${dup.rows[0].asset_tag} แล้ว`, [{ equipmentId: dup.rows[0].equipment_id }]);
  if (isPrimary) await c.query('UPDATE equipment_identifiers SET is_primary=false WHERE equipment_id=$1 AND identifier_type=$2', [equipmentId, type]);
  else {
    const any = await c.query('SELECT 1 FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2 AND is_primary', [equipmentId, type]);
    if (!any.rowCount) isPrimary = true; // ค่าแรกของแต่ละประเภทเป็นค่าหลัก
  }
  return (await c.query(`INSERT INTO equipment_identifiers (equipment_id, identifier_type, identifier_value, is_primary)
                         VALUES ($1,$2,$3,$4) RETURNING *`, [equipmentId, type, value, isPrimary])).rows[0];
}

async function writeStatus(c, req, eq, domain, newStatus, { reason = '', effectiveAt = null, source = 'MANUAL' } = {}) {
  const old = domain === 'LIFECYCLE' ? eq.lifecycle_status : eq.operational_status;
  await c.query(`INSERT INTO equipment_status_history (equipment_id, status_domain, old_status, new_status, source, effective_at, changed_by, change_reason)
                 VALUES ($1,$2,$3,$4,$5,coalesce($6::timestamptz, now()),$7,$8)`,
  [eq.equipment_id, domain, old, newStatus, source, effectiveAt, req.user?.id ?? null, reason]);
}

async function transition(c, req, eq, target, { reason, effectiveAt }) {
  if (!LIFECYCLE.includes(target)) throw bad('VALIDATION_ERROR', `targetStatus ต้องเป็น ${LIFECYCLE.join('/')}`);
  const allowed = TRANSITIONS[eq.lifecycle_status] || [];
  if (!allowed.includes(target)) {
    throw conflict('INVALID_TRANSITION', `เปลี่ยนสถานะจาก ${eq.lifecycle_status} เป็น ${target} ไม่ได้`, [{ from: eq.lifecycle_status, allowed }]);
  }
  if (NEEDS_LOCATION.includes(target) && !eq.location_id) throw bad('LOCATION_REQUIRED', `ต้องระบุสถานที่ติดตั้งก่อนเปลี่ยนเป็น ${target}`);
  await writeStatus(c, req, eq, 'LIFECYCLE', target, { reason, effectiveAt });
  await c.query('UPDATE equipment SET lifecycle_status=$2, row_version=row_version+1, updated_at=now(), updated_by=$3 WHERE equipment_id=$1',
    [eq.equipment_id, target, req.user.id]);
  await audit(c, req, { action: 'STATUS_CHANGE', entity: 'Equipment', recordId: eq.equipment_id, target: eq.asset_tag,
    before: { lifecycle_status: eq.lifecycle_status }, after: { lifecycle_status: target }, detail: { reason } });
}

async function transfer(c, req, eq, { locationId, orgId, userId, reason }) {
  const newLoc = locationId === undefined ? eq.location_id : locationId;
  const newOrg = orgId === undefined ? eq.owner_org_unit_id : orgId;
  if (!newOrg) throw bad('OWNER_REQUIRED', 'การโอนย้ายต้องมีหน่วยงานเจ้าของ (เดิมหรือใหม่) เพื่อเก็บประวัติการมอบหมาย');
  const cur = (await c.query('SELECT * FROM equipment_assignments WHERE equipment_id=$1 AND valid_to IS NULL', [eq.equipment_id])).rows[0];
  if (userId === undefined) userId = cur?.assigned_to_user_id ?? null;
  if (newLoc === eq.location_id && newOrg === eq.owner_org_unit_id && userId === (cur?.assigned_to_user_id ?? null)) {
    throw bad('NO_CHANGE', 'สถานที่ หน่วยงาน และผู้รับผิดชอบเหมือนเดิม');
  }
  await c.query('UPDATE equipment_assignments SET valid_to=now() WHERE equipment_id=$1 AND valid_to IS NULL', [eq.equipment_id]);
  await c.query(`INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, assigned_to_user_id, location_id, reason, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6)`, [eq.equipment_id, newOrg, userId, newLoc, reason, req.user.id]);
  await c.query(`UPDATE equipment SET location_id=$2, owner_org_unit_id=$3, row_version=row_version+1, updated_at=now(), updated_by=$4
                 WHERE equipment_id=$1`, [eq.equipment_id, newLoc, newOrg, req.user.id]);
  await audit(c, req, { action: 'TRANSFER', entity: 'Equipment', recordId: eq.equipment_id, target: eq.asset_tag,
    before: { location_id: eq.location_id, owner_org_unit_id: eq.owner_org_unit_id, assigned_to_user_id: cur?.assigned_to_user_id ?? null },
    after: { location_id: newLoc, owner_org_unit_id: newOrg, assigned_to_user_id: userId }, detail: { reason } });
}

/** จังหวัด / อาคาร / ชั้น / โซน ของสถานที่ (เดินขึ้นตามลำดับชั้น) */
async function locContext(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  const out = new Map();
  if (!list.length) return out;
  const rows = (await q(`WITH RECURSIVE up AS (
      SELECT l.location_id AS start, l.location_id, l.location_code, l.location_name, l.location_type, l.parent_location_id, l.site_id, 0 AS d
        FROM locations l WHERE l.location_id = ANY($1::uuid[])
      UNION ALL SELECT up.start, x.location_id, x.location_code, x.location_name, x.location_type, x.parent_location_id, x.site_id, up.d + 1
        FROM locations x JOIN up ON x.location_id=up.parent_location_id WHERE up.d < 20)
    SELECT up.*, pr.name AS province_name, st.code AS site_code FROM up
      JOIN locations s0 ON s0.location_id=up.start LEFT JOIN provinces pr ON pr.id=s0.province_id LEFT JOIN sites st ON st.id=up.site_id
    ORDER BY up.start, up.d`, [list])).rows;
  const by = new Map();
  for (const r of rows) { if (!by.has(r.start)) by.set(r.start, []); by.get(r.start).push(r); }
  for (const [id, chain] of by) {
    const self = chain[0];
    const bld = chain.find((x) => x.location_type === 'BUILDING') || chain.find((x) => x.site_id) || chain[chain.length - 1];
    const floor = chain.find((x) => x.location_type === 'FLOOR');
    const siteCode = chain.find((x) => x.site_code)?.site_code || null;
    out.set(id, {
      provinceName: self.province_name || null,
      buildingName: bld?.location_name || null, buildingCode: siteCode || bld?.location_code || null, buildingId: bld?.location_id || null,
      floorName: floor?.location_name || null,
      zoneName: self.location_type === 'ROOM' && self.location_id !== bld?.location_id ? self.location_name : null,
    });
  }
  return out;
}

// ------------------------------------------------------------------ ค้นหา
const SORTS = {
  assetTag: 'e.asset_tag', equipmentName: 'e.equipment_name', type: 't.type_code', location: 'l.location_name',
  lifecycleStatus: 'e.lifecycle_status', operationalStatus: 'e.operational_status', criticality:
    "array_position(ARRAY['LOW','MEDIUM','HIGH','CRITICAL']::varchar[], e.criticality)",
  warrantyEndDate: 'e.warranty_end_date', updatedAt: 'e.updated_at', createdAt: 'e.created_at',
};
const listParam = (v, allowed) => s(v).toUpperCase().split(',').map((x) => x.trim()).filter((x) => allowed.includes(x));

function buildSearch(user, query) {
  const params = [];
  const where = [scopeSql(user, params)];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  const text = s(query.q).slice(0, 100);
  if (text) {
    const like = p(`%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(e.asset_tag ILIKE ${like} OR e.equipment_name ILIKE ${like} OR e.serial_number ILIKE ${like} OR e.model ILIKE ${like}
      OR EXISTS (SELECT 1 FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_value ILIKE ${like}))`);
  }
  const type = s(query.equipmentType);
  if (type) where.push(UUID.test(type) ? `e.equipment_type_id=${p(type)}` : `t.type_code=${p(type.toUpperCase())}`);
  const cat = s(query.category).toUpperCase();
  if (cat) where.push(`t.category=${p(cat)}`);
  const lc = listParam(query.lifecycleStatus, LIFECYCLE);
  if (lc.length) where.push(`e.lifecycle_status = ANY(${p(lc)}::varchar[])`);
  const op = listParam(query.operationalStatus, OPERATIONAL);
  if (op.length) where.push(`e.operational_status = ANY(${p(op)}::varchar[])`);
  const cr = listParam(query.criticality, CRITICALITY);
  if (cr.length) where.push(`e.criticality = ANY(${p(cr)}::varchar[])`);
  // จังหวัด › อาคาร › โซน (เลือกระดับล่างสุดที่ระบุ)
  if (s(query.provinceId)) where.push(`l.province_id=${p(Number(query.provinceId) || 0)}`);
  const locId = s(query.zoneId) || s(query.buildingId) || s(query.locationId);
  if (locId) {
    const loc = uuidParam(locId, 'สถานที่');
    where.push(`e.location_id IN (WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE location_id=${p(loc)}
      UNION ALL SELECT l2.location_id FROM locations l2 JOIN sub ON l2.parent_location_id=sub.location_id) SELECT location_id FROM sub)`);
  }
  if (s(query.ownerOrgUnitId)) where.push(`e.owner_org_unit_id=${p(uuidParam(query.ownerOrgUnitId, 'หน่วยงาน'))}`);
  const wd = Number(query.warrantyExpiringDays);
  if (Number.isInteger(wd) && wd > 0 && wd <= 3650) {
    where.push(`e.warranty_end_date BETWEEN current_date AND current_date + ${p(wd)}::int AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')`);
  }
  if (query.alert === 'true') where.push("e.operational_status IN ('OFFLINE','WARNING','ERROR') AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')");
  if (query.includeDisposed !== 'true' && !lc.includes('DISPOSED')) where.push("e.lifecycle_status <> 'DISPOSED'");
  return { where: where.join(' AND '), params };
}

// ------------------------------------------------------------------ Excel
const MAX_IMPORT_ROWS = 20000;
const XLSX_COLS = ['asset_tag', 'equipment_name', 'type_code', 'serial_number', 'manufacturer', 'model', 'criticality', 'lifecycle_status',
  'operational_status', 'location_code', 'owner_org_unit_code', 'purchase_date', 'warranty_end_date', 'purchase_cost', 'currency_code',
  'ip', 'mac', 'hostname', 'description', 'point_code', 'pos_floor', 'pos_x_m', 'pos_y_m'];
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

// ------------------------------------------------------------------ Router
export function createAssetRouter() {
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes, files: 1, fields: 5 } });

  // แจ้งปัญหาเครื่องผ่าน QR: ผู้แจ้งไม่ต้องเข้าระบบ (ต้องอยู่ก่อนตัวตรวจการเข้าระบบ)
  r.use('/public/staff', createPublicStaffRouter({ ok, ApiError, audit }));
  r.use('/public', createPublicTicketRouter({ ok, ApiError, audit }));

  r.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.set('X-Request-Id', req.requestId);
    if (!req.user) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'กรุณาเข้าสู่ระบบ' }, meta: { requestId: req.requestId } });
    next();
  });
  const read = requirePerm('equipment.read');

  // -------------------------------------------------------------- ค่าคงที่ให้หน้าเว็บ
  r.get('/meta', read, (req, res) => ok(req, res, {
    lifecycle: LIFECYCLE, operational: OPERATIONAL, criticality: CRITICALITY, identifierTypes: IDENTIFIER_TYPES,
    locationTypes: LOCATION_TYPES, categories: CATEGORIES, transitions: TRANSITIONS, initialLifecycle: INITIAL_LIFECYCLE,
  }));

  // -------------------------------------------------------------- Dashboard (ER-15)
  r.get('/dashboard', read, async (req, res) => {
    const params = [];
    const sc = scopeSql(req.user, params);
    const base = `FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN locations l ON l.location_id=e.location_id WHERE ${sc}`;
    const k = (await q(`SELECT
        count(*) FILTER (WHERE e.lifecycle_status <> 'DISPOSED')::int AS total,
        count(*) FILTER (WHERE e.lifecycle_status = 'DEPLOYED')::int AS deployed,
        count(*) FILTER (WHERE e.lifecycle_status = 'IN_MAINTENANCE')::int AS in_maintenance,
        count(*) FILTER (WHERE e.warranty_end_date BETWEEN current_date AND current_date + 90 AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS warranty_expiring,
        count(*) FILTER (WHERE e.warranty_end_date < current_date AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS warranty_expired,
        count(*) FILTER (WHERE e.operational_status IN ('OFFLINE','WARNING','ERROR') AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS alert,
        count(*) FILTER (WHERE e.operational_status <> 'UNKNOWN' AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS monitored,
        count(*) FILTER (WHERE e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS active,
        count(*) FILTER (WHERE e.lifecycle_status <> 'DISPOSED' AND e.serial_number IS NOT NULL AND e.manufacturer_id IS NOT NULL
                          AND e.location_id IS NOT NULL AND e.owner_org_unit_id IS NOT NULL AND e.warranty_end_date IS NOT NULL)::int AS complete
      ${base}`, params)).rows[0];
    const group = async (col) => Object.fromEntries((await q(`SELECT ${col} AS k, count(*)::int AS n ${base} AND e.lifecycle_status <> 'DISPOSED' GROUP BY 1`, params))
      .rows.map((x) => [x.k, x.n]));
    const recent = (await q(`SELECT h.changed_at, h.status_domain, h.old_status, h.new_status, h.source, h.change_reason, u.username,
        e.equipment_id, e.asset_tag, e.equipment_name
      FROM equipment_status_history h JOIN equipment e USING (equipment_id) LEFT JOIN locations l ON l.location_id=e.location_id
      LEFT JOIN users u ON u.id=h.changed_by WHERE ${sc} ORDER BY h.changed_at DESC LIMIT 10`, params)).rows;
    ok(req, res, {
      kpi: {
        totalAssets: k.total, deployed: k.deployed, inMaintenance: k.in_maintenance, warrantyExpiring90d: k.warranty_expiring,
        warrantyExpired: k.warranty_expired, offlineAlert: k.alert,
        monitoringCoverage: k.active ? Math.round((k.monitored / k.active) * 1000) / 10 : null,
        dataCompleteness: k.total ? Math.round((k.complete / k.total) * 1000) / 10 : null,
      },
      byLifecycle: await group('e.lifecycle_status'),
      byOperational: await group('e.operational_status'),
      byCategory: await group('t.category'),
      byType: await group('t.type_code'),
      recentChanges: recent.map((x) => ({
        changedAt: x.changed_at, domain: x.status_domain, oldStatus: x.old_status, newStatus: x.new_status, source: x.source,
        reason: x.change_reason, changedBy: x.username, equipmentId: x.equipment_id, assetTag: x.asset_tag, equipmentName: x.equipment_name,
      })),
    });
  });

  // -------------------------------------------------------------- Equipment (ER-01..04)
  r.get('/equipment', read, async (req, res) => {
    const { where, params } = buildSearch(req.user, req.query);
    const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
    const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize, 10) || 25));
    const sortRaw = s(req.query.sort) || '-updatedAt';
    const desc = sortRaw.startsWith('-');
    const col = SORTS[sortRaw.replace(/^[-+]/, '')];
    if (!col) throw bad('VALIDATION_ERROR', `sort ต้องเป็นหนึ่งใน ${Object.keys(SORTS).join(', ')}`);
    const from = `FROM equipment e JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id
      LEFT JOIN locations l ON l.location_id=e.location_id WHERE ${where}`;
    const total = (await q(`SELECT count(*)::int AS n ${from}`, params)).rows[0].n;
    const ids = (await q(`SELECT e.equipment_id ${from} ORDER BY ${col} ${desc ? 'DESC' : 'ASC'} NULLS LAST, e.equipment_id
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params)).rows.map((x) => x.equipment_id);
    const rows = ids.length ? (await q(`${EQ_SELECT} WHERE e.equipment_id = ANY($1::uuid[])`, [ids])).rows : [];
    const byId = new Map(rows.map((x) => [x.equipment_id, x]));
    const ctx = await locContext(rows.map((x) => x.location_id));
    ok(req, res, ids.map((id) => { const x = byId.get(id); return { ...toApi(x), ...(ctx.get(x.location_id) || {}) }; }), 200,
      { pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  });

  r.post('/equipment', requirePerm('equipment.write'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const m = readMaster(b, errors);
    const locationId = uuidField(errors, 'locationId', b.locationId);
    const orgId = uuidField(errors, 'ownerOrgUnitId', b.ownerOrgUnitId);
    const lifecycle = oneOf(errors, 'lifecycleStatus', b.lifecycleStatus, INITIAL_LIFECYCLE, { def: 'PLANNED' });
    if (NEEDS_LOCATION.includes(lifecycle) && !locationId) errors.push({ field: 'locationId', message: `ลงทะเบียนเป็น ${lifecycle} ต้องระบุสถานที่` });
    const idents = (Array.isArray(b.identifiers) ? b.identifiers.slice(0, 20) : [])
      .map((x) => ({ n: normIdentifier(errors, x?.identifierType, x?.identifierValue), primary: !!x?.isPrimary })).filter((x) => x.n);
    throwIf(errors);
    const out = await tx(async (c) => {
      await checkRefs(c, req.user, { typeId: m.equipment_type_id, manufacturerId: m.manufacturer_id, locationId, orgId }, errors);
      throwIf(errors);
      await assertUniqueTag(c, m.asset_tag);
      const row = (await c.query(`INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model,
          description, criticality, lifecycle_status, purchase_date, warranty_end_date, purchase_cost, currency_code, location_id,
          owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,$17,$18,$19,$20) RETURNING equipment_id`,
      [m.asset_tag, m.serial_number, m.equipment_name, m.equipment_type_id, m.manufacturer_id, m.model, m.description || '',
        m.criticality, lifecycle, m.purchase_date, m.warranty_end_date, m.purchase_cost, m.currency_code, locationId, orgId, req.user.id,
        m.point_code, m.pos_floor, m.pos_x_m, m.pos_y_m])).rows[0];
      const id = row.equipment_id;
      await writeStatus(c, req, { equipment_id: id, lifecycle_status: null }, 'LIFECYCLE', lifecycle, { reason: s(b.reason) || 'ลงทะเบียนอุปกรณ์' });
      if (orgId) {
        await c.query(`INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, assigned_to_user_id, location_id, reason, created_by)
                       VALUES ($1,$2,$3,$4,'ลงทะเบียนอุปกรณ์',$5)`, [id, orgId, Number.isInteger(b.assignedToUserId) ? b.assignedToUserId : null, locationId, req.user.id]);
      }
      for (const x of idents) await addIdentifier(c, id, x.n, x.primary);
      const created = await loadEquipment(c, req.user, id);
      await audit(c, req, { action: 'CREATE', entity: 'Equipment', recordId: id, target: m.asset_tag, after: toApi(created) });
      return created;
    });
    res.set('Location', `${req.baseUrl}/equipment/${out.equipment_id}`);
    ok(req, res, toApi(out), 201);
  });

  // แบบฟอร์มอัปโหลดภาษาไทย (Pattern) — ไฟล์เปล่าพร้อมตัวอย่าง รายชื่ออาคาร ประเภท และหน่วยงาน
  r.get('/equipment/template', read, async (req, res) => {
    const buf = await buildThWorkbook(req.user);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('แบบฟอร์มอัปโหลดครุภัณฑ์.xlsx')}` }).send(buf);
  });

  r.get('/equipment/export', read, async (req, res) => {
    const { where, params } = buildSearch(req.user, req.query);
    if (req.query.format === 'th') {
      // ส่งออกในรูปแบบแบบฟอร์มไทย แก้แล้วอัปโหลดกลับได้
      const list = (await q(`WITH RECURSIVE sub AS (SELECT location_id, site_id FROM locations WHERE site_id IS NOT NULL
            UNION ALL SELECT l.location_id, sub.site_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id WHERE l.site_id IS NULL)
          SELECT x.*, s.code AS site_code, s.name AS site_name, p.name AS province_name,
            (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=x.equipment_id AND i.identifier_type='IP' AND i.is_primary LIMIT 1) AS ip,
            (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=x.equipment_id AND i.identifier_type='MAC' AND i.is_primary LIMIT 1) AS mac
          FROM (${EQ_SELECT} WHERE e.equipment_id IN (SELECT e.equipment_id FROM equipment e
            JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id WHERE ${where})) x
          LEFT JOIN (SELECT DISTINCT ON (location_id) location_id, site_id FROM sub) ls ON ls.location_id=x.location_id
          LEFT JOIN sites s ON s.id=ls.site_id LEFT JOIN provinces p ON p.id=s.province_id
          ORDER BY p.sort_order NULLS LAST, s.code, x.point_code, x.asset_tag LIMIT 50000`, params)).rows;
      const buf = await buildThWorkbook(req.user, list.map(eqToThRow));
      await audit({ query: q }, req, { action: 'EXPORT', entity: 'Equipment', target: `${list.length} รายการ (แบบฟอร์ม)`, detail: { query: req.query } });
      return res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`ครุภัณฑ์-${new Date().toISOString().slice(0, 10)}.xlsx`)}` }).send(buf);
    }
    const rows = (await q(`${EQ_SELECT} WHERE e.equipment_id IN (SELECT e.equipment_id FROM equipment e
        JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id WHERE ${where})
      ORDER BY e.asset_tag LIMIT 50000`, params)).rows;
    const ids = rows.map((x) => x.equipment_id);
    const idents = ids.length ? (await q(`SELECT equipment_id, identifier_type, identifier_value FROM equipment_identifiers
      WHERE equipment_id = ANY($1::uuid[]) AND is_primary`, [ids])).rows : [];
    const idMap = new Map();
    for (const i of idents) idMap.set(`${i.equipment_id}:${i.identifier_type}`, i.identifier_value);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Enterprise Asset Platform';
    const info = wb.addWorksheet('README');
    info.addRows([['ทะเบียนอุปกรณ์ (Equipment Registry)'], ['ส่งออกเมื่อ', new Date().toISOString()], ['จำนวน', rows.length], [],
      ['แก้ไขแล้ว IMPORT กลับได้: แถวที่ asset_tag ตรงกับที่มีอยู่จะถูกปรับปรุง แถวใหม่จะถูกลงทะเบียน'],
      ['lifecycle_status ของรายการเดิมต้องเปลี่ยนตาม Transition Rule เท่านั้น · operational_status ไม่ถูกนำเข้า'],
      ['ห้ามใส่รหัสผ่านหรือ credential ของอุปกรณ์ในไฟล์นี้']]);
    info.getColumn(1).width = 18;
    const ws = wb.addWorksheet('Equipment', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = XLSX_COLS.map((c) => ({ header: c, key: c, width: Math.max(14, c.length + 4) }));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    for (const x of rows) {
      ws.addRow({
        asset_tag: x.asset_tag, equipment_name: x.equipment_name, type_code: x.type_code, serial_number: x.serial_number || '',
        manufacturer: x.manufacturer_name || '', model: x.model || '', criticality: x.criticality, lifecycle_status: x.lifecycle_status,
        operational_status: x.operational_status, location_code: x.location_code || '', owner_org_unit_code: x.org_unit_code || '',
        purchase_date: day(x.purchase_date) || '', warranty_end_date: day(x.warranty_end_date) || '',
        purchase_cost: x.purchase_cost === null ? '' : Number(x.purchase_cost), currency_code: x.currency_code,
        ip: idMap.get(`${x.equipment_id}:IP`) || '', mac: idMap.get(`${x.equipment_id}:MAC`) || '',
        hostname: idMap.get(`${x.equipment_id}:HOSTNAME`) || '', description: x.description || '',
        point_code: x.point_code || '', pos_floor: x.pos_floor ?? '', pos_x_m: x.pos_x_m === null ? '' : Number(x.pos_x_m), pos_y_m: x.pos_y_m === null ? '' : Number(x.pos_y_m),
      });
    }
    ws.dataValidations.add('G2:G50000', { type: 'list', allowBlank: true, formulae: [`"${CRITICALITY.join(',')}"`] });
    ws.dataValidations.add('H2:H50000', { type: 'list', allowBlank: true, formulae: [`"${LIFECYCLE.join(',')}"`] });
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'Equipment', target: `${rows.length} รายการ`, detail: { query: req.query } });
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="equipment-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    }).send(buf);
  });

  /** นำเข้าครุภัณฑ์ (+ หน่วยงาน/สถานที่ที่ยังไม่มี) ใน transaction เดียว ผิดแถวเดียวย้อนทั้งหมด */
  // reassignIp: ผังชุดใหม่ย้าย IP ไปอีกเครื่อง (เช่น สลับ IP ระหว่างเครื่อง) → ถอน IP จากเครื่องเดิมแล้วให้เครื่องในไฟล์ (เฉพาะ Central Admin · บันทึก Audit)
  const runImport = (req, { rows, orgSheet, locSheet, dryRun, fileName, reassignIp = false }) => tx(async (c) => {
    const refErrors = [];
    let createdOrgs = 0, createdLocs = 0;
    for (const o of orgSheet) {
      const code = s(o.org_unit_code);
      if (!code) { refErrors.push({ row: o._row, assetTag: `OrgUnits`, errors: [{ message: 'org_unit_code ต้องกรอก' }] }); continue; }
      if ((await c.query('SELECT 1 FROM org_units WHERE lower(org_unit_code)=lower($1)', [code])).rowCount) continue;
      if (!hasPerm(req.user, 'refdata.write')) { refErrors.push({ row: o._row, assetTag: `OrgUnits ${code}`, errors: [{ message: 'สร้างหน่วยงานใหม่ได้เฉพาะ Central Admin' }] }); continue; }
      const parent = s(o.parent_code) ? (await c.query('SELECT org_unit_id FROM org_units WHERE lower(org_unit_code)=lower($1)', [s(o.parent_code)])).rows[0] : null;
      if (s(o.parent_code) && !parent) { refErrors.push({ row: o._row, assetTag: `OrgUnits ${code}`, errors: [{ message: `ไม่พบหน่วยงานแม่ ${o.parent_code}` }] }); continue; }
      const x = (await c.query('INSERT INTO org_units (org_unit_code, org_unit_name, parent_org_unit_id) VALUES ($1,$2,$3) RETURNING org_unit_id',
        [code.slice(0, 50), (s(o.org_unit_name) || code).slice(0, 200), parent?.org_unit_id ?? null])).rows[0];
      await audit(c, req, { action: 'CREATE', entity: 'OrgUnit', recordId: x.org_unit_id, target: code, detail: { source: 'import' } });
      createdOrgs++;
    }
    for (const l of locSheet) {
      const code = s(l.location_code);
      const err = (message) => refErrors.push({ row: l._row, assetTag: `Locations ${code}`, errors: [{ message }] });
      if (!code) { err('location_code ต้องกรอก'); continue; }
      if ((await c.query('SELECT 1 FROM locations WHERE lower(location_code)=lower($1)', [code])).rowCount) continue;
      const type = s(l.location_type).toUpperCase() || 'OTHER';
      if (!['SITE', 'BUILDING', 'FLOOR', 'ROOM', 'OTHER'].includes(type)) { err(`location_type ${type} ไม่ถูกต้อง`); continue; }
      let parent = null, province = null, site = null;
      if (s(l.parent_code)) {
        parent = (await c.query('SELECT location_id, province_id FROM locations WHERE lower(location_code)=lower($1)', [s(l.parent_code)])).rows[0];
        if (!parent) { err(`ไม่พบสถานที่แม่ ${l.parent_code} (เรียงแถวแม่ไว้ก่อนลูก)`); continue; }
        province = parent.province_id;
      } else if (s(l.province)) {
        province = (await c.query('SELECT id FROM provinces WHERE name=$1 OR id::text=$1', [s(l.province)])).rows[0]?.id ?? null;
        if (!province) { err(`ไม่พบจังหวัด ${l.province}`); continue; }
      }
      if (!inScope(req.user, province)) { err('ไม่มีสิทธิ์ในจังหวัดนี้'); continue; }
      if (s(l.site_code)) {
        site = (await c.query('SELECT id FROM sites WHERE lower(code)=lower($1) AND NOT archived', [s(l.site_code)])).rows[0];
        if (!site) { err(`ไม่พบไซต์ผัง 3 มิติ ${l.site_code} — สร้างไซต์ก่อน หรือเว้นว่าง`); continue; }
      }
      const x = (await c.query(`INSERT INTO locations (location_code, location_name, location_type, parent_location_id, province_id, site_id, address)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING location_id`,
      [code.slice(0, 50), (s(l.location_name) || code).slice(0, 200), type, parent?.location_id ?? null, province, site?.id ?? null, s(l.address).slice(0, 1000)])).rows[0];
      await audit(c, req, { action: 'CREATE', entity: 'Location', recordId: x.location_id, target: code, detail: { source: 'import' } });
      createdLocs++;
    }
    // มีข้อผิดพลาด = โยนออกเพื่อย้อนทุกอย่างที่สร้างไปใน transaction นี้
    const fail = (errs) => { throw Object.assign(new Error('import-invalid'), { dryRunResult: { ok: false, rows: rows.length, errorRows: errs.length, errors: errs.slice(0, 500) } }); };
    if (refErrors.length) fail(refErrors);
    const refs = async (sql) => new Map((await c.query(sql)).rows.map((x) => [String(x.k).toLowerCase(), x]));
    const types = await refs('SELECT lower(type_code) AS k, equipment_type_id AS id, is_active FROM equipment_types');
    const mfrs = await refs('SELECT lower(manufacturer_name) AS k, manufacturer_id AS id FROM manufacturers');
    const locs = await refs('SELECT lower(location_code) AS k, location_id AS id, province_id, is_active FROM locations');
    const orgs = await refs('SELECT lower(org_unit_code) AS k, org_unit_id AS id, is_active FROM org_units');
    const rowErrors = [];
    const seen = new Set();
    const plan = [];
    const identSeen = new Map(); // IP/MAC/Hostname ในไฟล์ → asset tag แถวแรกที่ใช้
    const release = new Map();   // identifier ที่ต้องถอนจากเครื่องเดิม (reassignIp)
    for (const raw of rows) {
      const errors = [];
      const ref = (map, key, field, label) => {
        const v = s(raw[key]);
        if (!v) return null;
        const hit = map.get(v.toLowerCase());
        if (!hit) { errors.push({ field, message: `ไม่พบ${label} "${v}"` }); return null; }
        if (hit.is_active === false) errors.push({ field, message: `${label} "${v}" ถูกปิดใช้งาน` });
        return hit;
      };
      const t = ref(types, 'type_code', 'type_code', 'ประเภท');
      const mf = ref(mfrs, 'manufacturer', 'manufacturer', 'ผู้ผลิต');
      const loc = ref(locs, 'location_code', 'location_code', 'สถานที่');
      const org = ref(orgs, 'owner_org_unit_code', 'owner_org_unit_code', 'หน่วยงาน');
      if (loc && !inScope(req.user, loc.province_id)) errors.push({ field: 'location_code', message: 'ไม่มีสิทธิ์ในสถานที่นี้' });
      if (!loc && req.user.province_ids) errors.push({ field: 'location_code', message: 'ผู้ใช้ที่ดูแลเฉพาะจังหวัดต้องระบุสถานที่' });
      const m = readMaster({
        assetTag: raw.asset_tag, equipmentName: raw.equipment_name, equipmentTypeId: t?.id, serialNumber: raw.serial_number,
        manufacturerId: mf?.id, model: raw.model, description: raw.description, criticality: raw.criticality,
        purchaseDate: raw.purchase_date, warrantyEndDate: raw.warranty_end_date, purchaseCost: raw.purchase_cost, currencyCode: raw.currency_code,
        pointCode: raw.point_code, posFloor: raw.pos_floor, posX: raw.pos_x_m, posY: raw.pos_y_m,
      }, errors);
      if (!t && s(raw.type_code) === '') errors.push({ field: 'type_code', message: 'type_code ต้องกรอก' });
      const lifecycle = s(raw.lifecycle_status) ? oneOf(errors, 'lifecycle_status', raw.lifecycle_status, LIFECYCLE) : null;
      const idents = [['IP', raw.ip], ['MAC', raw.mac], ['HOSTNAME', raw.hostname]].filter(([, v]) => s(v))
        .map(([ty, v]) => normIdentifier(errors, ty, v, ty.toLowerCase())).filter(Boolean);
      const tagKey = s(raw.asset_tag).toLowerCase();
      if (tagKey && seen.has(tagKey)) errors.push({ field: 'asset_tag', message: `Asset Tag ${raw.asset_tag} ซ้ำในไฟล์` });
      seen.add(tagKey);
      let existing = null;
      if (tagKey && !errors.length) {
        existing = (await c.query(`${EQ_SELECT} WHERE lower(e.asset_tag)=$1`, [tagKey])).rows[0] || null;
        if (existing && req.user.province_ids && !inScope(req.user, existing.province_id)) {
          errors.push({ field: 'asset_tag', message: `Asset Tag ${raw.asset_tag} มีอยู่แล้วในจังหวัดอื่น` }); existing = null;
        }
        if (existing) {
          if (existing.lifecycle_status === 'DISPOSED') errors.push({ field: 'asset_tag', message: 'อุปกรณ์จำหน่ายแล้ว แก้ไขไม่ได้' });
          if (lifecycle && lifecycle !== existing.lifecycle_status && !(TRANSITIONS[existing.lifecycle_status] || []).includes(lifecycle)) {
            errors.push({ field: 'lifecycle_status', message: `เปลี่ยน ${existing.lifecycle_status} → ${lifecycle} ไม่ได้ตาม Transition Rule` });
          }
        } else if (lifecycle && !INITIAL_LIFECYCLE.includes(lifecycle)) {
          errors.push({ field: 'lifecycle_status', message: `ลงทะเบียนใหม่ด้วยสถานะ ${lifecycle} ไม่ได้ (ใช้ ${INITIAL_LIFECYCLE.join('/')})` });
        }
        const effLoc = loc?.id ?? existing?.location_id ?? null;
        if ((lifecycle || existing?.lifecycle_status) === 'DEPLOYED' && !effLoc) errors.push({ field: 'location_code', message: 'สถานะ DEPLOYED ต้องมีสถานที่' });
        for (const idn of idents) {
          const k = `${idn.type}:${idn.value.toLowerCase()}`;
          if (identSeen.has(k)) { errors.push({ field: idn.type.toLowerCase(), message: `${idn.type} ${idn.value} ซ้ำในไฟล์กับ ${identSeen.get(k)}` }); continue; }
          identSeen.set(k, raw.asset_tag);
          const d = (await c.query(`SELECT i.identifier_id, i.is_primary, e.asset_tag, e.equipment_id FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
            WHERE i.identifier_type=$1 AND lower(i.identifier_value)=lower($2)`, [idn.type, idn.value])).rows[0];
          if (d && d.equipment_id !== existing?.equipment_id) {
            if (reassignIp) release.set(d.identifier_id, { ...d, type: idn.type, value: idn.value, to: raw.asset_tag });
            else errors.push({ field: idn.type.toLowerCase(), message: `${idn.type} ${idn.value} ถูกใช้กับ ${d.asset_tag} แล้ว` });
          }
        }
      }
      if (errors.length) { rowErrors.push({ row: raw._row, assetTag: raw.asset_tag || null, errors }); continue; }
      plan.push({ m, loc, org, lifecycle, idents, existing });
    }
    if (rowErrors.length) fail(rowErrors);
    let created = 0, updated = 0, unchanged = 0;
    if (dryRun) {
      for (const p of plan) { if (p.existing) updated++; else created++; }
      throw Object.assign(new Error('dry-run'), { dryRunResult: { ok: true, dryRun: true, rows: rows.length, toCreate: created, toUpdateOrCheck: updated, createdOrgs, createdLocs, reassignedIdentifiers: release.size } });
    }
    for (const r0 of release.values()) {
      await c.query('DELETE FROM equipment_identifiers WHERE identifier_id=$1', [r0.identifier_id]);
      if (r0.is_primary) {
        await c.query(`UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=(SELECT identifier_id FROM equipment_identifiers
          WHERE equipment_id=$1 AND identifier_type=$2 ORDER BY identifier_value LIMIT 1)`, [r0.equipment_id, r0.type]);
      }
      await c.query('UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1', [r0.equipment_id, req.user.id]);
      await audit(c, req, { action: 'DELETE', entity: 'EquipmentIdentifier', recordId: r0.identifier_id, target: r0.asset_tag,
        before: { identifier_type: r0.type, identifier_value: r0.value, equipment_id: r0.equipment_id }, detail: { source: 'import', reassignedTo: r0.to } });
    }
    for (const p of plan) {
      const reason = 'นำเข้าจาก Excel';
      if (!p.existing) {
        const lc = p.lifecycle || 'PLANNED';
        const id = (await c.query(`INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model,
            description, criticality, lifecycle_status, purchase_date, warranty_end_date, purchase_cost, currency_code, location_id,
            owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,$17,$18,$19,$20) RETURNING equipment_id`,
        [p.m.asset_tag, p.m.serial_number, p.m.equipment_name, p.m.equipment_type_id, p.m.manufacturer_id, p.m.model, p.m.description || '',
          p.m.criticality, lc, p.m.purchase_date, p.m.warranty_end_date, p.m.purchase_cost, p.m.currency_code, p.loc?.id ?? null,
          p.org?.id ?? null, req.user.id, p.m.point_code, p.m.pos_floor, p.m.pos_x_m, p.m.pos_y_m])).rows[0].equipment_id;
        await writeStatus(c, req, { equipment_id: id, lifecycle_status: null }, 'LIFECYCLE', lc, { reason });
        if (p.org) {
          await c.query(`INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, location_id, reason, created_by)
            VALUES ($1,$2,$3,$4,$5)`, [id, p.org.id, p.loc?.id ?? null, reason, req.user.id]);
        }
        for (const idn of p.idents) await addIdentifier(c, id, idn, true);
        await audit(c, req, { action: 'CREATE', entity: 'Equipment', recordId: id, target: p.m.asset_tag, after: { ...p.m, source: 'import' } });
        created++;
        continue;
      }
      const ex = p.existing;
      let changed = false;
      const { b, a, changed: masterChanged } = diff(comparable(ex), p.m);
      if (masterChanged) {
        const sets = Object.keys(a).map((key, i) => `${key}=$${i + 2}`);
        await c.query(`UPDATE equipment SET ${sets.join(',')}, row_version=row_version+1, updated_at=now(), updated_by=$${sets.length + 2}
          WHERE equipment_id=$1`, [ex.equipment_id, ...Object.keys(a).map((key) => p.m[key]), req.user.id]);
        await audit(c, req, { action: 'UPDATE', entity: 'Equipment', recordId: ex.equipment_id, target: ex.asset_tag, before: b, after: a, detail: { source: 'import' } });
        changed = true;
      }
      const newLoc = p.loc ? p.loc.id : ex.location_id;
      const newOrg = p.org ? p.org.id : ex.owner_org_unit_id;
      if (newLoc !== ex.location_id || newOrg !== ex.owner_org_unit_id) {
        const fresh = await loadEquipment(c, req.user, ex.equipment_id);
        await transfer(c, req, fresh, { locationId: newLoc, orgId: newOrg, reason });
        changed = true;
      }
      if (p.lifecycle && p.lifecycle !== ex.lifecycle_status) {
        const fresh = await loadEquipment(c, req.user, ex.equipment_id);
        await transition(c, req, fresh, p.lifecycle, { reason });
        changed = true;
      }
      for (const idn of p.idents) {
        const cur = (await c.query(`SELECT identifier_value FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2 AND is_primary`,
          [ex.equipment_id, idn.type])).rows[0];
        if (cur && cur.identifier_value.toLowerCase() === idn.value.toLowerCase()) continue;
        const already = (await c.query(`SELECT identifier_id FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2
          AND lower(identifier_value)=lower($3)`, [ex.equipment_id, idn.type, idn.value])).rows[0];
        if (already) {
          await c.query('UPDATE equipment_identifiers SET is_primary=false WHERE equipment_id=$1 AND identifier_type=$2', [ex.equipment_id, idn.type]);
          await c.query('UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=$1', [already.identifier_id]);
        } else await addIdentifier(c, ex.equipment_id, idn, true);
        changed = true;
      }
      if (changed) updated++; else unchanged++;
    }
    await audit(c, req, { action: 'IMPORT', entity: 'Equipment', target: String(fileName || 'excel').slice(0, 200),
      detail: { rows: rows.length, created, updated, unchanged, reassignedIdentifiers: release.size } });
    return { ok: true, rows: rows.length, created, updated, unchanged, createdOrgs, createdLocs, reassignedIdentifiers: release.size };
  }).catch((e) => { if (e.dryRunResult) return e.dryRunResult; throw e; });

  const importResponse = (req, res, summary) => {
    if (!summary.ok) {
      return res.status(422).json({ error: { code: 'IMPORT_VALIDATION_FAILED', message: `พบข้อผิดพลาด ${summary.errorRows} แถว ยังไม่ได้บันทึกข้อมูลใด ๆ`, details: summary },
        meta: { requestId: req.requestId } });
    }
    return ok(req, res, summary);
  };

  // นำเข้าแบบ JSON (หน้าเว็บอ่าน PDF ผังกรมธนารักษ์แล้วส่งมา) — กติกาเดียวกับนำเข้า Excel
  r.post('/equipment/import-json', requirePerm('equipment.write'), async (req, res) => {
    const b = req.body || {};
    const norm = (list, name, max) => {
      if (list === undefined) return [];
      if (!Array.isArray(list) || list.length > max) throw bad('VALIDATION_ERROR', `${name} ต้องเป็นรายการไม่เกิน ${max} แถว`);
      return list.map((o, i) => {
        const r0 = { _row: i + 2, _sheet: name };
        for (const [k, v] of Object.entries(o || {})) if (/^[a-z_]{1,40}$/.test(k)) r0[k] = v === null || v === undefined ? '' : String(v).trim().slice(0, 1000);
        return r0;
      });
    };
    const rows = norm(b.equipment, 'Equipment', 5000);
    if (!rows.length) throw bad('VALIDATION_ERROR', 'ไม่มีรายการครุภัณฑ์');
    const summary = await runImport(req, { rows, orgSheet: norm(b.orgUnits, 'OrgUnits', 2000), locSheet: norm(b.locations, 'Locations', 2000),
      dryRun: b.dryRun === true, fileName: s(b.fileName) || 'pdf' });
    importResponse(req, res, summary);
  });

  // ER-14: นำเข้า Excel ตรวจทุกแถวก่อน มีข้อผิดพลาดแถวใดแถวหนึ่ง = ไม่บันทึกอะไรเลย ; dryRun=true ตรวจอย่างเดียว
  r.post('/equipment/import', requirePerm('equipment.write'), upload.single('file'), async (req, res) => {
    if (!req.file) throw bad('VALIDATION_ERROR', 'ไม่พบไฟล์');
    if (!(req.file.buffer[0] === 0x50 && req.file.buffer[1] === 0x4b)) throw bad('VALIDATION_ERROR', 'ต้องเป็นไฟล์ .xlsx');
    const dryRun = req.query.dryRun === 'true' || req.body?.dryRun === 'true';
    const reassignIp = req.query.reassignIp === 'true';
    if (reassignIp && !isCentralAdmin(req.user)) throw new ApiError(403, 'FORBIDDEN', 'ย้าย IP จากเครื่องเดิมระหว่างนำเข้าได้เฉพาะ Central Admin');
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.file.buffer); } catch { throw bad('VALIDATION_ERROR', 'อ่านไฟล์ Excel ไม่ได้'); }
    const ws = wb.getWorksheet('Equipment');
    if (!ws) {
      // แบบฟอร์มภาษาไทย (ชีต "อุปกรณ์" หรือไฟล์ทะเบียนจากผัง)
      const th = pickThSheet(wb, cellText);
      if (!th) throw bad('TEMPLATE_INVALID', 'ไม่พบชีต "อุปกรณ์" (แบบฟอร์มภาษาไทย) หรือ "Equipment" — ดาวน์โหลดแบบฟอร์มจากปุ่ม "แบบฟอร์ม Excel"');
      const conv = await thToRows(th.ws, th.header, cellText, req.user);
      if (conv.rows.length + conv.preErrors.length > MAX_IMPORT_ROWS) throw bad('TOO_MANY_ROWS', `นำเข้าได้ครั้งละไม่เกิน ${MAX_IMPORT_ROWS.toLocaleString()} แถว`);
      if (!conv.rows.length && !conv.preErrors.length) throw bad('VALIDATION_ERROR', 'ไม่มีรายการในชีต');
      if (conv.preErrors.length) {
        return importResponse(req, res, { ok: false, rows: conv.rows.length + conv.preErrors.length, errorRows: conv.preErrors.length, errors: conv.preErrors.slice(0, 500) });
      }
      const summary = await runImport(req, { rows: conv.rows, orgSheet: [], locSheet: conv.locSheet, dryRun, fileName: req.file.originalname });
      return importResponse(req, res, summary.ok ? { ...summary, sheet: th.ws.name, skipped: conv.skipped } : summary);
    }
    const header = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, i) => { header[i] = cellText(cell.value).toLowerCase(); });
    const missing = ['asset_tag', 'equipment_name', 'type_code'].filter((h) => !header.includes(h));
    if (missing.length) throw bad('TEMPLATE_INVALID', `คอลัมน์บังคับหายไป: ${missing.join(', ')}`);
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n === 1) return;
      const o = { _row: n };
      row.eachCell({ includeEmpty: true }, (cell, i) => { if (header[i]) o[header[i]] = cellText(cell.value); });
      if (Object.entries(o).some(([key, v]) => key !== '_row' && v !== '')) rows.push(o);
    });
    if (rows.length > MAX_IMPORT_ROWS) throw bad('TOO_MANY_ROWS', `นำเข้าได้ครั้งละไม่เกิน ${MAX_IMPORT_ROWS.toLocaleString()} แถว`);

    // ชีตเสริม (ไม่บังคับ): OrgUnits และ Locations สร้างหน่วยงาน/สถานที่ที่ยังไม่มีก่อนนำเข้าครุภัณฑ์
    const sheetRows = (name) => {
      const w = wb.getWorksheet(name);
      if (!w) return [];
      const hd = [];
      w.getRow(1).eachCell({ includeEmpty: true }, (cell, i) => { hd[i] = cellText(cell.value).toLowerCase(); });
      const out = [];
      w.eachRow({ includeEmpty: false }, (row, n) => {
        if (n === 1) return;
        const o = { _row: n, _sheet: name };
        row.eachCell({ includeEmpty: true }, (cell, i) => { if (hd[i]) o[hd[i]] = cellText(cell.value); });
        if (Object.entries(o).some(([k, v]) => !k.startsWith('_') && v !== '')) out.push(o);
      });
      return out.slice(0, 2000);
    };
    const orgSheet = sheetRows('OrgUnits');
    const locSheet = sheetRows('Locations');

    const summary = await runImport(req, { rows, orgSheet, locSheet, dryRun, fileName: req.file.originalname, reassignIp });
    importResponse(req, res, summary);
  });

  r.get('/equipment/:id', read, async (req, res) => {
    const e = await loadEquipment({ query: q }, req.user, req.params.id);
    const idents = (await q('SELECT * FROM equipment_identifiers WHERE equipment_id=$1 ORDER BY identifier_type, is_primary DESC, identifier_value', [e.equipment_id])).rows;
    const asg = (await q(`SELECT a.*, o.org_unit_code, o.org_unit_name, u.username, u.display_name FROM equipment_assignments a
      JOIN org_units o ON o.org_unit_id=a.assigned_to_org_unit_id LEFT JOIN users u ON u.id=a.assigned_to_user_id
      WHERE a.equipment_id=$1 AND a.valid_to IS NULL`, [e.equipment_id])).rows[0];
    ok(req, res, {
      ...toApi(e),
      locationPath: await locationPath({ query: q }, e.location_id),
      identifiers: idents.map((i) => ({ identifierId: i.identifier_id, identifierType: i.identifier_type, identifierValue: i.identifier_value, isPrimary: i.is_primary })),
      currentAssignment: asg ? {
        assignmentId: asg.assignment_id, orgUnitId: asg.assigned_to_org_unit_id, orgUnitCode: asg.org_unit_code, orgUnitName: asg.org_unit_name,
        userId: asg.assigned_to_user_id, userName: asg.display_name || asg.username || null, validFrom: asg.valid_from,
      } : null,
      allowedTransitions: TRANSITIONS[e.lifecycle_status] || [],
    });
  });

  r.patch('/equipment/:id', requirePerm('equipment.write'), async (req, res) => {
    const b = req.body || {};
    for (const k of ['lifecycleStatus', 'operationalStatus']) if (k in b) throw bad('USE_STATUS_ENDPOINT', `${k} เปลี่ยนผ่าน endpoint สถานะเท่านั้น`);
    for (const k of ['locationId', 'ownerOrgUnitId']) if (k in b) throw bad('USE_TRANSFER', `${k} เปลี่ยนผ่านการโอนย้าย (POST /equipment/{id}/transfer) เพื่อเก็บประวัติ`);
    const errors = [];
    const m = readMaster(b, errors, { partial: true });
    if (!Number.isInteger(b.version)) errors.push({ field: 'version', message: 'ต้องส่ง version ล่าสุดเพื่อกันบันทึกทับกัน' });
    if (!Object.keys(m).length) errors.push({ field: '', message: 'ไม่มีฟิลด์ที่แก้ได้' });
    throwIf(errors);
    const out = await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      if (e.row_version !== b.version) throw conflict('VERSION_CONFLICT', 'มีผู้อื่นแก้ไขอุปกรณ์นี้ก่อนหน้า กรุณาโหลดข้อมูลใหม่', [{ currentVersion: e.row_version }]);
      if (e.lifecycle_status === 'DISPOSED') throw conflict('EQUIPMENT_DISPOSED', 'อุปกรณ์จำหน่ายแล้ว แก้ไขไม่ได้');
      const merged = { purchase_date: day(e.purchase_date), warranty_end_date: day(e.warranty_end_date), ...m };
      if (merged.purchase_date && merged.warranty_end_date && merged.warranty_end_date < merged.purchase_date) {
        throw bad('VALIDATION_ERROR', 'วันสิ้นสุดประกันต้องไม่ก่อนวันที่ซื้อ', [{ field: 'warrantyEndDate' }]);
      }
      await checkRefs(c, { ...req.user, province_ids: null }, { typeId: m.equipment_type_id, manufacturerId: m.manufacturer_id }, errors);
      throwIf(errors);
      if (m.asset_tag) await assertUniqueTag(c, m.asset_tag, e.equipment_id);
      const { b: before, a: after, changed } = diff(comparable(e), m);
      if (!changed) return e;
      const keys = Object.keys(after);
      await c.query(`UPDATE equipment SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, row_version=row_version+1, updated_at=now(),
        updated_by=$${keys.length + 2} WHERE equipment_id=$1`, [e.equipment_id, ...keys.map((k) => m[k]), req.user.id]);
      await audit(c, req, { action: 'UPDATE', entity: 'Equipment', recordId: e.equipment_id, target: m.asset_tag || e.asset_tag, before, after });
      return loadEquipment(c, req.user, e.equipment_id);
    });
    ok(req, res, toApi(out));
  });

  // ER-09: เปลี่ยน Lifecycle Status ตาม Transition Rule
  r.post('/equipment/:id/lifecycle-transitions', requirePerm('equipment.lifecycle'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const target = oneOf(errors, 'targetStatus', b.targetStatus, LIFECYCLE, { required: true });
    const reason = str(errors, 'reason', b.reason, { required: true, max: 1000, label: 'เหตุผล' });
    let effectiveAt = null;
    if (s(b.effectiveAt)) {
      const t = Date.parse(b.effectiveAt);
      if (Number.isNaN(t)) errors.push({ field: 'effectiveAt', message: 'effectiveAt ต้องเป็น ISO 8601' });
      else if (t > Date.now() + 5 * 60 * 1000) errors.push({ field: 'effectiveAt', message: 'วันที่มีผลต้องไม่เป็นอนาคต' });
      else effectiveAt = new Date(t).toISOString();
    }
    throwIf(errors);
    const out = await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      if (Number.isInteger(b.version) && b.version !== e.row_version) throw conflict('VERSION_CONFLICT', 'ข้อมูลถูกแก้ไขไปแล้ว กรุณาโหลดใหม่');
      await transition(c, req, e, target, { reason, effectiveAt });
      return loadEquipment(c, req.user, e.equipment_id);
    });
    ok(req, res, toApi(out));
  });

  // BR-006: บันทึกสถานะการทำงานด้วยตนเอง (Manual) — แยกจาก Lifecycle
  r.post('/equipment/:id/operational-status', requirePerm('equipment.operational'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const status = oneOf(errors, 'status', b.status, OPERATIONAL, { required: true });
    const reason = str(errors, 'reason', b.reason, { max: 1000 }) || '';
    throwIf(errors);
    const out = await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      if (['DISPOSED'].includes(e.lifecycle_status)) throw conflict('EQUIPMENT_DISPOSED', 'อุปกรณ์จำหน่ายแล้ว');
      await writeStatus(c, req, e, 'OPERATIONAL', status, { reason });
      await c.query(`UPDATE equipment SET operational_status=$2, operational_source='MANUAL', operational_at=now(), row_version=row_version+1,
        updated_at=now(), updated_by=$3 WHERE equipment_id=$1`, [e.equipment_id, status, req.user.id]);
      await audit(c, req, { action: 'STATUS_CHANGE', entity: 'Equipment', recordId: e.equipment_id, target: e.asset_tag,
        before: { operational_status: e.operational_status }, after: { operational_status: status }, detail: { reason, source: 'MANUAL' } });
      return loadEquipment(c, req.user, e.equipment_id);
    });
    ok(req, res, toApi(out));
  });

  // ER-11: โอนย้ายสถานที่ / หน่วยงาน / ผู้รับผิดชอบ พร้อมเก็บประวัติ
  r.post('/equipment/:id/transfer', requirePerm('equipment.assign'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const locationId = 'locationId' in b ? uuidField(errors, 'locationId', b.locationId) : undefined;
    const orgId = 'ownerOrgUnitId' in b ? uuidField(errors, 'ownerOrgUnitId', b.ownerOrgUnitId) : undefined;
    // ไม่ส่ง assignedToUserId = คงผู้รับผิดชอบเดิม ; ส่ง null = ยกเลิกผู้รับผิดชอบรายบุคคล
    const userId = !('assignedToUserId' in b) ? undefined : b.assignedToUserId === null || b.assignedToUserId === '' ? null : Number(b.assignedToUserId);
    if (userId != null && !Number.isInteger(userId)) errors.push({ field: 'assignedToUserId', message: 'assignedToUserId ไม่ถูกต้อง' });
    const reason = str(errors, 'reason', b.reason, { required: true, max: 1000, label: 'เหตุผล' });
    throwIf(errors);
    const out = await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      if (['DISPOSED'].includes(e.lifecycle_status)) throw conflict('EQUIPMENT_DISPOSED', 'อุปกรณ์จำหน่ายแล้ว');
      await checkRefs(c, req.user, { locationId: locationId ?? e.location_id, orgId: orgId ?? null }, errors);
      if (locationId === null && NEEDS_LOCATION.includes(e.lifecycle_status)) errors.push({ field: 'locationId', message: `อุปกรณ์สถานะ ${e.lifecycle_status} ต้องมีสถานที่` });
      if (userId != null && !(await c.query('SELECT 1 FROM users WHERE id=$1 AND NOT disabled', [userId])).rowCount) {
        errors.push({ field: 'assignedToUserId', message: 'ไม่พบผู้ใช้' });
      }
      throwIf(errors);
      await transfer(c, req, e, { locationId, orgId, userId, reason });
      return loadEquipment(c, req.user, e.equipment_id);
    });
    ok(req, res, toApi(out));
  });

  r.get('/equipment/:id/history', read, async (req, res) => {
    const e = await loadEquipment({ query: q }, req.user, req.params.id);
    const params = [e.equipment_id];
    const where = ['h.equipment_id=$1'];
    const dom = s(req.query.domain).toUpperCase();
    if (dom) { if (!['LIFECYCLE', 'OPERATIONAL'].includes(dom)) throw bad('VALIDATION_ERROR', 'domain ต้องเป็น LIFECYCLE หรือ OPERATIONAL'); params.push(dom); where.push(`h.status_domain=$${params.length}`); }
    for (const [k, op] of [['from', '>='], ['to', '<=']]) {
      if (s(req.query[k])) {
        const t = Date.parse(req.query[k]);
        if (Number.isNaN(t)) throw bad('VALIDATION_ERROR', `${k} ต้องเป็นวันที่ ISO 8601`);
        params.push(new Date(t).toISOString()); where.push(`h.effective_at ${op} $${params.length}`);
      }
    }
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize, 10) || 50));
    const total = (await q(`SELECT count(*)::int AS n FROM equipment_status_history h WHERE ${where.join(' AND ')}`, params)).rows[0].n;
    const rows = (await q(`SELECT h.*, u.username, u.display_name FROM equipment_status_history h LEFT JOIN users u ON u.id=h.changed_by
      WHERE ${where.join(' AND ')} ORDER BY h.effective_at DESC, h.changed_at DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params)).rows;
    ok(req, res, rows.map((h) => ({
      statusHistoryId: h.status_history_id, domain: h.status_domain, oldStatus: h.old_status, newStatus: h.new_status, source: h.source,
      effectiveAt: h.effective_at, changedAt: h.changed_at, changedBy: h.display_name || h.username || 'system', reason: h.change_reason,
    })), 200, { pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  });

  r.get('/equipment/:id/assignments', read, async (req, res) => {
    const e = await loadEquipment({ query: q }, req.user, req.params.id);
    const rows = (await q(`SELECT a.*, o.org_unit_code, o.org_unit_name, u.username, u.display_name, l.location_code, l.location_name, cb.username AS by_name
      FROM equipment_assignments a JOIN org_units o ON o.org_unit_id=a.assigned_to_org_unit_id
      LEFT JOIN users u ON u.id=a.assigned_to_user_id LEFT JOIN locations l ON l.location_id=a.location_id LEFT JOIN users cb ON cb.id=a.created_by
      WHERE a.equipment_id=$1 ORDER BY a.valid_from DESC`, [e.equipment_id])).rows;
    ok(req, res, rows.map((a) => ({
      assignmentId: a.assignment_id, orgUnitCode: a.org_unit_code, orgUnitName: a.org_unit_name, userName: a.display_name || a.username || null,
      locationCode: a.location_code, locationName: a.location_name, validFrom: a.valid_from, validTo: a.valid_to, reason: a.reason, createdBy: a.by_name,
    })));
  });

  // ER-08: ตัวระบุหลายค่า (IP/MAC/Hostname)
  r.post('/equipment/:id/identifiers', requirePerm('equipment.write'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const n = normIdentifier(errors, b.identifierType, b.identifierValue);
    throwIf(errors);
    const row = await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      const created = await addIdentifier(c, e.equipment_id, n, !!b.isPrimary);
      await c.query('UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1', [e.equipment_id, req.user.id]);
      await audit(c, req, { action: 'CREATE', entity: 'EquipmentIdentifier', recordId: created.identifier_id, target: e.asset_tag,
        after: { identifier_type: n.type, identifier_value: n.value, is_primary: created.is_primary, equipment_id: e.equipment_id } });
      return created;
    });
    ok(req, res, { identifierId: row.identifier_id, identifierType: row.identifier_type, identifierValue: row.identifier_value, isPrimary: row.is_primary }, 201);
  });

  r.delete('/equipment/:id/identifiers/:iid', requirePerm('equipment.write'), async (req, res) => {
    const iid = uuidParam(req.params.iid, 'ตัวระบุ');
    await tx(async (c) => {
      const e = await loadEquipment(c, req.user, req.params.id, { lock: true });
      const r0 = (await c.query('DELETE FROM equipment_identifiers WHERE identifier_id=$1 AND equipment_id=$2 RETURNING *', [iid, e.equipment_id])).rows[0];
      if (!r0) throw notFound('ตัวระบุ');
      if (r0.is_primary) {
        await c.query(`UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=(SELECT identifier_id FROM equipment_identifiers
          WHERE equipment_id=$1 AND identifier_type=$2 ORDER BY identifier_value LIMIT 1)`, [e.equipment_id, r0.identifier_type]);
      }
      await c.query('UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1', [e.equipment_id, req.user.id]);
      await audit(c, req, { action: 'DELETE', entity: 'EquipmentIdentifier', recordId: iid, target: e.asset_tag,
        before: { identifier_type: r0.identifier_type, identifier_value: r0.identifier_value, equipment_id: e.equipment_id } });
    });
    ok(req, res, { deleted: true });
  });

  r.get('/equipment/:id/audit', async (req, res) => {
    if (!hasPerm(req.user, 'audit.read') && !hasPerm(req.user, 'equipment.write')) throw new ApiError(403, 'FORBIDDEN', 'สิทธิ์ไม่พอสำหรับคำสั่งนี้');
    const e = await loadEquipment({ query: q }, req.user, req.params.id);
    const rows = (await q(`SELECT * FROM audit_log WHERE (entity_name='Equipment' AND record_id=$1)
        OR (entity_name='EquipmentIdentifier' AND after_data->>'equipment_id'=$1) OR (entity_name='EquipmentIdentifier' AND before_data->>'equipment_id'=$1)
      ORDER BY id DESC LIMIT 500`, [e.equipment_id])).rows;
    ok(req, res, rows.map(auditApi));
  });

  // -------------------------------------------------------------- Audit (ER-12) อ่านอย่างเดียว
  const auditApi = (a) => ({
    auditId: String(a.id), occurredAt: a.at, actor: a.username, action: a.action, entityName: a.entity_name, recordId: a.record_id,
    target: a.target, before: a.before_data, after: a.after_data, detail: a.detail, requestId: a.request_id, ip: a.ip,
  });
  r.get('/audit', requirePerm('audit.read'), async (req, res) => {
    if (req.user.province_ids) throw new ApiError(403, 'FORBIDDEN', 'Audit Log รวมดูได้เฉพาะผู้ใช้ส่วนกลาง');
    const params = [];
    const where = ['true'];
    const p = (v) => { params.push(v); return `$${params.length}`; };
    if (s(req.query.entity)) where.push(`entity_name=${p(s(req.query.entity))}`);
    if (s(req.query.action)) where.push(`action=${p(s(req.query.action))}`);
    if (s(req.query.actor)) where.push(`username=${p(s(req.query.actor))}`);
    if (s(req.query.recordId)) where.push(`record_id=${p(s(req.query.recordId))}`);
    if (s(req.query.q)) where.push(`target ILIKE ${p(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`)}`);
    for (const [k, op] of [['from', '>='], ['to', '<=']]) {
      if (s(req.query[k])) {
        const t = Date.parse(req.query[k]);
        if (Number.isNaN(t)) throw bad('VALIDATION_ERROR', `${k} ต้องเป็นวันที่ ISO 8601`);
        where.push(`at ${op} ${p(new Date(t).toISOString())}`);
      }
    }
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize, 10) || 50));
    const total = (await q(`SELECT count(*)::int AS n FROM audit_log WHERE ${where.join(' AND ')}`, params)).rows[0].n;
    const rows = (await q(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params)).rows;
    ok(req, res, rows.map(auditApi), 200, { pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  });

  // -------------------------------------------------------------- Reference Data (ER-05..07)
  const activeOnly = (req) => req.query.activeOnly === 'true';
  const refAudit = (c, req, action, entity, id, target, before, after) => audit(c, req, { action, entity, recordId: id, target, before, after });

  // ประเภทอุปกรณ์
  const typeApi = (t) => ({ equipmentTypeId: t.equipment_type_id, typeCode: t.type_code, typeName: t.type_name, parentTypeId: t.parent_type_id,
    category: t.category, description: t.description, isActive: t.is_active, equipmentCount: t.n ?? undefined });
  r.get('/equipment-types', read, async (req, res) => {
    const params = [];
    const where = ['true'];
    if (activeOnly(req)) where.push('t.is_active');
    if (s(req.query.parentTypeId)) { params.push(uuidParam(req.query.parentTypeId, 'ประเภท')); where.push(`t.parent_type_id=$${params.length}`); }
    const rows = (await q(`SELECT t.*, (SELECT count(*)::int FROM equipment e WHERE e.equipment_type_id=t.equipment_type_id) AS n
      FROM equipment_types t WHERE ${where.join(' AND ')} ORDER BY t.category, t.type_code`, params)).rows;
    ok(req, res, rows.map(typeApi));
  });
  async function noCycle(c, table, idCol, parentCol, id, parentId, label) {
    if (!parentId) return;
    if (parentId === id) throw bad('CIRCULAR_REFERENCE', `${label}เป็นแม่ของตัวเองไม่ได้`);
    const r0 = await c.query(`WITH RECURSIVE up AS (SELECT ${idCol}, ${parentCol}, 0 AS d FROM ${table} WHERE ${idCol}=$1
      UNION ALL SELECT x.${idCol}, x.${parentCol}, up.d+1 FROM ${table} x JOIN up ON x.${idCol}=up.${parentCol} WHERE up.d < 50)
      SELECT 1 FROM up WHERE ${idCol}=$2`, [parentId, id]);
    if (r0.rowCount) throw bad('CIRCULAR_REFERENCE', `เลือก${label}ลูกของตัวเองเป็นแม่ไม่ได้`);
  }
  function readType(b, errors, partial) {
    const o = {};
    const has = (k) => !partial || k in b;
    if (has('typeCode')) o.type_code = (str(errors, 'typeCode', b.typeCode, { required: true, max: 30, pattern: /^[A-Za-z0-9_]{1,30}$/, label: 'รหัสประเภท' }) || '').toUpperCase();
    if (has('typeName')) o.type_name = str(errors, 'typeName', b.typeName, { required: true, max: 100, label: 'ชื่อประเภท' });
    if (has('parentTypeId')) o.parent_type_id = uuidField(errors, 'parentTypeId', b.parentTypeId);
    if (has('category')) o.category = oneOf(errors, 'category', b.category, CATEGORIES, { def: 'OTHER' });
    if (has('description')) o.description = s(b.description).slice(0, 2000);
    if (has('isActive')) o.is_active = b.isActive !== false;
    return o;
  }
  r.post('/equipment-types', requirePerm('refdata.write'), async (req, res) => {
    const errors = [];
    const o = readType(req.body || {}, errors, false);
    throwIf(errors);
    const row = await tx(async (c) => {
      if (o.parent_type_id && !(await c.query('SELECT 1 FROM equipment_types WHERE equipment_type_id=$1', [o.parent_type_id])).rowCount) throw bad('VALIDATION_ERROR', 'ไม่พบประเภทแม่');
      const x = (await c.query(`INSERT INTO equipment_types (type_code, type_name, parent_type_id, category, description, is_active)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [o.type_code, o.type_name, o.parent_type_id, o.category, o.description || '', o.is_active])).rows[0];
      await refAudit(c, req, 'CREATE', 'EquipmentType', x.equipment_type_id, x.type_code, null, typeApi(x));
      return x;
    });
    ok(req, res, typeApi(row), 201);
  });
  r.patch('/equipment-types/:id', requirePerm('refdata.write'), async (req, res) => {
    const id = uuidParam(req.params.id, 'ประเภท');
    const errors = [];
    const o = readType(req.body || {}, errors, true);
    throwIf(errors);
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM equipment_types WHERE equipment_type_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('ประเภทอุปกรณ์');
      if ('parent_type_id' in o) await noCycle(c, 'equipment_types', 'equipment_type_id', 'parent_type_id', id, o.parent_type_id, 'ประเภท');
      const { b, a, changed } = diff(cur, o);
      if (!changed) return cur;
      const keys = Object.keys(a);
      const x = (await c.query(`UPDATE equipment_types SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE equipment_type_id=$1 RETURNING *`,
        [id, ...keys.map((k) => o[k])])).rows[0];
      await refAudit(c, req, 'UPDATE', 'EquipmentType', id, x.type_code, b, a);
      return x;
    });
    ok(req, res, typeApi(row));
  });

  // ผู้ผลิต
  const mfrApi = (m) => ({ manufacturerId: m.manufacturer_id, manufacturerName: m.manufacturer_name, website: m.website, isActive: m.is_active });
  r.get('/manufacturers', read, async (req, res) => {
    const params = [];
    const where = [activeOnly(req) ? 'is_active' : 'true'];
    if (s(req.query.q)) { params.push(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`); where.push(`manufacturer_name ILIKE $${params.length}`); }
    ok(req, res, (await q(`SELECT * FROM manufacturers WHERE ${where.join(' AND ')} ORDER BY manufacturer_name`, params)).rows.map(mfrApi));
  });
  function readMfr(b, errors, partial) {
    const o = {};
    const has = (k) => !partial || k in b;
    if (has('manufacturerName')) o.manufacturer_name = str(errors, 'manufacturerName', b.manufacturerName, { required: true, max: 150, label: 'ชื่อผู้ผลิต' });
    if (has('website')) {
      o.website = str(errors, 'website', b.website, { max: 255 }) || '';
      if (o.website && !/^https?:\/\//i.test(o.website)) errors.push({ field: 'website', message: 'เว็บไซต์ต้องขึ้นต้นด้วย http:// หรือ https://' });
    }
    if (has('isActive')) o.is_active = b.isActive !== false;
    return o;
  }
  r.post('/manufacturers', requirePerm('refdata.write'), async (req, res) => {
    const errors = [];
    const o = readMfr(req.body || {}, errors, false);
    throwIf(errors);
    const row = await tx(async (c) => {
      const x = (await c.query('INSERT INTO manufacturers (manufacturer_name, website, is_active) VALUES ($1,$2,$3) RETURNING *',
        [o.manufacturer_name, o.website, o.is_active])).rows[0];
      await refAudit(c, req, 'CREATE', 'Manufacturer', x.manufacturer_id, x.manufacturer_name, null, mfrApi(x));
      return x;
    });
    ok(req, res, mfrApi(row), 201);
  });
  r.patch('/manufacturers/:id', requirePerm('refdata.write'), async (req, res) => {
    const id = uuidParam(req.params.id, 'ผู้ผลิต');
    const errors = [];
    const o = readMfr(req.body || {}, errors, true);
    throwIf(errors);
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM manufacturers WHERE manufacturer_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('ผู้ผลิต');
      const { b, a, changed } = diff(cur, o);
      if (!changed) return cur;
      const keys = Object.keys(a);
      const x = (await c.query(`UPDATE manufacturers SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE manufacturer_id=$1 RETURNING *`,
        [id, ...keys.map((k) => o[k])])).rows[0];
      await refAudit(c, req, 'UPDATE', 'Manufacturer', id, x.manufacturer_name, b, a);
      return x;
    });
    ok(req, res, mfrApi(row));
  });

  // หน่วยงาน
  const orgApi = (o) => ({ orgUnitId: o.org_unit_id, orgUnitCode: o.org_unit_code, orgUnitName: o.org_unit_name, parentOrgUnitId: o.parent_org_unit_id, isActive: o.is_active });
  r.get('/org-units', read, async (req, res) => {
    const params = [];
    const where = [activeOnly(req) ? 'is_active' : 'true'];
    if (s(req.query.q)) { params.push(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`); where.push(`(org_unit_name ILIKE $${params.length} OR org_unit_code ILIKE $${params.length})`); }
    if (s(req.query.parentOrgUnitId)) { params.push(uuidParam(req.query.parentOrgUnitId, 'หน่วยงาน')); where.push(`parent_org_unit_id=$${params.length}`); }
    ok(req, res, (await q(`SELECT * FROM org_units WHERE ${where.join(' AND ')} ORDER BY org_unit_code`, params)).rows.map(orgApi));
  });
  function readOrg(b, errors, partial) {
    const o = {};
    const has = (k) => !partial || k in b;
    if (has('orgUnitCode')) o.org_unit_code = str(errors, 'orgUnitCode', b.orgUnitCode, { required: true, max: 50, pattern: /^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u, label: 'รหัสหน่วยงาน' });
    if (has('orgUnitName')) o.org_unit_name = str(errors, 'orgUnitName', b.orgUnitName, { required: true, max: 200, label: 'ชื่อหน่วยงาน' });
    if (has('parentOrgUnitId')) o.parent_org_unit_id = uuidField(errors, 'parentOrgUnitId', b.parentOrgUnitId);
    if (has('isActive')) o.is_active = b.isActive !== false;
    return o;
  }
  r.post('/org-units', requirePerm('refdata.write'), async (req, res) => {
    const errors = [];
    const o = readOrg(req.body || {}, errors, false);
    throwIf(errors);
    const row = await tx(async (c) => {
      if (o.parent_org_unit_id && !(await c.query('SELECT 1 FROM org_units WHERE org_unit_id=$1', [o.parent_org_unit_id])).rowCount) throw bad('VALIDATION_ERROR', 'ไม่พบหน่วยงานแม่');
      const x = (await c.query('INSERT INTO org_units (org_unit_code, org_unit_name, parent_org_unit_id, is_active) VALUES ($1,$2,$3,$4) RETURNING *',
        [o.org_unit_code, o.org_unit_name, o.parent_org_unit_id, o.is_active])).rows[0];
      await refAudit(c, req, 'CREATE', 'OrgUnit', x.org_unit_id, x.org_unit_code, null, orgApi(x));
      return x;
    });
    ok(req, res, orgApi(row), 201);
  });
  r.patch('/org-units/:id', requirePerm('refdata.write'), async (req, res) => {
    const id = uuidParam(req.params.id, 'หน่วยงาน');
    const errors = [];
    const o = readOrg(req.body || {}, errors, true);
    throwIf(errors);
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM org_units WHERE org_unit_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('หน่วยงาน');
      if ('parent_org_unit_id' in o) await noCycle(c, 'org_units', 'org_unit_id', 'parent_org_unit_id', id, o.parent_org_unit_id, 'หน่วยงาน');
      const { b, a, changed } = diff(cur, o);
      if (!changed) return cur;
      const keys = Object.keys(a);
      const x = (await c.query(`UPDATE org_units SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE org_unit_id=$1 RETURNING *`,
        [id, ...keys.map((k) => o[k])])).rows[0];
      await refAudit(c, req, 'UPDATE', 'OrgUnit', id, x.org_unit_code, b, a);
      return x;
    });
    ok(req, res, orgApi(row));
  });

  // สถานที่ (ER-06) ผู้ดูแลจังหวัดจัดการสถานที่ในจังหวัดตนได้
  const locApi = (l) => ({
    locationId: l.location_id, locationCode: l.location_code, locationName: l.location_name, locationType: l.location_type,
    parentLocationId: l.parent_location_id, provinceId: l.province_id, provinceName: l.province_name ?? undefined, siteId: l.site_id,
    address: l.address, latitude: l.latitude === null ? null : Number(l.latitude), longitude: l.longitude === null ? null : Number(l.longitude),
    isActive: l.is_active, equipmentCount: l.n ?? undefined,
  });
  r.get('/locations', read, async (req, res) => {
    const params = [];
    const where = [scopeSql(req.user, params)];
    if (activeOnly(req)) where.push('l.is_active');
    if (s(req.query.q)) { params.push(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`); where.push(`(l.location_name ILIKE $${params.length} OR l.location_code ILIKE $${params.length})`); }
    if (s(req.query.parentLocationId)) { params.push(uuidParam(req.query.parentLocationId, 'สถานที่')); where.push(`l.parent_location_id=$${params.length}`); }
    const rows = (await q(`SELECT l.*, p.name AS province_name, (SELECT count(*)::int FROM equipment e WHERE e.location_id=l.location_id AND e.lifecycle_status<>'DISPOSED') AS n
      FROM locations l LEFT JOIN provinces p ON p.id=l.province_id WHERE ${where.join(' AND ')} ORDER BY l.location_code LIMIT 5000`, params)).rows;
    ok(req, res, rows.map(locApi));
  });
  function readLoc(b, errors, partial) {
    const o = {};
    const has = (k) => !partial || k in b;
    if (has('locationCode')) o.location_code = str(errors, 'locationCode', b.locationCode, { required: true, max: 50, pattern: /^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u, label: 'รหัสสถานที่' });
    if (has('locationName')) o.location_name = str(errors, 'locationName', b.locationName, { required: true, max: 200, label: 'ชื่อสถานที่' });
    if (has('locationType')) o.location_type = oneOf(errors, 'locationType', b.locationType, LOCATION_TYPES, { def: 'OTHER' });
    if (has('parentLocationId')) o.parent_location_id = uuidField(errors, 'parentLocationId', b.parentLocationId);
    if (has('provinceId')) {
      o.province_id = b.provinceId === null || b.provinceId === '' || b.provinceId === undefined ? null : Number(b.provinceId);
      if (o.province_id !== null && !Number.isInteger(o.province_id)) errors.push({ field: 'provinceId', message: 'provinceId ไม่ถูกต้อง' });
    }
    if (has('siteId')) {
      o.site_id = b.siteId === null || b.siteId === '' || b.siteId === undefined ? null : Number(b.siteId);
      if (o.site_id !== null && !Number.isInteger(o.site_id)) errors.push({ field: 'siteId', message: 'siteId ไม่ถูกต้อง' });
    }
    if (has('address')) o.address = s(b.address).slice(0, 1000);
    for (const [k, col, lim] of [['latitude', 'latitude', 90], ['longitude', 'longitude', 180]]) {
      if (!has(k)) continue;
      const v = s(b[k]);
      if (!v) { o[col] = null; continue; }
      const n = Number(v);
      if (!Number.isFinite(n) || Math.abs(n) > lim) errors.push({ field: k, message: `${k} ต้องอยู่ระหว่าง -${lim} ถึง ${lim}` });
      o[col] = n;
    }
    if (has('isActive')) o.is_active = b.isActive !== false;
    return o;
  }
  async function resolveLocProvince(c, user, o, errors) {
    if (o.parent_location_id) {
      const p = (await c.query('SELECT province_id FROM locations WHERE location_id=$1', [o.parent_location_id])).rows[0];
      if (!p || !inScope(user, p.province_id)) { errors.push({ field: 'parentLocationId', message: 'ไม่พบสถานที่แม่ หรือไม่มีสิทธิ์' }); return; }
      o.province_id = p.province_id; // ลูกใช้จังหวัดเดียวกับแม่เสมอ
    }
    if (o.province_id != null && !(await c.query('SELECT 1 FROM provinces WHERE id=$1', [o.province_id])).rowCount) errors.push({ field: 'provinceId', message: 'ไม่พบจังหวัด' });
    if (!inScope(user, o.province_id ?? null)) errors.push({ field: 'provinceId', message: 'ผู้ใช้ที่ดูแลเฉพาะจังหวัดสร้างสถานที่ได้เฉพาะจังหวัดของตน' });
    if (o.site_id != null) {
      const st = (await c.query('SELECT province_id FROM sites WHERE id=$1', [o.site_id])).rows[0];
      if (!st || !inScope(user, st.province_id)) errors.push({ field: 'siteId', message: 'ไม่พบไซต์ผัง CCTV' });
    }
  }
  r.post('/locations', requirePerm('equipment.write'), async (req, res) => {
    const errors = [];
    const o = readLoc(req.body || {}, errors, false);
    throwIf(errors);
    const row = await tx(async (c) => {
      await resolveLocProvince(c, req.user, o, errors);
      throwIf(errors);
      const x = (await c.query(`INSERT INTO locations (location_code, location_name, location_type, parent_location_id, province_id, site_id, address, latitude, longitude, is_active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [o.location_code, o.location_name, o.location_type, o.parent_location_id, o.province_id ?? null, o.site_id ?? null, o.address || '', o.latitude, o.longitude, o.is_active])).rows[0];
      await refAudit(c, req, 'CREATE', 'Location', x.location_id, x.location_code, null, locApi(x));
      return x;
    });
    ok(req, res, locApi(row), 201);
  });
  r.patch('/locations/:id', requirePerm('equipment.write'), async (req, res) => {
    const id = uuidParam(req.params.id, 'สถานที่');
    const errors = [];
    const o = readLoc(req.body || {}, errors, true);
    throwIf(errors);
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM locations WHERE location_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur || !inScope(req.user, cur.province_id)) throw notFound('สถานที่');
      if ('parent_location_id' in o) await noCycle(c, 'locations', 'location_id', 'parent_location_id', id, o.parent_location_id, 'สถานที่');
      const effParent = 'parent_location_id' in o ? o.parent_location_id : cur.parent_location_id;
      if (effParent && 'province_id' in o && !('parent_location_id' in o)) delete o.province_id; // จังหวัดของลูกตามแม่
      if ('parent_location_id' in o || 'province_id' in o || 'site_id' in o) {
        const probe = { parent_location_id: effParent, province_id: 'province_id' in o ? o.province_id : cur.province_id, site_id: 'site_id' in o ? o.site_id : null };
        await resolveLocProvince(c, req.user, probe, errors);
        throwIf(errors);
        if (probe.province_id !== cur.province_id) o.province_id = probe.province_id;
      }
      const { b, a, changed } = diff(cur, o);
      if (!changed) return cur;
      const keys = Object.keys(a);
      const x = (await c.query(`UPDATE locations SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')} WHERE location_id=$1 RETURNING *`,
        [id, ...keys.map((k) => o[k])])).rows[0];
      if ('province_id' in a) {
        await c.query(`WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE parent_location_id=$1
          UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)
          UPDATE locations SET province_id=$2 WHERE location_id IN (SELECT location_id FROM sub)`, [id, x.province_id]);
      }
      await refAudit(c, req, 'UPDATE', 'Location', id, x.location_code, b, a);
      return x;
    });
    ok(req, res, locApi(row));
  });

  // ผู้ใช้สำหรับเลือกเป็นผู้รับผิดชอบ
  r.get('/users', requirePerm('equipment.assign'), async (req, res) => {
    const rows = (await q('SELECT id, username, display_name FROM users WHERE NOT disabled ORDER BY display_name, username')).rows;
    ok(req, res, rows.map((u) => ({ userId: u.id, username: u.username, displayName: u.display_name || u.username })));
  });

  // คลังอุปกรณ์ และเอกสาร เบิก / ยืม / คืน
  r.use('/change-requests', createChangeRouter({ ok, bad, notFound, conflict, str, uuidField, uuidParam, throwIf, audit, inScope, s, readMaster, checkRefs,
    assertUniqueTag, addIdentifier, writeStatus, transition, transfer, loadEquipment, normIdentifier, eqApi: toApi, TRANSITIONS }));
  r.use('/health', createHealthRouter({ ok, ApiError, audit }));
  r.use('/compliance', createComplianceRouter({ ok, ApiError, audit }));
  r.use('/ai', createAiRouter({ ok, ApiError, audit }));
  r.use('/tickets', createTicketRouter({ ok, ApiError, audit, inScope }));
  r.use('/staff', createStaffAdminRouter({ ok, ApiError, audit }));
  r.use('/software', createSoftwareRouter({ ok, bad, notFound, s, audit, inScope, ApiError }));
  r.use('/inventory', createInventoryRouter({ ok, ApiError, bad, notFound, conflict, str, oneOf, dateField, uuidField, uuidParam, throwIf, audit, inScope, s }));

  r.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'ไม่พบ API' }, meta: { requestId: req.requestId } }));

  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, _next) => {
    const meta = { requestId: req.requestId };
    if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details }, meta });
    if (err instanceof multer.MulterError) {
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: { code: 'UPLOAD_ERROR', message: err.code === 'LIMIT_FILE_SIZE' ? 'ไฟล์ใหญ่เกินกำหนด' : 'อัปโหลดไม่สำเร็จ' }, meta });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'MALFORMED_REQUEST', message: 'JSON ไม่ถูกต้อง' }, meta });
    if (err.code === '23505') {
      const map = { equipment_asset_tag_uq: 'ASSET_TAG_DUPLICATE', identifier_value_uq: 'IDENTIFIER_DUPLICATE', inventory_items_code_uq: 'ITEM_CODE_DUPLICATE' };
      return res.status(409).json({ error: { code: map[err.constraint] || 'DUPLICATE', message: 'ข้อมูลซ้ำกับรายการที่มีอยู่', details: [{ constraint: err.constraint }] }, meta });
    }
    if (err.code === '23503') return res.status(422).json({ error: { code: 'REFERENCE_NOT_FOUND', message: 'ข้อมูลอ้างอิงไม่ถูกต้อง หรือยังมีรายการอื่นอ้างถึง' }, meta });
    if (err.code === '23514' || err.code === '22P02' || err.code === '22003' || err.code === '22007' || err.code === '22008') {
      return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'ค่าที่ส่งมาไม่ถูกต้อง' }, meta });
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' }, meta });
  });
  return r;
}

/** Hybrid monitoring: ผล RE-PING ผ่าน Gateway จริง อัปเดต Operational Status ของอุปกรณ์ที่มี IP ตรงกัน (AUTOMATED) */
export async function applyAutomatedStatus(ipStatus, { userId = null } = {}) {
  const entries = Object.entries(ipStatus).filter(([ip, st]) => IPV4.test(ip) && ['ONLINE', 'OFFLINE'].includes(st));
  if (!entries.length) return 0;
  return tx(async (c) => {
    let n = 0;
    for (const [ip, st] of entries) {
      const rows = (await c.query(`SELECT e.equipment_id, e.operational_status FROM equipment e JOIN equipment_identifiers i USING (equipment_id)
        WHERE i.identifier_type='IP' AND i.identifier_value=$1 AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED') FOR UPDATE OF e`, [ip])).rows;
      for (const e of rows) {
        if (e.operational_status === st || e.operational_status === 'MAINTENANCE') {
          await c.query("UPDATE equipment SET operational_at=now() WHERE equipment_id=$1 AND operational_status=$2", [e.equipment_id, st]);
          continue;
        }
        await c.query(`INSERT INTO equipment_status_history (equipment_id, status_domain, old_status, new_status, source, changed_by, change_reason)
          VALUES ($1,'OPERATIONAL',$2,$3,'AUTOMATED',$4,'RE-PING ผ่าน Gateway')`, [e.equipment_id, e.operational_status, st, userId]);
        await c.query(`UPDATE equipment SET operational_status=$2, operational_source='AUTOMATED', operational_at=now(), updated_at=now()
          WHERE equipment_id=$1`, [e.equipment_id, st]);
        n++;
      }
    }
    return n;
  });
}
