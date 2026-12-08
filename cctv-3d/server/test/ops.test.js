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
}
