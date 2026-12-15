// ทดสอบคำขอเปลี่ยนแปลงอุปกรณ์จากหน้างาน และการอนุมัติโดย Central Admin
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
  test('ข้ามการทดสอบคำขอเปลี่ยนแปลง: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'chg-bucket-'));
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

  const CR = `${V}/change-requests`;
  const pointsOf = async () => (await admin.call('GET', `/api/sites/${site.id}/asset-points`)).body;

  test('ย้ายตำแหน่ง: ผู้ปฏิบัติงานส่งคำขอ ผังยังไม่เปลี่ยนจนกว่า Central Admin อนุมัติ', async () => {
    assert.equal((await viewer.call('POST', CR, { siteId: site.id, changeType: 'MOVE', equipmentId: ref.a.equipmentId, posFloor: 2, posX: 3, posY: 4 })).status, 403);
    const bad = await op.call('POST', CR, { siteId: siteB.id, changeType: 'MOVE', equipmentId: ref.a.equipmentId, posFloor: 2, posX: 3, posY: 4 });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.code, 'NOT_IN_SITE');
    const r = await op.call('POST', CR, { siteId: site.id, changeType: 'MOVE', equipmentId: ref.a.equipmentId, posFloor: 2, posX: 3, posY: 4, note: 'ย้ายไปห้องประชุม' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.requestNo, /^KBI-CHG-\d{4}-001$/);
    assert.equal(r.body.data.status, 'PENDING');
    const dup = await op.call('POST', CR, { siteId: site.id, changeType: 'MOVE', equipmentId: ref.a.equipmentId, posFloor: 2, posX: 6, posY: 4 });
    assert.equal(dup.body.error.code, 'PENDING_EXISTS');
    let pts = await pointsOf();
    assert.ok(pts.find((p) => p.floor === 1 && p.items.some((i) => i.assetTag === 'CAM-A')));
    const list = await op.call('GET', `${CR}?status=PENDING`);
    assert.equal(list.body.meta.pending, 1);
    assert.equal(list.body.meta.canApprove, false);
    // ผู้ดูแลจังหวัดและผู้ปฏิบัติงานอนุมัติไม่ได้
    assert.equal((await op.call('POST', `${CR}/${r.body.data.requestId}/approve`, {})).status, 403);
    assert.equal((await provAdmin.call('POST', `${CR}/${r.body.data.requestId}/approve`, {})).status, 403);
    const ap = await admin.call('POST', `${CR}/${r.body.data.requestId}/approve`, { note: 'ตรวจแล้ว' });
    assert.equal(ap.status, 200, JSON.stringify(ap.body));
    assert.equal(ap.body.data.status, 'APPROVED');
    pts = await pointsOf();
    const moved = pts.find((p) => p.items.some((i) => i.assetTag === 'CAM-A'));
    assert.deepEqual([moved.floor, moved.x, moved.y], [2, 3, 4]);
    assert.equal(moved.pointCode, '', 'P1 มีอุปกรณ์อื่นอยู่ด้วย จึงแยกเป็นจุดใหม่');
    assert.ok(pts.find((p) => p.pointCode === 'P1' && p.items.length === 1));
    const hist = (await admin.call('GET', `${V}/equipment/${ref.a.equipmentId}/audit`)).body.data;
    assert.ok(hist.some((h) => h.action === 'POSITION_CHANGE'));
    assert.equal((await admin.call('POST', `${CR}/${r.body.data.requestId}/approve`, {})).status, 409);
  });

  test('เปลี่ยนเครื่อง: เครื่องเดิมเข้าคลัง เครื่องใหม่อยู่จุดเดิมและรับ IP เดิม', async () => {
    const r = await op.call('POST', CR, { siteId: site.id, changeType: 'REPLACE', equipmentId: ref.c.equipmentId, note: 'กล้องเสีย',
      newEquipment: { assetTag: 'CAM-C2', equipmentName: 'กล้องตัวใหม่', serialNumber: 'SN-NEW' }, oldStatus: 'IN_MAINTENANCE' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const ap = await admin.call('POST', `${CR}/${r.body.data.requestId}/approve`, {});
    assert.equal(ap.status, 200, JSON.stringify(ap.body));
    assert.equal(ap.body.data.result.newAssetTag, 'CAM-C2');
    const pts = await pointsOf();
    const p2 = pts.find((p) => p.pointCode === 'P2');
    assert.deepEqual(p2.items.map((i) => [i.assetTag, i.ip]), [['CAM-C2', '10.0.0.13']]);
    const old = (await admin.call('GET', `${V}/equipment/${ref.c.equipmentId}`)).body.data;
    assert.equal(old.lifecycleStatus, 'IN_MAINTENANCE');
    assert.equal(old.posFloor, null);
  });

  test('ติดตั้งเพิ่ม ถอดออก ไม่อนุมัติ และยกเลิก', async () => {
    const add = await op.call('POST', CR, { siteId: site.id, changeType: 'ADD', note: 'ติดตั้งจุดใหม่', posFloor: 1, posX: 30, posY: 8, pointCode: 'P9',
      equipment: { assetTag: 'AP-9', equipmentName: 'Access Point', equipmentTypeId: ref.ap, ip: '10.0.0.99' } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    assert.equal((await admin.call('POST', `${CR}/${add.body.data.requestId}/approve`, {})).status, 200);
    assert.ok((await pointsOf()).find((p) => p.pointCode === 'P9' && p.items[0].assetTag === 'AP-9'));

    const rm = await op.call('POST', CR, { siteId: site.id, changeType: 'REMOVE', equipmentId: ref.b.equipmentId, note: 'ถอดคืนคลัง' });
    assert.equal(rm.status, 201, JSON.stringify(rm.body));
    assert.equal((await admin.call('POST', `${CR}/${rm.body.data.requestId}/reject`, {})).status, 422, 'ต้องมีเหตุผล');
    const rj = await admin.call('POST', `${CR}/${rm.body.data.requestId}/reject`, { note: 'ยังใช้งานอยู่' });
    assert.equal(rj.body.data.status, 'REJECTED');
    assert.ok((await pointsOf()).some((p) => p.items.some((i) => i.assetTag === 'CAM-B')));

    const rm2 = await op.call('POST', CR, { siteId: site.id, changeType: 'REMOVE', equipmentId: ref.b.equipmentId, note: 'ถอด' });
    assert.equal((await viewer.call('POST', `${CR}/${rm2.body.data.requestId}/cancel`)).status, 403);
    assert.equal((await op.call('POST', `${CR}/${rm2.body.data.requestId}/cancel`)).body.data.status, 'CANCELLED');
    const rm3 = await op.call('POST', CR, { siteId: site.id, changeType: 'REMOVE', equipmentId: ref.b.equipmentId, note: 'ถอดจริง' });
    assert.equal((await admin.call('POST', `${CR}/${rm3.body.data.requestId}/approve`, {})).status, 200);
    assert.ok(!(await pointsOf()).some((p) => p.items.some((i) => i.assetTag === 'CAM-B')));
    assert.equal((await admin.call('GET', `${V}/equipment/${ref.b.equipmentId}`)).body.data.lifecycleStatus, 'IN_STOCK');
  });
}
