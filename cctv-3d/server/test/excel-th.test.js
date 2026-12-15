// ทดสอบแบบฟอร์ม Excel ภาษาไทย (ดาวน์โหลด / อัปโหลด / ส่งออกแล้วอัปโหลดกลับ)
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
  test('ข้ามการทดสอบแบบฟอร์ม Excel: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'th-bucket-'));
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
  const admin = client(), viewer = client(), op = client(), provAdmin = client();
  const V = '/api/v1';
  let siteB, loc, ref = {};

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    await admin.login('admin', 'Admin-12345!');
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='กระบี่'")).rows[0].id;
    await admin.call('POST', '/api/users', { username: 'view1', password: 'Password-123', role: 'viewer' });
    await admin.call('POST', '/api/users', { username: 'op1', password: 'Password-123', role: 'operator', province_ids: [prov] });
    await admin.call('POST', '/api/users', { username: 'padm', password: 'Password-123', role: 'admin', province_ids: [prov] });
    await viewer.login('view1', 'Password-123');
    await op.login('op1', 'Password-123');
    await provAdmin.login('padm', 'Password-123');
    site = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'KBI', name: 'ธนารักษ์พื้นที่กระบี่', floors: 2 })).body;
    siteB = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'KBX', name: 'อาคารอื่น', floors: 1 })).body;
    const l = await admin.call('POST', `${V}/locations`, { locationCode: 'KBI', locationName: 'อาคาร KBI', locationType: 'BUILDING', provinceId: prov, siteId: site.id });
    assert.equal(l.status, 201, JSON.stringify(l.body));
    loc = l.body.data.locationId;
    const types = (await admin.call('GET', `${V}/equipment-types`)).body.data;
    ref.cctv = types.find((t) => t.typeCode === 'CCTV').equipmentTypeId;
    ref.ap = (types.find((t) => t.typeCode === 'AP') || types[0]).equipmentTypeId;
    const mk = async (tag, x, ip, code = 'P1') => {
      const r = await admin.call('POST', `${V}/equipment`, { assetTag: tag, equipmentName: `กล้อง ${tag}`, equipmentTypeId: ref.cctv, lifecycleStatus: 'DEPLOYED',
        locationId: loc, pointCode: code, posFloor: 1, posX: x, posY: 5, identifiers: ip ? [{ identifierType: 'IP', identifierValue: ip }] : [] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data;
    };
    ref.a = await mk('CAM-A', 10, '10.0.0.11');
    ref.b = await mk('CAM-B', 10, '10.0.0.12');
    ref.c = await mk('CAM-C', 20, '10.0.0.13', 'P2');
  });
  after(async () => { server?.close(); await pool.end(); });


  const load = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
  const sheetRows = (ws) => { const out = []; ws.eachRow((r, n) => { if (n > 1) out.push(r.values.slice(1)); }); return out; };
  const upload = async (who, wb, dry = false) => {
    const fd = new FormData();
    fd.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'th.xlsx');
    return who.call('POST', `${V}/equipment/import${dry ? '?dryRun=true' : ''}`, fd);
  };
  /** แบบฟอร์มจากระบบ ใส่แถวตามหัวคอลัมน์ */
  const fill = async (rows) => {
    const wb = await load((await admin.call('GET', `${V}/equipment/template`)).body);
    const ws = wb.getWorksheet('อุปกรณ์');
    const head = ws.getRow(1).values;
    for (const r of rows) ws.addRow(head.map((h) => (h in r ? r[h] : '')).slice(1));
    return wb;
  };

  test('ดาวน์โหลดแบบฟอร์ม: มีวิธีใช้ ตัวอย่าง อาคาร ประเภท หน่วยงาน และรายการเลือก', async () => {
    const r = await admin.call('GET', `${V}/equipment/template`);
    assert.equal(r.status, 200);
    const wb = await load(r.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['วิธีใช้', 'อุปกรณ์', 'ตัวอย่าง', 'อาคาร', 'ประเภทอุปกรณ์', 'หน่วยงาน']);
    assert.deepEqual(sheetRows(wb.getWorksheet('อาคาร')).map((x) => x[0]), ['KBI', 'KBX']);
    assert.ok(sheetRows(wb.getWorksheet('ประเภทอุปกรณ์')).some((x) => x[0] === 'AP'));
    const head = wb.getWorksheet('อุปกรณ์').getRow(1).values;
    for (const h of ['รหัสอาคาร', 'รหัสครุภัณฑ์', 'รหัสประเภท', 'โซน', 'จุด', 'IP', 'x (ม.)', 'y (ม.)', 'สถานะการนำเข้า']) assert.ok(head.includes(h), h);
    // ผู้ใช้จังหวัดเห็นเฉพาะอาคารในจังหวัดตน
    const wb2 = await load((await op.call('GET', `${V}/equipment/template`)).body);
    assert.equal(sheetRows(wb2.getWorksheet('อาคาร')).length, 2);
  });

  test('อัปโหลด: ใหม่ตามโซน/จุด สร้างชั้นและโซนให้ วางบนผัง แถวสถานะ "ไม่ได้นำเข้า" ถูกข้าม', async () => {
    const wb = await fill([
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'C.7001-0001', 'รหัสประเภท': 'C', 'โซน': '2B3', 'จุด': 7, 'IP': '10.0.9.1', 'x (ม.)': 5, 'y (ม.)': 6, 'สถานะ': 'ใช้งาน' },
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'M.7001-1001', 'รหัสประเภท': 'M', 'โซน': '2B3', 'จุด': 7, 'x (ม.)': 5, 'y (ม.)': 6, 'หมายเหตุ': 'ติดตั้งร่วมกับ C.7001-0001' },
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'U.7001-2001', 'รหัสประเภท': 'U' },
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'C.7001-0001', 'รหัสประเภท': 'C', 'สถานะการนำเข้า': 'ไม่ได้นำเข้า: รหัสซ้ำในอาคารเดียวกัน' },
    ]);
    const dry = await upload(admin, wb, true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.data.toCreate, 3);
    const r = await upload(admin, wb);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.created, 3);
    assert.equal(r.body.data.skipped, 1);
    assert.equal(r.body.data.createdLocs, 2, 'ชั้น 2 และโซน 2B3');
    const pts = (await admin.call('GET', `/api/sites/${site.id}/asset-points`)).body;
    const p = pts.find((x) => x.pointCode === '2B3-7');
    assert.deepEqual([p.floor, p.x, p.y, p.items.length], [2, 5, 6, 2]);
    assert.equal(p.items.find((i) => i.assetTag === 'C.7001-0001').ip, '10.0.9.1');
    const ups = (await admin.call('GET', `${V}/equipment?q=U.7001-2001`)).body.data[0];
    assert.equal(ups.lifecycleStatus, 'DEPLOYED');
    assert.equal(ups.equipmentName, 'UPS');
  });

  test('ช่องว่าง = ค่าเดิม: แก้เฉพาะ IP ไม่ล้างตำแหน่ง ชื่อ หรือ Serial', async () => {
    const before = (await admin.call('GET', `${V}/equipment/${ref.a.equipmentId}`)).body.data;
    await admin.call('PATCH', `${V}/equipment/${ref.a.equipmentId}`, { version: before.version, serialNumber: 'SN-A' });
    const wb = await fill([{ 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'CAM-A', 'IP': '10.0.9.11' }]);
    const r = await upload(admin, wb);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.updated, 1);
    const a = (await admin.call('GET', `${V}/equipment/${ref.a.equipmentId}`)).body.data;
    assert.deepEqual([a.equipmentName, a.serialNumber, a.posFloor, a.posX, a.pointCode, a.primaryIp], [before.equipmentName, 'SN-A', before.posFloor, before.posX, before.pointCode, '10.0.9.11']);
  });

  test('ข้อผิดพลาดรายแถว: อาคารไม่มี / นอกสิทธิ์ / โซนผิดรูปแบบ — ไม่บันทึกอะไรเลย', async () => {
    const wb = await fill([
      { 'รหัสอาคาร': 'NOPE', 'รหัสครุภัณฑ์': 'X.1', 'รหัสประเภท': 'C' },
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'X.2', 'รหัสประเภท': 'C', 'โซน': 'A1' },
      { 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'X.3', 'รหัสประเภท': 'ZZZ' },
    ]);
    const r = await upload(admin, wb);
    assert.equal(r.status, 422);
    assert.deepEqual(r.body.error.details.errors.map((e) => e.row), [2, 3]);
    const wb2 = await fill([{ 'รหัสอาคาร': 'KBI', 'รหัสครุภัณฑ์': 'X.3', 'รหัสประเภท': 'ZZZ' }]);
    const r2 = await upload(admin, wb2);
    assert.equal(r2.status, 422);
    assert.match(JSON.stringify(r2.body), /ไม่พบประเภท/);
    assert.equal((await admin.call('GET', `${V}/equipment?q=X.`)).body.data.length, 0);
  });

  test('ส่งออกแบบฟอร์มแล้วอัปโหลดกลับได้โดยไม่มีอะไรเปลี่ยน', async () => {
    const r = await admin.call('GET', `${V}/equipment/export?format=th`);
    assert.equal(r.status, 200);
    const wb = await load(r.body);
    const rows = sheetRows(wb.getWorksheet('อุปกรณ์'));
    assert.ok(rows.length >= 6);
    const head = wb.getWorksheet('อุปกรณ์').getRow(1).values.slice(1);
    const a = rows.find((x) => x[head.indexOf('รหัสครุภัณฑ์')] === 'CAM-A');
    assert.equal(a[head.indexOf('รหัสอาคาร')], 'KBI');
    assert.equal(a[head.indexOf('โซน')], '');
    const back = await upload(admin, wb);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.data.created, 0);
    assert.equal(back.body.data.updated, 0);
  });
}
