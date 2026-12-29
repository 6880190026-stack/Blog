import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { config } from './config.js';
import { q, tx } from './db.js';
import { store, keys, toNodeStream } from './storage.js';
import {
  loadUser, requireRole, csrfGuard, canSeeProvince, createSession, destroySession, verifyPassword, hashPassword,
  checkPasswordPolicy, loginBlocked, loginFailed, loginOk, ROLES, hasPerm, LOGIN_MAX_FAILS,
  newTotpSecret, verifyTotp, newRecoveryCodes, recoveryHash, mfaRequired, hashToken,
} from './auth.js';
import { archiveSoon } from './audit-archive.js';
import { createAssetRouter, applyAutomatedStatus } from './assets.js';
import { createOpsRouter, siteAssetDevices } from './ops.js';
import { createAgentRouter, isAgent, pingViaAgent, commandViaAgent, processPingResult } from './agent.js';
import { normalizeRegister, validateRegister, emptyRegister } from '../public/js/register.js';
import { readRegisterXlsx, writeRegisterXlsx } from './excel.js';
import * as gateway from './gateway.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SITE_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/;

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, extra });
const intParam = (v, name = 'id') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, `${name} ไม่ถูกต้อง`);
  return n;
};

async function audit(req, action, { siteId = null, target = '', detail = {} } = {}) {
  await q('INSERT INTO audit_log (user_id, username, site_id, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [req.user?.id ?? null, req.user?.username ?? '', siteId, action, String(target).slice(0, 200), detail, req.ip || '']);
}

/** โหลดไซต์ที่ผู้ใช้มีสิทธิ์เห็น ไม่มีสิทธิ์ = 404 (ไม่บอกว่ามีอยู่) */
async function getSite(req, idParam) {
  const id = intParam(idParam);
  const r = await q(`SELECT s.*, p.name AS province_name FROM sites s JOIN provinces p ON p.id=s.province_id
                     WHERE s.id=$1 AND NOT s.archived`, [id]);
  const site = r.rows[0];
  if (!site || !canSeeProvince(req.user, site.province_id)) throw httpError(404, 'ไม่พบไซต์');
  return site;
}

async function currentRegister(siteId, client = { query: q }) {
  const r = await client.query('SELECT version, data, created_at FROM site_registers WHERE site_id=$1 ORDER BY version DESC LIMIT 1', [siteId]);
  return r.rows[0] || null;
}

async function saveRegister(client, siteId, data, source, userId, objectKey = null, version = null) {
  const v = version ?? ((await client.query('SELECT coalesce(max(version),0)+1 AS v FROM site_registers WHERE site_id=$1', [siteId])).rows[0].v);
  await client.query('INSERT INTO site_registers (site_id, version, data, source, object_key, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
    [siteId, v, data, source, objectKey, userId]);
  return v;
}

const publicSite = (s) => ({
  id: s.id, code: s.code, name: s.name, address: s.address, province_id: s.province_id, province_name: s.province_name,
  gateway_configured: !!s.gateway_url || !!s.agent_token_hash, gateway_url: s.gateway_url, has_gateway_token: !!s.gateway_token, created_at: s.created_at,
  agent_configured: !!s.agent_token_hash, agent_seen_at: s.agent_seen_at ?? null, agent_info: s.agent_info ?? null, last_report_at: s.last_report_at ?? null,
});

function sniffImage(buf, name) {
  const head = buf.subarray(0, 512);
  if (head[0] === 0x89 && head.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  const text = buf.subarray(0, 4096).toString('utf8');
  if (/\.svg$/i.test(name) && /<svg[\s>]/i.test(text)) return 'image/svg+xml';
  return null;
}
const isXlsx = (buf) => buf[0] === 0x50 && buf[1] === 0x4b; // zip

function validateGatewayUrl(u) {
  if (!u) return '';
  let url;
  try { url = new URL(u); } catch { throw httpError(400, 'gateway_url ไม่ถูกรูปแบบ'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'gateway_url ต้องเป็น http หรือ https');
  return url.toString().replace(/\/+$/, '');
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': [
        "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
        `frame-src 'self' ${config.streamOrigins}`.trim(), "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
      ].join('; '),
    });
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.use(loadUser);
  app.use('/api', csrfGuard);

  const planUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxPlanBytes, files: 1, fields: 5 } });
  const excelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes, files: 1, fields: 5 } });

  // ---------------------------------------------------------------- สถานะระบบ
  app.get('/api/health', async (_req, res) => {
    const out = { db: false, storage: false };
    try { await q('SELECT 1'); out.db = true; } catch { /* รายงานด้านล่าง */ }
    try { await store.health(); out.storage = true; } catch { /* รายงานด้านล่าง */ }
    res.status(out.db && out.storage ? 200 : 503).json(out);
  });

  // ---------------------------------------------------------------- ล็อกอิน
  const LOCKED = 'ล็อกอินผิดหลายครั้ง กรุณารอ 15 นาที';
  /** นับครั้งที่ผิดและบันทึก ครบเกณฑ์ = บันทึกการล็อกบัญชีด้วย */
  const failLogin = async (req, key, username, action, userId = null) => {
    const n = await loginFailed(key);
    await q('INSERT INTO audit_log (user_id, username, action, ip) VALUES ($1,$2,$3,$4)', [userId, username.slice(0, 100), action, req.ip || '']);
    if (n === LOGIN_MAX_FAILS) {
      await q("INSERT INTO audit_log (user_id, username, action, target, ip) VALUES ($1,$2,'login_locked',$3,$4)",
        [userId, username.slice(0, 100), `ผิด ${n} ครั้งใน 15 นาที ล็อก 15 นาที`, req.ip || '']);
    }
  };
  const finishLogin = async (req, res, u, detail = {}) => {
    await loginOk(`${req.ip}|${u.username.toLowerCase()}`);
    await createSession(res, u.id);
    await q('UPDATE users SET last_login_at=now() WHERE id=$1', [u.id]);
    req.user = u;
    await audit(req, 'login', { detail });
    archiveSoon();
    return { id: u.id, username: u.username, display_name: u.display_name, role: u.role };
  };
  const issuer = () => (config.mfaIssuer || 'CCTV3D กรมธนารักษ์');

  app.post('/api/auth/login', async (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (await loginBlocked(key)) return res.status(429).json({ error: LOCKED });
    const u = (await q('SELECT * FROM users WHERE lower(username)=lower($1) AND NOT disabled', [username])).rows[0];
    if (!u || !(await verifyPassword(password, u.password_hash))) {
      await failLogin(req, key, username, 'login_failed', u?.id ?? null);
      return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    }
    if (!mfaRequired(u)) return res.json(await finishLogin(req, res, u));
    // ขั้นที่ 2: ใส่รหัส 6 หลักจากแอป Authenticator (ตั้งครั้งแรก = สร้าง secret ให้สแกน)
    const ticket = crypto.randomBytes(32).toString('base64url');
    const enroll = !u.mfa_enabled_at;
    const secret = enroll ? newTotpSecret() : null;
    await q("INSERT INTO mfa_tickets (token_hash, user_id, secret, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')", [hashToken(ticket), u.id, secret]);
    if (!enroll) return res.json({ mfa: 'verify', ticket });
    const uri = `otpauth://totp/${encodeURIComponent(`${issuer()}:${u.username}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer())}&algorithm=SHA1&digits=6&period=30`;
    const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.json({ mfa: 'enroll', ticket, secret, uri, qr: `data:image/svg+xml;base64,${Buffer.from(qr).toString('base64')}` });
  });

  app.post('/api/auth/mfa', async (req, res) => {
    const ticket = String(req.body?.ticket || '');
    const code = String(req.body?.code || '').trim();
    const t = (await q(`SELECT t.*, u.username FROM mfa_tickets t JOIN users u ON u.id=t.user_id
      WHERE t.token_hash=$1 AND t.expires_at > now() AND NOT u.disabled`, [hashToken(ticket)])).rows[0];
    if (!t) return res.status(401).json({ error: 'หมดเวลายืนยันตัวตน กรุณาเข้าสู่ระบบใหม่', restart: true });
    const key = `${req.ip}|${t.username.toLowerCase()}`;
    if (await loginBlocked(key) || t.attempts >= 5) {
      await q('DELETE FROM mfa_tickets WHERE token_hash=$1', [t.token_hash]);
      return res.status(429).json({ error: LOCKED, restart: true });
    }
    const u = (await q('SELECT * FROM users WHERE id=$1', [t.user_id])).rows[0];
    let how = null, step = null, recovery = null;
    if (t.secret) {
      step = verifyTotp(t.secret, code);
      if (step != null) how = 'enrolled';
    } else if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
      step = verifyTotp(u.mfa_secret, code, u.mfa_last_step);
      if (step != null) how = 'totp';
    } else if ((u.mfa_recovery || []).includes(recoveryHash(code))) {
      how = 'recovery';
    }
    if (!how) {
      await q('UPDATE mfa_tickets SET attempts=attempts+1 WHERE token_hash=$1', [t.token_hash]);
      await failLogin(req, key, u.username, 'mfa_failed', u.id);
      return res.status(401).json({ error: 'รหัสยืนยันไม่ถูกต้อง' });
    }
    await q('DELETE FROM mfa_tickets WHERE token_hash=$1', [t.token_hash]);
    req.user = u;
    if (how === 'enrolled') {
      const rc = newRecoveryCodes();
      recovery = rc.codes;
      await q('UPDATE users SET mfa_secret=$1, mfa_enabled_at=now(), mfa_last_step=$2, mfa_recovery=$3 WHERE id=$4', [t.secret, step, rc.hashes, u.id]);
      await audit(req, 'mfa_enrolled');
    } else if (how === 'totp') {
      await q('UPDATE users SET mfa_last_step=$1 WHERE id=$2', [step, u.id]);
    } else {
      await q('UPDATE users SET mfa_recovery=array_remove(mfa_recovery, $1) WHERE id=$2', [recoveryHash(code), u.id]);
      await audit(req, 'mfa_recovery_used', { detail: { remaining: (u.mfa_recovery || []).length - 1 } });
    }
    const out = await finishLogin(req, res, u, { mfa: how });
    res.json({ ...out, ...(recovery ? { recovery } : {}) });
  });

  app.post('/api/auth/logout', async (req, res) => {
    if (req.user) await audit(req, 'logout');
    await destroySession(req, res);
    res.json({ ok: true });
  });
  app.get('/api/auth/me', requireRole('viewer'), (req, res) => res.json({
    ...req.user,
    perms: ['equipment.write', 'equipment.lifecycle', 'equipment.assign', 'equipment.operational', 'refdata.write', 'audit.read', 'inventory.request', 'inventory.manage']
      .filter((p) => hasPerm(req.user, p)),
  }));
  app.post('/api/auth/password', requireRole('viewer'), async (req, res) => {
    const { current, next: pw } = req.body || {};
    const u = (await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id])).rows[0];
    if (!(await verifyPassword(String(current || ''), u.password_hash))) throw httpError(400, 'รหัสผ่านเดิมไม่ถูกต้อง');
    const bad = checkPasswordPolicy(pw);
    if (bad) throw httpError(400, bad);
    await q('UPDATE users SET password_hash=$1 WHERE id=$2', [await hashPassword(pw), req.user.id]);
    await audit(req, 'password_changed');
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- จังหวัด / ไซต์
  app.get('/api/provinces', requireRole('viewer'), async (req, res) => {
    const r = await q(`SELECT p.id, p.name, count(s.id)::int AS site_count FROM provinces p
                       LEFT JOIN sites s ON s.province_id=p.id AND NOT s.archived
                       GROUP BY p.id ORDER BY p.sort_order, p.name`);
    res.json(r.rows.filter((p) => canSeeProvince(req.user, p.id)));
  });

  app.get('/api/sites', requireRole('viewer'), async (req, res) => {
    const pid = req.query.province ? intParam(req.query.province, 'province') : null;
    const r = await q(`SELECT s.*, p.name AS province_name,
                         (SELECT jsonb_array_length(data->'cameras') FROM site_registers r WHERE r.site_id=s.id ORDER BY version DESC LIMIT 1) AS camera_count
                       FROM sites s JOIN provinces p ON p.id=s.province_id
                       WHERE NOT s.archived AND ($1::int IS NULL OR s.province_id=$1) ORDER BY p.sort_order, s.name`, [pid]);
    res.json(r.rows.filter((s) => canSeeProvince(req.user, s.province_id)).map((s) => ({ ...publicSite(s), camera_count: s.camera_count ?? 0 })));
  });

  app.post('/api/sites', requireRole('admin'), async (req, res) => {
    const b = req.body || {};
    const provinceId = intParam(b.province_id, 'province_id');
    if (!canSeeProvince(req.user, provinceId)) throw httpError(403, 'ไม่มีสิทธิ์ในจังหวัดนี้');
    const code = String(b.code || '').trim();
    if (!SITE_CODE.test(code)) throw httpError(400, 'รหัสไซต์ใช้ A–Z, 0–9, - หรือ _ ยาว 2–40 ตัว');
    const name = String(b.name || '').trim().slice(0, 200);
    if (!name) throw httpError(400, 'ต้องระบุชื่อไซต์');
    const floors = Math.trunc(Number(b.floors || 1));
    const width = Number(b.width_m || 60), depth = Number(b.depth_m || 30);
    if (!(floors >= 1 && floors <= 200)) throw httpError(400, 'จำนวนชั้นต้องเป็น 1–200');
    if (!(width > 0 && depth > 0 && width <= 5000 && depth <= 5000)) throw httpError(400, 'ขนาดผังไม่ถูกต้อง');
    const gw = validateGatewayUrl(String(b.gateway_url || '').trim());
    const site = await tx(async (c) => {
      const s = (await c.query(`INSERT INTO sites (province_id, code, name, address, gateway_url, gateway_token)
                                VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [provinceId, code, name, String(b.address || '').slice(0, 500), gw, String(b.gateway_token || '')])).rows[0];
      await saveRegister(c, s.id, emptyRegister(floors, width, depth), 'create', req.user.id, null, 1);
      return s;
    }).catch((e) => { if (e.code === '23505') throw httpError(409, `รหัสไซต์ ${code} มีอยู่แล้ว`); throw e; });
    await audit(req, 'site_created', { siteId: site.id, target: code, detail: { name, floors } });
    res.status(201).json(publicSite({ ...site, province_name: (await q('SELECT name FROM provinces WHERE id=$1', [provinceId])).rows[0].name }));
  });

  app.patch('/api/sites/:id', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const b = req.body || {};
    const name = b.name !== undefined ? String(b.name).trim().slice(0, 200) : site.name;
    const address = b.address !== undefined ? String(b.address).slice(0, 500) : site.address;
    const gw = b.gateway_url !== undefined ? validateGatewayUrl(String(b.gateway_url).trim()) : site.gateway_url;
    const token = b.gateway_token !== undefined ? String(b.gateway_token) : site.gateway_token;
    const archived = b.archived === true;
    await q('UPDATE sites SET name=$1, address=$2, gateway_url=$3, gateway_token=$4, archived=$5 WHERE id=$6',
      [name || site.name, address, gw, token, archived, site.id]);
    gateway.resetSimulation(site.id);
    await audit(req, archived ? 'site_archived' : 'site_updated', { siteId: site.id, target: site.code,
      detail: { name, gateway_url: gw, gateway_token_changed: b.gateway_token !== undefined } });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- ไซต์ในคลัง / ลบไซต์ถาวร (Central Admin ที่เห็นทุกจังหวัดเท่านั้น)
  const centralAdmin = (req, _res, next) => {
    if (req.user.province_ids) throw httpError(403, 'ทำได้เฉพาะ Central Admin ที่ดูแลทุกจังหวัด');
    next();
  };
  app.get('/api/sites-archived', requireRole('admin'), centralAdmin, async (_req, res) => {
    const r = await q(`SELECT s.id, s.code, s.name, s.created_at, p.name AS province_name FROM sites s JOIN provinces p ON p.id=s.province_id
      WHERE s.archived ORDER BY p.name, s.code`);
    res.json(r.rows);
  });
  app.post('/api/sites/:id/restore', requireRole('admin'), centralAdmin, async (req, res) => {
    const r = await q('UPDATE sites SET archived=false WHERE id=$1 AND archived RETURNING code', [intParam(req.params.id)]);
    if (!r.rowCount) throw httpError(404, 'ไม่พบไซต์ในคลัง');
    await audit(req, 'site_restored', { siteId: intParam(req.params.id), target: r.rows[0].code });
    res.json({ ok: true });
  });
  // ลบถาวร: ทะเบียนทุกเวอร์ชัน ผัง ประวัติดับ บันทึกซ่อม และไฟล์ในถัง ต้องพิมพ์รหัสไซต์ยืนยัน
  // ครุภัณฑ์ในทะเบียนสินทรัพย์ไม่ถูกลบ สถานที่ที่เคยเชื่อมกับไซต์นี้จะเลิกเชื่อม
  app.delete('/api/sites/:id', requireRole('admin'), centralAdmin, async (req, res) => {
    const id = intParam(req.params.id);
    const site = (await q('SELECT * FROM sites WHERE id=$1', [id])).rows[0];
    if (!site) throw httpError(404, 'ไม่พบไซต์');
    if (String(req.body?.confirm || '') !== site.code) throw httpError(400, `พิมพ์รหัสไซต์ ${site.code} ให้ตรงเพื่อยืนยันการลบ`);
    const objects = await tx(async (c) => {
      await c.query('SELECT 1 FROM sites WHERE id=$1 FOR UPDATE', [id]);
      const keys = (await c.query(`SELECT object_key FROM floor_plans WHERE site_id=$1
        UNION SELECT object_key FROM site_registers WHERE site_id=$1 AND object_key IS NOT NULL`, [id])).rows.map((r) => r.object_key);
      const counts = (await c.query(`SELECT (SELECT count(*)::int FROM site_registers WHERE site_id=$1) AS versions,
        (SELECT count(*)::int FROM floor_plans WHERE site_id=$1) AS plans, (SELECT count(*)::int FROM incidents WHERE site_id=$1) AS incidents`, [id])).rows[0];
      await c.query('DELETE FROM sites WHERE id=$1', [id]);
      await c.query(`INSERT INTO audit_log (user_id, username, site_id, action, target, detail, ip) VALUES ($1,$2,NULL,'site_deleted',$3,$4,$5)`,
        [req.user.id, req.user.username, site.code, { site_id: id, name: site.name, province_id: site.province_id, files: keys.length, ...counts }, req.ip || '']);
      return keys;
    });
    // ลบไฟล์หลังลบในฐานข้อมูลสำเร็จแล้ว ไฟล์ที่ลบไม่สำเร็จจะเหลือในถังแต่ไม่มีใครอ้างถึง
    let failed = 0;
    for (const k of objects) await store.del(k).catch((e) => { failed++; console.error(`ลบไฟล์ ${k} ไม่สำเร็จ`, e.message); });
    gateway.resetSimulation(id);
    res.json({ ok: true, code: site.code, files_deleted: objects.length - failed, files_failed: failed });
  });

  app.get('/api/sites/:id', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const reg = await currentRegister(site.id);
    const plans = (await q(`SELECT DISTINCT ON (floor) floor, id, original_name, size_bytes, uploaded_at
                            FROM floor_plans WHERE site_id=$1 ORDER BY floor, id DESC`, [site.id])).rows;
    res.json({ site: publicSite(site), version: reg.version, register: reg.data, updated_at: reg.created_at, plans });
  });

  // ---------------------------------------------------------------- ทะเบียนอุปกรณ์
  app.put('/api/sites/:id/register', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const base = Number(req.body?.base_version);
    const reg = normalizeRegister(req.body?.register);
    const { errors, warnings } = validateRegister(reg);
    if (errors.length) throw httpError(422, 'ทะเบียนไม่ผ่านการตรวจ', { errors, warnings });
    const source = req.body?.source === 'detection' ? 'detection' : 'edit';
    const v = await tx(async (c) => {
      await c.query('SELECT 1 FROM sites WHERE id=$1 FOR UPDATE', [site.id]);
      const cur = await currentRegister(site.id, c);
      if (cur.version !== base) throw httpError(409, `มีคนบันทึกเวอร์ชัน ${cur.version} ไปก่อนแล้ว กรุณาโหลดใหม่แล้วแก้อีกครั้ง`, { current_version: cur.version });
      return saveRegister(c, site.id, reg, source, req.user.id);
    });
    await audit(req, 'register_saved', { siteId: site.id, target: `v${v}`, detail: { source, cameras: reg.cameras.length } });
    res.json({ version: v, warnings });
  });

  app.post('/api/sites/:id/register/import', requireRole('admin'), excelUpload.single('file'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    if (!req.file || !isXlsx(req.file.buffer)) throw httpError(400, 'กรุณาเลือกไฟล์ .xlsx');
    let parsed;
    try { parsed = await readRegisterXlsx(req.file.buffer); } catch { throw httpError(400, 'อ่านไฟล์ Excel ไม่ได้'); }
    const reg = normalizeRegister(parsed.raw);
    const { errors, warnings } = validateRegister(reg);
    if (parsed.missingSheets.length) errors.unshift(`ไม่พบชีต: ${parsed.missingSheets.join(', ')}`);
    if (errors.length) {
      await audit(req, 'register_import_rejected', { siteId: site.id, target: req.file.originalname, detail: { errors: errors.slice(0, 20) } });
      throw httpError(422, 'นำเข้าไม่ได้', { errors, warnings });
    }
    const v = await tx(async (c) => {
      await c.query('SELECT 1 FROM sites WHERE id=$1 FOR UPDATE', [site.id]);
      const ver = (await c.query('SELECT coalesce(max(version),0)+1 AS v FROM site_registers WHERE site_id=$1', [site.id])).rows[0].v;
      const key = keys.register(site.province_name, site.code, ver);
      await store.put(key, req.file.buffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return saveRegister(c, site.id, reg, 'import', req.user.id, key, ver);
    });
    gateway.resetSimulation(site.id);
    await audit(req, 'register_imported', { siteId: site.id, target: `v${v}`,
      detail: { file: req.file.originalname, cameras: reg.cameras.length, racks: reg.racks.length } });
    res.json({ version: v, warnings, counts: { cameras: reg.cameras.length, racks: reg.racks.length, switches: reg.switches.length } });
  });

  app.get('/api/sites/:id/register/export', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const want = req.query.version ? intParam(req.query.version, 'version') : null;
    const r = want
      ? (await q('SELECT version, data FROM site_registers WHERE site_id=$1 AND version=$2', [site.id, want])).rows[0]
      : await currentRegister(site.id);
    if (!r) throw httpError(404, 'ไม่พบเวอร์ชันนี้');
    const buf = await writeRegisterXlsx(r.data, { province: site.province_name, siteCode: site.code, siteName: site.name, version: r.version });
    const fname = `device-register-${site.code}-v${r.version}.xlsx`;
    await audit(req, 'register_exported', { siteId: site.id, target: fname, detail: { version: r.version, cameras: (r.data.cameras || []).length } });
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fname}"`,
    }).send(buf);
  });

  app.get('/api/sites/:id/register/versions', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const r = await q(`SELECT r.version, r.source, r.created_at, u.username, jsonb_array_length(r.data->'cameras') AS cameras,
                         r.object_key IS NOT NULL AS has_original
                       FROM site_registers r LEFT JOIN users u ON u.id=r.created_by WHERE r.site_id=$1 ORDER BY version DESC LIMIT 200`, [site.id]);
    res.json(r.rows);
  });

  app.post('/api/sites/:id/register/restore', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const from = intParam(req.body?.version, 'version');
    const v = await tx(async (c) => {
      await c.query('SELECT 1 FROM sites WHERE id=$1 FOR UPDATE', [site.id]);
      const old = (await c.query('SELECT data FROM site_registers WHERE site_id=$1 AND version=$2', [site.id, from])).rows[0];
      if (!old) throw httpError(404, 'ไม่พบเวอร์ชันนี้');
      return saveRegister(c, site.id, old.data, 'restore', req.user.id);
    });
    await audit(req, 'register_restored', { siteId: site.id, target: `v${from} → v${v}` });
    res.json({ version: v });
  });

  // ---------------------------------------------------------------- ผังรายชั้น (ถังเก็บข้อมูล)
  app.post('/api/sites/:id/plans/:floor', requireRole('admin'), planUpload.single('file'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const floor = Number(req.params.floor);
    const reg = await currentRegister(site.id);
    if (!reg.data.floors.some((f) => f.floor === floor)) throw httpError(400, `ไซต์นี้ไม่มีชั้น ${req.params.floor}`);
    if (!req.file) throw httpError(400, 'กรุณาเลือกไฟล์ผัง');
    const type = sniffImage(req.file.buffer, req.file.originalname);
    if (!type) throw httpError(400, 'รองรับเฉพาะ SVG, PNG, JPG หรือ WEBP');
    const key = keys.plan(site.province_name, site.code, floor, req.file.originalname);
    await store.put(key, req.file.buffer, type);
    const row = (await q(`INSERT INTO floor_plans (site_id, floor, object_key, content_type, size_bytes, original_name, uploaded_by)
                          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, uploaded_at`,
      [site.id, floor, key, type, req.file.size, req.file.originalname.slice(0, 200), req.user.id])).rows[0];
    await audit(req, 'plan_uploaded', { siteId: site.id, target: `F${floor}`, detail: { file: req.file.originalname, size: req.file.size, key } });
    res.status(201).json({ floor, id: row.id, uploaded_at: row.uploaded_at });
  });

  app.get('/api/sites/:id/plans/:floor', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const floor = Number(req.params.floor);
    const p = (await q('SELECT * FROM floor_plans WHERE site_id=$1 AND floor=$2 ORDER BY id DESC LIMIT 1', [site.id, floor])).rows[0];
    if (!p) throw httpError(404, 'ชั้นนี้ยังไม่มีผัง');
    const etag = `"plan-${p.id}"`;
    if (req.get('If-None-Match') === etag) return res.status(304).end();
    const obj = await store.get(p.object_key);
    res.set({
      'Content-Type': p.content_type,
      'Cache-Control': 'private, max-age=86400',
      ETag: etag,
      // SVG ที่เปิดตรง ๆ ห้ามรันสคริปต์
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    });
    if (obj.size) res.set('Content-Length', String(obj.size));
    toNodeStream(obj.stream).on('error', () => res.destroy()).pipe(res);
  });

  // ---------------------------------------------------------------- ผนังห้องรายชั้น (ผัง 3 มิติ)
  // [[x1, y1, x2, y2], ...] หน่วยเมตร ได้จากสคริปต์แปลงผัง PDF (treasury_walls.py) ผ่าน cli import-batch
  app.get('/api/sites/:id/walls', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const rows = (await q('SELECT floor, segments FROM floor_walls WHERE site_id=$1', [site.id])).rows;
    res.json(Object.fromEntries(rows.map((r) => [r.floor, r.segments])));
  });
  app.put('/api/sites/:id/walls/:floor', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const floor = Number(req.params.floor);
    const reg = await currentRegister(site.id);
    const f = reg.data.floors.find((x) => x.floor === floor);
    if (!f) throw httpError(400, `ไซต์นี้ไม่มีชั้น ${req.params.floor}`);
    const segs = req.body?.segments;
    if (!Array.isArray(segs) || segs.length > 20000) throw httpError(400, 'segments ต้องเป็นรายการไม่เกิน 20,000 เส้น');
    const lim = Math.max(f.width_m || 0, f.depth_m || 0, 1) * 1.5;
    const clean = [];
    for (const g of segs) {
      if (!Array.isArray(g) || g.length !== 4 || !g.every((v) => Number.isFinite(v) && v >= -5 && v <= lim)) throw httpError(400, 'แต่ละเส้นต้องเป็น [x1, y1, x2, y2] หน่วยเมตรในขอบเขตผัง');
      clean.push(g.map((v) => Math.round(v * 100) / 100));
    }
    if (!clean.length) await q('DELETE FROM floor_walls WHERE site_id=$1 AND floor=$2', [site.id, floor]);
    else {
      await q(`INSERT INTO floor_walls (site_id, floor, segments, updated_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (site_id, floor) DO UPDATE SET segments=EXCLUDED.segments, updated_at=now(), updated_by=EXCLUDED.updated_by`,
      [site.id, floor, JSON.stringify(clean), req.user.id]);
    }
    await audit(req, 'walls_updated', { siteId: site.id, target: `F${floor}`, detail: { segments: clean.length } });
    res.json({ floor, segments: clean.length });
  });

  // ช่องโซนรายชั้น {"1A2": [x0, y0, x1, y1], ...} หน่วยเมตร จากป้ายโซนและเส้นแบ่งโซนในผัง (treasury_walls.py)
  app.get('/api/sites/:id/zones', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const rows = (await q('SELECT floor, rects FROM floor_zones WHERE site_id=$1', [site.id])).rows;
    res.json(Object.fromEntries(rows.map((r) => [r.floor, r.rects])));
  });
  app.put('/api/sites/:id/zones/:floor', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const floor = Number(req.params.floor);
    const reg = await currentRegister(site.id);
    const f = reg.data.floors.find((x) => x.floor === floor);
    if (!f) throw httpError(400, `ไซต์นี้ไม่มีชั้น ${req.params.floor}`);
    const z = req.body?.zones;
    if (!z || typeof z !== 'object' || Array.isArray(z) || Object.keys(z).length > 500) throw httpError(400, 'zones ต้องเป็น {รหัสโซน: [x0, y0, x1, y1]} ไม่เกิน 500 โซน');
    const lim = Math.max(f.width_m || 0, f.depth_m || 0, 1) * 1.5;
    const clean = {};
    for (const [code, r] of Object.entries(z)) {
      if (!/^[0-9A-Za-z-]{1,20}$/.test(code)) throw httpError(400, `รหัสโซน ${String(code).slice(0, 30)} ไม่ถูกต้อง`);
      if (!Array.isArray(r) || r.length !== 4 || !r.every((v) => Number.isFinite(v) && v >= -5 && v <= lim) || r[2] <= r[0] || r[3] <= r[1]) {
        throw httpError(400, `ช่องโซน ${code} ต้องเป็น [x0, y0, x1, y1] หน่วยเมตร (x1 > x0, y1 > y0)`);
      }
      clean[code.toUpperCase()] = r.map((v) => Math.round(v * 100) / 100);
    }
    if (!Object.keys(clean).length) await q('DELETE FROM floor_zones WHERE site_id=$1 AND floor=$2', [site.id, floor]);
    else {
      await q(`INSERT INTO floor_zones (site_id, floor, rects, updated_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (site_id, floor) DO UPDATE SET rects=EXCLUDED.rects, updated_at=now(), updated_by=EXCLUDED.updated_by`,
      [site.id, floor, JSON.stringify(clean), req.user.id]);
    }
    await audit(req, 'zones_updated', { siteId: site.id, target: `F${floor}`, detail: { zones: Object.keys(clean).length } });
    res.json({ floor, zones: Object.keys(clean).length });
  });

  // ---------------------------------------------------------------- ข้อมูลสด
  app.post('/api/sites/:id/ping', requireRole('operator'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const reg = await currentRegister(site.id);
    // ครุภัณฑ์ที่มี IP ในอาคารนี้ ตรวจในรอบเดียวกับกล้อง
    const assetDevices = await siteAssetDevices(site.id).catch((e) => { console.error(e); return []; });
    // Gateway แบบเชื่อมออก: ขอให้ตรวจทันทีแล้วรอผล (agent ส่งผลเข้าทะเบียนและประวัติดับเองแล้ว)
    if (isAgent(site)) {
      const rep0 = await pingViaAgent(site);
      const off = Object.entries(rep0.cameras || {}).filter(([, s0]) => s0 === 'off').map(([n]) => n);
      await audit(req, 'ping', { siteId: site.id, detail: { mode: 'agent', off: off.length, offline: off.slice(0, 100) } });
      return res.json({ ...rep0, incidents: null, at: rep0.reported_at });
    }
    let result;
    try { result = await gateway.ping(site, reg.data, [...new Set(assetDevices.map((a) => a.ip))]); }
    catch (e) { throw httpError(502, `RE-PING ไม่สำเร็จ: ${e.message}`); }
    const off = Object.entries(result.cameras).filter(([, s0]) => s0 === 'off').map(([n]) => n);
    const on = Object.values(result.cameras).filter((s0) => s0 === 'on').length;
    // บันทึกผลตรวจประจำรอบ (ระยะ B ข้อ 3)
    await audit(req, 'ping', { siteId: site.id, detail: { mode: result.mode, on, off: off.length, offline: off.slice(0, 100) } });
    // Gateway จริงส่งผลเข้าทะเบียนครุภัณฑ์ (โหมดจำลองไม่แตะทะเบียน) และประวัติดับ (SLA)
    const { assetsUpdated, incidents } = await processPingResult(site, reg.data, assetDevices, result, req.user.id);
    res.json({ ...result, assets_updated: assetsUpdated, incidents, at: new Date().toISOString() });
  });

  app.post('/api/sites/:id/cameras/:name/:action', requireRole('operator'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const action = req.params.action;
    if (!['sync-time', 'reboot', 'ptz', 'preset'].includes(action)) throw httpError(404, 'ไม่พบคำสั่ง');
    const reg = await currentRegister(site.id);
    const cam = reg.data.cameras.find((c) => c.camera_name === req.params.name);
    if (!cam) throw httpError(404, 'ไม่พบกล้องในทะเบียน');
    if (!cam.ip) throw httpError(400, 'กล้องนี้ยังไม่มี IP');
    try {
      const out = isAgent(site)
        ? await commandViaAgent(site, cam.ip, action, { pan: req.body?.pan, tilt: req.body?.tilt, zoom: req.body?.zoom, preset: req.body?.preset }, req.user.id)
        : await gateway.cameraCommand(site, cam, action, req.body || {});
      if (action !== 'ptz') await audit(req, `camera_${action}`, { siteId: site.id, target: cam.camera_name, detail: { ip: cam.ip, simulated: !!out.simulated } });
      res.json({ ok: true, simulated: !!out.simulated });
    } catch (e) {
      if (e.status) throw e;
      await audit(req, `camera_${action}_failed`, { siteId: site.id, target: cam.camera_name, detail: { error: e.message } });
      throw httpError(502, e.message);
    }
  });

  app.get('/api/sites/:id/audit', (req, res, next) => (hasPerm(req.user, 'audit.read') ? next() : requireRole('operator')(req, res, next)), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const r = await q(`SELECT at, username, action, target, detail FROM audit_log WHERE site_id=$1 ORDER BY id DESC LIMIT 200`, [site.id]);
    res.json(r.rows);
  });

  // ---------------------------------------------------------------- ผู้ใช้ (admin ที่ดูแลทุกจังหวัดเท่านั้น)
  const superAdmin = (req, _res, next) => {
    if (req.user.province_ids) throw httpError(403, 'จัดการผู้ใช้ได้เฉพาะผู้ดูแลที่เห็นทุกจังหวัด');
    next();
  };
  app.get('/api/users', requireRole('admin'), superAdmin, async (_req, res) => {
    res.json((await q(`SELECT id, username, display_name, role, province_ids, disabled, created_at, last_login_at,
      mfa_enabled_at IS NOT NULL AS mfa_enabled, coalesce(array_length(mfa_recovery, 1), 0) AS mfa_recovery_left FROM users ORDER BY username`)).rows
      .map((u) => ({ ...u, mfa_required: config.mfaRoles.includes(u.role) })));
  });
  app.post('/api/users', requireRole('admin'), superAdmin, async (req, res) => {
    const b = req.body || {};
    const username = String(b.username || '').trim();
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw httpError(400, 'ชื่อผู้ใช้ใช้ A–Z, 0–9, . _ - ยาว 3–40 ตัว');
    if (!ROLES.includes(b.role)) throw httpError(400, 'role ไม่ถูกต้อง');
    const bad = checkPasswordPolicy(b.password);
    if (bad) throw httpError(400, bad);
    const prov = Array.isArray(b.province_ids) && b.province_ids.length ? b.province_ids.map((x) => intParam(x, 'province_ids')) : null;
    const u = (await q(`INSERT INTO users (username, display_name, password_hash, role, province_ids) VALUES ($1,$2,$3,$4,$5)
                        RETURNING id, username, role, province_ids`,
      [username, String(b.display_name || username).slice(0, 100), await hashPassword(b.password), b.role, prov])
      .catch((e) => { if (e.code === '23505') throw httpError(409, 'ชื่อผู้ใช้นี้มีแล้ว'); throw e; })).rows[0];
    await audit(req, 'user_created', { target: username, detail: { role: b.role, province_ids: prov } });
    res.status(201).json(u);
  });
  app.patch('/api/users/:id', requireRole('admin'), superAdmin, async (req, res) => {
    const id = intParam(req.params.id);
    const b = req.body || {};
    const sets = [], vals = [];
    if (b.role !== undefined) { if (!ROLES.includes(b.role)) throw httpError(400, 'role ไม่ถูกต้อง'); vals.push(b.role); sets.push(`role=$${vals.length}`); }
    if (b.disabled !== undefined) {
      if (id === req.user.id && b.disabled) throw httpError(400, 'ปิดบัญชีตัวเองไม่ได้');
      vals.push(!!b.disabled); sets.push(`disabled=$${vals.length}`);
    }
    if (b.province_ids !== undefined) {
      vals.push(Array.isArray(b.province_ids) && b.province_ids.length ? b.province_ids.map((x) => intParam(x, 'province_ids')) : null);
      sets.push(`province_ids=$${vals.length}`);
    }
    if (b.password !== undefined) {
      const bad = checkPasswordPolicy(b.password); if (bad) throw httpError(400, bad);
      vals.push(await hashPassword(b.password)); sets.push(`password_hash=$${vals.length}`);
    }
    if (b.mfa_reset === true) {
      if (id === req.user.id) throw httpError(400, 'รีเซ็ต MFA ของตัวเองไม่ได้ ให้ Central Admin อีกคนทำ');
      sets.push('mfa_secret=NULL', 'mfa_enabled_at=NULL', 'mfa_last_step=NULL', 'mfa_recovery=NULL');
    }
    if (!sets.length) throw httpError(400, 'ไม่มีอะไรให้แก้');
    vals.push(id);
    const r = await q(`UPDATE users SET ${sets.join(',')} WHERE id=$${vals.length} RETURNING username`, vals);
    if (!r.rowCount) throw httpError(404, 'ไม่พบผู้ใช้');
    if (b.disabled || b.password !== undefined || b.mfa_reset === true) await q('DELETE FROM sessions WHERE user_id=$1', [id]);
    await audit(req, 'user_updated', { target: r.rows[0].username, detail: { ...b, password: b.password ? '***' : undefined } });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- Gateway แบบเชื่อมออก (agent)
  app.use('/api', createAgentRouter({ getSite, currentRegister, audit, httpError, intParam }));

  // ---------------------------------------------------------------- SLA / แจ้งเตือน / บันทึกซ่อม / รายงาน
  app.use('/api', createOpsRouter({ getSite, currentRegister, audit, httpError, intParam }));

  // ---------------------------------------------------------------- ทะเบียนสินทรัพย์ (API v1)
  app.use('/api/v1', createAssetRouter());

  // ---------------------------------------------------------------- หน้าเว็บ
  app.use('/api', (_req, res) => res.status(404).json({ error: 'ไม่พบ API' }));
  app.use(express.static(PUBLIC, { index: 'index.html', maxAge: '1h', setHeaders: (res, p) => {
    // หน้าเว็บ สไตล์ และสคริปต์: ตรวจกับเซิร์ฟเวอร์ทุกครั้ง (ETag) เพื่อให้ได้เวอร์ชันใหม่ทันทีหลัง deploy
    if (/\.(html|css|m?js)$/.test(p)) res.set('Cache-Control', 'no-cache');
  } }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof multer.MulterError) {
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'ไฟล์ใหญ่เกินกำหนด' : 'อัปโหลดไม่สำเร็จ' });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON ไม่ถูกต้อง' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'ข้อมูลใหญ่เกินกำหนด' });
    const status = err.status && err.status < 600 ? err.status : 500;
    if (status >= 500 && status !== 502) console.error(err);
    res.status(status).json({ error: status === 500 ? 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' : err.message, ...(err.extra || {}) });
  });
  return app;
}
