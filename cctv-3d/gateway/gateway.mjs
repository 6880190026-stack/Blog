#!/usr/bin/env node
// Gateway ในเครือข่ายสำนักงาน — ตรวจสถานะอุปกรณ์ (ping) และสั่งงานกล้อง (ISAPI) แทนระบบบน Cloud
// ใช้ Node.js 18+ ไฟล์เดียว ไม่ต้องติดตั้งแพ็กเกจเพิ่ม
//
// โหมด agent (แนะนำ): เชื่อมออกไปหาระบบเอง ไม่ต้องเปิดพอร์ตหรือทำ VPN
//   ตั้ง SERVER_URL และ AGENT_TOKEN (ได้จากหน้าตั้งค่าอาคาร ⚙ › สร้าง Token Gateway)
// โหมด direct: เปิด API ตามสัญญาใน resources/03-gateway-api.md ให้ระบบที่อยู่ในเครือข่ายเดียวกันเรียกเข้ามา
//   ตั้ง LISTEN_PORT และ GATEWAY_TOKEN
//
// รหัสผ่านกล้อง (CAMERA_USER / CAMERA_PASS) อยู่ที่เครื่องนี้เท่านั้น ไม่ถูกส่งไปที่ระบบ
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------ ค่าตั้ง (env หรือไฟล์ gateway.env ข้างโปรแกรม)
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnvFile(process.env.GATEWAY_ENV || path.join(HERE, 'gateway.env'));
const cfg = {
  server: (process.env.SERVER_URL || '').replace(/\/+$/, ''),
  agentToken: process.env.AGENT_TOKEN || '',
  listenPort: Number(process.env.LISTEN_PORT || 0),
  gatewayToken: process.env.GATEWAY_TOKEN || '',
  pingTimeoutMs: Number(process.env.PING_TIMEOUT_MS || 1500),
  concurrency: Math.max(1, Math.min(128, Number(process.env.CONCURRENCY || 32))),
  tcpPorts: (process.env.TCP_FALLBACK_PORTS || '80,443,554,8000,9100,3389').split(',').map(Number).filter((n) => n > 0 && n < 65536),
  allowPublic: process.env.ALLOW_PUBLIC_IPS === '1',
  camUser: process.env.CAMERA_USER || '',
  camPass: process.env.CAMERA_PASS || '',
  camScheme: process.env.CAMERA_SCHEME || 'http',
  timeZone: process.env.CAMERA_TZ || 'CST-7:00:00',
};
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ------------------------------------------------------------------ ตรวจ IP
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
function isPrivate(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
/** อนุญาตเฉพาะ IP ในเครือข่ายภายใน (กันการใช้ Gateway ไปยิงที่อื่น) */
const allowed = (ip) => IPV4.test(ip) && ip !== '0.0.0.0' && (cfg.allowPublic || isPrivate(ip));

let noPingWarned = false;
function icmp(ip) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const mac = process.platform === 'darwin';
    const args = win ? ['-n', '1', '-w', String(cfg.pingTimeoutMs), ip]
      : mac ? ['-c', '1', '-W', String(cfg.pingTimeoutMs), ip]
        : ['-c', '1', '-W', String(Math.max(1, Math.ceil(cfg.pingTimeoutMs / 1000))), ip];
    let out = '';
    let p;
    try { p = spawn('ping', args, { windowsHide: true }); } catch { return resolve(null); }
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => {                                      // ไม่มีคำสั่ง ping
      if (!noPingWarned) { noPingWarned = true; log('คำเตือน: ไม่พบคำสั่ง ping บนเครื่องนี้ ตรวจด้วย TCP อย่างเดียว (ติดตั้ง iputils-ping เพื่อผลที่แม่นยำกว่า)'); }
      resolve(null);
    });
    p.on('close', (code) => {
      // Windows ตอบ 0 แม้ "Destination host unreachable" จึงตรวจคำว่า TTL ด้วย
      if (win) resolve(code === 0 && /TTL=/i.test(out));
      else resolve(code === 0);
    });
    setTimeout(() => { try { p.kill(); } catch { /* จบไปแล้ว */ } }, cfg.pingTimeoutMs + 1500);
  });
}
function tcp(ip, port, ms) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port, timeout: ms });
    const done = (v) => { s.destroy(); resolve(v); };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', (e) => done(e.code === 'ECONNREFUSED'));   // ปฏิเสธการเชื่อมต่อ = เครื่องเปิดอยู่
  });
}
/** ออนไลน์ถ้า ping ได้ หรือเปิดพอร์ตใดพอร์ตหนึ่ง (บางเครื่องปิด ICMP) */
async function isUp(ip) {
  if (await icmp(ip)) return true;
  for (const port of cfg.tcpPorts) if (await tcp(ip, port, Math.min(800, cfg.pingTimeoutMs))) return true;
  return false;
}
async function pingAll(ips) {
  const list = [...new Set(ips)].filter(allowed);
  const results = {};
  let i = 0;
  const worker = async () => { while (i < list.length) { const ip = list[i++]; results[ip] = await isUp(ip); } };
  await Promise.all(Array.from({ length: Math.min(cfg.concurrency, list.length) }, worker));
  return results;
}

