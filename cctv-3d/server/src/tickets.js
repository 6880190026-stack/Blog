// แจ้งปัญหาเครื่อง (Service Desk · FR-49)
// ผู้ใช้ทั่วไป (เจ้าหน้าที่กรมธนารักษ์ ไม่ต้องมีบัญชี) สแกน QR บนสติกเกอร์ที่เครื่อง → e-form แจ้งปัญหา → ผู้รับ call รับเรื่องและติดตามจนปิดงาน
//
// สาธารณะ (ไม่ต้องเข้าระบบ · จำกัดความถี่ต่อ IP · รู้เครื่องได้จากรหัสสุ่มในสติกเกอร์เท่านั้น เดาเลขครุภัณฑ์ไม่ได้):
//   GET   /public/qr/:token              ข้อมูลเครื่องแบบย่อ (ไม่มี IP / ผู้ถือครอง) + เรื่องที่ยังเปิดอยู่ของเครื่องนี้
//   POST  /public/qr/:token/tickets      ส่ง e-form แจ้งปัญหา (AI-05 เสนอหมวด/ความเร่งด่วน/วิธีลองแก้เบื้องต้น ถ้าเปิดไว้)
//   GET   /public/tickets/:publicToken   ผู้แจ้งเปิดดูสถานะเรื่องของตัวเอง
// เข้าระบบ:
//   GET   /tickets  /tickets/stats  /tickets/meta  /tickets/lookup  /tickets/:id
//   POST  /tickets                       ผู้รับ call บันทึกเรื่องที่รับทางโทรศัพท์/walk-in
//   PATCH /tickets/:id                   รับเรื่อง เปลี่ยนสถานะ มอบหมาย ปิดงาน (กันแก้ทับด้วย rowVersion)
//   POST  /tickets/:id/notes             บันทึกการดำเนินงาน
//   POST  /tickets/:id/triage            ให้ AI วิเคราะห์อาการอีกครั้ง
//   POST  /tickets/stickers              สร้าง QR สำหรับพิมพ์สติกเกอร์
//   POST  /tickets/qr/:equipmentId/rotate  ออกรหัส QR ใหม่ (สติกเกอร์เดิมใช้ไม่ได้)
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { q, tx } from './db.js';
import { hasPerm } from './auth.js';
import { isCentralAdmin } from './changes.js';
import { scrub, aiConfigured, aiFeatureEnabled, triageTicket, TICKET_CATEGORIES, TICKET_PRIORITY } from './ai.js';

export const TICKET_STATUS = { NEW: 'รอรับเรื่อง', ASSIGNED: 'รับเรื่องแล้ว', IN_PROGRESS: 'กำลังดำเนินการ', WAITING: 'รออะไหล่/รอผู้ใช้', RESOLVED: 'แก้ไขแล้ว', CLOSED: 'ปิดงาน', CANCELLED: 'ยกเลิก' };
export const TICKET_NEXT = {
  NEW: ['ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  ASSIGNED: ['IN_PROGRESS', 'WAITING', 'RESOLVED', 'CANCELLED', 'NEW'],
  IN_PROGRESS: ['WAITING', 'RESOLVED', 'CANCELLED'],
  WAITING: ['IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: [], CANCELLED: [],
};
const OPEN = ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING'];
// รูปแบบการแก้ปัญหา (Flow) · นัด = ต้องมีช่วงเวลานัด · Spare = ต้องวางเครื่องสำรองและนำเครื่องที่ส่งซ่อมคืน (หรืออนุมัติเปลี่ยนถาวร) ก่อนปิดงาน
export const RESOLVE_MODE = {
  DIRECT: 'แก้ไขได้ทันที (โทรศัพท์/รีโมท/หน้างาน)',
  APPOINTMENT: 'Call นัด (นัดช่างเข้าดำเนินการ)',
  SPARE: 'Call วางเครื่อง Spare',
  APPOINTMENT_SPARE: 'Call นัดวางเครื่อง Spare',
};
const hasAppt = (m) => m === 'APPOINTMENT' || m === 'APPOINTMENT_SPARE';
const hasSpare = (m) => m === 'SPARE' || m === 'APPOINTMENT_SPARE';
export const REMOTE_TOOLS = ['VNC', 'AnyDesk', 'TeamViewer', 'Remote Desktop', 'อื่นๆ'];
const WORK_TIMES = { vendorNotifiedAt: 'vendor_notified_at', workStartedAt: 'work_started_at', apptStartAt: 'appt_start_at', apptDoneAt: 'appt_done_at',
  sparePlacedAt: 'spare_placed_at', deviceReturnedAt: 'device_returned_at', permanentApprovedAt: 'permanent_approved_at', fixedAt: 'fixed_at', userConfirmedAt: 'user_confirmed_at' };
const WORK_TIME_TH = { vendorNotifiedAt: 'แจ้งผู้รับผิดชอบ', workStartedAt: 'เริ่มแก้ปัญหา', apptStartAt: 'เริ่มนัดเข้าดำเนินการ', apptDoneAt: 'ดำเนินการตามนัดเสร็จ',
  sparePlacedAt: 'วางเครื่อง Spare', deviceReturnedAt: 'นำเครื่องที่ส่งซ่อมคืน/เก็บ Spare กลับ', permanentApprovedAt: 'อนุมัติเปลี่ยนทดแทนถาวร', fixedAt: 'แก้ปัญหาเสร็จ', userConfirmedAt: 'ยืนยันผลกับผู้แจ้ง' };
const mins = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000)) : null);
const thTime = (d) => new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** ขั้นตอนแบบง่ายสำหรับผู้แจ้ง (เจ้าหน้าที่กรมธนารักษ์): แจ้งแล้ว → รับเรื่อง → กำลังแก้ไข → แก้ไขเสร็จ
 *  ไม่มีชื่อช่าง/บริษัท/เวลาภายใน มีเฉพาะสิ่งที่ผู้แจ้งต้องรู้ (นัดช่างเมื่อไร มีเครื่องสำรองให้ใช้ไหม) */
