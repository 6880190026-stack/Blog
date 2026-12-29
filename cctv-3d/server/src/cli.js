// คำสั่งดูแลระบบ (รันใน Cloud Run Job หรือเครื่องที่ต่อฐานข้อมูลได้) ใช้ API ของแอปเองผ่าน localhost จึงผ่านการตรวจแบบเดียวกับหน้าเว็บ
//
//   node src/cli.js create-admin <username> "<ชื่อที่แสดง>"
//       รหัสผ่านอ่านจาก env NEW_ADMIN_PASSWORD (อย่างน้อย 10 ตัว) สร้างผู้ดูแลส่วนกลาง (ทุกจังหวัด)
//       มีชื่อนี้อยู่แล้ว = ตั้งรหัสผ่านใหม่ เปิดใช้งาน และตั้งเป็นผู้ดูแลส่วนกลาง
//
//   node src/cli.js import-plan <prefix ในถัง> --site KBI --province กระบี่ --name "<ชื่ออาคาร>" --floors 3 --width 40 --depth 23.7
//       อ่าน <prefix>/register.xlsx และ <prefix>/F<n>.png จากถังเก็บข้อมูล (ผลจาก scripts/treasury_plan_import.py)
//       สร้างอาคารในผัง 3 มิติ (ถ้ายังไม่มี) อัปโหลดผังทุกชั้น แล้วนำเข้าทะเบียนครุภัณฑ์ ทำซ้ำได้
//       ใช้บัญชีจาก CLI_USERNAME + NEW_ADMIN_PASSWORD
//
//   node src/cli.js reset-mfa <username>
//       ล้าง MFA ของบัญชี (เช่น Central Admin คนเดียวทำโทรศัพท์หาย) ผู้ใช้ต้องตั้ง MFA ใหม่ตอนล็อกอินครั้งถัดไป
//
//   node src/cli.js disable-user <username>
//       ปิดใช้งานบัญชี (เช่น บัญชีชั่วคราวสำหรับนำเข้า) และลบ session ที่ค้างอยู่
//
//   node src/cli.js import-batch <prefix ในถัง> [--only KKN,CMI] [--reassign-ip]
//       --reassign-ip: IP ในผังชุดใหม่ที่เครื่องอื่นใช้อยู่ ให้ถอนจากเครื่องเดิมแล้วให้เครื่องตามผัง (ใช้เมื่อแทนผังทั้งชุด)
//       อ่าน <prefix>/manifest.json (ผลจาก scripts/treasury_region_split.py) แล้วนำเข้าทุกอาคารตามรายการ
//       แต่ละอาคารอยู่ที่ <prefix>/<dir>/register.xlsx, F<n>.png อาคารที่ผิดพลาดจะข้ามไปทำอาคารถัดไป และสรุปตอนจบ
//
//   node src/cli.js import-software <ไฟล์ .xlsx ในถัง>
//       นำเข้าทะเบียนซอฟต์แวร์ / License (เหมือนปุ่ม IMPORT EXCEL ในหน้าซอฟต์แวร์) จับคู่เครื่องด้วย Sticker แล้วลบไฟล์ออกจากถัง
//
//   node src/cli.js import-geometry <prefix ในถัง> [--only KKN,CMI]
//       อัปโหลดเฉพาะผนังห้อง/ช่องโซน (W<n>.json, Z<n>.json) ให้อาคารที่มีอยู่แล้ว ไม่แตะผังและครุภัณฑ์
//
//   node src/cli.js retire-tags <ไฟล์ .json ในถัง>
//       เลิกใช้ครุภัณฑ์ตามรายการ {"tags": [...], "reason": "..."}: เอาออกจากผัง และเปลี่ยนสถานะเป็น RETIRED (ไม่ลบถาวร)
//
//   node src/cli.js software-rematch
//       จับคู่ซอฟต์แวร์ที่ยังไม่ผูกเครื่องอีกครั้ง (หลังนำเข้าผังอาคารเพิ่ม)
//
//   node src/cli.js software-link <Sticker>=<เลขครุภัณฑ์> [...] [--note "เหตุผล"]
//       ผูกซอฟต์แวร์ที่มีเลข Sticker นั้นกับเครื่องที่ระบุ (เช่น 6306-0585=C.6302-0579) บันทึก Audit ในชื่อผู้รัน
import { pool, migrate, q } from './db.js';
import { config } from './config.js';
import { store } from './storage.js';
import { hashPassword, checkPasswordPolicy } from './auth.js';
import { createApp } from './app.js';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name, def = '') => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : def; };
const hasFlag = (name) => rest.includes(`--${name}`);
const die = (m) => { console.error(`ผิดพลาด: ${m}`); process.exitCode = 1; };

