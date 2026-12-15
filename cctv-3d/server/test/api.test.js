// ทดสอบ API ทั้งเส้นทาง: ต้องมี PostgreSQL ว่าง 1 ฐาน และถังแบบ S3 หรือใช้ STORAGE_DRIVER=fs
//   TEST_DATABASE_URL=postgres://... npm test
// ฐานข้อมูลที่ใช้ทดสอบจะถูกล้างตารางทั้งหมด ห้ามชี้ไปที่ฐานข้อมูลใช้งานจริง
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_XLSX = path.join(ROOT, '..', '..', 'resources', 'device-register-sample.xlsx');
const PLAN_SVG = path.join(ROOT, '..', '..', 'app', 'plans', 'F1.svg');

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบ API: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  if (!process.env.STORAGE_DRIVER) {
    process.env.STORAGE_DRIVER = 'fs';
    process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'cctv3d-bucket-'));
  }
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES ??= '';

  const { pool, migrate } = await import('../src/db.js');
  const { store } = await import('../src/storage.js');
  const { bootstrapAdmin } = await import('../src/auth.js');
  const { createApp } = await import('../src/app.js');
  const { readRegisterXlsx } = await import('../src/excel.js');

  let server, base, gw, gwSeen = [];

  /** client เล็ก ๆ ที่จำ cookie ของตัวเอง */
  const client = () => {
    let cookie = '';
    const call = async (method, p, body, { csrf = true, raw = false } = {}) => {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (csrf) headers['X-Requested-With'] = 'cctv3d';
      let payload;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      if (raw) return res;
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
    };
    return { call, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
  };
  const file = async (p, name, type) => {
    const fd = new FormData();
    fd.append('file', new Blob([await fs.readFile(p)], { type }), name);
    return fd;
  };
  const bytes = (buf, name, type) => { const fd = new FormData(); fd.append('file', new Blob([buf], { type }), name); return fd; };

  const admin = client(), op = client(), viewer = client();
  let site, otherSite, cmi, bkk;

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    // Gateway ปลอม: ตอบ ping และบันทึกว่าได้รับอะไร
    gw = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        gwSeen.push({ url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/ping') {
          const ips = JSON.parse(body).ips;
          res.end(JSON.stringify({ results: Object.fromEntries(ips.map((ip) => [ip, !ip.endsWith('.3')])) }));
        } else res.end(JSON.stringify({ ok: true }));
      });
    }).listen(0);
    await new Promise((r) => gw.once('listening', r));
    const provs = (await pool.query("SELECT id, name FROM provinces WHERE name IN ('เชียงใหม่','กรุงเทพมหานคร')")).rows;
    cmi = provs.find((p) => p.name === 'เชียงใหม่').id;
    bkk = provs.find((p) => p.name === 'กรุงเทพมหานคร').id;
  });
  after(async () => {
    server?.close();
    gw?.close();
    await pool.end();
  });

  test('ต้องล็อกอินก่อน และกัน CSRF', async () => {
    const anon = client();
    assert.equal((await anon.call('GET', '/api/provinces')).status, 401);
    assert.equal((await anon.login('admin', 'wrong-password')).status, 401);
    assert.equal((await admin.login('admin', 'Admin-12345!')).status, 200);
    const noCsrf = await admin.call('POST', '/api/sites', { name: 'x' }, { csrf: false });
    assert.equal(noCsrf.status, 403);
  });

  test('มี 77 จังหวัด', async () => {
    const r = await admin.call('GET', '/api/provinces');
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 77);
  });

  test('สร้างไซต์แยกจังหวัด รหัสซ้ำไม่ได้', async () => {
    let r = await admin.call('POST', '/api/sites', { province_id: cmi, code: 'CMI-HQ', name: 'สำนักงานเชียงใหม่', floors: 4, width_m: 60, depth_m: 30 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    site = r.body;
    assert.equal(site.province_name, 'เชียงใหม่');
    r = await admin.call('POST', '/api/sites', { province_id: cmi, code: 'CMI-HQ', name: 'ซ้ำ' });
    assert.equal(r.status, 409);
    r = await admin.call('POST', '/api/sites', { province_id: cmi, code: '../etc', name: 'แฮก' });
    assert.equal(r.status, 400);
    r = await admin.call('POST', '/api/sites', { province_id: bkk, code: 'BKK-01', name: 'สาขากรุงเทพ' });
    otherSite = r.body;
    r = await admin.call('GET', `/api/sites?province=${cmi}`);
    assert.deepEqual(r.body.map((s) => s.code), ['CMI-HQ']);
    r = await admin.call('GET', `/api/sites/${site.id}`);
    assert.equal(r.body.version, 1);
    assert.equal(r.body.register.floors.length, 4);
  });

  test('IMPORT EXCEL เก็บไฟล์ต้นฉบับในโฟลเดอร์ จังหวัด/ไซต์ และสร้างเวอร์ชันใหม่', async () => {
    const r = await admin.call('POST', `/api/sites/${site.id}/register/import`,
      await file(SAMPLE_XLSX, 'device-register-sample.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.version, 2);
    assert.equal(r.body.counts.cameras, 37);
    const key = (await pool.query('SELECT object_key FROM site_registers WHERE site_id=$1 AND version=2', [site.id])).rows[0].object_key;
    assert.match(key, /^เชียงใหม่\/CMI-HQ\/registers\/v2-/);
    const obj = await store.get(key);
    assert.ok(obj.stream);
  });

  test('IMPORT ไฟล์ที่ไม่ใช่ Excel หรือทะเบียนผิด ถูกปฏิเสธ', async () => {
    let r = await admin.call('POST', `/api/sites/${site.id}/register/import`, bytes(Buffer.from('not excel'), 'x.xlsx', 'application/octet-stream'));
    assert.equal(r.status, 400);
    // ส่งออกแล้วทำให้ IP ซ้ำ
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(SAMPLE_XLSX);
    const cams = wb.getWorksheet('Cameras');
    const ipCol = cams.getRow(1).values.indexOf('ip');
    cams.getRow(3).getCell(ipCol).value = cams.getRow(2).getCell(ipCol).value;
    r = await admin.call('POST', `/api/sites/${site.id}/register/import`, bytes(Buffer.from(await wb.xlsx.writeBuffer()), 'dup.xlsx', 'application/octet-stream'));
    assert.equal(r.status, 422);
    assert.ok(r.body.errors.some((e) => e.includes('IP ซ้ำ')), r.body.errors.join('\n'));
  });

  test('EXPORT EXCEL อ่านกลับได้ครบ', async () => {
    const r = await admin.call('GET', `/api/sites/${site.id}/register/export`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /device-register-CMI-HQ-v2\.xlsx/);
    const { raw, missingSheets } = await readRegisterXlsx(Buffer.from(r.body));
    assert.deepEqual(missingSheets, []);
    assert.equal(raw.cameras.length, 37);
  });

  test('อัปโหลดผังรายชั้นเข้าโฟลเดอร์ จังหวัด/ไซต์/plans/F1 และเปิดดูแบบ sandbox', async () => {
    let r = await admin.call('POST', `/api/sites/${site.id}/plans/1`, await file(PLAN_SVG, 'F1.svg', 'image/svg+xml'));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const key = (await pool.query('SELECT object_key FROM floor_plans WHERE site_id=$1 AND floor=1', [site.id])).rows[0].object_key;
    assert.match(key, /^เชียงใหม่\/CMI-HQ\/plans\/F1\/.+-F1\.svg$/);
    r = await admin.call('GET', `/api/sites/${site.id}/plans/1`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(r.headers.get('content-security-policy'), /sandbox/);
    assert.ok(Buffer.from(r.body).toString().includes('<svg'));
    r = await admin.call('POST', `/api/sites/${site.id}/plans/1`, bytes(Buffer.from('<html><script>alert(1)</script>'), 'evil.html', 'text/html'));
    assert.equal(r.status, 400);
    r = await admin.call('POST', `/api/sites/${site.id}/plans/9`, await file(PLAN_SVG, 'F9.svg', 'image/svg+xml'));
    assert.equal(r.status, 400);
    r = await admin.call('GET', `/api/sites/${site.id}`);
    assert.equal(r.body.plans.length, 1);
  });

  test('บันทึกทะเบียนกันการบันทึกทับกัน และกู้คืนเวอร์ชันได้', async () => {
    const cur = (await admin.call('GET', `/api/sites/${site.id}`)).body;
    const reg = cur.register;
    reg.cameras[0].x_m = 12.3;
    let r = await admin.call('PUT', `/api/sites/${site.id}/register`, { base_version: cur.version, register: reg });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.version, 3);
    r = await admin.call('PUT', `/api/sites/${site.id}/register`, { base_version: cur.version, register: reg });
    assert.equal(r.status, 409);
    r = await admin.call('POST', `/api/sites/${site.id}/register/restore`, { version: 2 });
    assert.equal(r.body.version, 4);
    const now = (await admin.call('GET', `/api/sites/${site.id}`)).body;
    assert.notEqual(now.register.cameras[0].x_m, 12.3);
    r = await admin.call('GET', `/api/sites/${site.id}/register/versions`);
    assert.deepEqual(r.body.map((v) => v.source), ['restore', 'edit', 'import', 'create']);
  });

  test('RE-PING โหมดจำลอง แล้วต่อ Gateway จริง โดยไม่ส่ง token ให้เบราว์เซอร์', async () => {
    let r = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.equal(r.body.mode, 'simulated');
    r = await admin.call('PATCH', `/api/sites/${site.id}`, { gateway_url: `http://127.0.0.1:${gw.address().port}`, gateway_token: 'secret-token-xyz' });
    assert.equal(r.status, 200);
    r = await admin.call('GET', `/api/sites/${site.id}`);
    assert.equal(JSON.stringify(r.body).includes('secret-token-xyz'), false);
    assert.equal(r.body.site.has_gateway_token, true);
    r = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.mode, 'gateway');
    assert.equal(gwSeen.at(-1).auth, 'Bearer secret-token-xyz');
    const off = Object.values(r.body.cameras).filter((s) => s === 'off').length;
    assert.ok(off >= 1);
    const cam = (await admin.call('GET', `/api/sites/${site.id}`)).body.register.cameras.find((c) => c.type === 'PTZ');
    r = await admin.call('POST', `/api/sites/${site.id}/cameras/${encodeURIComponent(cam.camera_name)}/ptz`, { pan: 5, tilt: 0, zoom: 1 });
    assert.equal(r.status, 200);
    assert.deepEqual(gwSeen.at(-1).body, { pan: 1, tilt: 0, zoom: 1, durationMs: 500 });
    assert.equal(gwSeen.at(-1).url, `/api/cameras/${cam.ip}/ptz`);
    r = await admin.call('POST', `/api/sites/${site.id}/cameras/${encodeURIComponent(cam.camera_name)}/reboot`);
    assert.equal(r.status, 200);
    r = await admin.call('POST', `/api/sites/${site.id}/cameras/${encodeURIComponent(cam.camera_name)}/format-disk`);
    assert.equal(r.status, 404);
    const audit = (await admin.call('GET', `/api/sites/${site.id}/audit`)).body.map((a) => a.action);
    assert.ok(audit.includes('camera_reboot') && audit.includes('ping'));
  });

  test('สิทธิ์ตามบทบาทและจังหวัด', async () => {
    let r = await admin.call('POST', '/api/users', { username: 'op.cmi', role: 'operator', password: 'Operator-123', province_ids: [cmi] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    r = await admin.call('POST', '/api/users', { username: 'viewer1', role: 'viewer', password: 'short' });
    assert.equal(r.status, 400);
    r = await admin.call('POST', '/api/users', { username: 'viewer1', role: 'viewer', password: 'Viewer-12345' });
    assert.equal(r.status, 201);
    assert.equal((await op.login('op.cmi', 'Operator-123')).status, 200);
    assert.equal((await viewer.login('viewer1', 'Viewer-12345')).status, 200);

    r = await op.call('GET', '/api/sites');
    assert.deepEqual(r.body.map((s) => s.code), ['CMI-HQ']);
    assert.equal((await op.call('GET', `/api/sites/${otherSite.id}`)).status, 404);
    assert.equal((await op.call('POST', `/api/sites/${site.id}/ping`)).status, 200);
    assert.equal((await op.call('PUT', `/api/sites/${site.id}/register`, { base_version: 4, register: {} })).status, 403);
    assert.equal((await op.call('POST', `/api/sites/${site.id}/plans/1`, await file(PLAN_SVG, 'F1.svg', 'image/svg+xml'))).status, 403);
    assert.equal((await op.call('GET', '/api/users')).status, 403);
    assert.equal((await viewer.call('POST', `/api/sites/${site.id}/ping`)).status, 403);
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/register/export`)).status, 200);
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/audit`)).status, 403);
    // ปิดบัญชีแล้ว session เดิมใช้ไม่ได้ทันที
    const id = (await admin.call('GET', '/api/users')).body.find((u) => u.username === 'viewer1').id;
    await admin.call('PATCH', `/api/users/${id}`, { disabled: true });
    assert.equal((await viewer.call('GET', '/api/provinces')).status, 401);
  });

  test('หน้าเว็บมี security header', async () => {
    const r = await admin.call('GET', '/', undefined, { raw: true });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-powered-by'), null);
  });
}