export function simpleFlow(r) {
  const done = ['RESOLVED', 'CLOSED'].includes(r.status);
  const working = done || ['IN_PROGRESS', 'WAITING'].includes(r.status) || !!r.work_started_at;
  const taken = working || r.status !== 'NEW' || !!r.assigned_at;
  const spareOut = r.spare_placed_at && !r.device_returned_at && !r.permanent_approved_at;
  const workNote = [
    r.appt_start_at && !r.appt_done_at ? `นัดช่างเข้าดำเนินการ ${thTime(r.appt_start_at)}` : '',
    spareOut ? 'มีเครื่องสำรองให้ใช้ระหว่างส่งซ่อม' : '',
    r.status === 'WAITING' ? 'รออะไหล่หรือรอข้อมูลจากผู้แจ้ง' : '',
  ].filter(Boolean).join(' · ');
  const steps = [
    { key: 'REPORTED', label: 'แจ้งเรื่องแล้ว', done: true, at: r.created_at, note: '' },
    { key: 'TAKEN', label: 'เจ้าหน้าที่รับเรื่อง', done: taken, at: r.assigned_at, note: taken ? '' : 'รอเจ้าหน้าที่รับเรื่อง' },
    { key: 'WORKING', label: 'กำลังแก้ไข', done: done, at: r.work_started_at, note: working && !done ? workNote || 'ช่างกำลังดำเนินการ' : '' },
    { key: 'DONE', label: 'แก้ไขเสร็จ', done, at: r.fixed_at || r.resolved_at,
      note: done ? (spareOut ? 'ใช้เครื่องสำรองได้ตามปกติ รอนำเครื่องที่ซ่อมเสร็จมาคืน' : r.status === 'CLOSED' ? 'ปิดงานแล้ว' : r.user_confirmed_at ? 'ยืนยันผลกับคุณแล้ว' : 'เจ้าหน้าที่จะติดต่อยืนยันผลกับคุณ') : '' },
  ];
  if (r.status === 'CANCELLED') return [steps[0], { key: 'CANCELLED', label: 'ยกเลิกเรื่อง', done: true, at: r.updated_at, note: '' }];
  const cur = steps.findIndex((x) => !x.done);
  return steps.map((x, i) => ({ ...x, current: i === cur, at: x.done ? x.at : null }));
}

/** ระยะเวลาแต่ละช่วง (นาที) ตามแบบรายงานปัญหาประจำเดือน */
function durations(r) {
  return {
    toVendor: mins(r.created_at, r.vendor_notified_at),             // รับแจ้ง → แจ้งผู้รับผิดชอบ
    toStart: mins(r.vendor_notified_at || r.created_at, r.work_started_at), // แจ้งผู้รับผิดชอบ → เริ่มแก้
    work: mins(r.work_started_at, r.fixed_at),                      // เริ่มแก้ → แก้เสร็จ
    appointment: mins(r.appt_start_at, r.appt_done_at),             // ช่วงนัดเข้าดำเนินการ
    spare: mins(r.spare_placed_at, r.device_returned_at),           // ช่วงวาง Spare จนนำเครื่องคืน
    total: mins(r.created_at, r.fixed_at),                          // รับแจ้ง → แก้เสร็จ
  };
}
export const CHANNEL_TH = { QR: 'สแกน QR', PHONE: 'โทรศัพท์', WALKIN: 'มาติดต่อด้วยตนเอง', WEB: 'เว็บ' };

export const token = (n = 16) => crypto.randomBytes(n).toString('base64url');
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE_RE = /^[0-9+\-\s#()ต่อ.]{0,40}$/;
const s = (v) => (v === undefined || v === null ? '' : String(v).trim());

/** เลขที่ SR-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ 4 หลัก> เช่น SR-6912-0001 */
export async function nextNo(c) {
  const bkk = new Date(Date.now() + 7 * 3600000);
  const head = `SR-${String(bkk.getUTCFullYear() + 543).slice(-2)}${String(bkk.getUTCMonth() + 1).padStart(2, '0')}-`;
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [head]);
  const last = (await c.query('SELECT ticket_no FROM service_tickets WHERE ticket_no LIKE $1 ORDER BY ticket_no DESC LIMIT 1', [`${head}%`])).rows[0];
  return `${head}${String(last ? Number(last.ticket_no.slice(head.length)) + 1 : 1).padStart(4, '0')}`;
}

const EQ_BRIEF = `SELECT e.equipment_id, e.asset_tag, e.equipment_name, e.operational_status, e.qr_token, ty.type_name, l.location_name, l.province_id, p.name AS province_name
  FROM equipment e JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
  LEFT JOIN locations l ON l.location_id=e.location_id LEFT JOIN provinces p ON p.id=l.province_id`;
const eqBrief = (r) => r && ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, equipmentName: r.equipment_name, typeName: r.type_name,
  locationName: r.location_name, provinceId: r.province_id, provinceName: r.province_name, operationalStatus: r.operational_status });

async function ensureQr(c, equipmentId) {
  const cur = (await c.query('SELECT qr_token FROM equipment WHERE equipment_id=$1', [equipmentId])).rows[0];
  if (!cur) return null;
  if (cur.qr_token) return cur.qr_token;
  const t = token();
  const r = await c.query('UPDATE equipment SET qr_token=coalesce(qr_token,$2) WHERE equipment_id=$1 RETURNING qr_token', [equipmentId, t]);
  return r.rows[0].qr_token;
}

const SELECT = `SELECT t.*, p.name AS province_name, e.asset_tag, e.equipment_name, e.operational_status, ty.type_name, l.location_name,
    coalesce(nullif(au.display_name,''), au.username) AS assigned_name, coalesce(nullif(cu.display_name,''), cu.username) AS created_by_name,
    coalesce(nullif(pu.display_name,''), pu.username) AS approved_name, se.asset_tag AS spare_asset_tag, se.equipment_name AS spare_name, st.ticket_no AS same_as_no
  FROM service_tickets t LEFT JOIN provinces p ON p.id=t.province_id
  LEFT JOIN users pu ON pu.id=t.approved_by LEFT JOIN equipment se ON se.equipment_id=t.spare_equipment_id
  LEFT JOIN service_tickets st ON st.ticket_id=t.same_as_ticket_id
  LEFT JOIN equipment e ON e.equipment_id=t.equipment_id LEFT JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
  LEFT JOIN locations l ON l.location_id=e.location_id
  LEFT JOIN users au ON au.id=t.assigned_to LEFT JOIN users cu ON cu.id=t.created_by`;