// ------------------------------------------------------------------ กล้อง Hikvision ISAPI (HTTP Digest)
function request(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, timeout: 8000 }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('timeout', () => req.destroy(new Error('กล้องไม่ตอบ')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
async function isapi(ip, method, pathName, body) {
  if (!allowed(ip)) throw new Error('IP นี้ไม่อยู่ในเครือข่ายภายใน');
  if (!cfg.camUser) throw new Error('ยังไม่ได้ตั้ง CAMERA_USER / CAMERA_PASS ที่ Gateway');
  const url = `${cfg.camScheme}://${ip}${pathName}`;
  const hdr = body ? { 'Content-Type': 'application/xml', 'Content-Length': Buffer.byteLength(body) } : {};
  let r = await request(method, url, { headers: hdr, body });
  const wa = r.headers['www-authenticate'];
  if (r.status === 401 && /digest/i.test(wa || '')) {
    const p = Object.fromEntries([...wa.matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]));
    const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
    const nc = '00000001';
    const cnonce = crypto.randomBytes(8).toString('hex');
    const ha1 = md5(`${cfg.camUser}:${p.realm}:${cfg.camPass}`);
    const ha2 = md5(`${method}:${pathName}`);
    const qop = (p.qop || '').split(',').map((x) => x.trim()).includes('auth') ? 'auth' : '';
    const response = qop ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${p.nonce}:${ha2}`);
    const auth = `Digest username="${cfg.camUser}", realm="${p.realm}", nonce="${p.nonce}", uri="${pathName}", response="${response}"`
      + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : '') + (p.opaque ? `, opaque="${p.opaque}"` : '');
    r = await request(method, url, { headers: { ...hdr, Authorization: auth }, body });
  }
  if (r.status >= 300) throw new Error(`กล้องตอบ HTTP ${r.status}`);
  return r.body;
}
const pad = (n) => String(n).padStart(2, '0');
async function cameraCommand(action, ip, params = {}) {
  switch (action) {
    case 'sync-time': {
      const d = new Date();
      const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      await isapi(ip, 'PUT', '/ISAPI/System/time', `<Time><timeMode>manual</timeMode><localTime>${local}</localTime><timeZone>${cfg.timeZone}</timeZone></Time>`);
      return { synced: local };
    }
    case 'reboot': await isapi(ip, 'PUT', '/ISAPI/System/reboot'); return {};
    case 'ptz': {
      const c = (v) => Math.round(Math.max(-1, Math.min(1, Number(v) || 0)) * 60);
      await isapi(ip, 'PUT', '/ISAPI/PTZCtrl/channels/1/continuous', `<PTZData><pan>${c(params.pan)}</pan><tilt>${c(params.tilt)}</tilt><zoom>${c(params.zoom)}</zoom></PTZData>`);
      await new Promise((r) => setTimeout(r, Math.min(2000, Number(params.durationMs) || 500)));
      await isapi(ip, 'PUT', '/ISAPI/PTZCtrl/channels/1/continuous', '<PTZData><pan>0</pan><tilt>0</tilt><zoom>0</zoom></PTZData>');
      return {};
    }
    case 'preset': {
      const n = Math.trunc(Number(params.preset));
      if (!(n >= 1 && n <= 255)) throw new Error('preset ต้องเป็น 1–255');
      await isapi(ip, 'PUT', `/ISAPI/PTZCtrl/channels/1/presets/${n}/goto`);
      return {};
    }
    case 'info': {
      const x = await isapi(ip, 'GET', '/ISAPI/System/deviceInfo');
      const tag = (t) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || '';
      return { model: tag('model'), serial: tag('serialNumber'), firmware: tag('firmwareVersion'), mac: tag('macAddress') };
    }
    default: throw new Error('คำสั่งไม่รู้จัก');
  }
}

// ------------------------------------------------------------------ โหมด agent: เชื่อมออกไปหาระบบ
async function api(method, p, body) {
  const res = await fetch(cfg.server + p, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.agentToken}`, 'X-Requested-With': 'cctv3d', 'X-Agent-Version': VERSION, 'X-Agent-Host': os.hostname(),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${p} → HTTP ${res.status} ${j.error || ''}`);
  return j;
}
async function agentLoop() {
  log(`Gateway ${VERSION} โหมด agent → ${cfg.server}`);
  let wait = 10;
  let failures = 0;
  for (;;) {
    try {
      const t = await api('GET', '/api/agent/targets');
      if (failures) log('เชื่อมต่อระบบได้อีกครั้ง');
      failures = 0;
      wait = t.poll_s || 10;
      for (const c of t.commands || []) {
        try {
          const info = await cameraCommand(c.action, c.ip, c.params);
          await api('POST', `/api/agent/commands/${c.id}/result`, { ok: true, info });
          log(`คำสั่ง ${c.action} ${c.ip}: สำเร็จ`);
        } catch (e) {
          await api('POST', `/api/agent/commands/${c.id}/result`, { ok: false, error: e.message }).catch(() => {});
          log(`คำสั่ง ${c.action} ${c.ip}: ${e.message}`);
        }
      }
      if (t.ping_now) {
        const started = Date.now();
        const results = await pingAll(t.ips || []);
        const up = Object.values(results).filter(Boolean).length;
        const r = await api('POST', '/api/agent/report', { results });
        log(`${t.site?.code || ''} ตรวจ ${Object.keys(results).length} IP · ออนไลน์ ${up} · ออฟไลน์ ${Object.keys(results).length - up} · ${Date.now() - started} ms`
          + (r.incidents ? ` · เหตุใหม่ ${r.incidents.opened} ปิดเหตุ ${r.incidents.resolved}` : ''));
      }
    } catch (e) {
      failures++;
      if (failures === 1 || failures % 30 === 0) log(`ติดต่อระบบไม่ได้ (${failures} ครั้ง): ${e.message}`);
      if (/401/.test(e.message)) log('token ไม่ถูกต้องหรือถูกยกเลิก — สร้าง token ใหม่ที่หน้าตั้งค่าอาคารแล้วแก้ไฟล์ gateway.env');
      wait = Math.min(60, 10 + failures * 5);
    }
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

// ------------------------------------------------------------------ โหมด direct: API ให้ระบบในเครือข่ายเดียวกันเรียกเข้า
function directServer() {
  if (!cfg.gatewayToken) { log('ต้องตั้ง GATEWAY_TOKEN สำหรับโหมด direct'); process.exit(1); }
  const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  http.createServer((req, res) => {
    const got = Buffer.from(String(req.headers.authorization || ''));
    const want = Buffer.from(`Bearer ${cfg.gatewayToken}`);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send(res, 401, { ok: false, error: 'unauthorized' });
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      try {
        const j = body ? JSON.parse(body) : {};
        const u = new URL(req.url, 'http://x');
        if (req.method === 'POST' && u.pathname === '/api/ping') return send(res, 200, { ok: true, results: await pingAll(j.ips || []) });
        const m = /^\/api\/cameras\/([\d.]+)\/(sync-time|reboot|ptz|preset\/(\d+)|info)$/.exec(u.pathname);
        if (m) {
          const action = m[2].startsWith('preset') ? 'preset' : m[2];
          return send(res, 200, { ok: true, ...(await cameraCommand(action, m[1], { ...j, preset: m[3] })) });
        }
        send(res, 404, { ok: false, error: 'not found' });
      } catch (e) { send(res, 502, { ok: false, error: e.message }); }
    });
  }).listen(cfg.listenPort, () => log(`Gateway ${VERSION} โหมด direct ที่พอร์ต ${cfg.listenPort}`));
}

// ------------------------------------------------------------------ เริ่มทำงาน
const arg = process.argv[2];
if (arg === 'test') {
  // ทดสอบ: node gateway.mjs test 10.169.11.41 10.169.11.42
  const ips = process.argv.slice(3);
  pingAll(ips).then((r) => { console.log(r); process.exit(0); });
} else if (cfg.listenPort) directServer();
else if (cfg.server && cfg.agentToken) agentLoop();
else {
  console.log('ตั้ง SERVER_URL และ AGENT_TOKEN ในไฟล์ gateway.env (โหมด agent) หรือ LISTEN_PORT และ GATEWAY_TOKEN (โหมด direct)');
  process.exit(1);
}
