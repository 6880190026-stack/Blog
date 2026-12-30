// ทดสอบพอร์ทัลผู้ใช้เครื่อง: นำเข้ารายชื่อ · OTP (ไม่บอกว่ารหัสมีอยู่ไหม · จำกัดครั้ง · หมดอายุ) · เห็นเฉพาะเครื่อง/License ของตัวเอง · แจ้งปัญหา
//   TEST_DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { listen, smsBox, setConfig } from './_server.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบพอร์ทัลผู้ใช้เครื่อง: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'st-bucket-'));
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES = '';
  process.env.SMS_PROVIDER = 'console';
  delete process.env.AI_BASE_URL;

  const { pool, migrate } = await import('../src/db.js');
  const { store } = await import('../src/storage.js');
  const { bootstrapAdmin } = await import('../src/auth.js');
  const { createApp } = await import('../src/app.js');
  const { smsOutbox } = await import('../src/sms.js');

  let server, base;
  const client = () => {
    let cookie = '';
    const call = async (method, p, body, form) => {
      const headers = { 'X-Requested-With': 'cctv3d' };
      if (cookie) headers.Cookie = cookie;
      let payload = form;
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null), setCookie: set };
    };
    return { call, login: (u, pw) => call('POST', '/api/auth/login', { username: u, password: pw }) };
  };
  const admin = client(), op = client(), staff = client(), other = client();
  const V = '/api/v1', P = '/api/v1/public/staff';
  const ref = {};
  const xlsx = async (rows) => {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('รายชื่อ');
    rows.forEach((r) => ws.addRow(r));
    const fd = new FormData(); fd.append('file', new Blob([Buffer.from(await wb.xlsx.writeBuffer())]), 'staff.xlsx');
    return fd;
  };
  const lastOtp = async () => (await smsBox(smsOutbox)).at(-1)?.message.match(/OTP (\d{6})/)?.[1];

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    ({ server, base } = await listen(createApp));
    assert.equal((await admin.login('admin', 'Admin-12345!')).status, 200);
    await admin.call('POST', '/api/users', { username: 'op1', password: 'Password-123', role: 'operator' });
    await op.login('op1', 'Password-123');
    const bkk = (await pool.query("SELECT id FROM provinces WHERE name='กรุงเทพมหานคร'")).rows[0].id;
    const typeId = (await admin.call('GET', `${V}/equipment-types?activeOnly=true`)).body.data[0].equipmentTypeId;
    const loc = (await admin.call('POST', `${V}/locations`, { locationCode: 'BKK-S', locationName: 'อาคาร S', locationType: 'BUILDING', provinceId: bkk })).body.data.locationId;
    const eq = async (tag) => (await admin.call('POST', `${V}/equipment`, { assetTag: tag, equipmentName: `เครื่อง ${tag}`, equipmentTypeId: typeId, locationId: loc, lifecycleStatus: 'DEPLOYED' })).body.data.equipmentId;
    ref.mine = await eq('PC-MINE-01'); ref.other = await eq('PC-OTHER-01');
    const lic = (key, user, eqId, exp, phone = '') => pool.query(`INSERT INTO software_licenses (uniq_key, vendor, product_name, license_account, user_name, phone, equipment_id, status, expires_on)
      VALUES ($1,'Microsoft','Office 2021','acct@corp.test',$2,$3,$4,'INSTALLED',$5)`, [key, user, phone, eqId, exp]);
    await lic('k1', 'นายสมชาย  ใจดี', ref.mine, '2020-01-01');
    await lic('k2', 'นางสาวสมหญิง รักงาน', ref.other, null);
  });
  after(async () => { server?.close(); await pool.end(); });

  test('นำเข้ารายชื่อเจ้าหน้าที่: เฉพาะ Central Admin · แถวผิดไม่บันทึกทั้งไฟล์ · ปรับปรุงตามรหัสพนักงาน', async () => {
    assert.equal((await op.call('POST', `${V}/staff/import`, undefined, await xlsx([['รหัสพนักงาน', 'ชื่อ-สกุล', 'เบอร์มือถือ']]))).status, 403);
    let r = await admin.call('POST', `${V}/staff/import`, undefined, await xlsx([['รหัสพนักงาน', 'ชื่อ-สกุล', 'เบอร์มือถือ', 'หน่วยงาน'], ['E001', 'สมชาย ใจดี', '081-234-5678', 'ฝ่ายบริหาร'], ['E002', 'ใครสักคน', '1234', '']]));
    assert.equal(r.status, 422);
    assert.equal((await pool.query('SELECT count(*)::int n FROM staff_directory')).rows[0].n, 0);
    r = await admin.call('POST', `${V}/staff/import`, undefined, await xlsx([['รหัสพนักงาน', 'ชื่อ-สกุล', 'เบอร์มือถือ', 'หน่วยงาน'], ['E001', 'สมชาย ใจดี', '+66 81 234 5678', 'ฝ่ายบริหาร'], ['E002', 'สมศรี มีสุข', '0899999999', 'ฝ่ายคลัง']]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.data.inserted, r.body.data.updated], [2, 0]);
    const list = await admin.call('GET', `${V}/staff`);
    const e1 = list.body.data.find((x) => x.employeeCode === 'E001');
    assert.equal(e1.phone, '0812345678');
    assert.equal(e1.devices, 1, 'จับคู่ชื่อในทะเบียน License แม้มีคำนำหน้าและเว้นวรรคต่างกัน');
    assert.equal(list.body.meta.smsEnabled, true);
    ref.e2 = list.body.data.find((x) => x.employeeCode === 'E002').staffId;
  });

  test('OTP: รหัสที่ไม่มีอยู่ตอบเหมือนกันและไม่ส่ง SMS · รหัสถูกส่ง SMS ไปเบอร์ที่ลงทะเบียน', async () => {
    const n0 = (await smsBox(smsOutbox)).length;
    const a = await other.call('POST', `${P}/otp`, { employeeCode: 'NOPE99' });
    assert.equal(a.status, 200);
    assert.equal((await smsBox(smsOutbox)).length, n0, 'ไม่ส่ง SMS ให้รหัสที่ไม่มี');
    const b = await staff.call('POST', `${P}/otp`, { employeeCode: 'e001' });
    assert.equal(b.status, 200);
    assert.equal(b.body.data.message, a.body.data.message, 'ข้อความเหมือนกัน ไม่บอกว่ารหัสมีอยู่');
    assert.equal((await smsBox(smsOutbox)).at(-1).to, '0812345678');
    assert.match(await lastOtp(), /^\d{6}$/);
  });

  test('ยืนยัน OTP: ผิด 5 ครั้งรหัสนั้นใช้ไม่ได้ · ขอใหม่แล้วเข้าได้ · ใช้ซ้ำไม่ได้', async () => {
    const otp = await lastOtp();
    for (let i = 0; i < 5; i++) assert.equal((await staff.call('POST', `${P}/verify`, { employeeCode: 'E001', otp: otp === '000000' ? '111111' : '000000' })).status, 401);
    assert.equal((await staff.call('POST', `${P}/verify`, { employeeCode: 'E001', otp })).status, 401, 'ผิดครบ 5 ครั้งแล้ว รหัสเดิมใช้ไม่ได้');
    await staff.call('POST', `${P}/otp`, { employeeCode: 'E001' });
    const r = await staff.call('POST', `${P}/verify`, { employeeCode: 'E001', otp: await lastOtp() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.setCookie, /sats_staff=.*HttpOnly/i);
    assert.equal((await other.call('POST', `${P}/verify`, { employeeCode: 'E001', otp: await lastOtp() })).status, 401, 'OTP ใช้ได้ครั้งเดียว');
  });

  test('หน้าของฉัน: เห็นเฉพาะเครื่องและ License ของตัวเอง ไม่มีบัญชี License', async () => {
    assert.equal((await other.call('GET', `${P}/me`)).status, 401);
    const r = await staff.call('GET', `${P}/me`);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.profile.fullName, 'สมชาย ใจดี');
    assert.deepEqual(r.body.data.devices.map((d) => d.assetTag), ['PC-MINE-01']);
    assert.equal(r.body.data.licenses.length, 1);
    assert.equal(r.body.data.licenses[0].expiry, 'EXPIRED');
    assert.doesNotMatch(JSON.stringify(r.body), /acct@corp\.test|0812345678|สมหญิง/);
  });

  test('แจ้งปัญหาจากพอร์ทัล: เฉพาะเครื่องของตัวเอง · ผูกกับเจ้าหน้าที่ · เห็นในรายการของฉันและคิวงาน', async () => {
    assert.equal((await staff.call('POST', `${P}/tickets`, { equipmentId: ref.other, symptom: 'เปิดไม่ติด' })).status, 422);
    const r = await staff.call('POST', `${P}/tickets`, { equipmentId: ref.mine, symptom: 'เปิดเครื่องไม่ติด ไฟไม่ขึ้น', category: 'HARDWARE' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = (await pool.query('SELECT * FROM service_tickets WHERE ticket_no=$1', [r.body.data.ticketNo])).rows[0];
    assert.equal(row.channel, 'WEB'); assert.equal(row.reporter_name, 'สมชาย ใจดี'); assert.equal(row.reporter_phone, '0812345678'); assert.ok(row.staff_id);
    const me = await staff.call('GET', `${P}/me`);
    assert.equal(me.body.data.tickets[0].ticketNo, r.body.data.ticketNo);
    assert.equal(me.body.data.devices[0].openTickets, 1);
    const q2 = await op.call('GET', `${V}/tickets?status=OPEN`);
    assert.equal(q2.body.data[0].channel, 'WEB');
    const a = (await pool.query("SELECT username FROM audit_log WHERE entity_name='ServiceTicket' AND action='CREATE'")).rows;
    assert.equal(a.at(-1).username, 'staff:E001');
  });

  test('รหัสเข้าใช้จาก Central Admin: แทน SMS · ใช้ครั้งเดียว · ออกใหม่ยกเลิกรหัสเดิม · ไม่เก็บรหัสใน Audit', async () => {
    const e1 = (await admin.call('GET', `${V}/staff?q=E001`)).body.data[0].staffId;
    assert.equal((await op.call('POST', `${V}/staff/${e1}/access-code`, {})).status, 403);
    const first = (await admin.call('POST', `${V}/staff/${e1}/access-code`, {})).body.data.accessCode;
    const r = await admin.call('POST', `${V}/staff/${e1}/access-code`, {});
    assert.equal(r.status, 201);
    const code = r.body.data.accessCode;
    assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.ok((await admin.call('GET', `${V}/staff?q=E001`)).body.data[0].accessCodeUntil, 'ตารางแสดงว่ามีรหัสค้างอยู่');
    const c1 = client();
    assert.equal((await c1.call('POST', `${P}/verify`, { employeeCode: 'E001', otp: first })).status, 401, 'รหัสเดิมถูกยกเลิกเมื่อออกใหม่');
    await c1.call('POST', `${P}/otp`, { employeeCode: 'E001' }); // ขอ OTP ทาง SMS ไม่ทำให้รหัสจาก Admin ถูกยกเลิก
    const v = await c1.call('POST', `${P}/verify`, { employeeCode: 'E001', otp: code.toLowerCase().replace('-', ' ') });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal((await c1.call('GET', `${P}/me`)).status, 200);
    assert.equal((await client().call('POST', `${P}/verify`, { employeeCode: 'E001', otp: code })).status, 401, 'ใช้ได้ครั้งเดียว');
    const a = (await pool.query("SELECT action, detail::text d FROM audit_log WHERE entity_name='StaffPortal' ORDER BY 1")).rows;
    assert.ok(a.some((x) => x.action === 'ISSUE_ACCESS_CODE'));
    assert.ok(a.some((x) => x.action === 'LOGIN' && /ACCESS_CODE/.test(x.d)));
    assert.doesNotMatch(JSON.stringify(a), new RegExp(code.replace('-', '-?')), 'ไม่บันทึกตัวรหัสใน Audit');
    const st = (await other.call('GET', `${P}/status`)).body.data;
    assert.deepEqual([st.enabled, st.accessCode], [true, true]);
  });

  test('ลงทะเบียนด้วยตนเอง: รอ Central Admin อนุมัติก่อนเข้าใช้ · อนุมัติแล้วได้รหัสเข้าใช้ · ไม่อนุมัติต้องมีเหตุผล', async () => {
    const st = (await other.call('GET', `${P}/status`)).body.data;
    assert.equal(st.registration, true);
    const bkk = st.provinces.find((p) => p.name === 'กรุงเทพมหานคร').id;
    const reg = { employeeCode: 'E900', fullName: 'นายทดสอบ ลงทะเบียน', phone: '089-999-9999', unit: 'ส่วนบริหารทั่วไป', position: 'นักวิชาการ', provinceId: bkk, consent: true };
    assert.equal((await other.call('POST', `${P}/register`, { ...reg, consent: false, phone: '12' })).status, 422);
    let r = await other.call('POST', `${P}/register`, reg);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // รหัสที่มีอยู่แล้ว: ตอบเหมือนกัน ไม่เปลี่ยนข้อมูลเดิม
    const before = (await pool.query("SELECT full_name, phone, active FROM staff_directory WHERE employee_code='E001'")).rows[0];
    const dup = await other.call('POST', `${P}/register`, { ...reg, employeeCode: 'E001', fullName: 'คนอื่น แอบอ้าง', phone: '0811111111' });
    assert.equal(dup.status, 201);
    assert.equal(dup.body.data.message, r.body.data.message);
    assert.deepEqual((await pool.query("SELECT full_name, phone, active FROM staff_directory WHERE employee_code='E001'")).rows[0], before);
    // รออนุมัติ: เข้าใช้ไม่ได้ เปิดใช้งานตรงๆ ไม่ได้
    const c1 = client();
    assert.equal((await c1.call('POST', `${P}/verify`, { employeeCode: 'E900', otp: 'ABCD-EFGH' })).body.error.code, 'REGISTRATION_PENDING');
    const list = await admin.call('GET', `${V}/staff?reg=PENDING`);
    assert.ok(list.body.meta.pending >= 1);
    const e900 = list.body.data.find((x) => x.employeeCode === 'E900');
    assert.equal(e900.regSource, 'SELF');
    assert.equal(e900.position, 'นักวิชาการ');
    assert.equal((await admin.call('PATCH', `${V}/staff/${e900.staffId}`, { active: true })).status, 409);
    assert.equal((await op.call('POST', `${V}/staff/${e900.staffId}/approve`, {})).status, 403);
    r = await admin.call('POST', `${V}/staff/${e900.staffId}/approve`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.data.accessCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal((await admin.call('POST', `${V}/staff/${e900.staffId}/approve`, {})).status, 409);
    assert.equal((await c1.call('POST', `${P}/verify`, { employeeCode: 'E900', otp: r.body.data.accessCode })).status, 200);
    assert.equal((await c1.call('GET', `${P}/me`)).status, 200);
    // ไม่อนุมัติ → ส่งคำขอใหม่ได้
    await other.call('POST', `${P}/register`, { ...reg, employeeCode: 'E901', fullName: 'นางทดสอบ ปฏิเสธ' });
    const e901 = (await admin.call('GET', `${V}/staff?reg=PENDING`)).body.data.find((x) => x.employeeCode === 'E901').staffId;
    assert.equal((await admin.call('POST', `${V}/staff/${e901}/reject`, {})).status, 422);
    assert.equal((await admin.call('POST', `${V}/staff/${e901}/reject`, { note: 'ไม่พบชื่อในทะเบียนบุคลากร' })).status, 200);
    assert.equal((await pool.query("SELECT reg_status FROM staff_directory WHERE employee_code='E901'")).rows[0].reg_status, 'REJECTED');
    await other.call('POST', `${P}/register`, { ...reg, employeeCode: 'E901', fullName: 'นางทดสอบ ปฏิเสธ' });
    assert.equal((await pool.query("SELECT reg_status FROM staff_directory WHERE employee_code='E901'")).rows[0].reg_status, 'PENDING');
    const a = (await pool.query("SELECT action FROM audit_log WHERE entity_name IN ('StaffRegistration','StaffPortal')")).rows.map((x) => x.action);
    assert.ok(['REGISTER', 'APPROVE', 'REJECT'].every((x) => a.includes(x)));
  });

  test('ออกจากระบบ / ปิดบัญชีเจ้าหน้าที่ = session หมดทันที · จำกัดการขอ OTP', async () => {
    await staff.call('POST', `${P}/logout`, {});
    assert.equal((await staff.call('GET', `${P}/me`)).status, 401);
    const s2 = client();
    await s2.call('POST', `${P}/otp`, { employeeCode: 'E002' });
    assert.equal((await s2.call('POST', `${P}/verify`, { employeeCode: 'E002', otp: await lastOtp() })).status, 200);
    assert.equal((await admin.call('PATCH', `${V}/staff/${ref.e2}`, { active: false })).status, 200);
    assert.equal((await s2.call('GET', `${P}/me`)).status, 401);
    const n0 = (await smsBox(smsOutbox)).length;
    for (let i = 0; i < 3; i++) await client().call('POST', `${P}/otp`, { employeeCode: 'E001' });
    assert.ok((await smsBox(smsOutbox)).length - n0 <= 1, 'ต่อเจ้าหน้าที่ส่งได้ไม่เกิน 3 ครั้งต่อ 15 นาที');
  });
}