const toApi = (r, { contact = true } = {}) => ({
  ticketId: r.ticket_id, ticketNo: r.ticket_no, status: r.status, statusName: TICKET_STATUS[r.status],
  channel: r.channel, channelName: CHANNEL_TH[r.channel], category: r.category, categoryName: TICKET_CATEGORIES[r.category],
  priority: r.priority, priorityName: TICKET_PRIORITY[r.priority], symptom: r.symptom, resolution: r.resolution,
  reporterName: r.reporter_name, reporterUnit: r.reporter_unit, reporterPhone: contact ? r.reporter_phone : (r.reporter_phone ? '•••' : ''),
  equipment: r.equipment_id ? { equipmentId: r.equipment_id, assetTag: r.asset_tag, equipmentName: r.equipment_name, typeName: r.type_name,
    locationName: r.location_name, operationalStatus: r.operational_status } : null,
  assetTagText: r.asset_tag_text, provinceId: r.province_id, provinceName: r.province_name,
  assignedTo: r.assigned_to, assignedName: r.assigned_name, createdByName: r.created_by_name || (r.channel === 'QR' ? 'ผู้ใช้แจ้งผ่าน QR' : ''),
  aiSuggestion: r.ai_suggestion || null, rowVersion: r.row_version,
  work: {
    mode: r.resolve_mode, modeName: RESOLVE_MODE[r.resolve_mode], resolverOrg: r.resolver_org, resolverName: r.resolver_name,
    resolverPhone: contact ? r.resolver_phone : (r.resolver_phone ? '•••' : ''),
    ...Object.fromEntries(Object.entries(WORK_TIMES).map(([k, col]) => [k, r[col] || null])),
    spareTag: r.spare_asset_tag || r.spare_tag_text || '', spareEquipmentId: r.spare_equipment_id || null, spareName: r.spare_name || '',
    permanentDocNo: r.permanent_doc_no, cause: r.cause, remark: contact ? r.remark : '', remoteTool: r.remote_tool, hasServiceSheet: r.has_service_sheet,
    callbackHours: r.callback_hours, callbackDue: r.callback_hours ? new Date(new Date(r.created_at).getTime() + r.callback_hours * 3600000) : null,
    sameAsTicketId: r.same_as_ticket_id, sameAsTicketNo: r.same_as_no || '',
    approvedAt: r.approved_at, approvedName: r.approved_name || '', durations: durations(r),
  },
  createdAt: r.created_at, updatedAt: r.updated_at, assignedAt: r.assigned_at, resolvedAt: r.resolved_at, closedAt: r.closed_at,
  nextStatuses: TICKET_NEXT[r.status] || [],
});

/** ตัวจำกัดความถี่แบบหน้าต่างเลื่อน (ต่อ instance) */
export function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return false;
    arr.push(now); hits.set(key, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
}

/** AI-05 แบบมีเพดานเวลา: ฟอร์มสาธารณะไม่ควรรอนาน ถ้าช้าหรือผิดพลาดก็บันทึกเรื่องได้ตามปกติ */
export async function tryTriage(input, ms = 20000) {
  if (!aiConfigured() || !(await aiFeatureEnabled('ticket_triage'))) return null;
  let timer;
  try {
    return await Promise.race([triageTicket(input), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); })]);
  } catch { return null; } finally { clearTimeout(timer); }
}

/** แจ้ง Central Admin ผ่าน webhook (ทางเลือก · ตั้ง TICKET_NOTIFY_WEBHOOK เช่น Google Chat / Slack incoming webhook)
 *  ส่งเฉพาะเลขที่ ความเร่งด่วน หมวด เครื่อง สถานที่ และอาการแบบตัดข้อมูลอ่อนไหว ไม่ส่งชื่อ/เบอร์ผู้แจ้ง · ไม่รอผล ไม่ทำให้การแจ้งล้ม */
export function notifyNewTicket(req, t, e) {
  const url = process.env.TICKET_NOTIFY_WEBHOOK;
  if (!url || !/^(https:\/\/|http:\/\/127\.0\.0\.1[:/])/.test(url)) return; // https เท่านั้น (127.0.0.1 ไว้ทดสอบ)
  const link = `${req.protocol}://${req.get('host')}/#/tickets/${t.ticket_id}`;
  const text = [`🛠 ใบแจ้งปัญหาเครื่องใหม่ ${t.ticket_no} · ${TICKET_PRIORITY[t.priority]}`,
    `${TICKET_CATEGORIES[t.category]}${e ? ` · ${e.asset_tag} ${e.equipment_name || ''}` : ''}${e?.location_name ? ` · ${e.location_name}` : ''}${e?.province_name ? ` (${e.province_name})` : ''}`,
    `อาการ: ${scrub(t.symptom).replace(/\s+/g, ' ').slice(0, 120)}`, `ช่องทาง: ${CHANNEL_TH[t.channel]} · เปิดดู: ${link}`].join('\n');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: ctl.signal })
    .then((r) => { if (!r.ok) console.warn(`แจ้งเตือน webhook ไม่สำเร็จ HTTP ${r.status}`); })
    .catch((er) => console.warn(`แจ้งเตือน webhook ไม่สำเร็จ: ${er.message}`))
    .finally(() => clearTimeout(timer));
}

function readForm(b, ApiError, { requireName = true } = {}) {
  const errors = [];
  const name = s(b.reporterName), phone = s(b.reporterPhone), unit = s(b.reporterUnit), symptom = s(b.symptom);
  if (requireName && (name.length < 2 || name.length > 150)) errors.push({ field: 'reporterName', message: 'กรอกชื่อผู้แจ้ง 2–150 ตัวอักษร' });
  if (!PHONE_RE.test(phone)) errors.push({ field: 'reporterPhone', message: 'เบอร์โทรไม่ถูกรูปแบบ' });
  if (unit.length > 200) errors.push({ field: 'reporterUnit', message: 'หน่วยงานยาวเกิน 200 ตัวอักษร' });
  if (symptom.length < 3 || symptom.length > 2000) errors.push({ field: 'symptom', message: 'อธิบายอาการ 3–2000 ตัวอักษร' });
  const category = b.category && TICKET_CATEGORIES[b.category] ? b.category : null;
  const priority = b.priority && TICKET_PRIORITY[b.priority] ? b.priority : null;
  if (errors.length) throw new ApiError(422, 'VALIDATION_ERROR', errors.map((e) => e.message).join(' · '), errors);
  return { name, phone, unit, symptom, category, priority };
}

