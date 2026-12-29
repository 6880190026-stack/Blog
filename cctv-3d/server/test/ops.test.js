// ทดสอบประวัติอุปกรณ์ดับ (SLA), ศูนย์แจ้งเตือน, บันทึกซ่อม และรายงาน Excel / PDF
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
  test('ข้ามการทดสอบ SLA/รายงาน: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'ops-bucket-'));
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

  const setSim = async (simulate) => {
    const r = await admin.call('PUT', `/api/sites/${site.id}/register`, { base_version: version, register: { ...reg, simulate } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    version = r.body.version;
  };

  test('RE-PING เปิดเหตุเมื่อดับ และแจ้งเตือนจุดเชื่อมรวมเมื่อกล้องใต้ Switch เดียวดับพร้อมกัน', async () => {
    const sw = reg.switches[0].switch_stk;
    const onSw = reg.cameras.filter((c) => c.switch_stk === sw).map((c) => c.camera_name);
    assert.ok(onSw.length >= 2);
    const lone = reg.cameras.find((c) => c.switch_stk !== sw && c.ip).camera_name;
    await setSim({ offline_switches: [sw], offline_cameras: [lone] });
    const p = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.equal(p.status, 200);
    assert.equal(p.body.incidents.opened, onSw.length + 2, 'กล้องใต้ Switch + Switch + กล้องเดี่ยว');
    // ping ซ้ำไม่เปิดเหตุซ้ำ
    assert.equal((await admin.call('POST', `/api/sites/${site.id}/ping`)).body.incidents.opened, 0);
    const open = (await viewer.call('GET', `/api/sites/${site.id}/incidents?status=open`)).body;
    assert.equal(open.length, onSw.length + 2);
    const alerts = (await viewer.call('GET', `/api/sites/${site.id}/alerts`)).body;
    assert.ok(alerts.some((a) => a.type === 'switch_down' && a.device === sw));
    const agg = alerts.find((a) => a.type === 'aggregation');
    assert.equal(agg.device, sw);
    assert.equal(agg.count, onSw.length);
    assert.ok(!alerts.some((a) => a.type === 'aggregation' && a.device !== sw), 'กล้องเดี่ยวไม่นับเป็นจุดรวม');
    assert.equal((await viewer.call('GET', '/api/alerts')).body.length, alerts.length);
  });

  test('บันทึกสาเหตุ (ผู้ปฏิบัติงานขึ้นไป) และบันทึกการซ่อมรายกล้อง', async () => {
    const open = (await admin.call('GET', `/api/sites/${site.id}/incidents?status=open`)).body;
    const one = open.find((i) => i.deviceKind === 'camera');
    assert.equal((await viewer.call('PATCH', `/api/sites/${site.id}/incidents/${one.id}`, { cause: 'x' })).status, 403);
    const u = await admin.call('PATCH', `/api/sites/${site.id}/incidents/${one.id}`, { cause: 'ไฟเลี้ยง Switch ดับ', action: 'รีเซ็ตเบรกเกอร์' });
    assert.equal(u.status, 200);
    assert.equal(u.body.cause, 'ไฟเลี้ยง Switch ดับ');
    assert.equal((await viewer.call('POST', `/api/sites/${site.id}/devices/${encodeURIComponent(one.deviceId)}/notes`, { note: 'x' })).status, 403);
    assert.equal((await admin.call('POST', `/api/sites/${site.id}/devices/${encodeURIComponent(one.deviceId)}/notes`, { note: '' })).status, 400);
    const n = await admin.call('POST', `/api/sites/${site.id}/devices/${encodeURIComponent(one.deviceId)}/notes`, { note: 'เปลี่ยนหัว RJ45' });
    assert.equal(n.status, 201);
    const list = (await viewer.call('GET', `/api/sites/${site.id}/devices/${encodeURIComponent(one.deviceId)}/notes`)).body;
    assert.equal(list[0].note, 'เปลี่ยนหัว RJ45');
  });

  test('อุปกรณ์กลับมา ON แล้ว RE-PING ปิดเหตุ และแจ้งเตือนหายไป', async () => {
    await setSim({});
    const p = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.ok(p.body.incidents.resolved > 0);
    assert.equal((await admin.call('GET', `/api/sites/${site.id}/incidents?status=open`)).body.length, 0);
    assert.equal((await admin.call('GET', `/api/sites/${site.id}/alerts`)).body.length, 0);
    const all = (await admin.call('GET', `/api/sites/${site.id}/incidents`)).body;
    assert.ok(all.every((i) => i.resolvedAt && i.source === 'simulated'));
  });

  test('รายงาน 4 แบบ ทั้ง Excel และ PDF', async () => {
    for (const type of ['offline', 'sla', 'assets', 'risk']) {
      const x = await viewer.call('GET', `/api/sites/${site.id}/reports/${type}?format=xlsx`);
      assert.equal(x.status, 200, type);
      assert.equal(x.body.subarray(0, 2).toString(), 'PK');
      const p = await viewer.call('GET', `/api/sites/${site.id}/reports/${type}?format=pdf`);
      assert.equal(p.status, 200, type);
      assert.equal(p.body.subarray(0, 5).toString(), '%PDF-');
      assert.match(p.headers.get('content-disposition'), new RegExp(`report_LCH_${type}_`));
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await viewer.call('GET', `/api/sites/${site.id}/reports/assets?format=xlsx`)).body);
    const ws = wb.getWorksheet('Report');
    let camRows = 0;
    ws.eachRow((row) => { if (reg.cameras.some((c) => c.camera_name === row.getCell(2).value)) camRows++; });
    assert.equal(camRows, reg.cameras.length);
    const risk = new ExcelJS.Workbook();
    await risk.xlsx.load((await viewer.call('GET', `/api/sites/${site.id}/reports/risk?format=xlsx`)).body);
    const top = risk.getWorksheet('Report').getRow(6).values;
    assert.equal(top[1], reg.switches[0].switch_stk, 'Switch ที่เคยดับพร้อมกล้องหลายตัวต้องเสี่ยงที่สุด');
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/reports/nope`)).status, 404);
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/reports/sla?from=bad`)).status, 400);
  });

  test('นำเข้าครุภัณฑ์รูปแบบผังกรมธนารักษ์: สร้างหน่วยงาน/สถานที่จากชีตเสริม และแสดงจุดบนผัง 3 มิติ', async () => {
    const make = async (locParent) => {
      const wb = new ExcelJS.Workbook();
      const add = (name, cols, rows) => { const ws = wb.addWorksheet(name); ws.addRow(cols); rows.forEach((r) => ws.addRow(r)); };
      add('OrgUnits', ['org_unit_code', 'org_unit_name', 'parent_code'], [['18010000', 'สำนักงานทดสอบ', ''], ['18010100', 'ส่วนบริหารทั่วไป', '18010000']]);
      add('Locations', ['location_code', 'location_name', 'location_type', 'parent_code', 'province', 'site_code'],
        [['T', 'สำนักงานทดสอบ', 'SITE', '', 'ชลบุรี', ''], ['T-B1', 'อาคาร', 'BUILDING', locParent, '', 'LCH'], ['T-1A2', 'โซน 1A2', 'ROOM', 'T-B1', '', '']]);
      add('Equipment', ['asset_tag', 'equipment_name', 'type_code', 'lifecycle_status', 'location_code', 'owner_org_unit_code', 'ip', 'point_code', 'pos_floor', 'pos_x_m', 'pos_y_m'],
        [['C.6302-0310', 'คอมพิวเตอร์ จุด 1A2-1', 'C', 'DEPLOYED', 'T-1A2', '18010100', '10.169.11.41', '1A2-1', 1, 12.5, 4.2],
          ['M.6302-1310', 'จอภาพ จุด 1A2-1', 'M', 'DEPLOYED', 'T-1A2', '18010100', '', '1A2-1', 1, 12.5, 4.2],
          ['U.6302-2310', 'UPS', 'U', 'DEPLOYED', 'T-1A2', '18010100', '', '1A2-2', 1, 3, '']]);
      const fd = new FormData();
      fd.append('file', new Blob([Buffer.from(await wb.xlsx.writeBuffer())]), 'kbi.xlsx');
      return admin.call('POST', '/api/v1/equipment/import', fd);
    };
    const bad = await make('NOPE');
    assert.equal(bad.status, 422);
    assert.match(JSON.stringify(bad.body.error.details.errors), /ไม่พบสถานที่แม่ NOPE/);
    assert.equal((await admin.call('GET', '/api/v1/org-units?q=18010000')).body.data.length, 0, 'ผิดแล้วไม่สร้างอะไรค้างไว้');
    const half = await make('T');
    assert.equal(half.status, 422, 'ตำแหน่งไม่ครบ 3 ค่าต้องไม่ผ่าน');
    assert.match(JSON.stringify(half.body.error.details.errors), /ต้องมีทั้งชั้น/);
    // แก้แถวที่ผิดแล้วนำเข้าอีกครั้ง
    const fix = new ExcelJS.Workbook();
    const add = (name, cols, rows) => { const ws = fix.addWorksheet(name); ws.addRow(cols); rows.forEach((r) => ws.addRow(r)); };
    add('OrgUnits', ['org_unit_code', 'org_unit_name', 'parent_code'], [['18010000', 'สำนักงานทดสอบ', ''], ['18010100', 'ส่วนบริหารทั่วไป', '18010000']]);
    add('Locations', ['location_code', 'location_name', 'location_type', 'parent_code', 'province', 'site_code'],
      [['T', 'สำนักงานทดสอบ', 'SITE', '', 'ชลบุรี', ''], ['T-B1', 'อาคาร', 'BUILDING', 'T', '', 'LCH'], ['T-1A2', 'โซน 1A2', 'ROOM', 'T-B1', '', '']]);
    add('Equipment', ['asset_tag', 'equipment_name', 'type_code', 'lifecycle_status', 'location_code', 'owner_org_unit_code', 'ip', 'point_code', 'pos_floor', 'pos_x_m', 'pos_y_m'],
      [['C.6302-0310', 'คอมพิวเตอร์ จุด 1A2-1', 'C', 'DEPLOYED', 'T-1A2', '18010100', '10.169.11.41', '1A2-1', 1, 12.5, 4.2],
        ['M.6302-1310', 'จอภาพ จุด 1A2-1', 'M', 'DEPLOYED', 'T-1A2', '18010100', '', '1A2-1', 1, 12.5, 4.2]]);
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.from(await fix.xlsx.writeBuffer())]), 'kbi.xlsx');
    const ok = await admin.call('POST', '/api/v1/equipment/import', fd);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual([ok.body.data.created, ok.body.data.createdOrgs, ok.body.data.createdLocs], [2, 2, 3]);
    const pts = (await viewer.call('GET', `/api/sites/${site.id}/asset-points`)).body;
    assert.equal(pts.length, 1);
    assert.deepEqual([pts[0].pointCode, pts[0].floor, pts[0].x, pts[0].y, pts[0].items.length], ['1A2-1', 1, 12.5, 4.2, 2]);
    assert.equal(pts[0].items.find((i) => i.typeCode === 'C').ip, '10.169.11.41');
    const d = (await admin.call('GET', `/api/v1/equipment?q=C.6302-0310`)).body.data[0];
    assert.deepEqual([d.pointCode, d.posFloor, d.posX, d.posY], ['1A2-1', 1, 12.5, 4.2]);
  });

  test('RE-PING ตรวจครุภัณฑ์บนผังตาม IP: เปิด/ปิดเหตุ แจ้งเตือน และสถานะในจุดติดตั้ง', async () => {
    await setSim({ offline_ips: ['10.169.11.41'] });
    const p = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.equal(p.status, 200);
    assert.equal(p.body.assets['10.169.11.41'], 'off');
    const inc = (await admin.call('GET', `/api/sites/${site.id}/incidents?status=open`)).body.find((i) => i.deviceKind === 'asset');
    assert.equal(inc.deviceId, 'C.6302-0310');
    assert.equal(inc.rackId, '1A2-1', 'เก็บรหัสจุดติดตั้ง');
    const al = (await viewer.call('GET', `/api/sites/${site.id}/alerts`)).body.find((a) => a.type === 'asset_down');
    assert.equal(al.device, 'C.6302-0310');
    const pt = (await viewer.call('GET', `/api/sites/${site.id}/asset-points`)).body[0];
    const c = pt.items.find((i) => i.assetTag === 'C.6302-0310');
    assert.ok(c.downSince);
    assert.equal(pt.items.find((i) => i.assetTag === 'M.6302-1310').downSince, null, 'จอไม่มี IP ไม่ถูกตรวจ');
    // โหมดจำลองไม่เขียนสถานะลงทะเบียนครุภัณฑ์
    assert.equal(c.operational, 'UNKNOWN');
    const rep = await viewer.call('GET', `/api/sites/${site.id}/reports/offline?format=xlsx`);
    assert.equal(rep.status, 200);
    await setSim({});
    const p2 = await admin.call('POST', `/api/sites/${site.id}/ping`);
    assert.equal(p2.body.assets['10.169.11.41'], 'on');
    assert.ok(p2.body.incidents.resolved >= 1);
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/asset-points`)).body[0].items.find((i) => i.assetTag === 'C.6302-0310').downSince, null);
  });

  test('แทนผังทั้งชุด: IP ที่ย้ายไปเครื่องอื่นต้องใช้ reassignIp (Central Admin) · IP ซ้ำในไฟล์ไม่ผ่าน · บันทึก Audit', async () => {
    const send = async (rows, q = '') => {
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Equipment');
      ws.addRow(['asset_tag', 'equipment_name', 'type_code', 'lifecycle_status', 'location_code', 'ip']); rows.forEach((r) => ws.addRow(r));
      const fd = new FormData(); fd.append('file', new Blob([Buffer.from(await wb.xlsx.writeBuffer())]), 'swap.xlsx');
      return admin.call('POST', `/api/v1/equipment/import${q}`, fd);
    };
    const row = (tag, ip) => [tag, `เครื่อง ${tag}`, 'C', 'DEPLOYED', 'T-1A2', ip];
    assert.equal((await send([row('C.9901-0001', '10.169.99.1'), row('C.9901-0002', '10.169.99.2')])).status, 200);
    const swap = [row('C.9901-0001', '10.169.99.2'), row('C.9901-0002', '10.169.99.1')];
    const no = await send(swap);
    assert.equal(no.status, 422, 'ไม่ระบุ reassignIp = IP ที่เครื่องอื่นใช้อยู่ไม่ผ่าน');
    assert.match(JSON.stringify(no.body.error.details.errors), /ถูกใช้กับ C\.9901-000/);
    const dup = await send([row('C.9901-0001', '10.169.99.3'), row('C.9901-0002', '10.169.99.3')], '?reassignIp=true');
    assert.equal(dup.status, 422);
    assert.match(JSON.stringify(dup.body.error.details.errors), /ซ้ำในไฟล์/);
    const yes = await send(swap, '?reassignIp=true');
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    assert.equal(yes.body.data.reassignedIdentifiers, 2);
    const ips = (await pool.query(`SELECT e.asset_tag, i.identifier_value FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
      WHERE e.asset_tag LIKE 'C.9901-%' AND i.identifier_type='IP' ORDER BY 1`)).rows.map((r) => `${r.asset_tag}=${r.identifier_value}`);
    assert.deepEqual(ips, ['C.9901-0001=10.169.99.2', 'C.9901-0002=10.169.99.1'], 'เครื่องเดิมไม่มี IP เก่าค้าง');
    const a = (await pool.query(`SELECT count(*)::int n FROM audit_log WHERE entity_name='EquipmentIdentifier' AND action='DELETE' AND detail->>'source'='import'`)).rows[0].n;
    assert.equal(a, 2);
  });

  test('ผนังห้องรายชั้น: admin บันทึกได้ · ตรวจรูปแบบ/ขอบเขต · ผู้ดูอ่านได้ · ส่งว่าง = ลบ', async () => {
    const w = [[1, 1, 10, 1], [10, 1, 10, 8.256]];
    assert.equal((await viewer.call('PUT', `/api/sites/${site.id}/walls/1`, { segments: w })).status, 403);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/walls/99`, { segments: w })).status, 400);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/walls/1`, { segments: [[1, 2, 3]] })).status, 400);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/walls/1`, { segments: [[1, 2, 3, 99999]] })).status, 400);
    const ok = await admin.call('PUT', `/api/sites/${site.id}/walls/1`, { segments: w });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const got = (await viewer.call('GET', `/api/sites/${site.id}/walls`)).body;
    assert.deepEqual(got['1'], [[1, 1, 10, 1], [10, 1, 10, 8.26]]);
    await admin.call('PUT', `/api/sites/${site.id}/walls/1`, { segments: [] });
    assert.equal((await viewer.call('GET', `/api/sites/${site.id}/walls`)).body['1'], undefined);
  });

  test('ช่องโซนรายชั้น: admin บันทึกได้ · ตรวจรหัส/ขอบเขต · ผู้ดูอ่านได้', async () => {
    assert.equal((await viewer.call('PUT', `/api/sites/${site.id}/zones/1`, { zones: { '1A1': [0, 0, 5, 5] } })).status, 403);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/zones/1`, { zones: { '1A1': [5, 0, 1, 5] } })).status, 400);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/zones/1`, { zones: { '<x>': [0, 0, 5, 5] } })).status, 400);
    assert.equal((await admin.call('PUT', `/api/sites/${site.id}/zones/1`, { zones: { '1a1': [0, 0, 5.004, 5], '1A2': [5, 0, 10, 5] } })).status, 200);
    assert.deepEqual((await viewer.call('GET', `/api/sites/${site.id}/zones`)).body['1'], { '1A1': [0, 0, 5, 5], '1A2': [5, 0, 10, 5] });
  });

  test('ลบไซต์ถาวร: เฉพาะ Central Admin ต้องพิมพ์รหัสยืนยัน ลบผัง ทะเบียน ประวัติ และไฟล์', async () => {
    const plan = new FormData();
    plan.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'], { type: 'image/svg+xml' }), 'F1.svg');
    assert.equal((await admin.call('POST', `/api/sites/${site.id}/plans/1`, plan)).status, 201);
    const keys = (await pool.query('SELECT object_key FROM floor_plans WHERE site_id=$1', [site.id])).rows.map((r) => r.object_key);
    const file = path.join(process.env.STORAGE_FS_ROOT, keys[0]);
    await fs.access(file);
    assert.equal((await viewer.call('DELETE', `/api/sites/${site.id}`, { confirm: 'LCH' })).status, 403);
    assert.equal((await admin.call('DELETE', `/api/sites/${site.id}`, { confirm: 'lch' })).status, 400);
    // เก็บเข้าคลัง แล้วดู / กู้คืนจากคลังได้
    await admin.call('PATCH', `/api/sites/${site.id}`, { archived: true });
    assert.equal((await admin.call('GET', '/api/sites-archived')).body[0].code, 'LCH');
    assert.equal((await admin.call('POST', `/api/sites/${site.id}/restore`)).status, 200);
    assert.equal((await admin.call('GET', `/api/sites/${site.id}`)).status, 200);
    const d = await admin.call('DELETE', `/api/sites/${site.id}`, { confirm: 'LCH' });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.ok(d.body.files_deleted >= 2, 'ผัง + Excel ต้นฉบับ');
    assert.equal(d.body.files_failed, 0);
    await assert.rejects(fs.access(file));
    assert.equal((await admin.call('GET', `/api/sites/${site.id}`)).status, 404);
    for (const t of ['site_registers', 'floor_plans', 'incidents', 'maintenance_notes']) {
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE site_id=$1`, [site.id])).rows[0].n, 0, t);
    }
    const loc = (await pool.query("SELECT site_id FROM locations WHERE location_code='T-B1'")).rows[0];
    assert.equal(loc.site_id, null, 'สถานที่เลิกเชื่อม แต่ครุภัณฑ์ยังอยู่');
    assert.equal((await admin.call('GET', '/api/v1/equipment?q=C.6302-0310')).body.meta.pagination.total, 1);
    const a = (await pool.query("SELECT detail FROM audit_log WHERE action='site_deleted'")).rows[0];
    assert.equal(a.detail.site_id, site.id);
  });
}
