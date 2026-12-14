// พิมพ์ผัง 2D ฉบับปรับปรุง: ภาพผังที่อัปโหลด + ตำแหน่งอุปกรณ์ตามทะเบียนปัจจุบัน (หลังอนุมัติคำขอเปลี่ยนแปลง)
// เปิดจากปุ่ม "พิมพ์ผัง" ในหน้าผัง 3 มิติ: print.html?site=<id>
import { typeColorCss, TYPE_LABEL } from './type-colors.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const thDate = (d) => new Date(d).toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'short', hour12: false });
const OP_TH = { ONLINE: 'ออนไลน์', OFFLINE: 'ออฟไลน์', WARNING: 'คำเตือน', ERROR: 'ขัดข้อง', MAINTENANCE: 'ซ่อมบำรุง', UNKNOWN: 'ไม่ทราบ' };
const CHG_TH = { MOVE: 'ย้ายตำแหน่ง', REPLACE: 'เปลี่ยนเครื่อง', ADD: 'ติดตั้งเพิ่ม', REMOVE: 'ถอดออก' };
const AFTER_TH = { IN_STOCK: 'เก็บเข้าคลัง', IN_MAINTENANCE: 'ส่งซ่อม', RETIRED: 'ปลดระวาง' };
const RECENT_DAYS = 90;   // เน้นจุดที่ปรับปรุงภายในช่วงนี้

async function get(path) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { 'X-Requested-With': 'cctv3d' } });
  if (res.status === 401) throw new Error('กรุณาเข้าสู่ระบบในหน้าหลักก่อน แล้วเปิดหน้านี้ใหม่');
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || `HTTP ${res.status}`);
  return res.json();
}

const siteId = Number(new URLSearchParams(location.search).get('site'));
let D = null;

async function load() {
  if (!Number.isInteger(siteId)) throw new Error('ไม่ได้ระบุอาคาร');
  const [site, points, me, approved, pending] = await Promise.all([
    get(`api/sites/${siteId}`), get(`api/sites/${siteId}/asset-points`), get('api/auth/me'),
    get(`api/v1/change-requests?siteId=${siteId}&status=APPROVED&limit=200`).then((r) => r.data).catch(() => []),
    get(`api/v1/change-requests?siteId=${siteId}&status=PENDING&limit=200`).then((r) => r.data).catch(() => []),
  ]);
  D = { site, points, me, approved, pending };
  const floors = [...site.register.floors].sort((a, b) => a.floor - b.floor);
  $('selFloor').innerHTML = '<option value="all">ทุกชั้น</option>' + floors.map((f) => `<option value="${f.floor}">ชั้น ${f.floor}</option>`).join('');
  document.title = `ผัง ${site.site.code} · ${site.site.name}`;
  render();
}

function header(title) {
  const s = D.site.site;
  return `<div class="hdr"><img src="img/treasury-logo.png" alt="">
    <div class="t"><h1>${esc(title)}</h1><div class="sub">กรมธนารักษ์ · ${esc(s.province_name)} · ${esc(s.code)} ${esc(s.name)}</div></div>
    <div class="meta">ฉบับปรับปรุงตามทะเบียน ณ ${thDate(new Date())}<br>ทะเบียน CCTV เวอร์ชัน ${D.site.version} · ผู้พิมพ์ ${esc(D.me.display_name || D.me.username)}</div></div>`;
}

/** ช่วงที่จะมีการปรับ: คำขอที่อนุมัติล่าสุด เลขลำดับใช้อ้างอิงบนผังกับตารางบันทึก */
function recentChanges() {
  const since = Date.now() - RECENT_DAYS * 86400000;
  return D.approved.filter((c) => new Date(c.reviewedAt).getTime() >= since).sort((a, b) => new Date(a.reviewedAt) - new Date(b.reviewedAt));
}
function changedAt(floor) {
  // ตำแหน่งปัจจุบันของรายการที่ถูกปรับ (MOVE/ADD = ตำแหน่งใหม่ · REPLACE = จุดเดิม)
  const out = [];
  recentChanges().forEach((c, i) => {
    const p = c.payload || {};
    let pos = null;
    if ((c.changeType === 'MOVE' || c.changeType === 'ADD') && p.posFloor === floor) pos = [p.posX, p.posY];
    if (c.changeType === 'REPLACE' && c.before?.posFloor === floor) pos = [c.before.posX, c.before.posY];
    if (c.changeType === 'REMOVE' && c.before?.posFloor === floor) pos = [c.before.posX, c.before.posY];
    if (pos) out.push({ n: i + 1, c, x: Number(pos[0]), y: Number(pos[1]) });
  });
  return out;
}

