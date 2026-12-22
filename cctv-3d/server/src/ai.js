// ฟีเจอร์ AI (FR-48) — เรียกโมเดลผ่าน API รูปแบบ OpenAI (/v1/chat/completions) ใช้ได้ทั้ง Ollama, vLLM ในกรม หรือบริการภายนอก
//   GET   /ai/status                 สถานะการเชื่อมต่อ และฟีเจอร์ที่ผู้ใช้คนนี้ใช้ได้
//   PATCH /ai/settings/:feature      เปิด/ปิดทีละฟีเจอร์ (Central Admin)
//   POST  /ai/excel-map              AI-01 อ่านหัวคอลัมน์ Excel แล้วเสนอการจับคู่ (ใช้พจนานุกรมก่อน AI)
//   POST  /ai/excel-map/apply        เขียนไฟล์ใหม่ตามการจับคู่ที่ผู้ใช้ยืนยัน แล้วนำไปนำเข้าตามปกติ
//   POST  /ai/ask                    AI-02 ถาม-ตอบ: AI เลือกเครื่องมือ → ระบบเรียก API เดิมด้วยสิทธิ์ของผู้ถาม → AI สรุปคำตอบ
//   GET   /ai/summary                AI-03 สรุปภาพรวมให้ผู้บริหาร (Central Admin) ตรวจตัวเลขทุกตัวกับข้อมูลต้นทาง
//   POST  /ai/plan-points            AI-04 อ่านภาพผังแล้วเสนอจุดติดตั้งฉบับร่าง (Central Admin)
// กติกาทุกฟีเจอร์: ตัดข้อมูลอ่อนไหวก่อนส่งให้โมเดล · ผลเป็นฉบับร่างให้ผู้ใช้ยืนยัน · บันทึก Audit (ฟีเจอร์ รุ่นโมเดล ผู้ใช้) · ปิดได้ทันที
import express from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { q } from './db.js';
import { config } from './config.js';
import { hasPerm } from './auth.js';
import { isCentralAdmin } from './changes.js';
import { TH_COLS, thHeaderKey } from './excel-th.js';
import { swHeaderKey, SW_LABELS } from './software.js';

export const AI_FEATURES = ['excel_map', 'qa', 'summary', 'plan_vision', 'ticket_triage'];
export const FEATURE_TH = { excel_map: 'จับคู่คอลัมน์ Excel', qa: 'ถาม-ตอบทะเบียน', summary: 'สรุปรายงานผู้บริหาร', plan_vision: 'อ่านผังที่เป็นภาพ', ticket_triage: 'วิเคราะห์ใบแจ้งปัญหาเครื่อง' };

// ------------------------------------------------------------------ ตัดข้อมูลอ่อนไหว (C-01)
const IP_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const MAC_RE = /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const IP_ONE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const EMAIL_ONE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE_RE = /(?<!\d)0\d{1,2}[-\s]?\d{3}[-\s]?\d{3,4}(?!\d)/g;
/** แทน IP / MAC / อีเมล / เบอร์โทร ในข้อความด้วยป้ายกำกับ */
export const scrub = (s) => String(s ?? '').replace(EMAIL_RE, '<อีเมล>').replace(MAC_RE, '<MAC>').replace(IP_RE, '<IP>').replace(PHONE_RE, '<โทรศัพท์>');
const SENSITIVE_KEY = /^(ip|ipAddress|ips|mac|userName|userPosition|licenseAccount|account|phone|email|holder|password|token|gatewayToken|matchNote|username|changedBy|createdBy|updatedBy|requestedBy|approvedBy|displayName)$/i;
/** ลบคีย์อ่อนไหวและรหัสภายในออกจากผลลัพธ์ API ก่อนส่งให้โมเดล แล้วตัดข้อความอ่อนไหวที่เหลือ */
export function sanitize(v, depth = 0) {
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitize(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (SENSITIVE_KEY.test(k) || /Id$|^id$|Uuid$/.test(k) || x === null || x === '' || x === undefined) continue;
      o[k] = sanitize(x, depth + 1);
    }
    return o;
  }
  return typeof v === 'string' ? scrub(v).slice(0, 300) : v;
}
/** ค่าตัวอย่างในคอลัมน์ Excel: ส่งเฉพาะ "รูปแบบ" ไม่ส่งชื่อคนหรือข้อความจริง */
export function sampleShape(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (IP_ONE.test(t)) return '<IP>';
  if (EMAIL_ONE.test(t)) return '<อีเมล>';
  if (/^0\d{8,9}$|^0\d{1,2}-\d{3}-\d{3,4}$/.test(t)) return '<โทรศัพท์>';
  if (/^\d{4}-\d{2}-\d{2}/.test(t) || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(t)) return t.slice(0, 10);
  if (/^[A-Za-z0-9.\-/_:]{1,20}$/.test(t) && /\d/.test(t)) return t;
  if (/^\d+(\.\d+)?$/.test(t)) return t;
  return `<ข้อความ ${[...t].length} ตัวอักษร>`;
}

