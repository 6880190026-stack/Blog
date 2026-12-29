// พอร์ทัลผู้ใช้เครื่อง: รหัสพนักงาน + OTP (SMS) หรือรหัสเข้าใช้จาก Central Admin → เครื่องของฉัน · License · แจ้งปัญหา · เรื่องที่แจ้ง
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleDateString('th-TH', { dateStyle: 'medium' }) : '-');
const fmtT = (d) => (d ? new Date(d).toLocaleString('th-TH', { hour12: false, dateStyle: 'medium', timeStyle: 'short' }) : '-');
const API = 'api/v1/public/staff';
async function call(path, body) {
  const res = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cctv3d' }, body: JSON.stringify(body) } : {});
  const j = await res.json().catch(() => null);
  if (!res.ok) { const e = new Error(j?.error?.message || 'ระบบขัดข้อง กรุณาลองใหม่'); e.status = res.status; throw e; }
  return j.data;
}
const outBtn = document.getElementById('out');
outBtn.addEventListener('click', async () => { try { await call('/logout', {}); } catch { /* ข้าม */ } outBtn.hidden = true; loginPage(); });

async function loginPage(msg = '') {
  let st;
  try { st = await call('/status'); } catch { st = { enabled: false }; }
  if (!st.enabled) { app.innerHTML = '<section class="card warnbox"><h2>ยังไม่เปิดใช้งาน</h2><p>ระบบเข้าใช้ยังไม่เปิด ติดต่อผู้ดูแลระบบ หรือสแกน QR ที่เครื่องเพื่อแจ้งปัญหา</p></section>'; return; }
  // ยังไม่มีบริการ SMS: เข้าด้วยรหัสพนักงาน + รหัสเข้าใช้ที่ Central Admin ออกให้
  loginPage.st = st;
  if (!st.sms) { codePage('', 'admin', msg); return; }
  app.innerHTML = `<form id="f1" class="card" style="display:grid;gap:12px"><h2>เข้าสู่ระบบ</h2>
      ${msg ? `<div class="muted">${esc(msg)}</div>` : ''}
      <label>รหัสพนักงาน<input id="code" autocomplete="username" maxlength="30" required></label>
      <div id="err" class="err" role="alert"></div><button type="submit" class="primary">ขอรหัส OTP ทาง SMS</button>
      ${st.accessCode ? '<button type="button" id="useAdmin">มีรหัสเข้าใช้จาก Central Admin</button>' : ''}</form>
    ${regCta(st)}`;
  document.getElementById('goReg')?.addEventListener('click', () => registerPage(st));
  const code = document.getElementById('code');
  code.focus();
  document.getElementById('useAdmin')?.addEventListener('click', () => codePage(code.value.trim(), 'admin', '', true));
  document.getElementById('f1').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; btn.disabled = true;
    try { const d = await call('/otp', { employeeCode: code.value.trim() }); codePage(code.value.trim(), 'sms', d.message, true); }
    catch (e) { document.getElementById('err').textContent = e.message; btn.disabled = false; }
  });
}
/** mode sms = OTP 6 หลักทาง SMS · admin = รหัสเข้าใช้ 8 ตัวจาก Central Admin */
function codePage(empCode, mode, message = '', canBack = false) {
  const sms = mode === 'sms';
  app.innerHTML = `<form id="f2" class="card" style="display:grid;gap:12px"><h2>${sms ? 'กรอกรหัส OTP' : 'เข้าสู่ระบบ'}</h2>
      ${message ? `<div class="muted">${esc(message)}</div>` : ''}
      ${sms ? '' : '<div class="muted">กรอกรหัสพนักงาน และรหัสเข้าใช้ที่ได้รับจาก Central Admin (ใช้ได้ครั้งเดียวภายใน 24 ชั่วโมง)</div>'}
      <label>รหัสพนักงาน<input id="code" autocomplete="username" maxlength="30" required value="${esc(empCode)}" ${sms ? 'readonly' : ''}></label>
      ${sms ? '<label>รหัส 6 หลัก<input id="otp" class="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="\\d{6}" required></label>'
        : '<label>รหัสเข้าใช้ (8 ตัว)<input id="otp" class="otp" autocapitalize="characters" autocomplete="one-time-code" maxlength="9" placeholder="XXXX-XXXX" required></label>'}
      <div id="err" class="err" role="alert"></div><button type="submit" class="primary">เข้าสู่ระบบ</button>
      ${canBack ? `<button type="button" id="back">${sms ? 'เปลี่ยนรหัสพนักงาน / ขอ OTP ใหม่' : 'กลับไปขอ OTP ทาง SMS'}</button>` : ''}</form>
    ${sms ? '' : regCta(loginPage.st)}`;
  document.getElementById('goReg')?.addEventListener('click', () => registerPage(loginPage.st));
  const code = document.getElementById('code'), otp = document.getElementById('otp');
  (empCode ? otp : code).focus();
  document.getElementById('back')?.addEventListener('click', () => loginPage());
  document.getElementById('f2').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; btn.disabled = true;
    try { await call('/verify', { employeeCode: code.value.trim(), otp: otp.value.trim() }); home('devices'); }
    catch (e) { document.getElementById('err').textContent = e.message; btn.disabled = false; otp.select(); }
  });
}

