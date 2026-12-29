// พอร์ทัลผู้ใช้เครื่อง (me.html): เจ้าหน้าที่ที่เป็นผู้ถือครองเครื่องในทะเบียน License
//   เข้าด้วยรหัสพนักงาน + OTP ทาง SMS หรือรหัสเข้าใช้ที่ Central Admin ออกให้ (ไม่มีรหัสผ่าน) · ดูเครื่องและ License ของตัวเอง · แจ้งปัญหาไม่ต้องสแกน · ติดตามเรื่องที่แจ้ง
// สาธารณะ (/public/staff):  GET status · POST register · POST otp · POST verify · GET me · POST tickets · POST logout
// ผู้ดูแล (/staff, Central Admin): GET รายชื่อ · POST import (Excel) · PATCH :id · POST :id/access-code · POST :id/approve · POST :id/reject
// ลงทะเบียนด้วยตนเอง: เจ้าหน้าที่ส่งคำขอ → Central Admin ตรวจตัวตนแล้วอนุมัติ (พร้อมออกรหัสเข้าใช้) จึงจะเห็นเครื่องและ License ในชื่อตัวเองได้
// จับคู่เจ้าหน้าที่กับเครื่อง: ชื่อในทะเบียน License ตรงกับชื่อในรายชื่อ (ตัดคำนำหน้า/ช่องว่าง) หรือเบอร์มือถือตรงกัน
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q, tx } from './db.js';
import { config } from './config.js';
import { isCentralAdmin } from './changes.js';
import { sendSms, smsProvider } from './sms.js';
import { TICKET_STATUS, CHANNEL_TH, token, nextNo, limiter, tryTriage, notifyNewTicket, simpleFlow } from './tickets.js';
import { TICKET_CATEGORIES, TICKET_PRIORITY } from './ai.js';

const COOKIE = 'sats_staff';
const REG_MSG = 'ส่งคำขอลงทะเบียนแล้ว Central Admin จะตรวจสอบข้อมูลและติดต่อกลับพร้อมรหัสเข้าใช้ทางเบอร์มือถือที่ให้ไว้ (ถ้าเคยลงทะเบียนไว้แล้ว เข้าสู่ระบบได้ตามปกติ)';
const SESSION_HOURS = 8;
const OTP_MINUTES = 5;
const ACCESS_HOURS = 24; // อายุรหัสเข้าใช้ที่ Central Admin ออกให้
const ACCESS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ตัดตัวที่สับสนง่าย (0/O, 1/I)
/** รหัสเข้าใช้ 8 ตัว เช่น K7QM-4XPA */
const accessCode = () => Array.from({ length: 8 }, () => ACCESS_ALPHABET[crypto.randomInt(0, ACCESS_ALPHABET.length)]).join('');
const normAccess = (v) => s(v).toUpperCase().replace(/[\s-]/g, '');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const s = (v) => (v === undefined || v === null ? '' : String(v).trim());
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[A-Za-z0-9._\-/]{2,30}$/;
/** เบอร์มือถือไทย → 0XXXXXXXXX (รับ +66 / 66 / มีขีด/ช่องว่าง) */
export const normPhone = (v) => {
  let d = s(v).replace(/\D/g, '');
  if (d.startsWith('66') && d.length === 11) d = `0${d.slice(2)}`;
  return /^0[689]\d{8}$/.test(d) ? d : null;
};
const readCookie = (req) => {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
};

/** เครื่องและ License ของเจ้าหน้าที่คนนี้ */
async function holdings(staff) {
  const lic = (await q(`SELECT sl.license_id, sl.vendor, sl.product_name, sl.category, sl.installed_on, sl.expires_on, sl.status, sl.equipment_id,
      e.asset_tag, e.equipment_name, e.operational_status, ty.type_name, l.location_name, p.name AS province_name
    FROM software_licenses sl
    LEFT JOIN equipment e ON e.equipment_id=sl.equipment_id
    LEFT JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
    LEFT JOIN locations l ON l.location_id=e.location_id LEFT JOIN provinces p ON p.id=l.province_id
    WHERE sl.status <> 'REMOVED' AND (
      (sl.user_name <> '' AND sats_norm_name(sl.user_name) = sats_norm_name($1))
      OR (length(regexp_replace(sl.phone, '\\D', '', 'g')) = 10 AND regexp_replace(sl.phone, '\\D', '', 'g') = $2))
    ORDER BY e.asset_tag NULLS LAST, sl.product_name LIMIT 300`, [staff.full_name, staff.phone])).rows;
  const devices = new Map();
  for (const r of lic) {
    if (r.equipment_id && !devices.has(r.equipment_id)) {
      devices.set(r.equipment_id, { equipmentId: r.equipment_id, assetTag: r.asset_tag, equipmentName: r.equipment_name, typeName: r.type_name,
        locationName: r.location_name, provinceName: r.province_name, operationalStatus: r.operational_status });
    }
  }
  const today = new Date().toISOString().slice(0, 10);
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d || null);
  return {
    devices: [...devices.values()],
    licenses: lic.map((r) => {
      const exp = day(r.expires_on);
      return { vendor: r.vendor, productName: r.product_name, category: r.category, assetTag: r.asset_tag, installedOn: day(r.installed_on), expiresOn: exp,
        expiry: !exp ? 'NONE' : exp < today ? 'EXPIRED' : exp <= in30 ? 'SOON' : 'OK' };
    }),
  };
}

