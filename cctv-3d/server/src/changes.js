// คำขอเปลี่ยนแปลงอุปกรณ์จากหน้างาน (ย้ายจุด / เปลี่ยนเครื่อง / ติดตั้งเพิ่ม / ถอดออก)
// ผู้ปฏิบัติงานส่งคำขอ → Central Admin อนุมัติ → ระบบปรับทะเบียนและตำแหน่งบนผังให้ทันที (ผัง 2D/3D อ่านตำแหน่งจากทะเบียน)
import express from 'express';
import { q, tx } from './db.js';
import { hasPerm, requirePerm } from './auth.js';

const TYPES = ['MOVE', 'REPLACE', 'ADD', 'REMOVE'];
const TYPE_TH = { MOVE: 'ย้ายตำแหน่ง', REPLACE: 'เปลี่ยนเครื่อง', ADD: 'ติดตั้งเพิ่ม', REMOVE: 'ถอดออก' };
const AFTER_REMOVE = ['IN_STOCK', 'IN_MAINTENANCE', 'RETIRED'];
const SITE_LOCS = `WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1
    UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)`;

export const isCentralAdmin = (u) => !!u && u.role === 'admin' && !u.province_ids;

/** เลขที่คำขอ <รหัสไซต์>-CHG-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ> เช่น KBI-CHG-6912-001 */
async function nextNo(c, code) {
  const bkk = new Date(Date.now() + 7 * 3600000);
  const head = `${String(code || 'HQ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'HQ'}-CHG-${String(bkk.getUTCFullYear() + 543).slice(-2)}${String(bkk.getUTCMonth() + 1).padStart(2, '0')}-`;
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [head]);
  const last = (await c.query('SELECT request_no FROM change_requests WHERE request_no LIKE $1 ORDER BY request_no DESC LIMIT 1', [`${head}%`])).rows[0];
  return `${head}${String(last ? Number(last.request_no.slice(head.length)) + 1 : 1).padStart(3, '0')}`;
}

const SELECT = `SELECT r.*, s.code AS site_code, s.name AS site_name, s.province_id, p.name AS province_name,
    e.asset_tag, e.equipment_name, e.point_code, e.pos_floor, e.pos_x_m, e.pos_y_m, t.type_code, t.type_name,
    coalesce(nullif(ru.display_name,''), ru.username) AS requested_by_name, coalesce(nullif(vu.display_name,''), vu.username) AS reviewed_by_name
  FROM change_requests r LEFT JOIN sites s ON s.id=r.site_id LEFT JOIN provinces p ON p.id=s.province_id
  LEFT JOIN equipment e ON e.equipment_id=r.equipment_id LEFT JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id
  LEFT JOIN users ru ON ru.id=r.requested_by LEFT JOIN users vu ON vu.id=r.reviewed_by`;

const toApi = (r) => ({
  requestId: r.request_id, requestNo: r.request_no, changeType: r.change_type, changeTypeName: TYPE_TH[r.change_type],
  status: r.status, siteId: r.site_id, siteCode: r.site_code, siteName: r.site_name, provinceName: r.province_name,
  equipment: r.equipment_id ? { equipmentId: r.equipment_id, assetTag: r.asset_tag, equipmentName: r.equipment_name, typeCode: r.type_code,
    typeName: r.type_name, pointCode: r.point_code, posFloor: r.pos_floor, posX: r.pos_x_m == null ? null : Number(r.pos_x_m), posY: r.pos_y_m == null ? null : Number(r.pos_y_m) } : null,
  payload: r.payload, before: r.before_data, note: r.note, requestedBy: r.requested_by, requestedByName: r.requested_by_name, requestedAt: r.requested_at,
  reviewedByName: r.reviewed_by_name, reviewedAt: r.reviewed_at, reviewNote: r.review_note, result: r.result,
});

