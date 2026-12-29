// หน้า e-form แจ้งปัญหาเครื่องสำหรับเจ้าหน้าที่ทั่วไป (เปิดจาก QR บนสติกเกอร์ ไม่ต้องเข้าระบบ)
//   report.html?t=<รหัสในสติกเกอร์>   กรอกแจ้งปัญหา
//   report.html?s=<รหัสติดตาม>       ดูสถานะเรื่องที่แจ้ง
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d) => (d ? new Date(d).toLocaleString('th-TH', { hour12: false, dateStyle: 'medium', timeStyle: 'short' }) : '-');
const params = new URLSearchParams(location.search);
const API = 'api/v1/public';
const SAVE = 'sats.reporter';
const load = () => { try { return JSON.parse(localStorage.getItem(SAVE) || '{}'); } catch { return {}; } };
const save = (v) => { try { localStorage.setItem(SAVE, JSON.stringify(v)); } catch { /* ไม่จำก็ใช้ได้ */ } };

async function call(path, body) {
  const res = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cctv3d' }, body: JSON.stringify(body) } : {});
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error?.message || 'ระบบขัดข้อง กรุณาลองใหม่ หรือโทรแจ้งผู้ดูแลระบบ');
  return j.data;
}
const fail = (msg) => { app.innerHTML = `<div class="card warnbox"><h2>เปิดแบบฟอร์มไม่ได้</h2><p>${esc(msg)}</p><p class="muted">ติดต่อผู้ดูแลระบบของหน่วยงานโดยตรง</p></div>`; };

const QUICK = [['เปิดเครื่องไม่ติด', 'HARDWARE'], ['ช้า / ค้างบ่อย', 'HARDWARE'], ['หน้าจอไม่แสดงผล', 'HARDWARE'], ['พิมพ์ไม่ออก / กระดาษติด', 'PRINTER'],
  ['อินเทอร์เน็ต/เครือข่ายใช้ไม่ได้', 'NETWORK'], ['เข้าโปรแกรมไม่ได้', 'SOFTWARE'], ['ลืมรหัสผ่าน / บัญชีถูกล็อก', 'ACCOUNT'], ['กล้องวงจรปิดไม่มีภาพ', 'CCTV']];

async function formPage(token) {
  let info;
  try { info = await call(`/qr/${encodeURIComponent(token)}`); } catch (e) { fail(e.message); return; }
  const eq = info.equipment, me = load();
  let cat = '';
  app.innerHTML = `
    <section class="card"><div class="muted">เครื่องที่จะแจ้งปัญหา</div><div class="eq-tag">${esc(eq.assetTag)}</div>
      <div>${esc(eq.equipmentName || eq.typeName || '')}</div><div class="muted">${esc([eq.locationName, eq.provinceName].filter(Boolean).join(' · '))}</div></section>
    ${info.openTickets.length ? `<section class="card warnbox"><b>เครื่องนี้มีผู้แจ้งไว้แล้ว ${info.openTickets.length} เรื่อง</b>
      ${info.openTickets.map((t) => `<div class="muted">${esc(t.ticketNo)} · ${esc(t.categoryName)} · ${esc(t.statusName)} · ${fmt(t.createdAt)}</div>`).join('')}
      <div class="muted">ถ้าเป็นปัญหาเดียวกัน ไม่ต้องแจ้งซ้ำ เจ้าหน้าที่กำลังดำเนินการ</div></section>` : ''}
    <form id="f" class="card" novalidate style="display:grid;gap:14px">
      <h2>อาการที่พบ</h2>
      <div class="chips" role="group" aria-label="อาการที่พบบ่อย">${QUICK.map(([t, c]) => `<button type="button" data-q="${esc(t)}" data-c="${c}" aria-pressed="false">${esc(t)}</button>`).join('')}</div>
      <label>รายละเอียด <span class="muted">เช่น เกิดตั้งแต่เมื่อไร มีข้อความแจ้งเตือนอะไร</span>
        <textarea id="sym" rows="4" maxlength="2000" required></textarea></label>
      <h2>ผู้แจ้ง</h2>
      <label>ชื่อ-นามสกุล *<input id="name" maxlength="150" autocomplete="name" required value="${esc(me.name || '')}"></label>
      <label>เบอร์ติดต่อกลับ / เบอร์ภายใน<input id="phone" maxlength="40" inputmode="tel" autocomplete="tel" value="${esc(me.phone || '')}"></label>
      <label>หน่วยงาน / ฝ่าย<input id="unit" maxlength="200" autocomplete="organization" value="${esc(me.unit || '')}"></label>
      <div class="hp" aria-hidden="true"><label>เว็บไซต์<input id="website" tabindex="-1" autocomplete="off"></label></div>
      <div id="err" class="err" role="alert"></div>
      <button type="submit" class="primary">ส่งแจ้งปัญหา</button>
    </form>`;
  const sym = document.getElementById('sym');
  app.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    app.querySelectorAll('[data-q]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    b.setAttribute('aria-pressed', String(on));
    cat = on ? b.dataset.c : '';
    if (on && !sym.value.includes(b.dataset.q)) sym.value = sym.value.trim() ? `${b.dataset.q} · ${sym.value.trim()}` : b.dataset.q;
    sym.focus();
  }));
  document.getElementById('f').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = document.getElementById('err'), btn = ev.submitter || app.querySelector('button.primary');
    const body = { symptom: sym.value.trim(), reporterName: document.getElementById('name').value.trim(), reporterPhone: document.getElementById('phone').value.trim(),
      reporterUnit: document.getElementById('unit').value.trim(), category: cat || undefined, website: document.getElementById('website').value };
    if (body.symptom.length < 3) { err.textContent = 'กรุณาอธิบายอาการอย่างน้อย 3 ตัวอักษร'; sym.focus(); return; }
    if (body.reporterName.length < 2) { err.textContent = 'กรุณากรอกชื่อผู้แจ้ง'; document.getElementById('name').focus(); return; }
    err.textContent = ''; btn.disabled = true; btn.textContent = 'กำลังส่ง…';
    try {
      const d = await call(`/qr/${encodeURIComponent(token)}/tickets`, body);
      save({ name: body.reporterName, phone: body.reporterPhone, unit: body.reporterUnit });
      const link = d.statusToken ? `report.html?s=${encodeURIComponent(d.statusToken)}` : '';
      app.innerHTML = `<section class="card okbox"><h2>✓ ส่งแจ้งปัญหาแล้ว</h2><div class="muted">เลขที่ใบแจ้ง</div><div class="no">${esc(d.ticketNo)}</div>
          <div>สถานะ: ${esc(d.statusName || 'รอรับเรื่อง')} · หมวด: ${esc(d.categoryName || '-')}</div>
          <p class="muted">เจ้าหน้าที่จะติดต่อกลับตามเบอร์ที่ให้ไว้ เก็บลิงก์ด้านล่างไว้ดูสถานะได้</p>
          ${link ? `<a href="${link}">ติดตามสถานะเรื่องนี้ ›</a>` : ''}</section>
        ${d.tips?.length ? `<section class="card"><h2>ระหว่างรอ ลองทำดังนี้</h2><ol>${d.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
          <p class="muted">คำแนะนำเบื้องต้นจากผู้ช่วย AI ถ้าไม่แน่ใจ ไม่ต้องทำ รอเจ้าหน้าที่ได้เลย</p></section>` : ''}`;
      if (link) history.replaceState(null, '', link);
    } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'ส่งแจ้งปัญหา'; }
  });
}

