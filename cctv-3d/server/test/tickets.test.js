// ทดสอบแจ้งปัญหาเครื่อง (FR-49): QR สาธารณะ e-form ผู้รับ call สิทธิ์ตามจังหวัด สถานะงาน AI-05 และการกันสแปม
//   TEST_DATABASE_URL=postgres://... npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบแจ้งปัญหาเครื่อง: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.STORAGE_FS_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-bucket-'));
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES = '';

  const seen = [];
  const hooks = [];
  const mock = { plan: { tool: 'tickets', args: {} } };
  const ai = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b);
      if (req.url === '/hook') { hooks.push(body); res.end('{}'); return; }
      seen.push(b);
      const sys = String(body.messages?.[0]?.content || '');
      const last = String(body.messages?.at(-1)?.content || '');
      let content = 'ok';
      if (sys.includes('คัดกรองใบแจ้งปัญหา')) content = JSON.stringify({ category: 'PRINTER', priority: 'HIGH', summary: 'พิมพ์ไม่ออก โทร 081-234-5678', tips: ['ปิดแล้วเปิดเครื่องพิมพ์ใหม่', 'ตรวจว่ากระดาษไม่ติด'] });
      else if (sys.includes('เลือกเครื่องมือ')) content = JSON.stringify(mock.plan);
      else if (sys.includes('ตอบคำถาม')) { const m = last.match(/"open":(\d+)/); content = m ? `มีเรื่องค้าง ${m[1]} เรื่อง` : 'ไม่พบข้อมูล'; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ model: body.model, choices: [{ message: { role: 'assistant', content } }] }));
    });
  });
  await new Promise((r) => ai.listen(0, '127.0.0.1', r));
  process.env.AI_BASE_URL = `http://127.0.0.1:${ai.address().port}/v1`;
  process.env.AI_MODEL = 'gemini-test';
  process.env.TICKET_NOTIFY_WEBHOOK = `http://127.0.0.1:${ai.address().port}/hook`;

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
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { call, login: (u, pw) => call('POST', '/api/auth/login', { username: u, password: pw }) };
  };
  const admin = client(), op = client(), cmiOp = client(), ro = client(), anon = client();
  const V = '/api/v1';
  const ref = {};
  const form = { reporterName: 'สมชาย ใจดี', reporterPhone: '081-234-5678', reporterUnit: 'ฝ่ายบริหารทั่วไป', symptom: 'เครื่องพิมพ์ C.6302-0310 พิมพ์ไม่ออก ไฟกะพริบสีส้ม' };
  const noSecrets = (from) => seen.slice(from).forEach((b) => {
    assert.doesNotMatch(b, /สมชาย|081-234-5678|ฝ่ายบริหารทั่วไป|C\.6302-0310|PRN-BKK-01|10\.9\.8\.7/, 'ห้ามส่งข้อมูลผู้แจ้ง/เลขครุภัณฑ์/IP ให้โมเดล');
  });

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    const provs = (await pool.query("SELECT id, name FROM provinces WHERE name IN ('เชียงใหม่','กรุงเทพมหานคร')")).rows;
    ref.cmi = provs.find((p) => p.name === 'เชียงใหม่').id;
    ref.bkk = provs.find((p) => p.name === 'กรุงเทพมหานคร').id;
    assert.equal((await admin.login('admin', 'Admin-12345!')).status, 200);
    for (const [u, role, prov] of [['op1', 'operator'], ['cmi1', 'operator', [ref.cmi]], ['ro1', 'viewer']]) {
      assert.equal((await admin.call('POST', '/api/users', { username: u, password: 'Password-123', role, province_ids: prov })).status, 201);
    }
    await op.login('op1', 'Password-123'); await cmiOp.login('cmi1', 'Password-123'); await ro.login('ro1', 'Password-123');
    const types = (await admin.call('GET', `${V}/equipment-types?activeOnly=true`)).body.data;
    const typeId = (types.find((t) => /PRINTER|PRN/.test(t.typeCode)) || types[0]).equipmentTypeId;
    const loc = async (code, provinceId) => (await admin.call('POST', `${V}/locations`, { locationCode: code, locationName: `อาคาร ${code}`, locationType: 'BUILDING', provinceId })).body.data.locationId;
    ref.locBkk = await loc('BKK-T', ref.bkk); ref.locCmi = await loc('CMI-T', ref.cmi);
    const eq = async (tag, locationId) => {
      const r = await admin.call('POST', `${V}/equipment`, { assetTag: tag, equipmentName: `เครื่อง ${tag}`, equipmentTypeId: typeId, locationId, lifecycleStatus: 'DEPLOYED',
        identifiers: [{ identifierType: 'IP', identifierValue: tag.includes('BKK') ? '10.9.8.7' : '10.9.8.8' }] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data.equipmentId;
    };
    ref.eqBkk = await eq('PRN-BKK-01', ref.locBkk); ref.eqCmi = await eq('PRN-CMI-01', ref.locCmi);
  });
  after(async () => { server?.close(); ai.close(); await pool.end(); });

  test('สติกเกอร์ QR: ผู้รับเรื่องสร้างได้ ผู้ดูอย่างเดียวสร้างไม่ได้ ได้ลิงก์ที่มีรหัสสุ่ม (ไม่ใช่เลขครุภัณฑ์)', async () => {
    assert.equal((await ro.call('POST', `${V}/tickets/stickers`, { assetTags: ['PRN-BKK-01'] })).status, 403);
    const r = await op.call('POST', `${V}/tickets/stickers`, { assetTags: 'PRN-BKK-01, PRN-CMI-01 NOPE-1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.length, 2);
    assert.deepEqual(r.body.meta.notFound, ['NOPE-1']);
    const s = r.body.data.find((x) => x.assetTag === 'PRN-BKK-01');
    assert.match(s.url, /\/report\.html\?t=[A-Za-z0-9_-]{20,}$/);
    assert.doesNotMatch(s.url, /PRN-BKK-01/);
    assert.match(s.svg, /<svg/);
    ref.tokBkk = new URL(s.url).searchParams.get('t');
    ref.tokCmi = new URL(r.body.data.find((x) => x.assetTag === 'PRN-CMI-01').url).searchParams.get('t');
    const again = await op.call('POST', `${V}/tickets/stickers`, { assetTags: ['PRN-BKK-01'] });
    assert.equal(new URL(again.body.data[0].url).searchParams.get('t'), ref.tokBkk, 'พิมพ์ซ้ำได้รหัสเดิม');
    // ผู้ดูแลเฉพาะเชียงใหม่ได้เฉพาะเครื่องในจังหวัดตัวเอง
    const c = await cmiOp.call('POST', `${V}/tickets/stickers`, { assetTags: ['PRN-BKK-01', 'PRN-CMI-01'] });
    assert.deepEqual(c.body.data.map((x) => x.assetTag), ['PRN-CMI-01']);
  });

  test('QR สาธารณะ: ไม่ต้องเข้าระบบ เห็นเฉพาะข้อมูลเครื่องแบบย่อ ไม่มี IP · รหัสผิด = 404', async () => {
    const r = await anon.call('GET', `${V}/public/qr/${ref.tokBkk}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.equipment.assetTag, 'PRN-BKK-01');
    assert.equal(r.body.data.equipment.provinceName, 'กรุงเทพมหานคร');
    assert.doesNotMatch(JSON.stringify(r.body), /10\.9\.8\.7|equipmentId|qr_token/);
    assert.equal((await anon.call('GET', `${V}/public/qr/xxxxxxxxxxxxxxxxxxxxxxxx`)).status, 404);
    assert.equal((await anon.call('GET', `${V}/public/qr/PRN-BKK-01`)).status, 404, 'เดาจากเลขครุภัณฑ์ไม่ได้');
    // ส่วนอื่นของ API ยังต้องเข้าระบบ
    assert.equal((await anon.call('GET', `${V}/tickets`)).status, 401);
  });

  test('e-form สาธารณะ: ตรวจข้อมูล · กับดักบอทไม่บันทึก · AI ปิด = บันทึกได้ไม่มีคำแนะนำ', async () => {
    let r = await anon.call('POST', `${V}/public/qr/${ref.tokBkk}/tickets`, { ...form, reporterName: '', symptom: 'x' });
    assert.equal(r.status, 422);
    r = await anon.call('POST', `${V}/public/qr/${ref.tokBkk}/tickets`, { ...form, website: 'http://spam' });
    assert.equal(r.status, 201);
    assert.equal((await pool.query('SELECT count(*)::int n FROM service_tickets')).rows[0].n, 0);
    const from = seen.length;
    r = await anon.call('POST', `${V}/public/qr/${ref.tokBkk}/tickets`, form);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.ticketNo, /^SR-\d{4}-0001$/);
    assert.deepEqual(r.body.data.tips, []);
    assert.equal(seen.length, from, 'ปิด AI แล้วต้องไม่เรียกโมเดล');
    ref.t1 = r.body.data;
    const row = (await pool.query('SELECT * FROM service_tickets WHERE ticket_no=$1', [ref.t1.ticketNo])).rows[0];
    assert.equal(row.channel, 'QR'); assert.equal(row.province_id, ref.bkk); assert.equal(row.created_by, null);
    const a = (await pool.query("SELECT * FROM audit_log WHERE entity_name='ServiceTicket' AND action='CREATE'")).rows;
    assert.equal(a.length, 1);
  });

  test('AI-05: เปิดแล้วเสนอหมวด/ความเร่งด่วน/วิธีลองแก้ ส่งเฉพาะอาการที่ตัดข้อมูลอ่อนไหวแล้ว', async () => {
    assert.equal((await admin.call('PATCH', `${V}/ai/settings/ticket_triage`, { enabled: true })).status, 200);
    const from = seen.length;
    const r = await anon.call('POST', `${V}/public/qr/${ref.tokBkk}/tickets`, form);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.tips, ['ปิดแล้วเปิดเครื่องพิมพ์ใหม่', 'ตรวจว่ากระดาษไม่ติด']);
    assert.equal(r.body.data.categoryName, 'เครื่องพิมพ์');
    assert.ok(seen.length > from);
    noSecrets(from);
    const row = (await pool.query('SELECT * FROM service_tickets WHERE ticket_no=$1', [r.body.data.ticketNo])).rows[0];
    assert.equal(row.priority, 'HIGH');
    assert.doesNotMatch(row.ai_suggestion.summary, /081-234-5678/, 'ตัดเบอร์โทรออกจากผล AI');
    ref.t2 = r.body.data;
  });

  test('ผู้รับ call: เห็นตามจังหวัด รับเรื่อง เปลี่ยนสถานะตามลำดับ ปิดงานต้องมีวิธีแก้ กันแก้ทับ', async () => {
    let list = await op.call('GET', `${V}/tickets?status=OPEN`);
    assert.equal(list.status, 200);
    assert.equal(list.body.data.length, 2);
    assert.equal(list.body.data[0].priority, 'HIGH', 'เรื่องเร่งด่วนขึ้นก่อน');
    assert.equal(list.body.data[0].reporterPhone, '081-234-5678');
    assert.equal((await cmiOp.call('GET', `${V}/tickets`)).body.data.length, 0, 'ผู้ดูแลเชียงใหม่ไม่เห็นเรื่องของกรุงเทพฯ');
    const roList = await ro.call('GET', `${V}/tickets`);
    assert.equal(roList.body.data[0].reporterPhone, '•••', 'ผู้ดูอย่างเดียวไม่เห็นเบอร์ผู้แจ้ง');
    assert.equal((await ro.call('PATCH', `${V}/tickets/${list.body.data[0].ticketId}`, { assignToMe: true })).status, 403);

    const id = list.body.data.find((t) => t.ticketNo === ref.t1.ticketNo).ticketId;
    let r = await op.call('PATCH', `${V}/tickets/${id}`, { assignToMe: true, rowVersion: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'ASSIGNED');
    assert.equal((await op.call('PATCH', `${V}/tickets/${id}`, { status: 'IN_PROGRESS', rowVersion: 1 })).status, 409);
    assert.equal((await op.call('PATCH', `${V}/tickets/${id}`, { status: 'CLOSED' })).status, 422);
    assert.equal((await op.call('PATCH', `${V}/tickets/${id}`, { status: 'RESOLVED' })).status, 422, 'ต้องบันทึกวิธีแก้');
    r = await op.call('PATCH', `${V}/tickets/${id}`, { status: 'RESOLVED', resolution: 'เปลี่ยนตลับหมึก ทดสอบพิมพ์ได้ปกติ', note: 'ใช้หมึกจากคลัง' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'RESOLVED');
    const d = await op.call('GET', `${V}/tickets/${id}`);
    assert.ok(d.body.data.notes.some((n) => n.kind === 'ASSIGN'));
    assert.ok(d.body.data.notes.some((n) => n.note === 'ใช้หมึกจากคลัง'));
    assert.equal(d.body.data.history.length, 1, 'ประวัติเรื่องอื่นของเครื่องเดียวกัน');
    assert.match(d.body.data.statusUrl, /report\.html\?s=/);

    // ผู้แจ้งเปิดดูสถานะด้วยลิงก์ของตัวเอง เห็นวิธีแก้ ไม่เห็นบันทึกภายใน
    const pub = await anon.call('GET', `${V}/public/tickets/${ref.t1.statusToken}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.data.status, 'RESOLVED');
    assert.match(pub.body.data.resolution, /เปลี่ยนตลับหมึก/);
    assert.doesNotMatch(JSON.stringify(pub.body), /ใช้หมึกจากคลัง|081-234-5678|สมชาย/);
    assert.ok(pub.body.data.timeline.length >= 2);
  });

  test('รับแจ้งทางโทรศัพท์: หาเครื่องจากเลขครุภัณฑ์หรือ QR ที่สแกน บันทึกในจังหวัดที่ดูแล', async () => {
    let lk = await cmiOp.call('GET', `${V}/tickets/lookup?tag=prn-bkk-01`);
    assert.equal(lk.body.data, null, 'นอกจังหวัด = ไม่พบ');
    lk = await cmiOp.call('GET', `${V}/tickets/lookup?qr=${encodeURIComponent(`https://x/report.html?t=${ref.tokCmi}`)}`);
    assert.equal(lk.body.data.assetTag, 'PRN-CMI-01');
    assert.equal((await ro.call('POST', `${V}/tickets`, { ...form, equipmentId: lk.body.data.equipmentId })).status, 403);
    const r = await cmiOp.call('POST', `${V}/tickets`, { ...form, equipmentId: lk.body.data.equipmentId, channel: 'PHONE', useAi: false });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.channel, 'PHONE');
    assert.equal(r.body.data.provinceId, ref.cmi);
    assert.equal((await cmiOp.call('POST', `${V}/tickets`, { ...form, equipmentId: ref.eqBkk })).status, 422, 'เครื่องนอกจังหวัด');
    // ไม่ทราบเครื่อง: บันทึกได้ ระบุเลขที่ผู้แจ้งบอก
    const r2 = await cmiOp.call('POST', `${V}/tickets`, { ...form, assetTagText: 'จำไม่ได้', useAi: false });
    assert.equal(r2.status, 201);
    assert.equal(r2.body.data.provinceId, ref.cmi);
    const st = await cmiOp.call('GET', `${V}/tickets/stats`);
    assert.equal(st.body.data.open, 2);
  });

  test('แบบฟอร์มแก้ปัญหา: Call นัดวาง Spare ต้องมีเวลานัดและ Spare ก่อนแก้เสร็จ · ปิดงานต้องคืนเครื่อง ยืนยันผู้แจ้ง และผู้อนุมัติ', async () => {
    const r0 = await op.call('POST', `${V}/tickets`, { ...form, equipmentId: ref.eqBkk, channel: 'PHONE', useAi: false });
    assert.equal(r0.status, 201);
    const id = r0.body.data.ticketId;
    assert.equal(r0.body.data.work.mode, 'DIRECT');
    await pool.query("UPDATE service_tickets SET created_at=now()-interval '2 hours' WHERE ticket_id=$1", [id]); // รับแจ้งไว้ก่อน แล้วบันทึกการแก้ภายหลัง
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    let r = await op.call('PUT', `${V}/tickets/${id}/work`, { mode: 'APPOINTMENT_SPARE', resolverOrg: 'บริษัทผู้รับจ้าง MA', resolverName: 'ช่างทดสอบ', vendorNotifiedAt: ago(60), workStartedAt: ago(50) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.work.modeName, 'Call นัดวางเครื่อง Spare');
    assert.equal(r.body.data.work.durations.toStart, 10);
    assert.equal((await ro.call('PUT', `${V}/tickets/${id}/work`, { cause: 'x' })).status, 403);
    await op.call('PATCH', `${V}/tickets/${id}`, { status: 'IN_PROGRESS' });
    r = await op.call('PATCH', `${V}/tickets/${id}`, { status: 'RESOLVED', resolution: 'เปลี่ยนสายไฟ ทดสอบใช้งานได้ปกติ' });
    assert.equal(r.status, 422, 'ยังไม่มีเวลานัดและ Spare');
    assert.match(r.body.error?.message || JSON.stringify(r.body), /นัด/);
    // ตรวจลำดับเวลาและเครื่อง Spare
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { fixedAt: ago(55) })).status, 422, 'แก้เสร็จก่อนเริ่มแก้ไม่ได้');
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { spareTag: 'PRN-BKK-01' })).status, 422, 'Spare ต้องไม่ใช่เครื่องที่เสีย');
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { workStartedAt: new Date(Date.now() + 3600000).toISOString() })).status, 422, 'เวลาในอนาคต');
    r = await op.call('PUT', `${V}/tickets/${id}/work`, { apptStartAt: ago(40), apptDoneAt: ago(30), spareTag: 'prn-cmi-01', sparePlacedAt: ago(35), cause: 'สายไฟ CPU เสีย', hasServiceSheet: true, remoteTool: 'VNC' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.work.spareTag, 'PRN-CMI-01');
    assert.equal(r.body.data.work.durations.appointment, 10);
    r = await op.call('PATCH', `${V}/tickets/${id}`, { status: 'RESOLVED', resolution: 'เปลี่ยนสายไฟ ทดสอบใช้งานได้ปกติ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.work.fixedAt);
    // ปิดงาน = อนุมัติคำตอบ
    assert.equal((await op.call('PATCH', `${V}/tickets/${id}`, { status: 'CLOSED' })).status, 403, 'ผู้ปฏิบัติงานอนุมัติปิดงานเองไม่ได้');
    r = await admin.call('PATCH', `${V}/tickets/${id}`, { status: 'CLOSED' });
    assert.equal(r.status, 422);
    assert.match(JSON.stringify(r.body), /Spare/);
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { deviceReturnedAt: ago(36) })).status, 422, 'คืนเครื่องก่อนวาง Spare ไม่ได้');
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { deviceReturnedAt: ago(1) })).status, 200);
    assert.equal((await admin.call('PATCH', `${V}/tickets/${id}`, { status: 'CLOSED' })).status, 422, 'ยังไม่ยืนยันผลกับผู้แจ้ง');
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { userConfirmedAt: new Date().toISOString() })).status, 200);
    r = await admin.call('PATCH', `${V}/tickets/${id}`, { status: 'CLOSED' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.work.approvedAt);
    assert.ok(r.body.data.work.durations.total >= 1);
    assert.equal((await op.call('PUT', `${V}/tickets/${id}/work`, { remark: 'แก้หลังปิด' })).status, 409);
    const d = await op.call('GET', `${V}/tickets/${id}`);
    assert.ok(d.body.data.notes.some((n) => /เครื่อง Spare: PRN-CMI-01/.test(n.note)));
    assert.ok(d.body.data.notes.some((n) => /^วางเครื่อง Spare/.test(n.note)));
    // ผู้แจ้งไม่เห็นหมายเหตุภายในในหน้าติดตาม
    const pubTok = (await pool.query('SELECT public_token FROM service_tickets WHERE ticket_id=$1', [id])).rows[0].public_token;
    const pub = await anon.call('GET', `${V}/public/tickets/${pubTok}`);
    assert.equal(pub.body.data.status, 'CLOSED');
    assert.deepEqual(pub.body.data.flow.map((x) => x.done), [true, true, true, true], 'ผู้แจ้งเห็นขั้นตอนแบบง่าย 4 ขั้น');
    assert.doesNotMatch(JSON.stringify(pub.body), /ช่างทดสอบ|บริษัทผู้รับจ้าง/);
  });

  test('AI-02 ถาม-ตอบ: ถามเรื่องใบแจ้งค้างได้ ใช้สิทธิ์ของผู้ถาม', async () => {
    await admin.call('PATCH', `${V}/ai/settings/qa`, { enabled: true });
    const r = await op.call('POST', `${V}/ai/ask`, { question: 'ตอนนี้มีเรื่องแจ้งปัญหาค้างกี่เรื่อง' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.tool, 'tickets');
    assert.match(r.body.data.answer, /มีเรื่องค้าง 3 เรื่อง/);
    assert.equal(r.body.data.verified, true);
  });

  test('แจ้งเตือน Central Admin: ฟีดใบแจ้งใหม่ (เฉพาะ Central Admin) และ webhook ไม่มีชื่อ/เบอร์ผู้แจ้ง', async () => {
    const since = new Date(Date.now() - 60000).toISOString();
    const r = await admin.call('GET', `${V}/tickets/alerts?since=${encodeURIComponent(since)}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.data.length >= 4);
    assert.ok(r.body.meta.now);
    assert.ok(r.body.data[0].ticketNo && r.body.data[0].priorityName);
    assert.equal((await admin.call('GET', `${V}/tickets/alerts?since=${encodeURIComponent(r.body.meta.now)}`)).body.data.length, 0);
    assert.equal((await op.call('GET', `${V}/tickets/alerts`)).status, 403, 'operator ไม่ใช่ Central Admin');
    assert.equal((await cmiOp.call('GET', `${V}/tickets/alerts`)).status, 403);
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(hooks.length >= 4, 'ส่ง webhook ทุกใบแจ้งใหม่');
    const text = hooks.map((h) => h.text).join('\n');
    assert.match(text, /ใบแจ้งปัญหาเครื่องใหม่ SR-/);
    assert.match(text, /#\/tickets\//);
    assert.doesNotMatch(text, /สมชาย|081-234-5678|ฝ่ายบริหารทั่วไป/, 'ไม่ส่งข้อมูลผู้แจ้งออกนอกระบบ');
  });

  test('ออกรหัส QR ใหม่: สติกเกอร์เดิมใช้ไม่ได้ทันที (เฉพาะผู้ดูแลทะเบียน)', async () => {
    assert.equal((await op.call('POST', `${V}/tickets/qr/${ref.eqBkk}/rotate`)).status, 403);
    assert.equal((await admin.call('POST', `${V}/tickets/qr/${ref.eqBkk}/rotate`)).status, 200);
    assert.equal((await anon.call('GET', `${V}/public/qr/${ref.tokBkk}`)).status, 404);
  });

  test('กันสแปม: ส่ง e-form ได้ไม่เกิน 5 ครั้งต่อ 15 นาทีต่อ IP', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await anon.call('POST', `${V}/public/qr/${ref.tokCmi}/tickets`, form);
    assert.equal(last.status, 429);
  });
}