export function createChangeRouter(h) {
  const { ok, bad, notFound, conflict, str, uuidField, uuidParam, throwIf, audit, inScope, s,
    readMaster, checkRefs, assertUniqueTag, addIdentifier, writeStatus, transition, transfer, loadEquipment, normIdentifier, eqApi, TRANSITIONS } = h;
  const r = express.Router();
  const read = requirePerm('equipment.read');
  const central = (req) => { if (!isCentralAdmin(req.user)) throw Object.assign(bad('FORBIDDEN', 'เฉพาะ Central Admin อนุมัติคำขอได้'), { status: 403 }); };

  async function siteFor(c, user, siteId) {
    const site = (await c.query('SELECT id, code, name, province_id FROM sites WHERE id=$1 AND NOT archived', [siteId])).rows[0];
    if (!site || !inScope(user, site.province_id)) throw notFound('อาคาร');
    return site;
  }
  /** สถานที่ทั้งหมดที่เชื่อมกับอาคาร (สถานที่หลักอยู่แรก) */
  async function siteLocations(c, siteId) {
    return (await c.query(`${SITE_LOCS} SELECT l.location_id, l.site_id FROM locations l WHERE l.location_id IN (SELECT location_id FROM sub)
      ORDER BY (l.site_id IS NULL), l.location_code`, [siteId])).rows;
  }
  async function locInSite(c, siteId, locationId, errors) {
    const locs = await siteLocations(c, siteId);
    if (!locs.length) { errors.push({ field: 'locationId', message: 'อาคารนี้ยังไม่ได้เชื่อมกับสถานที่ในทะเบียนครุภัณฑ์' }); return null; }
    if (!locationId) return locs[0].location_id;
    if (!locs.some((l) => l.location_id === locationId)) errors.push({ field: 'locationId', message: 'สถานที่ไม่ได้อยู่ในอาคารนี้' });
    return locationId;
  }
  /** ตำแหน่งบนผัง (บังคับครบ ชั้น/x/y) */
  function readPos(b, errors) {
    const m = readMaster({ posFloor: b.posFloor, posX: b.posX, posY: b.posY, pointCode: b.pointCode }, errors, { partial: true });
    if (m.pos_floor == null && !errors.length) errors.push({ field: 'posFloor', message: 'ต้องเลือกตำแหน่งบนผัง' });
    return { posFloor: m.pos_floor, posX: m.pos_x_m, posY: m.pos_y_m, pointCode: m.point_code ?? null };
  }
  /** ข้อมูลเครื่องใหม่ (ADD / REPLACE) */
  function readNewEquipment(b, errors, { typeOptional = false } = {}) {
    const raw = { ...b };
    if (typeOptional && !raw.equipmentTypeId) raw.equipmentTypeId = '00000000-0000-0000-0000-000000000000';
    const m = readMaster({ assetTag: raw.assetTag, equipmentName: raw.equipmentName, equipmentTypeId: raw.equipmentTypeId, serialNumber: raw.serialNumber,
      manufacturerId: raw.manufacturerId, model: raw.model }, errors, { partial: true });
    const ip = s(b.ip) ? normIdentifier(errors, 'IP', b.ip, 'ip') : null;
    return { assetTag: m.asset_tag, equipmentName: m.equipment_name, equipmentTypeId: typeOptional && !b.equipmentTypeId ? null : m.equipment_type_id,
      serialNumber: m.serial_number || null, manufacturerId: m.manufacturer_id || null, model: m.model || null, ip: ip?.value || null };
  }

  // -------------------------------------------------------------- สร้างคำขอ
  r.post('/', requirePerm('inventory.request'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const type = s(b.changeType).toUpperCase();
    if (!TYPES.includes(type)) errors.push({ field: 'changeType', message: `changeType ต้องเป็น ${TYPES.join('/')}` });
    const siteId = Number(b.siteId);
    if (!Number.isInteger(siteId)) errors.push({ field: 'siteId', message: 'ต้องระบุอาคาร' });
    const note = s(b.note).slice(0, 2000);
    throwIf(errors);
    const out = await tx(async (c) => {
      const site = await siteFor(c, req.user, siteId);
      let eq = null;
      if (type !== 'ADD') {
        const id = uuidField(errors, 'equipmentId', b.equipmentId, { required: true });
        throwIf(errors);
        eq = await loadEquipment(c, req.user, id, { lock: true });
        const locs = await siteLocations(c, site.id);
        if (!locs.some((l) => l.location_id === eq.location_id)) throw bad('NOT_IN_SITE', `${eq.asset_tag} ไม่ได้อยู่ในอาคาร ${site.code}`);
        const pend = (await c.query("SELECT request_no FROM change_requests WHERE equipment_id=$1 AND status='PENDING'", [eq.equipment_id])).rows[0];
        if (pend) throw conflict('PENDING_EXISTS', `${eq.asset_tag} มีคำขอ ${pend.request_no} รออนุมัติอยู่แล้ว`);
      }
      const p = {};
      if (type === 'MOVE') {
        Object.assign(p, readPos(b, errors));
        if (b.locationId) p.locationId = await locInSite(c, site.id, uuidField(errors, 'locationId', b.locationId), errors);
        throwIf(errors);
        if (p.posFloor === eq.pos_floor && p.posX === Number(eq.pos_x_m) && p.posY === Number(eq.pos_y_m) && (p.pointCode ?? eq.point_code) === eq.point_code
          && (!p.locationId || p.locationId === eq.location_id)) throw bad('NO_CHANGE', 'ตำแหน่งใหม่เหมือนเดิม');
      } else if (type === 'REPLACE') {
        p.newEquipment = readNewEquipment(b.newEquipment || {}, errors, { typeOptional: true });
        p.oldStatus = AFTER_REMOVE.includes(s(b.oldStatus).toUpperCase()) ? s(b.oldStatus).toUpperCase() : 'IN_STOCK';
        throwIf(errors);
        await checkRefs(c, req.user, { typeId: p.newEquipment.equipmentTypeId, manufacturerId: p.newEquipment.manufacturerId, locationId: eq.location_id }, errors);
        throwIf(errors);
        await assertUniqueTag(c, p.newEquipment.assetTag);
      } else if (type === 'ADD') {
        p.equipment = readNewEquipment(b.equipment || {}, errors);
        Object.assign(p, readPos(b, errors));
        p.locationId = await locInSite(c, site.id, uuidField(errors, 'locationId', b.locationId), errors);
        throwIf(errors);
        await checkRefs(c, req.user, { typeId: p.equipment.equipmentTypeId, manufacturerId: p.equipment.manufacturerId, locationId: p.locationId }, errors);
        throwIf(errors);
        await assertUniqueTag(c, p.equipment.assetTag);
      } else if (type === 'REMOVE') {
        p.targetStatus = AFTER_REMOVE.includes(s(b.targetStatus).toUpperCase()) ? s(b.targetStatus).toUpperCase() : 'IN_STOCK';
      }
      if (!note && type !== 'MOVE') errors.push({ field: 'note', message: 'กรุณาระบุเหตุผล' });
      throwIf(errors);
      const before = eq ? { assetTag: eq.asset_tag, equipmentName: eq.equipment_name, pointCode: eq.point_code, posFloor: eq.pos_floor,
        posX: eq.pos_x_m == null ? null : Number(eq.pos_x_m), posY: eq.pos_y_m == null ? null : Number(eq.pos_y_m),
        locationId: eq.location_id, lifecycle: eq.lifecycle_status, rowVersion: eq.row_version } : null;
      const no = await nextNo(c, site.code);
      const row = (await c.query(`INSERT INTO change_requests (request_no, site_id, change_type, equipment_id, payload, before_data, note, requested_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING request_id`, [no, site.id, type, eq?.equipment_id ?? null, p, before, note, req.user.id])).rows[0];
      await audit(c, req, { action: 'CHANGE_REQUEST', entity: 'ChangeRequest', recordId: row.request_id, target: no, after: { type, payload: p },
        detail: { site: site.code, assetTag: eq?.asset_tag || p.equipment?.assetTag, note } });
      return (await c.query(`${SELECT} WHERE r.request_id=$1`, [row.request_id])).rows[0];
    });
    ok(req, res, toApi(out), 201);
  });

  // -------------------------------------------------------------- รายการ
  r.get('/', read, async (req, res) => {
    const params = [];
    const where = [];
    if (req.user.province_ids) { params.push(req.user.province_ids); where.push(`s.province_id = ANY($${params.length}::int[])`); }
    const st = s(req.query.status).toUpperCase();
    if (['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(st)) { params.push(st); where.push(`r.status=$${params.length}`); }
    if (req.query.siteId) { params.push(Number(req.query.siteId) || 0); where.push(`r.site_id=$${params.length}`); }
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const rows = (await q(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (r.status='PENDING') DESC, r.requested_at DESC LIMIT ${limit}`, params)).rows;
    const pending = (await q(`SELECT count(*)::int n FROM change_requests r JOIN sites s ON s.id=r.site_id WHERE r.status='PENDING'
      ${req.user.province_ids ? 'AND s.province_id = ANY($1::int[])' : ''}`, req.user.province_ids ? [req.user.province_ids] : [])).rows[0].n;
    ok(req, res, rows.map(toApi), 200, { pending, canApprove: isCentralAdmin(req.user), canRequest: hasPerm(req.user, 'inventory.request') });
  });
  async function loadReq(c, req, { lock = false } = {}) {
    const id = uuidParam(req.params.id, 'คำขอ');
    if (lock) await c.query('SELECT 1 FROM change_requests WHERE request_id=$1 FOR UPDATE', [id]);
    const row = (await c.query(`${SELECT} WHERE r.request_id=$1`, [id])).rows[0];
    if (!row || !inScope(req.user, row.province_id)) throw notFound('คำขอ');
    return row;
  }
  r.get('/:id', read, async (req, res) => ok(req, res, toApi(await loadReq({ query: q }, req))));

  // -------------------------------------------------------------- ยกเลิก / ไม่อนุมัติ
  r.post('/:id/cancel', requirePerm('inventory.request'), async (req, res) => {
    const out = await tx(async (c) => {
      const x = await loadReq(c, req, { lock: true });
      if (x.status !== 'PENDING') throw conflict('NOT_PENDING', `คำขอ ${x.request_no} ไม่ได้อยู่ในสถานะรออนุมัติ`);
      if (x.requested_by !== req.user.id && !isCentralAdmin(req.user)) throw Object.assign(bad('FORBIDDEN', 'ยกเลิกได้เฉพาะผู้ส่งคำขอ'), { status: 403 });
      await c.query("UPDATE change_requests SET status='CANCELLED', reviewed_by=$2, reviewed_at=now() WHERE request_id=$1", [x.request_id, req.user.id]);
      await audit(c, req, { action: 'CHANGE_CANCEL', entity: 'ChangeRequest', recordId: x.request_id, target: x.request_no });
      return loadReq(c, req);
    });
    ok(req, res, toApi(out));
  });
  r.post('/:id/reject', async (req, res) => {
    central(req);
    const note = s(req.body?.note).slice(0, 2000);
    if (!note) throw bad('VALIDATION_ERROR', 'กรุณาระบุเหตุผลที่ไม่อนุมัติ');
    const out = await tx(async (c) => {
      const x = await loadReq(c, req, { lock: true });
      if (x.status !== 'PENDING') throw conflict('NOT_PENDING', `คำขอ ${x.request_no} ไม่ได้อยู่ในสถานะรออนุมัติ`);
      await c.query("UPDATE change_requests SET status='REJECTED', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE request_id=$1", [x.request_id, req.user.id, note]);
      await audit(c, req, { action: 'CHANGE_REJECT', entity: 'ChangeRequest', recordId: x.request_id, target: x.request_no, detail: { note } });
      return loadReq(c, req);
    });
    ok(req, res, toApi(out));
  });

  // -------------------------------------------------------------- อนุมัติ = ปรับทะเบียนและตำแหน่งบนผัง
  async function createEquipment(c, req, n, { locationId, orgId, pos }) {
    await assertUniqueTag(c, n.assetTag);
    const id = (await c.query(`INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model, description,
        criticality, lifecycle_status, currency_code, location_id, owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
      VALUES ($1,$2,$3,$4,$5,$6,'',$7,'DEPLOYED','THB',$8,$9,$10,$10,$11,$12,$13,$14) RETURNING equipment_id`,
    [n.assetTag, n.serialNumber, n.equipmentName, n.equipmentTypeId, n.manufacturerId, n.model, n.criticality || 'MEDIUM', locationId, orgId, req.user.id,
      pos.pointCode, pos.posFloor, pos.posX, pos.posY])).rows[0].equipment_id;
    await writeStatus(c, req, { equipment_id: id, lifecycle_status: null }, 'LIFECYCLE', 'DEPLOYED', { reason: 'ติดตั้งตามคำขอจากหน้างาน' });
    if (orgId) {
      await c.query(`INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, location_id, reason, created_by)
        VALUES ($1,$2,$3,'ติดตั้งตามคำขอจากหน้างาน',$4)`, [id, orgId, locationId, req.user.id]);
    }
    if (n.ip) await addIdentifier(c, id, { type: 'IP', value: n.ip }, true);
    const created = await loadEquipment(c, req.user, id);
    await audit(c, req, { action: 'CREATE', entity: 'Equipment', recordId: id, target: n.assetTag, after: eqApi(created) });
    return created;
  }
  async function setPos(c, req, eq, pos, reason) {
    await c.query(`UPDATE equipment SET point_code=$2, pos_floor=$3, pos_x_m=$4, pos_y_m=$5, row_version=row_version+1, updated_at=now(), updated_by=$6
      WHERE equipment_id=$1`, [eq.equipment_id, pos.pointCode, pos.posFloor, pos.posX, pos.posY, req.user.id]);
    await audit(c, req, { action: 'POSITION_CHANGE', entity: 'Equipment', recordId: eq.equipment_id, target: eq.asset_tag,
      before: { point_code: eq.point_code, pos_floor: eq.pos_floor, pos_x_m: eq.pos_x_m == null ? null : Number(eq.pos_x_m), pos_y_m: eq.pos_y_m == null ? null : Number(eq.pos_y_m) },
      after: { point_code: pos.pointCode, pos_floor: pos.posFloor, pos_x_m: pos.posX, pos_y_m: pos.posY }, detail: { reason } });
  }
  async function moveLocation(c, req, eq, locationId, reason) {
    if (!locationId || locationId === eq.location_id) return;
    if (eq.owner_org_unit_id) return transfer(c, req, eq, { locationId, reason });
    await c.query('UPDATE equipment SET location_id=$2, row_version=row_version+1, updated_at=now(), updated_by=$3 WHERE equipment_id=$1', [eq.equipment_id, locationId, req.user.id]);
    await audit(c, req, { action: 'TRANSFER', entity: 'Equipment', recordId: eq.equipment_id, target: eq.asset_tag,
      before: { location_id: eq.location_id }, after: { location_id: locationId }, detail: { reason } });
  }
  async function takeOut(c, req, eq, target, reason) {
    const fresh = await loadEquipment(c, req.user, eq.equipment_id);
    await setPos(c, req, fresh, { pointCode: null, posFloor: null, posX: null, posY: null }, reason);
    const now = await loadEquipment(c, req.user, eq.equipment_id);
    if (now.lifecycle_status !== target && (TRANSITIONS[now.lifecycle_status] || []).includes(target)) {
      await transition(c, req, now, target, { reason, effectiveAt: null });
      return target;
    }
    return now.lifecycle_status;
  }

  r.post('/:id/approve', async (req, res) => {
    central(req);
    const note = s(req.body?.note).slice(0, 2000);
    const out = await tx(async (c) => {
      const x = await loadReq(c, req, { lock: true });
      if (x.status !== 'PENDING') throw conflict('NOT_PENDING', `คำขอ ${x.request_no} ไม่ได้อยู่ในสถานะรออนุมัติ`);
      const p = x.payload;
      const reason = `${TYPE_TH[x.change_type]}ตามคำขอ ${x.request_no}${x.note ? ` · ${x.note}` : ''}`.slice(0, 500);
      const result = {};
      const eq = x.equipment_id ? await loadEquipment(c, req.user, x.equipment_id, { lock: true }) : null;
      if (eq && x.before_data?.rowVersion != null && eq.row_version !== x.before_data.rowVersion) result.warning = 'ข้อมูลอุปกรณ์ถูกแก้ไขหลังส่งคำขอ';
      if (x.change_type === 'MOVE') {
        await moveLocation(c, req, eq, p.locationId, reason);
        // ไม่ระบุรหัสจุดใหม่: คงรหัสเดิมถ้าจุดเดิมมีอุปกรณ์นี้ตัวเดียว ไม่เช่นนั้นแยกออกเป็นจุดใหม่ (ไม่มีรหัส)
        let code = p.pointCode;
        if (!code && eq.point_code) {
          const shared = (await c.query(`SELECT count(*)::int n FROM equipment WHERE point_code=$1 AND pos_floor=$2 AND equipment_id<>$3 AND location_id=ANY($4::uuid[])`,
            [eq.point_code, eq.pos_floor, eq.equipment_id, (await siteLocations(c, x.site_id)).map((l) => l.location_id)])).rows[0].n;
          code = shared ? null : eq.point_code;
        }
        await setPos(c, req, await loadEquipment(c, req.user, eq.equipment_id), { pointCode: code || null, posFloor: p.posFloor, posX: p.posX, posY: p.posY }, reason);
        result.moved = eq.asset_tag;
      } else if (x.change_type === 'REMOVE') {
        result.removed = eq.asset_tag;
        result.status = await takeOut(c, req, eq, p.targetStatus || 'IN_STOCK', reason);
      } else if (x.change_type === 'REPLACE') {
        const n = { ...p.newEquipment, equipmentTypeId: p.newEquipment.equipmentTypeId || eq.equipment_type_id, criticality: eq.criticality };
        const pos = { pointCode: eq.point_code, posFloor: eq.pos_floor, posX: eq.pos_x_m == null ? null : Number(eq.pos_x_m), posY: eq.pos_y_m == null ? null : Number(eq.pos_y_m) };
        // ย้าย IP จากเครื่องเดิมไปเครื่องใหม่ (ถ้าไม่ได้ระบุ IP ใหม่)
        const oldIp = (await c.query("SELECT identifier_value FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type='IP' ORDER BY is_primary DESC LIMIT 1", [eq.equipment_id])).rows[0]?.identifier_value;
        if (!n.ip) n.ip = oldIp || null;
        if (n.ip && n.ip === oldIp) await c.query("DELETE FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type='IP' AND identifier_value=$2", [eq.equipment_id, oldIp]);
        result.status = await takeOut(c, req, eq, p.oldStatus || 'IN_STOCK', reason);
        const created = await createEquipment(c, req, n, { locationId: eq.location_id, orgId: eq.owner_org_unit_id, pos });
        result.replaced = eq.asset_tag; result.newEquipmentId = created.equipment_id; result.newAssetTag = created.asset_tag;
      } else if (x.change_type === 'ADD') {
        const loc = (await siteLocations(c, x.site_id)).some((l) => l.location_id === p.locationId) ? p.locationId : null;
        if (!loc) throw bad('LOCATION_REQUIRED', 'สถานที่ของคำขอไม่อยู่ในอาคารแล้ว');
        const created = await createEquipment(c, req, p.equipment, { locationId: loc, orgId: null, pos: p });
        result.added = created.asset_tag; result.newEquipmentId = created.equipment_id;
      }
      await c.query("UPDATE change_requests SET status='APPROVED', reviewed_by=$2, reviewed_at=now(), review_note=$3, result=$4 WHERE request_id=$1",
        [x.request_id, req.user.id, note, result]);
      await audit(c, req, { action: 'CHANGE_APPROVE', entity: 'ChangeRequest', recordId: x.request_id, target: x.request_no, detail: { note, result } });
      return loadReq(c, req);
    });
    ok(req, res, toApi(out));
  });
  return r;
}
