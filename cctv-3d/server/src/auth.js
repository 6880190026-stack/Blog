// ล็อกอินด้วย session cookie (HttpOnly, SameSite=Strict) รหัสผ่านเก็บแบบ scrypt
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { q } from './db.js';
import { config } from './config.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'cctv3d_sid';
// ลำดับสิทธิ์ของโมดูลผัง CCTV เดิม: asset_manager เทียบ operator, auditor เทียบ viewer
const ROLE_RANK = { viewer: 1, auditor: 1, operator: 2, asset_manager: 2, admin: 3 };
export const ROLES = Object.keys(ROLE_RANK);

// สิทธิ์ของโมดูลทะเบียนสินทรัพย์ (BRD ข้อ 5 และ 20)
const PERMS = {
  'equipment.read': ['admin', 'asset_manager', 'operator', 'auditor', 'viewer'],
  'equipment.write': ['admin', 'asset_manager'],
  'equipment.lifecycle': ['admin', 'asset_manager'],
  'equipment.assign': ['admin', 'asset_manager'],
  'equipment.operational': ['admin', 'asset_manager', 'operator'],
  'refdata.write': ['admin'],
  'audit.read': ['admin', 'auditor'],
  'inventory.request': ['admin', 'asset_manager', 'operator'],
  'inventory.manage': ['admin', 'asset_manager'],
};
export const hasPerm = (user, perm) => !!user && (PERMS[perm] || []).includes(user.role);
export const requirePerm = (perm) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'กรุณาเข้าสู่ระบบ' } });
  if (!hasPerm(req.user, perm)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'สิทธิ์ไม่พอสำหรับคำสั่งนี้' } });
  next();
};

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw, stored) {
  const [alg, N, r, p, salt, key] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(want, got);
}

export function checkPasswordPolicy(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร';
  if (pw.length > 200) return 'รหัสผ่านยาวเกินไป';
  return null;
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionHours * 3600 * 1000);
  await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha(token), userId, expires]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, expires, path: '/' });
}

export async function destroySession(req, res) {
  const t = readCookie(req);
  if (t) await q('DELETE FROM sessions WHERE token_hash=$1', [sha(t)]);
  res.clearCookie(COOKIE, { path: '/' });
}

function readCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** ใส่ req.user ถ้ามี session ที่ยังไม่หมดอายุ */
export async function loadUser(req, _res, next) {
  const t = readCookie(req);
  if (t) {
    const r = await q(
      `SELECT u.id, u.username, u.display_name, u.role, u.province_ids FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled`, [sha(t)]);
    req.user = r.rows[0] || null;
  }
  next();
}

export const requireRole = (role) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
  if (ROLE_RANK[req.user.role] < ROLE_RANK[role]) return res.status(403).json({ error: 'สิทธิ์ไม่พอสำหรับคำสั่งนี้' });
  next();
};

/** ผู้ใช้เข้าถึงจังหวัดนี้ได้ไหม (province_ids NULL = ทุกจังหวัด) */
export const canSeeProvince = (user, provinceId) => !user.province_ids || user.province_ids.includes(provinceId);

/** กัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมี header นี้ ซึ่งฟอร์มจากเว็บอื่นส่งมาไม่ได้ */
export function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'cctv3d') return res.status(403).json({ error: 'คำขอไม่ถูกต้อง (CSRF)' });
  next();
}

// จำกัดการล็อกอินผิด: 10 ครั้งต่อ 15 นาที ต่อ IP+ชื่อผู้ใช้ (เก็บในฐานข้อมูล ทุก instance เห็นตัวนับเดียวกัน)
export const LOGIN_MAX_FAILS = 10;
export async function loginBlocked(key) {
  const r = await q(`SELECT count FROM login_attempts WHERE key=$1 AND first_at > now() - interval '15 minutes'`, [key]);
  return (r.rows[0]?.count || 0) >= LOGIN_MAX_FAILS;
}
/** นับครั้งที่ผิด คืนจำนวนครั้งในช่วง 15 นาทีนี้ */
export async function loginFailed(key) {
  const r = await q(`INSERT INTO login_attempts (key, count, first_at) VALUES ($1, 1, now())
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN login_attempts.first_at > now() - interval '15 minutes' THEN login_attempts.count + 1 ELSE 1 END,
      first_at = CASE WHEN login_attempts.first_at > now() - interval '15 minutes' THEN login_attempts.first_at ELSE now() END
    RETURNING count`, [key]);
  return r.rows[0].count;
}
export const loginOk = (key) => q('DELETE FROM login_attempts WHERE key=$1', [key]);

// ---------------------------------------------------------------- MFA แบบ TOTP (RFC 6238: SHA-1, 30 วินาที, 6 หลัก)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0;
  const out = [];
  for (const c of clean) {
    val = (val << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
/** ตรวจรหัส 6 หลัก ยอมเวลาคลาด ±30 วินาที คืนช่วงเวลา (step) ที่ตรง หรือ null; ห้ามใช้ step เดิมซ้ำ */
export function verifyTotp(secret, code, lastStep = null, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = Math.floor(now / 30000);
  for (const step of [cur - 1, cur, cur + 1]) {
    if (lastStep != null && step <= Number(lastStep)) continue;
    if (crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(c))) return step;
  }
  return null;
}
/** รหัสสำรอง 8 ชุด รูปแบบ XXXXX-XXXXX (เก็บเฉพาะค่าแฮช) */
export function newRecoveryCodes() {
  const codes = Array.from({ length: 8 }, () => base32Encode(crypto.randomBytes(7)).slice(0, 10).replace(/^(.{5})/, '$1-'));
  return { codes, hashes: codes.map((c) => sha(c.replace('-', ''))) };
}
export const recoveryHash = (code) => sha(String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, ''));
export const mfaRequired = (u) => config.mfaRoles.includes(u.role) || !!u.mfa_enabled_at;
export const hashToken = sha;

export async function bootstrapAdmin() {
  const { username, password } = config.bootstrapAdmin;
  const n = (await q('SELECT count(*)::int AS n FROM users')).rows[0].n;
  if (n > 0) return;
  if (!username || !password) {
    console.warn('ยังไม่มีผู้ใช้ในระบบ: ตั้ง ADMIN_USERNAME และ ADMIN_PASSWORD แล้วเริ่มเซิร์ฟเวอร์ใหม่เพื่อสร้างผู้ดูแลคนแรก');
    return;
  }
  const bad = checkPasswordPolicy(password);
  if (bad) throw new Error(`ADMIN_PASSWORD: ${bad}`);
  await q("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$1,$2,'admin')", [username, await hashPassword(password)]);
  console.log(`สร้างผู้ดูแลระบบคนแรก: ${username}`);
}

export async function cleanupSessions() {
  await q('DELETE FROM sessions WHERE expires_at < now()');
  await q('DELETE FROM mfa_tickets WHERE expires_at < now()');
  await q(`DELETE FROM login_attempts WHERE first_at < now() - interval '1 day'`);
}
