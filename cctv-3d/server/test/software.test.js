// ทดสอบทะเบียนซอฟต์แวร์ / License: นำเข้าไฟล์รายละเอียดการติดตั้ง จับคู่เครื่องด้วย Sticker ไม่เก็บรหัสผ่าน สิทธิ์รายจังหวัด
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบซอฟต์แวร์: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'sw-bucket-'));
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES ??= '';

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
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { call, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
  };
  const admin = client(), viewer = client(), op = client(), am = client();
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
    const lg = await admin.login('admin', 'Admin-12345!');
    assert.equal(lg.status, 200, JSON.stringify(lg.body));
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='กระบี่'")).rows[0].id;
    ref.bkk = (await pool.query("SELECT id FROM provinces WHERE name='กรุงเทพมหานคร'")).rows[0].id;
    await admin.call('POST', '/api/users', { username: 'view1', password: 'Password-123', role: 'viewer' });
    await admin.call('POST', '/api/users', { username: 'op1', password: 'Password-123', role: 'operator', province_ids: [prov] });
    await admin.call('POST', '/api/users', { username: 'am1', password: 'Password-123', role: 'asset_manager' });
    await am.login('am1', 'Password-123');
    await viewer.login('view1', 'Password-123');
    await op.login('op1', 'Password-123');
    const site = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'KBI', name: 'ธนารักษ์พื้นที่กระบี่', floors: 2 })).body;
    ref.site = site.id;
    const l = await admin.call('POST', `${V}/locations`, { locationCode: 'KBI', locationName: 'อาคาร KBI', locationType: 'BUILDING', provinceId: prov, siteId: site.id });
    assert.equal(l.status, 201, JSON.stringify(l.body));
    ref.loc = l.body.data.locationId;
    const types = (await admin.call('GET', `${V}/equipment-types`)).body.data;
    ref.t = Object.fromEntries(types.map((t) => [t.typeCode, t.equipmentTypeId]));
    ref.mk = async (tag, type, ip) => {
      const r = await admin.call('POST', `${V}/equipment`, { assetTag: tag, equipmentName: tag, equipmentTypeId: ref.t[type], lifecycleStatus: 'DEPLOYED',
        locationId: ref.loc, identifiers: ip ? [{ identifierType: 'IP', identifierValue: ip }] : [] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data;
    };
    ref.pc = await ref.mk('C.6302-0311', 'C', '10.169.11.116');
    await ref.mk('M.6302-0311', 'M');                     // จอเลขเดียวกัน ต้องเลือกคอมพิวเตอร์
    await ref.mk('C.6306-0155', 'C', '10.169.11.99');      // IP ในไฟล์ต่างจากเครื่อง
    await ref.mk('C.6105-0025', 'C', '10.169.11.127');     // เลขเดียวกัน 2 เครื่อง ใช้ IP ตัดสิน
    await ref.mk('NB.6105-0025', 'NB', '10.169.11.128');
    await ref.mk('C.6601-0001', 'C');                      // หลายเครื่อง IP ไม่ช่วย → ไม่ผูก
    await ref.mk('NB.6601-0001', 'NB');
  });
  after(async () => { server?.close(); await pool.end(); });

  /** ไฟล์รูปแบบเดียวกับ "รายละเอียดการติดตั้งซอฟต์แวร์" (มีคอลัมน์รหัสผ่าน) */
  const sourceFile = async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data (2)');
    ws.addRow(['ลำดับ', 'พื้นที่', 'หน่วยงาน', 'ที่อยู่', 'ประเภทรายการ', 'ยี่ห้อ', 'รุ่น', 'Sticker No.\n(ใช้ที่เครื่อง)', 'IP Address', 'E-Mail',
      'Password \nSoftware', 'Password \nOutlook', 'ผู้ใช้งาน', 'ตำแหน่ง', 'วันที่ติดตั้ง', 'โทรศัพท์', 'หมายเหตุ']);
    const pdf = ['โปรแกรมจัดการไฟล์ประเภท PDF', 'Adobe', 'Acobat Pro for teams'];
    const o = ['ภูมิภาค', 'สำนักงานธนารักษ์พื้นที่กระบี่', 'จ.กระบี่ 81000'];
    ws.addRow([1, ...o, ...pdf, '6302-0311', '10.169.11.116', 'KBI-SW-007@outlook.com', 'Secret@1', 'Secret@2', 'นาย ก', 'เจ้าหน้าที่', '21 พฤษภาคม 2569', 912584269, null]);
    ws.addRow([2, ...o, ...pdf, '6306-0155', '10.169.11.53', 'KBI-SW-008@outlook.com', 'Secret@1', 'Secret@2', 'นาย ข', '', '21 พฤษภาคม 2569', '095-419-8289', null]);
    ws.addRow([3, ...o, ...pdf, '6105-0025', '10.169.11.127', 'KBI-SW-009@outlook.com', 'Secret@1', 'Secret@2', '', '', '21 พฤษภาคม 2569', null, null]);
    ws.addRow([4, ...o, ...pdf, '6601-0001', '', 'KBI-SW-010@outlook.com', 'Secret@1', 'Secret@2', '', '', '21 พฤษภาคม 2569', null, null]);
    ws.addRow([5, ...o, ...pdf, '6999-0001', '', 'KBI-SW-011@outlook.com', 'Secret@1', 'Secret@2', '', '', '21 พฤษภาคม 2569', null, null]);
    ws.addRow([6, ...o, ...pdf, null, null, 'KBI-SW-012@outlook.com', 'Secret@1', 'Secret@2', null, null, null, null, null]);
    const c = wb.addWorksheet('ส่วนกลาง&ปริมณฑล');
    c.addRow(['ลำดับ', 'พื้นที่', 'หน่วยงาน', 'ที่อยู่', 'ยี่ห้อ', 'รุ่น', 'Sticker No.\n(ใช้ที่เครื่อง)', 'IP Address', 'E-Mail', 'วันที่ติดตั้ง']);
    c.addRow([1, 'ส่วนกลาง', 'สำนักงานเลขานุการกรม', 'แขวงพญาไท เขตพญาไท กรุงเทพฯ 10400', 'Adobe', 'Acobat Pro for teams', '6610-0115', '192.168.2.178', 'SECRETARY-SW-012@outlook.com', '20 พฤษภาคม 2569']);
    return wb;
  };
  const upload = async (who, wb, dry = false) => {
    const fd = new FormData();
    fd.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'sw.xlsx');
    return who.call('POST', `${V}/software/import${dry ? '?dryRun=true' : ''}`, fd);
  };

  test('นำเข้า: ไม่เก็บรหัสผ่าน จับคู่เครื่องด้วย Sticker แยกติดตั้งแล้ว/รอติดตั้ง', async () => {
    const dry = await upload(admin, await sourceFile(), true);
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.data.created, 0);
    assert.equal((await pool.query('SELECT count(*) FROM software_licenses')).rows[0].count, '0');

    const r = await upload(admin, await sourceFile());
    const d = r.body.data;
    assert.equal(d.rows, 7);
    assert.equal(d.created, 7);
    assert.deepEqual(d.ignoredColumns.sort(), ['Password Outlook', 'Password Software']);
    assert.equal(d.installed, 6);
    assert.equal(d.allocated, 1);
    assert.equal(d.linked, 3);
    assert.equal(d.unlinked, 3);
    assert.equal(d.ipDiffers, 1);
    assert.equal(d.productFixed, 7);
    const dump = JSON.stringify((await pool.query('SELECT * FROM software_licenses')).rows);
    assert.ok(!dump.includes('Secret@'), 'ห้ามมีรหัสผ่านในฐานข้อมูล');

    const list = (await admin.call('GET', `${V}/software?limit=100`)).body.data;
    const by = (acc) => list.find((x) => x.licenseAccount === acc);
    assert.equal(by('KBI-SW-007@outlook.com').assetTag, 'C.6302-0311');           // เลือกคอมพิวเตอร์ ไม่ใช่จอ
    assert.equal(by('KBI-SW-007@outlook.com').phone, '0912584269');              // เติม 0 ที่ Excel ตัดทิ้ง
    assert.equal(by('KBI-SW-007@outlook.com').installedOn, '2026-05-21');
    assert.equal(by('KBI-SW-007@outlook.com').productName, 'Acrobat Pro for teams');
    assert.match(by('KBI-SW-008@outlook.com').matchNote, /IP .*ต่างจาก/);
    assert.equal(by('KBI-SW-009@outlook.com').assetTag, 'C.6105-0025');           // IP ตัดสิน
    assert.equal(by('KBI-SW-010@outlook.com').equipmentId, null);
    assert.match(by('KBI-SW-010@outlook.com').matchNote, /หลายเครื่อง/);
    assert.match(by('KBI-SW-011@outlook.com').matchNote, /ไม่พบเครื่อง/);
    assert.equal(by('KBI-SW-011@outlook.com').siteCode, 'KBI');                   // จากคำนำหน้าบัญชี
    assert.equal(by('KBI-SW-012@outlook.com').status, 'ALLOCATED');
    assert.equal(by('SECRETARY-SW-012@outlook.com').provinceId, ref.bkk);          // ส่วนกลาง = กรุงเทพฯ

    const eqSw = (await admin.call('GET', `${V}/software?equipmentId=${ref.pc.equipmentId}`)).body.data;
    assert.equal(eqSw.length, 1);

    const again = (await upload(admin, await sourceFile())).body.data;
    assert.equal(again.created, 0);
    assert.equal(again.updated, 7);
  });

  test('สิทธิ์: ชื่อผู้ถือครอง IP และบัญชี License เห็น/ค้น/แก้/นำเข้าได้เฉพาะ Central Admin', async () => {
    const full = (await admin.call('GET', `${V}/software?limit=100`)).body.data;
    assert.ok(full.some((x) => x.userName === 'นาย ก' && x.ipAddress && x.licenseAccount));
    for (const who of [viewer, op, am]) {
      const rows = (await who.call('GET', `${V}/software?limit=100`)).body.data;
      assert.ok(rows.length > 0);
      for (const x of rows) {
        for (const k of ['userName', 'userPosition', 'phone', 'ipAddress', 'licenseAccount']) assert.equal(x[k], null, k);
        assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(x.matchNote), 'IP ในผลจับคู่ต้องถูกซ่อน');
      }
      assert.equal((await who.call('GET', `${V}/software?q=KBI-SW-007`)).body.meta.total, 0, 'ค้นด้วยอีเมลไม่ได้');
      assert.equal((await who.call('GET', `${V}/software?q=${encodeURIComponent('นาย ก')}`)).body.meta.total, 0, 'ค้นด้วยชื่อไม่ได้');
      const x = await who.call('GET', `${V}/software/export`);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(x.body);
      const head = wb.worksheets[0].getRow(1).values.join('|');
      assert.ok(!/IP Address|E-Mail|ผู้ใช้งาน|โทรศัพท์/.test(head), head);
      assert.ok(!JSON.stringify(wb.worksheets[0].getSheetValues()).includes('KBI-SW-'));
    }
    const o = (await op.call('GET', `${V}/software?limit=100`)).body;
    assert.equal(o.meta.total, 6);
    assert.ok(o.data.every((x) => x.siteCode === 'KBI'));
    assert.equal((await upload(op, await sourceFile())).status, 403);
    assert.equal((await upload(am, await sourceFile())).status, 403, 'asset_manager นำเข้าไฟล์ที่มีข้อมูลอ่อนไหวไม่ได้');
    assert.equal((await op.call('PATCH', `${V}/software/${o.data[0].licenseId}`, { note: 'x' })).status, 403);
    assert.equal((await am.call('PATCH', `${V}/software/${o.data[0].licenseId}`, { userName: 'x' })).status, 403);
    const okp = await am.call('PATCH', `${V}/software/${o.data[0].licenseId}`, { note: 'ตรวจแล้ว' });
    assert.equal(okp.status, 200, JSON.stringify(okp.body));
    assert.equal(okp.body.data.userName, null);
  });

  test('ผูกเครื่องเอง / จับคู่ใหม่หลังเพิ่มครุภัณฑ์ / ส่งออกแล้วนำเข้ากลับ', async () => {
    const list = (await admin.call('GET', `${V}/software?limit=100`)).body.data;
    const amb = list.find((x) => x.licenseAccount === 'KBI-SW-010@outlook.com');
    const p = await admin.call('PATCH', `${V}/software/${amb.licenseId}`, { assetTag: 'NB.6601-0001' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.data.assetTag, 'NB.6601-0001');
    assert.equal((await admin.call('PATCH', `${V}/software/${amb.licenseId}`, { assetTag: 'X.0000-0000' })).status, 422);

    await ref.mk('C.6999-0001', 'C');
    const re = (await admin.call('POST', `${V}/software/rematch`, {})).body.data;
    assert.equal(re.linked, 1);
    const now = (await admin.call('GET', `${V}/software?q=KBI-SW-011`)).body.data[0];
    assert.equal(now.assetTag, 'C.6999-0001');
    assert.equal(now.matchNote, '');

    const x = await admin.call('GET', `${V}/software/export`);
    assert.equal(x.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    const back = (await upload(admin, wb)).body.data;
    assert.equal(back.rows, 7);
    assert.equal(back.created, 0);
    assert.equal(back.errors.length, 0, JSON.stringify(back.errors));
    // ผูกเครื่องที่แก้เองต้องคงอยู่ (ไฟล์ส่งออกมีเลขครุภัณฑ์ในระบบ)
    assert.equal((await admin.call('GET', `${V}/software?q=KBI-SW-010`)).body.data[0].assetTag, 'NB.6601-0001');
  });

  test('จับคู่จาก IP เมื่อเลข Sticker พิมพ์ผิดเล็กน้อย / แนะนำเมื่อเลขต่างกันมาก', async () => {
    await ref.mk('C.6601-0115', 'C', '192.168.2.178');   // ไฟล์เขียน 6610-0115 (สลับหลัก)
    const r = (await admin.call('POST', `${V}/software/rematch`, {})).body.data;
    assert.equal(r.linked, 1);
    const x = (await admin.call('GET', `${V}/software?q=SECRETARY-SW-012`)).body.data[0];
    assert.equal(x.assetTag, 'C.6601-0115');
    assert.match(x.matchNote, /จับคู่จาก IP/);
    const v = (await viewer.call('GET', `${V}/software?limit=100`)).body.data.find((y) => y.licenseId === x.licenseId);
    assert.ok(!/192\.168/.test(v.matchNote), 'ผู้ใช้อื่นไม่เห็น IP ในหมายเหตุ');
  });

  test('ไฟล์รอบใหม่: บัญชีที่เคยรอติดตั้งได้ Sticker → ปรับรายการเดิม คงการผูกเครื่องเอง ไม่ลบค่าที่ไฟล์ไม่มี อ่านวันหมดอายุ', async () => {
    const before = Number((await pool.query('SELECT count(*) FROM software_licenses')).rows[0].count);
    const manual = (await admin.call('GET', `${V}/software?q=KBI-SW-010`)).body.data[0];
    assert.equal(manual.assetTag, 'NB.6601-0001');                    // ผูกเองไว้ในการทดสอบก่อนหน้า
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('ส่วนภูมิภาค');
    ws.addRow(['ลำดับ', 'พื้นที่', 'หน่วยงาน', 'ที่อยู่', 'ประเภทรายการ', 'ยี่ห้อ', 'รุ่น', 'Sticker No.\n(ใช้ที่เครื่อง)', 'IP Address', 'E-Mail', 'ผู้ใช้งาน', 'วันที่ติดตั้ง', 'วันที่ติดตั้ง']);
    const o = ['ภูมิภาค', 'สำนักงานธนารักษ์พื้นที่กระบี่', 'จ.กระบี่', 'โปรแกรมจัดการไฟล์ประเภท PDF', 'Adobe', 'Acobat Pro for teams'];
    ws.addRow([1, ...o, '6302-0311', '10.169.11.116', 'KBI-SW-007@outlook.com', '', '21 พฤษภาคม 2569', new Date(Date.UTC(2570, 4, 21))]);
    ws.addRow([2, ...o, '6601-0001', '', 'KBI-SW-010@outlook.com', '', '21 พฤษภาคม 2569', new Date(Date.UTC(2570, 4, 21))]);
    ws.addRow([3, ...o, '6306-0155', '', 'KBI-SW-012@outlook.com', 'นาย ค', '1 มิถุนายน 2569', new Date(Date.UTC(2570, 5, 1))]);
    const up = await upload(admin, wb);
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const r = up.body.data;
    assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
    assert.equal(r.created, 0, 'ไม่สร้างรายการซ้ำ');
    assert.equal(r.nowInstalled, 1);
    assert.equal(Number((await pool.query('SELECT count(*) FROM software_licenses')).rows[0].count), before);
    const by = async (q) => (await admin.call('GET', `${V}/software?q=${q}`)).body.data[0];
    const a = await by('KBI-SW-007');
    assert.equal(a.userName, 'นาย ก', 'ผู้ใช้ว่างในไฟล์ใหม่ = คงค่าเดิม');
    assert.equal(a.phone, '0912584269');
    assert.equal(a.expiresOn, '2027-05-21', 'ปี พ.ศ. ในช่องวันที่ของ Excel');
    assert.equal((await by('KBI-SW-010')).assetTag, 'NB.6601-0001', 'คงการผูกเครื่องเอง');
    const c = await by('KBI-SW-012');
    assert.equal(c.status, 'INSTALLED');
    assert.equal(c.stickerNo, '6306-0155');
    assert.equal(c.assetTag, 'C.6306-0155');
    const exp = (await admin.call('GET', `${V}/software?expiring=36500`)).body.meta.total;
    assert.equal(exp, 3);
  });

  test('แจ้งเตือนวันหมดอายุ: นับตามช่วง รายการใกล้หมด กรองและเรียงตามวันหมดอายุ', async () => {
    const all = (await admin.call('GET', `${V}/software?limit=100`)).body.data;
    const ago = new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
    const later = new Date(Date.now() + 75 * 864e5).toISOString().slice(0, 10);
    const pick = all.filter((x) => x.status !== 'REMOVED').slice(0, 3);
    for (const [x, d] of [[pick[0], ago], [pick[1], soon], [pick[2], later]]) {
      assert.equal((await admin.call('PATCH', `${V}/software/${x.licenseId}`, { expiresOn: d })).status, 200);
    }
    const e = (await admin.call('GET', `${V}/software/expiry`)).body.data;
    assert.ok(e.expired >= 1 && e.d30 >= 1 && e.d90 >= 1, JSON.stringify(e));
    assert.equal(e.soonest[0].expiresOn, ago, 'หมดอายุแล้วขึ้นก่อน');
    assert.ok(e.soonest.every((x) => x.expiresOn <= later));
    const ex = (await admin.call('GET', `${V}/software?expiry=expired`)).body.data;
    assert.ok(ex.length >= 1 && ex.every((x) => x.expiresOn < new Date().toISOString().slice(0, 10)));
    const d30 = (await admin.call('GET', `${V}/software?expiry=30`)).body.data;
    assert.ok(d30.some((x) => x.licenseId === pick[1].licenseId));
    const v = (await viewer.call('GET', `${V}/software/expiry`)).body.data;
    assert.ok(v.soonest.every((x) => x.userName === null && x.licenseAccount === null), 'ผู้ดูไม่เห็นข้อมูลผู้ถือครองในการแจ้งเตือน');
  });
}

// ประกาศท้ายไฟล์: ให้ import ของ software.js เกิดหลังตั้งค่า env ทั้งหมดแล้ว
test('อ่านวันที่ภาษาไทย / พ.ศ.', async () => {
  const { parseThaiDate } = await import('../src/software.js'); // หลังตั้ง DATABASE_URL
  assert.equal(parseThaiDate('20 พฤษภาคม 2569'), '2026-05-20');
  assert.equal(parseThaiDate('2 มิ.ย. 69'), '2026-06-02');
  assert.equal(parseThaiDate('15/06/2569'), '2026-06-15');
  assert.equal(parseThaiDate('2026-06-15'), '2026-06-15');
  assert.equal(parseThaiDate(''), null);
  assert.equal(parseThaiDate('31 กุมภาพันธ์ 2569'), undefined);
});

test('ระยะตัวเลขของเลขครุภัณฑ์ (สลับหลัก = 1)', async () => {
  const { digitDistance } = await import('../src/software.js');
  assert.equal(digitDistance('6610-0115', '6601-0115'), 1);
  assert.equal(digitDistance('6602-0148', '6602-0184'), 1);
  assert.equal(digitDistance('6307-0576', '6302-0576'), 1);
  assert.ok(digitDistance('6601-0503', '6306-0340') > 2);
});
