// ทดสอบ API v1 ทะเบียนสินทรัพย์ ตาม UAT-01..08 ในเอกสาร BRD v1.0 (Part F ข้อ 24)
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ ห้ามชี้ไปที่ฐานใช้งานจริง)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบทะเบียนสินทรัพย์: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'assets-bucket-'));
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
    const call = async (method, p, body, { raw = false } = {}) => {
      const headers = { 'X-Requested-With': 'cctv3d' };
      if (cookie) headers.Cookie = cookie;
      let payload;
      if (body instanceof FormData) payload = body;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const res = await fetch(base + p, { method, headers, body: payload });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      if (raw) return res;
      const ct = res.headers.get('content-type') || '';
      return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { call, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
  };
  const V = '/api/v1';
  const admin = client(), am = client(), op = client(), aud = client(), ro = client(), cmiMgr = client();
  const ref = {};
  let cmi, bkk;

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    const provs = (await pool.query("SELECT id, name FROM provinces WHERE name IN ('เชียงใหม่','กรุงเทพมหานคร')")).rows;
    cmi = provs.find((p) => p.name === 'เชียงใหม่').id;
    bkk = provs.find((p) => p.name === 'กรุงเทพมหานคร').id;
    assert.equal((await admin.login('admin', 'Admin-12345!')).status, 200);
    for (const [u, role, prov] of [['am1', 'asset_manager'], ['op1', 'operator'], ['aud1', 'auditor'], ['ro1', 'viewer'], ['cmi1', 'asset_manager', [cmi]]]) {
      const r = await admin.call('POST', '/api/users', { username: u, password: 'Password-123', role, province_ids: prov });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    await am.login('am1', 'Password-123');
    await op.login('op1', 'Password-123');
    await aud.login('aud1', 'Password-123');
    await ro.login('ro1', 'Password-123');
    await cmiMgr.login('cmi1', 'Password-123');
  });
  after(async () => { server?.close(); await pool.end(); });

  test('ข้อมูลอ้างอิง: ประเภทเริ่มต้น, ผู้ผลิต, หน่วยงาน, สถานที่แบบลำดับชั้น และกันวนซ้ำ', async () => {
    const types = await admin.call('GET', `${V}/equipment-types?activeOnly=true`);
    assert.equal(types.status, 200);
    assert.ok(types.body.meta.requestId);
    ref.switch = types.body.data.find((t) => t.typeCode === 'SWITCH').equipmentTypeId;
    ref.cctv = types.body.data.find((t) => t.typeCode === 'CCTV').equipmentTypeId;
    // เฉพาะ Central Admin แก้ข้อมูลอ้างอิงได้
    assert.equal((await am.call('POST', `${V}/manufacturers`, { manufacturerName: 'Cisco' })).status, 403);
    const m = await admin.call('POST', `${V}/manufacturers`, { manufacturerName: 'Cisco', website: 'https://cisco.com' });
    assert.equal(m.status, 201);
    ref.cisco = m.body.data.manufacturerId;
    assert.equal((await admin.call('POST', `${V}/manufacturers`, { manufacturerName: 'cisco' })).status, 409);
    const o = await admin.call('POST', `${V}/org-units`, { orgUnitCode: 'IT', orgUnitName: 'ฝ่ายเทคโนโลยีสารสนเทศ' });
    ref.it = o.body.data.orgUnitId;
    ref.fac = (await admin.call('POST', `${V}/org-units`, { orgUnitCode: 'FAC', orgUnitName: 'ฝ่ายอาคาร' })).body.data.orgUnitId;

    const site = await admin.call('POST', `${V}/locations`, { locationCode: 'BKK-HQ', locationName: 'สำนักงานใหญ่', locationType: 'SITE', provinceId: bkk });
    assert.equal(site.status, 201);
    const bld = await admin.call('POST', `${V}/locations`, { locationCode: 'BKK-HQ-A', locationName: 'อาคาร A', locationType: 'BUILDING', parentLocationId: site.body.data.locationId });
    assert.equal(bld.body.data.provinceId, bkk, 'ลูกใช้จังหวัดของแม่');
    const room = await admin.call('POST', `${V}/locations`, { locationCode: 'BKK-HQ-A-SR', locationName: 'ห้อง Server', locationType: 'ROOM', parentLocationId: bld.body.data.locationId });
    ref.hq = site.body.data.locationId; ref.bldA = bld.body.data.locationId; ref.room = room.body.data.locationId;
    // วนซ้ำ: ตั้งห้องเป็นแม่ของ site ไม่ได้
    const cyc = await admin.call('PATCH', `${V}/locations/${ref.hq}`, { parentLocationId: ref.room });
    assert.equal(cyc.status, 422);
    assert.equal(cyc.body.error.code, 'CIRCULAR_REFERENCE');
    const cmiSite = await admin.call('POST', `${V}/locations`, { locationCode: 'CMI-B6', locationName: 'อาคาร 6', locationType: 'BUILDING', provinceId: cmi });
    ref.b6 = cmiSite.body.data.locationId;
  });

  test('UAT-01 ลงทะเบียนอุปกรณ์ข้อมูลครบถ้วน ได้ UUID และ Audit', async () => {
    const r = await am.call('POST', `${V}/equipment`, {
      assetTag: 'AST-000123', equipmentName: 'Core Switch — Building A', equipmentTypeId: ref.switch, serialNumber: 'SN-123456',
      manufacturerId: ref.cisco, model: 'Model-X', criticality: 'HIGH', locationId: ref.room, ownerOrgUnitId: ref.it,
      purchaseDate: '2026-11-15', warrantyEndDate: '2029-11-14', purchaseCost: 125000, currencyCode: 'THB', lifecycleStatus: 'IN_STOCK',
      identifiers: [{ identifierType: 'IP', identifierValue: '10.109.1.10' }, { identifierType: 'MAC', identifierValue: 'aa-bb-cc-dd-ee-01' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const e = r.body.data;
    assert.match(e.equipmentId, /^[0-9a-f-]{36}$/);
    assert.equal(e.lifecycleStatus, 'IN_STOCK');
    assert.equal(e.operationalStatus, 'UNKNOWN');
    assert.equal(e.primaryIp, '10.109.1.10');
    ref.sw = e.equipmentId;
    const d = (await ro.call('GET', `${V}/equipment/${ref.sw}`)).body.data;
    assert.deepEqual(d.locationPath.map((x) => x.locationCode), ['BKK-HQ', 'BKK-HQ-A', 'BKK-HQ-A-SR']);
    assert.equal(d.identifiers.find((i) => i.identifierType === 'MAC').identifierValue, 'AA:BB:CC:DD:EE:01');
    assert.equal(d.currentAssignment.orgUnitCode, 'IT');
    assert.deepEqual(d.allowedTransitions, ['DEPLOYED', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED']);
    // ข้อมูลบังคับ
    const v = await am.call('POST', `${V}/equipment`, { assetTag: '', equipmentName: '', equipmentTypeId: 'x' });
    assert.equal(v.status, 422);
    assert.equal(v.body.error.code, 'VALIDATION_ERROR');
    assert.ok(v.body.error.details.length >= 3);
    // ลงทะเบียนเป็น DEPLOYED ต้องมีสถานที่
    const nl = await am.call('POST', `${V}/equipment`, { assetTag: 'AST-NL', equipmentName: 'x', equipmentTypeId: ref.cctv, lifecycleStatus: 'DEPLOYED' });
    assert.equal(nl.status, 422);
  });

  test('UAT-02 Asset Tag ซ้ำ และ IP ซ้ำ ถูกปฏิเสธ', async () => {
    const r = await am.call('POST', `${V}/equipment`, { assetTag: 'ast-000123', equipmentName: 'ซ้ำ', equipmentTypeId: ref.switch });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'ASSET_TAG_DUPLICATE');
    const ip = await am.call('POST', `${V}/equipment`, { assetTag: 'AST-IPDUP', equipmentName: 'IP ซ้ำ', equipmentTypeId: ref.cctv,
      identifiers: [{ identifierType: 'IP', identifierValue: '10.109.1.10' }] });
    assert.equal(ip.status, 409);
    assert.equal(ip.body.error.code, 'IDENTIFIER_DUPLICATE');
    assert.equal((await admin.call('GET', `${V}/equipment?q=AST-IPDUP`)).body.meta.pagination.total, 0, 'ไม่บันทึกครึ่งทาง');
  });

  test('UAT-03 ค้นหาด้วย Serial / IP / ชื่อ และกรองสถานที่รวมชั้นย่อย', async () => {
    await am.call('POST', `${V}/equipment`, { assetTag: 'CAM-001', equipmentName: 'กล้องหน้าอาคาร', equipmentTypeId: ref.cctv, locationId: ref.bldA,
      ownerOrgUnitId: ref.fac, lifecycleStatus: 'DEPLOYED', identifiers: [{ identifierType: 'IP', identifierValue: '10.109.2.21' }] });
    const by = async (qs) => (await ro.call('GET', `${V}/equipment?${qs}`)).body;
    assert.equal((await by('q=SN-123456')).data[0].assetTag, 'AST-000123');
    assert.equal((await by('q=10.109.2.21')).data[0].assetTag, 'CAM-001');
    assert.equal((await by(`q=${encodeURIComponent('หน้าอาคาร')}`)).data.length, 1);
    assert.equal((await by(`locationId=${ref.hq}`)).meta.pagination.total, 2, 'รวมอุปกรณ์ในอาคารและห้องลูก');
    assert.equal((await by('equipmentType=CCTV&lifecycleStatus=DEPLOYED')).data.length, 1);
    assert.equal((await by('q=%25')).meta.pagination.total, 0, 'อักขระ % ไม่ใช่ wildcard');
    const pg = await by('pageSize=1&page=2&sort=assetTag');
    assert.equal(pg.meta.pagination.total, 2);
    assert.equal(pg.data[0].assetTag, 'CAM-001');
    assert.equal((await ro.call('GET', `${V}/equipment?sort=hack`)).status, 422);
    // ผู้ใช้จำกัดจังหวัดเชียงใหม่ไม่เห็นอุปกรณ์กรุงเทพ
    assert.equal((await cmiMgr.call('GET', `${V}/equipment`)).body.meta.pagination.total, 0);
    assert.equal((await cmiMgr.call('GET', `${V}/equipment/${ref.sw}`)).status, 404);
    const own = await cmiMgr.call('POST', `${V}/equipment`, { assetTag: 'CMI-CAM-1', equipmentName: 'กล้อง อาคาร 6', equipmentTypeId: ref.cctv, locationId: ref.b6 });
    assert.equal(own.status, 201);
    assert.equal((await cmiMgr.call('POST', `${V}/equipment`, { assetTag: 'CMI-X', equipmentName: 'x', equipmentTypeId: ref.cctv, locationId: ref.room })).status, 422);
  });

  test('UAT-04 / UAT-05 เปลี่ยน Lifecycle ตาม Transition Rule', async () => {
    const t = (id, body, who = am) => who.call('POST', `${V}/equipment/${id}/lifecycle-transitions`, body);
    assert.equal((await t(ref.sw, { targetStatus: 'DEPLOYED' })).status, 422, 'ต้องมีเหตุผล');
    const okr = await t(ref.sw, { targetStatus: 'DEPLOYED', reason: 'ติดตั้งห้อง Server' });
    assert.equal(okr.status, 200);
    assert.equal(okr.body.data.lifecycleStatus, 'DEPLOYED');
    const badr = await t(ref.sw, { targetStatus: 'DISPOSED', reason: 'ข้ามขั้น' });
    assert.equal(badr.status, 409);
    assert.equal(badr.body.error.code, 'INVALID_TRANSITION');
    assert.equal((await ro.call('GET', `${V}/equipment/${ref.sw}`)).body.data.lifecycleStatus, 'DEPLOYED', 'ไม่เปลี่ยนข้อมูล');
    assert.equal((await t(ref.sw, { targetStatus: 'IN_MAINTENANCE', reason: 'x' }, op)).status, 403, 'Operator เปลี่ยน lifecycle ไม่ได้');
    const h = (await aud.call('GET', `${V}/equipment/${ref.sw}/history?domain=LIFECYCLE`)).body.data;
    assert.deepEqual(h.map((x) => `${x.oldStatus}>${x.newStatus}`), ['IN_STOCK>DEPLOYED', 'null>IN_STOCK']);
    assert.equal(h[0].changedBy, 'am1');
    assert.equal(h[0].reason, 'ติดตั้งห้อง Server');
  });

  test('Operational Status แยกจาก Lifecycle: Operator บันทึกด้วยตนเองได้', async () => {
    const r = await op.call('POST', `${V}/equipment/${ref.sw}/operational-status`, { status: 'OFFLINE', reason: 'ตรวจหน้างาน ไฟไม่เข้า' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.operationalStatus, 'OFFLINE');
    assert.equal(r.body.data.lifecycleStatus, 'DEPLOYED');
    assert.equal((await ro.call('POST', `${V}/equipment/${ref.sw}/operational-status`, { status: 'ONLINE' })).status, 403);
    const dash = (await ro.call('GET', `${V}/dashboard`)).body.data;
    assert.equal(dash.kpi.totalAssets, 3);
    assert.equal(dash.kpi.deployed, 2);
    assert.equal(dash.kpi.offlineAlert, 1);
    assert.equal(dash.byType.CCTV, 2);
    assert.equal(dash.recentChanges[0].newStatus, 'OFFLINE');
    assert.equal((await cmiMgr.call('GET', `${V}/dashboard`)).body.data.kpi.totalAssets, 1, 'KPI ตามสิทธิ์จังหวัด');
  });

  test('แก้ไขข้อมูลอุปกรณ์: กันบันทึกทับ (version) และเปลี่ยนสถานที่ต้องผ่านการโอนย้าย', async () => {
    const cur = (await am.call('GET', `${V}/equipment/${ref.sw}`)).body.data;
    assert.equal((await am.call('PATCH', `${V}/equipment/${ref.sw}`, { model: 'Model-Y' })).status, 422, 'ต้องส่ง version');
    const u = await am.call('PATCH', `${V}/equipment/${ref.sw}`, { model: 'Model-Y', version: cur.version });
    assert.equal(u.status, 200);
    assert.equal(u.body.data.model, 'Model-Y');
    const stale = await am.call('PATCH', `${V}/equipment/${ref.sw}`, { model: 'Model-Z', version: cur.version });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal((await am.call('PATCH', `${V}/equipment/${ref.sw}`, { locationId: ref.hq, version: u.body.data.version })).body.error.code, 'USE_TRANSFER');
    assert.equal((await am.call('PATCH', `${V}/equipment/${ref.sw}`, { warrantyEndDate: '2020-01-01', version: u.body.data.version })).status, 422);
  });

  test('UAT-06 โอนย้ายสถานที่/หน่วยงาน เก็บประวัติ assignment', async () => {
    const users = (await am.call('GET', `${V}/users`)).body.data;
    const opId = users.find((x) => x.username === 'op1').userId;
    const r = await am.call('POST', `${V}/equipment/${ref.sw}/transfer`, { locationId: ref.bldA, ownerOrgUnitId: ref.fac, assignedToUserId: opId, reason: 'ย้ายไปห้องใหม่' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.locationCode, 'BKK-HQ-A');
    assert.equal(r.body.data.ownerOrgUnitCode, 'FAC');
    const a = (await ro.call('GET', `${V}/equipment/${ref.sw}/assignments`)).body.data;
    assert.equal(a.length, 2);
    assert.equal(a[0].validTo, null);
    assert.equal(a[0].userName, 'op1');
    assert.ok(a[1].validTo, 'รายการเดิมปิดแล้ว');
    assert.equal(a[1].locationCode, 'BKK-HQ-A-SR');
    assert.equal((await am.call('POST', `${V}/equipment/${ref.sw}/transfer`, { locationId: ref.bldA, reason: 'ซ้ำ' })).body.error.code, 'NO_CHANGE');
  });

  test('ตัวระบุหลายค่า: ค่าแรกเป็นค่าหลัก, ลบค่าหลักแล้วตั้งค่าใหม่ให้', async () => {
    const add = await am.call('POST', `${V}/equipment/${ref.sw}/identifiers`, { identifierType: 'IP', identifierValue: '10.109.1.11', isPrimary: true });
    assert.equal(add.status, 201);
    assert.equal((await am.call('POST', `${V}/equipment/${ref.sw}/identifiers`, { identifierType: 'IP', identifierValue: '999.1.1.1' })).status, 422);
    let d = (await am.call('GET', `${V}/equipment/${ref.sw}`)).body.data;
    assert.equal(d.primaryIp, '10.109.1.11');
    await am.call('DELETE', `${V}/equipment/${ref.sw}/identifiers/${add.body.data.identifierId}`);
    d = (await am.call('GET', `${V}/equipment/${ref.sw}`)).body.data;
    assert.equal(d.identifiers.find((i) => i.identifierType === 'IP').isPrimary, true);
  });

  test('UAT-07 ผู้ไม่มีสิทธิ์แก้ไขทะเบียนถูกปฏิเสธด้วย 403', async () => {
    for (const who of [op, aud, ro]) {
      assert.equal((await who.call('POST', `${V}/equipment`, { assetTag: 'NOPE', equipmentName: 'x', equipmentTypeId: ref.cctv })).status, 403);
      assert.equal((await who.call('PATCH', `${V}/equipment/${ref.sw}`, { model: 'x', version: 1 })).status, 403);
      assert.equal((await who.call('POST', `${V}/equipment/${ref.sw}/transfer`, { locationId: ref.hq, reason: 'x' })).status, 403);
    }
    assert.equal((await ro.call('GET', `${V}/audit`)).status, 403);
    assert.equal((await client().call('GET', `${V}/equipment`)).status, 401);
    const me = (await aud.call('GET', '/api/auth/me')).body;
    assert.deepEqual(me.perms, ['audit.read']);
  });

  test('UAT-08 Audit Log แสดง actor, action, before/after และเวลา', async () => {
    const r = await aud.call('GET', `${V}/audit?entity=Equipment&recordId=${ref.sw}`);
    assert.equal(r.status, 200);
    const upd = r.body.data.find((x) => x.action === 'UPDATE');
    assert.equal(upd.actor, 'am1');
    assert.deepEqual(upd.before, { model: 'Model-X' });
    assert.deepEqual(upd.after, { model: 'Model-Y' });
    assert.ok(upd.occurredAt && upd.requestId);
    const actions = r.body.data.map((x) => x.action);
    for (const a of ['CREATE', 'STATUS_CHANGE', 'TRANSFER']) assert.ok(actions.includes(a), a);
    assert.equal((await aud.call('GET', `${V}/equipment/${ref.sw}/audit`)).status, 200);
    assert.equal((await ro.call('GET', `${V}/equipment/${ref.sw}/audit`)).status, 403);
  });

  test('Export / Import Excel: ตรวจทุกแถวก่อน มีผิดแถวเดียวไม่บันทึกเลย', async () => {
    const ex = await ro.call('GET', `${V}/equipment/export`);
    assert.equal(ex.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(ex.body);
    const ws = wb.getWorksheet('Equipment');
    assert.equal(ws.rowCount, 4, 'หัวตาราง + 3 รายการ');
    const header = ws.getRow(1).values.slice(1);
    const col = (n) => header.indexOf(n) + 1;
    // แก้รายการเดิม 1 แถว + เพิ่มใหม่ 1 แถว + แถวผิด 1 แถว
    const row2 = ws.getRow(2);
    assert.equal(row2.getCell(col('asset_tag')).value, 'AST-000123');
    row2.getCell(col('model')).value = 'Model-Imported';
    ws.addRow({}).values = header.map((h) => ({ asset_tag: 'UPS-001', equipment_name: 'UPS ห้อง Server', type_code: 'UPS', criticality: 'CRITICAL',
      lifecycle_status: 'IN_STOCK', location_code: 'BKK-HQ-A-SR', owner_org_unit_code: 'FAC', ip: '10.109.1.50', warranty_end_date: '2027-01-31' }[h] ?? ''));
    ws.addRow({}).values = header.map((h) => ({ asset_tag: 'BAD-1', equipment_name: 'ผิด', type_code: 'NOPE', lifecycle_status: 'DISPOSED' }[h] ?? ''));
    const send = async (buf, dry = false) => {
      const fd = new FormData();
      fd.append('file', new Blob([buf]), 'eq.xlsx');
      return am.call('POST', `${V}/equipment/import${dry ? '?dryRun=true' : ''}`, fd);
    };
    const bad1 = await send(Buffer.from(await wb.xlsx.writeBuffer()));
    assert.equal(bad1.status, 422);
    assert.equal(bad1.body.error.code, 'IMPORT_VALIDATION_FAILED');
    assert.equal(bad1.body.error.details.errors[0].row, 6);
    assert.equal((await ro.call('GET', `${V}/equipment?q=UPS-001`)).body.meta.pagination.total, 0, 'ไม่บันทึกอะไรเลย');
    ws.spliceRows(6, 1);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const dry = await send(buf, true);
    assert.equal(dry.status, 200);
    assert.deepEqual([dry.body.data.toCreate, dry.body.data.dryRun], [1, true]);
    assert.equal((await ro.call('GET', `${V}/equipment?q=UPS-001`)).body.meta.pagination.total, 0, 'dry run ไม่บันทึก');
    const done = await send(buf);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual([done.body.data.created, done.body.data.updated, done.body.data.unchanged], [1, 1, 2]);
    const ups = (await ro.call('GET', `${V}/equipment?q=10.109.1.50`)).body.data[0];
    assert.equal(ups.assetTag, 'UPS-001');
    assert.equal(ups.criticality, 'CRITICAL');
    assert.equal((await ro.call('GET', `${V}/equipment/${ref.sw}`)).body.data.model, 'Model-Imported');
    // นำเข้าไฟล์เดิมซ้ำ = ไม่มีอะไรเปลี่ยน
    const again = await send(buf);
    assert.deepEqual([again.body.data.created, again.body.data.updated, again.body.data.unchanged], [0, 0, 4]);
  });

  test('Hybrid monitoring: RE-PING ผ่าน Gateway อัปเดตสถานะอุปกรณ์ตาม IP แบบ AUTOMATED', async () => {
    const { applyAutomatedStatus } = await import('../src/assets.js');
    const n = await applyAutomatedStatus({ '10.109.2.21': 'OFFLINE', '10.109.1.10': 'ONLINE', '1.2.3.4': 'ONLINE' });
    assert.equal(n, 2);
    const cam = (await ro.call('GET', `${V}/equipment?q=CAM-001`)).body.data[0];
    assert.equal(cam.operationalStatus, 'OFFLINE');
    assert.equal(cam.operationalSource, 'AUTOMATED');
    const h = (await ro.call('GET', `${V}/equipment/${cam.equipmentId}/history?domain=OPERATIONAL`)).body.data;
    assert.equal(h[0].source, 'AUTOMATED');
    assert.equal(await applyAutomatedStatus({ '10.109.2.21': 'OFFLINE' }), 0, 'สถานะเดิมไม่เขียนประวัติซ้ำ');
  });

  test('Lifecycle ปลายทาง: RETIRED → DISPOSED แล้วแก้ไขไม่ได้ และซ่อนจากรายการปกติ', async () => {
    const ups = (await am.call('GET', `${V}/equipment?q=UPS-001`)).body.data[0];
    await am.call('POST', `${V}/equipment/${ups.equipmentId}/lifecycle-transitions`, { targetStatus: 'RETIRED', reason: 'ครบอายุ' });
    const d = await am.call('POST', `${V}/equipment/${ups.equipmentId}/lifecycle-transitions`, { targetStatus: 'DISPOSED', reason: 'จำหน่าย' });
    assert.equal(d.body.data.lifecycleStatus, 'DISPOSED');
    assert.equal((await am.call('PATCH', `${V}/equipment/${ups.equipmentId}`, { model: 'x', version: d.body.data.version })).body.error.code, 'EQUIPMENT_DISPOSED');
    assert.equal((await ro.call('GET', `${V}/equipment?q=UPS-001`)).body.meta.pagination.total, 0);
    assert.equal((await ro.call('GET', `${V}/equipment?q=UPS-001&includeDisposed=true`)).body.meta.pagination.total, 1);
  });
}
