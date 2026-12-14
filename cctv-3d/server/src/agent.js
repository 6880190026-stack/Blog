// Gateway แบบเชื่อมออก (agent): โปรแกรมในเครือข่ายสำนักงานเรียกออกมาหาระบบเป็นระยะ
// ขอรายการ IP ที่ต้องตรวจ ส่งผล ping กลับ และรับคำสั่งกล้องไปทำ — ไม่ต้องเปิดพอร์ตหรือทำ VPN เข้าเครือข่ายภายใน
// ยืนยันตัวด้วย Bearer token ต่ออาคาร (เก็บเฉพาะ hash) ไม่มีสิทธิ์อื่นนอกจากอาคารของตัวเอง
import crypto from 'node:crypto';
import express from 'express';
import { q } from './db.js';
import { requireRole } from './auth.js';
import { applyAutomatedStatus } from './assets.js';
import { recordPing, siteAssetDevices } from './ops.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const isAgent = (site) => !site.gateway_url && !!site.agent_token_hash;
/** ช่วงเวลาที่ agent ควรส่งผลตรวจตามรอบปกติ (วินาที) */
const INTERVAL_S = 300;
/** agent ถามหางานทุกกี่วินาที (สั้นเพื่อให้ RE-PING และคำสั่งกล้องตอบเร็ว) */
const POLL_S = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** แปลงผล ping ตาม IP เป็นรูปแบบเดียวกับ Gateway แบบเรียกเข้า */
export function resultFromIps(reg, assetIps, results) {
  const st = (ip) => (ip && ip in results ? (results[ip] ? 'on' : 'off') : 'unk');
  return {
    mode: 'gateway',
    cameras: Object.fromEntries((reg.cameras || []).map((c) => [c.camera_name, st(c.ip)])),
    switches: Object.fromEntries((reg.switches || []).map((s) => [s.switch_stk, st(s.ip)])),
    nvrs: Object.fromEntries((reg.nvrs || []).map((n) => [n.nvr_code, st(n.ip)])),
    assets: Object.fromEntries(assetIps.map((ip) => [ip, st(ip)])),
  };
}

/** ส่งผลตรวจเข้าทะเบียนครุภัณฑ์ (สถานะอัตโนมัติ) และประวัติดับ ใช้ทั้ง RE-PING และรายงานจาก agent */
export async function processPingResult(site, reg, assetDevices, result, userId = null) {
  let assetsUpdated = 0;
  if (result.mode === 'gateway') {
    const ipStatus = {};
    const put = (list, key, map) => { for (const d of list || []) if (d.ip && map?.[d[key]] && map[d[key]] !== 'unk') ipStatus[d.ip] = map[d[key]] === 'on' ? 'ONLINE' : 'OFFLINE'; };
    put(reg.cameras, 'camera_name', result.cameras);
    put(reg.switches, 'switch_stk', result.switches);
    put(reg.nvrs, 'nvr_code', result.nvrs);
    for (const [ip, s] of Object.entries(result.assets || {})) if (s !== 'unk') ipStatus[ip] = s === 'on' ? 'ONLINE' : 'OFFLINE';
    assetsUpdated = await applyAutomatedStatus(ipStatus, { userId }).catch((e) => { console.error(e); return 0; });
  }
  const incidents = await recordPing(site, reg, result, assetDevices).catch((e) => { console.error(e); return null; });
  return { assetsUpdated, incidents };
}

async function targetsFor(site, reg) {
  const assets = await siteAssetDevices(site.id);
  const ips = new Set([...(reg?.cameras || []), ...(reg?.switches || []), ...(reg?.nvrs || [])].map((d) => d.ip).filter(Boolean));
  for (const a of assets) ips.add(a.ip);
  return { ips: [...ips], assets };
}

/** ขอให้ agent ตรวจทันที แล้วรอผล (ไม่เกิน timeoutMs) */
export async function pingViaAgent(site, timeoutMs = 25000) {
  const asked = (await q('UPDATE sites SET ping_requested_at=now() WHERE id=$1 RETURNING ping_requested_at', [site.id])).rows[0].ping_requested_at;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await sleep(1000);
    const r = (await q('SELECT last_report, last_report_at FROM sites WHERE id=$1', [site.id])).rows[0];
    if (r.last_report_at && r.last_report_at >= asked) return { ...r.last_report, reported_at: r.last_report_at };
  }
  const last = (await q('SELECT last_report_at, agent_seen_at FROM sites WHERE id=$1', [site.id])).rows[0];
  const seen = last.agent_seen_at ? `ติดต่อล่าสุด ${new Date(last.agent_seen_at).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}` : 'ยังไม่เคยติดต่อเข้ามา';
  throw Object.assign(new Error(`Gateway ในสำนักงานไม่ตอบภายใน ${Math.round(timeoutMs / 1000)} วินาที (${seen}) — ตรวจว่าโปรแกรม Gateway ทำงานและออกอินเทอร์เน็ตได้`), { status: 502 });
}