// ------------------------------------------------------------------ เรียกโมเดล
const aiConf = () => ({
  baseUrl: (process.env.AI_BASE_URL || '').replace(/\/+$/, ''),
  model: process.env.AI_MODEL || '',
  visionModel: process.env.AI_VISION_MODEL || process.env.AI_MODEL || '',
  apiKey: process.env.AI_API_KEY || '',
  gcpAuth: process.env.AI_AUTH === 'gcp',
  timeoutMs: Number(process.env.AI_TIMEOUT_MS || 90000),
});
// Gemini บน Vertex AI: ใช้ token ของ service account ที่รันแอป (ขอจาก metadata server) ไม่ต้องเก็บ API key
let gcpTok = { value: '', exp: 0 };
async function gcpToken() {
  if (gcpTok.value && Date.now() < gcpTok.exp) return gcpTok.value;
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!res.ok) throw new Error(`ขอ token ของ service account ไม่สำเร็จ (HTTP ${res.status})`);
  const j = await res.json();
  gcpTok = { value: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 300) - 120) * 1000 };
  return gcpTok.value;
}
async function authHeader(c) {
  if (c.gcpAuth) return { Authorization: `Bearer ${await gcpToken()}` };
  return c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {};
}
export const aiConfigured = () => { const c = aiConf(); return !!(c.baseUrl && c.model); };

/** แยก JSON ก้อนแรกออกจากคำตอบ (บางโมเดลใส่ข้อความหรือ ``` มาด้วย) */
export function parseJson(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const a = t.indexOf(open), b = t.lastIndexOf(close);
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* ลองแบบถัดไป */ } }
  }
  return null;
}

async function chat(messages, { json = false, vision = false } = {}) {
  const c = aiConf();
  const model = vision ? c.visionModel : c.model;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), c.timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(`${c.baseUrl}/chat/completions`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', ...(await authHeader(c)) },
      body: JSON.stringify({ model, messages, temperature: 0, stream: false, ...(json ? { response_format: { type: 'json_object' } } : {}) }),
    });
    if (!res.ok) throw new Error(`โมเดลตอบกลับ HTTP ${res.status}`);
    const j = await res.json();
    const text = j?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('โมเดลตอบกลับในรูปแบบที่ไม่รู้จัก');
    return { text, model: j.model || model, ms: Date.now() - t0 };
  } catch (e) {
    throw Object.assign(new Error(e.name === 'AbortError' ? 'โมเดล AI ตอบช้าเกินกำหนด' : `เรียกโมเดล AI ไม่สำเร็จ: ${e.message}`), { aiError: true });
  } finally { clearTimeout(timer); }
}

