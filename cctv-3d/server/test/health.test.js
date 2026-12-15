// ทดสอบตรวจปัญหาล่วงหน้า: IP ซ้ำ/ผิดปกติ อุปกรณ์ดับบ่อย และสิทธิ์เฉพาะ Central Admin
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบตรวจปัญหา: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES ??= '';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'health-bucket-'));

  const { pool, migrate } = await import('../src/db.js');
  const { store } = await import('../src/storage.js');
  const { bootstrapAdmin } = await import('../src/auth.js');
  const { createApp } = await import('../src/app.js');

  let server, base;
  const client = () => {
    let cookie = '';
    const call = async (method, p, body) => {
      const headers = { 'X-Requested-With': 'cctv3d' };
      if (cookie) headers.Cookie = cookie;
      let payload;
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { call, cookie: () => cookie, login: (u, pw) => call('POST', '/api/auth/login', { username: u, password: pw }) };
  };
  const admin = client(), pa = client(), am = client();
  const V = '/api/v1';
  const ref = {};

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
    await admin.call('POST', '/api/users', { username: 'padm', password: 'Password-123', role: 'admin', province_ids: [prov] });
    await admin.call('POST', '/api/users', { username: 'am1', password: 'Password-123', role: 'asset_manager' });
    await pa.login('padm', 'Password-123');
    await am.login('am1', 'Password-123');
    const site = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'KBI', name: 'ธนารักษ์พื้นที่กระบี่', floors: 1 })).body;
    ref.site = site.id;
    const l = await admin.call('POST', `${V}/locations`, { locationCode: 'KBI', locationName: 'อาคาร KBI', locationType: 'BUILDING', provinceId: prov, siteId: site.id });
    const types = (await admin.call('GET', `${V}/equipment-types`)).body.data;
    const C = types.find((t) => t.typeCode === 'C').equipmentTypeId;
    const mk = async (tag, ip, description = '') => {
      const r = await admin.call('POST', `${V}/equipment`, { assetTag: tag, equipmentName: tag, equipmentTypeId: C, lifecycleStatus: 'DEPLOYED', description,
        locationId: l.body.data.locationId, identifiers: ip ? [{ identifierType: 'IP', identifierValue: ip }] : [] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data;
    };
    for (let i = 1; i <= 11; i++) await mk(`C.6600-00${String(i).padStart(2, '0')}`, `10.169.11.${i}`);
    ref.out = await mk('C.6600-0099', '192.168.50.7');                                        // นอกวง
    ref.dup = await mk('C.6600-0098', '', 'IP ในผัง 10.169.11.5 ซ้ำกับ C.6600-0005 (KBI) (ไม่ได้บันทึก IP)');
    await pool.query(`INSERT INTO software_licenses (uniq_key, vendor, product_name, license_account, sticker_no, ip_address, province_id, site_id, status)
      VALUES ('a', 'Adobe', 'Acrobat', 'x1', '6600-0077', '10.169.11.3', $1, $2, 'INSTALLED'), ('b', 'Adobe', 'Acrobat', 'x2', '6600-0078', '10.169.11.200', $1, $2, 'INSTALLED'),
             ('c', 'Adobe', 'Acrobat', 'x3', '6600-0079', '10.169.11.200', $1, $2, 'INSTALLED')`, [prov, site.id]);
    for (let i = 0; i < 3; i++) {
      await pool.query(`INSERT INTO incidents (site_id, device_kind, device_id, ip, started_at, resolved_at) VALUES ($1, 'asset', 'C.6600-0002', '10.169.11.2', now() - ($2 || ' days')::interval, now() - ($2 || ' days')::interval + interval '1 hour')`, [site.id, String(i + 1)]);
    }
    await pool.query(`INSERT INTO incidents (site_id, device_kind, device_id, ip, started_at) VALUES ($1, 'asset', 'C.6600-0004', '10.169.11.4', now() - interval '2 days')`, [site.id]);
  });
  after(async () => { server?.close(); await pool.end(); });

  test('ตรวจพบ IP ซ้ำ IP ใน License เป็นของเครื่องอื่น IP ซ้ำหลาย License IP นอกวง ดับบ่อย และดับนาน', async () => {
    const r = await admin.call('GET', `${V}/health/issues`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = Object.fromEntries(r.body.data.checks.map((x) => [x.code, x]));
    assert.equal(c.ip_dup_plan.count, 1);
    assert.equal(c.ip_dup_plan.items[0].ip, '10.169.11.5');
    assert.equal(c.ip_sw_other_device.count, 1);
    assert.equal(c.ip_sw_other_device.items[0].assetTag, 'C.6600-0003');
    assert.equal(c.ip_sw_dup.count, 1);
    assert.equal(c.ip_sw_dup.items[0].ip, '10.169.11.200');
    assert.equal(c.ip_subnet.count, 1);
    assert.equal(c.ip_subnet.items[0].assetTag, 'C.6600-0099');
    assert.equal(c.flapping.count, 1);
    assert.equal(c.down_24h.count, 1);
    assert.ok(r.body.data.critical >= 4);
    const s = (await admin.call('GET', `${V}/health/summary`)).body.data;
    assert.equal(s.critical, r.body.data.critical);
  });

  test('ชื่ออาคาร/จังหวัด/สถานที่ภาษาไทย และส่งออก Excel', async () => {
    const c = Object.fromEntries((await admin.call('GET', `${V}/health/issues`)).body.data.checks.map((x) => [x.code, x]));
    const it = c.ip_subnet.items[0];
    assert.equal(it.siteName, 'ธนารักษ์พื้นที่กระบี่');
    assert.equal(it.provinceName, 'กระบี่');
    assert.equal(it.locationName, 'อาคาร KBI');
    assert.equal(c.flapping.items[0].siteName, 'ธนารักษ์พื้นที่กระบี่');
    const res = await fetch(`${base}${V}/health/export`, { headers: { Cookie: admin.cookie() } });
    assert.equal(res.status, 200);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    const ws = wb.getWorksheet('รายการปัญหา');
    assert.equal(ws.getRow(1).getCell(5).value, 'อาคาร');
    const rows = ws.getSheetValues().slice(2).filter(Boolean);
    assert.ok(rows.some((r) => r[5] === 'ธนารักษ์พื้นที่กระบี่' && r[8] === 'C.6600-0099'));
    assert.ok(wb.getWorksheet('สรุป'));
    assert.equal((await fetch(`${base}${V}/health/export`, { headers: { Cookie: pa.cookie() } })).status, 403);
  });

  test('ตรวจ IP ก่อนบันทึก', async () => {
    const used = (await admin.call('GET', `${V}/health/ip-check?ip=10.169.11.3`)).body.data;
    assert.equal(used.equipment[0].assetTag, 'C.6600-0003');
    assert.equal(used.software[0].stickerNo, '6600-0077');
    const free = (await admin.call('GET', `${V}/health/ip-check?ip=10.169.11.250`)).body.data;
    assert.equal(free.equipment.length + free.software.length, 0);
  });

  test('เฉพาะ Central Admin: Admin รายจังหวัดและ Asset Manager ใช้ไม่ได้', async () => {
    for (const who of [pa, am]) {
      assert.equal((await who.call('GET', `${V}/health/issues`)).status, 403);
      assert.equal((await who.call('GET', `${V}/health/summary`)).status, 403);
      assert.equal((await who.call('GET', `${V}/health/ip-check?ip=10.169.11.3`)).status, 403);
    }
  });
}
