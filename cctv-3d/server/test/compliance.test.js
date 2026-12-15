// ทดสอบการควบคุม Audit Log (ผลประเมินช่องว่าง AA-01..AA-09): log แก้ไม่ได้ + hash chain, MFA, ล็อกบัญชี,
// บันทึก logout/export, สำเนา log, การทบทวน และทะเบียน Finding
//   TEST_DATABASE_URL=postgres://... npm test   (ล้างตารางทั้งหมดในฐานทดสอบ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (!process.env.TEST_DATABASE_URL) {
  test('ข้ามการทดสอบการควบคุม Audit: ไม่ได้ตั้ง TEST_DATABASE_URL', { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.STORAGE_DRIVER = 'fs';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'Admin-12345!';
  process.env.COOKIE_SECURE = 'false';
  process.env.MFA_REQUIRED_ROLES = '';
  const ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'compliance-bucket-'));
  process.env.STORAGE_FS_ROOT = ROOT;

  const { pool, migrate } = await import('../src/db.js');
  const { store } = await import('../src/storage.js');
  const { config } = await import('../src/config.js');
  const { bootstrapAdmin, totpAt, verifyTotp, base32Encode } = await import('../src/auth.js');
  const { createApp } = await import('../src/app.js');
  const { archiveAuditLog, verifyChain } = await import('../src/audit-archive.js');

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
      return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { call, cookie: () => cookie, login: (u, pw) => call('POST', '/api/auth/login', { username: u, password: pw }) };
  };
  const admin = client();
  const V = '/api/v1/compliance';
  const actions = async (a) => (await pool.query('SELECT * FROM audit_log WHERE action=$1 ORDER BY chain_seq', [a])).rows;
  const nowCode = (secret) => totpAt(secret, Math.floor(Date.now() / 30000));

  before(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate();
    await store.init();
    await bootstrapAdmin();
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await admin.login('admin', 'Admin-12345!')).status, 200);
    await admin.call('POST', '/api/users', { username: 'aud1', password: 'Password-123', role: 'auditor' });
    await admin.call('POST', '/api/users', { username: 'op1', password: 'Password-123', role: 'operator' });
    await admin.call('POST', '/api/users', { username: 'adm2', password: 'Password-123', role: 'admin' });
  });
  after(async () => { config.mfaRoles = []; server?.close(); await pool.end(); });

  test('TOTP ตรงกับค่าทดสอบของ RFC 6238 และไม่ยอมใช้รหัสเดิมซ้ำ', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    assert.equal(totpAt(secret, 1), '287082');            // T=59s
    assert.equal(totpAt(secret, 37037036), '081804');     // T=1111111109s
    const step = verifyTotp(secret, '287082', null, 59 * 1000);
    assert.equal(step, 1);
    assert.equal(verifyTotp(secret, '287082', step, 59 * 1000), null);
  });

  test('AA-01: audit_log แก้ไข/ลบไม่ได้ และ hash chain ตรวจจับการแก้ย้อนหลัง', async () => {
    await assert.rejects(pool.query("UPDATE audit_log SET target='x'"), /แก้ไขหรือลบไม่ได้/);
    await assert.rejects(pool.query('DELETE FROM audit_log'), /แก้ไขหรือลบไม่ได้/);
    await assert.rejects(pool.query('TRUNCATE audit_log'), /แก้ไขหรือลบไม่ได้/);
    let r = await admin.call('GET', `${V}/integrity`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.chain.ok, true);
    assert.ok(r.body.data.chain.total >= 4);
    // จำลองผู้มีสิทธิ์ฐานข้อมูลปิด trigger แล้วแก้ log
    assert.equal((await verifyChain()).ok, true);
    const c2 = await pool.connect();
    try {
      await c2.query('BEGIN');
      await c2.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_immutable');
      await c2.query("UPDATE audit_log SET target='แก้ย้อนหลัง' WHERE chain_seq=2");
      const broken = (await c2.query(`SELECT chain_seq FROM audit_log a WHERE hash <> audit_row_digest(prev_hash, a)`)).rows;
      assert.deepEqual(broken.map((x) => Number(x.chain_seq)), [2]);
      await c2.query('ROLLBACK');
    } finally { c2.release(); }
    r = await admin.call('GET', `${V}/integrity`);
    assert.equal(r.body.data.chain.ok, true);
  });

  test('AA-01: ลบไซต์ได้แม้มี log ของไซต์ (ไม่มี FK ที่ต้องแก้ log)', async () => {
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='กระบี่'")).rows[0].id;
    const s = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'DEL1', name: 'ลบทดสอบ', floors: 1 })).body;
    const r = await admin.call('DELETE', `/api/sites/${s.id}`, { confirm: 'DEL1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action='site_created' AND site_id=$1", [s.id])).rows[0].n, 1);
  });

  test('AA-02: ผู้ดูแลต้องตั้ง MFA ครั้งแรก ใส่รหัส 6 หลัก ใช้รหัสสำรองได้ครั้งเดียว และ Central Admin รีเซ็ตได้', async () => {
    config.mfaRoles = ['admin'];
    try {
      const u = client();
      let r = await u.login('adm2', 'Password-123');
      assert.equal(r.status, 200);
      assert.equal(r.body.mfa, 'enroll');
      assert.match(r.body.qr, /^data:image\/svg\+xml;base64,/);
      assert.match(r.body.uri, /^otpauth:\/\/totp\//);
      assert.equal(u.cookie(), '', 'ยังไม่ได้ session จนกว่าจะยืนยันรหัส');
      assert.equal((await u.call('GET', '/api/auth/me')).status, 401);
      const secret = r.body.secret;
      r = await u.call('POST', '/api/auth/mfa', { ticket: r.body.ticket, code: '000000' === nowCode(secret) ? '111111' : '000000' });
      assert.equal(r.status, 401);
      const t2 = (await u.login('adm2', 'Password-123')).body;
      assert.equal(t2.mfa, 'enroll');
      r = await u.call('POST', '/api/auth/mfa', { ticket: t2.ticket, code: nowCode(t2.secret) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.recovery.length, 8);
      const recovery = r.body.recovery;
      assert.equal((await u.call('GET', '/api/auth/me')).status, 200);
      assert.equal((await actions('mfa_enrolled')).length, 1);
      assert.equal((await actions('mfa_failed')).length, 1);

      // ครั้งถัดไป: ต้องใส่รหัส (รหัสเดิมในช่วงเวลาเดียวกันใช้ซ้ำไม่ได้)
      const v = client();
      r = await v.login('adm2', 'Password-123');
      assert.equal(r.body.mfa, 'verify');
      assert.equal(r.body.secret, undefined);
      const used = Number((await pool.query("SELECT mfa_last_step FROM users WHERE username='adm2'")).rows[0].mfa_last_step);
      const replay = await v.call('POST', '/api/auth/mfa', { ticket: r.body.ticket, code: totpAt(t2.secret, used) });
      assert.equal(replay.status, 401, 'ห้ามใช้รหัสเดิมซ้ำ');
      r = await v.call('POST', '/api/auth/mfa', { ticket: r.body.ticket, code: recovery[0].toLowerCase() });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const again = (await client().login('adm2', 'Password-123')).body;
      assert.equal((await client().call('POST', '/api/auth/mfa', { ticket: again.ticket, code: recovery[0] })).status, 401, 'รหัสสำรองใช้ได้ครั้งเดียว');
      assert.equal((await actions('mfa_recovery_used')).length, 1);
      const last = (await actions('login')).at(-1);
      assert.equal(last.detail.mfa, 'recovery');

      const list = (await admin.call('GET', '/api/users')).body;
      const row = list.find((x) => x.username === 'adm2');
      assert.equal(row.mfa_enabled, true);
      assert.equal(row.mfa_recovery_left, 7);
      assert.ok(row.last_login_at);
      // รีเซ็ต: session ถูกตัด และต้องตั้งใหม่
      const me = list.find((x) => x.username === 'admin');
      assert.equal((await admin.call('PATCH', `/api/users/${me.id}`, { mfa_reset: true })).status, 400, 'รีเซ็ตของตัวเองไม่ได้');
      assert.equal((await admin.call('PATCH', `/api/users/${row.id}`, { mfa_reset: true })).status, 200);
      assert.equal((await v.call('GET', '/api/auth/me')).status, 401);
      assert.equal((await client().login('adm2', 'Password-123')).body.mfa, 'enroll');
    } finally { config.mfaRoles = []; }
  });

  test('AA-03/04: ตัวนับรหัสผิดอยู่ในฐานข้อมูล ครบ 10 ครั้งล็อกและบันทึก login_locked', async () => {
    const x = client();
    for (let i = 0; i < 10; i++) assert.equal((await x.login('op1', 'wrong-password')).status, 401);
    assert.equal((await x.login('op1', 'Password-123')).status, 429);
    assert.equal((await pool.query("SELECT count FROM login_attempts WHERE key LIKE '%|op1'")).rows[0].count, 10);
    const locked = await actions('login_locked');
    assert.equal(locked.length, 1);
    assert.equal(locked[0].username, 'op1');
    await pool.query('DELETE FROM login_attempts');
    assert.equal((await x.login('op1', 'Password-123')).status, 200);
    const iss = (await admin.call('GET', '/api/v1/health/issues?refresh=1')).body.data;
    const c = Object.fromEntries(iss.checks.map((k) => [k.code, k]));
    assert.equal(c.sec_login_fail.count, 1);
    assert.equal(c.sec_login_fail.items[0].assetTag, 'op1');
    assert.ok(c.sec_priv_change.count >= 3);
    assert.equal(c.sec_chain.count, 0);
    assert.equal(c.sec_review_due.count, 2, 'ยังไม่เคยทบทวน log และสิทธิ์');
    // logout ถูกบันทึก
    assert.equal((await x.call('POST', '/api/auth/logout')).status, 200);
    assert.equal((await actions('logout')).at(-1).username, 'op1');
  });

  test('AA-04: export ทุกจุดถูกบันทึก (ทะเบียนไซต์ ซอฟต์แวร์ ผลตรวจปัญหา ผู้ใช้ Audit Log)', async () => {
    const prov = (await pool.query("SELECT id FROM provinces WHERE name='กระบี่'")).rows[0].id;
    const s = (await admin.call('POST', '/api/sites', { province_id: prov, code: 'EXP1', name: 'ส่งออก', floors: 1 })).body;
    assert.equal((await admin.call('GET', `/api/sites/${s.id}/register/export`)).status, 200);
    assert.equal((await admin.call('GET', '/api/v1/software/export')).status, 200);
    assert.equal((await admin.call('GET', '/api/v1/health/export')).status, 200);
    assert.equal((await admin.call('GET', `${V}/access/export`)).status, 200);
    const r = await admin.call('GET', `${V}/audit-export?security=1`);
    assert.equal(r.status, 200);
    assert.equal(r.body.subarray(0, 2).toString(), 'PK');
    assert.equal((await actions('register_exported')).length, 1);
    const ents = (await actions('EXPORT')).map((a) => a.entity_name);
    for (const e of ['SoftwareLicense', 'HealthIssues', 'Users', 'AuditLog']) assert.ok(ents.includes(e), e);
  });

  test('AA-05: ส่งสำเนา log แถวก่อนวันนี้ไปถัง ต่อเนื่องและไม่ส่งซ้ำ', async () => {
    const tomorrow = new Date(Date.now() + 86400000);
    const total = (await pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    assert.equal(await archiveAuditLog(), 0, 'แถวของวันนี้ยังไม่ส่ง');
    assert.equal(await archiveAuditLog({ now: tomorrow }), total);
    assert.equal(await archiveAuditLog({ now: tomorrow }), 0);
    const a = (await pool.query('SELECT * FROM audit_archives')).rows[0];
    assert.equal(Number(a.first_seq), 1);
    const lines = (await fs.readFile(path.join(ROOT, a.object_key), 'utf8')).trim().split('\n');
    assert.equal(lines.length, total);
    assert.equal(JSON.parse(lines.at(-1)).hash, a.last_hash);
    const st = (await admin.call('GET', `${V}/integrity`)).body.data.archive;
    assert.equal(st.batches, 1);
  });

  test('AA-06/07: บันทึกผลทบทวน log และสิทธิ์ แก้ไขไม่ได้ เฉพาะผู้ใช้ส่วนกลาง', async () => {
    const aud = client();
    await aud.login('aud1', 'Password-123');
    const sum = await aud.call('GET', `${V}/review-summary?kind=log`);
    assert.equal(sum.status, 200, JSON.stringify(sum.body));
    assert.ok(sum.body.data.total > 0);
    assert.equal(sum.body.data.chainOk, true);
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
    assert.equal((await aud.call('POST', `${V}/reviews`, { kind: 'log', from: '2026-01-01', to: today })).status, 400, 'ต้องติ๊กยืนยัน');
    let r = await aud.call('POST', `${V}/reviews`, { kind: 'log', from: '2026-01-01', to: today, confirm: true, findings: 'พบล็อกอินผิดของ op1 ตรวจแล้วเป็นเจ้าของบัญชี' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await aud.call('POST', `${V}/reviews`, { kind: 'access', confirm: true })).status, 403, 'ทบทวนสิทธิ์เฉพาะ Central Admin');
    r = await admin.call('POST', `${V}/reviews`, { kind: 'access', confirm: true, note: 'คงสิทธิ์ทั้งหมด' });
    assert.equal(r.status, 201);
    assert.ok(r.body.data.summary.active >= 4);
    await assert.rejects(pool.query("UPDATE reviews SET note='x'"), /แก้ไขหรือลบไม่ได้/);
    assert.equal((await actions('REVIEW_LOG')).length, 1);
    assert.equal((await actions('REVIEW_ACCESS')).length, 1);
    const iss = (await admin.call('GET', '/api/v1/health/issues?refresh=1')).body.data;
    assert.equal(iss.checks.find((k) => k.code === 'sec_review_due').count, 0);
    const op = client();
    await op.login('op1', 'Password-123');
    assert.equal((await op.call('GET', `${V}/integrity`)).status, 403);
    assert.equal((await op.call('GET', `${V}/actions`)).status, 403);
  });

  test('AA-09: ทะเบียน Finding มีรายการตั้งต้น เพิ่ม/แก้ได้ ปิดได้เมื่อมีหลักฐานและทดสอบซ้ำผ่าน', async () => {
    let r = await admin.call('GET', `${V}/actions`);
    assert.equal(r.body.data.length, 10);
    const a1 = r.body.data.find((x) => x.code === 'AA-01');
    assert.equal(a1.status, 'PENDING_VALIDATION');
    r = await admin.call('PATCH', `${V}/actions/${a1.actionId}`, { status: 'CLOSED' });
    assert.equal(r.status, 400);
    r = await admin.call('PATCH', `${V}/actions/${a1.actionId}`, { status: 'CLOSED', retestDate: '2026-12-20', retestResult: 'PASS' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'CLOSED');
    r = await admin.call('POST', `${V}/actions`, { finding: 'ทดสอบ', severity: 'LOW', dueDate: '2020-01-01' });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.code, 'AA-11');
    assert.equal(r.body.data.overdue, true);
    const log = (await pool.query("SELECT * FROM audit_log WHERE entity_name='AuditAction' ORDER BY chain_seq")).rows;
    assert.equal(log[0].action, 'STATUS_CHANGE');
    assert.equal(log[0].after_data.status, 'CLOSED');
    const iss = (await admin.call('GET', '/api/v1/health/issues?refresh=1')).body.data;
    assert.equal(iss.checks.find((k) => k.code === 'sec_actions_overdue').count, 1);
  });
}