// ------------------------------------------------------------------ ตรวจตัวเลขในคำตอบ
const numsIn = (s) => (String(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((n) => n.replace(/,/g, '').replace(/\.0+$/, ''));
/** ตัวเลขทุกตัวในคำตอบต้องมีอยู่ในข้อมูลต้นทาง (ยกเว้น 0–10 ที่มักเป็นลำดับหรือคำทั่วไป และปี พ.ศ./ค.ศ.) */
export function numbersVerified(answer, ...sources) {
  const allowed = new Set(sources.flatMap((s) => numsIn(typeof s === 'string' ? s : JSON.stringify(s))));
  const bad = numsIn(answer).filter((n) => !allowed.has(n) && !(Number(n) <= 10) && !/^(19|20|25)\d{2}$/.test(n));
  return { ok: bad.length === 0, unknown: [...new Set(bad)] };
}

// ------------------------------------------------------------------ เครื่องมือของ AI-02 (เรียก API เดิมด้วยสิทธิ์ของผู้ถาม)
const LC = ['PLANNED', 'ORDERED', 'RECEIVED', 'IN_STOCK', 'DEPLOYED', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED', 'DISPOSED'];
const OPS = ['ONLINE', 'OFFLINE', 'WARNING', 'ERROR', 'UNKNOWN'];
const TOOLS = {
  dashboard: { th: 'ภาพรวมจำนวนครุภัณฑ์ตามสถานะ ประเภท และหมวด', args: '{}' },
  equipment_search: { th: 'ค้นหา/นับครุภัณฑ์ กรองตามคำค้น จังหวัด สถานะ Life cycle สถานะการทำงาน รหัสประเภท', args: '{"q":"คำค้น","province":"ชื่อจังหวัด","lifecycleStatus":"' + LC.join('|') + '","operationalStatus":"' + OPS.join('|') + '","equipmentType":"รหัสประเภท เช่น C, CAM"}' },
  license_expiry: { th: 'จำนวน License ที่หมดอายุแล้วและจะหมดใน 30/90 วัน', args: '{}' },
  software_search: { th: 'ค้นหาทะเบียนซอฟต์แวร์/License ตามชื่อซอฟต์แวร์ ยี่ห้อ หรือจังหวัด', args: '{"q":"คำค้น","province":"ชื่อจังหวัด"}' },
  alerts: { th: 'อุปกรณ์ที่ดับหรือมีการแจ้งเตือนอยู่ตอนนี้ รายอาคาร', args: '{}' },
  tickets: { th: 'ใบแจ้งปัญหาเครื่อง (Service Desk): จำนวนตามสถานะ เรื่องค้าง เรื่องเร่งด่วน และรายการล่าสุด', args: '{"status":"OPEN|NEW|IN_PROGRESS|WAITING|RESOLVED|CLOSED","q":"คำค้น เช่น เลขครุภัณฑ์ หรือเลขที่ใบแจ้ง"}' },
};
async function callApi(req, path) {
  const res = await fetch(`http://127.0.0.1:${req.socket.localPort || config.port}${path}`, {
    headers: { Cookie: req.headers.cookie || '', 'X-Requested-With': 'cctv3d' },
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error?.message || j?.error || `HTTP ${res.status}`);
  return j;
}
async function runTool(req, name, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  const str = (v, n = 80) => String(v ?? '').trim().slice(0, n);
  let provinceId = '';
  if (a.province) {
    const list = (await callApi(req, '/api/provinces')) || [];
    const p = (Array.isArray(list) ? list : list.data || []).find((x) => String(x.name).includes(str(a.province)) || str(a.province).includes(String(x.name)));
    if (p) provinceId = String(p.id);
  }
  const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined)).toString();
  switch (name) {
    case 'dashboard': {
      const d = (await callApi(req, '/api/v1/dashboard')).data;
      return { kpi: d.kpi, byLifecycle: d.byLifecycle, byOperational: d.byOperational, byCategory: d.byCategory, byType: d.byType };
    }
    case 'equipment_search': {
      const p = { q: str(a.q), provinceId, pageSize: 20,
        lifecycleStatus: LC.includes(a.lifecycleStatus) ? a.lifecycleStatus : '',
        operationalStatus: OPS.includes(a.operationalStatus) ? a.operationalStatus : '',
        equipmentType: str(a.equipmentType, 12) };
      const r = await callApi(req, `/api/v1/equipment?${qs(p)}`);
      return { total: r.meta?.pagination?.total ?? (r.data || []).length, filter: { ...p, province: a.province || '' }, items: r.data };
    }
    case 'license_expiry': { const d = (await callApi(req, '/api/v1/software/expiry?limit=10')).data; return d; }
    case 'software_search': {
      const r = await callApi(req, `/api/v1/software?${qs({ q: str(a.q), provinceId, limit: 20 })}`);
      return { total: r.meta?.total ?? (r.data || []).length, items: r.data };
    }
    case 'alerts': return callApi(req, '/api/alerts');
    case 'tickets': {
      const st = ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED', 'CANCELLED', 'OPEN'].includes(String(a.status || '').toUpperCase()) ? String(a.status).toUpperCase() : 'OPEN';
      const [stats, list] = await Promise.all([callApi(req, '/api/v1/tickets/stats'), callApi(req, `/api/v1/tickets?${qs({ status: st, q: str(a.q, 60), limit: 20 })}`)]);
      return { stats: stats.data, tickets: (list.data || []).map((t) => ({ ticketNo: t.ticketNo, status: t.statusName, category: t.categoryName, priority: t.priorityName,
        assetTag: t.equipment?.assetTag || t.assetTagText, equipmentName: t.equipment?.equipmentName, location: t.equipment?.locationName, createdAt: t.createdAt })) };
    }
    default: return null;
  }
}

// ------------------------------------------------------------------ Excel (AI-01)
const XLSX_MAGIC = (b) => b && b[0] === 0x50 && b[1] === 0x4b;
const cellText = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if (Array.isArray(v.richText)) return v.richText.map((x) => x.text).join('');
    return '';
  }
  return String(v);
};
function excelTargets(kind) {
  if (kind === 'software') return Object.entries(SW_LABELS).map(([key, label]) => ({ key, label }));
  return TH_COLS.filter(([, k]) => !k.startsWith('_')).map(([label, key]) => ({ key, label }));
}
const headerKey = (kind, text) => {
  if (kind === 'software') { const k = swHeaderKey(text); return k === 'password' ? '__password' : k; }
  return thHeaderKey(text);
};
/** หาชีตและแถวหัวตาราง: แถวที่มีข้อความมากที่สุดใน 8 แถวแรกของแต่ละชีต */
function findHeader(wb) {
  let best = null;
  wb.eachSheet((ws) => {
    for (let r = 1; r <= Math.min(ws.rowCount, 8); r++) {
      const cells = [];
      ws.getRow(r).eachCell((c, ci) => { const t = cellText(c.value).trim(); if (t) cells.push([ci, t]); });
      const textual = cells.filter(([, t]) => !/^[\d.,\-/ ]+$/.test(t)).length;
      if (textual >= 2 && (!best || textual > best.score)) best = { ws, row: r, cells, score: textual };
    }
  });
  return best;
}
async function loadXlsx(buf) {
  if (!XLSX_MAGIC(buf)) throw Object.assign(new Error('ต้องเป็นไฟล์ .xlsx'), { status: 400, code: 'VALIDATION_ERROR' });
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw Object.assign(new Error('อ่านไฟล์ Excel ไม่ได้'), { status: 400, code: 'VALIDATION_ERROR' }); }
  return wb;
}