/** ส่งคำสั่งกล้องให้ agent แล้วรอผล */
export async function commandViaAgent(site, ip, action, params, userId, timeoutMs = 25000) {
  const id = (await q('INSERT INTO agent_commands (site_id, action, ip, params, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [site.id, action, ip, params, userId])).rows[0].id;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await sleep(1000);
    const c = (await q('SELECT status, result FROM agent_commands WHERE id=$1', [id])).rows[0];
    if (c.status === 'done') return { ok: true, ...(c.result || {}) };
    if (c.status === 'failed') throw Object.assign(new Error(c.result?.error || 'Gateway ทำคำสั่งไม่สำเร็จ'), { status: 502 });
  }
  await q("UPDATE agent_commands SET status='expired' WHERE id=$1 AND status IN ('queued','sent')", [id]);
  throw Object.assign(new Error('Gateway ในสำนักงานไม่รับคำสั่งภายในเวลาที่กำหนด'), { status: 502 });
}

export function createAgentRouter({ getSite, currentRegister, audit, httpError, intParam }) {
  const r = express.Router();

  // ---------------------------------------------------------------- ฝั่งผู้ดูแล: ออก / ยกเลิก token
  r.post('/sites/:id/agent-token', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const token = `${site.id}.${crypto.randomBytes(32).toString('base64url')}`;
    await q('UPDATE sites SET agent_token_hash=$2, agent_seen_at=NULL, agent_info=NULL WHERE id=$1', [site.id, sha(token)]);
    await audit(req, 'agent_token_created', { siteId: site.id, target: site.code });
    res.status(201).json({ token, note: 'แสดงครั้งเดียว เก็บไว้ในไฟล์ตั้งค่าของ Gateway' });
  });
  r.delete('/sites/:id/agent-token', requireRole('admin'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    await q('UPDATE sites SET agent_token_hash=NULL WHERE id=$1', [site.id]);
    await audit(req, 'agent_token_revoked', { siteId: site.id, target: site.code });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- ฝั่ง Gateway
  const agentAuth = async (req, _res, next) => {
    const m = /^Bearer\s+(\d+)\.([A-Za-z0-9_-]{20,})$/.exec(req.get('authorization') || '');
    if (!m) throw httpError(401, 'ต้องมี token ของ Gateway');
    const site = (await q('SELECT * FROM sites WHERE id=$1 AND NOT archived', [Number(m[1])])).rows[0];
    const want = site?.agent_token_hash ? Buffer.from(site.agent_token_hash, 'hex') : null;
    const got = Buffer.from(sha(`${m[1]}.${m[2]}`), 'hex');
    if (!want || want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw httpError(401, 'token ไม่ถูกต้องหรือถูกยกเลิกแล้ว');
    req.site = site;
    next();
  };
  r.get('/agent/targets', agentAuth, async (req, res) => {
    const site = req.site;
    const reg = (await currentRegister(site.id))?.data || {};
    const { ips } = await targetsFor(site, reg);
    const info = { version: String(req.get('x-agent-version') || '').slice(0, 40), host: String(req.get('x-agent-host') || '').slice(0, 100) };
    await q('UPDATE sites SET agent_seen_at=now(), agent_info=$2 WHERE id=$1', [site.id, info]);
    // คำสั่งกล้องที่รออยู่ (เก่ากว่า 2 นาที = หมดอายุ)
    await q("UPDATE agent_commands SET status='expired' WHERE site_id=$1 AND status IN ('queued','sent') AND created_at < now() - interval '2 minutes'", [site.id]);
    const cmds = (await q(`UPDATE agent_commands SET status='sent', sent_at=now() WHERE id IN (
        SELECT id FROM agent_commands WHERE site_id=$1 AND status='queued' ORDER BY id LIMIT 20) RETURNING id, action, ip, params`, [site.id])).rows;
    const due = !site.last_report_at || Date.now() - new Date(site.last_report_at).getTime() > INTERVAL_S * 1000;
    const requested = site.ping_requested_at && (!site.last_report_at || site.ping_requested_at > site.last_report_at);
    res.json({
      site: { code: site.code, name: site.name }, poll_s: POLL_S, interval_s: INTERVAL_S,
      ping_now: !!(due || requested), ips, commands: cmds.map((c) => ({ id: String(c.id), action: c.action, ip: c.ip, params: c.params })),
    });
  });
  r.post('/agent/report', agentAuth, async (req, res) => {
    const site = req.site;
    const raw = req.body?.results;
    if (!raw || typeof raw !== 'object') throw httpError(400, 'ต้องส่ง results {ip: true|false}');
    const results = {};
    for (const [ip, v] of Object.entries(raw).slice(0, 5000)) if (/^[\d.]{7,15}$/.test(ip)) results[ip] = !!v;
    const reg = (await currentRegister(site.id))?.data || {};
    const { assets } = await targetsFor(site, reg);
    const result = resultFromIps(reg, [...new Set(assets.map((a) => a.ip))], results);
    const out = await processPingResult(site, reg, assets, result, null);
    const stored = { ...result, mode: 'agent' };
    await q('UPDATE sites SET last_report=$2, last_report_at=now(), agent_seen_at=now() WHERE id=$1', [site.id, stored]);
    const on = Object.values(results).filter(Boolean).length;
    await q(`INSERT INTO audit_log (username, site_id, action, target, detail) VALUES ('gateway', $1, 'ping', $2, $3)`,
      [site.id, site.code, { mode: 'agent', ips: Object.keys(results).length, on, off: Object.keys(results).length - on, incidents: out.incidents }]);
    res.json({ ok: true, received: Object.keys(results).length, incidents: out.incidents });
  });
  r.post('/agent/commands/:cid/result', agentAuth, async (req, res) => {
    const cid = intParam(req.params.cid, 'command');
    const ok = req.body?.ok === true;
    const result = ok ? { info: req.body?.info ?? null } : { error: String(req.body?.error || 'ไม่สำเร็จ').slice(0, 500) };
    const u = await q(`UPDATE agent_commands SET status=$3, result=$4, done_at=now() WHERE id=$1 AND site_id=$2 AND status='sent' RETURNING id`,
      [cid, req.site.id, ok ? 'done' : 'failed', result]);
    if (!u.rowCount) throw httpError(404, 'ไม่พบคำสั่งที่รอผล');
    res.json({ ok: true });
  });
  return r;
}