const regCta = (st) => (st?.registration ? `<section class="card reg-cta"><b>ยังไม่มีบัญชี?</b><div class="muted">เจ้าหน้าที่กรมธนารักษ์ลงทะเบียนเพื่อแจ้งซ่อมและติดตามเรื่องได้ Central Admin จะตรวจสอบและส่งรหัสเข้าใช้ให้</div>
  <button type="button" id="goReg">ลงทะเบียนผู้ใช้งาน</button></section>` : '');
/** ลงทะเบียนเจ้าหน้าที่แจ้งซ่อม: 3 ขั้นสั้นๆ ในหน้าเดียว → ส่งคำขอ → รอ Central Admin อนุมัติ */
function registerPage(st) {
  app.innerHTML = `<form id="rf" class="card" style="display:grid;gap:12px" novalidate><h2>ลงทะเบียนผู้ใช้งาน</h2>
      <ol class="sflow mini"><li class="cur"><span class="dot">1</span><div><b>กรอกข้อมูล</b></div></li><li><span class="dot">2</span><div><b>Central Admin ตรวจสอบ</b></div></li><li><span class="dot">3</span><div><b>รับรหัสเข้าใช้</b></div></li></ol>
      <label>รหัสพนักงาน<input id="rCode" maxlength="30" autocomplete="username" required></label>
      <label>ชื่อ-นามสกุล<input id="rName" maxlength="200" autocomplete="name" placeholder="เช่น นายสมชาย ใจดี" required></label>
      <label>เบอร์มือถือ (ใช้รับรหัสเข้าใช้)<input id="rPhone" maxlength="12" inputmode="tel" autocomplete="tel" placeholder="08xxxxxxxx" required></label>
      <label>หน่วยงาน/สังกัด<input id="rUnit" maxlength="200" placeholder="เช่น สำนักงานธนารักษ์พื้นที่ขอนแก่น" required></label>
      <label>ตำแหน่ง (ถ้ามี)<input id="rPos" maxlength="150"></label>
      <label>จังหวัด<select id="rProv" required><option value="">— เลือกจังหวัด —</option>${(st.provinces || []).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
      <input id="rWeb" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
      <label class="chk"><input type="checkbox" id="rOk"> ข้อมูลข้างต้นเป็นความจริง และยินยอมให้ใช้ข้อมูลนี้เพื่อติดต่อเรื่องแจ้งซ่อม</label>
      <div id="err" class="err" role="alert"></div><button type="submit" class="primary">ส่งคำขอลงทะเบียน</button>
      <button type="button" id="back">กลับไปหน้าเข้าสู่ระบบ</button></form>`;
  document.getElementById('back').addEventListener('click', () => loginPage());
  document.getElementById('rCode').focus();
  document.getElementById('rf').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = (id) => document.getElementById(id).value.trim();
    const btn = ev.submitter; btn.disabled = true;
    try {
      const d = await call('/register', { employeeCode: v('rCode'), fullName: v('rName'), phone: v('rPhone'), unit: v('rUnit'), position: v('rPos'),
        provinceId: Number(v('rProv')) || null, consent: document.getElementById('rOk').checked, website: v('rWeb') });
      app.innerHTML = `<section class="card okbox"><h2>ส่งคำขอแล้ว</h2>
        <ol class="sflow mini"><li class="done"><span class="dot">✓</span><div><b>กรอกข้อมูล</b></div></li><li class="cur"><span class="dot">2</span><div><b>Central Admin ตรวจสอบ</b></div></li><li><span class="dot">3</span><div><b>รับรหัสเข้าใช้</b></div></li></ol>
        <p>${esc(d.message)}</p><p class="muted">เมื่อได้รับรหัสเข้าใช้ 8 ตัว ให้กลับมาที่หน้านี้ แล้วเข้าสู่ระบบด้วยรหัสพนักงานและรหัสเข้าใช้</p>
        <button type="button" class="primary" id="back">ไปหน้าเข้าสู่ระบบ</button></section>`;
      document.getElementById('back').addEventListener('click', () => loginPage());
    } catch (e) { document.getElementById('err').textContent = e.message; btn.disabled = false; }
  });
}