// ------------------------------------------------------------------ AI-05 วิเคราะห์ใบแจ้งปัญหาเครื่อง
export const TICKET_CATEGORIES = { HARDWARE: 'ตัวเครื่อง/อุปกรณ์', SOFTWARE: 'โปรแกรม', NETWORK: 'เครือข่าย/อินเทอร์เน็ต', PRINTER: 'เครื่องพิมพ์', ACCOUNT: 'บัญชีผู้ใช้/รหัสผ่าน', POWER: 'ไฟฟ้า/UPS', CCTV: 'กล้องวงจรปิด', OTHER: 'อื่น ๆ' };
export const TICKET_PRIORITY = { LOW: 'ไม่เร่งด่วน', MEDIUM: 'ปกติ', HIGH: 'เร่งด่วน', CRITICAL: 'วิกฤต (กระทบหลายคน/งานบริการ)' };
export const aiFeatureEnabled = async (f) => !!(await q('SELECT enabled FROM ai_settings WHERE feature=$1', [f])).rows[0]?.enabled;
/** อ่านอาการที่ผู้ใช้พิมพ์ (ตัดข้อมูลอ่อนไหวก่อน) แล้วเสนอหมวด ความเร่งด่วน สรุปสั้น และขั้นตอนที่ผู้ใช้ลองทำเองได้อย่างปลอดภัย
 *  ส่งเฉพาะอาการ + ประเภทเครื่อง ไม่ส่งชื่อ/เบอร์ผู้แจ้ง เลขครุภัณฑ์ หรือสถานที่ */
const TAG_LIKE = /(?<![\w])[A-Za-z\u0E01-\u0E2E]{1,8}[.\-/]?\d[\w.\-/]{2,}/g;
export async function triageTicket({ symptom, typeName = '', assetTag = '' }) {
  let text = scrub(symptom);
  if (assetTag) text = text.split(assetTag).join('<เลขครุภัณฑ์>');
  text = text.replace(TAG_LIKE, '<รหัส>').slice(0, 1500);
  const r = await chat([
    { role: 'system', content: `คุณช่วยคัดกรองใบแจ้งปัญหาคอมพิวเตอร์และอุปกรณ์ไอทีของหน่วยงานราชการ ตอบเป็น JSON เท่านั้น
หมวด: ${Object.entries(TICKET_CATEGORIES).map(([k, v]) => `${k}=${v}`).join(', ')}
ความเร่งด่วน: LOW=ไม่เร่งด่วน, MEDIUM=ปกติ, HIGH=ใช้งานไม่ได้ 1 เครื่อง, CRITICAL=กระทบหลายคนหรืองานบริการประชาชน
tips = ขั้นตอนที่ผู้ใช้ทั่วไปลองทำเองได้อย่างปลอดภัย 0–4 ข้อ (ห้ามแนะนำให้เปิดฝาเครื่อง แก้ registry ลงโปรแกรมเอง หรือส่งรหัสผ่าน)
รูปแบบ: {"category":"...","priority":"...","summary":"สรุปอาการ 1 ประโยค","tips":["..."]}` },
    { role: 'user', content: `ประเภทเครื่อง: ${scrub(typeName).slice(0, 80) || 'ไม่ทราบ'}\nอาการที่แจ้ง: ${text}` },
  ], { json: true });
  const j = parseJson(r.text) || {};
  return {
    category: TICKET_CATEGORIES[j.category] ? j.category : 'OTHER',
    priority: TICKET_PRIORITY[j.priority] ? j.priority : 'MEDIUM',
    summary: scrub(j.summary || '').slice(0, 200),
    tips: (Array.isArray(j.tips) ? j.tips : []).slice(0, 4).map((t) => scrub(t).trim().slice(0, 160)).filter(Boolean),
    model: r.model, ms: r.ms,
  };
}

