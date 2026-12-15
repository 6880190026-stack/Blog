// ทดสอบ Gateway แบบเชื่อมออก (agent)
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_XLSX = path.join(ROOT, '..', '..', 'resources', 'device-register-sample.xlsx');

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบ Gateway: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-bucket-'));
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES ??= '';

  const { pool, migrate } = await import('../src/db.js');
  const { store } = await import('../src/storage.js');
  const { bootstrapAdmin } = await import('../src/auth.js');
  const { createApp } = await import('../src/app.js');

  let server, base, site, reg, version;
  const client = () => {
    let cookie = '';
    const call = async (method, p, body) => {
      const headers = { 'X-Requested-With': 'cctv3d' };
      if (cookie) headers.Cookie = cookie;
      let payload;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { call, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
  };
  const admin = client(), viewer = client();

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    await admin.login('admin', 'Admin-12345!');
    await admin.call('POST', '/api/users', { username: 'view1', password: 'Password-123', role: 'viewer' });
    await viewer.login('view1', 'Password-123');
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='ชลบุรี'")).rows[0].id;
    site = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'LCH', name: 'แหลมฉบัง อาคาร สทน.', floors: 4 })).body;
    const fd = new FormData();
    fd.append('file', new Blob([await fs.readFile(SAMPLE_XLSX)]), 'reg.xlsx');
    assert.equal((await admin.call('POST', `/api/sites/${site.id}/register/import`, fd)).status, 200);
    const d = (await admin.call('GET', `/api/sites/${site.id}`)).body;
    reg = d.register; version = d.version;
  });
  after(async () => { server?.close(); await pool.end(); });


  const agent = (token) => async (method, p, body) => {
    const headers = { 'X-Requested-With': 'cctv3d', Authorization: `Bearer ${token}`, 'X-Agent-Host': 'gw-test', 'X-Agent-Version': '1.0.0' };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  test('Token Gateway: เฉพาะผู้ดูแลสร้างได้ เก็บเป็น hash ยกเลิกแล้วใช้ไม่ได้', async () => {
    assert.equal((await viewer.call('POST', `/api/sites/${site.id}/agent-token`)).status, 403);
    const r = await admin.call('POST', `/api/sites/${site.id}/agent-token`);
    assert.equal(r.status, 201);
    assert.match(r.body.token, new RegExp(`^${site.id}\\.`));
    const row = (await pool.query('SELECT agent_token_hash FROM sites WHERE id=$1', [site.id])).rows[0];
    assert.notEqual(row.agent_token_hash, r.body.token);
    const d = (await admin.call('GET', `/api/sites/${site.id}`)).body.site;
    assert.equal(d.agent_configured, true);
    assert.equal(JSON.stringify(d).includes(r.body.token), false);
    assert.equal(JSON.stringify(d).includes(row.agent_token_hash), false);
    assert.equal((await agent('bad')('GET', '/api/agent/targets')).status, 401);
    assert.equal((await agent(`${site.id}.${'x'.repeat(43)}`)('GET', '/api/agent/targets')).status, 401);
    const t = await agent(r.body.token)('GET', '/api/agent/targets');
    assert.equal(t.status, 200);
    assert.equal(t.body.ping_now, true);
    assert.ok(t.body.ips.length > 0);
    assert.equal((await admin.call('DELETE', `/api/sites/${site.id}/agent-token`)).status, 200);
    assert.equal((await agent(r.body.token)('GET', '/api/agent/targets')).status, 401);
  });

  test('RE-PING ผ่าน agent: ระบบรอผลจาก Gateway เปิดเหตุเมื่อดับ และส่งคำสั่งกล้องผ่าน agent', async () => {
    const token = (await admin.call('POST', `/api/sites/${site.id}/agent-token`)).body.token;
    const gw = agent(token);
    const cam = reg.cameras.find((c) => c.ip);
    // รอบแรก: ส่งผลทุกเครื่องออนไลน์ ยกเว้นกล้องหนึ่งตัว
    const report = async () => {
      const t = (await gw('GET', '/api/agent/targets')).body;
      const results = Object.fromEntries(t.ips.map((ip) => [ip, ip !== cam.ip]));
      return gw('POST', '/api/agent/report', { results });
    };
    const first = await report();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.incidents.opened >= 1);
    // ผู้ใช้กด RE-PING: ระบบตั้งคำขอ แล้ว Gateway เห็น ping_now ในรอบถัดไป
    const pinging = admin.call('POST', `/api/sites/${site.id}/ping`);
    await new Promise((r) => setTimeout(r, 300));
    const t2 = (await gw('GET', '/api/agent/targets')).body;
    assert.equal(t2.ping_now, true);
    await gw('POST', '/api/agent/report', { results: Object.fromEntries(t2.ips.map((ip) => [ip, true])) });
    const p = await pinging;
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.mode, 'agent');
    const inc = (await pool.query("SELECT count(*)::int n FROM incidents WHERE site_id=$1 AND resolved_at IS NULL", [site.id])).rows[0].n;
    assert.equal(inc, 0);
    // คำสั่งกล้อง
    const cmd = admin.call('POST', `/api/sites/${site.id}/cameras/${encodeURIComponent(cam.camera_name)}/sync-time`);
    await new Promise((r) => setTimeout(r, 300));
    const t3 = (await gw('GET', '/api/agent/targets')).body;
    assert.equal(t3.commands.length, 1);
    assert.equal(t3.commands[0].ip, cam.ip);
    assert.equal((await gw('POST', `/api/agent/commands/${t3.commands[0].id}/result`, { ok: true, info: { synced: 'x' } })).status, 200);
    const c = await cmd;
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const seen = (await admin.call('GET', `/api/sites/${site.id}`)).body.site;
    assert.equal(seen.agent_info.host, 'gw-test');
    assert.ok(seen.agent_seen_at);
  });
}