const EXP = { EXPIRED: ['bad', 'หมดอายุแล้ว'], SOON: ['warn', 'ใกล้หมดอายุ'], OK: ['ok', 'ใช้งานได้'], NONE: ['', 'ไม่มีวันหมดอายุ'] };
const ST = { NEW: 'bad', ASSIGNED: 'warn', IN_PROGRESS: 'warn', WAITING: 'warn', RESOLVED: 'ok', CLOSED: 'ok', CANCELLED: '' };
async function home(tab = 'devices', preset = null, first = false) {
  let d;
  try { d = await call('/me'); } catch (e) { if (e.status === 401) { outBtn.hidden = true; loginPage(first ? '' : 'กรุณาเข้าสู่ระบบอีกครั้ง'); return; } app.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  outBtn.hidden = false;
  const tabs = [['devices', `เครื่องของฉัน (${d.devices.length})`], ['licenses', `License (${d.licenses.length})`], ['report', 'แจ้งปัญหา'], ['tickets', `เรื่องที่แจ้ง (${d.tickets.length})`]];
  const body = {
    devices: () => (d.devices.length ? `<div class="list">${d.devices.map((x) => `<section class="card item"><div class="row"><span class="eq-tag">${esc(x.assetTag)}</span>
        ${x.openTickets ? `<span class="pill warn">มีเรื่องแจ้งอยู่ ${x.openTickets}</span>` : ''}</div>
        <div>${esc(x.equipmentName || x.typeName || '')}</div><div class="muted">${esc([x.locationName, x.provinceName].filter(Boolean).join(' · '))}</div>
        <div><button type="button" data-report="${esc(x.equipmentId)}">แจ้งปัญหาเครื่องนี้</button></div></section>`).join('')}</div>`
      : '<section class="card"><p>ยังไม่พบเครื่องที่ลงทะเบียนในชื่อของคุณ</p><p class="muted">ระบบจับคู่จากชื่อผู้ถือครองในทะเบียน License ถ้าข้อมูลไม่ถูกต้อง แจ้งผู้ดูแลระบบ หรือใช้แท็บ แจ้งปัญหา โดยระบุเลขครุภัณฑ์เอง</p></section>'),
    licenses: () => (d.licenses.length ? `<div class="list">${d.licenses.map((x) => `<section class="card item"><div class="row"><b>${esc(x.productName)}</b> <span class="pill ${EXP[x.expiry][0]}">${EXP[x.expiry][1]}</span></div>
        <div class="muted">${esc(x.vendor || '')}${x.category ? ` · ${esc(x.category)}` : ''}${x.assetTag ? ` · เครื่อง ${esc(x.assetTag)}` : ''}</div>
        <div class="muted">ติดตั้ง ${fmt(x.installedOn)}${x.expiresOn ? ` · หมดอายุ ${fmt(x.expiresOn)}` : ''}</div></section>`).join('')}</div>`
      : '<section class="card"><p>ยังไม่พบ License ในชื่อของคุณ</p></section>'),
    report: () => `<form id="rf" class="card" style="display:grid;gap:12px"><h2>แจ้งปัญหาเครื่อง</h2>
        <label>เครื่อง<select id="eq">${d.devices.map((x) => `<option value="${esc(x.equipmentId)}" ${x.equipmentId === preset ? 'selected' : ''}>${esc(x.assetTag)} · ${esc(x.equipmentName || '')}</option>`).join('')}<option value="">เครื่องอื่น (ระบุเลขครุภัณฑ์)</option></select></label>
        <label id="tagL" hidden>เลขครุภัณฑ์ (ถ้าทราบ)<input id="tag" maxlength="60"></label>
        <label>หมวด<select id="cat"><option value="">ไม่แน่ใจ</option>${Object.entries(d.categories).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
        <label>อาการ<textarea id="sym" rows="4" maxlength="2000" required placeholder="เช่น เปิดเครื่องไม่ติด ไฟไม่ขึ้น ตั้งแต่เช้า"></textarea></label>
        <label>เบอร์ติดต่อกลับ<input id="ph" maxlength="40" inputmode="tel" placeholder="เว้นว่าง = ใช้เบอร์มือถือที่ลงทะเบียน ${esc(d.profile.phoneHint)}"></label>
        <div id="err" class="err" role="alert"></div><button type="submit" class="primary">ส่งแจ้งปัญหา</button></form>`,
    tickets: () => (d.tickets.length ? `<div class="list">${d.tickets.map((t) => `<section class="card item"><div class="row"><b>${esc(t.ticketNo)}</b> <span class="pill ${ST[t.status] || ''}">${esc(t.statusName)}</span></div>
        <div>${esc(t.symptom.slice(0, 140))}${t.symptom.length > 140 ? '…' : ''}</div>
        <div class="muted">${esc(t.assetTag || 'ไม่ระบุเครื่อง')} · ${esc(t.categoryName)} · แจ้งเมื่อ ${fmtT(t.createdAt)}</div>
        ${t.flow?.length ? `<ol class="sflow mini">${t.flow.map((x, i) => `<li class="${x.done ? 'done' : x.current ? 'cur' : ''}"><span class="dot">${x.done ? '✓' : i + 1}</span><div><b>${esc(x.label)}</b>${x.note && (x.current || x.key === 'DONE') ? `<div class="snote">${esc(x.note)}</div>` : ''}</div></li>`).join('')}</ol>` : ''}
        ${t.resolution ? `<div><b>วิธีแก้ไข:</b> ${esc(t.resolution)}</div>` : ''}<div><a href="report.html?s=${encodeURIComponent(t.statusToken)}">ดูความคืบหน้า ›</a></div></section>`).join('')}</div>`
      : '<section class="card"><p>ยังไม่มีเรื่องที่แจ้ง</p></section>'),
  };
  app.innerHTML = `<section class="card"><div class="muted">สวัสดี</div><h2 style="margin:0">${esc(d.profile.fullName)}</h2><div class="muted">${esc(d.profile.unit || '')} · รหัส ${esc(d.profile.employeeCode)}</div></section>
    <div class="tabs" role="tablist">${tabs.map(([k, t]) => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === tab}">${t}</button>`).join('')}</div>
    <div id="body">${body[tab]()}</div>`;
  app.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => home(b.dataset.tab)));
  app.querySelectorAll('[data-report]').forEach((b) => b.addEventListener('click', () => home('report', b.dataset.report)));
  const rf = document.getElementById('rf');
  if (rf) {
    const eq = document.getElementById('eq'), tagL = document.getElementById('tagL');
    const sync = () => { tagL.hidden = !!eq.value; };
    eq.addEventListener('change', sync); sync();
    rf.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const err = document.getElementById('err'), btn = ev.submitter, sym = document.getElementById('sym').value.trim();
      if (sym.length < 3) { err.textContent = 'กรุณาอธิบายอาการอย่างน้อย 3 ตัวอักษร'; return; }
      btn.disabled = true; btn.textContent = 'กำลังส่ง…';
      try {
        const r = await call('/tickets', { equipmentId: eq.value || undefined, assetTagText: eq.value ? undefined : document.getElementById('tag').value.trim(),
          category: document.getElementById('cat').value || undefined, symptom: sym, contactPhone: document.getElementById('ph').value.trim() || undefined });
        document.getElementById('body').innerHTML = `<section class="card okbox"><h2>✓ ส่งแจ้งปัญหาแล้ว</h2><div class="muted">เลขที่ใบแจ้ง</div><div class="no">${esc(r.ticketNo)}</div>
          <div>สถานะ: ${esc(r.statusName)} · หมวด: ${esc(r.categoryName)}</div><p class="muted">เจ้าหน้าที่จะติดต่อกลับ ดูความคืบหน้าได้ที่แท็บ เรื่องที่แจ้ง</p></section>
          ${r.tips?.length ? `<section class="card"><h2>ระหว่างรอ ลองทำดังนี้</h2><ol>${r.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ol><p class="muted">คำแนะนำเบื้องต้นจากผู้ช่วย AI ถ้าไม่แน่ใจ ไม่ต้องทำ</p></section>` : ''}`;
      } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'ส่งแจ้งปัญหา'; }
    });
  }
}
home('devices', null, true);