// ------------------------------------------------------------------ Router
export function createAiRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes, files: 1, fields: 5 } });
  const uploadImg = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 } });
  const central = (req) => isCentralAdmin(req.user);
  const allowed = (req, f) => ({
    excel_map: hasPerm(req.user, 'equipment.write'),
    qa: !!req.user,
    summary: central(req),
    plan_vision: central(req),
    ticket_triage: hasPerm(req.user, 'equipment.operational'),
  })[f];

  // จำกัด 20 คำขอต่อนาทีต่อผู้ใช้ กันเครื่อง GPU ถูกใช้หนักเกิน
  const hits = new Map();
  const rate = (req, _res, next) => {
    const k = req.user?.id ?? req.ip, now = Date.now();
    const arr = (hits.get(k) || []).filter((t) => now - t < 60000);
    if (arr.length >= 20) return next(new ApiError(429, 'AI_RATE_LIMIT', 'เรียกใช้ AI ถี่เกินไป กรุณารอสักครู่'));
    arr.push(now); hits.set(k, arr); return next();
  };
  const enabledMap = async () => Object.fromEntries((await q('SELECT feature, enabled FROM ai_settings')).rows.map((x) => [x.feature, x.enabled]));
  const need = (feature) => async (req, _res, next) => {
    try {
      if (!req.user) return next(new ApiError(401, 'UNAUTHENTICATED', 'กรุณาเข้าสู่ระบบ'));
      if (!allowed(req, feature)) return next(new ApiError(403, 'FORBIDDEN', `ไม่มีสิทธิ์ใช้ ${FEATURE_TH[feature]}`));
      if (!aiConfigured()) return next(new ApiError(503, 'AI_NOT_CONFIGURED', 'ยังไม่ได้เชื่อมต่อโมเดล AI (ตั้งค่า AI_BASE_URL และ AI_MODEL)'));
      if (!(await enabledMap())[feature]) return next(new ApiError(409, 'AI_DISABLED', `ผู้ดูแลระบบปิดฟีเจอร์ ${FEATURE_TH[feature]} อยู่ ระบบยังทำงานแบบปกติได้ครบ`));
      return next();
    } catch (e) { return next(e); }
  };
  const aiAudit = (req, feature, { target = '', model = '', ms = 0, detail = {} } = {}) =>
    audit({ query: q }, req, { action: 'AI_SUGGEST', entity: 'AI', target: `${FEATURE_TH[feature]}${target ? ` · ${target}` : ''}`,
      detail: { feature, model, ms, ...detail } });
  const wrapAi = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (e) { next(e.aiError ? new ApiError(502, 'AI_UNAVAILABLE', e.message) : e); }
  };

  r.get('/status', async (req, res) => {
    const en = await enabledMap();
    const c = aiConf();
    ok(req, res, {
      configured: aiConfigured(), provider: c.gcpAuth ? 'vertex' : 'openai-compatible', model: c.model || null, visionModel: c.visionModel || null, canManage: central(req),
      features: Object.fromEntries(AI_FEATURES.map((f) => [f, { name: FEATURE_TH[f], enabled: !!en[f], allowed: !!allowed(req, f) }])),
    });
  });

  r.patch('/settings/:feature', async (req, res) => {
    if (!central(req)) throw new ApiError(403, 'FORBIDDEN', 'เปิด/ปิดฟีเจอร์ AI ได้เฉพาะ Central Admin');
    const f = req.params.feature;
    if (!AI_FEATURES.includes(f)) throw new ApiError(404, 'NOT_FOUND', 'ไม่พบฟีเจอร์นี้');
    if (typeof req.body?.enabled !== 'boolean') throw new ApiError(400, 'VALIDATION_ERROR', 'enabled ต้องเป็น true/false');
    await q('UPDATE ai_settings SET enabled=$2, updated_by=$3, updated_at=now() WHERE feature=$1', [f, req.body.enabled, req.user.username]);
    await audit({ query: q }, req, { action: 'UPDATE', entity: 'AiSetting', recordId: f, target: FEATURE_TH[f],
      before: { enabled: !req.body.enabled }, after: { enabled: req.body.enabled } });
    ok(req, res, { feature: f, enabled: req.body.enabled });
  });

  // ---------------------------------------------------------------- AI-01
  r.post('/excel-map', need('excel_map'), rate, upload.single('file'), wrapAi(async (req, res) => {
    const kind = req.body?.kind === 'software' ? 'software' : 'equipment';
    if (kind === 'software' && !central(req)) throw new ApiError(403, 'FORBIDDEN', 'นำเข้าทะเบียนซอฟต์แวร์ได้เฉพาะ Central Admin');
    if (!req.file) throw new ApiError(400, 'VALIDATION_ERROR', 'ไม่พบไฟล์');
    const wb = await loadXlsx(req.file.buffer);
    const h = findHeader(wb);
    if (!h) throw new ApiError(422, 'TEMPLATE_INVALID', 'ไม่พบแถวหัวตารางใน 8 แถวแรก');
    const targets = excelTargets(kind);
    const cols = h.cells.map(([index, header]) => {
      const key = headerKey(kind, header);
      const samples = [];
      for (let rr = h.row + 1; rr <= Math.min(h.ws.rowCount, h.row + 30) && samples.length < 3; rr++) {
        const v = sampleShape(cellText(h.ws.getRow(rr).getCell(index).value));
        if (v && !samples.includes(v)) samples.push(v);
      }
      return { index, header, key: key === '__password' ? null : key, password: key === '__password', source: key ? 'dictionary' : 'none', samples };
    });
    const unknown = cols.filter((c) => !c.key && !c.password);
    let model = '', ms = 0;
    if (unknown.length) {
      const used = new Set(cols.map((c) => c.key).filter(Boolean));
      const free = targets.filter((t) => !used.has(t.key));
      const prompt = `จับคู่หัวคอลัมน์ Excel กับช่องข้อมูลของระบบทะเบียน${kind === 'software' ? 'ซอฟต์แวร์' : 'ครุภัณฑ์'}
ช่องข้อมูลที่ยังว่าง (key: ความหมาย):
${free.map((t) => `- ${t.key}: ${t.label}`).join('\n')}
คอลัมน์ที่ต้องจับคู่ (ค่าตัวอย่างแสดงเฉพาะรูปแบบ):
${unknown.map((c) => `- คอลัมน์ ${c.index}: "${scrub(c.header).slice(0, 60)}" ตัวอย่าง ${JSON.stringify(c.samples)}`).join('\n')}
ตอบเป็น JSON เท่านั้น: {"mapping":[{"column":เลขคอลัมน์,"key":"key หรือ null ถ้าไม่ตรงช่องใด","confidence":0 ถึง 1}]}
ห้ามใช้ key ซ้ำ ไม่แน่ใจให้ตอบ null`;
      const out = await chat([{ role: 'system', content: 'คุณช่วยจับคู่หัวคอลัมน์ไฟล์ Excel ภาษาไทยกับช่องข้อมูลของระบบ ตอบเป็น JSON ตามรูปแบบที่กำหนดเท่านั้น' },
        { role: 'user', content: prompt }], { json: true });
      model = out.model; ms = out.ms;
      const j = parseJson(out.text);
      const taken = new Set(used);
      for (const m of Array.isArray(j?.mapping) ? j.mapping : []) {
        const c = unknown.find((x) => x.index === Number(m.column));
        const key = typeof m.key === 'string' ? m.key : null;
        if (!c || !key || taken.has(key) || !free.some((t) => t.key === key)) continue;
        const conf = Math.max(0, Math.min(1, Number(m.confidence) || 0));
        taken.add(key);
        Object.assign(c, { key, source: 'ai', confidence: conf, unsure: conf < 0.6 });
      }
    }
    await aiAudit(req, 'excel_map', { target: req.file.originalname, model, ms,
      detail: { kind, columns: cols.length, unknown: unknown.length, suggested: cols.filter((c) => c.source === 'ai').map((c) => ({ header: scrub(c.header).slice(0, 60), key: c.key, confidence: c.confidence })) } });
    ok(req, res, { kind, sheet: h.ws.name, headerRow: h.row, targets, columns: cols, model: model || null });
  }));

  r.post('/excel-map/apply', need('excel_map'), upload.single('file'), async (req, res) => {
    const kind = req.body?.kind === 'software' ? 'software' : 'equipment';
    if (kind === 'software' && !central(req)) throw new ApiError(403, 'FORBIDDEN', 'นำเข้าทะเบียนซอฟต์แวร์ได้เฉพาะ Central Admin');
    if (!req.file) throw new ApiError(400, 'VALIDATION_ERROR', 'ไม่พบไฟล์');
    let mapping;
    try { mapping = JSON.parse(req.body?.mapping || '{}'); } catch { throw new ApiError(400, 'VALIDATION_ERROR', 'mapping ไม่ถูกรูปแบบ'); }
    const labels = Object.fromEntries(excelTargets(kind).map((t) => [t.key, t.label]));
    const keys = Object.values(mapping).filter(Boolean);
    if (keys.some((k) => !labels[k])) throw new ApiError(400, 'VALIDATION_ERROR', 'มีช่องข้อมูลที่ไม่รู้จัก');
    if (new Set(keys).size !== keys.length) throw new ApiError(400, 'VALIDATION_ERROR', 'จับคู่ช่องข้อมูลเดียวกันซ้ำหลายคอลัมน์');
    const wb = await loadXlsx(req.file.buffer);
    const h = findHeader(wb);
    if (!h) throw new ApiError(422, 'TEMPLATE_INVALID', 'ไม่พบแถวหัวตาราง');
    const ws = h.ws;
    // คอลัมน์รหัสผ่าน: ล้างค่าทิ้งทั้งคอลัมน์ (ระบบไม่นำเข้าและไม่เก็บรหัสผ่าน)
    for (const [ci, text] of h.cells) {
      if (headerKey(kind, text) === '__password') {
        for (let rr = h.row; rr <= ws.rowCount; rr++) ws.getRow(rr).getCell(ci).value = null;
      }
    }
    for (const [ci] of h.cells) {
      const k = mapping[String(ci)];
      ws.getRow(h.row).getCell(ci).value = k ? labels[k] : null;
    }
    if (h.row > 1) ws.spliceRows(1, h.row - 1);
    if (kind === 'equipment' && ws.name !== 'อุปกรณ์' && !wb.getWorksheet('อุปกรณ์')) ws.name = 'อุปกรณ์';
    await audit({ query: q }, req, { action: 'AI_APPLY', entity: 'AI', target: `${FEATURE_TH.excel_map} · ${req.file.originalname}`,
      detail: { feature: 'excel_map', kind, mapping } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="mapped.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  // ---------------------------------------------------------------- AI-02
  r.post('/ask', need('qa'), rate, wrapAi(async (req, res) => {
    const question = String(req.body?.question || '').trim();
    if (!question || question.length > 500) throw new ApiError(400, 'VALIDATION_ERROR', 'คำถามต้องยาว 1–500 ตัวอักษร');
    const qClean = scrub(question);
    // บทสนทนาก่อนหน้า (ให้ถามต่อได้ เช่น "แล้วภูเก็ตล่ะ") เก็บที่เบราว์เซอร์ ส่งมาไม่เกิน 6 ข้อความล่าสุด และตัดข้อมูลอ่อนไหวทุกครั้ง
    const history = (Array.isArray(req.body?.history) ? req.body.history : []).slice(-6)
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .map((m) => ({ role: m.role, content: scrub(m.content).slice(0, 800) }));
    const convo = history.length ? `บทสนทนาก่อนหน้า:\n${history.map((m) => `${m.role === 'user' ? 'ผู้ใช้' : 'ผู้ช่วย'}: ${m.content}`).join('\n')}\n\n` : '';
    const plan = await chat([
      { role: 'system', content: `คุณช่วยเลือกเครื่องมือดึงข้อมูลจากระบบ SATS (ทะเบียนครุภัณฑ์ของกรมธนารักษ์) ตอบเป็น JSON เท่านั้น
ถ้าคำถามล่าสุดเป็นการถามต่อจากบทสนทนาก่อนหน้า ให้เติมเงื่อนไขที่ขาดจากบทสนทนา (เช่น จังหวัด สถานะ ประเภท)
เครื่องมือ:
${Object.entries(TOOLS).map(([k, t]) => `- ${k}: ${t.th} · args ${t.args}`).join('\n')}
รูปแบบคำตอบ: {"tool":"ชื่อเครื่องมือ","args":{...}} หรือ {"tool":"none"} ถ้าเป็นคำทักทาย คำถามวิธีใช้ หรือไม่เกี่ยวกับข้อมูลในระบบ` },
      { role: 'user', content: `${convo}คำถามล่าสุด: ${qClean}` },
    ], { json: true });
    const p = parseJson(plan.text) || {};
    const tool = TOOLS[p.tool] ? p.tool : 'none';
    if (tool === 'none') {
      // คุยทั่วไป/ทักทาย: ให้ AI ตอบสั้น ๆ แต่ห้ามมีตัวเลขข้อมูล ถ้ามีตัวเลขที่ไม่ได้มาจากคำถาม ใช้ข้อความแม่แบบแทน
      const fallback = 'ผมช่วยตอบเรื่องข้อมูลในระบบ SATS ได้ เช่น จำนวนครุภัณฑ์ตามจังหวัดหรือสถานะ อุปกรณ์ที่ดับอยู่ License ที่ใกล้หมดอายุ หรือค้นหาซอฟต์แวร์ ลองพิมพ์ถามได้เลยครับ';
      let answer = fallback, model = plan.model, ms = plan.ms;
      try {
        const small = await chat([
          { role: 'system', content: 'คุณคือผู้ช่วยของระบบ SATS (ระบบติดตามครุภัณฑ์อัจฉริยะ กรมธนารักษ์) ตอบภาษาไทยสุภาพ สั้นไม่เกิน 3 ประโยค ห้ามระบุตัวเลขหรือข้อมูลครุภัณฑ์ใด ๆ เพราะคำถามนี้ยังไม่ได้ดึงข้อมูลจากระบบ ถ้าคำถามไม่เกี่ยวกับงานครุภัณฑ์ ให้บอกสุภาพว่าช่วยได้เฉพาะเรื่องในระบบ แล้วยกตัวอย่างคำถามที่ถามได้' },
          ...history, { role: 'user', content: qClean },
        ]);
        const t = scrub(small.text).trim().slice(0, 800);
        if (t && numbersVerified(t, qClean).ok) answer = t;
        model = small.model; ms += small.ms;
      } catch { /* ใช้ข้อความแม่แบบ */ }
      await aiAudit(req, 'qa', { target: qClean.slice(0, 80), model, ms, detail: { question: qClean, tool, answer } });
      return ok(req, res, { answer, tool, verified: true, model });
    }
    let data;
    try { data = await runTool(req, tool, p.args); } catch (e) { throw new ApiError(400, 'AI_TOOL_FAILED', `ดึงข้อมูลไม่สำเร็จ: ${e.message}`); }
    const safe = sanitize(data);
    const ctx = JSON.stringify(safe).slice(0, 8000);
    const ans = await chat([
      { role: 'system', content: 'คุณคือผู้ช่วยของระบบ SATS ตอบคำถามเป็นภาษาไทยแบบสนทนา สั้น กระชับ ใช้เฉพาะตัวเลขและข้อมูลที่ให้มาเท่านั้น ห้ามเดาหรือแต่งตัวเลข ถ้าข้อมูลไม่พอให้ตอบว่าไม่พบข้อมูล' },
      ...history,
      { role: 'user', content: `คำถาม: ${qClean}\nข้อมูลจากระบบ (${TOOLS[tool].th}):\n${ctx}` },
    ]);
    const answer = scrub(ans.text).trim().slice(0, 2000);
    const v = numbersVerified(answer, safe, qClean);
    await aiAudit(req, 'qa', { target: qClean.slice(0, 80), model: ans.model, ms: plan.ms + ans.ms,
      detail: { question: qClean, tool, args: p.args || {}, answer: answer.slice(0, 1000), verified: v.ok, unknownNumbers: v.unknown, dataSent: ctx.slice(0, 4000) } });
    // ข้อมูลดิบที่ส่งให้ AI ไม่ส่งกลับไปที่หน้าจอผู้ใช้ เก็บไว้ใน Audit Log (dataSent) ให้ผู้ดูแลตรวจย้อนหลัง
    ok(req, res, { answer, tool, toolName: TOOLS[tool].th, verified: v.ok, unknownNumbers: v.unknown, model: ans.model });
  }));

  // ---------------------------------------------------------------- AI-03
  r.get('/summary', need('summary'), rate, wrapAi(async (req, res) => {
    const [dash, exp, health] = await Promise.all([
      callApi(req, '/api/v1/dashboard'), callApi(req, '/api/v1/software/expiry?limit=1'), callApi(req, '/api/v1/health/summary').catch(() => null)]);
    const k = dash.data.kpi;
    const facts = [
      ['ครุภัณฑ์ทั้งหมด (ไม่รวมจำหน่าย)', k.totalAssets], ['ติดตั้งใช้งาน', k.deployed], ['ส่งซ่อม', k.inMaintenance],
      ['อุปกรณ์ดับหรือมีการแจ้งเตือน', k.offlineAlert], ['ประกันหมดใน 90 วัน', k.warrantyExpiring90d], ['ประกันหมดแล้ว', k.warrantyExpired],
      ['ความครบถ้วนของข้อมูล (%)', k.dataCompleteness], ['สัดส่วนอุปกรณ์ที่ตรวจสถานะได้ (%)', k.monitoringCoverage],
      ['License หมดอายุแล้ว', exp.data?.expired], ['License หมดใน 30 วัน', exp.data?.d30],
      ...(health?.data?.checks || []).filter((c) => c.count > 0).slice(0, 8).map((c) => [`ปัญหาที่ตรวจพบ: ${c.title || c.code}`, c.count]),
    ].filter(([, v]) => v !== null && v !== undefined).map(([label, value]) => ({ label: scrub(label), value }));
    const factText = facts.map((f) => `- ${f.label}: ${f.value}`).join('\n');
    const out = await chat([
      { role: 'system', content: 'เขียนสรุปสถานการณ์ครุภัณฑ์สำหรับผู้บริหารเป็นภาษาไทย 1–2 ย่อหน้า ใช้เฉพาะตัวเลขในรายการที่ให้มา ห้ามคำนวณหรือแต่งตัวเลขใหม่ เน้นเรื่องที่ควรดำเนินการ' },
      { role: 'user', content: `ข้อมูล ณ วันนี้:\n${factText}` },
    ]);
    let text = scrub(out.text).trim().slice(0, 3000);
    const v = numbersVerified(text, facts);
    // ตัวเลขไม่ตรงข้อมูลต้นทาง = ไม่ใช้ข้อความของ AI แสดงสรุปจากแม่แบบแทน (เกณฑ์ AI-03 ตัวเลขต้องตรง 100%)
    const fallback = !v.ok;
    if (fallback) text = `สรุปจากข้อมูลในระบบ: ${facts.map((f) => `${f.label} ${Number(f.value).toLocaleString('th-TH')}`).join(' · ')}`;
    await aiAudit(req, 'summary', { model: out.model, ms: out.ms, detail: { facts: facts.length, verified: v.ok, unknownNumbers: v.unknown, fallback } });
    ok(req, res, { text, facts, verified: v.ok, fallback, unknownNumbers: v.unknown, model: out.model, at: new Date().toISOString() });
  }));

  // ---------------------------------------------------------------- AI-04
  r.post('/plan-points', need('plan_vision'), rate, uploadImg.single('image'), wrapAi(async (req, res) => {
    const f = req.file;
    if (!f) throw new ApiError(400, 'VALIDATION_ERROR', 'ไม่พบไฟล์ภาพ');
    const isPng = f.buffer[0] === 0x89 && f.buffer[1] === 0x50, isJpg = f.buffer[0] === 0xff && f.buffer[1] === 0xd8;
    if (!isPng && !isJpg) throw new ApiError(400, 'VALIDATION_ERROR', 'รองรับเฉพาะภาพ PNG หรือ JPEG');
    const url = `data:image/${isPng ? 'png' : 'jpeg'};base64,${f.buffer.toString('base64')}`;
    const out = await chat([
      { role: 'system', content: 'คุณอ่านผังพื้นอาคารสำนักงาน หาตำแหน่งจุดติดตั้งอุปกรณ์ (ตัวเลขหรือรหัสจุดในวงกลมหรือกรอบเล็ก) และป้ายโซน (เช่น 1A1, 1B2) ตอบเป็น JSON เท่านั้น' },
      { role: 'user', content: [
        { type: 'text', text: 'ตอบรูปแบบ {"points":[{"label":"เลขหรือรหัสจุด","x":0-1,"y":0-1}],"zones":[{"label":"รหัสโซน","x":0-1,"y":0-1}]} โดย x,y เป็นสัดส่วนจากมุมซ้ายบนของภาพ ไม่ต้องอ่านตารางหรือข้อความอื่น' },
        { type: 'image_url', image_url: { url } },
      ] },
    ], { json: true, vision: true });
    const j = parseJson(out.text) || {};
    const clean = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 500).map((p) => ({
      label: String(p?.label ?? '').trim().slice(0, 20),
      x: Math.round(Math.max(0, Math.min(1, Number(p?.x))) * 10000) / 10000,
      y: Math.round(Math.max(0, Math.min(1, Number(p?.y))) * 10000) / 10000,
    })).filter((p) => p.label && Number.isFinite(p.x) && Number.isFinite(p.y) && /^[\p{L}\p{N}.\-/]+$/u.test(p.label) && !IP_ONE.test(p.label));
    const points = clean(j.points), zones = clean(j.zones);
    await aiAudit(req, 'plan_vision', { target: f.originalname, model: out.model, ms: out.ms, detail: { bytes: f.size, points: points.length, zones: zones.length } });
    ok(req, res, { points, zones, model: out.model });
  }));

  return r;
}