function planSvg(f, pts, cams, racks, changes, pending) {
  const W = f.width_m, H = f.depth_m;
  const r = Math.max(W, H) / 150;
  const fs = r * 2.2;
  const parts = [];
  for (const rk of racks) {
    parts.push(`<rect x="${rk.x_m - r * 1.3}" y="${rk.y_m - r * 1.3}" width="${r * 2.6}" height="${r * 2.6}" fill="#374151" stroke="#000" stroke-width="${r / 5}"/>
      <text x="${rk.x_m + r * 1.8}" y="${rk.y_m + fs / 3}" font-size="${fs}" fill="#111">${esc(rk.name || rk.rack_id)}</text>`);
  }
  for (const c of cams) {
    parts.push(`<polygon points="${c.x_m},${c.y_m - r * 1.4} ${c.x_m + r * 1.2},${c.y_m + r} ${c.x_m - r * 1.2},${c.y_m + r}" fill="#dc2626" stroke="#000" stroke-width="${r / 6}"/>`);
  }
  for (const p of pts) {
    const n = p.items.length;
    const cols = Math.ceil(Math.sqrt(n));
    const gap = r * 2.3;
    p.items.forEach((it, k) => {
      const cx = p.x + ((k % cols) - (cols - 1) / 2) * gap;
      const cy = p.y + (Math.floor(k / cols) - (Math.ceil(n / cols) - 1) / 2) * gap;
      const down = it.operational === 'OFFLINE' || it.operational === 'ERROR' || it.downSince;
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${typeColorCss(it.typeCode)}" stroke="${down ? '#dc2626' : '#111'}" stroke-width="${down ? r / 2.5 : r / 6}"/>`);
    });
    if (p.pointCode) {
      const top = p.y - (Math.ceil(n / cols) / 2) * gap - r * 0.6;
      parts.push(`<text x="${p.x}" y="${top}" font-size="${fs}" font-weight="700" text-anchor="middle" fill="#1e3a8a" stroke="#fff" stroke-width="${fs / 6}" paint-order="stroke">${esc(p.pointCode)}</text>`);
    }
  }
  for (const ch of changes) {
    const removed = ch.c.changeType === 'REMOVE';
    parts.push(`<circle cx="${ch.x}" cy="${ch.y}" r="${r * 3.2}" fill="none" stroke="${removed ? '#6b7280' : '#16a34a'}" stroke-width="${r / 3}" ${removed ? `stroke-dasharray="${r} ${r / 1.5}"` : ''}/>
      <circle cx="${ch.x + r * 3.2}" cy="${ch.y - r * 3.2}" r="${r * 1.3}" fill="${removed ? '#6b7280' : '#16a34a'}"/>
      <text x="${ch.x + r * 3.2}" y="${ch.y - r * 3.2 + fs / 3}" font-size="${fs * 0.9}" text-anchor="middle" fill="#fff" font-weight="700">${ch.n}</text>`);
  }
  for (const c of pending) {
    parts.push(`<circle cx="${c.x}" cy="${c.y}" r="${r * 3.6}" fill="none" stroke="#f59e0b" stroke-width="${r / 3}" stroke-dasharray="${r * 0.8} ${r * 0.6}"/>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
}

function floorPages(f, opts) {
  const plan = D.site.plans.find((p) => p.floor === f.floor);
  const pts = D.points.filter((p) => p.floor === f.floor);
  const reg = D.site.register;
  const cams = opts.cams ? (reg.cameras || []).filter((c) => c.floor === f.floor && Number.isFinite(c.x_m)) : [];
  const racks = opts.cams ? (reg.racks || []).filter((r) => r.floor === f.floor && Number.isFinite(r.x_m)) : [];
  const changes = changedAt(f.floor);
  const pending = D.pending.map((c) => {
    const p = c.payload || {};
    if ((c.changeType === 'MOVE' || c.changeType === 'ADD') && p.posFloor === f.floor) return { x: p.posX, y: p.posY };
    if (c.equipment?.posFloor === f.floor) return { x: c.equipment.posX, y: c.equipment.posY };
    return null;
  }).filter(Boolean);
  // ขนาดผังให้พอดีหน้า A4 แนวนอน (เหลือที่หัวกระดาษและคำอธิบายสัญลักษณ์)
  const maxW = 277, maxH = 148;
  const w = Math.min(maxW, (maxH * f.width_m) / f.depth_m);
  const h = (w * f.depth_m) / f.width_m;
  const types = {};
  for (const p of pts) for (const i of p.items) types[i.typeCode] = (types[i.typeCode] || 0) + 1;
  const nItems = pts.reduce((a, p) => a + p.items.length, 0);
  const pages = [`<section class="page">${header(`ผังตำแหน่งอุปกรณ์ ชั้น ${f.floor}${f.name ? ` · ${f.name}` : ''}`)}
    <div class="plan" style="width:${w}mm;height:${h}mm">
      ${plan ? `<img src="api/sites/${siteId}/plans/${f.floor}?v=${plan.id}" alt="ผังชั้น ${f.floor}">` : '<div class="noplan">ยังไม่ได้อัปโหลดผังชั้นนี้</div>'}
      ${planSvg(f, pts, cams, racks, changes, pending)}
    </div>
    <div class="legend">${Object.entries(types).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span><i style="background:${typeColorCss(t)}"></i>${esc(TYPE_LABEL[t] || t)} ${n}</span>`).join('')}
      ${cams.length ? `<span><i class="tri" style="background:#dc2626"></i>กล้อง CCTV ${cams.length}</span>` : ''}
      ${racks.length ? `<span><i class="sq" style="background:#374151"></i>ตู้ Rack ${racks.length}</span>` : ''}
      <span><i style="background:#fff;border:2px solid #dc2626"></i>ออฟไลน์</span>
      ${changes.length ? `<span><i style="background:#16a34a"></i>ปรับปรุงภายใน ${RECENT_DAYS} วัน (เลขอ้างอิงบันทึกการเปลี่ยนแปลง)</span>` : ''}
      ${pending.length ? `<span><i style="background:#fff;border:2px dashed #f59e0b"></i>รออนุมัติ ${pending.length} (ยังไม่ปรับในผัง)</span>` : ''}
      <span>· ครุภัณฑ์ ${nItems} รายการ ${pts.length} จุด · ขนาดผัง ${f.width_m}×${f.depth_m} ม.</span></div>
    <div class="foot"><span>ตำแหน่งอ้างอิงทะเบียนครุภัณฑ์ (ระบบทะเบียนครุภัณฑ์ กรมธนารักษ์)</span><span>ชั้น ${f.floor}</span></div></section>`];
  if (opts.table && pts.length) {
    const rows = pts.flatMap((p) => p.items.map((i, k) => `<tr>${k === 0 ? `<td rowspan="${p.items.length}">${esc(p.pointCode || '–')}<div>(${p.x}, ${p.y})</div></td>` : ''}
      <td>${esc(i.assetTag)}</td><td><span class="sw" style="background:${typeColorCss(i.typeCode)}"></span>${esc(i.typeName)}</td><td>${esc(i.name)}</td>${opts.ip ? `<td>${esc(i.ip || '–')}</td>` : ''}
      <td class="${i.operational === 'OFFLINE' || i.operational === 'ERROR' ? 'off' : ''}">${esc(OP_TH[i.operational] || i.operational)}</td></tr>`));
    const per = 34;
    for (let i = 0; i < rows.length; i += per) {
      pages.push(`<section class="page">${header(`รายการอุปกรณ์ ชั้น ${f.floor}${rows.length > per ? ` (${i / per + 1}/${Math.ceil(rows.length / per)})` : ''}`)}
        <table><tr><th>จุด (x, y ม.)</th><th>รหัสครุภัณฑ์</th><th>ประเภท</th><th>ชื่ออุปกรณ์</th>${opts.ip ? '<th>IP</th>' : ''}<th>สถานะ</th></tr>${rows.slice(i, i + per).join('')}</table>
        <div class="foot"><span></span><span>ชั้น ${f.floor}</span></div></section>`);
    }
  }
  return pages.join('');
}

function changeLogPage() {
  const list = recentChanges();
  if (!list.length) return '';
  const desc = (c) => {
    const p = c.payload || {}, b = c.before || {};
    const pos = (f, x, y, code) => `ชั้น ${f} (${x}, ${y})${code ? ` จุด ${esc(code)}` : ''}`;
    if (c.changeType === 'MOVE') return `${esc(b.assetTag)}: ${b.posFloor != null ? pos(b.posFloor, b.posX, b.posY, b.pointCode) : '–'} → ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
    if (c.changeType === 'ADD') return `${esc(p.equipment?.assetTag)} ${esc(p.equipment?.equipmentName)} · ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
    if (c.changeType === 'REPLACE') return `${esc(b.assetTag)} → ${esc(p.newEquipment?.assetTag)} ${esc(p.newEquipment?.equipmentName)} · เครื่องเดิม${AFTER_TH[p.oldStatus] || ''}`;
    return `${esc(b.assetTag)} · ${AFTER_TH[p.targetStatus] || ''}`;
  };
  return `<section class="page">${header('บันทึกการเปลี่ยนแปลงอุปกรณ์ที่อนุมัติแล้ว')}
    <p>รายการปรับปรุงภายใน ${RECENT_DAYS} วัน ตามคำขอจากผู้ปฏิบัติงานที่ Central Admin อนุมัติ (เลขลำดับตรงกับเครื่องหมายสีเขียวบนผัง)</p>
    <table><tr><th>#</th><th>เลขที่คำขอ</th><th>ประเภท</th><th>รายละเอียด</th><th>เหตุผล</th><th>ผู้แจ้ง</th><th>ผู้อนุมัติ / วันที่</th></tr>
    ${list.map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.requestNo)}</td><td>${CHG_TH[c.changeType]}</td><td>${desc(c)}</td><td>${esc(c.note)}</td>
      <td>${esc(c.requestedByName)}<div>${thDate(c.requestedAt)}</div></td><td>${esc(c.reviewedByName)}<div>${thDate(c.reviewedAt)}</div></td></tr>`).join('')}</table>
    <div class="sign"><div>ผู้จัดทำ<br>(......................................)</div><div>ผู้ตรวจสอบ<br>(......................................)</div><div>Central Admin ผู้อนุมัติ<br>(......................................)</div></div></section>`;
}

/** ผังที่สร้างจาก PDF เป็นเส้นสีขาวบนพื้นโปร่งใส (ไว้แสดงบนพิมพ์เขียว) → กลับเป็นเส้นสีเข้มเมื่อพิมพ์บนกระดาษขาว */
function fixLightPlan(img) {
  const run = () => {
    try {
      const w = 200, h = Math.max(1, Math.round((200 * img.naturalHeight) / img.naturalWidth));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h);
      const d = g.getImageData(0, 0, w, h).data;
      let clear = 0, solid = 0, lum = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 30) { clear++; continue; }
        solid++; lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      if (solid && clear / (clear + solid) > 0.3 && lum / solid > 170) img.classList.add('inv');
    } catch { /* ภาพจากต้นทางอื่น อ่านพิกเซลไม่ได้ */ }
  };
  if (img.complete && img.naturalWidth) run(); else img.addEventListener('load', run, { once: true });
}

function render() {
  const opts = { cams: $('chkCams').checked, table: $('chkTable').checked, log: $('chkLog').checked, ip: $('chkIp').checked };
  const sel = $('selFloor').value;
  // ทุกชั้น: ข้ามชั้นที่ไม่มีทั้งผังและอุปกรณ์ (เช่น อาคารศูนย์ราชการที่สำนักงานอยู่เฉพาะชั้น 4)
  const used = (f) => D.site.plans.some((p) => p.floor === f.floor) || D.points.some((p) => p.floor === f.floor)
    || (D.site.register.cameras || []).some((c) => c.floor === f.floor);
  const floors = [...D.site.register.floors].sort((a, b) => a.floor - b.floor).filter((f) => (sel === 'all' ? used(f) : String(f.floor) === sel));
  $('doc').innerHTML = floors.map((f) => floorPages(f, opts)).join('') + (opts.log ? changeLogPage() : '');
  $('doc').querySelectorAll('.plan img').forEach(fixLightPlan);
}

['selFloor', 'chkCams', 'chkTable', 'chkLog', 'chkIp'].forEach((id) => $(id).addEventListener('change', () => D && render()));
$('btnPrint').addEventListener('click', async () => {
  // รอภาพผังโหลดครบก่อนเปิดหน้าต่างพิมพ์
  await Promise.all([...document.images].map((im) => (im.complete ? null : new Promise((r) => { im.onload = im.onerror = r; }))));
  window.print();
});
load().catch((e) => { $('doc').innerHTML = `<p class="loading">${esc(e.message)}</p>`; });