export function createPublicStaffRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  const ipOtp = limiter(5, 15 * 60000), staffOtp = limiter(3, 15 * 60000), ipVerify = limiter(20, 15 * 60000), staffTicket = limiter(10, 60 * 60000);
  const ipReg = limiter(5, 60 * 60000); // ลงทะเบียนได้ 5 ครั้งต่อชั่วโมงต่อ IP
  r.use((req, res, next) => { req.requestId = crypto.randomUUID(); res.set('Cache-Control', 'no-store'); next(); });

  const auth = async (req, _res, next) => {
    try {
      const t = readCookie(req);
      if (t) {
        req.staff = (await q(`SELECT d.* FROM staff_sessions ss JOIN staff_directory d ON d.staff_id=ss.staff_id
          WHERE ss.token_hash=$1 AND ss.expires_at > now() AND d.active`, [sha(t)])).rows[0] || null;
      }
      if (!req.staff) return next(new ApiError(401, 'UNAUTHENTICATED', 'กรุณาเข้าสู่ระบบด้วยรหัสพนักงานและ OTP'));
      return next();
    } catch (e) { return next(e); }
  };
  // บันทึก Audit ในนามเจ้าหน้าที่ (ไม่ใช่ผู้ใช้ระบบ)
  const staffReq = (req) => ({ ...req, ip: req.ip, requestId: req.requestId, user: { id: null, username: req.staff ? `staff:${req.staff.employee_code}` : 'staff' } });

  // เปิดเสมอ: ถ้ายังไม่มี SMS ใช้รหัสเข้าใช้ที่ Central Admin ออกให้
  r.get('/status', async (req, res) => ok(req, res, { enabled: true, sms: !!smsProvider(), accessCode: true, registration: true,
    provinces: (await q('SELECT id, name FROM provinces ORDER BY sort_order, name')).rows }));

  /** ลงทะเบียนด้วยตนเอง: บันทึกเป็นคำขอรออนุมัติ · ตอบข้อความเดียวกันทุกกรณี (ไม่บอกว่ารหัสนี้มีในระบบหรือไม่) */
  r.post('/register', async (req, res) => {
    const b = req.body || {};
    if (s(b.website)) return ok(req, res, { submitted: true, message: REG_MSG }, 201); // กับดักบอท
    const code = s(b.employeeCode), name = s(b.fullName).replace(/\s+/g, ' '), phone = normPhone(b.phone), unit = s(b.unit), position = s(b.position);
    const errors = [];
    if (!CODE_RE.test(code)) errors.push('รหัสพนักงาน 2–30 ตัว (ตัวอักษร ตัวเลข . _ - /)');
    if (name.length < 4 || name.length > 200 || !/\s/.test(name)) errors.push('กรอกชื่อและนามสกุล');
    if (!phone) errors.push('เบอร์มือถือ 10 หลัก เช่น 0812345678');
    if (unit.length < 2 || unit.length > 200) errors.push('กรอกหน่วยงาน/สังกัด');
    if (position.length > 150) errors.push('ตำแหน่งยาวเกิน 150 ตัวอักษร');
    const prov = Number.isInteger(Number(b.provinceId)) ? (await q('SELECT id FROM provinces WHERE id=$1', [Number(b.provinceId)])).rows[0] : null;
    if (!prov) errors.push('เลือกจังหวัด');
    if (b.consent !== true) errors.push('ยืนยันว่าข้อมูลเป็นความจริงและยินยอมให้ใช้ติดต่อเรื่องแจ้งซ่อม');
    if (errors.length) throw new ApiError(422, 'VALIDATION_ERROR', errors.join(' · '), errors.map((m) => ({ message: m })));
    if (!ipReg(req.ip)) throw new ApiError(429, 'RATE_LIMIT', 'ส่งคำขอถี่เกินไป กรุณาลองใหม่ภายหลัง');
    await tx(async (c) => {
      const cur = (await c.query('SELECT staff_id, reg_status FROM staff_directory WHERE lower(employee_code)=lower($1) FOR UPDATE', [code])).rows[0];
      let id = cur?.staff_id;
      if (!cur) {
        id = (await c.query(`INSERT INTO staff_directory (employee_code, full_name, phone, unit, province_id, active, reg_status, reg_source, reg_position, registered_at)
          VALUES ($1,$2,$3,$4,$5,false,'PENDING','SELF',$6,now()) RETURNING staff_id`, [code, name.slice(0, 200), phone, unit.slice(0, 200), prov.id, position])).rows[0].staff_id;
      } else if (cur.reg_status === 'REJECTED') {
        // เคยไม่อนุมัติ: ส่งคำขอใหม่ได้
        await c.query(`UPDATE staff_directory SET full_name=$2, phone=$3, unit=$4, province_id=$5, reg_position=$6, reg_status='PENDING', reg_note='', active=false,
          registered_at=now(), updated_at=now() WHERE staff_id=$1`, [id, name.slice(0, 200), phone, unit.slice(0, 200), prov.id, position]);
      } else return; // มีอยู่แล้ว (อนุมัติแล้ว/รออนุมัติ): ไม่เปลี่ยนข้อมูล
      await audit(c, { ...req, ip: req.ip, requestId: req.requestId, user: { id: null, username: `staff:${code}` } }, { action: 'REGISTER', entity: 'StaffPortal', recordId: id, target: code, detail: { provinceId: prov.id } });
    });
    ok(req, res, { submitted: true, message: REG_MSG }, 201);
  });

  r.post('/otp', async (req, res) => {
    if (!smsProvider()) throw new ApiError(503, 'SMS_NOT_CONFIGURED', 'ยังไม่เปิดใช้การเข้าระบบด้วย OTP ติดต่อผู้ดูแลระบบ');
    const code = s(req.body?.employeeCode);
    if (!CODE_RE.test(code)) throw new ApiError(422, 'VALIDATION_ERROR', 'กรอกรหัสพนักงานให้ถูกต้อง');
    if (!ipOtp(req.ip)) throw new ApiError(429, 'RATE_LIMIT', 'ขอ OTP ถี่เกินไป กรุณารอ 15 นาที');
    const generic = { sent: true, message: `ถ้ารหัสพนักงานถูกต้อง ระบบส่ง OTP ไปยังเบอร์มือถือที่ลงทะเบียนไว้แล้ว รหัสใช้ได้ ${OTP_MINUTES} นาที` };
    const st = (await q('SELECT * FROM staff_directory WHERE lower(employee_code)=lower($1) AND active', [code])).rows[0];
    if (!st || !staffOtp(st.staff_id)) return ok(req, res, generic); // ไม่บอกว่ารหัสนี้มีอยู่หรือไม่
    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await q("UPDATE staff_otps SET used=true WHERE staff_id=$1 AND NOT used AND kind='SMS'", [st.staff_id]);
    await q(`INSERT INTO staff_otps (staff_id, code_hash, expires_at) VALUES ($1,$2, now() + interval '${OTP_MINUTES} minutes')`, [st.staff_id, sha(`${st.staff_id}:${otp}`)]);
    try { await sendSms(st.phone, `SATS กรมธนารักษ์ รหัส OTP ${otp} (ใช้ได้ ${OTP_MINUTES} นาที) ห้ามบอกรหัสนี้กับผู้อื่น`); } catch (e) {
      console.warn(`ส่ง OTP ไม่สำเร็จ: ${e.message}`);
      throw new ApiError(502, 'SMS_FAILED', 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่ภายหลัง');
    }
    return ok(req, res, generic);
  });

  r.post('/verify', async (req, res) => {
    const pend = (await q('SELECT reg_status FROM staff_directory WHERE lower(employee_code)=lower($1)', [s(req.body?.employeeCode)])).rows[0];
    if (pend?.reg_status === 'PENDING') throw new ApiError(403, 'REGISTRATION_PENDING', 'คำขอลงทะเบียนของคุณรอ Central Admin อนุมัติ เมื่ออนุมัติแล้วจะได้รับรหัสเข้าใช้');
    if (!ipVerify(req.ip)) throw new ApiError(429, 'RATE_LIMIT', 'ลองรหัสถี่เกินไป กรุณารอ 15 นาที');
    const code = s(req.body?.employeeCode), raw = s(req.body?.otp);
    // OTP ทาง SMS = ตัวเลข 6 หลัก · รหัสจาก Central Admin = ตัวอักษร/ตัวเลข 8 ตัว
    const kind = /^\d{6}$/.test(raw) ? 'SMS' : /^[A-Z0-9]{8}$/.test(normAccess(raw)) ? 'ADMIN' : null;
    const otp = kind === 'ADMIN' ? normAccess(raw) : raw;
    const bad = new ApiError(401, 'OTP_INVALID', kind === 'ADMIN' ? 'รหัสเข้าใช้ไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่จาก Central Admin' : 'รหัส OTP ไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่ได้');
    if (!CODE_RE.test(code) || !kind) throw bad;
    const st = (await q('SELECT * FROM staff_directory WHERE lower(employee_code)=lower($1) AND active', [code])).rows[0];
    if (!st) throw bad;
    const row = (await q(`SELECT * FROM staff_otps WHERE staff_id=$1 AND kind=$2 AND NOT used AND expires_at > now() ORDER BY created_at DESC LIMIT 1`, [st.staff_id, kind])).rows[0];
    if (!row || row.attempts >= 5) throw bad;
    const a = Buffer.from(row.code_hash), b = Buffer.from(sha(`${st.staff_id}:${otp}`));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      await q('UPDATE staff_otps SET attempts=attempts+1 WHERE otp_id=$1', [row.otp_id]);
      throw bad;
    }
    const t = token(32);
    await tx(async (c) => {
      await c.query('UPDATE staff_otps SET used=true WHERE otp_id=$1', [row.otp_id]);
      await c.query(`INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES ($1,$2, now() + interval '${SESSION_HOURS} hours')`, [sha(t), st.staff_id]);
      await c.query('UPDATE staff_directory SET last_login_at=now() WHERE staff_id=$1', [st.staff_id]);
      await c.query('DELETE FROM staff_sessions WHERE expires_at < now()');
      req.staff = st;
      await audit(c, staffReq(req), { action: 'LOGIN', entity: 'StaffPortal', recordId: st.staff_id, target: st.employee_code, detail: { method: kind === 'ADMIN' ? 'ACCESS_CODE' : 'SMS_OTP' } });
    });
    res.cookie(COOKIE, t, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: SESSION_HOURS * 3600000, path: '/' });
    ok(req, res, { fullName: st.full_name });
  });

  r.post('/logout', async (req, res) => {
    const t = readCookie(req);
    if (t) await q('DELETE FROM staff_sessions WHERE token_hash=$1', [sha(t)]);
    res.clearCookie(COOKIE, { path: '/' });
    ok(req, res, { loggedOut: true });
  });

  r.get('/me', auth, async (req, res) => {
    const st = req.staff;
    const h = await holdings(st);
    const tickets = (await q(`SELECT t.*, e.asset_tag
      FROM service_tickets t LEFT JOIN equipment e ON e.equipment_id=t.equipment_id WHERE t.staff_id=$1 ORDER BY t.created_at DESC LIMIT 30`, [st.staff_id])).rows;
    const open = new Map();
    if (h.devices.length) {
      for (const x of (await q(`SELECT equipment_id, count(*)::int n FROM service_tickets WHERE equipment_id = ANY($1::uuid[])
          AND status IN ('NEW','ASSIGNED','IN_PROGRESS','WAITING') GROUP BY 1`, [h.devices.map((d) => d.equipmentId)])).rows) open.set(x.equipment_id, x.n);
    }
    ok(req, res, {
      profile: { employeeCode: st.employee_code, fullName: st.full_name, unit: st.unit, phoneHint: `•••••••${st.phone.slice(-3)}` },
      devices: h.devices.map((d) => ({ ...d, openTickets: open.get(d.equipmentId) || 0 })),
      licenses: h.licenses,
      tickets: tickets.map((t) => ({ ticketNo: t.ticket_no, statusToken: t.public_token, status: t.status, statusName: TICKET_STATUS[t.status],
        categoryName: TICKET_CATEGORIES[t.category], symptom: t.symptom, resolution: ['RESOLVED', 'CLOSED'].includes(t.status) ? t.resolution : '',
        assetTag: t.asset_tag || t.asset_tag_text, createdAt: t.created_at, resolvedAt: t.resolved_at, flow: simpleFlow(t) })),
      categories: TICKET_CATEGORIES,
    });
  });

  r.post('/tickets', auth, async (req, res) => {
    const st = req.staff, b = req.body || {};
    if (!staffTicket(st.staff_id)) throw new ApiError(429, 'RATE_LIMIT', 'แจ้งถี่เกินไป กรุณารอสักครู่ หรือโทรแจ้งผู้ดูแลระบบ');
    const symptom = s(b.symptom);
    if (symptom.length < 3 || symptom.length > 2000) throw new ApiError(422, 'VALIDATION_ERROR', 'อธิบายอาการ 3–2000 ตัวอักษร');
    const phone = s(b.contactPhone).slice(0, 40) || st.phone;
    if (!/^[0-9+\-\s#()ต่อ.]{0,40}$/.test(phone)) throw new ApiError(422, 'VALIDATION_ERROR', 'เบอร์ติดต่อไม่ถูกรูปแบบ');
    let e = null;
    if (b.equipmentId) {
      if (!UUID_RE.test(s(b.equipmentId))) throw new ApiError(422, 'VALIDATION_ERROR', 'เลือกเครื่องไม่ถูกต้อง');
      const mine = (await holdings(st)).devices.find((d) => d.equipmentId === s(b.equipmentId).toLowerCase());
      if (!mine) throw new ApiError(422, 'VALIDATION_ERROR', 'แจ้งได้เฉพาะเครื่องที่ลงทะเบียนเป็นของคุณ ถ้าเป็นเครื่องอื่นให้สแกน QR ที่เครื่อง');
      e = (await q(`SELECT e.equipment_id, e.asset_tag, e.equipment_name, ty.type_name, l.location_name, l.province_id, p.name AS province_name
        FROM equipment e JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
        LEFT JOIN provinces p ON p.id=l.province_id WHERE e.equipment_id=$1`, [mine.equipmentId])).rows[0];
    }
    const category = TICKET_CATEGORIES[b.category] ? b.category : null;
    const ai = await tryTriage({ symptom, typeName: e?.type_name, assetTag: e?.asset_tag });
    const row = await tx(async (c) => {
      const no = await nextNo(c);
      const t = (await c.query(`INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
          reporter_unit, category, priority, symptom, ai_suggestion, staff_id) VALUES ($1,$2,$3,$4,$5,'WEB',$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [no, token(18), e?.equipment_id || null, e ? e.asset_tag : s(b.assetTagText).slice(0, 60), e?.province_id ?? st.province_id ?? null,
        st.full_name, phone, st.unit, category || ai?.category || 'OTHER', ai?.priority || 'MEDIUM', symptom,
        ai ? { category: ai.category, priority: ai.priority, summary: ai.summary, tips: ai.tips, model: ai.model, at: new Date() } : null, st.staff_id])).rows[0];
      await c.query(`INSERT INTO service_ticket_notes (ticket_id, kind, note) VALUES ($1,'STATUS',$2)`, [t.ticket_id, `แจ้งผ่าน${CHANNEL_TH.WEB}โดยผู้ใช้เครื่อง`]);
      await audit(c, staffReq(req), { action: 'CREATE', entity: 'ServiceTicket', recordId: t.ticket_id, target: `${no}${e ? ` · ${e.asset_tag}` : ''}`, detail: { channel: 'WEB', staff: st.employee_code } });
      if (ai) await audit(c, staffReq(req), { action: 'AI_SUGGEST', entity: 'AI', target: `วิเคราะห์ใบแจ้งปัญหาเครื่อง · ${no}`, detail: { feature: 'ticket_triage', model: ai.model, ms: ai.ms } });
      return t;
    });
    notifyNewTicket(req, row, e);
    ok(req, res, { ticketNo: row.ticket_no, statusToken: row.public_token, statusName: TICKET_STATUS[row.status], categoryName: TICKET_CATEGORIES[row.category],
      priorityName: TICKET_PRIORITY[row.priority], tips: ai?.tips || [] }, 201);
  });
  return r;
}

// ------------------------------------------------------------------ ผู้ดูแล: รายชื่อเจ้าหน้าที่สำหรับพอร์ทัล
const HEAD = [
  ['employee_code', /รหัส\s*(พนักงาน|เจ้าหน้าที่|ประจำตัว)|employee|emp.?code|staff.?id/i],
  ['full_name', /ชื่อ|name/i],
  ['phone', /มือถือ|โทรศัพท์|เบอร์|phone|mobile/i],
  ['unit', /หน่วยงาน|ฝ่าย|สังกัด|unit|department/i],
  ['province', /จังหวัด|province/i],
];
export function createStaffAdminRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes, files: 1 } });
  r.use((req, _res, next) => (isCentralAdmin(req.user) ? next() : next(new ApiError(403, 'FORBIDDEN', 'รายชื่อเจ้าหน้าที่สำหรับพอร์ทัลจัดการได้เฉพาะ Central Admin'))));

  r.get('/', async (req, res) => {
    const term = s(req.query.q).slice(0, 80);
    const params = [];
    const conds = [];
    if (term) { params.push(`%${term}%`); conds.push(`(d.employee_code ILIKE $${params.length} OR d.full_name ILIKE $${params.length} OR d.unit ILIKE $${params.length})`); }
    const rs = s(req.query.reg).toUpperCase();
    if (['PENDING', 'APPROVED', 'REJECTED'].includes(rs)) { params.push(rs); conds.push(`d.reg_status=$${params.length}`); }
    const where = conds.join(' AND ') || 'true';
    const rows = (await q(`SELECT d.*, p.name AS province_name,
        (SELECT count(DISTINCT sl.equipment_id) FROM software_licenses sl WHERE sl.status <> 'REMOVED' AND sl.equipment_id IS NOT NULL AND (
          (sl.user_name <> '' AND sats_norm_name(sl.user_name)=sats_norm_name(d.full_name))
          OR regexp_replace(sl.phone, '\\D', '', 'g') = d.phone))::int AS devices,
        (SELECT max(o.expires_at) FROM staff_otps o WHERE o.staff_id=d.staff_id AND o.kind='ADMIN' AND NOT o.used AND o.expires_at > now()) AS code_until
      FROM staff_directory d LEFT JOIN provinces p ON p.id=d.province_id WHERE ${where}
      ORDER BY (d.reg_status='PENDING') DESC, CASE WHEN d.reg_status='PENDING' THEN d.registered_at END, d.full_name LIMIT 500`, params)).rows;
    const pending = (await q("SELECT count(*)::int n FROM staff_directory WHERE reg_status='PENDING'")).rows[0].n;
    ok(req, res, rows.map((d) => ({ staffId: d.staff_id, employeeCode: d.employee_code, fullName: d.full_name, phone: d.phone, unit: d.unit,
      provinceName: d.province_name, active: d.active, lastLoginAt: d.last_login_at, devices: d.devices, accessCodeUntil: d.code_until,
      regStatus: d.reg_status, regSource: d.reg_source, position: d.reg_position, regNote: d.reg_note, registeredAt: d.registered_at, reviewedBy: d.reviewed_by, reviewedAt: d.reviewed_at })),
    200, { smsEnabled: !!smsProvider(), count: rows.length, pending });
  });

  /** อนุมัติคำขอลงทะเบียน: เปิดใช้บัญชี และออกรหัสเข้าใช้ให้ทันที (แจ้งเจ้าหน้าที่ทางโทรศัพท์) */
  r.post('/:id/approve', async (req, res) => {
    if (!UUID_RE.test(String(req.params.id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบคำขอ');
    const out = await tx(async (c) => {
      const st = (await c.query('SELECT * FROM staff_directory WHERE staff_id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!st) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบคำขอ');
      if (st.reg_status !== 'PENDING') throw new ApiError(409, 'NOT_PENDING', 'คำขอนี้ไม่ได้รออนุมัติ');
      await c.query(`UPDATE staff_directory SET reg_status='APPROVED', active=true, reviewed_by=$2, reviewed_at=now(), updated_at=now() WHERE staff_id=$1`, [st.staff_id, req.user.username]);
      await audit(c, req, { action: 'APPROVE', entity: 'StaffRegistration', recordId: st.staff_id, target: st.employee_code });
      let code = null, until = null;
      if (req.body?.issueCode !== false) {
        code = accessCode();
        until = (await c.query(`INSERT INTO staff_otps (staff_id, code_hash, expires_at, kind, issued_by) VALUES ($1,$2, now() + interval '${ACCESS_HOURS} hours','ADMIN',$3) RETURNING expires_at`,
          [st.staff_id, sha(`${st.staff_id}:${code}`), req.user.username])).rows[0].expires_at;
        await audit(c, req, { action: 'ISSUE_ACCESS_CODE', entity: 'StaffPortal', recordId: st.staff_id, target: st.employee_code, detail: { hours: ACCESS_HOURS } });
      }
      return { employeeCode: st.employee_code, fullName: st.full_name, phone: st.phone, accessCode: code && `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: until };
    });
    ok(req, res, out);
  });

  r.post('/:id/reject', async (req, res) => {
    if (!UUID_RE.test(String(req.params.id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบคำขอ');
    const note = s(req.body?.note).slice(0, 500);
    if (note.length < 3) throw new ApiError(422, 'VALIDATION_ERROR', 'ระบุเหตุผลที่ไม่อนุมัติ');
    const st = (await q("UPDATE staff_directory SET reg_status='REJECTED', active=false, reg_note=$2, reviewed_by=$3, reviewed_at=now(), updated_at=now() WHERE staff_id=$1 AND reg_status='PENDING' RETURNING employee_code", [req.params.id, note, req.user.username])).rows[0];
    if (!st) throw new ApiError(409, 'NOT_PENDING', 'คำขอนี้ไม่ได้รออนุมัติ');
    await q('DELETE FROM staff_sessions WHERE staff_id=$1', [req.params.id]);
    await audit({ query: q }, req, { action: 'REJECT', entity: 'StaffRegistration', recordId: req.params.id, target: st.employee_code, detail: { note } });
    ok(req, res, { rejected: true });
  });

  /** นำเข้า Excel: รหัสพนักงาน · ชื่อ-สกุล · เบอร์มือถือ · หน่วยงาน · จังหวัด (ปรับปรุงตามรหัสพนักงาน) */
  r.post('/import', upload.single('file'), async (req, res) => {
    if (!req.file) throw new ApiError(422, 'VALIDATION_ERROR', 'เลือกไฟล์ .xlsx');
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.file.buffer); } catch { throw new ApiError(422, 'VALIDATION_ERROR', 'อ่านไฟล์ไม่ได้ ต้องเป็น .xlsx'); }
    const ws = wb.worksheets[0];
    let headerRow = 0, cols = {};
    for (let i = 1; i <= Math.min(10, ws.rowCount); i++) {
      const found = {};
      ws.getRow(i).eachCell((c, n) => { const t = s(c.text); for (const [k, re] of HEAD) if (!found[k] && re.test(t) && !(k === 'full_name' && /รหัส|หน่วยงาน/.test(t))) found[k] = n; });
      if (found.employee_code && found.full_name && found.phone) { headerRow = i; cols = found; break; }
    }
    if (!headerRow) throw new ApiError(422, 'VALIDATION_ERROR', 'ไม่พบหัวคอลัมน์ รหัสพนักงาน / ชื่อ-สกุล / เบอร์มือถือ');
    const provinces = (await q('SELECT id, name FROM provinces')).rows;
    const rows = [], errors = [];
    for (let i = headerRow + 1; i <= ws.rowCount; i++) {
      const row = ws.getRow(i), get = (k) => (cols[k] ? s(row.getCell(cols[k]).text) : '');
      const code = get('employee_code'), name = get('full_name');
      if (!code && !name) continue;
      const phone = normPhone(get('phone'));
      if (!CODE_RE.test(code)) { errors.push(`แถว ${i}: รหัสพนักงานไม่ถูกต้อง`); continue; }
      if (name.length < 2) { errors.push(`แถว ${i}: ไม่มีชื่อ`); continue; }
      if (!phone) { errors.push(`แถว ${i}: เบอร์มือถือไม่ถูกต้อง (ต้องเป็นมือถือ 10 หลัก)`); continue; }
      const pv = get('province'); const prov = pv ? provinces.find((p) => p.name === pv || pv.includes(p.name)) : null;
      rows.push({ code, name: name.slice(0, 200), phone, unit: get('unit').slice(0, 200), provinceId: prov?.id ?? null });
      if (rows.length > 20000) throw new ApiError(422, 'VALIDATION_ERROR', 'ไฟล์ใหญ่เกิน 20,000 แถว');
    }
    if (errors.length) throw new ApiError(422, 'VALIDATION_ERROR', `พบข้อผิดพลาด ${errors.length} แถว ยังไม่บันทึก: ${errors.slice(0, 10).join(' · ')}`, errors.slice(0, 200));
    let inserted = 0, updated = 0;
    await tx(async (c) => {
      for (const x of rows) {
        const r0 = await c.query(`INSERT INTO staff_directory (employee_code, full_name, phone, unit, province_id) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (lower(employee_code)) DO UPDATE SET full_name=EXCLUDED.full_name, phone=EXCLUDED.phone, unit=EXCLUDED.unit,
            province_id=coalesce(EXCLUDED.province_id, staff_directory.province_id), updated_at=now()
          RETURNING (xmax = 0) AS ins`, [x.code, x.name, x.phone, x.unit, x.provinceId]);
        if (r0.rows[0].ins) inserted++; else updated++;
      }
      await audit(c, req, { action: 'IMPORT', entity: 'StaffDirectory', target: req.file.originalname?.slice(0, 120) || 'staff.xlsx', detail: { inserted, updated } });
    });
    ok(req, res, { inserted, updated, total: rows.length });
  });

  /** ออกรหัสเข้าใช้ (แทน SMS) · แสดงครั้งเดียว · ใช้ได้ครั้งเดียวภายใน 24 ชม. · รหัสเดิมที่ยังไม่ใช้ถูกยกเลิก */
  r.post('/:id/access-code', async (req, res) => {
    if (!UUID_RE.test(String(req.params.id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเจ้าหน้าที่');
    const st = (await q('SELECT * FROM staff_directory WHERE staff_id=$1', [req.params.id])).rows[0];
    if (!st) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเจ้าหน้าที่');
    if (!st.active) throw new ApiError(409, 'INACTIVE', 'บัญชีนี้ปิดอยู่ เปิดใช้งานก่อนออกรหัส');
    const code = accessCode();
    const row = await tx(async (c) => {
      await c.query("UPDATE staff_otps SET used=true WHERE staff_id=$1 AND NOT used AND kind='ADMIN'", [st.staff_id]);
      const x = (await c.query(`INSERT INTO staff_otps (staff_id, code_hash, expires_at, kind, issued_by) VALUES ($1,$2, now() + interval '${ACCESS_HOURS} hours','ADMIN',$3)
        RETURNING expires_at`, [st.staff_id, sha(`${st.staff_id}:${code}`), req.user?.username || null])).rows[0];
      // ไม่บันทึกตัวรหัสใน Audit
      await audit(c, req, { action: 'ISSUE_ACCESS_CODE', entity: 'StaffPortal', recordId: st.staff_id, target: st.employee_code, detail: { hours: ACCESS_HOURS } });
      return x;
    });
    ok(req, res, { accessCode: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: row.expires_at, employeeCode: st.employee_code, fullName: st.full_name }, 201);
  });

  r.patch('/:id', async (req, res) => {
    if (!UUID_RE.test(String(req.params.id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเจ้าหน้าที่');
    const b = req.body || {}, sets = [], vals = [req.params.id];
    if (typeof b.active === 'boolean') {
      const rs = (await q('SELECT reg_status FROM staff_directory WHERE staff_id=$1', [req.params.id])).rows[0]?.reg_status;
      if (b.active && rs && rs !== 'APPROVED') throw new ApiError(409, 'NOT_APPROVED', 'คำขอลงทะเบียนนี้ยังไม่ได้อนุมัติ ใช้ปุ่มอนุมัติ');
      vals.push(b.active); sets.push(`active=$${vals.length}`);
    }
    if (b.phone !== undefined) { const p = normPhone(b.phone); if (!p) throw new ApiError(422, 'VALIDATION_ERROR', 'เบอร์มือถือไม่ถูกต้อง'); vals.push(p); sets.push(`phone=$${vals.length}`); }
    if (!sets.length) throw new ApiError(400, 'NO_CHANGE', 'ไม่มีอะไรเปลี่ยน');
    const before = (await q('SELECT active, phone, employee_code FROM staff_directory WHERE staff_id=$1', [req.params.id])).rows[0];
    if (!before) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเจ้าหน้าที่');
    await q(`UPDATE staff_directory SET ${sets.join(',')}, updated_at=now() WHERE staff_id=$1`, vals);
    if (b.active === false || b.phone !== undefined) await q('DELETE FROM staff_sessions WHERE staff_id=$1', [req.params.id]);
    await audit({ query: q }, req, { action: 'UPDATE', entity: 'StaffDirectory', recordId: req.params.id, target: before.employee_code,
      before: { active: before.active, phone: before.phone }, after: { active: b.active ?? before.active, phone: b.phone !== undefined ? normPhone(b.phone) : before.phone } });
    ok(req, res, { updated: true });
  });
  return r;
}