async function readAll(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

async function createAdmin(username, display) {
  const pw = process.env.NEW_ADMIN_PASSWORD || '';
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username || '')) return die('ชื่อผู้ใช้ใช้ A–Z 0–9 . _ - ยาว 3–40 ตัว');
  const bad = checkPasswordPolicy(pw);
  if (bad) return die(`NEW_ADMIN_PASSWORD: ${bad}`);
  const r = await q(`INSERT INTO users (username, display_name, password_hash, role, province_ids) VALUES ($1,$2,$3,'admin',NULL)
    ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', province_ids=NULL, disabled=false,
      display_name=EXCLUDED.display_name RETURNING id, (xmax = 0) AS created`, [username, display || username, await hashPassword(pw)]);
  await q('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
  await q(`INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', $1, $2, '{"role":"admin","province_ids":null}')`,
    [r.rows[0].created ? 'user_created' : 'user_updated', username]);
  console.log(`${r.rows[0].created ? 'สร้าง' : 'ปรับปรุง'}ผู้ดูแลส่วนกลาง ${username} แล้ว (ทุกจังหวัด)`);
}

async function disableUser(username) {
  const r = await q('UPDATE users SET disabled=true WHERE username=$1 RETURNING id', [username || '']);
  if (!r.rowCount) return die(`ไม่พบผู้ใช้ ${username}`);
  await q('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
  await q(`INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', 'user_disabled', $1, '{}')`, [username]);
  console.log(`ปิดใช้งานบัญชี ${username} แล้ว`);
}

async function resetMfa(username) {
  const r = await q(`UPDATE users SET mfa_secret=NULL, mfa_enabled_at=NULL, mfa_last_step=NULL, mfa_recovery=NULL WHERE username=$1 RETURNING id`, [username || '']);
  if (!r.rowCount) return die(`ไม่พบผู้ใช้ ${username}`);
  await q('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
  await q(`INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', 'user_updated', $1, '{"mfa_reset":true}')`, [username]);
  console.log(`ล้าง MFA ของ ${username} แล้ว ต้องตั้งใหม่ตอนล็อกอินครั้งถัดไป`);
}

async function importPlan(prefix) {
  const site = flag('site'); const provName = flag('province'); const name = flag('name', site);
  const floors = Number(flag('floors', '1')); const width = Number(flag('width', '40')); const depth = Number(flag('depth', '24'));
  if (!prefix || !site || !provName) return die('ต้องระบุ <prefix> --site --province');
  const api = await session();
  try { await importOne(api, prefix, { site, provName, name, floors, width, depth }); } finally { api.close(); }
}

async function importBatch(prefix) {
  if (!prefix) return die('ต้องระบุ <prefix>');
  const only = new Set(flag('only').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));
  const m = await store.get(`${prefix}/manifest.json`);
  const list = JSON.parse((await readAll(m.stream)).toString('utf8')).filter((b) => !only.size || only.has(String(b.code).toUpperCase()));
  console.log(`นำเข้า ${list.length} อาคาร`);
  const api = await session();
  const failed = [];
  try {
    for (const [i, b] of list.entries()) {
      console.log(`\n[${i + 1}/${list.length}] ${b.code} · ${b.province} · ${b.name}`);
      try {
        await importOne(api, `${prefix}/${b.dir}`, { site: b.code, provName: b.province, name: b.name, floors: b.floors, width: b.width, depth: b.depth, levels: b.levels });
      } catch (e) { failed.push(b.code); console.error(`  ผิดพลาด: ${e.message.slice(0, 1500)}`); }
    }
  } finally { api.close(); }
  console.log(`\nเสร็จ ${list.length - failed.length}/${list.length} อาคาร${failed.length ? ` · ไม่สำเร็จ: ${failed.join(', ')}` : ''}`);
  if (failed.length) process.exitCode = 1;
  else await store.del(`${prefix}/manifest.json`).catch(() => {});
}

/** เปิดแอปในโปรเซสนี้แล้วเข้าสู่ระบบ เรียก API ผ่าน localhost */
async function session() {
  // CLI เข้าฐานข้อมูลได้โดยตรงอยู่แล้ว จึงไม่บังคับ MFA กับบัญชีชั่วคราวที่ใช้นำเข้า (บัญชีที่ตั้ง MFA ไว้แล้วยังต้องใส่รหัส)
  config.mfaRoles = [];
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const headers = { 'X-Requested-With': 'cctv3d', Cookie: cookie };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(j).slice(0, 2000)}`);
    return j;
  };
  try {
    await call('POST', '/api/auth/login', { username: process.env.CLI_USERNAME, password: process.env.NEW_ADMIN_PASSWORD });
  } catch (e) {
    server.close();
    throw new Error(`เข้าสู่ระบบด้วย ${process.env.CLI_USERNAME} ไม่ได้ (รหัสผ่านใน NEW_ADMIN_PASSWORD ไม่ตรงกับบัญชี) ${e.message.slice(0, 200)}`);
  }
  return { call, close: () => server.close() };
}

async function importOne({ call }, prefix, { site, provName, name, floors, width, depth, levels }) {
  {
    const provs = await call('GET', '/api/provinces');
    const prov = provs.find((p) => p.name === provName);
    if (!prov) throw new Error(`ไม่พบจังหวัด ${provName}`);
    const sites = await call('GET', `/api/sites?province=${prov.id}`);
    let s = sites.find((x) => x.code.toLowerCase() === site.toLowerCase());
    if (!s) {
      s = await call('POST', '/api/sites', { province_id: prov.id, code: site, name, floors, width_m: width, depth_m: depth });
      console.log(`สร้างอาคาร ${site} (${floors} ชั้น ${width}×${depth} m)`);
    } else console.log(`ใช้อาคาร ${site} ที่มีอยู่ (id ${s.id})`);
    if (Array.isArray(levels) && levels.length) {
      // ชื่อและขนาดแต่ละระดับ (เช่น "ชั้นใต้ดิน", "ชั้น 1 · ส่วนดวงตรา") ตามผัง จำนวนชั้นเท่ากับ floors
      const cur = await call('GET', `/api/sites/${s.id}`);
      const reg = cur.register;
      const byFloor = new Map(levels.map((l) => [l.floor, l]));
      const old = new Map((reg.floors || []).map((f) => [f.floor, f]));
      reg.floors = Array.from({ length: floors }, (_, i) => {
        const f = i + 1, l = byFloor.get(f), o = old.get(f) || {};
        return { ...o, floor: f, name: l?.name || o.name || `ชั้น ${f}`, plan_file: o.plan_file || `F${f}`,
          width_m: l?.width_m ?? o.width_m ?? width, depth_m: l?.depth_m ?? o.depth_m ?? depth, elevation_m: o.elevation_m ?? (f - 1) * 4 };
      });
      await call('PUT', `/api/sites/${s.id}/register`, { base_version: cur.version, register: reg });
      console.log(`ตั้งชื่อ/ขนาด ${floors} ระดับ: ${levels.map((l) => l.name).join(', ')}`);
    }
    for (let f = 1; f <= floors; f++) {
      const obj = await store.get(`${prefix}/F${f}.png`).catch(() => null);
      if (!obj) { console.log(`ชั้น ${f}: ไม่มีไฟล์ผัง ข้าม`); continue; }
      const fd = new FormData();
      fd.append('file', new Blob([await readAll(obj.stream)], { type: 'image/png' }), `${site}-F${f}.png`);
      await call('POST', `/api/sites/${s.id}/plans/${f}`, fd);
      console.log(`ชั้น ${f}: อัปโหลดผังแล้ว`);
    }
    // ผนังห้อง (W<n>.json จากเส้นเวกเตอร์ในผัง) ถ้ามี
    for (let f = 1; f <= floors; f++) {
      const w = await store.get(`${prefix}/W${f}.json`).catch(() => null);
      if (!w) continue;
      const segments = JSON.parse((await readAll(w.stream)).toString('utf8'));
      try {
        await call('PUT', `/api/sites/${s.id}/walls/${f}`, { segments });
        console.log(`ชั้น ${f}: ผนัง ${segments.length} เส้น`);
      } catch (e) { console.log(`ชั้น ${f}: อัปโหลดผนังไม่ได้ ข้าม (${e.message.slice(0, 200)})`); }
    }
    // ช่องโซนตามผัง (Z<n>.json) ถ้ามี
    for (let f = 1; f <= floors; f++) {
      const z = await store.get(`${prefix}/Z${f}.json`).catch(() => null);
      if (!z) continue;
      const zones = JSON.parse((await readAll(z.stream)).toString('utf8'));
      try {
        await call('PUT', `/api/sites/${s.id}/zones/${f}`, { zones });
        console.log(`ชั้น ${f}: โซน ${Object.keys(zones).length} ช่อง`);
      } catch (e) { console.log(`ชั้น ${f}: อัปโหลดช่องโซนไม่ได้ ข้าม (${e.message.slice(0, 200)})`); }
    }
    const x = await store.get(`${prefix}/register.xlsx`);
    const fd = new FormData();
    fd.append('file', new Blob([await readAll(x.stream)]), `${site}-register.xlsx`);
    const r = (await call('POST', `/api/v1/equipment/import${hasFlag('reassign-ip') ? '?reassignIp=true' : ''}`, fd)).data;
    console.log(`นำเข้าครุภัณฑ์: ใหม่ ${r.created} · ปรับปรุง ${r.updated} · ไม่เปลี่ยน ${r.unchanged} · หน่วยงานใหม่ ${r.createdOrgs} · สถานที่ใหม่ ${r.createdLocs}${r.reassignedIdentifiers ? ` · ย้าย IP จากเครื่องเดิม ${r.reassignedIdentifiers}` : ''}`);
    for (const f of ['register.xlsx', ...Array.from({ length: floors }, (_, i) => [`F${i + 1}.png`, `W${i + 1}.json`, `Z${i + 1}.json`]).flat()]) await store.del(`${prefix}/${f}`).catch(() => {});
    console.log('ลบไฟล์นำเข้าชั่วคราวในถังแล้ว');
  }
}

/** เลิกใช้ครุภัณฑ์ตามรายการ (เช่น เครื่องที่ไม่อยู่ในผังชุดใหม่): เอาออกจากผัง แล้วเปลี่ยน Lifecycle เป็น RETIRED พร้อมเหตุผล
 *  ไฟล์ในถัง: {"tags": ["C.6302-0001", ...], "reason": "..."} · ระบบไม่ลบครุภัณฑ์ถาวร (เก็บประวัติและ Audit) */
async function retireTags(key) {
  if (!key) throw new Error('ระบุไฟล์ในถัง เช่น imports/retire.json');
  const x = await store.get(key);
  const { tags, reason } = JSON.parse((await readAll(x.stream)).toString('utf8'));
  if (!Array.isArray(tags) || !tags.length || !reason) throw new Error('ไฟล์ต้องมี tags (รายการ) และ reason');
  const sess = await session();
  let done = 0, skipped = 0;
  try {
    for (const tag of tags) {
      const hit = (await sess.call('GET', `/api/v1/equipment?q=${encodeURIComponent(tag)}&limit=20`)).data.find((e) => e.assetTag === tag);
      if (!hit) { console.log(`ข้าม ${tag}: ไม่พบในระบบ`); skipped++; continue; }
      try {
        if (hit.posFloor != null) {
          const d = (await sess.call('GET', `/api/v1/equipment/${hit.equipmentId}`)).data;
          await sess.call('PATCH', `/api/v1/equipment/${hit.equipmentId}`, { posFloor: '', posX: '', posY: '', version: d.version });
        }
        if (hit.lifecycleStatus !== 'RETIRED') await sess.call('POST', `/api/v1/equipment/${hit.equipmentId}/lifecycle-transitions`, { targetStatus: 'RETIRED', reason });
        console.log(`เลิกใช้ ${tag} (เดิม ${hit.lifecycleStatus})`);
        done++;
      } catch (e) { console.log(`ข้าม ${tag}: ${e.message.slice(0, 300)}`); skipped++; }
    }
    await store.del(key).catch(() => {});
  } finally { sess.close(); }
  console.log(`เลิกใช้ ${done} รายการ · ข้าม ${skipped}`);
  if (skipped) process.exitCode = 1;
}

/** อัปโหลดเฉพาะผนังห้องและช่องโซน (W<n>.json, Z<n>.json) ให้อาคารที่นำเข้าไว้แล้ว ไม่แตะผัง ทะเบียน หรือครุภัณฑ์
 *  ใช้ชุดเดียวกับ import-batch (manifest.json) · อาคารที่ยังไม่มีในระบบ หรือจำนวนชั้นไม่ตรงจะข้าม */
async function importGeometry(prefix) {
  if (!prefix) return die('ต้องระบุ <prefix>');
  const only = new Set(flag('only').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));
  const m = await store.get(`${prefix}/manifest.json`);
  const list = JSON.parse((await readAll(m.stream)).toString('utf8')).filter((b) => !only.size || only.has(String(b.code).toUpperCase()));
  const { call, close } = await session();
  let walls = 0, zonesN = 0, skipped = 0;
  try {
    const provs = await call('GET', '/api/provinces');
    for (const b of list) {
      const prov = provs.find((p) => p.name === b.province);
      const code = String(b.code).toLowerCase();
      const inProv = prov ? await call('GET', `/api/sites?province=${prov.id}`) : [];
      let s = inProv.find((x) => String(x.code).toLowerCase() === code);
      if (!s) {
        // รหัสเดียวกันแต่อยู่จังหวัดอื่น (ตั้งจังหวัดไว้ต่างจากผัง) ใช้ได้ถ้ามีอาคารเดียว
        const any = (await call('GET', '/api/sites')).filter((x) => String(x.code).toLowerCase() === code);
        if (any.length === 1) { s = any[0]; console.log(`${b.code}: พบในจังหวัด ${s.province_name || s.province_id} (ผังระบุ ${b.province})`); }
      }
      if (!s) {
        console.log(`ข้าม ${b.code}: ไม่พบอาคารในระบบ${prov ? ` · อาคารในจังหวัด${b.province}: ${inProv.map((x) => x.code).join(', ') || '(ไม่มี)'}` : ` · ไม่พบจังหวัด ${b.province}`}`);
        skipped++; continue;
      }
      const floors = new Set(((await call('GET', `/api/sites/${s.id}`)).register.floors || []).map((f) => f.floor));
      for (const f of b.plans || []) {
        if (!floors.has(f)) { console.log(`ข้าม ${b.code} ชั้น ${f}: ไม่มีชั้นนี้ในระบบ`); skipped++; continue; }
        for (const [pre, path, key] of [['W', 'walls', 'segments'], ['Z', 'zones', 'zones']]) {
          const o = await store.get(`${prefix}/${b.dir}/${pre}${f}.json`).catch(() => null);
          if (!o) continue;
          const body = JSON.parse((await readAll(o.stream)).toString('utf8'));
          try {
            await call('PUT', `/api/sites/${s.id}/${path}/${f}`, { [key]: body });
            if (pre === 'W') walls++; else zonesN++;
          } catch (e) { console.log(`ข้าม ${b.code} ชั้น ${f} ${path}: ${e.message.slice(0, 200)}`); skipped++; }
        }
      }
      console.log(`${b.code}: เสร็จ`);
    }
  } finally { close(); }
  console.log(`อัปโหลดผนัง ${walls} ชั้น · ช่องโซน ${zonesN} ชั้น · ข้าม ${skipped}`);
}

async function importSoftware(key) {
  if (!key) throw new Error('ระบุไฟล์ในถัง เช่น imports/software.xlsx');
  const sess = await session();
  try {
    const x = await store.get(key);
    const fd = new FormData();
    fd.append('file', new Blob([await readAll(x.stream)]), key.split('/').pop());
    const r = (await sess.call('POST', '/api/v1/software/import', fd)).data;
    console.log(`นำเข้าซอฟต์แวร์ ${r.rows} แถว (ชีต ${r.sheets.join(', ')}): ใหม่ ${r.created} · ปรับปรุง ${r.updated}`);
    console.log(`ติดตั้งแล้ว ${r.installed} · รอติดตั้ง ${r.allocated} · ผูกกับเครื่อง ${r.linked} · มี Sticker แต่ไม่พบเครื่อง ${r.unlinked} · IP ต่างจากทะเบียน ${r.ipDiffers}`);
    if (r.ignoredColumns.length) console.log(`ไม่ได้นำเข้าคอลัมน์รหัสผ่าน: ${r.ignoredColumns.join(', ')}`);
    for (const e of r.errors) console.log(`ข้าม ${e.row}: ${e.message}`);
    await store.del(key).catch(() => {});
    console.log('ลบไฟล์นำเข้าชั่วคราวในถังแล้ว');
  } finally { sess.close(); }
}

try {
  await migrate();
  if (cmd === 'create-admin') await createAdmin(rest[0], rest[1]);
  else if (cmd === 'import-plan') await importPlan(rest[0]);
  else if (cmd === 'import-batch') await importBatch(rest[0]);
  else if (cmd === 'disable-user') await disableUser(rest[0]);
  else if (cmd === 'reset-mfa') await resetMfa(rest[0]);
  else if (cmd === 'import-software') await importSoftware(rest[0]);
  else if (cmd === 'retire-tags') await retireTags(rest[0]);
  else if (cmd === 'import-geometry') await importGeometry(rest[0]);
  else if (cmd === 'software-link') {
    const pairs = rest.filter((x, i) => x.includes('=') && rest[i - 1] !== '--note');
    if (!pairs.length) throw new Error('ระบุ <Sticker>=<เลขครุภัณฑ์>');
    const note = flag('note', '');
    const sess = await session();
    try {
      for (const p of pairs) {
        const [sticker, tag] = p.split('=').map((x) => x.trim());
        const rows = (await sess.call('GET', `/api/v1/software?q=${encodeURIComponent(sticker)}&limit=50`)).data.filter((x) => x.stickerNo === sticker);
        if (rows.length !== 1) { console.log(`ข้าม ${sticker}: พบ ${rows.length} รายการ`); process.exitCode = 1; continue; }
        const body = { assetTag: tag };
        if (note) body.note = [rows[0].note, note].filter(Boolean).join(' · ');
        const r = (await sess.call('PATCH', `/api/v1/software/${rows[0].licenseId}`, body)).data;
        console.log(`ผูก ${sticker} → ${r.assetTag} (${r.siteCode || '-'} · ${r.provinceName || '-'}) สถานะ ${r.status}`);
      }
    } finally { sess.close(); }
  } else if (cmd === 'software-rematch') {
    const sess = await session();
    try { const r = (await sess.call('POST', '/api/v1/software/rematch', {})).data; console.log(`จับคู่ซอฟต์แวร์กับเครื่องใหม่: ตรวจ ${r.checked} รายการ ผูกเพิ่ม ${r.linked}`); } finally { sess.close(); }
  }
  else die('คำสั่งที่มี: create-admin, disable-user, reset-mfa, import-plan, import-batch, import-software, retire-tags, import-geometry, software-rematch, software-link');
} catch (e) {
  die(e.message);
} finally {
  await pool.end();
}