// ------------------------------------------------------------------ ส่วนสาธารณะ
export function createPublicTicketRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  const readLimit = limiter(60, 60000), postLimit = limiter(5, 15 * 60000);
  r.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.set('X-Request-Id', req.requestId);
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET' && !readLimit(req.ip)) return next(new ApiError(429, 'RATE_LIMIT', 'เรียกถี่เกินไป กรุณารอสักครู่'));
    next();
  });
  const byToken = async (t) => {
    if (!TOKEN_RE.test(String(t))) throw new ApiError(404, 'NOT_FOUND', 'QR นี้ไม่ถูกต้องหรือถูกยกเลิกแล้ว ติดต่อผู้ดูแลระบบ');
    const e = (await q(`${EQ_BRIEF} WHERE e.qr_token=$1`, [String(t)])).rows[0];
    if (!e) throw new ApiError(404, 'NOT_FOUND', 'QR นี้ไม่ถูกต้องหรือถูกยกเลิกแล้ว ติดต่อผู้ดูแลระบบ');
    return e;
  };

  r.get('/qr/:token', async (req, res) => {
    const e = await byToken(req.params.token);
    const open = (await q(`SELECT ticket_no, status, category, created_at FROM service_tickets WHERE equipment_id=$1 AND status = ANY($2) ORDER BY created_at DESC LIMIT 5`,
      [e.equipment_id, OPEN])).rows;
    const b = eqBrief(e);
    ok(req, res, {
      equipment: { assetTag: b.assetTag, equipmentName: b.equipmentName, typeName: b.typeName, locationName: b.locationName, provinceName: b.provinceName },
      openTickets: open.map((t) => ({ ticketNo: t.ticket_no, status: t.status, statusName: TICKET_STATUS[t.status], categoryName: TICKET_CATEGORIES[t.category], createdAt: t.created_at })),
      categories: TICKET_CATEGORIES,
    });
  });

  r.post('/qr/:token/tickets', async (req, res) => {
    const e = await byToken(req.params.token);
    if (s(req.body?.website)) return ok(req, res, { ticketNo: '-', received: true }, 201); // กับดักบอท: ตอบเหมือนสำเร็จแต่ไม่บันทึก
    if (!postLimit(req.ip)) throw new ApiError(429, 'RATE_LIMIT', 'ส่งแจ้งปัญหาถี่เกินไป กรุณารอ 15 นาที หรือโทรแจ้งผู้ดูแลระบบ');
    const f = readForm(req.body || {}, ApiError);
    const ai = await tryTriage({ symptom: f.symptom, typeName: e.type_name, assetTag: e.asset_tag });
    const row = await tx(async (c) => {
      const no = await nextNo(c);
      const t = (await c.query(`INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
          reporter_unit, category, priority, symptom, ai_suggestion) VALUES ($1,$2,$3,$4,$5,'QR',$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [no, token(18), e.equipment_id, e.asset_tag, e.province_id, f.name, f.phone, f.unit, f.category || ai?.category || 'OTHER',
        ai?.priority || 'MEDIUM', f.symptom, ai ? { category: ai.category, priority: ai.priority, summary: ai.summary, tips: ai.tips, model: ai.model, at: new Date() } : null])).rows[0];
      await audit(c, req, { action: 'CREATE', entity: 'ServiceTicket', recordId: t.ticket_id, target: `${no} · ${e.asset_tag}`,
        detail: { channel: 'QR', category: t.category, priority: t.priority } });
      if (ai) {
        await audit(c, req, { action: 'AI_SUGGEST', entity: 'AI', target: `วิเคราะห์ใบแจ้งปัญหาเครื่อง · ${no}`,
          detail: { feature: 'ticket_triage', model: ai.model, ms: ai.ms, category: ai.category, priority: ai.priority } });
      }
      return t;
    });
    notifyNewTicket(req, row, e);
    ok(req, res, { ticketNo: row.ticket_no, statusToken: row.public_token, status: row.status, statusName: TICKET_STATUS[row.status],
      categoryName: TICKET_CATEGORIES[row.category], tips: ai?.tips || [] }, 201);
  });

  r.get('/tickets/:publicToken', async (req, res) => {
    if (!TOKEN_RE.test(String(req.params.publicToken))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเรื่องแจ้งนี้');
    const t = (await q(`${SELECT} WHERE t.public_token=$1`, [String(req.params.publicToken)])).rows[0];
    if (!t) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบเรื่องแจ้งนี้');
    const steps = (await q(`SELECT note, created_at FROM service_ticket_notes WHERE ticket_id=$1 AND kind='STATUS' ORDER BY created_at`, [t.ticket_id])).rows;
    ok(req, res, {
      ticketNo: t.ticket_no, status: t.status, statusName: TICKET_STATUS[t.status], categoryName: TICKET_CATEGORIES[t.category],
      assetTag: t.asset_tag || t.asset_tag_text, equipmentName: t.equipment_name, locationName: t.location_name,
      createdAt: t.created_at, resolvedAt: t.resolved_at, resolution: ['RESOLVED', 'CLOSED'].includes(t.status) ? scrub(t.resolution) : '',
      timeline: steps.map((x) => ({ note: x.note, at: x.created_at })),
      flow: simpleFlow(t),
      tips: t.ai_suggestion?.tips || [],
    });
  });
  return r;
}

// ------------------------------------------------------------------ ส่วนเจ้าหน้าที่ (เข้าระบบแล้ว)
export function createTicketRouter({ ok, ApiError, audit, inScope }) {
  const r = express.Router();
  const canRead = (u) => hasPerm(u, 'equipment.read');
  const canHandle = (u) => hasPerm(u, 'equipment.operational');
  const need = (fn, msg) => (req, _res, next) => (fn(req.user) ? next() : next(new ApiError(403, 'FORBIDDEN', msg)));
  const read = need(canRead, 'ไม่มีสิทธิ์ดูใบแจ้งปัญหา');
  const handle = need(canHandle, 'เฉพาะผู้รับเรื่อง/ผู้ดูแลอุปกรณ์');
  // อนุมัติปิดงาน (Approve คำตอบ): ผู้ดูแลระบบหรือผู้จัดการครุภัณฑ์
  const canApprove = (u) => u.role === 'admin' || u.role === 'asset_manager';
  const scope = (user, params) => {
    if (!user.province_ids) return 'true';
    params.push(user.province_ids, user.id);
    return `(t.province_id = ANY($${params.length - 1}::int[]) OR t.created_by=$${params.length})`;
  };
  const getOne = async (c, req, id) => {
    if (!UUID_RE.test(String(id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบใบแจ้ง');
    const t = (await c.query(`${SELECT} WHERE t.ticket_id=$1`, [String(id)])).rows[0];
    if (!t || (req.user.province_ids && !inScope(req.user, t.province_id) && t.created_by !== req.user.id)) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบใบแจ้ง');
    return t;
  };
  const base = (req) => `${req.protocol}://${req.get('host')}`;

  r.get('/meta', read, (req, res) => ok(req, res, {
    statuses: TICKET_STATUS, next: TICKET_NEXT, categories: TICKET_CATEGORIES, priorities: TICKET_PRIORITY, channels: CHANNEL_TH,
    resolveModes: RESOLVE_MODE, remoteTools: REMOTE_TOOLS,
    canHandle: canHandle(req.user), canRotate: hasPerm(req.user, 'equipment.write'), canApprove: canApprove(req.user),
  }));

  r.get('/stats', read, async (req, res) => {
    const params = [];
    const rows = (await q(`SELECT status, priority, count(*)::int AS n FROM service_tickets t WHERE ${scope(req.user, params)} GROUP BY 1,2`, params)).rows;
    const byStatus = Object.fromEntries(Object.keys(TICKET_STATUS).map((k) => [k, 0]));
    let urgentOpen = 0;
    for (const x of rows) { byStatus[x.status] += x.n; if (OPEN.includes(x.status) && ['HIGH', 'CRITICAL'].includes(x.priority)) urgentOpen += x.n; }
    ok(req, res, { byStatus, open: OPEN.reduce((a, k) => a + byStatus[k], 0), newCount: byStatus.NEW, urgentOpen });
  });

  /** ฟีดแจ้งเตือนของ Central Admin: ใบแจ้งที่เข้ามาหลังเวลาที่ระบุ (หน้าเว็บถามทุก 30 วินาที) */
  r.get('/alerts', read, async (req, res) => {
    if (!isCentralAdmin(req.user)) throw new ApiError(403, 'FORBIDDEN', 'แจ้งเตือนใบแจ้งใหม่สำหรับ Central Admin');
    const since = new Date(String(req.query.since || ''));
    const from = Number.isNaN(since.getTime()) ? new Date(Date.now() - 3600000) : since;
    const rows = (await q(`${SELECT} WHERE t.created_at > $1 ORDER BY t.created_at DESC LIMIT 20`, [from])).rows;
    ok(req, res, rows.map((t) => ({ ticketId: t.ticket_id, ticketNo: t.ticket_no, priority: t.priority, priorityName: TICKET_PRIORITY[t.priority],
      categoryName: TICKET_CATEGORIES[t.category], channelName: CHANNEL_TH[t.channel], assetTag: t.asset_tag || t.asset_tag_text,
      locationName: t.location_name, provinceName: t.province_name, createdAt: t.created_at })), 200, { now: new Date() });
  });

  /** หาเครื่องจากเลขครุภัณฑ์ หรือจาก QR ที่สแกน (ตามสิทธิ์จังหวัด) */
  r.get('/lookup', read, async (req, res) => {
    let qrTok = s(req.query.qr);
    const m = qrTok.match(/[?&]t=([A-Za-z0-9_-]{16,64})/);
    if (m) qrTok = m[1];
    const tag = s(req.query.tag).slice(0, 60);
    let e = null;
    if (TOKEN_RE.test(qrTok)) e = (await q(`${EQ_BRIEF} WHERE e.qr_token=$1`, [qrTok])).rows[0];
    else if (tag) e = (await q(`${EQ_BRIEF} WHERE lower(e.asset_tag)=lower($1) ORDER BY e.created_at LIMIT 1`, [tag])).rows[0];
    if (e && req.user.province_ids && !inScope(req.user, e.province_id)) e = null;
    const recent = e ? (await q(`SELECT ticket_id, ticket_no, status, category, created_at FROM service_tickets WHERE equipment_id=$1 ORDER BY created_at DESC LIMIT 5`, [e.equipment_id])).rows : [];
    ok(req, res, e ? { ...eqBrief(e), recent: recent.map((t) => ({ ticketId: t.ticket_id, ticketNo: t.ticket_no, status: t.status, statusName: TICKET_STATUS[t.status], categoryName: TICKET_CATEGORIES[t.category], createdAt: t.created_at })) } : null);
  });

  r.get('/', read, async (req, res) => {
    const params = [];
    const where = [scope(req.user, params)];
    const p = (v) => { params.push(v); return `$${params.length}`; };
    const st = s(req.query.status).toUpperCase();
    if (st === 'OPEN') where.push(`t.status = ANY(${p(OPEN)})`);
    else if (TICKET_STATUS[st]) where.push(`t.status=${p(st)}`);
    if (req.query.mine === '1') where.push(`t.assigned_to=${p(req.user.id)}`);
    if (UUID_RE.test(s(req.query.equipmentId))) where.push(`t.equipment_id=${p(s(req.query.equipmentId))}::uuid`);
    const term = s(req.query.q).slice(0, 80);
    if (term) {
      const like = p(`%${term.replace(/[\\%_]/g, (x) => `\\${x}`)}%`);
      where.push(`(t.ticket_no ILIKE ${like} OR t.symptom ILIKE ${like} OR t.reporter_name ILIKE ${like} OR t.reporter_unit ILIKE ${like} OR e.asset_tag ILIKE ${like} OR t.asset_tag_text ILIKE ${like})`);
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const rows = (await q(`${SELECT} WHERE ${where.join(' AND ')}
      ORDER BY (t.status = ANY(${p(OPEN)})) DESC, CASE t.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, t.created_at DESC LIMIT ${limit}`, params)).rows;
    const contact = canHandle(req.user);
    ok(req, res, rows.map((x) => toApi(x, { contact })), 200, { count: rows.length });
  });

  r.get('/:id', read, async (req, res) => {
    const t = await getOne({ query: q }, req, req.params.id);
    const notes = (await q(`SELECT n.kind, n.note, n.created_at, coalesce(nullif(u.display_name,''), u.username, 'ระบบ') AS by
      FROM service_ticket_notes n LEFT JOIN users u ON u.id=n.created_by WHERE n.ticket_id=$1 ORDER BY n.created_at`, [t.ticket_id])).rows;
    const history = t.equipment_id ? (await q(`SELECT ticket_id, ticket_no, status, category, symptom, created_at FROM service_tickets
      WHERE equipment_id=$1 AND ticket_id<>$2 ORDER BY created_at DESC LIMIT 5`, [t.equipment_id, t.ticket_id])).rows : [];
    ok(req, res, {
      ...toApi(t, { contact: canHandle(req.user) }),
      notes: notes.map((n) => ({ kind: n.kind, note: n.note, by: n.by, at: n.created_at })),
      history: history.map((h) => ({ ticketId: h.ticket_id, ticketNo: h.ticket_no, status: h.status, statusName: TICKET_STATUS[h.status], categoryName: TICKET_CATEGORIES[h.category], symptom: h.symptom.slice(0, 120), createdAt: h.created_at })),
      statusUrl: `${base(req)}/report.html?s=${t.public_token}`,
    });
  });

  r.post('/', handle, async (req, res) => {
    const b = req.body || {};
    const f = readForm(b, ApiError);
    const channel = ['PHONE', 'WALKIN', 'WEB'].includes(b.channel) ? b.channel : 'PHONE';
    let e = null;
    if (UUID_RE.test(s(b.equipmentId))) {
      e = (await q(`${EQ_BRIEF} WHERE e.equipment_id=$1`, [s(b.equipmentId)])).rows[0];
      if (!e || (req.user.province_ids && !inScope(req.user, e.province_id))) throw new ApiError(422, 'VALIDATION_ERROR', 'ไม่พบเครื่องนี้ในจังหวัดที่คุณดูแล');
    }
    let provinceId = e?.province_id ?? (Number.isInteger(b.provinceId) ? b.provinceId : null);
    if (req.user.province_ids && !inScope(req.user, provinceId)) provinceId = req.user.province_ids[0];
    const ai = b.useAi === false ? null : await tryTriage({ symptom: f.symptom, typeName: e?.type_name, assetTag: e?.asset_tag }, 30000);
    const row = await tx(async (c) => {
      const no = await nextNo(c);
      const t = (await c.query(`INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
          reporter_unit, category, priority, symptom, ai_suggestion, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ticket_id`,
      [no, token(18), e?.equipment_id || null, e ? e.asset_tag : s(b.assetTagText).slice(0, 60), provinceId, channel, f.name, f.phone, f.unit,
        f.category || ai?.category || 'OTHER', f.priority || ai?.priority || 'MEDIUM', f.symptom,
        ai ? { category: ai.category, priority: ai.priority, summary: ai.summary, tips: ai.tips, model: ai.model, at: new Date() } : null, req.user.id])).rows[0];
      await c.query(`INSERT INTO service_ticket_notes (ticket_id, kind, note, created_by) VALUES ($1,'STATUS',$2,$3)`,
        [t.ticket_id, `รับแจ้งทาง${CHANNEL_TH[channel]}`, req.user.id]);
      await audit(c, req, { action: 'CREATE', entity: 'ServiceTicket', recordId: t.ticket_id, target: `${no}${e ? ` · ${e.asset_tag}` : ''}`, detail: { channel } });
      if (ai) await audit(c, req, { action: 'AI_SUGGEST', entity: 'AI', target: `วิเคราะห์ใบแจ้งปัญหาเครื่อง · ${no}`, detail: { feature: 'ticket_triage', model: ai.model, ms: ai.ms } });
      return getOne(c, req, t.ticket_id);
    });
    notifyNewTicket(req, row, e);
    ok(req, res, toApi(row), 201);
  });

  r.patch('/:id', handle, async (req, res) => {
    const b = req.body || {};
    const out = await tx(async (c) => {
      const t = await getOne(c, req, req.params.id);
      if (b.rowVersion !== undefined && Number(b.rowVersion) !== t.row_version) throw new ApiError(409, 'VERSION_CONFLICT', 'มีผู้อื่นแก้ใบแจ้งนี้ก่อนหน้า กรุณาโหลดใหม่');
      const sets = [], vals = [t.ticket_id], notes = [];
      const set = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
      let status = t.status;
      if (b.assignToMe === true || (b.assignedTo !== undefined && b.assignedTo !== t.assigned_to)) {
        const uid = b.assignToMe === true ? req.user.id : (b.assignedTo === null ? null : Number(b.assignedTo));
        if (uid !== null) {
          const u = (await c.query('SELECT id, role, province_ids, coalesce(nullif(display_name,\'\'), username) AS name FROM users WHERE id=$1 AND NOT disabled', [uid])).rows[0];
          if (!u || !hasPerm(u, 'equipment.operational')) throw new ApiError(422, 'VALIDATION_ERROR', 'ผู้รับมอบหมายต้องเป็นผู้ดูแลอุปกรณ์ที่ใช้งานอยู่');
          notes.push(['ASSIGN', `มอบหมายให้ ${u.name}`]);
        } else notes.push(['ASSIGN', 'ยกเลิกการมอบหมาย']);
        set('assigned_to', uid); set('assigned_at', uid ? new Date() : null);
        if (uid && t.status === 'NEW' && !b.status) status = 'ASSIGNED';
      }
      if (b.status && b.status !== t.status) {
        if (!(TICKET_NEXT[t.status] || []).includes(b.status)) throw new ApiError(422, 'INVALID_TRANSITION', `เปลี่ยนจาก "${TICKET_STATUS[t.status]}" เป็น "${TICKET_STATUS[b.status] || b.status}" ไม่ได้`);
        status = b.status;
      }
      if (b.category !== undefined && b.category !== t.category) { if (!TICKET_CATEGORIES[b.category]) throw new ApiError(422, 'VALIDATION_ERROR', 'หมวดไม่ถูกต้อง'); set('category', b.category); }
      if (b.priority !== undefined && b.priority !== t.priority) { if (!TICKET_PRIORITY[b.priority]) throw new ApiError(422, 'VALIDATION_ERROR', 'ความเร่งด่วนไม่ถูกต้อง'); set('priority', b.priority); }
      const resolution = b.resolution !== undefined ? s(b.resolution).slice(0, 2000) : t.resolution;
      if (b.resolution !== undefined) set('resolution', resolution);
      if (status !== t.status) {
        if (status === 'RESOLVED' && resolution.length < 3) throw new ApiError(422, 'VALIDATION_ERROR', 'บันทึกวิธีแก้ไขก่อนปิดเรื่อง');
        if (status === 'RESOLVED') {
          const miss = [];
          if (hasAppt(t.resolve_mode) && !(t.appt_start_at && t.appt_done_at)) miss.push('วัน/เวลาเริ่มและเสร็จตามนัด');
          if (hasSpare(t.resolve_mode) && !((t.spare_equipment_id || t.spare_tag_text) && t.spare_placed_at)) miss.push('เครื่อง Spare และเวลาที่วาง');
          if (miss.length) throw new ApiError(422, 'VALIDATION_ERROR', `${RESOLVE_MODE[t.resolve_mode]}: บันทึก${miss.join(' และ ')}ในแบบฟอร์มแก้ปัญหาก่อน`);
          if (!t.fixed_at) set('fixed_at', new Date());
        }
        if (status === 'CLOSED') {
          if (!canApprove(req.user)) throw new ApiError(403, 'FORBIDDEN', 'ปิดงาน (อนุมัติคำตอบ) ได้เฉพาะผู้ดูแลระบบหรือผู้จัดการครุภัณฑ์');
          if (hasSpare(t.resolve_mode) && !t.device_returned_at && !t.permanent_approved_at) throw new ApiError(422, 'VALIDATION_ERROR', 'ยังไม่ได้นำเครื่องที่ส่งซ่อมคืนและเก็บเครื่อง Spare กลับ (หรือบันทึกอนุมัติเปลี่ยนทดแทนถาวร)');
          if (!t.user_confirmed_at) throw new ApiError(422, 'VALIDATION_ERROR', 'ยังไม่ได้บันทึกการยืนยันผลกับผู้แจ้ง');
          set('approved_at', new Date()); set('approved_by', req.user.id);
        }
        if (status === 'CANCELLED' && s(b.note).length < 3) throw new ApiError(422, 'VALIDATION_ERROR', 'ระบุเหตุผลที่ยกเลิก');
        set('status', status);
        if (status === 'RESOLVED') set('resolved_at', new Date());
        if (status === 'CLOSED') set('closed_at', new Date());
        if (status === 'IN_PROGRESS' && !t.assigned_to && !sets.some((x) => x.startsWith('assigned_to'))) { set('assigned_to', req.user.id); set('assigned_at', new Date()); }
        notes.push(['STATUS', `${TICKET_STATUS[t.status]} → ${TICKET_STATUS[status]}`]);
      }
      if (s(b.note)) notes.push(['NOTE', s(b.note).slice(0, 2000)]);
      if (!sets.length && !notes.length) throw new ApiError(400, 'NO_CHANGE', 'ไม่มีอะไรเปลี่ยน');
      if (sets.length) await c.query(`UPDATE service_tickets SET ${sets.join(',')}, updated_at=now(), row_version=row_version+1 WHERE ticket_id=$1`, vals);
      for (const [kind, note] of notes) await c.query('INSERT INTO service_ticket_notes (ticket_id, kind, note, created_by) VALUES ($1,$2,$3,$4)', [t.ticket_id, kind, note, req.user.id]);
      const after = await getOne(c, req, t.ticket_id);
      await audit(c, req, { action: status !== t.status ? 'STATUS_CHANGE' : 'UPDATE', entity: 'ServiceTicket', recordId: t.ticket_id, target: t.ticket_no,
        before: { status: t.status, assignedTo: t.assigned_to, category: t.category, priority: t.priority },
        after: { status: after.status, assignedTo: after.assigned_to, category: after.category, priority: after.priority } });
      return after;
    });
    ok(req, res, toApi(out));
  });

  /** แบบฟอร์มแก้ปัญหา: รูปแบบการแก้ ผู้แก้ เวลาแต่ละขั้น เครื่อง Spare สาเหตุ วิธีแก้ หมายเหตุ
   *  ส่งเฉพาะช่องที่เปลี่ยน · เวลาที่บันทึกครั้งแรกจะลงไทม์ไลน์ให้อัตโนมัติ · กันแก้ทับด้วย rowVersion */
  r.put('/:id/work', handle, async (req, res) => {
    const b = req.body || {};
    const out = await tx(async (c) => {
      const t = await getOne(c, req, req.params.id);
      if (b.rowVersion !== undefined && Number(b.rowVersion) !== t.row_version) throw new ApiError(409, 'VERSION_CONFLICT', 'มีผู้อื่นแก้ใบแจ้งนี้ก่อนหน้า กรุณาโหลดใหม่');
      if (['CLOSED', 'CANCELLED'].includes(t.status)) throw new ApiError(409, 'TICKET_CLOSED', 'ใบแจ้งนี้ปิดแล้ว แก้แบบฟอร์มไม่ได้');
      const errors = [], sets = [], vals = [t.ticket_id], notes = [], changed = {};
      const set = (col, v, key) => { vals.push(v); sets.push(`${col}=$${vals.length}`); if (key) changed[key] = true; };
      const txt = (key, col, max) => { if (b[key] === undefined) return; const v = s(b[key]); if (v.length > max) errors.push(`${key} ยาวเกิน ${max} ตัวอักษร`); else if (v !== (t[col] || '')) set(col, v, key); };
      if (b.mode !== undefined && b.mode !== t.resolve_mode) {
        if (!RESOLVE_MODE[b.mode]) errors.push('รูปแบบการแก้ปัญหาไม่ถูกต้อง');
        else { set('resolve_mode', b.mode, 'mode'); notes.push(['STATUS', `รูปแบบการแก้: ${RESOLVE_MODE[b.mode]}`]); }
      }
      txt('resolverOrg', 'resolver_org', 200); txt('resolverName', 'resolver_name', 150); txt('cause', 'cause', 2000); txt('remark', 'remark', 2000);
      txt('permanentDocNo', 'permanent_doc_no', 60);
      if (b.resolverPhone !== undefined) { if (!PHONE_RE.test(s(b.resolverPhone))) errors.push('เบอร์โทรผู้แก้ปัญหาไม่ถูกรูปแบบ'); else txt('resolverPhone', 'resolver_phone', 40); }
      if (b.remoteTool !== undefined) { const v = s(b.remoteTool); if (v && !REMOTE_TOOLS.includes(v)) errors.push('โปรแกรมรีโมทไม่ถูกต้อง'); else if (v !== t.remote_tool) set('remote_tool', v, 'remoteTool'); }
      if (b.hasServiceSheet !== undefined && !!b.hasServiceSheet !== t.has_service_sheet) set('has_service_sheet', !!b.hasServiceSheet, 'hasServiceSheet');
      if (b.callbackHours !== undefined) {
        const v = b.callbackHours === null || b.callbackHours === '' ? null : Number(b.callbackHours);
        if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 720)) errors.push('เวลาแจ้งกลับผู้แจ้ง 1–720 ชั่วโมง');
        else if (v !== t.callback_hours) set('callback_hours', v, 'callbackHours');
      }
      if (b.resolution !== undefined) { const v = s(b.resolution); if (v.length > 2000) errors.push('วิธีแก้ไขยาวเกิน 2000 ตัวอักษร'); else if (v !== t.resolution) set('resolution', v, 'resolution'); }
      // เวลาแต่ละขั้น
      const now = Date.now() + 5 * 60000;
      const times = {};
      for (const [k, col] of Object.entries(WORK_TIMES)) {
        times[k] = t[col] ? new Date(t[col]) : null;
        if (b[k] === undefined) continue;
        if (b[k] === null || b[k] === '') { if (t[col]) { set(col, null, k); times[k] = null; } continue; }
        const d = new Date(String(b[k]));
        if (Number.isNaN(d.getTime())) { errors.push(`${WORK_TIME_TH[k]}: วันเวลาไม่ถูกต้อง`); continue; }
        if (k !== 'apptStartAt' && d.getTime() > now) { errors.push(`${WORK_TIME_TH[k]}: ต้องไม่เป็นเวลาในอนาคต`); continue; }
        if (d < new Date(t.created_at) - 60000) { errors.push(`${WORK_TIME_TH[k]}: ก่อนเวลารับแจ้งไม่ได้`); continue; }
        times[k] = d;
        if (!t[col] || new Date(t[col]).getTime() !== d.getTime()) {
          set(col, d, k);
          if (!t[col]) notes.push(['STATUS', `${WORK_TIME_TH[k]} ${d.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' })}`]);
        }
      }
      const order = [['vendorNotifiedAt', 'workStartedAt'], ['workStartedAt', 'fixedAt'], ['apptStartAt', 'apptDoneAt'], ['sparePlacedAt', 'deviceReturnedAt'], ['fixedAt', 'userConfirmedAt']];
      for (const [a, z] of order) if (times[a] && times[z] && times[z] < times[a]) errors.push(`${WORK_TIME_TH[z]} ต้องไม่ก่อน${WORK_TIME_TH[a]}`);
      if (times.apptDoneAt && times.apptDoneAt.getTime() > now) errors.push('ดำเนินการตามนัดเสร็จ: ต้องไม่เป็นเวลาในอนาคต');
      // เครื่อง Spare: หาในทะเบียน (ตามสิทธิ์จังหวัด) ไม่พบก็บันทึกเลขที่กรอกไว้
      if (b.spareTag !== undefined) {
        const tag = s(b.spareTag).slice(0, 60);
        const cur = t.spare_asset_tag || t.spare_tag_text || '';
        if (tag.toLowerCase() !== cur.toLowerCase()) {
          let se = null;
          if (tag) {
            se = (await c.query(`${EQ_BRIEF} WHERE lower(e.asset_tag)=lower($1) ORDER BY e.created_at LIMIT 1`, [tag])).rows[0];
            if (se && req.user.province_ids && !inScope(req.user, se.province_id)) se = null;
            if (se && se.equipment_id === t.equipment_id) errors.push('เครื่อง Spare ต้องไม่ใช่เครื่องที่แจ้งปัญหา');
          }
          set('spare_equipment_id', se?.equipment_id || null, 'spareTag'); set('spare_tag_text', se ? '' : tag);
          if (tag) notes.push(['STATUS', `เครื่อง Spare: ${se ? se.asset_tag : tag}${se ? '' : ' (ไม่พบในทะเบียน)'}`]);
        }
      }
      if (b.sameAsTicketNo !== undefined) {
        const no = s(b.sameAsTicketNo).toUpperCase().slice(0, 30);
        if (no !== (t.same_as_no || '')) {
          let id = null;
          if (no) {
            const o = (await c.query('SELECT ticket_id, province_id, created_by FROM service_tickets WHERE upper(ticket_no)=$1', [no])).rows[0];
            if (!o || (req.user.province_ids && !inScope(req.user, o.province_id) && o.created_by !== req.user.id)) errors.push(`ไม่พบใบแจ้งเลขที่ ${no}`);
            else if (o.ticket_id === t.ticket_id) errors.push('อ้างถึงใบแจ้งตัวเองไม่ได้');
            else id = o.ticket_id;
          }
          set('same_as_ticket_id', id, 'sameAsTicketNo');
        }
      }
      if (errors.length) throw new ApiError(422, 'VALIDATION_ERROR', errors.join(' · '), errors.map((m) => ({ message: m })));
      if (!sets.length) throw new ApiError(400, 'NO_CHANGE', 'ไม่มีอะไรเปลี่ยน');
      await c.query(`UPDATE service_tickets SET ${sets.join(',')}, updated_at=now(), row_version=row_version+1 WHERE ticket_id=$1`, vals);
      for (const [kind, note] of notes) await c.query('INSERT INTO service_ticket_notes (ticket_id, kind, note, created_by) VALUES ($1,$2,$3,$4)', [t.ticket_id, kind, note, req.user.id]);
      await audit(c, req, { action: 'UPDATE', entity: 'ServiceTicket', recordId: t.ticket_id, target: t.ticket_no, detail: { work: Object.keys(changed) } });
      return getOne(c, req, t.ticket_id);
    });
    ok(req, res, toApi(out));
  });

  r.post('/:id/notes', handle, async (req, res) => {
    const note = s(req.body?.note);
    if (note.length < 1 || note.length > 2000) throw new ApiError(422, 'VALIDATION_ERROR', 'บันทึก 1–2000 ตัวอักษร');
    const t = await getOne({ query: q }, req, req.params.id);
    await q('INSERT INTO service_ticket_notes (ticket_id, kind, note, created_by) VALUES ($1,\'NOTE\',$2,$3)', [t.ticket_id, note, req.user.id]);
    await q('UPDATE service_tickets SET updated_at=now() WHERE ticket_id=$1', [t.ticket_id]);
    ok(req, res, { saved: true }, 201);
  });

  r.post('/:id/triage', handle, async (req, res) => {
    const t = await getOne({ query: q }, req, req.params.id);
    if (!aiConfigured()) throw new ApiError(503, 'AI_NOT_CONFIGURED', 'ยังไม่ได้เชื่อมต่อโมเดล AI');
    if (!(await aiFeatureEnabled('ticket_triage'))) throw new ApiError(409, 'AI_DISABLED', 'ผู้ดูแลระบบปิดฟีเจอร์วิเคราะห์ใบแจ้งปัญหาอยู่');
    let ai;
    try { ai = await triageTicket({ symptom: t.symptom, typeName: t.type_name, assetTag: t.asset_tag || t.asset_tag_text }); } catch (e) { throw new ApiError(502, 'AI_UNAVAILABLE', e.message); }
    const sug = { category: ai.category, priority: ai.priority, summary: ai.summary, tips: ai.tips, model: ai.model, at: new Date() };
    await q('UPDATE service_tickets SET ai_suggestion=$2 WHERE ticket_id=$1', [t.ticket_id, sug]);
    await audit({ query: q }, req, { action: 'AI_SUGGEST', entity: 'AI', target: `วิเคราะห์ใบแจ้งปัญหาเครื่อง · ${t.ticket_no}`, detail: { feature: 'ticket_triage', model: ai.model, ms: ai.ms } });
    ok(req, res, sug);
  });

  r.post('/stickers', handle, async (req, res) => {
    const b = req.body || {};
    const tags = (Array.isArray(b.assetTags) ? b.assetTags : String(b.assetTags || '').split(/[\s,;]+/)).map((x) => s(x).slice(0, 60)).filter(Boolean).slice(0, 300);
    const params = [];
    let where;
    if (UUID_RE.test(s(b.locationId))) { params.push(s(b.locationId)); where = `e.location_id=$1`; }
    else if (tags.length) { params.push(tags.map((x) => x.toLowerCase())); where = `lower(e.asset_tag) = ANY($1)`; }
    else throw new ApiError(422, 'VALIDATION_ERROR', 'ระบุเลขครุภัณฑ์หรือสถานที่');
    const rows = (await q(`${EQ_BRIEF} WHERE ${where} AND e.lifecycle_status NOT IN ('DISPOSED','RETIRED') ORDER BY e.asset_tag LIMIT 300`, params)).rows
      .filter((e) => !req.user.province_ids || inScope(req.user, e.province_id));
    const out = [];
    for (const e of rows) {
      const t = await ensureQr({ query: q }, e.equipment_id);
      const url = `${base(req)}/report.html?t=${t}`;
      out.push({ assetTag: e.asset_tag, equipmentName: e.equipment_name, typeName: e.type_name, locationName: e.location_name, url,
        svg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
    }
    const found = new Set(rows.map((e) => e.asset_tag.toLowerCase()));
    ok(req, res, out, 200, { count: out.length, notFound: tags.filter((x) => !found.has(x.toLowerCase())) });
  });

  r.post('/qr/:equipmentId/rotate', need((u) => hasPerm(u, 'equipment.write'), 'เฉพาะผู้ดูแลทะเบียน'), async (req, res) => {
    if (!UUID_RE.test(String(req.params.equipmentId))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบอุปกรณ์');
    const e = (await q(`${EQ_BRIEF} WHERE e.equipment_id=$1`, [req.params.equipmentId])).rows[0];
    if (!e || (req.user.province_ids && !inScope(req.user, e.province_id))) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบอุปกรณ์');
    await q('UPDATE equipment SET qr_token=$2 WHERE equipment_id=$1', [e.equipment_id, token()]);
    await audit({ query: q }, req, { action: 'UPDATE', entity: 'Equipment', recordId: e.equipment_id, target: e.asset_tag, detail: { qrRotated: true } });
    ok(req, res, { rotated: true });
  });
  return r;
}
