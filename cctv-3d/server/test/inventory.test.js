// ทดสอบคลังอุปกรณ์ และเอกสาร เบิก / ยืม / คืน
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบคลังอุปกรณ์: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'inv-bucket-'));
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
      if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { call, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
  };
  const V = '/api/v1/inventory';
  const admin = client(), op = client(), op2 = client(), ro = client();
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
    for (const [u, role] of [['op1', 'operator'], ['op2', 'operator'], ['ro1', 'viewer']]) {
      await admin.call('POST', '/api/users', { username: u, password: 'Password-123', role });
    }
    await op.login('op1', 'Password-123');
    await op2.login('op2', 'Password-123');
    await ro.login('ro1', 'Password-123');
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='ชลบุรี'")).rows[0].id;
    ref.lch = (await admin.call('POST', '/api/v1/locations', { locationCode: 'LCH', locationName: 'ท่าเรือแหลมฉบัง', locationType: 'SITE', provinceId: prov })).body.data.locationId;
    ref.b1 = (await admin.call('POST', '/api/v1/locations', { locationCode: 'LCH-B1', locationName: 'อาคาร สทน.', locationType: 'BUILDING', parentLocationId: ref.lch })).body.data.locationId;
  });
  after(async () => { server?.close(); await pool.end(); });

  test('จัดการรายการคลัง: สร้าง, รหัสซ้ำ, รับเข้า, ปรับยอด และสิทธิ์', async () => {
    const mk = (b) => admin.call('POST', `${V}/items`, b);
    const poe = await mk({ itemCode: 'POE-INJ', itemName: 'PoE Injector', category: 'NETWORK', brand: 'TP-Link', stockQty: 5, minQty: 2 });
    assert.equal(poe.status, 201, JSON.stringify(poe.body));
    ref.poe = poe.body.data.itemId;
    ref.bat = (await mk({ itemCode: 'BAT-12V7', itemName: 'Battery 12V 7.5Ah', category: 'POWER', brand: 'EWAVE', unit: 'ก้อน', stockQty: 10 })).body.data.itemId;
    ref.hdd = (await mk({ itemCode: 'HDD-4TB', itemName: 'Harddisk 4TB', category: 'CCTV', brand: 'WD Purple', stockQty: 1, minQty: 1 })).body.data.itemId;
    assert.equal((await mk({ itemCode: 'poe-inj', itemName: 'ซ้ำ' })).status, 409);
    assert.equal((await op.call('POST', `${V}/items`, { itemCode: 'X1', itemName: 'x' })).status, 403);
    const rc = await admin.call('POST', `${V}/items/${ref.poe}/receive`, { qty: 3, note: 'PO-123' });
    assert.equal(rc.body.data.stockQty, 8);
    assert.equal((await admin.call('POST', `${V}/items/${ref.poe}/adjust`, { qty: 7 })).status, 422, 'ปรับยอดต้องมีเหตุผล');
    assert.equal((await admin.call('POST', `${V}/items/${ref.poe}/adjust`, { qty: 7, note: 'ตรวจนับ' })).body.data.stockQty, 7);
    const mv = (await ro.call('GET', `${V}/items/${ref.poe}/movements`)).body.data;
    assert.deepEqual(mv.map((m) => [m.reason, m.qtyChange, m.balance]), [['ADJUST', -1, 7], ['RECEIVE', 3, 8], ['RECEIVE', 5, 5]]);
    const low = (await ro.call('GET', `${V}/items?lowStock=true`)).body.data;
    assert.deepEqual(low.map((i) => i.itemCode), ['HDD-4TB']);
  });

  test('ใบเบิก: เลขที่ตามไซต์ ปี พ.ศ. เดือน, อนุมัติ, จ่ายแล้วตัดสต็อก', async () => {
    const body = { docType: 'ISSUE', locationId: ref.b1, requesterName: 'ทดสอบ ผู้เบิก', requesterPhone: '096-000-0000',
      purpose: 'เปลี่ยนแบตเตอรี่ UPS ตู้ชั้น 3', lines: [{ itemId: ref.bat, qty: 4 }, { itemId: ref.poe, qty: 2, serialNo: 'SN1,SN2' }] };
    const c1 = await op.call('POST', `${V}/requisitions`, body);
    assert.equal(c1.status, 201, JSON.stringify(c1.body));
    const be = String(new Date(Date.now() + 7 * 3600000).getUTCFullYear() + 543).slice(-2);
    const mm = String(new Date(Date.now() + 7 * 3600000).getUTCMonth() + 1).padStart(2, '0');
    assert.equal(c1.body.data.reqNo, `LCH-REQ-${be}${mm}-001`);
    assert.equal(c1.body.data.status, 'DRAFT');
    assert.equal((await op.call('POST', `${V}/requisitions`, { ...body, submit: true })).body.data.reqNo, `LCH-REQ-${be}${mm}-002`);
    ref.req = c1.body.data.reqId;
    // คนอื่นแก้ไม่ได้, ผู้ดูสร้างไม่ได้
    assert.equal((await op2.call('PATCH', `${V}/requisitions/${ref.req}`, { ...body, version: 1 })).status, 403);
    assert.equal((await ro.call('POST', `${V}/requisitions`, body)).status, 403);
    const ed = await op.call('PATCH', `${V}/requisitions/${ref.req}`, { ...body, lines: [{ itemId: ref.bat, qty: 4 }, { itemId: ref.poe, qty: 3 }], version: 1 });
    assert.equal(ed.status, 200);
    assert.equal(ed.body.data.lines[1].qty, 3);
    const act = (a, who = admin) => who.call('POST', `${V}/requisitions/${ref.req}/actions/${a}`, {});
    assert.equal((await act('approve')).status, 409, 'ยังไม่ส่งอนุมัติ');
    assert.equal((await act('submit', op)).body.data.status, 'SUBMITTED');
    assert.equal((await act('approve', op)).status, 403, 'ผู้ปฏิบัติงานอนุมัติไม่ได้');
    const ap = await act('approve');
    assert.deepEqual(ap.body.data.allowedActions, ['complete', 'cancel']);
    const done = await act('complete');
    assert.equal(done.body.data.status, 'COMPLETED');
    const items = Object.fromEntries((await ro.call('GET', `${V}/items`)).body.data.map((i) => [i.itemCode, i.stockQty]));
    assert.equal(items['BAT-12V7'], 6);
    assert.equal(items['POE-INJ'], 4);
    assert.equal((await act('cancel')).status, 409, 'จ่ายแล้วยกเลิกไม่ได้');
  });

  test('สต็อกไม่พอ = ไม่ตัดอะไรเลย', async () => {
    const r = await admin.call('POST', `${V}/requisitions`, { docType: 'ISSUE', requesterName: 'x', submit: true,
      lines: [{ itemId: ref.bat, qty: 1 }, { itemId: ref.hdd, qty: 5 }] });
    assert.equal(r.body.data.reqNo.startsWith('HQ-REQ-'), true, 'ไม่ระบุสถานที่ใช้ HQ');
    await admin.call('POST', `${V}/requisitions/${r.body.data.reqId}/actions/approve`, {});
    const c = await admin.call('POST', `${V}/requisitions/${r.body.data.reqId}/actions/complete`, {});
    assert.equal(c.status, 409);
    assert.equal(c.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(c.body.error.details[0].itemCode, 'HDD-4TB');
    const items = Object.fromEntries((await ro.call('GET', `${V}/items`)).body.data.map((i) => [i.itemCode, i.stockQty]));
    assert.equal(items['BAT-12V7'], 6, 'แบตไม่ถูกตัด');
  });

  test('ยืมแล้วคืน: สต็อกกลับครบ, ค้างคืนเกินกำหนดแสดงในสรุป', async () => {
    const noDue = await op.call('POST', `${V}/requisitions`, { docType: 'BORROW', requesterName: 'ช่าง', lines: [{ itemId: ref.poe, qty: 1 }] });
    assert.equal(noDue.status, 422);
    const b = await op.call('POST', `${V}/requisitions`, { docType: 'BORROW', requesterName: 'ช่าง', dueDate: '2020-01-01', submit: true, lines: [{ itemId: ref.poe, qty: 2 }] });
    assert.match(b.body.data.reqNo, /^HQ-BRW-/);
    const id = b.body.data.reqId;
    await admin.call('POST', `${V}/requisitions/${id}/actions/approve`, {});
    await admin.call('POST', `${V}/requisitions/${id}/actions/complete`, {});
    let it = (await ro.call('GET', `${V}/items?q=POE`)).body.data[0];
    assert.deepEqual([it.stockQty, it.onLoan], [2, 2]);
    const sum = (await ro.call('GET', `${V}/summary`)).body.data;
    assert.deepEqual([sum.onLoan, sum.overdue], [1, 1]);
    assert.equal((await ro.call('GET', `${V}/requisitions?overdue=true`)).body.data.length, 1);
    const ret = await admin.call('POST', `${V}/requisitions/${id}/actions/return`, { note: 'คืนครบ' });
    assert.equal(ret.body.data.status, 'RETURNED');
    it = (await ro.call('GET', `${V}/items?q=POE`)).body.data[0];
    assert.deepEqual([it.stockQty, it.onLoan], [4, 0]);
  });

  test('ออกแบบฟอร์ม Word และ Audit', async () => {
    const d = await ro.call('GET', `${V}/requisitions/${ref.req}/docx`);
    assert.equal(d.status, 200);
    assert.equal(d.body.subarray(0, 2).toString(), 'PK');
    assert.match(d.headers.get('content-disposition'), /LCH-REQ-\d{4}-001\.docx/);
    const a = (await admin.call('GET', `/api/v1/audit?entity=Requisition`)).body.data;
    assert.ok(a.some((x) => x.action === 'STATUS_CHANGE' && x.after?.status === 'COMPLETED'));
  });
}