/** ขั้นตอนแบบง่ายสำหรับผู้แจ้ง: วงกลมเลขขั้น ✓ เมื่อเสร็จ ขั้นปัจจุบันเน้นสี */
function flowHtml(flow, fmtFn) {
  return `<ol class="sflow">${flow.map((x, i) => `<li class="${x.done ? 'done' : x.current ? 'cur' : ''}"><span class="dot">${x.done ? '✓' : i + 1}</span>
    <div><b>${esc(x.label)}</b>${x.at ? `<div class="muted">${fmtFn(x.at)}</div>` : ''}${x.note ? `<div class="snote">${esc(x.note)}</div>` : ''}</div></li>`).join('')}</ol>`;
}

async function statusPage(tok) {
  let d;
  try { d = await call(`/tickets/${encodeURIComponent(tok)}`); } catch (e) { fail(e.message); return; }
  const done = ['RESOLVED', 'CLOSED'].includes(d.status);
  app.innerHTML = `<section class="card ${done ? 'okbox' : ''}"><div class="muted">เลขที่ใบแจ้ง</div><div class="no">${esc(d.ticketNo)}</div>
      <h2>${esc(d.statusName)}</h2><div class="muted">${esc(d.assetTag || '')} ${esc(d.equipmentName || '')}${d.locationName ? ` · ${esc(d.locationName)}` : ''}</div>
      <div class="muted">แจ้งเมื่อ ${fmt(d.createdAt)} · หมวด ${esc(d.categoryName)}</div>
      ${d.resolution ? `<p><b>วิธีแก้ไข:</b> ${esc(d.resolution)}</p>` : ''}</section>
    ${d.flow?.length ? `<section class="card"><h2>ขั้นตอน</h2>${flowHtml(d.flow, fmt)}</section>` : ''}
    ${d.timeline.length ? `<details class="card"><summary>รายละเอียดการดำเนินงาน (${d.timeline.length})</summary><ul class="tl">${d.timeline.map((x) => `<li><div>${esc(x.note)}</div><div class="muted">${fmt(x.at)}</div></li>`).join('')}</ul></details>` : ''}
    ${!done && d.tips?.length ? `<section class="card"><h2>ระหว่างรอ ลองทำดังนี้</h2><ol>${d.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></section>` : ''}
    <button type="button" id="rf">รีเฟรชสถานะ</button>`;
  document.getElementById('rf').addEventListener('click', () => statusPage(tok));
}

const t = params.get('t'), s = params.get('s');
if (t) formPage(t);
else if (s) statusPage(s);
else fail('ลิงก์ไม่ครบ กรุณาสแกน QR บนสติกเกอร์ที่ติดเครื่องอีกครั้ง');
