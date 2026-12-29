// Enterprise Asset & Infrastructure Management — หน้าเว็บโมดูลทะเบียนสินทรัพย์ (Phase 1)
// ตาม UI Wireframe ในเอกสาร BRD v1.0 Part E: Dashboard / Equipment List / Detail / Register-Edit / Lifecycle Transition
// เส้นทาง: #/  #/equipment?…  #/equipment/new  #/equipment/<id>  #/equipment/<id>/edit  #/locations  #/reference  #/audit

const LC_TH = { PLANNED: 'วางแผน', ORDERED: 'สั่งซื้อแล้ว', RECEIVED: 'รับมอบแล้ว', IN_STOCK: 'อยู่ในคลัง', DEPLOYED: 'ติดตั้งใช้งาน',
  IN_MAINTENANCE: 'ซ่อมบำรุง', TRANSFERRED: 'โอนย้าย', RETIRED: 'ปลดระวาง', DISPOSED: 'จำหน่ายแล้ว' };
const OP_TH = { UNKNOWN: 'ไม่ทราบ', ONLINE: 'ออนไลน์', OFFLINE: 'ออฟไลน์', WARNING: 'คำเตือน', ERROR: 'ขัดข้อง', MAINTENANCE: 'ปิดซ่อมบำรุง' };
const CR_TH = { LOW: 'ต่ำ', MEDIUM: 'ปานกลาง', HIGH: 'สูง', CRITICAL: 'วิกฤต' };
const CAT_TH = { IT_NETWORK: 'IT & Network', SECURITY: 'Security', POWER: 'Electrical & Power', FACILITY: 'Facility & Building', IOT: 'IoT & Other', OTHER: 'อื่น ๆ' };
const LT_TH = { SITE: 'ไซต์', BUILDING: 'อาคาร', FLOOR: 'ชั้น', ROOM: 'โซน / ห้อง', OTHER: 'อื่น ๆ' };
const ACTION_TH = { AI_SUGGEST: 'AI เสนอ', AI_APPLY: 'ยืนยันผลจาก AI', CREATE: 'สร้าง', UPDATE: 'แก้ไข', DELETE: 'ลบ', STATUS_CHANGE: 'เปลี่ยนสถานะ', TRANSFER: 'โอนย้าย', IMPORT: 'นำเข้า', EXPORT: 'ส่งออก',
  login: 'เข้าสู่ระบบ', logout: 'ออกจากระบบ', login_failed: 'รหัสผ่านผิด', mfa_failed: 'รหัส MFA ผิด', login_locked: 'บัญชีถูกล็อก', mfa_enrolled: 'ตั้ง MFA',
  mfa_recovery_used: 'ใช้รหัสสำรอง MFA', password_changed: 'เปลี่ยนรหัสผ่าน', user_created: 'สร้างผู้ใช้', user_updated: 'แก้ไขผู้ใช้',
  register_exported: 'ส่งออกทะเบียนไซต์', REVIEW_LOG: 'ทบทวน Log', REVIEW_ACCESS: 'ทบทวนสิทธิ์', system_started: 'ระบบเริ่มทำงาน (deploy)' };

import { typeColorCss } from './type-colors.js';
import { refresh as hintRefresh } from './hints.js';

let H; // helper จาก app.js: { esc, showDialog, onDialogClose, me, provinces, show }
const st = { meta: null, ref: null, lastList: '#/equipment' };
const $ = (id) => document.getElementById(id);
const esc = (s) => H.esc(s);
const escIp = (t) => esc(t).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => `<span class="ipv">${m}</span>`);
const ipv = (ip, empty = '–') => (ip ? `<span class="ipv">${esc(ip)}</span>` : empty);
const perm = (p) => (H.me().perms || []).includes(p);
const fmtDT = (d) => (d ? new Date(d).toLocaleString('th-TH', { hour12: false, dateStyle: 'medium', timeStyle: 'short' }) : '–');
const fmtD = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('th-TH', { dateStyle: 'medium' }) : '–');
const money = (n, c) => (n === null || n === undefined ? '–' : `${Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2 })} ${esc(c || '')}`);
const badge = (kind, v) => `<span class="badge ${kind}-${esc(v)}">${esc((kind === 'lc' ? LC_TH : kind === 'op' ? OP_TH : CR_TH)[v] || v)}</span>`;
const opt = (list, sel, labels = {}, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '')
  + list.map((v) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(labels[v] ? `${labels[v]} (${v})` : v)}</option>`).join('');

// ------------------------------------------------------------------ API v1
async function api(path, { method = 'GET', body, form } = {}) {
  const opt2 = { method, headers: { 'X-Requested-With': 'cctv3d' }, credentials: 'same-origin' };
  if (form) opt2.body = form;
  else if (body !== undefined) { opt2.headers['Content-Type'] = 'application/json'; opt2.body = JSON.stringify(body); }
  const res = await fetch(`api/v1${path}`, opt2);
  const j = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
  if (res.status === 401) H.onUnauthorized();
  if (!res.ok) {
    throw Object.assign(new Error(j?.error?.message || `HTTP ${res.status}`), { status: res.status, code: j?.error?.code, details: j?.error?.details });
  }
  return j;
}

async function loadMeta() {
  if (!st.meta) st.meta = (await api('/meta')).data;
  return st.meta;
}
async function loadRef(force = false) {
  if (st.ref && !force) return st.ref;
  const [types, mfrs, orgs, locs] = await Promise.all(['/equipment-types', '/manufacturers', '/org-units', '/locations'].map((p) => api(p).then((r) => r.data)));
  st.ref = { types, mfrs, orgs, locs };
  return st.ref;
}
/** สถานที่เรียงแบบต้นไม้ พร้อมความลึก */
function locTree(locs) {
  const kids = new Map();
  for (const l of locs) {
    const k = locs.some((x) => x.locationId === l.parentLocationId) ? l.parentLocationId : null;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(l);
  }
  const out = [];
  const walk = (k, d) => { for (const l of (kids.get(k) || []).sort((a, b) => a.locationCode.localeCompare(b.locationCode))) { out.push({ ...l, depth: d }); if (d < 20) walk(l.locationId, d + 1); } };
  walk(null, 0);
  return out;
}
const locOptions = (locs, sel, blank = '— ไม่ระบุ —', { activeOnly = true, exclude } = {}) => `<option value="">${esc(blank)}</option>`
  + locTree(locs).filter((l) => (!activeOnly || l.isActive || l.locationId === sel) && l.locationId !== exclude)
    .map((l) => `<option value="${l.locationId}" ${l.locationId === sel ? 'selected' : ''}>${'  '.repeat(l.depth)}${esc(l.locationCode)} · ${esc(l.locationName)}</option>`).join('');
/** สถานที่แบ่งเป็น จังหวัด › อาคาร › โซน สำหรับตัวกรอง */
function locLevels(locs) {
  const byId = new Map(locs.map((l) => [l.locationId, l]));
  const up = (l, f) => { for (let x = l, i = 0; x && i < 20; x = byId.get(x.parentLocationId), i++) if (f(x)) return x; return null; };
  const provinces = [...new Map(locs.filter((l) => l.provinceId).map((l) => [l.provinceId, l.provinceName])).entries()]
    .sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'th'));
  let buildings = locs.filter((l) => l.locationType === 'BUILDING');
  // จังหวัดที่ไม่มีระดับอาคาร: ใช้สถานที่ระดับบนสุดแทน
  const withB = new Set(buildings.map((b) => b.provinceId));
  buildings = buildings.concat(locs.filter((l) => !l.parentLocationId && !withB.has(l.provinceId)));
  const zones = locs.filter((l) => l.locationType === 'ROOM').map((z) => ({ ...z, buildingId: up(z, (x) => buildings.includes(x))?.locationId }));
  const short = (b) => b.locationCode.replace(/-B\d+$/, '');
  return { provinces, buildings, zones, short, byId };
}
const refOptions = (list, idKey, label, sel, blank = '— ไม่ระบุ —') => `<option value="">${esc(blank)}</option>`
  + list.filter((x) => x.isActive !== false || x[idKey] === sel).map((x) => `<option value="${x[idKey]}" ${x[idKey] === sel ? 'selected' : ''}>${esc(label(x))}</option>`).join('');

function main(html) { $('assetMain').innerHTML = html; $('assetMain').scrollTop = 0; hintRefresh(); }
function setNav(key) {
  document.querySelectorAll('#sideNav [data-nav]').forEach((a) => a.classList.toggle('sel', a.dataset.nav === key));
}
function flash(msg, cls = 'ok') {
  const el = $('assetFlash');
  el.className = `alert ${cls}`;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { el.hidden = true; }, cls === 'bad' ? 8000 : 4000);
}
function errorBox(e) {
  const list = Array.isArray(e.details) && e.details.some((d) => d.message)
    ? `<ul>${e.details.filter((d) => d.message).map((d) => `<li>${esc(d.message)}</li>`).join('')}</ul>` : '';
  return `<div class="alert bad"><b>${esc(e.message)}</b>${e.code ? ` <span class="note">[${esc(e.code)}]</span>` : ''}${list}</div>`;
}
function parseHashQuery(h) {
  const i = h.indexOf('?');
  return new URLSearchParams(i >= 0 ? h.slice(i + 1) : '');
}

// ------------------------------------------------------------------ Dashboard (Screen 1)
async function dashboard() {
  setNav('dash');
  const [d, alerts, inv, swx, hz] = await Promise.all([api('/dashboard').then((r) => r.data), H.api('/alerts').catch(() => []),
    moduleOff('inv') ? null : api('/inventory/summary').then((r) => r.data).catch(() => null), api('/software/expiry?limit=10').then((r) => r.data).catch(() => null),
    isCentral() ? api('/health/summary').then((r) => r.data).catch(() => null) : null]);
  const k = d.kpi;
  const card = (label, v, href, cls = '') => `<a class="kpi ${cls}" href="${href}"><span class="k">${label}</span><span class="v">${typeof v === 'number' ? v.toLocaleString('th-TH') : v ?? '–'}</span></a>`;
  const bars = (obj, labels, order) => {
    const keys = (order || Object.keys(obj)).filter((x) => obj[x]);
    const max = Math.max(1, ...keys.map((x) => obj[x]));
    return keys.length ? keys.map((x) => `<div class="bar"><span class="bl">${esc(labels[x] || x)}</span><span class="bt"><i style="width:${(obj[x] / max) * 100}%"></i></span><span class="bn">${obj[x]}</span></div>`).join('')
      : '<div class="note">ยังไม่มีข้อมูล</div>';
  };
  main(`
    <div class="page-h"><h1>ภาพรวมครุภัณฑ์</h1>${perm('equipment.write') ? '<a class="btnlink primary" href="#/equipment/new">+ ลงทะเบียนครุภัณฑ์</a>' : ''}</div>
    <div class="kpis">
      ${card('อุปกรณ์ทั้งหมด', k.totalAssets, '#/equipment')}
      ${card('ติดตั้งใช้งาน', k.deployed, '#/equipment?lifecycleStatus=DEPLOYED', 'ok')}
      ${card('อยู่ระหว่างซ่อมบำรุง', k.inMaintenance, '#/equipment?lifecycleStatus=IN_MAINTENANCE', 'info')}
      ${card('ประกันหมดใน 90 วัน', k.warrantyExpiring90d, '#/equipment?warrantyExpiringDays=90', 'warn')}
      ${card('ออฟไลน์ / แจ้งเตือน', k.offlineAlert, '#/equipment?alert=true', 'bad')}
    </div>
    <div class="kpis small">
      <div class="kpi" title="สัดส่วนอุปกรณ์ที่ระบบตรวจสถานะออนไลน์ได้ (มี IP และอยู่ในไซต์ที่มี Gateway)"><span class="k">ตรวจสถานะได้</span><span class="v">${k.monitoringCoverage === null ? '–' : `${k.monitoringCoverage}%`}</span></div>
      <div class="kpi" title="สัดส่วนครุภัณฑ์ที่กรอกข้อมูลสำคัญครบ (ประเภท สถานที่ เจ้าของ Serial ฯลฯ)"><span class="k">ข้อมูลครบถ้วน</span><span class="v">${k.dataCompleteness === null ? '–' : `${k.dataCompleteness}%`}</span></div>
      <div class="kpi"><span class="k">ประกันหมดแล้ว (ยังใช้งาน)</span><span class="v">${k.warrantyExpired}</span></div>
      ${inv ? `<a class="kpi ${inv.pendingApproval ? 'warn' : ''}" href="#/inventory/docs?status=SUBMITTED"><span class="k">ใบเบิกรออนุมัติ</span><span class="v">${inv.pendingApproval}</span></a>
      <a class="kpi ${inv.lowStock ? 'bad' : ''}" href="#/inventory?lowStock=true"><span class="k">อะไหล่ใกล้หมด</span><span class="v">${inv.lowStock}</span></a>
      <a class="kpi ${inv.overdue ? 'bad' : ''}" href="#/inventory/docs?overdue=true"><span class="k">ยืมเกินกำหนดคืน</span><span class="v">${inv.overdue}</span></a>` : ''}
    </div>
    ${hz ? `<h2 class="sec">⚠ ตรวจปัญหาล่วงหน้า <a class="note" href="#/issues">ดูทั้งหมด ›</a></h2><div class="kpis small">
      ${hz.checks.filter((c) => c.count && c.severity !== 'info').map((c) => card(esc(c.title), c.count, `#/issues#${c.code}`, c.severity === 'critical' ? 'bad' : 'warn')).join('')
        || '<div class="kpi ok"><span class="k">ไม่พบปัญหาระดับวิกฤตหรือเตือน</span><span class="v">✓</span></div>'}</div>` : ''}
    ${swx ? `<h2 class="sec">License ซอฟต์แวร์ใกล้หมดอายุ</h2>
    <div class="kpis small">
      ${card('หมดอายุแล้ว', swx.expired, '#/software?expiry=expired', swx.expired ? 'bad' : '')}
      ${card('หมดใน 30 วัน', swx.d30, '#/software?expiry=30', swx.d30 ? 'bad' : '')}
      ${card('หมดใน 31–60 วัน', swx.d60, '#/software?expiry=60', swx.d60 ? 'warn' : '')}
      ${card('หมดใน 61–90 วัน', swx.d90, '#/software?expiry=90', swx.d90 ? 'warn' : '')}
      ${card('ยังไม่ระบุวันหมดอายุ', swx.noDate, '#/software')}
    </div>
    ${swx.soonest.length ? `<section class="box alertbox"><h2>🔔 License ที่หมดอายุแล้วหรือจะหมดใน 90 วัน</h2>
      <div class="tblwrap"><table class="grid"><tr><th>วันหมดอายุ</th><th>ซอฟต์แวร์</th><th>เครื่อง</th><th>หน่วยงาน</th><th>จังหวัด / อาคาร</th></tr>
      ${swx.soonest.map((x) => `<tr><td>${swExpiry(x.expiresOn)}</td><td>${esc(x.vendor)} ${esc(x.productName)}</td>
        <td>${x.equipmentId ? `<a href="#/equipment/${esc(x.equipmentId)}">${esc(x.assetTag)}</a>` : `<span class="mono">${esc(x.stickerNo || '–')}</span>`}</td>
        <td>${esc(x.orgUnitName)}</td><td>${esc(x.provinceName || '–')}<div class="note">${esc(x.siteCode || '')}</div></td></tr>`).join('')}</table></div>
      ${swx.expired + swx.d30 + swx.d60 + swx.d90 > swx.soonest.length ? `<p class="note"><a href="#/software?expiring=90">ดูทั้งหมด ${swx.expired + swx.d30 + swx.d60 + swx.d90} รายการ ›</a></p>` : ''}</section>`
    : `<p class="note">ไม่มี License ที่หมดอายุหรือจะหมดใน 90 วัน${swx.nextExpiry ? ` · หมดอายุถัดไป ${fmtD(swx.nextExpiry)}` : ''}</p>`}` : ''}
    <div class="cols">
      <section class="box"><h2>ตาม Life cycle</h2>${bars(d.byLifecycle, LC_TH, st.meta.lifecycle)}</section>
      <section class="box"><h2>ตามกลุ่มอุปกรณ์</h2>${bars(d.byCategory, CAT_TH, st.meta.categories)}</section>
      <section class="box"><h2>สถานะการทำงาน</h2>${bars(d.byOperational, OP_TH, st.meta.operational)}</section>
    </div>
    ${alerts.length ? `<section class="box alertbox"><h2>🔔 แจ้งเตือนจากผัง CCTV (${alerts.length})</h2>
      ${alerts.slice(0, 8).map((a) => `<div class="alert ${a.level === 'medium' ? 'warn' : 'bad'}"><a href="#/site/${a.siteId}"><b>${esc(a.siteCode)}</b></a> · ${esc(a.title)}
        <span class="note">ตั้งแต่ ${fmtDT(a.since)} · ${escIp(a.detail)}</span></div>`).join('')}
      ${alerts.length > 8 ? `<div class="note">และอีก ${alerts.length - 8} รายการ</div>` : ''}</section>` : ''}
    <section class="box"><h2>การเปลี่ยนสถานะล่าสุด</h2>
      ${d.recentChanges.length ? `<div class="tblwrap"><table class="grid"><tr><th>เวลา</th><th>อุปกรณ์</th><th>มิติ</th><th>สถานะ</th><th>โดย</th><th>เหตุผล</th></tr>
      ${d.recentChanges.map((r) => `<tr><td>${fmtDT(r.changedAt)}</td><td><a href="#/equipment/${r.equipmentId}">${esc(r.assetTag)}</a> <span class="note">${esc(r.equipmentName)}</span></td>
        <td>${r.domain === 'LIFECYCLE' ? 'Life cycle' : 'สถานะทำงาน'}</td>
        <td>${r.oldStatus ? `${badge(r.domain === 'LIFECYCLE' ? 'lc' : 'op', r.oldStatus)} → ` : ''}${badge(r.domain === 'LIFECYCLE' ? 'lc' : 'op', r.newStatus)}</td>
        <td>${esc(r.changedBy || (r.source === 'AUTOMATED' ? 'อัตโนมัติ' : '–'))}</td><td class="note">${esc(r.reason)}</td></tr>`).join('')}</table></div>`
    : '<div class="empty">ยังไม่มีอุปกรณ์ในทะเบียน</div>'}
    </section>`);
}

// ------------------------------------------------------------------ Equipment List (Screen 2)
const LIST_FILTERS = ['q', 'equipmentType', 'provinceId', 'buildingId', 'zoneId', 'locationId', 'lifecycleStatus', 'operationalStatus', 'criticality', 'ownerOrgUnitId', 'warrantyExpiringDays', 'alert', 'includeDisposed', 'sort', 'page'];
async function equipmentList(h) {
  setNav('eq');
  st.lastList = h;
  const qs = parseHashQuery(h);
  const params = new URLSearchParams();
  for (const k of LIST_FILTERS) if (qs.get(k)) params.set(k, qs.get(k));
  const [ref, res] = await Promise.all([loadRef(), api(`/equipment?pageSize=50&${params}`)]);
  const pg = res.meta.pagination;
  const sort = qs.get('sort') || '-updatedAt';
  const th = (key, label) => {
    const cur = sort.replace(/^-/, '') === key;
    const next = cur && !sort.startsWith('-') ? `-${key}` : key;
    return `<th><a href="#" data-sort="${next}">${label}${cur ? (sort.startsWith('-') ? ' ▼' : ' ▲') : ''}</a></th>`;
  };
  const special = [qs.get('warrantyExpiringDays') && `ประกันหมดใน ${esc(qs.get('warrantyExpiringDays'))} วัน`, qs.get('alert') === 'true' && 'ออฟไลน์ / แจ้งเตือน']
    .filter(Boolean);
  main(`
    <div class="page-h"><h1>ทะเบียนครุภัณฑ์</h1>
      <div class="actions">
        <a class="btnlink" id="eqExport" href="api/v1/equipment/export?${esc(params.toString())}" download title="รูปแบบระบบ (ชีต Equipment หัวคอลัมน์ภาษาอังกฤษ)">EXPORT EXCEL</a>
        <a class="btnlink" href="api/v1/equipment/export?${esc(new URLSearchParams([...params, ['format', 'th']]).toString())}" download title="ส่งออกรายการตามตัวกรองในรูปแบบแบบฟอร์มภาษาไทย แก้แล้วอัปโหลดกลับได้">ส่งออกแบบฟอร์ม</a>
        <a class="btnlink" href="api/v1/equipment/template" download title="แบบฟอร์มเปล่าพร้อมวิธีใช้ ตัวอย่าง และรายชื่ออาคาร/ประเภท/หน่วยงาน">แบบฟอร์ม Excel</a>
        ${perm('equipment.write') ? '<button id="eqPlanPdf" class="primary">นำเข้าผัง PDF</button><button id="eqImport">IMPORT EXCEL</button><a class="btnlink primary" href="#/equipment/new">+ ลงทะเบียนครุภัณฑ์</a>' : ''}
      </div></div>
    <form id="eqFilter" class="filters collapsible">
      <input type="search" class="keep" name="q" placeholder="ค้นหา Asset Tag / Serial / ชื่อ / IP / MAC" value="${esc(qs.get('q') || '')}">
      <select name="equipmentType">${refOptions(ref.types, 'typeCode', (t) => `${t.typeCode} · ${t.typeName}`, qs.get('equipmentType'), 'ทุกประเภท')}</select>
      <select name="provinceId" id="fProv"></select><select name="buildingId" id="fBld"></select><select name="zoneId" id="fZone"></select>
      ${qs.get('locationId') && !qs.get('buildingId') && !qs.get('zoneId') ? `<input type="hidden" name="locationId" id="fLoc" value="${esc(qs.get('locationId'))}">` : ''}
      <select name="lifecycleStatus">${opt(st.meta.lifecycle, qs.get('lifecycleStatus'), LC_TH, 'ทุก Life cycle')}</select>
      <select name="operationalStatus">${opt(st.meta.operational, qs.get('operationalStatus'), OP_TH, 'ทุกสถานะการทำงาน')}</select>
      <select name="criticality">${opt(st.meta.criticality, qs.get('criticality'), CR_TH, 'ทุกระดับความสำคัญ')}</select>
      <select name="ownerOrgUnitId">${refOptions(ref.orgs, 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, qs.get('ownerOrgUnitId'), 'ทุกหน่วยงาน')}</select>
      <label class="toggle"><input type="checkbox" name="includeDisposed" value="true" ${qs.get('includeDisposed') === 'true' ? 'checked' : ''}> รวมที่จำหน่ายแล้ว</label>
      <button type="button" class="keep morebtn" id="eqMore" aria-expanded="false">ตัวกรอง${['equipmentType', 'provinceId', 'buildingId', 'zoneId', 'lifecycleStatus', 'operationalStatus', 'criticality', 'ownerOrgUnitId', 'includeDisposed'].filter((k) => qs.get(k)).length ? ` (${['equipmentType', 'provinceId', 'buildingId', 'zoneId', 'lifecycleStatus', 'operationalStatus', 'criticality', 'ownerOrgUnitId', 'includeDisposed'].filter((k) => qs.get(k)).length})` : ''} ▾</button>
      <button class="primary keep" type="submit">ค้นหา</button><a class="btnlink keep" href="#/equipment">ล้าง</a>
    </form>
    ${special.length ? `<div class="alert warn">ตัวกรองพิเศษ: ${special.join(' · ')}</div>` : ''}
    <div class="note">พบ ${pg.total.toLocaleString('th-TH')} รายการ</div>
    ${res.data.length ? `<div class="tblwrap"><table class="grid eq"><tr>${th('assetTag', 'Asset Tag')}${th('equipmentName', 'ชื่ออุปกรณ์')}${th('type', 'ประเภท')}${th('location', 'อาคาร / จังหวัด')}<th>โซน</th>
      ${th('lifecycleStatus', 'Life cycle')}${th('operationalStatus', 'สถานะทำงาน')}${th('criticality', 'ความสำคัญ')}<th>เจ้าของ</th>${th('updatedAt', 'อัปเดต')}</tr>
      ${res.data.map((e) => `<tr data-go="${e.equipmentId}"><td class="mono"><a href="#/equipment/${e.equipmentId}">${esc(e.assetTag)}</a></td>
        <td>${esc(e.equipmentName)}${e.primaryIp ? `<div class="note mono">${ipv(e.primaryIp)}</div>` : ''}</td><td>${esc(e.typeCode)}</td>
        <td>${e.buildingName ? `<span class="mono">${esc(e.buildingCode || '')}</span> ${esc(e.buildingName)}<div class="note">${esc(e.provinceName || '')}</div>` : esc(e.locationName || '–')}</td>
        <td>${esc(e.zoneName ? e.zoneName.replace(/^โซน\s*/, '') : '–')}${e.floorName ? `<div class="note">${esc(e.floorName.replace(/^.*(ชั้น\s*\S+)$/, '$1'))}</div>` : ''}</td><td>${badge('lc', e.lifecycleStatus)}</td><td>${badge('op', e.operationalStatus)}</td>
        <td>${badge('cr', e.criticality)}</td><td>${esc(e.ownerOrgUnitCode || '–')}</td><td class="note">${fmtDT(e.updatedAt)}</td></tr>`).join('')}</table></div>
      <div class="pager">${pg.page > 1 ? `<a href="#" data-page="${pg.page - 1}">‹ ก่อนหน้า</a>` : ''}<span>หน้า ${pg.page} / ${Math.max(1, pg.totalPages)}</span>
        ${pg.page < pg.totalPages ? `<a href="#" data-page="${pg.page + 1}">ถัดไป ›</a>` : ''}</div>`
    : `<div class="empty">ไม่พบอุปกรณ์${perm('equipment.write') && !params.toString() ? ' — กด "+ ลงทะเบียนครุภัณฑ์" หรือ IMPORT EXCEL เพื่อเริ่ม' : ''}</div>`}`);
  const go = (patch) => {
    const n = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
    location.hash = `#/equipment${n.toString() ? `?${n}` : ''}`;
  };
  $('eqMore').onclick = () => {
    const open = $('eqFilter').classList.toggle('open');
    $('eqMore').setAttribute('aria-expanded', String(open));
  };
  $('eqFilter').onsubmit = (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const n = new URLSearchParams();
    for (const [k, v] of fd) if (v) n.set(k, v);
    if (qs.get('sort')) n.set('sort', qs.get('sort'));
    for (const k of ['warrantyExpiringDays', 'alert']) if (qs.get(k)) n.set(k, qs.get(k));
    location.hash = `#/equipment${n.toString() ? `?${n}` : ''}`;
  };
  $('assetMain').querySelectorAll('[data-sort]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); go({ sort: a.dataset.sort, page: '' }); }; });
  $('assetMain').querySelectorAll('[data-page]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); go({ page: a.dataset.page }); }; });
  $('assetMain').querySelectorAll('tr[data-go]').forEach((tr) => {
    tr.onclick = (ev) => { if (!ev.target.closest('a')) location.hash = `#/equipment/${tr.dataset.go}`; };
  });
  if ($('eqImport')) $('eqImport').onclick = openImport;
  if ($('eqPlanPdf')) $('eqPlanPdf').onclick = () => openPlanImport();
  // ตัวกรองสถานที่ 3 ระดับ: จังหวัด › อาคาร › โซน
  const lv = locLevels(ref.locs);
  const sel = { prov: qs.get('provinceId') || '', bld: qs.get('buildingId') || '', zone: qs.get('zoneId') || '' };
  if (!sel.prov && qs.get('locationId')) sel.prov = String(lv.byId.get(qs.get('locationId'))?.provinceId || '');
  const fill = () => {
    $('fProv').innerHTML = `<option value="">ทุกจังหวัด</option>${lv.provinces.map(([id, n]) => `<option value="${id}" ${String(id) === sel.prov ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
    const bs = lv.buildings.filter((b) => !sel.prov || String(b.provinceId) === sel.prov).sort((a, b) => lv.short(a).localeCompare(lv.short(b)));
    $('fBld').innerHTML = `<option value="">${sel.prov ? `ทุกอาคาร (${bs.length})` : 'ทุกอาคาร — เลือกจังหวัดก่อน'}</option>${sel.prov ? bs.map((b) => `<option value="${b.locationId}" ${b.locationId === sel.bld ? 'selected' : ''}>${esc(lv.short(b))} · ${esc(b.locationName)}</option>`).join('') : ''}`;
    $('fBld').disabled = !sel.prov;
    const zs = sel.bld ? lv.zones.filter((z) => z.buildingId === sel.bld).sort((a, b) => a.locationName.localeCompare(b.locationName, 'th', { numeric: true })) : [];
    $('fZone').innerHTML = `<option value="">${sel.bld ? `ทุกโซน (${zs.length})` : 'ทุกโซน — เลือกอาคารก่อน'}</option>${zs.map((z) => `<option value="${z.locationId}" ${z.locationId === sel.zone ? 'selected' : ''}>${esc(z.locationName)}</option>`).join('')}`;
    $('fZone').disabled = !sel.bld;
  };
  fill();
  const dropLoc = () => $('fLoc')?.remove();
  $('fProv').onchange = () => { sel.prov = $('fProv').value; sel.bld = ''; sel.zone = ''; dropLoc(); fill(); };
  $('fBld').onchange = () => { sel.bld = $('fBld').value; sel.zone = ''; dropLoc(); fill(); };
  $('fZone').onchange = () => { sel.zone = $('fZone').value; dropLoc(); };
}

// ------------------------------------------------------------------ นำเข้าผัง PDF (รูปแบบกรมธนารักษ์) → blueprint 3 มิติ + ทะเบียนครุภัณฑ์
export async function openPlanImport(state0 = null) {
  const S = state0 || { plan: null, opts: null, fileName: '', msg: '' };
  const provs = H.provinces();
  const T = S.plan;
  let body = `<h2>นำเข้าผัง PDF เป็นผังอาคาร 3 มิติ</h2>
    <p class="note">รองรับ PDF ผังครุภัณฑ์คอมพิวเตอร์จาก AutoCAD (หน้าผังรายชั้น + ตารางจุด เช่น C.6302-0310/10.169.11.41/1A2-1)
      ไฟล์ถูกอ่านในเบราว์เซอร์นี้ ส่งไปที่เซิร์ฟเวอร์เฉพาะภาพผังที่ตัดแล้วและรายการครุภัณฑ์</p>
    <label class="filepick">เลือกไฟล์ PDF <input type="file" id="ppFile" accept="application/pdf,.pdf"></label>
    <div id="ppMsg">${S.msg || ''}</div>`;
  if (T) {
    const o = S.opts;
    const b = S.built;
    body += `<div class="ppsum"><b>${esc(T.officeName)}</b> · ${esc(T.building)} · ${T.pageCount} หน้า (${esc(S.fileName)})
      <div class="note">ชั้นที่มีผัง: ${Object.keys(T.floors).map((f) => `ชั้น ${f} (${T.floors[f].points.length} จุด)`).join(', ') || '–'}
        · ครุภัณฑ์ ${b.equipment.length} รายการ ใน ${b.points} จุด · หน่วยงาน ${b.orgUnits.length} · สถานที่ ${b.locations.length}</div>
      <div class="typechips">${Object.entries(b.types).sort((x, y) => y[1] - x[1]).map(([t, n]) => `<span class="tchip" style="--c:${typeColorCss(t)}">${esc(t)} ${n}</span>`).join('')}</div></div>
      <div class="form"><div class="row">
        <label>รหัสสำนักงาน (นำหน้ารหัสสถานที่) <input type="text" id="ppOffice" value="${esc(o.office)}" maxlength="20"></label>
        <label>จังหวัด <select id="ppProv">${provs.map((p) => `<option value="${esc(p.name)}" ${p.name === o.province ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label>รหัสอาคารในผัง 3 มิติ <input type="text" id="ppSite" value="${esc(o.siteCode)}" maxlength="40"></label>
      </div><div class="row">
        <label style="grid-column: span 2">ชื่ออาคาร <input type="text" id="ppSiteName" value="${esc(o.siteName)}" maxlength="200"></label>
        <label>ความกว้างผังจริง (เมตร) <input type="number" id="ppWidth" min="5" max="500" step="0.5" value="${o.widthM}"></label>
      </div></div>
      ${b.warnings.length ? `<div class="alert warn"><b>คำเตือน ${b.warnings.length}</b><ul>${b.warnings.slice(0, 20).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      <p class="note">กด "ตรวจ" เพื่อลองนำเข้าโดยยังไม่บันทึก · "นำเข้า" จะสร้างอาคารในผัง 3 มิติ (ถ้ายังไม่มี) อัปโหลดผังทุกชั้น แล้วลงทะเบียนครุภัณฑ์</p>`;
  }
  H.showDialog(body, T ? [['check', 'ตรวจ'], ['go', 'นำเข้า']] : []);
  const readOpts = () => S.plan && ({ office: $('ppOffice').value.trim().toUpperCase(), province: $('ppProv').value, siteCode: $('ppSite').value.trim(),
    siteName: $('ppSiteName').value.trim(), widthM: Number($('ppWidth').value) || 40 });
  $('ppFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const say = (t) => { const m = $('ppMsg'); if (m) m.innerHTML = `<div class="note">⏳ ${esc(t)}</div>`; };
    try {
      const mod = await import('./plan-import.js');
      const plan = await mod.readPlanPdf(f, say);
      if (!plan.entries.length) throw new Error('ไม่พบตารางครุภัณฑ์ในรูปแบบ <ประเภท>.<เลข>/<IP>/<โซน>-<จุด> ใน PDF นี้');
      const office = plan.orgs[0].code;
      const opts = { office, province: provs.some((p) => p.name === plan.provinceGuess) ? plan.provinceGuess : provs[0]?.name,
        siteCode: office, siteName: plan.building, widthM: 40 };
      openPlanImport({ plan, mod, opts, fileName: f.name, built: mod.buildImport(plan, opts), msg: '' });
    } catch (er) { openPlanImport({ ...S, plan: null, msg: errorBox(er) }); }
  };
  H.onDialogClose(async (v) => {
    if (!['check', 'go'].includes(v) || !S.plan) return;
    const opts = readOpts();
    const built = S.mod.buildImport(S.plan, opts);
    const next = { ...S, opts, built };
    const sayDone = (html) => openPlanImport({ ...next, msg: html });
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(opts.siteCode)) return sayDone(errorBox({ message: 'รหัสอาคารใช้ A–Z 0–9 - _ ยาว 2–40 ตัว' }));
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(opts.office)) return sayDone(errorBox({ message: 'รหัสสำนักงานใช้ A–Z 0–9 - _' }));
    const payload = (dry) => ({ dryRun: dry, fileName: S.fileName, orgUnits: built.orgUnits, equipment: built.equipment,
      locations: dry ? built.locations.map((l) => ({ ...l, site_code: '' })) : built.locations });
    try {
      if (v === 'check') {
        const r = (await api('/equipment/import-json', { method: 'POST', body: payload(true) })).data;
        return sayDone(`<div class="alert ok">ตรวจผ่าน: ลงทะเบียนใหม่ ${r.toCreate} · มีอยู่แล้ว ${r.toUpdateOrCheck} · หน่วยงานใหม่ ${r.createdOrgs} · สถานที่ใหม่ ${r.createdLocs} — กด "นำเข้า" เพื่อบันทึก</div>`);
      }
      openPlanImport({ ...next, msg: '<div class="note">⏳ กำลังนำเข้า…</div>' });
      const step = (t) => { const m = $('ppMsg'); if (m) m.innerHTML = `<div class="note">⏳ ${esc(t)}</div>`; };
      const prov = H.provinces().find((p) => p.name === opts.province);
      const floors = Object.keys(S.plan.floors).map(Number).sort((a, b) => a - b);
      const maxFloor = Math.max(...floors, ...built.locations.filter((l) => l.location_type === 'FLOOR').map((l) => Number(l.location_code.split('-F').pop())));
      const dims = built.floorDims[floors[0]] || { width: opts.widthM, depth: Math.round(opts.widthM * 0.6) };
      step('ตรวจอาคารในผัง 3 มิติ');
      const sites = await H.api(`/sites?province=${prov.id}`);
      let site = sites.find((x) => x.code.toLowerCase() === opts.siteCode.toLowerCase());
      if (!site) {
        step('สร้างอาคารในผัง 3 มิติ');
        site = await H.api('/sites', { method: 'POST', body: { province_id: prov.id, code: opts.siteCode, name: opts.siteName || S.plan.building,
          address: S.plan.officeName, floors: maxFloor, width_m: dims.width, depth_m: dims.depth } });
      }
      for (const f of floors) {
        step(`สร้างผัง blueprint ชั้น ${f}`);
        const blob = await S.mod.renderFloorPng(S.plan.floors[f]);
        const fd = new FormData();
        fd.append('file', blob, `${opts.siteCode}-F${f}.png`);
        await H.api(`/sites/${site.id}/plans/${f}`, { method: 'POST', form: fd });
      }
      step('ลงทะเบียนครุภัณฑ์');
      const r = (await api('/equipment/import-json', { method: 'POST', body: payload(false) })).data;
      st.ref = null;
      flash(`นำเข้าผัง ${opts.siteCode} แล้ว`);
      sayDone(`<div class="alert ok">นำเข้าเรียบร้อย: ผัง ${floors.length} ชั้น · ครุภัณฑ์ใหม่ ${r.created} · ปรับปรุง ${r.updated} · ไม่เปลี่ยน ${r.unchanged}
        · หน่วยงานใหม่ ${r.createdOrgs} · สถานที่ใหม่ ${r.createdLocs}<div style="margin-top:8px"><a class="btnlink primary" href="#/site/${site.id}">เปิดผัง 3 มิติ ›</a></div></div>`);
    } catch (er) {
      const rows = er.details?.errors || [];
      sayDone(errorBox({ message: er.message, code: er.code }) + (rows.length ? `<div class="scroll"><table class="grid"><tr><th>แถว</th><th>รายการ</th><th>ข้อผิดพลาด</th></tr>
        ${rows.slice(0, 50).map((x) => `<tr><td>${x.row}</td><td>${esc(x.assetTag || '')}</td><td>${x.errors.map((y) => esc(y.message)).join('<br>')}</td></tr>`).join('')}</table></div>` : ''));
    }
  });
}

function openImport() {
  H.showDialog(`<h2>นำเข้าทะเบียนครุภัณฑ์จาก Excel</h2>
    <div class="form">
      <div class="tplbox"><b>รับได้ 2 รูปแบบ</b>
        <div><a class="btnlink primary" href="api/v1/equipment/template" download>⬇ ดาวน์โหลดแบบฟอร์ม Excel (ภาษาไทย)</a>
          ชีต "อุปกรณ์" ระบุ รหัสอาคาร + โซน/จุด ไม่ต้องรู้รหัสสถานที่ · ช่องว่าง = ใช้ค่าเดิม · ไฟล์ทะเบียนจากผังส่วนภูมิภาคอัปโหลดได้ทันที</div>
        <div class="note">หรือไฟล์จากปุ่ม EXPORT EXCEL (ชีต "Equipment" หัวคอลัมน์ภาษาอังกฤษ)</div></div>
      <p class="note">รหัสครุภัณฑ์ที่ตรงกับที่มีอยู่จะถูกปรับปรุง แถวใหม่จะถูกลงทะเบียน · ระบบตรวจทุกแถวก่อน ถ้ามีข้อผิดพลาดแม้แถวเดียวจะไม่บันทึกอะไรเลย
        · ครั้งละไม่เกิน 20,000 แถว · ห้ามใส่รหัสผ่านอุปกรณ์ในไฟล์</p>
      <label>ไฟล์ .xlsx <input type="file" id="impFile" accept=".xlsx"></label>
      <label class="toggle"><input type="checkbox" id="impDry" checked> ตรวจอย่างเดียว (ยังไม่บันทึก)</label>
      <div id="impOut"></div>
    </div>`, [['run', 'ตรวจ / นำเข้า']]);
  H.onDialogClose(async (v) => {
    if (v !== 'run') return;
    const f = $('impFile').files[0];
    if (!f) return alert('เลือกไฟล์ก่อน');
    const dry = $('impDry').checked;
    const fd = new FormData();
    fd.append('file', f);
    let html;
    try {
      const r = (await api(`/equipment/import${dry ? '?dryRun=true' : ''}`, { method: 'POST', form: fd })).data;
      const extra = `${r.sheet ? ` · ชีต "${esc(r.sheet)}"` : ''}${r.skipped ? ` · ข้าม ${r.skipped} แถวที่ระบุ "ไม่ได้นำเข้า"` : ''}${r.createdLocs ? ` · สร้างสถานที่ (ชั้น/โซน) ${r.createdLocs}` : ''}`;
      html = dry ? `<div class="alert ok">ตรวจผ่านทั้ง ${r.rows} แถว: ลงทะเบียนใหม่ ${r.toCreate} · ปรับปรุง/ตรวจ ${r.toUpdateOrCheck}${extra} — เอาเครื่องหมาย "ตรวจอย่างเดียว" ออกแล้วกดอีกครั้งเพื่อบันทึก</div>`
        : `<div class="alert ok">นำเข้าแล้ว ${r.rows} แถว: ใหม่ ${r.created} · ปรับปรุง ${r.updated} · ไม่เปลี่ยน ${r.unchanged}${extra}</div>`;
      if (!dry) { st.ref = null; flash('นำเข้าทะเบียนสำเร็จ'); }
    } catch (e) {
      const rows = e.details?.errors || [];
      html = errorBox({ message: e.message, code: e.code }) + (rows.length ? `<div class="scroll"><table class="grid"><tr><th>แถว</th><th>Asset Tag</th><th>ข้อผิดพลาด</th></tr>
        ${rows.map((x) => `<tr><td>${x.row}</td><td>${esc(x.assetTag || '')}</td><td>${x.errors.map((er) => esc(er.message)).join('<br>')}</td></tr>`).join('')}</table></div>` : '');
    }
    openImport();
    $('impOut').innerHTML = html;
    $('impDry').checked = dry;
    if (!dry && !html.includes('alert bad')) route(location.hash, true);
  });
}

// ------------------------------------------------------------------ Equipment Detail (Screen 3)
async function equipmentDetail(id, h) {
  setNav('eq');
  const tab = parseHashQuery(h).get('tab') || 'overview';
  const [e, ref] = await Promise.all([api(`/equipment/${id}`).then((r) => r.data), loadRef()]);
  const disposed = e.lifecycleStatus === 'DISPOSED';
  const loc = ref.locs.find((l) => l.locationId === e.locationId);
  const site = (e.locationPath || []).map((p) => ref.locs.find((l) => l.locationId === p.locationId)).reverse().find((l) => l?.siteId);
  const canAudit = perm('audit.read') || perm('equipment.write');
  const tabs = [['overview', 'ภาพรวม'], ['identifiers', `ตัวระบุ (${e.identifiers.length})`], ['ownership', 'สถานที่และเจ้าของ'], ['history', 'ประวัติสถานะ'], ['software', 'ซอฟต์แวร์'],
    ...(canAudit ? [['audit', 'Audit']] : [])];
  main(`
    <div class="crumb"><a href="${esc(st.lastList)}">ทะเบียนครุภัณฑ์</a> › ${esc(e.assetTag)}</div>
    <div class="page-h"><div><h1>${esc(e.equipmentName)}</h1>
      <div class="sum"><span class="mono tag">${esc(e.assetTag)}</span> ${esc(e.typeCode)} · ${esc(e.typeName)}
        ${badge('lc', e.lifecycleStatus)} ${badge('op', e.operationalStatus)} ${badge('cr', e.criticality)}</div></div>
      <div class="actions">
        ${perm('equipment.write') && !disposed ? `<a class="btnlink" href="#/equipment/${e.equipmentId}/edit">แก้ไข</a>` : ''}
        ${perm('equipment.lifecycle') && e.allowedTransitions.length ? '<button class="primary" id="acLife">เปลี่ยนสถานะ Life cycle</button>' : ''}
        ${perm('equipment.operational') && !disposed ? '<button id="acOp">บันทึกสถานะการทำงาน</button>' : ''}
        ${perm('equipment.assign') && !disposed ? '<button id="acMove">โอนย้าย</button>' : ''}
        ${perm('equipment.lifecycle') && e.allowedTransitions.includes('RETIRED') ? '<button class="danger" id="acRetire">ปลดระวาง</button>' : ''}
        ${site ? `<a class="btnlink" href="#/site/${site.siteId}?eq=${e.equipmentId}">ดูในผัง CCTV 3 มิติ</a>` : ''}
        ${perm('equipment.operational') && !disposed ? `<a class="btnlink" href="#/tickets/new?tag=${encodeURIComponent(e.assetTag)}">แจ้งปัญหาเครื่องนี้</a><button id="acQr">สติกเกอร์ QR</button>` : ''}
        ${perm('equipment.write') && !disposed ? '<button id="acQrRotate" title="สติกเกอร์เดิมจะใช้ไม่ได้ทันที">ออกรหัส QR ใหม่</button>' : ''}
      </div></div>
    <div class="tabs">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div>
    <div id="eqTab"></div>`);
  $('assetMain').querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { location.hash = `#/equipment/${e.equipmentId}?tab=${b.dataset.tab}`; }; });
  $('acQr')?.addEventListener('click', async () => {
    try { const r = await api('/tickets/stickers', { method: 'POST', body: { assetTags: [e.assetTag] } }); if (r.data.length) printStickers(r.data); } catch (er) { flash(er.message, 'bad'); }
  });
  $('acQrRotate')?.addEventListener('click', async () => {
    if (!confirm('ออกรหัส QR ใหม่? สติกเกอร์ที่ติดอยู่จะสแกนแจ้งปัญหาไม่ได้อีก ต้องพิมพ์ติดใหม่')) return;
    try { await api(`/tickets/qr/${e.equipmentId}/rotate`, { method: 'POST', body: {} }); flash('ออกรหัสใหม่แล้ว พิมพ์สติกเกอร์ใหม่ได้จากปุ่ม "สติกเกอร์ QR"'); } catch (er) { flash(er.message, 'bad'); }
  });
  const kv = (rows) => `<table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
  const T = $('eqTab');
  if (tab === 'overview') {
    T.innerHTML = `<div class="cols"><section class="box"><h2>ข้อมูลอุปกรณ์</h2>${kv([
      ['Equipment ID', `<span class="mono">${esc(e.equipmentId)}</span>`], ['ผู้ผลิต', esc(e.manufacturerName || '–')], ['รุ่น', esc(e.model || '–')],
      ['Serial Number', `<span class="mono">${esc(e.serialNumber || '–')}</span>`], ['IP หลัก', `<span class="mono">${ipv(e.primaryIp)}</span>`],
      ['จุดติดตั้งบนผัง', e.posFloor !== null ? `${esc(e.pointCode || '–')} · ชั้น ${e.posFloor} (x ${e.posX} m, y ${e.posY} m)` : esc(e.pointCode || '–')],
      ['รายละเอียด', esc(e.description || '–')]])}</section>
      <section class="box"><h2>จัดซื้อและประกัน</h2>${kv([
      ['วันที่ซื้อ', fmtD(e.purchaseDate)], ['ราคาซื้อ', money(e.purchaseCost, e.currencyCode)],
      ['วันสิ้นสุดประกัน', `${fmtD(e.warrantyEndDate)}${e.warrantyEndDate && e.warrantyEndDate < new Date().toISOString().slice(0, 10) ? ' <span class="badge cr-CRITICAL">หมดประกัน</span>' : ''}`]])}
      <h2>สถานะ</h2>${kv([['Life cycle', badge('lc', e.lifecycleStatus)],
      ['สถานะทำงาน', `${badge('op', e.operationalStatus)} <span class="note">${e.operationalSource === 'AUTOMATED' ? 'อัตโนมัติ' : 'บันทึกด้วยตนเอง'} · ${fmtDT(e.operationalAt)}</span>`],
      ['สร้างโดย', `${esc(e.createdBy)} · ${fmtDT(e.createdAt)}`], ['แก้ไขล่าสุด', `${esc(e.updatedBy)} · ${fmtDT(e.updatedAt)}`]])}</section></div>`;
  } else if (tab === 'identifiers') {
    T.innerHTML = `<section class="box">${e.identifiers.length ? `<table class="grid"><tr><th>ประเภท</th><th>ค่า</th><th>ค่าหลัก</th><th></th></tr>
      ${e.identifiers.map((i) => `<tr><td>${esc(i.identifierType)}</td><td class="mono">${i.identifierType === 'IP' ? ipv(i.identifierValue) : esc(i.identifierValue)}</td><td>${i.isPrimary ? '✓' : ''}</td>
        <td>${perm('equipment.write') && !disposed ? `<button data-del="${i.identifierId}">ลบ</button>` : ''}</td></tr>`).join('')}</table>`
    : '<div class="note">ยังไม่มีตัวระบุ</div>'}
      ${perm('equipment.write') && !disposed ? `<form id="idForm" class="inline"><select name="t">${opt(st.meta.identifierTypes, 'IP')}</select>
        <input name="v" placeholder="10.109.1.10 / AA:BB:CC:DD:EE:FF / hostname" required><label class="toggle"><input type="checkbox" name="p"> ค่าหลัก</label>
        <button class="primary">เพิ่ม</button></form><div id="idWarn"></div><div id="idErr"></div>` : ''}
      <p class="note">ไม่เก็บรหัสผ่านหรือ credential ของอุปกรณ์ในทะเบียน</p></section>`;
    if ($('idForm') && isCentral()) {
      $('idForm').v.addEventListener('input', () => ipCheck($('idForm').v.value, e.equipmentId, $('idWarn')));
    }
    if ($('idForm')) {
      $('idForm').onsubmit = async (ev) => {
        ev.preventDefault();
        const f = ev.target;
        try {
          await api(`/equipment/${e.equipmentId}/identifiers`, { method: 'POST', body: { identifierType: f.t.value, identifierValue: f.v.value.trim(), isPrimary: f.p.checked } });
          flash('เพิ่มตัวระบุแล้ว');
          route(location.hash, true);
        } catch (er) { $('idErr').innerHTML = errorBox(er); }
      };
    }
    T.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('ลบตัวระบุนี้?')) return;
        try { await api(`/equipment/${e.equipmentId}/identifiers/${b.dataset.del}`, { method: 'DELETE' }); route(location.hash, true); } catch (er) { flash(er.message, 'bad'); }
      };
    });
  } else if (tab === 'ownership') {
    const asg = (await api(`/equipment/${e.equipmentId}/assignments`)).data;
    T.innerHTML = `<div class="cols"><section class="box"><h2>ปัจจุบัน</h2>${kv([
      ['สถานที่', e.locationPath.length ? e.locationPath.map((p) => `${esc(p.locationName)} <span class="note">(${esc(LT_TH[p.locationType] || p.locationType)})</span>`).join(' › ') : '–'],
      ['จังหวัด', esc(loc?.provinceName || '–')], ['หน่วยงานเจ้าของ', esc(e.ownerOrgUnitName ? `${e.ownerOrgUnitCode} · ${e.ownerOrgUnitName}` : '–')],
      ['ผู้รับผิดชอบ', esc(e.currentAssignment?.userName || '–')], ['มีผลตั้งแต่', fmtDT(e.currentAssignment?.validFrom)]])}</section>
      <section class="box"><h2>ประวัติการมอบหมาย / โอนย้าย</h2>${asg.length ? `<div class="tblwrap"><table class="grid"><tr><th>ช่วงเวลา</th><th>หน่วยงาน</th><th>สถานที่</th><th>ผู้รับผิดชอบ</th><th>เหตุผล</th></tr>
      ${asg.map((a) => `<tr><td>${fmtDT(a.validFrom)}<br><span class="note">ถึง ${a.validTo ? fmtDT(a.validTo) : 'ปัจจุบัน'}</span></td><td>${esc(a.orgUnitCode)}</td>
        <td>${esc(a.locationName || '–')}</td><td>${esc(a.userName || '–')}</td><td class="note">${esc(a.reason)}<br>โดย ${esc(a.createdBy || '–')}</td></tr>`).join('')}</table></div>`
    : '<div class="note">ยังไม่มีการมอบหมาย</div>'}</section></div>`;
  } else if (tab === 'history') {
    const hist = (await api(`/equipment/${e.equipmentId}/history?pageSize=200`)).data;
    T.innerHTML = `<section class="box"><div class="tblwrap"><table class="grid"><tr><th>มีผลเมื่อ</th><th>มิติ</th><th>จาก</th><th>เป็น</th><th>ที่มา</th><th>โดย</th><th>เหตุผล</th></tr>
      ${hist.map((x) => { const k = x.domain === 'LIFECYCLE' ? 'lc' : 'op'; return `<tr><td>${fmtDT(x.effectiveAt)}</td><td>${x.domain === 'LIFECYCLE' ? 'Life cycle' : 'สถานะทำงาน'}</td>
        <td>${x.oldStatus ? badge(k, x.oldStatus) : '–'}</td><td>${badge(k, x.newStatus)}</td><td>${x.source === 'AUTOMATED' ? 'อัตโนมัติ' : 'ผู้ใช้'}</td>
        <td>${esc(x.changedBy)}</td><td class="note">${esc(x.reason)}</td></tr>`; }).join('')}</table></div></section>`;
  } else if (tab === 'software') {
    const sw = (await api(`/software?equipmentId=${e.equipmentId}`)).data;
    swRows = sw;
    T.innerHTML = `<section class="box">${sw.length ? swTable(sw, { eqCols: false }) : '<div class="note">ยังไม่มีซอฟต์แวร์ที่ผูกกับเครื่องนี้ (นำเข้าได้ที่เมนู ซอฟต์แวร์ / License)</div>'}</section>`;
    bindSwActions(T, () => route(location.hash, true));
  } else if (tab === 'audit') {
    const rows = (await api(`/equipment/${e.equipmentId}/audit`)).data;
    T.innerHTML = `<section class="box">${auditTable(rows)}</section>`;
  }
  const reload = () => { st.ref = null; route(location.hash, true); };
  if ($('acLife')) $('acLife').onclick = () => lifecycleDialog(e, null, reload);
  if ($('acRetire')) $('acRetire').onclick = () => lifecycleDialog(e, 'RETIRED', reload);
  if ($('acOp')) $('acOp').onclick = () => operationalDialog(e, reload);
  if ($('acMove')) $('acMove').onclick = () => transferDialog(e, ref, reload);
}

// ------------------------------------------------------------------ Lifecycle Transition (Screen 5)
function lifecycleDialog(e, preset, done, err = '') {
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  H.showDialog(`<h2>เปลี่ยนสถานะ Life cycle — ${esc(e.assetTag)}</h2>
    <div class="form">
      <div class="transit">${badge('lc', e.lifecycleStatus)} <span>→</span>
        <select id="lcTarget">${e.allowedTransitions.map((s) => `<option value="${s}" ${s === preset ? 'selected' : ''}>${esc(LC_TH[s])} (${s})</option>`).join('')}</select></div>
      <label>เหตุผล * <textarea id="lcReason" rows="2" maxlength="1000" required></textarea></label>
      <label>วันเวลาที่มีผล <input type="datetime-local" id="lcAt" value="${now}" max="${now}"></label>
      <p class="note">ระบบตรวจ Transition Rule และบันทึกประวัติสถานะ + Audit Log ทุกครั้ง ${e.locationId ? '' : '· สถานะ DEPLOYED ต้องมีสถานที่ติดตั้งก่อน'}</p>
      ${err}
    </div>`, [['ok', 'ยืนยัน']]);
  H.onDialogClose(async (v) => {
    if (v !== 'ok') return;
    const target = $('lcTarget').value;
    const reason = $('lcReason').value.trim();
    const at = $('lcAt').value ? new Date($('lcAt').value).toISOString() : undefined;
    try {
      await api(`/equipment/${e.equipmentId}/lifecycle-transitions`, { method: 'POST', body: { targetStatus: target, reason, effectiveAt: at, version: e.version } });
      flash(`เปลี่ยนสถานะเป็น ${LC_TH[target]} แล้ว`);
      done();
    } catch (er) { lifecycleDialog(e, target, done, errorBox(er)); if (reason) $('lcReason').value = reason; }
  });
}
function operationalDialog(e, done, err = '') {
  H.showDialog(`<h2>บันทึกสถานะการทำงาน — ${esc(e.assetTag)}</h2>
    <div class="form">
      <p class="note">สถานะการทำงาน (Operational) แยกจาก Life cycle ใช้บันทึกผลตรวจหน้างาน หรือยืนยันเหตุการณ์ที่ระบบแจ้ง</p>
      <label>สถานะ <select id="opSt">${opt(st.meta.operational, e.operationalStatus, OP_TH)}</select></label>
      <label>หมายเหตุ <textarea id="opReason" rows="2" maxlength="1000"></textarea></label>${err}
    </div>`, [['ok', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    if (v !== 'ok') return;
    try {
      await api(`/equipment/${e.equipmentId}/operational-status`, { method: 'POST', body: { status: $('opSt').value, reason: $('opReason').value.trim() } });
      flash('บันทึกสถานะการทำงานแล้ว');
      done();
    } catch (er) { operationalDialog(e, done, errorBox(er)); }
  });
}
async function transferDialog(e, ref, done, err = '', keep = null) {
  let users = [];
  try { users = (await api('/users')).data; } catch { /* ไม่มีสิทธิ์ดูรายชื่อ */ }
  const k = keep || { loc: e.locationId, org: e.ownerOrgUnitId, user: e.currentAssignment?.userId ?? '', reason: '' };
  H.showDialog(`<h2>โอนย้าย — ${esc(e.assetTag)}</h2>
    <div class="form">
      <label>สถานที่ใหม่ <select id="trLoc">${locOptions(ref.locs, k.loc)}</select></label>
      <label>หน่วยงานเจ้าของ <select id="trOrg">${refOptions(ref.orgs, 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, k.org)}</select></label>
      <label>ผู้รับผิดชอบ <select id="trUser"><option value="">— ไม่ระบุ —</option>${users.map((u) => `<option value="${u.userId}" ${String(u.userId) === String(k.user) ? 'selected' : ''}>${esc(u.displayName)} (${esc(u.username)})</option>`).join('')}</select></label>
      <label>เหตุผล * <textarea id="trReason" rows="2" maxlength="1000">${esc(k.reason)}</textarea></label>
      <p class="note">ระบบปิดรายการมอบหมายเดิมและเก็บสถานที่/หน่วยงานเดิมไว้ในประวัติ</p>${err}
    </div>`, [['ok', 'โอนย้าย']]);
  H.onDialogClose(async (v) => {
    if (v !== 'ok') return;
    const now = { loc: $('trLoc').value || null, org: $('trOrg').value || null, user: $('trUser').value, reason: $('trReason').value.trim() };
    try {
      await api(`/equipment/${e.equipmentId}/transfer`, { method: 'POST', body: {
        locationId: now.loc, ownerOrgUnitId: now.org, assignedToUserId: now.user ? Number(now.user) : null, reason: now.reason } });
      flash('โอนย้ายแล้ว');
      done();
    } catch (er) { transferDialog(e, ref, done, errorBox(er), now); }
  });
}

// ------------------------------------------------------------------ Register / Edit (Screen 4)
async function equipmentForm(id) {
  setNav('eq');
  if (!perm('equipment.write')) { main('<div class="alert bad">สิทธิ์ไม่พอ</div>'); return; }
  const ref = await loadRef();
  const e = id ? (await api(`/equipment/${id}`)).data : null;
  const v = (k, d = '') => esc(e?.[k] ?? d);
  main(`
    <div class="crumb"><a href="${esc(st.lastList)}">ทะเบียนครุภัณฑ์</a> › ${e ? `<a href="#/equipment/${e.equipmentId}">${esc(e.assetTag)}</a> › แก้ไข` : 'ลงทะเบียนครุภัณฑ์'}</div>
    <h1>${e ? `แก้ไข ${esc(e.assetTag)}` : 'ลงทะเบียนครุภัณฑ์'}</h1>
    <form id="eqForm" class="form wide" novalidate>
      <fieldset><legend>A — ข้อมูลตัวตน</legend><div class="row">
        <label>Asset Tag * <input name="assetTag" value="${v('assetTag')}" maxlength="50" required><span class="ferr" data-f="assetTag"></span></label>
        <label class="span2">ชื่ออุปกรณ์ * <input name="equipmentName" value="${v('equipmentName')}" maxlength="255" required><span class="ferr" data-f="equipmentName"></span></label>
        <label>ประเภท * <select name="equipmentTypeId" required>${refOptions(ref.types, 'equipmentTypeId', (t) => `${CAT_TH[t.category] || t.category} › ${t.typeName} (${t.typeCode})`, e?.equipmentTypeId, '— เลือก —')}</select><span class="ferr" data-f="equipmentTypeId"></span></label>
        <label>ผู้ผลิต <select name="manufacturerId">${refOptions(ref.mfrs, 'manufacturerId', (m) => m.manufacturerName, e?.manufacturerId)}</select></label>
        <label>รุ่น <input name="model" value="${v('model')}" maxlength="150"></label>
        <label>Serial Number <input name="serialNumber" value="${v('serialNumber')}" maxlength="100"></label>
      </div></fieldset>
      <fieldset><legend>B — การจัดกลุ่ม</legend><div class="row">
        <label>ระดับความสำคัญ * <select name="criticality">${opt(st.meta.criticality, e?.criticality || 'MEDIUM', CR_TH)}</select></label>
        ${e ? '' : `<label>สถานะเริ่มต้น <select name="lifecycleStatus">${opt(st.meta.initialLifecycle, 'IN_STOCK', LC_TH)}</select><span class="ferr" data-f="lifecycleStatus"></span></label>`}
        <label class="span3">รายละเอียด <textarea name="description" rows="2" maxlength="4000">${v('description')}</textarea></label>
      </div></fieldset>
      <fieldset><legend>C — จัดซื้อและประกัน</legend><div class="row">
        <label>วันที่ซื้อ <input type="date" name="purchaseDate" value="${v('purchaseDate')}"><span class="ferr" data-f="purchaseDate"></span></label>
        <label>ราคาซื้อ <input type="number" name="purchaseCost" min="0" step="0.01" value="${v('purchaseCost')}"><span class="ferr" data-f="purchaseCost"></span></label>
        <label>สกุลเงิน <input name="currencyCode" value="${v('currencyCode', 'THB')}" maxlength="3"></label>
        <label>วันสิ้นสุดประกัน <input type="date" name="warrantyEndDate" value="${v('warrantyEndDate')}"><span class="ferr" data-f="warrantyEndDate"></span></label>
      </div></fieldset>
      <fieldset><legend>D — สถานที่และเจ้าของ</legend>${e ? `<p class="note">สถานที่ ${esc(e.locationName || '–')} · หน่วยงาน ${esc(e.ownerOrgUnitCode || '–')} — เปลี่ยนผ่านปุ่ม "โอนย้าย" ในหน้ารายละเอียด เพื่อเก็บประวัติ</p>` : `<div class="row">
        <label>สถานที่ <select name="locationId">${locOptions(ref.locs, '')}</select><span class="ferr" data-f="locationId"></span></label>
        <label>หน่วยงานเจ้าของ <select name="ownerOrgUnitId">${refOptions(ref.orgs, 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, '')}</select><span class="ferr" data-f="ownerOrgUnitId"></span></label>
        <label>IP หลัก <input name="ip" placeholder="10.109.x.x"></label>
        <label>MAC <input name="mac" placeholder="AA:BB:CC:DD:EE:FF"></label>
        <label>Hostname <input name="hostname"></label>
      </div>`}</fieldset>
      <fieldset><legend>E — จุดติดตั้งบนผัง (ไม่บังคับ)</legend><div class="row">
        <label>รหัสจุด เช่น 1A2-1 <input name="pointCode" value="${v('pointCode')}" maxlength="40"><span class="ferr" data-f="pointCode"></span></label>
        <label>ชั้น <input type="number" name="posFloor" value="${v('posFloor')}"><span class="ferr" data-f="posFloor"></span></label>
        <label>x (เมตรจากซ้าย) <input type="number" step="0.1" min="0" name="posX" value="${v('posX')}"><span class="ferr" data-f="posX"></span></label>
        <label>y (เมตรจากบน) <input type="number" step="0.1" min="0" name="posY" value="${v('posY')}"></label>
      </div><p class="note">ใส่ครบทั้ง ชั้น x y แล้วครุภัณฑ์จะแสดงบนผังอาคาร 3 มิติของอาคารที่เชื่อมกับสถานที่</p></fieldset>
      <div id="eqFormErr"></div>
      <div class="formbar"><button class="primary" type="submit">${e ? 'บันทึกการแก้ไข' : 'ลงทะเบียน'}</button>
        <a class="btnlink" href="${e ? `#/equipment/${e.equipmentId}` : esc(st.lastList)}">ยกเลิก</a></div>
    </form>`);
  const f = $('eqForm');
  // ตรวจ Asset Tag ซ้ำทันทีที่กรอก
  f.assetTag.addEventListener('change', async () => {
    const tag = f.assetTag.value.trim();
    const box = f.querySelector('[data-f="assetTag"]');
    box.textContent = '';
    if (!tag || tag.toLowerCase() === (e?.assetTag || '').toLowerCase()) return;
    try {
      const r = await api(`/equipment?q=${encodeURIComponent(tag)}&includeDisposed=true&pageSize=5`);
      if (r.data.some((x) => x.assetTag.toLowerCase() === tag.toLowerCase())) box.textContent = 'Asset Tag นี้มีอยู่แล้ว';
    } catch { /* ไม่เป็นไร ตรวจซ้ำอีกครั้งตอนบันทึก */ }
  });
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    f.querySelectorAll('.ferr').forEach((x) => { x.textContent = ''; });
    $('eqFormErr').innerHTML = '';
    const val = (n) => (f[n] ? f[n].value.trim() : undefined);
    const body = {};
    for (const n of ['assetTag', 'equipmentName', 'equipmentTypeId', 'manufacturerId', 'model', 'serialNumber', 'criticality', 'description',
      'purchaseDate', 'purchaseCost', 'currencyCode', 'warrantyEndDate', 'pointCode', 'posFloor', 'posX', 'posY']) body[n] = val(n) || null;
    if (body.posFloor === null && val('posFloor') === '0') body.posFloor = 0;
    body.criticality = body.criticality || 'MEDIUM';
    body.description = body.description || '';
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      let out;
      if (e) {
        out = (await api(`/equipment/${e.equipmentId}`, { method: 'PATCH', body: { ...body, version: e.version } })).data;
      } else {
        Object.assign(body, { lifecycleStatus: val('lifecycleStatus'), locationId: val('locationId') || null, ownerOrgUnitId: val('ownerOrgUnitId') || null,
          identifiers: [['IP', val('ip')], ['MAC', val('mac')], ['HOSTNAME', val('hostname')]].filter(([, x]) => x)
            .map(([t, x]) => ({ identifierType: t, identifierValue: x, isPrimary: true })) });
        out = (await api('/equipment', { method: 'POST', body })).data;
      }
      flash(e ? 'บันทึกการแก้ไขแล้ว' : `ลงทะเบียน ${out.assetTag} แล้ว`);
      location.hash = `#/equipment/${out.equipmentId}`;
    } catch (er) {
      for (const d of er.details || []) {
        const box = d.field && f.querySelector(`[data-f="${d.field}"]`);
        if (box) box.textContent = d.message || '';
      }
      if (er.code === 'ASSET_TAG_DUPLICATE') f.querySelector('[data-f="assetTag"]').textContent = er.message;
      $('eqFormErr').innerHTML = errorBox(er);
    } finally { btn.disabled = false; }
  };
}

// ------------------------------------------------------------------ สถานที่
async function locationsPage() {
  setNav('loc');
  const ref = await loadRef(true);
  const canEdit = perm('equipment.write');
  const rows = locTree(ref.locs);
  // จำนวนอุปกรณ์รวมสถานที่ย่อย (ตรงกับลิงก์ที่กรองรวมสถานที่ย่อย)
  const tot = new Map(rows.map((l) => [l.locationId, l.equipmentCount || 0]));
  for (const l of [...rows].reverse()) if (l.parentLocationId && tot.has(l.parentLocationId)) tot.set(l.parentLocationId, tot.get(l.parentLocationId) + tot.get(l.locationId));
  // แบ่งตามจังหวัด: แต่ละกลุ่มคือสถานที่ระดับบนสุดพร้อมสถานที่ย่อย (อาคาร › ชั้น › โซน)
  const groups = new Map();
  let cur = null;
  for (const l of rows) {
    if (l.depth === 0) {
      const k = l.provinceName || 'ไม่ระบุจังหวัด';
      if (!groups.has(k)) groups.set(k, { rows: [], buildings: 0, zones: 0, items: 0, provinceId: l.provinceId });
      cur = groups.get(k);
      cur.items += tot.get(l.locationId) || 0;
    }
    cur.rows.push(l);
    if (l.locationType === 'BUILDING') cur.buildings++;
    if (l.locationType === 'ROOM') cur.zones++;
  }
  const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'th'));
  const tableOf = (g) => `<table class="grid"><tr><th>รหัส / ชื่อ</th><th>ประเภท</th><th>ผัง 3 มิติ</th><th>อุปกรณ์</th><th></th></tr>
    ${g.rows.map((l) => `<tr class="${l.isActive ? '' : 'off'} lt-${l.locationType}"><td style="padding-left:${8 + l.depth * 18}px"><span class="mono">${esc(l.locationCode)}</span> · ${esc(l.locationName)}${l.isActive ? '' : ' <span class="note">(ปิดใช้งาน)</span>'}</td>
      <td>${esc(LT_TH[l.locationType] || l.locationType)}</td>
      <td>${l.siteId ? `<a href="#/site/${l.siteId}">เปิดผัง</a>` : ''}</td>
      <td><a href="#/equipment?locationId=${l.locationId}">${tot.get(l.locationId)}</a></td>
      <td>${canEdit ? `<button data-edit="${l.locationId}">แก้ไข</button> <button data-child="${l.locationId}">+ ลูก</button>` : ''}</td></tr>`).join('')}</table>`;
  main(`
    <div class="page-h"><h1>สถานที่</h1>${canEdit ? '<button class="primary" id="locNew">+ เพิ่มสถานที่</button>' : ''}</div>
    <p class="note">แบ่งตามจังหวัด › อาคาร › ชั้น › โซน · คลิกชื่อจังหวัดเพื่อดูสถานที่ย่อย · สถานที่ลูกใช้จังหวัดเดียวกับสถานที่แม่ · เชื่อมอาคารกับผัง 3 มิติได้</p>
    ${rows.length ? `<input type="search" id="locFind" placeholder="ค้นหาจังหวัด / อาคาร / รหัส" class="locfind">
    <div class="provgroups">${keys.map((k) => { const g = groups.get(k); return `<details class="provgrp" data-k="${esc(k)} ${esc(g.rows.map((r) => `${r.locationCode} ${r.locationName}`).join(' '))}">
      <summary><b>${esc(k)}</b><span class="note">อาคาร ${g.buildings} · โซน ${g.zones} · อุปกรณ์ ${g.items.toLocaleString('th-TH')}</span>
        ${g.provinceId ? `<a href="#/equipment?provinceId=${g.provinceId}" class="note">ดูครุภัณฑ์ ›</a>` : ''}</summary>
      <div class="tblwrap">${tableOf(g)}</div></details>`; }).join('')}</div>`
    : '<div class="empty">ยังไม่มีสถานที่</div>'}`);
  $('locFind')?.addEventListener('input', (e) => {
    const t = e.target.value.trim().toLowerCase();
    $('assetMain').querySelectorAll('.provgrp').forEach((d) => { const hit = !t || d.dataset.k.toLowerCase().includes(t); d.hidden = !hit; if (t && hit) d.open = true; });
  });
  if ($('locNew')) $('locNew').onclick = () => locationDialog(ref, null, null);
  $('assetMain').querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => locationDialog(ref, ref.locs.find((l) => l.locationId === b.dataset.edit), null); });
  $('assetMain').querySelectorAll('[data-child]').forEach((b) => { b.onclick = () => locationDialog(ref, null, b.dataset.child); });
}
async function locationDialog(ref, l, parentId, err = '', keep = null) {
  let sites = [];
  try { sites = await H.api('/sites'); } catch { /* ไม่มีไซต์ */ }
  const k = keep || {
    locationCode: l?.locationCode || '', locationName: l?.locationName || '', locationType: l?.locationType || (parentId ? 'BUILDING' : 'SITE'),
    parentLocationId: l ? l.parentLocationId : parentId, provinceId: l?.provinceId ?? '', siteId: l?.siteId ?? '', address: l?.address || '',
    latitude: l?.latitude ?? '', longitude: l?.longitude ?? '', isActive: l ? l.isActive : true,
  };
  const provs = H.provinces().filter((p) => !H.me().province_ids || H.me().province_ids.includes(p.id));
  H.showDialog(`<h2>${l ? `แก้ไขสถานที่ ${esc(l.locationCode)}` : 'เพิ่มสถานที่'}</h2>
    <div class="form">
      <div class="row">
        <label>รหัส * <input type="text" id="lcCode" value="${esc(k.locationCode)}" maxlength="50"></label>
        <label style="grid-column: span 2">ชื่อ * <input type="text" id="lcName" value="${esc(k.locationName)}" maxlength="200"></label>
      </div>
      <div class="row">
        <label>ประเภท <select id="lcType">${opt(st.meta.locationTypes, k.locationType, LT_TH)}</select></label>
        <label style="grid-column: span 2">อยู่ภายใต้ <select id="lcParent">${locOptions(ref.locs, k.parentLocationId, '— ไม่มี (ระดับบนสุด) —', { exclude: l?.locationId })}</select></label>
      </div>
      <div class="row">
        <label>จังหวัด (เฉพาะระดับบนสุด) <select id="lcProv"><option value="">— ไม่ระบุ —</option>${provs.map((p) => `<option value="${p.id}" ${String(p.id) === String(k.provinceId) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label style="grid-column: span 2">เชื่อมผัง CCTV 3 มิติ <select id="lcSite"><option value="">— ไม่เชื่อม —</option>${sites.map((s) => `<option value="${s.id}" ${String(s.id) === String(k.siteId) ? 'selected' : ''}>${esc(s.code)} · ${esc(s.name)} (${esc(s.province_name)})</option>`).join('')}</select></label>
      </div>
      <label>ที่อยู่ <input type="text" id="lcAddr" value="${esc(k.address)}"></label>
      <div class="row">
        <label>ละติจูด <input type="number" step="0.0000001" id="lcLat" value="${esc(k.latitude)}"></label>
        <label>ลองจิจูด <input type="number" step="0.0000001" id="lcLng" value="${esc(k.longitude)}"></label>
        <label class="toggle"><input type="checkbox" id="lcActive" ${k.isActive ? 'checked' : ''}> เปิดใช้งาน</label>
      </div>${err}
    </div>`, [['save', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    if (v !== 'save') return;
    const body = {
      locationCode: $('lcCode').value.trim(), locationName: $('lcName').value.trim(), locationType: $('lcType').value,
      parentLocationId: $('lcParent').value || null, provinceId: $('lcProv').value ? Number($('lcProv').value) : null,
      siteId: $('lcSite').value ? Number($('lcSite').value) : null, address: $('lcAddr').value, latitude: $('lcLat').value, longitude: $('lcLng').value,
      isActive: $('lcActive').checked,
    };
    try {
      await api(l ? `/locations/${l.locationId}` : '/locations', { method: l ? 'PATCH' : 'POST', body });
      st.ref = null;
      flash('บันทึกสถานที่แล้ว');
      locationsPage();
    } catch (er) { locationDialog(ref, l, parentId, errorBox(er), body); }
  });
}

// ------------------------------------------------------------------ ข้อมูลอ้างอิง (ประเภท / ผู้ผลิต / หน่วยงาน)
async function referencePage(h) {
  setNav('ref');
  const tab = parseHashQuery(h).get('tab') || 'types';
  const ref = await loadRef(true);
  const canEdit = perm('refdata.write');
  const tabs = [['types', 'ประเภทอุปกรณ์'], ['mfrs', 'ผู้ผลิต'], ['orgs', 'หน่วยงาน']];
  let body = '';
  if (tab === 'types') {
    const parentName = (id) => ref.types.find((t) => t.equipmentTypeId === id)?.typeCode || '';
    body = `<table class="grid"><tr><th>กลุ่ม</th><th>รหัส</th><th>ชื่อ</th><th>ประเภทแม่</th><th>อุปกรณ์</th><th>สถานะ</th><th></th></tr>
      ${ref.types.map((t) => `<tr class="${t.isActive ? '' : 'off'}"><td>${esc(CAT_TH[t.category] || t.category)}</td><td class="mono">${esc(t.typeCode)}</td><td>${esc(t.typeName)}</td>
      <td class="mono">${esc(parentName(t.parentTypeId))}</td><td><a href="#/equipment?equipmentType=${esc(t.typeCode)}">${t.equipmentCount}</a></td>
      <td>${t.isActive ? 'ใช้งาน' : 'ปิด'}</td><td>${canEdit ? `<button data-edit="${t.equipmentTypeId}">แก้ไข</button>` : ''}</td></tr>`).join('')}</table>`;
  } else if (tab === 'mfrs') {
    body = ref.mfrs.length ? `<table class="grid"><tr><th>ชื่อผู้ผลิต</th><th>เว็บไซต์</th><th>สถานะ</th><th></th></tr>
      ${ref.mfrs.map((m) => `<tr class="${m.isActive ? '' : 'off'}"><td>${esc(m.manufacturerName)}</td><td>${/^https?:\/\//i.test(m.website) ? `<a href="${esc(m.website)}" target="_blank" rel="noopener noreferrer">${esc(m.website)}</a>` : ''}</td>
      <td>${m.isActive ? 'ใช้งาน' : 'ปิด'}</td><td>${canEdit ? `<button data-edit="${m.manufacturerId}">แก้ไข</button>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty">ยังไม่มีผู้ผลิต</div>';
  } else {
    const parentName = (id) => ref.orgs.find((o) => o.orgUnitId === id)?.orgUnitCode || '';
    body = ref.orgs.length ? `<table class="grid"><tr><th>รหัส</th><th>ชื่อหน่วยงาน</th><th>หน่วยงานแม่</th><th>สถานะ</th><th></th></tr>
      ${ref.orgs.map((o) => `<tr class="${o.isActive ? '' : 'off'}"><td class="mono">${esc(o.orgUnitCode)}</td><td><a href="#/equipment?ownerOrgUnitId=${o.orgUnitId}">${esc(o.orgUnitName)}</a></td>
      <td class="mono">${esc(parentName(o.parentOrgUnitId))}</td><td>${o.isActive ? 'ใช้งาน' : 'ปิด'}</td><td>${canEdit ? `<button data-edit="${o.orgUnitId}">แก้ไข</button>` : ''}</td></tr>`).join('')}</table>`
      : '<div class="empty">ยังไม่มีหน่วยงาน</div>';
  }
  main(`
    <div class="page-h"><h1>ข้อมูลอ้างอิง</h1>${canEdit ? '<button class="primary" id="refNew">+ เพิ่ม</button>' : ''}</div>
    ${canEdit ? '' : '<p class="note">แก้ไขข้อมูลอ้างอิงได้เฉพาะ Central Admin</p>'}
    <div class="tabs">${tabs.map(([k2, t]) => `<button data-tab="${k2}" class="${k2 === tab ? 'active' : ''}">${t}</button>`).join('')}</div>
    <section class="box"><div class="tblwrap">${body}</div></section>`);
  $('assetMain').querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { location.hash = `#/reference?tab=${b.dataset.tab}`; }; });
  const list = { types: ref.types, mfrs: ref.mfrs, orgs: ref.orgs }[tab];
  const idKey = { types: 'equipmentTypeId', mfrs: 'manufacturerId', orgs: 'orgUnitId' }[tab];
  if ($('refNew')) $('refNew').onclick = () => refDialog(tab, ref, null);
  $('assetMain').querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => refDialog(tab, ref, list.find((x) => x[idKey] === b.dataset.edit)); });
}
function refDialog(tab, ref, item, err = '', keep = null) {
  const k = keep || item || {};
  const active = `<label class="toggle"><input type="checkbox" id="rfActive" ${k.isActive === false ? '' : 'checked'}> เปิดใช้งาน</label>`;
  let html, collect, path;
  if (tab === 'types') {
    html = `<div class="row"><label>รหัส (A–Z 0–9 _) * <input type="text" id="rfCode" value="${esc(k.typeCode || '')}" maxlength="30"></label>
      <label style="grid-column: span 2">ชื่อประเภท * <input type="text" id="rfName" value="${esc(k.typeName || '')}" maxlength="100"></label></div>
      <div class="row"><label>กลุ่ม <select id="rfCat">${opt(st.meta.categories, k.category || 'OTHER', CAT_TH)}</select></label>
      <label>ประเภทแม่ <select id="rfParent">${refOptions(ref.types.filter((t) => t.equipmentTypeId !== item?.equipmentTypeId), 'equipmentTypeId', (t) => t.typeCode, k.parentTypeId)}</select></label>${active}</div>
      <label>รายละเอียด <input type="text" id="rfDesc" value="${esc(k.description || '')}"></label>`;
    collect = () => ({ typeCode: $('rfCode').value.trim(), typeName: $('rfName').value.trim(), category: $('rfCat').value, parentTypeId: $('rfParent').value || null,
      description: $('rfDesc').value, isActive: $('rfActive').checked });
    path = item ? `/equipment-types/${item.equipmentTypeId}` : '/equipment-types';
  } else if (tab === 'mfrs') {
    html = `<label>ชื่อผู้ผลิต * <input type="text" id="rfName" value="${esc(k.manufacturerName || '')}" maxlength="150"></label>
      <label>เว็บไซต์ <input type="url" id="rfWeb" value="${esc(k.website || '')}" placeholder="https://"></label>${active}`;
    collect = () => ({ manufacturerName: $('rfName').value.trim(), website: $('rfWeb').value.trim(), isActive: $('rfActive').checked });
    path = item ? `/manufacturers/${item.manufacturerId}` : '/manufacturers';
  } else {
    html = `<div class="row"><label>รหัส * <input type="text" id="rfCode" value="${esc(k.orgUnitCode || '')}" maxlength="50"></label>
      <label style="grid-column: span 2">ชื่อหน่วยงาน * <input type="text" id="rfName" value="${esc(k.orgUnitName || '')}" maxlength="200"></label></div>
      <label>หน่วยงานแม่ <select id="rfParent">${refOptions(ref.orgs.filter((o) => o.orgUnitId !== item?.orgUnitId), 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, k.parentOrgUnitId)}</select></label>${active}`;
    collect = () => ({ orgUnitCode: $('rfCode').value.trim(), orgUnitName: $('rfName').value.trim(), parentOrgUnitId: $('rfParent').value || null, isActive: $('rfActive').checked });
    path = item ? `/org-units/${item.orgUnitId}` : '/org-units';
  }
  H.showDialog(`<h2>${item ? 'แก้ไข' : 'เพิ่ม'}${{ types: 'ประเภทอุปกรณ์', mfrs: 'ผู้ผลิต', orgs: 'หน่วยงาน' }[tab]}</h2><div class="form">${html}${err}</div>`, [['save', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    if (v !== 'save') return;
    const body = collect();
    try {
      await api(path, { method: item ? 'PATCH' : 'POST', body });
      st.ref = null;
      flash('บันทึกแล้ว');
      referencePage(`#/reference?tab=${tab}`);
    } catch (er) { refDialog(tab, ref, item, errorBox(er), { ...k, ...body }); }
  });
}

// ------------------------------------------------------------------ Audit Log (อ่านอย่างเดียว)
const ENTITY_TH = { Equipment: 'ครุภัณฑ์', EquipmentIdentifier: 'IP / MAC / Hostname', EquipmentType: 'ประเภทอุปกรณ์', Manufacturer: 'ผู้ผลิต',
  OrgUnit: 'หน่วยงาน', Location: 'สถานที่', SoftwareLicense: 'ซอฟต์แวร์ / License', ChangeRequest: 'คำขอเปลี่ยนแปลง', Requisition: 'เอกสารเบิก-ยืม-คืน',
  InventoryItem: 'อุปกรณ์ในคลัง', AuditAction: 'Finding', Review: 'ผลการทบทวน', Users: 'ผู้ใช้', AuditLog: 'Audit Log', HealthIssues: 'ผลตรวจปัญหาล่วงหน้า', AI: 'ผู้ช่วย AI', AiSetting: 'ตั้งค่า AI' };
const FIELD_TH = { asset_tag: 'Asset Tag', equipment_name: 'ชื่ออุปกรณ์', lifecycle_status: 'Life cycle', operational_status: 'สถานะทำงาน', criticality: 'ความสำคัญ',
  location_id: 'สถานที่', owner_org_unit_id: 'หน่วยงานเจ้าของ', serial_number: 'Serial', model: 'รุ่น', description: 'รายละเอียด', warranty_end_date: 'สิ้นสุดประกัน',
  purchase_date: 'วันที่ซื้อ', purchase_cost: 'ราคาซื้อ', pos_floor: 'ชั้น', pos_x: 'ตำแหน่ง X', pos_y: 'ตำแหน่ง Y', identifier_type: 'ชนิด', identifier_value: 'ค่า',
  status: 'สถานะ', note: 'หมายเหตุ', findings: 'สิ่งที่พบ', reason: 'เหตุผล', equipment_id: 'ครุภัณฑ์', license_account: 'บัญชี License', ip_address: 'IP',
  expires_on: 'หมดอายุ', installed_on: 'วันที่ติดตั้ง', due_date: 'กำหนดเสร็จ', evidence: 'หลักฐาน', retest_result: 'ผลทดสอบซ้ำ', retest_date: 'วันทดสอบซ้ำ' };
const valTxt = (v) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));
function auditTable(rows) {
  if (!rows.length) return '<div class="note">ไม่มีรายการ</div>';
  // ก่อน/หลัง แสดงเป็นรายการ "ชื่อฟิลด์: ค่า" อ่านง่ายกว่า JSON
  const show = (o) => (o && Object.keys(o).length ? `<dl class="kv">${Object.entries(o).slice(0, 30).map(([k, v]) =>
    `<dt>${esc(FIELD_TH[k] || k)}</dt><dd>${escIp(valTxt(v).slice(0, 300))}</dd>`).join('')}</dl>` : '');
  return `<div class="tblwrap"><table class="grid audit"><tr><th>เวลา</th><th>ผู้กระทำ</th><th>การกระทำ</th><th>รายการ</th><th>ก่อน</th><th>หลัง</th></tr>
    ${rows.map((a) => `<tr><td>${fmtDT(a.occurredAt)}</td><td>${esc(a.actor)}<div class="note">${ipv(a.ip, '')}</div></td>
      <td>${esc(ACTION_TH[a.action] || a.action)}<div class="note">${esc(ENTITY_TH[a.entityName] || a.entityName || '')}</div></td>
      <td>${a.entityName === 'Equipment' && a.recordId ? `<a href="#/equipment/${esc(a.recordId)}">${esc(a.target)}</a>` : esc(a.target)}
        ${a.detail?.reason ? `<div class="note">เหตุผล: ${esc(a.detail.reason)}</div>` : ''}</td>
      <td>${show(a.before)}</td><td>${show(a.after)}</td></tr>`).join('')}</table></div>`;
}
async function auditPage(h) {
  setNav('audit');
  const qs = parseHashQuery(h);
  const params = new URLSearchParams();
  for (const k of ['entity', 'action', 'actor', 'q', 'from', 'to', 'page']) if (qs.get(k)) params.set(k, qs.get(k));
  const r = await api(`/audit?pageSize=50&${params}`);
  const pg = r.meta.pagination;
  main(`
    <div class="page-h"><h1>Audit Log</h1></div>
    <form id="auFilter" class="filters">
      <select name="entity">${opt(Object.keys(ENTITY_TH), qs.get('entity'), ENTITY_TH, 'ทุกประเภทข้อมูล')}</select>
      <select name="action">${opt(Object.keys(ACTION_TH), qs.get('action'), ACTION_TH, 'ทุกการกระทำ')}</select>
      <input name="actor" placeholder="ชื่อผู้ใช้" value="${esc(qs.get('actor') || '')}">
      <input type="search" name="q" placeholder="Asset Tag / รหัส" value="${esc(qs.get('q') || '')}">
      <label>ตั้งแต่ <input type="date" name="from" value="${esc(qs.get('from') || '')}"></label>
      <label>ถึง <input type="date" name="to" value="${esc(qs.get('to') || '')}"></label>
      <button class="primary">ค้นหา</button><a class="btnlink" href="#/audit">ล้าง</a>
    </form>
    <div class="note">${pg.total.toLocaleString('th-TH')} รายการ · ข้อมูลอ่านอย่างเดียว แก้ไขหรือลบไม่ได้</div>
    <section class="box">${auditTable(r.data)}</section>
    <div class="pager">${pg.page > 1 ? `<a href="#" data-page="${pg.page - 1}">‹ ก่อนหน้า</a>` : ''}<span>หน้า ${pg.page} / ${Math.max(1, pg.totalPages)}</span>
      ${pg.page < pg.totalPages ? `<a href="#" data-page="${pg.page + 1}">ถัดไป ›</a>` : ''}</div>`);
  $('auFilter').onsubmit = (ev) => {
    ev.preventDefault();
    const n = new URLSearchParams();
    for (const [k, v] of new FormData(ev.target)) {
      if (!v) continue;
      n.set(k, k === 'to' ? `${v}T23:59:59` : v);
    }
    location.hash = `#/audit${n.toString() ? `?${n}` : ''}`;
  };
  $('assetMain').querySelectorAll('[data-page]').forEach((a) => {
    a.onclick = (ev) => { ev.preventDefault(); const n = new URLSearchParams(qs); n.set('page', a.dataset.page); location.hash = `#/audit?${n}`; };
  });
}

// ------------------------------------------------------------------ ควบคุมและตรวจสอบ (ผลประเมินช่องว่าง Audit Log)
const AST_TH = { OPEN: 'Open', IN_PROGRESS: 'In Progress', PENDING_VALIDATION: 'Pending Validation', CLOSED: 'Closed', DEFERRED: 'Deferred' };
const ATYPE_TH = { CORRECTIVE: 'Corrective (แก้ไข)', PREVENTIVE: 'Preventive (ป้องกัน)', DETECTIVE: 'Detective (ตรวจจับ)', COMPENSATING: 'Compensating (ชดเชย)' };
const ASEV_TH = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
const todayBkk = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
const daysAgo = (d) => (d ? Math.floor((Date.now() - new Date(d)) / 86400000) : null);

async function compliancePage(h) {
  setNav('comp');
  if (!perm('audit.read') || H.me().province_ids) { main('<div class="alert bad">หน้านี้ใช้ได้เฉพาะ Central Admin และ Auditor ส่วนกลาง</div>'); return; }
  const tab = parseHashQuery(h).get('tab') || 'integrity';
  const tabs = [['integrity', 'ความถูกต้องของ Log'], ['log', 'ทบทวน Log'], ['access', 'ทบทวนสิทธิ์ผู้ใช้'], ['actions', 'ติดตาม Finding']];
  const head = `<div class="page-h"><h1>ควบคุมและตรวจสอบ</h1></div>
    <p class="note">การควบคุม Audit Log ตามแนวทาง CC7.2 / A.12.4 · บันทึกทุกรายการในหน้านี้แก้ไขหรือลบไม่ได้</p>
    <div class="tabs">${tabs.map(([k, t]) => `<a class="btnlink ${k === tab ? 'tabon' : ''}" href="#/compliance?tab=${k}">${t}</a>`).join('')}</div>`;
  main(`${head}<div class="note">กำลังตรวจ…</div>`);
  if (tab === 'integrity') return cmpIntegrity(head);
  if (tab === 'log') return cmpReview(head, 'log');
  if (tab === 'access') return cmpReview(head, 'access');
  return cmpActions(head);
}

async function cmpIntegrity(head) {
  const d = (await api('/compliance/integrity')).data;
  const c = d.chain, a = d.archive, lr = d.lastReview.log, ar = d.lastReview.access;
  const due = (r, days) => (!r ? 'bad' : daysAgo(r.at) > days ? 'warn' : 'ok');
  main(`${head}
    <div class="cmp-grid">
      <div class="cmp-card ${c.ok ? 'ok' : 'bad'}"><h3>Hash chain ของ Audit Log</h3>
        <div class="big">${c.ok ? '✓ ครบถ้วน' : '✕ พบการแก้ไข'}</div>
        <div class="note">ตรวจ ${c.total.toLocaleString('th-TH')} แถว เมื่อ ${fmtDT(c.checkedAt)}</div>
        ${c.ok ? '<div class="note">ทุกแถวมีค่าแฮชต่อกันเป็นลูกโซ่ ถ้ามีใครแก้หรือลบแถวใดที่ระดับฐานข้อมูล ระบบจะตรวจพบที่นี่</div>'
          : `<ul>${c.broken.map((x) => `<li>ลำดับ ${esc(x.seq)}: ${esc(x.reason)}</li>`).join('')}</ul>`}</div>
      <div class="cmp-card ${a.pending && a.oldestPending && daysAgo(a.oldestPending) > 2 ? 'warn' : 'ok'}"><h3>สำเนา Log (ถังเก็บแก้ไขไม่ได้)</h3>
        <div class="big">${a.batches.toLocaleString('th-TH')} ชุด</div>
        <div class="note">ปลายทาง <span class="mono">${esc(a.destination)}</span>${a.retentionBucket ? ' · ตั้ง Retention 365 วัน' : ''}</div>
        <div class="note">${a.last ? `ล่าสุด ${fmtDT(a.last.archivedAt)} ถึงลำดับ ${esc(a.last.lastSeq)}` : 'ยังไม่เคยส่ง'} · ค้างส่ง ${a.pending.toLocaleString('th-TH')} แถว (ส่งวันละครั้ง เฉพาะแถวก่อนวันนี้)</div>
        ${isCentral() ? '<button id="cmpArchive" type="button">ส่งสำเนาที่ค้างตอนนี้</button>' : ''}</div>
      <div class="cmp-card ${due(lr, d.policy.logReviewDays)}"><h3>ทบทวน Log ล่าสุด</h3>
        <div class="big">${lr ? fmtD(lr.to) : 'ยังไม่เคย'}</div>
        <div class="note">${lr ? `ช่วง ${fmtD(lr.from)} – ${fmtD(lr.to)} โดย ${esc(lr.by)} · ` : ''}กำหนดทุก ${d.policy.logReviewDays} วัน</div>
        <a class="btnlink" href="#/compliance?tab=log">ทบทวน Log ›</a></div>
      <div class="cmp-card ${due(ar, d.policy.accessReviewDays)}"><h3>ทบทวนสิทธิ์ผู้ใช้ล่าสุด</h3>
        <div class="big">${ar ? fmtDT(ar.at) : 'ยังไม่เคย'}</div>
        <div class="note">${ar ? `โดย ${esc(ar.by)} · ` : ''}กำหนดทุกไตรมาส (${d.policy.accessReviewDays} วัน)</div>
        <a class="btnlink" href="#/compliance?tab=access">ทบทวนสิทธิ์ ›</a></div>
    </div>
    <h2 class="sec">ส่งออก Audit Log</h2>
    <form id="cmpExp" class="filters">
      <label>ตั้งแต่ <input type="date" name="from" value="${esc(new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10))}"></label>
      <label>ถึง <input type="date" name="to" value="${todayBkk()}"></label>
      <label><input type="checkbox" name="security" value="1"> เฉพาะเหตุการณ์ด้านความปลอดภัย</label>
      <button class="primary">EXPORT EXCEL</button>
    </form>
    <p class="note">ไฟล์มีลำดับ chain และค่าแฮชของทุกแถว ใช้เทียบกับสำเนาในถังเก็บได้ · การส่งออกถูกบันทึกใน Audit Log · MFA บังคับสำหรับบทบาท: ${esc(d.mfaRoles.join(', ') || '–')}</p>`);
  $('cmpExp').onsubmit = (ev) => {
    ev.preventDefault();
    const n = new URLSearchParams([...new FormData(ev.target)].filter(([, v]) => v));
    location.href = `api/v1/compliance/audit-export?${n}`;
  };
  if ($('cmpArchive')) {
    $('cmpArchive').onclick = async () => {
      try { const r = (await api('/compliance/archive-now', { method: 'POST' })).data; flash(`ส่งสำเนาแล้ว ${r.sent} แถว`); cmpIntegrity(head); } catch (e) { flash(e.message, 'bad'); }
    };
  }
}

function sumLog(s) {
  return `<div class="cmp-sum">
    <span>ช่วง <b>${fmtD(s.from)} – ${fmtD(s.to)}</b></span><span>ทั้งหมด <b>${s.total.toLocaleString('th-TH')}</b> รายการ</span>
    <span>เข้าระบบ <b>${s.logins}</b> ครั้ง (${s.users} คน)</span><span>นอกเวลาทำการ <b>${s.off_hours_logins}</b></span>
    <span class="${s.failed ? 'overdue' : ''}">รหัสผิด <b>${s.failed}</b></span><span class="${s.locked ? 'overdue' : ''}">บัญชีถูกล็อก <b>${s.locked}</b></span>
    <span>เปลี่ยนแปลงบัญชี/สิทธิ์ <b>${s.account_changes}</b></span><span>ส่งออกข้อมูล <b>${s.exports}</b></span><span>ลบข้อมูล <b>${s.deletes}</b></span>
    <span>Hash chain <b>${s.chainOk ? '✓ ครบถ้วน' : '✕ พบการแก้ไข'}</b></span></div>
    ${s.topActions?.length ? `<div class="note">การกระทำที่พบมาก: ${s.topActions.map((x) => `${esc(ACTION_TH[x.action] || x.action)} ${x.n}`).join(' · ')}</div>` : ''}`;
}
function sumAccess(s) {
  return `<div class="cmp-sum"><span>บัญชีทั้งหมด <b>${s.users}</b></span><span>ใช้งาน <b>${s.active}</b></span><span>ปิดแล้ว <b>${s.disabled}</b></span>
    <span>ผู้ใช้ส่วนกลาง <b>${s.central}</b></span>${Object.entries(s.byRole).map(([k, v]) => `<span>${esc(k)} <b>${v}</b></span>`).join('')}</div>
    ${s.noMfa.length ? `<div class="note overdue">ผู้ดูแลที่ยังไม่ตั้ง MFA: ${s.noMfa.map(esc).join(', ')}</div>` : ''}
    ${s.inactive.length ? `<div class="note overdue">ไม่ได้ใช้งานเกิน 90 วัน: ${s.inactive.map(esc).join(', ')}</div>` : ''}`;
}

async function cmpReview(head, kind, form = {}) {
  const canSave = kind === 'log' || isCentral();
  const from = form.from || '', to = form.to || '';
  const [sum, hist, users] = await Promise.all([
    api(`/compliance/review-summary?kind=${kind}${kind === 'log' && from ? `&from=${from}` : ''}${kind === 'log' && to ? `&to=${to}` : ''}`).then((r) => r.data),
    api(`/compliance/reviews?kind=${kind}`).then((r) => r.data),
    kind === 'access' ? api('/compliance/access').then((r) => r.data) : null]);
  const userTable = users ? `<div class="tblwrap"><table class="grid"><tr><th>ชื่อผู้ใช้</th><th>บทบาท</th><th>ขอบเขต</th><th>MFA</th><th>ล็อกอินล่าสุด</th><th>สถานะ</th></tr>
    ${users.map((u) => `<tr${u.disabled ? ' class="dim"' : ''}><td>${esc(u.username)}<div class="note">${esc(u.displayName)}</div></td><td>${esc(u.roleName)}</td><td class="note">${esc(u.scope)}</td>
      <td>${u.mfa ? '<span class="badge on">เปิดแล้ว</span>' : u.mfaRequired ? '<span class="badge warnb">ยังไม่ตั้ง</span>' : '–'}</td>
      <td>${u.lastLoginAt ? fmtDT(u.lastLoginAt) : 'ยังไม่เคย'}${u.inactive ? '<div class="note overdue">ไม่ใช้งานเกิน 90 วัน</div>' : ''}</td>
      <td>${u.disabled ? 'ปิดแล้ว' : 'ใช้งาน'}</td></tr>`).join('')}</table></div>` : '';
  main(`${head}
    <section class="box">
      <h2 class="sec">${kind === 'log' ? 'ทบทวน Audit Log' : 'ทบทวนสิทธิ์ผู้ใช้ (รายไตรมาส)'}</h2>
      <p class="note">${kind === 'log'
        ? 'ดูรายการใน Audit Log ของช่วงนี้ (หรือส่งออกเป็น Excel) ตรวจเหตุการณ์ผิดปกติ แล้วบันทึกผลด้านล่าง ระบบสรุปตัวเลขให้อัตโนมัติและเก็บไว้กับผลทบทวน'
        : 'ตรวจว่าแต่ละบัญชียังจำเป็นและได้สิทธิ์น้อยที่สุดเท่าที่ต้องใช้ ปรับสิทธิ์หรือปิดบัญชีที่เมนู ผู้ใช้ แล้วบันทึกผล'}</p>
      ${kind === 'log' ? `<form id="rvRange" class="filters"><label>ตั้งแต่ <input type="date" name="from" value="${esc(sum.from)}"></label>
        <label>ถึง <input type="date" name="to" value="${esc(sum.to)}"></label><button>สรุปใหม่</button>
        <a class="btnlink" href="#/audit?from=${esc(sum.from)}&to=${esc(sum.to)}T23:59:59">เปิด Audit Log ช่วงนี้ ›</a>
        <a class="btnlink" href="api/v1/compliance/audit-export?from=${esc(sum.from)}&to=${esc(sum.to)}">EXPORT EXCEL</a></form>`
        : `<div class="actions"><a class="btnlink" href="api/v1/compliance/access/export">EXPORT รายชื่อและสิทธิ์ (Excel)</a></div>`}
      ${kind === 'log' ? sumLog(sum) : sumAccess(sum)}
      ${userTable}
      ${canSave ? `<form id="rvForm" class="form">
        <label>สิ่งที่พบ / การดำเนินการ <textarea name="findings" rows="3" maxlength="4000" placeholder="${kind === 'log' ? 'เช่น รหัสผิดของ op1 5 ครั้ง ตรวจแล้วเป็นเจ้าของบัญชีลืมรหัส' : 'เช่น ปิดบัญชี temp.import, ลดสิทธิ์ user1 เป็นผู้ดู'}"></textarea></label>
        <label>หมายเหตุ <input name="note" maxlength="2000"></label>
        <label class="check"><input type="checkbox" name="confirm" value="1" required><span> ข้าพเจ้าได้ทบทวน${kind === 'log' ? ' Audit Log ช่วงนี้' : 'สิทธิ์ผู้ใช้ทุกบัญชี'}แล้ว</span></label>
        <div><button class="primary">บันทึกผลการทบทวน</button></div><div id="rvErr"></div></form>`
        : '<p class="note">การบันทึกผลทบทวนสิทธิ์ทำได้เฉพาะ Central Admin</p>'}
    </section>
    <h2 class="sec">ประวัติการทบทวน</h2>
    <section class="box">${hist.length ? `<div class="tblwrap"><table class="grid"><tr><th>บันทึกเมื่อ</th><th>ผู้ทบทวน</th>${kind === 'log' ? '<th>ช่วงที่ทบทวน</th>' : ''}<th>สิ่งที่พบ</th><th>หมายเหตุ</th></tr>
      ${hist.map((x) => `<tr><td>${fmtDT(x.reviewedAt)}</td><td>${esc(x.reviewedBy)}</td>${kind === 'log' ? `<td>${fmtD(x.from)} – ${fmtD(x.to)}<div class="note">${(x.summary.total || 0).toLocaleString('th-TH')} รายการ</div></td>` : ''}
        <td>${esc(x.findings) || '<span class="note">ไม่พบสิ่งผิดปกติ</span>'}</td><td>${esc(x.note)}</td></tr>`).join('')}</table></div>` : '<div class="note">ยังไม่มีการบันทึก</div>'}</section>`);
  if ($('rvRange')) {
    $('rvRange').onsubmit = (ev) => { ev.preventDefault(); const f = new FormData(ev.target); cmpReview(head, kind, { from: f.get('from'), to: f.get('to') }); };
  }
  if ($('rvForm')) {
    $('rvForm').onsubmit = async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      try {
        await api('/compliance/reviews', { method: 'POST', body: { kind, from: sum.from, to: sum.to, findings: f.get('findings'), note: f.get('note'), confirm: f.get('confirm') === '1' } });
        flash('บันทึกผลการทบทวนแล้ว');
        cmpReview(head, kind);
      } catch (e) { $('rvErr').innerHTML = errorBox(e); }
    };
  }
}

async function cmpActions(head) {
  const rows = (await api('/compliance/actions')).data;
  const open = rows.filter((x) => !['CLOSED', 'DEFERRED'].includes(x.status)).length;
  main(`${head}
    <div class="page-h"><h2 class="sec">ทะเบียนติดตาม Finding (Audit Action Tracker)</h2><div class="actions"><button class="primary" id="aaNew">+ เพิ่ม Finding</button></div></div>
    <p class="note">ค้างดำเนินการ ${open} จาก ${rows.length} รายการ · ขั้นตอน Open → In Progress → Pending Validation → Closed · ปิดได้เมื่อมีหลักฐานและผลทดสอบซ้ำ PASS</p>
    <section class="box"><div class="tblwrap"><table class="grid cmp-act"><tr><th>รหัส</th><th>Finding / Control</th><th>การแก้ไข</th><th>ผู้รับผิดชอบ</th><th>กำหนด</th><th>สถานะ</th><th></th></tr>
      ${rows.map((x) => `<tr><td class="mono">${esc(x.code)}<div class="sev-${esc(x.severity)} note">${esc(ASEV_TH[x.severity])}</div></td>
        <td>${esc(x.finding)}<div class="note">${esc(x.controlRef)}</div></td>
        <td>${esc(x.remediation)}<div class="note">${esc(ATYPE_TH[x.remediationType] || x.remediationType)}</div>${x.evidence ? `<div class="note">หลักฐาน: ${esc(x.evidence)}</div>` : ''}</td>
        <td>${esc(x.ownerRole)}</td>
        <td class="${x.overdue ? 'overdue' : ''}">${fmtD(x.dueDate)}${x.overdue ? '<div>เลยกำหนด</div>' : ''}</td>
        <td><b class="st-${esc(x.status)}">${esc(AST_TH[x.status])}</b>${x.retestDate ? `<div class="note">ทดสอบซ้ำ ${fmtD(x.retestDate)} ${esc(x.retestResult)}</div>` : ''}</td>
        <td><button type="button" data-aa="${x.actionId}">แก้ไข</button></td></tr>`).join('')}</table></div></section>`);
  const edit = (x = {}) => {
    const f = (k, label, v, extra = '') => `<label>${label} <input name="${k}" value="${esc(v ?? '')}" ${extra}></label>`;
    const ta = (k, label, v) => `<label>${label} <textarea name="${k}" rows="2">${esc(v ?? '')}</textarea></label>`;
    const sel = (k, label, list, v) => `<label>${label} <select name="${k}">${Object.entries(list).map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label>`;
    H.showDialog(`<h2>${x.code ? `แก้ไข ${esc(x.code)}` : 'เพิ่ม Finding'}</h2><div id="aaForm" class="form">
      ${ta('finding', 'Finding / สิ่งที่ตรวจพบ', x.finding)}
      <div class="row">${f('controlRef', 'Control อ้างอิง', x.controlRef, 'placeholder="เช่น CC6.1"')}${sel('severity', 'ระดับ', ASEV_TH, x.severity || 'MEDIUM')}</div>
      ${ta('rootCause', 'สาเหตุราก (Root cause)', x.rootCause)}
      ${ta('remediation', 'การแก้ไข (Remediation)', x.remediation)}
      <div class="row">${sel('remediationType', 'ประเภท', ATYPE_TH, x.remediationType || 'CORRECTIVE')}${f('ownerRole', 'ผู้รับผิดชอบ (ตำแหน่ง)', x.ownerRole)}${f('dueDate', 'กำหนดเสร็จ', x.dueDate, 'type="date"')}</div>
      <div class="row">${sel('status', 'สถานะ', AST_TH, x.status || 'OPEN')}${f('retestDate', 'วันที่ทดสอบซ้ำ', x.retestDate, 'type="date"')}${sel('retestResult', 'ผลทดสอบซ้ำ', { '': '–', PASS: 'PASS', FAIL: 'FAIL' }, x.retestResult || '')}</div>
      ${ta('evidence', 'หลักฐานการปิด (Evidence of closure)', x.evidence)}
      </div>`, [['save', 'บันทึก']]);
    H.onDialogClose(async (v) => {
      if (v !== 'save') return;
      const body = Object.fromEntries([...$('aaForm').querySelectorAll('[name]')].map((el) => [el.name, el.value]));
      for (const k of ['dueDate', 'retestDate']) if (!body[k]) body[k] = null;
      try {
        await api(x.actionId ? `/compliance/actions/${x.actionId}` : '/compliance/actions', { method: x.actionId ? 'PATCH' : 'POST', body });
        flash('บันทึกแล้ว');
        cmpActions(head);
      } catch (e) { flash(e.message, 'bad'); edit({ ...x, ...body }); }
    });
  };
  $('aaNew').onclick = () => edit();
  $('assetMain').querySelectorAll('[data-aa]').forEach((b) => { b.onclick = () => edit(rows.find((x) => String(x.actionId) === b.dataset.aa)); });
}

// ------------------------------------------------------------------ เบิก-ยืม-คืน (Inventory)
const ICAT_TH = { CCTV: 'CCTV', COMPUTER: 'Computer', NETWORK: 'Network', POWER: 'Power', ACCESSORY: 'Accessory', OTHER: 'อื่น ๆ' };
const ICAT_IC = { CCTV: '◉', COMPUTER: '▭', NETWORK: '⇄', POWER: '⚡', ACCESSORY: '✚', OTHER: '◇' };
const DOC_TH = { ISSUE: 'เบิก', BORROW: 'ยืม', RETURN: 'คืน' };
const RS_TH = { DRAFT: 'ร่าง', SUBMITTED: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', COMPLETED: 'จ่าย/รับแล้ว', RETURNED: 'คืนครบแล้ว', CANCELLED: 'ยกเลิก' };
const ACT_TH = { submit: 'ส่งอนุมัติ', approve: 'อนุมัติ', complete: 'จ่ายของ / รับของ', return: 'รับคืน (ยืม)', cancel: 'ยกเลิกเอกสาร' };
const rsBadge = (v) => `<span class="badge rs-${esc(v)}">${esc(RS_TH[v] || v)}</span>`;
st.cart = new Map(); // itemId → qty
function invTabs(key) {
  return `<div class="tabs">${[['cat', '#/inventory', 'คลังอุปกรณ์'], ['new', '#/inventory/new', `สร้างเอกสาร${st.cart.size ? ` (${st.cart.size})` : ''}`], ['docs', '#/inventory/docs', 'ประวัติเอกสาร']]
    .filter(([k]) => k !== 'new' || perm('inventory.request'))
    .map(([k, href, t]) => `<a class="btnlink ${k === key ? 'tabon' : ''}" href="${href}">${t}</a>`).join('')}</div>`;
}

async function inventoryPage(h) {
  setNav('inv');
  const qs = parseHashQuery(h);
  const cat = qs.get('category') || '';
  const params = new URLSearchParams({ activeOnly: perm('inventory.manage') ? 'false' : 'true' });
  if (cat) params.set('category', cat);
  if (qs.get('q')) params.set('q', qs.get('q'));
  if (qs.get('lowStock')) params.set('lowStock', 'true');
  const items = (await api(`/inventory/items?${params}`)).data;
  st.items = Object.fromEntries(items.map((i) => [i.itemId, i]));
  const canReq = perm('inventory.request');
  const canMng = perm('inventory.manage');
  main(`
    <div class="page-h"><h1>ระบบเบิก-ยืม-คืนอุปกรณ์</h1>${canMng ? '<button class="primary" id="itNew">+ เพิ่มอุปกรณ์ในคลัง</button>' : ''}</div>
    ${invTabs('cat')}
    <form id="itFilter" class="filters">
      <input type="search" name="q" placeholder="ค้นหารหัส / ชื่อ / ยี่ห้อ / รุ่น" value="${esc(qs.get('q') || '')}">
      <div class="chips">${['', ...Object.keys(ICAT_TH)].map((c) => `<a href="#/inventory${c ? `?category=${c}` : ''}" class="chip ${c === cat ? 'on' : ''}">${c ? `${ICAT_IC[c]} ${ICAT_TH[c]}` : 'ทั้งหมด'}</a>`).join('')}</div>
      <label class="toggle"><input type="checkbox" name="lowStock" value="true" ${qs.get('lowStock') ? 'checked' : ''}> เฉพาะใกล้หมด</label>
      <button class="primary">ค้นหา</button>
    </form>
    <div class="invwrap">
      <div class="itemgrid">${items.length ? items.map((i) => `
        <div class="itemcard ${i.isActive ? '' : 'off'}">
          <div class="ic cat-${esc(i.category)}">${ICAT_IC[i.category] || '◇'}</div>
          <div class="nm">${esc(i.itemName)}</div>
          <div class="note">${esc(i.itemCode)}${i.brand ? ` · ${esc(i.brand)}` : ''}${i.model ? ` ${esc(i.model)}` : ''}</div>
          <div class="stock ${i.lowStock ? 'low' : ''}">คงเหลือ <b>${i.stockQty}</b> ${esc(i.unit)}${i.lowStock ? ' · ใกล้หมด' : ''}${i.onLoan ? ` · ยืมอยู่ ${i.onLoan}` : ''}</div>
          ${canReq && i.isActive ? `<div class="stepper"><button type="button" data-dec="${i.itemId}">−</button><span>${st.cart.get(i.itemId) || 0}</span><button type="button" data-inc="${i.itemId}">+</button></div>` : ''}
          ${canMng ? `<div class="mini"><a href="#" data-rcv="${i.itemId}">รับเข้า</a> · <a href="#" data-adj="${i.itemId}">ปรับยอด</a> · <a href="#" data-edit="${i.itemId}">แก้ไข</a> · <a href="#" data-mv="${i.itemId}">ประวัติ</a></div>` : ''}
        </div>`).join('') : '<div class="empty">ยังไม่มีอุปกรณ์ในคลัง</div>'}</div>
      ${canReq ? `<aside class="cart box"><h2>รายการที่เลือก (${st.cart.size})</h2><div id="cartBody"></div></aside>` : ''}
    </div>`);
  const renderCart = () => {
    const box = $('cartBody');
    if (!box) return;
    const rows = [...st.cart].map(([id, n]) => ({ it: st.items[id] || st.cartInfo?.[id], n })).filter((x) => x.it);
    box.innerHTML = rows.length ? `${rows.map(({ it, n }) => `<div class="cartrow"><span>${esc(it.itemName)}</span><b>${n} ${esc(it.unit)}</b></div>`).join('')}
      <a class="btnlink primary" href="#/inventory/new">สร้างเอกสาร ›</a> <a href="#" id="cartClear" class="note">ล้าง</a>` : '<div class="note">กด + ที่อุปกรณ์เพื่อเลือก</div>';
    $('cartClear')?.addEventListener('click', (e) => { e.preventDefault(); st.cart.clear(); inventoryPage(h); });
  };
  st.cartInfo = { ...(st.cartInfo || {}), ...st.items };
  renderCart();
  const M = $('assetMain');
  M.querySelectorAll('[data-inc],[data-dec]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.inc || b.dataset.dec;
    const n = Math.max(0, (st.cart.get(id) || 0) + (b.dataset.inc ? 1 : -1));
    if (n) st.cart.set(id, n); else st.cart.delete(id);
    b.parentElement.querySelector('span').textContent = n;
    renderCart();
    M.querySelector('.tabs').outerHTML = invTabs('cat');
  }));
  $('itFilter').onsubmit = (ev) => {
    ev.preventDefault();
    const n = new URLSearchParams();
    for (const [k, v] of new FormData(ev.target)) if (v) n.set(k, v);
    if (cat) n.set('category', cat);
    location.hash = `#/inventory${n.toString() ? `?${n}` : ''}`;
  };
  const again = () => inventoryPage(h);
  if ($('itNew')) $('itNew').onclick = () => itemDialog(null, again);
  M.querySelectorAll('[data-edit]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); itemDialog(st.items[a.dataset.edit], again); }));
  M.querySelectorAll('[data-rcv],[data-adj]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); stockDialog(st.items[a.dataset.rcv || a.dataset.adj], a.dataset.rcv ? 'receive' : 'adjust', again); }));
  M.querySelectorAll('[data-mv]').forEach((a) => a.addEventListener('click', async (e) => {
    e.preventDefault();
    const it = st.items[a.dataset.mv];
    const mv = (await api(`/inventory/items/${it.itemId}/movements`)).data;
    const RS = { RECEIVE: 'รับเข้า', ISSUE: 'เบิก', BORROW: 'ยืม', RETURN: 'คืน', ADJUST: 'ปรับยอด' };
    H.showDialog(`<h2>ความเคลื่อนไหว ${esc(it.itemCode)} · ${esc(it.itemName)}</h2><div class="scroll"><table class="grid"><tr><th>เวลา</th><th>รายการ</th><th>จำนวน</th><th>คงเหลือ</th><th>เอกสาร / หมายเหตุ</th><th>โดย</th></tr>
      ${mv.map((m) => `<tr><td>${fmtDT(m.at)}</td><td>${RS[m.reason] || m.reason}</td><td>${m.qtyChange > 0 ? '+' : ''}${m.qtyChange}</td><td>${m.balance}</td>
        <td>${m.reqId ? `<a href="#/inventory/req/${m.reqId}">${esc(m.reqNo)}</a>` : esc(m.note)}</td><td>${esc(m.by || '')}</td></tr>`).join('')}</table></div>`);
  }));
}

function itemDialog(it, done, err = '', keep = null) {
  const k = keep || it || {};
  H.showDialog(`<h2>${it ? `แก้ไข ${esc(it.itemCode)}` : 'เพิ่มอุปกรณ์ในคลัง'}</h2><div class="form">
    <div class="row"><label>รหัส * <input type="text" id="iCode" value="${esc(k.itemCode || '')}" maxlength="50"></label>
      <label style="grid-column: span 2">ชื่ออุปกรณ์ * <input type="text" id="iName" value="${esc(k.itemName || '')}" maxlength="200"></label></div>
    <div class="row"><label>หมวด <select id="iCat">${opt(Object.keys(ICAT_TH), k.category || 'OTHER', ICAT_TH)}</select></label>
      <label>ยี่ห้อ <input type="text" id="iBrand" value="${esc(k.brand || '')}"></label><label>รุ่น <input type="text" id="iModel" value="${esc(k.model || '')}"></label></div>
    <div class="row"><label>หน่วยนับ <input type="text" id="iUnit" value="${esc(k.unit || 'ชิ้น')}"></label>
      <label>แจ้งเตือนเมื่อเหลือไม่เกิน <input type="number" id="iMin" min="0" value="${esc(k.minQty ?? 0)}"></label>
      ${it ? `<label class="toggle"><input type="checkbox" id="iActive" ${k.isActive === false ? '' : 'checked'}> เปิดใช้งาน</label>` : `<label>ยอดยกมา <input type="number" id="iStock" min="0" value="0"></label>`}</div>
    <label>หมายเหตุ <input type="text" id="iNote" value="${esc(k.note || '')}"></label>${err}</div>`, [['save', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    if (v !== 'save') return;
    const body = { itemCode: $('iCode').value.trim(), itemName: $('iName').value.trim(), category: $('iCat').value, brand: $('iBrand').value,
      model: $('iModel').value, unit: $('iUnit').value, minQty: Number($('iMin').value || 0), note: $('iNote').value };
    if (it) body.isActive = $('iActive').checked; else body.stockQty = Number($('iStock').value || 0);
    try {
      await api(it ? `/inventory/items/${it.itemId}` : '/inventory/items', { method: it ? 'PATCH' : 'POST', body });
      flash('บันทึกอุปกรณ์แล้ว'); done();
    } catch (er) { itemDialog(it, done, errorBox(er), { ...k, ...body }); }
  });
}
function stockDialog(it, mode, done, err = '') {
  H.showDialog(`<h2>${mode === 'receive' ? 'รับเข้าคลัง' : 'ปรับยอดตามการตรวจนับ'} — ${esc(it.itemName)}</h2><div class="form">
    <p class="note">คงเหลือในระบบ ${it.stockQty} ${esc(it.unit)}</p>
    <label>${mode === 'receive' ? 'จำนวนที่รับเข้า' : 'ยอดที่นับได้จริง'} <input type="number" id="sQty" min="0" value="${mode === 'receive' ? 1 : it.stockQty}"></label>
    <label>${mode === 'receive' ? 'อ้างอิง (เลข PO / ใบส่งของ)' : 'เหตุผล *'} <input type="text" id="sNote" maxlength="500"></label>${err}</div>`, [['ok', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    if (v !== 'ok') return;
    try {
      await api(`/inventory/items/${it.itemId}/${mode}`, { method: 'POST', body: { qty: Number($('sQty').value), note: $('sNote').value.trim() } });
      flash('บันทึกยอดแล้ว'); done();
    } catch (er) { stockDialog(it, mode, done, errorBox(er)); }
  });
}

async function reqForm(id) {
  setNav('inv');
  if (!perm('inventory.request')) { main('<div class="alert bad">สิทธิ์ไม่พอ</div>'); return; }
  const [ref, items, ex] = await Promise.all([loadRef(), api('/inventory/items?activeOnly=true').then((r) => r.data),
    id ? api(`/inventory/requisitions/${id}`).then((r) => r.data) : null]);
  const byId = Object.fromEntries(items.map((i) => [i.itemId, i]));
  let lines = ex ? ex.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, serialNo: l.serialNo, stkCode: l.stkCode, note: l.note }))
    : [...st.cart].map(([itemId, qty]) => ({ itemId, qty, serialNo: '', stkCode: '', note: '' }));
  const me = H.me();
  const v = (k, d = '') => esc(ex?.[k] ?? d);
  main(`
    <div class="page-h"><h1>${ex ? `แก้ไขเอกสาร ${esc(ex.reqNo)}` : 'สร้างเอกสาร เบิก / ยืม / คืน'}</h1></div>
    ${ex ? '' : invTabs('new')}
    <form id="rqForm" class="form wide" novalidate>
      <fieldset><legend>ข้อมูลเอกสาร</legend><div class="row">
        <label>ประเภท <select name="docType" ${ex ? 'disabled' : ''}>${opt(Object.keys(DOC_TH), ex?.docType || 'ISSUE', DOC_TH)}</select></label>
        <label>สถานที่ใช้งาน <select name="locationId">${locOptions(ref.locs, ex?.locationId || '')}</select></label>
        <label>หน่วยงาน <select name="orgUnitId">${refOptions(ref.orgs, 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, ex?.orgUnitId || '')}</select></label>
        <label>ผู้ขอ * <input name="requesterName" value="${v('requesterName', me.display_name || me.username)}" maxlength="150"></label>
        <label>ตำแหน่ง <input name="requesterPosition" value="${v('requesterPosition')}" maxlength="150"></label>
        <label>เบอร์โทร <input name="requesterPhone" value="${v('requesterPhone')}" maxlength="40"></label>
        <label>ต้องการใช้วันที่ <input type="date" name="neededDate" value="${v('neededDate')}"></label>
        <label class="due">กำหนดคืน (ยืม) <input type="date" name="dueDate" value="${v('dueDate')}"></label>
        <label class="span3">วัตถุประสงค์ <textarea name="purpose" rows="2" maxlength="2000">${v('purpose')}</textarea></label>
      </div><p class="note">เลขที่เอกสารออกอัตโนมัติ เช่น LCH-REQ-6912-001 = รหัสไซต์ · ประเภท · ปี พ.ศ. + เดือน · ลำดับ</p></fieldset>
      <fieldset><legend>รายการอุปกรณ์</legend><div id="rqLines"></div>
        <div class="inline"><select id="addItem"><option value="">— เพิ่มอุปกรณ์ —</option>${items.map((i) => `<option value="${i.itemId}">${esc(i.itemCode)} · ${esc(i.itemName)} (คงเหลือ ${i.stockQty})</option>`).join('')}</select></div>
      </fieldset>
      <div id="rqErr"></div>
      <div class="formbar"><button type="submit" data-submit="0">บันทึกร่าง</button><button type="submit" class="primary" data-submit="1">${ex?.status === 'SUBMITTED' ? 'บันทึก' : 'บันทึกและส่งอนุมัติ'}</button>
        <a class="btnlink" href="${ex ? `#/inventory/req/${ex.reqId}` : '#/inventory'}">ยกเลิก</a></div>
    </form>`);
  const f = $('rqForm');
  const syncDue = () => { f.querySelector('.due').hidden = f.docType.value !== 'BORROW'; };
  f.docType.onchange = syncDue; syncDue();
  const draw = () => {
    $('rqLines').innerHTML = lines.length ? `<div class="tblwrap"><table class="grid"><tr><th>#</th><th>อุปกรณ์</th><th>คงเหลือ</th><th>จำนวน</th><th>Serial No.</th><th>STK No.</th><th>หมายเหตุ</th><th></th></tr>
      ${lines.map((l, i) => { const it = byId[l.itemId]; return `<tr><td>${i + 1}</td><td>${esc(it?.itemName || '(ปิดใช้งาน)')}<div class="note">${esc(it?.itemCode || '')}</div></td>
        <td>${it ? `${it.stockQty} ${esc(it.unit)}` : ''}</td><td><input type="number" min="1" data-i="${i}" data-k="qty" value="${l.qty}" class="qty"></td>
        <td><input data-i="${i}" data-k="serialNo" value="${esc(l.serialNo)}"></td><td><input data-i="${i}" data-k="stkCode" value="${esc(l.stkCode)}"></td>
        <td><input data-i="${i}" data-k="note" value="${esc(l.note)}"></td><td><button type="button" data-rm="${i}">ลบ</button></td></tr>`; }).join('')}</table></div>`
      : '<div class="note">ยังไม่มีรายการ เลือกจากคลังอุปกรณ์หรือเพิ่มจากช่องด้านล่าง</div>';
    $('rqLines').querySelectorAll('input[data-i]').forEach((inp) => inp.addEventListener('input', () => {
      const l = lines[Number(inp.dataset.i)];
      l[inp.dataset.k] = inp.dataset.k === 'qty' ? Number(inp.value) : inp.value;
    }));
    $('rqLines').querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { lines.splice(Number(b.dataset.rm), 1); draw(); }));
  };
  draw();
  $('addItem').onchange = (e) => {
    const idv = e.target.value;
    if (!idv) return;
    const hit = lines.find((l) => l.itemId === idv);
    if (hit) hit.qty += 1; else lines.push({ itemId: idv, qty: 1, serialNo: '', stkCode: '', note: '' });
    e.target.value = '';
    draw();
  };
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const submit = ev.submitter?.dataset.submit === '1';
    const val = (n) => f[n].value.trim();
    const body = { docType: ex?.docType || val('docType'), locationId: val('locationId') || null, orgUnitId: val('orgUnitId') || null,
      requesterName: val('requesterName'), requesterPosition: val('requesterPosition'), requesterPhone: val('requesterPhone'),
      neededDate: val('neededDate') || null, dueDate: val('dueDate') || null, purpose: val('purpose'), lines };
    try {
      let out;
      if (ex) {
        out = (await api(`/inventory/requisitions/${ex.reqId}`, { method: 'PATCH', body: { ...body, version: ex.version } })).data;
        if (submit && out.status === 'DRAFT') out = (await api(`/inventory/requisitions/${ex.reqId}/actions/submit`, { method: 'POST', body: {} })).data;
      } else {
        out = (await api('/inventory/requisitions', { method: 'POST', body: { ...body, submit } })).data;
        st.cart.clear();
      }
      flash(`บันทึกเอกสาร ${out.reqNo} แล้ว`);
      location.hash = `#/inventory/req/${out.reqId}`;
    } catch (er) { $('rqErr').innerHTML = errorBox(er); }
  };
}

async function reqList(h) {
  setNav('inv');
  const qs = parseHashQuery(h);
  const p = new URLSearchParams();
  for (const k of ['status', 'docType', 'q', 'overdue', 'mine']) if (qs.get(k)) p.set(k, qs.get(k));
  const rows = (await api(`/inventory/requisitions?${p}`)).data;
  main(`
    <div class="page-h"><h1>ประวัติเอกสาร เบิก / ยืม / คืน</h1></div>
    ${invTabs('docs')}
    <form id="rqFilter" class="filters">
      <input type="search" name="q" placeholder="เลขที่เอกสาร / ผู้ขอ / วัตถุประสงค์" value="${esc(qs.get('q') || '')}">
      <select name="docType">${opt(Object.keys(DOC_TH), qs.get('docType'), DOC_TH, 'ทุกประเภท')}</select>
      <select name="status">${opt(Object.keys(RS_TH), qs.get('status'), RS_TH, 'ทุกสถานะ')}</select>
      <label class="toggle"><input type="checkbox" name="mine" value="true" ${qs.get('mine') ? 'checked' : ''}> ของฉัน</label>
      <label class="toggle"><input type="checkbox" name="overdue" value="true" ${qs.get('overdue') ? 'checked' : ''}> ยืมเกินกำหนด</label>
      <button class="primary">ค้นหา</button><a class="btnlink" href="#/inventory/docs">ล้าง</a>
    </form>
    ${rows.length ? `<div class="tblwrap"><table class="grid eq"><tr><th>เลขที่</th><th>ประเภท</th><th>ผู้ขอ</th><th>สถานที่</th><th>รายการ</th><th>สร้างเมื่อ</th><th>สถานะ</th><th></th></tr>
    ${rows.map((r) => `<tr data-go="${r.reqId}"><td class="mono"><a href="#/inventory/req/${r.reqId}">${esc(r.reqNo)}</a></td><td>${DOC_TH[r.docType]}</td>
      <td>${esc(r.requesterName)}</td><td>${esc(r.locationName || '–')}</td><td>${r.itemCount} รายการ / ${r.totalQty} ชิ้น</td><td class="note">${fmtDT(r.createdAt)}</td>
      <td>${rsBadge(r.status)}${r.docType === 'BORROW' && r.status === 'COMPLETED' && r.dueDate && r.dueDate < new Date().toISOString().slice(0, 10) ? ' <span class="badge cr-CRITICAL">เกินกำหนดคืน</span>' : ''}</td>
      <td><a class="btnlink" href="api/v1/inventory/requisitions/${r.reqId}/docx" download>Word</a></td></tr>`).join('')}</table></div>`
    : '<div class="empty">ยังไม่มีเอกสาร</div>'}`);
  $('rqFilter').onsubmit = (ev) => {
    ev.preventDefault();
    const n = new URLSearchParams();
    for (const [k, v] of new FormData(ev.target)) if (v) n.set(k, v);
    location.hash = `#/inventory/docs${n.toString() ? `?${n}` : ''}`;
  };
  $('assetMain').querySelectorAll('tr[data-go]').forEach((tr) => {
    tr.onclick = (ev) => { if (!ev.target.closest('a')) location.hash = `#/inventory/req/${tr.dataset.go}`; };
  });
}

async function reqDetail(id) {
  setNav('inv');
  const r = (await api(`/inventory/requisitions/${id}`)).data;
  const me = H.me();
  const canEdit = ['DRAFT', 'SUBMITTED'].includes(r.status) && (r.createdById === me.id || perm('inventory.manage'));
  const steps = [['สร้าง', r.createdAt, r.createdBy], ['อนุมัติ', r.approvedAt, r.approvedBy], [r.docType === 'RETURN' ? 'รับของ' : 'จ่ายของ', r.completedAt, r.completedBy],
    ...(r.docType === 'BORROW' ? [['รับคืน', r.returnedAt, '']] : [])];
  main(`
    <div class="crumb"><a href="#/inventory/docs">ประวัติเอกสาร</a> › ${esc(r.reqNo)}</div>
    <div class="page-h"><div><h1>${DOC_TH[r.docType]}อุปกรณ์ · <span class="mono">${esc(r.reqNo)}</span></h1><div class="sum">${rsBadge(r.status)}
      ${r.docType === 'BORROW' && r.dueDate ? `กำหนดคืน ${fmtD(r.dueDate)}` : ''}</div></div>
      <div class="actions">
        <a class="btnlink" href="api/v1/inventory/requisitions/${r.reqId}/docx" download>ดาวน์โหลด Word</a>
        ${canEdit ? `<a class="btnlink" href="#/inventory/req/${r.reqId}/edit">แก้ไข</a>` : ''}
        ${r.allowedActions.map((a) => `<button data-act="${a}" class="${a === 'cancel' ? 'danger' : 'primary'}">${ACT_TH[a]}</button>`).join('')}
      </div></div>
    <div class="cols"><section class="box"><h2>ผู้ขอ</h2><table class="kv">
      <tr><td>ชื่อ</td><td>${esc(r.requesterName)}</td></tr><tr><td>ตำแหน่ง</td><td>${esc(r.requesterPosition || '–')}</td></tr>
      <tr><td>โทร</td><td>${esc(r.requesterPhone || '–')}</td></tr><tr><td>หน่วยงาน</td><td>${esc(r.orgUnitName || '–')}</td></tr>
      <tr><td>สถานที่ใช้งาน</td><td>${esc(r.locationName || '–')}</td></tr><tr><td>ต้องการใช้</td><td>${fmtD(r.neededDate)}</td></tr>
      <tr><td>วัตถุประสงค์</td><td>${esc(r.purpose || '–')}</td></tr></table></section>
      <section class="box"><h2>ขั้นตอน</h2><ol class="steps">${steps.map(([t, at, by]) => `<li class="${at ? 'done' : ''}"><b>${t}</b> ${at ? `${fmtDT(at)}${by ? ` · ${esc(by)}` : ''}` : '<span class="note">รอ</span>'}</li>`).join('')}</ol></section></div>
    <section class="box"><h2>รายการอุปกรณ์</h2><div class="tblwrap"><table class="grid"><tr><th>#</th><th>รหัส</th><th>รายการ</th><th>ยี่ห้อ / รุ่น</th><th>จำนวน</th><th>Serial No.</th><th>STK No.</th><th>หมายเหตุ</th><th>คงเหลือในคลัง</th></tr>
      ${r.lines.map((l) => `<tr><td>${l.lineNo}</td><td class="mono">${esc(l.itemCode)}</td><td>${esc(l.itemName)}</td><td>${esc(l.brand)} ${esc(l.model)}</td>
        <td>${l.qty} ${esc(l.unit)}</td><td>${esc(l.serialNo)}</td><td>${esc(l.stkCode)}</td><td>${esc(l.note)}</td>
        <td class="${l.stockQty < l.qty && ['SUBMITTED', 'APPROVED'].includes(r.status) && r.docType !== 'RETURN' ? 'lowcell' : ''}">${l.stockQty}</td></tr>`).join('')}</table></div></section>
    <div id="rqActErr"></div>`);
  $('assetMain').querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
    const a = b.dataset.act;
    if (a === 'cancel' && !confirm(`ยกเลิกเอกสาร ${r.reqNo}?`)) return;
    if (a === 'complete' && !confirm(r.docType === 'RETURN' ? 'ยืนยันรับของเข้าคลัง (เพิ่มสต็อก)?' : 'ยืนยันจ่ายของ (ตัดสต็อก)?')) return;
    try {
      await api(`/inventory/requisitions/${r.reqId}/actions/${a}`, { method: 'POST', body: { version: r.version } });
      flash(`${ACT_TH[a]}แล้ว`);
      reqDetail(id);
    } catch (er) { $('rqActErr').innerHTML = errorBox(er); }
  }));
}

// ------------------------------------------------------------------ ผู้ช่วย AI (FR-48) — ผลจาก AI เป็นฉบับร่าง ผู้ใช้ต้องยืนยันเสมอ
const AI_TABS = [['ask', 'ถาม-ตอบ', 'qa'], ['summary', 'สรุปผู้บริหาร', 'summary'], ['excel', 'จับคู่คอลัมน์ Excel', 'excel_map'], ['plan', 'อ่านผังจากภาพ', 'plan_vision'], ['settings', 'ตั้งค่า', null]];
async function aiPage(h) {
  setNav('ai');
  const s = (await api('/ai/status')).data;
  const usable = AI_TABS.filter(([, , f]) => (f ? s.features[f].allowed : s.canManage));
  if (!usable.length) { main('<div class="alert bad">บัญชีนี้ไม่มีฟีเจอร์ AI ที่ใช้ได้</div>'); return; }
  const tab = usable.some(([k]) => k === parseHashQuery(h).get('tab')) ? parseHashQuery(h).get('tab') : usable[0][0];
  const head = `<div class="page-h"><h1>ผู้ช่วย AI</h1></div>
    ${s.configured ? '' : '<p class="note"><b>ยังไม่ได้เชื่อมต่อโมเดล AI</b> (ผู้ดูแลระบบต้องตั้ง AI_BASE_URL และ AI_MODEL)</p>'}
    <div class="tabs">${usable.map(([k, t]) => `<a class="btnlink ${k === tab ? 'tabon' : ''}" href="#/ai?tab=${k}">${t}</a>`).join('')}</div>`;
  const f = AI_TABS.find(([k]) => k === tab)[2];
  if (f && !s.features[f].enabled) {
    main(`${head}<div class="alert">ฟีเจอร์ "${esc(s.features[f].name)}" ปิดอยู่ ${s.canManage ? 'เปิดได้ที่แท็บ "ตั้งค่า"' : 'ติดต่อ Central Admin'} · งานทุกอย่างยังทำด้วยมือได้ตามปกติ</div>`);
    return;
  }
  if (tab === 'ask') return aiAsk(head);
  if (tab === 'summary') return aiSummary(head);
  if (tab === 'excel') return aiExcel(head);
  if (tab === 'plan') return aiPlan(head);
  return aiSettings(head, s);
}
async function aiPost(path, form) {
  const res = await fetch(`api/v1${path}`, { method: 'POST', headers: { 'X-Requested-With': 'cctv3d' }, credentials: 'same-origin', body: form });
  if (res.status === 401) H.onUnauthorized();
  if (!res.ok) { const j = await res.json().catch(() => null); throw Object.assign(new Error(j?.error?.message || `HTTP ${res.status}`), { status: res.status }); }
  return res;
}
function aiSettings(head, s) {
  main(`${head}<div class="tblwrap"><table class="grid"><thead><tr><th>ฟีเจอร์</th><th>สถานะ</th><th></th></tr></thead><tbody>
    ${Object.entries(s.features).map(([k, f]) => `<tr><td>${esc(f.name)}</td><td>${f.enabled ? '<span class="badge op-ONLINE">เปิด</span>' : '<span class="badge">ปิด</span>'}</td>
      <td><button type="button" data-ai-toggle="${k}" data-on="${f.enabled ? '0' : '1'}">${f.enabled ? 'ปิด' : 'เปิด'}</button></td></tr>`).join('')}
    </tbody></table></div><p class="note">ปิดแล้วมีผลทันทีทุกคน และบันทึก Audit</p><div id="aiSetErr"></div>`);
  document.querySelectorAll('[data-ai-toggle]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/ai/settings/${b.dataset.aiToggle}`, { method: 'PATCH', body: { enabled: b.dataset.on === '1' } }); flash('บันทึกแล้ว'); route('#/ai?tab=settings'); } catch (e) { $('aiSetErr').innerHTML = errorBox(e); }
  }));
}
const AI_CHAT_KEY = 'sats.aiChat';
const AI_SUGGEST = ['ภาพรวมครุภัณฑ์ทั้งหมดมีเท่าไร', 'ตอนนี้มีอุปกรณ์ดับอยู่ที่ไหนบ้าง', 'License ที่จะหมดใน 30 วันมีกี่รายการ', 'ค้นหาซอฟต์แวร์ Microsoft Office'];
function aiChatLoad() { try { const v = JSON.parse(sessionStorage.getItem(AI_CHAT_KEY) || '[]'); return Array.isArray(v) ? v.slice(-40) : []; } catch { return []; } }
function aiChatSave(msgs) { try { sessionStorage.setItem(AI_CHAT_KEY, JSON.stringify(msgs.slice(-40))); } catch { /* ไม่บันทึกก็ใช้งานได้ */ } }
function aiMsgHtml(m) {
  if (m.role === 'user') return `<div class="chat-msg me"><div class="bubble">${esc(m.content)}</div></div>`;
  if (m.error) return `<div class="chat-msg ai"><div class="bubble err">${esc(m.content)}</div></div>`;
  const meta = m.meta || {};
  const check = meta.tool && meta.tool !== 'none'
    ? (meta.verified ? '<span class="ok-t">✓ ตัวเลขตรงกับข้อมูลในระบบ</span>' : `<span class="warn-t">⚠ ตัวเลข ${esc((meta.unknownNumbers || []).join(', '))} ไม่พบในข้อมูลที่ดึงมา ตรวจก่อนใช้</span>`)
    : '';
  const src = meta.toolName ? `ข้อมูลจาก: ${esc(meta.toolName)}` : '';
  return `<div class="chat-msg ai"><img class="avatar" src="img/ai-avatar.png" alt="" width="34" height="34"><div class="bubble"><div class="txt">${esc(m.content)}</div>
    ${check || src ? `<div class="chat-meta">${[check, src].filter(Boolean).join(' · ')}</div>` : ''}</div></div>`;
}
function aiAsk(head) {
  const msgs = aiChatLoad();
  main(`${head}<div class="chat-wrap">
    <div class="chat-log" id="aiLog" aria-live="polite"></div>
    <form id="aiAskF" class="chat-in">
      <textarea id="aiQ" rows="1" maxlength="500" placeholder="พิมพ์คำถาม เช่น กระบี่มีกล้องดับกี่ตัว" aria-label="คำถามถึงผู้ช่วย AI"></textarea>
      <button type="submit" class="primary" id="aiSend">ส่ง</button>
      <button type="button" id="aiClear" title="ล้างบทสนทนา">ล้าง</button>
    </form>
    <div class="note">Enter ส่ง · Shift+Enter ขึ้นบรรทัดใหม่ · บทสนทนาเก็บในแท็บนี้เท่านั้น ปิดแท็บแล้วหายไป · AI ตอบจากข้อมูลตามสิทธิ์ของคุณ</div></div>`);
  const log = $('aiLog'), input = $('aiQ'), send = $('aiSend');
  const render = (typing = false) => {
    log.innerHTML = msgs.length
      ? msgs.map(aiMsgHtml).join('') + (typing ? '<div class="chat-msg ai"><img class="avatar" src="img/ai-avatar.png" alt="" width="34" height="34"><div class="bubble typing"><span></span><span></span><span></span></div></div>' : '')
      : `<div class="chat-empty"><img class="mascot" src="img/ai-mascot.png" alt="ผู้ช่วย AI ของระบบ SATS" width="150" height="164"><p>สวัสดีครับ ผมคือผู้ช่วยของระบบ SATS ถามเรื่องครุภัณฑ์ อุปกรณ์ที่ดับ หรือ License ได้เลย</p>
          <div class="chips">${AI_SUGGEST.map((t) => `<button type="button" class="chip" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`;
    log.scrollTop = log.scrollHeight;
    log.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => ask(b.dataset.q)));
  };
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; };
  let busy = false;
  async function ask(text) {
    const question = String(text || '').trim();
    if (!question || busy) return;
    busy = true; send.disabled = true;
    const history = msgs.filter((m) => !m.error).slice(-6).map((m) => ({ role: m.role, content: m.content }));
    msgs.push({ role: 'user', content: question });
    input.value = ''; grow(); render(true);
    try {
      const d = (await api('/ai/ask', { method: 'POST', body: { question, history } })).data;
      msgs.push({ role: 'assistant', content: d.answer, meta: { tool: d.tool, toolName: d.toolName, verified: d.verified, unknownNumbers: d.unknownNumbers } });
    } catch (e) {
      msgs.push({ role: 'assistant', error: true, content: e?.message || 'เรียกผู้ช่วย AI ไม่สำเร็จ' });
    }
    aiChatSave(msgs); busy = false; send.disabled = false; render(); input.focus();
  }
  $('aiAskF').addEventListener('submit', (ev) => { ev.preventDefault(); ask(input.value); });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); ask(input.value); } });
  input.addEventListener('input', grow);
  $('aiClear').addEventListener('click', () => { msgs.length = 0; aiChatSave(msgs); render(); input.focus(); });
  render(); input.focus();
}
async function aiSummary(head) {
  main(`${head}<button id="aiSumB" type="button">สร้างสรุปจากข้อมูลล่าสุด</button><div id="aiSum"></div>`);
  $('aiSumB').addEventListener('click', async () => {
    $('aiSum').innerHTML = '<div class="note">กำลังสรุป…</div>';
    try {
      const d = (await api('/ai/summary')).data;
      $('aiSum').innerHTML = `<div class="cmp-card ${d.fallback ? 'warn' : 'ok'}"><div style="white-space:pre-wrap">${esc(d.text)}</div>
        <div class="note">${d.fallback ? '⚠ ข้อความจาก AI มีตัวเลขที่ไม่ตรงข้อมูล ระบบจึงแสดงสรุปจากแม่แบบแทน' : '✓ ตัวเลขทุกตัวตรงกับข้อมูลในระบบ'} · ${fmtDT(d.at)} · โมเดล ${esc(d.model)}</div>
        <div class="tblwrap"><table class="grid"><tbody>${d.facts.map((x) => `<tr><td>${esc(x.label)}</td><td style="text-align:right">${Number(x.value).toLocaleString('th-TH')}</td></tr>`).join('')}</tbody></table></div></div>`;
    } catch (e) { $('aiSum').innerHTML = errorBox(e); }
  });
}
function aiExcel(head) {
  const central = isCentral();
  main(`${head}<p class="note">ใช้เมื่อไฟล์ Excel ของจังหวัดตั้งชื่อหัวคอลัมน์ไม่ตรงแบบฟอร์ม ระบบจับคู่ด้วยพจนานุกรมก่อน ส่วนที่ไม่รู้จักให้ AI เสนอ (ส่งเฉพาะชื่อหัวคอลัมน์และรูปแบบค่า ไม่ส่งข้อมูลจริง)
    แล้วคุณตรวจและแก้การจับคู่ จากนั้นดาวน์โหลดไฟล์ที่จับคู่แล้วไปนำเข้าที่หน้าทะเบียนตามปกติ</p>
    <form id="aiXF" class="airow"><select id="aiXK"><option value="equipment">ทะเบียนครุภัณฑ์</option>${central ? '<option value="software">ทะเบียนซอฟต์แวร์ / License</option>' : ''}</select>
    <input type="file" id="aiXFile" accept=".xlsx" required><button type="submit">วิเคราะห์หัวคอลัมน์</button></form><div id="aiXOut"></div>`);
  let file = null, kind = 'equipment';
  $('aiXF').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    file = $('aiXFile').files[0]; kind = $('aiXK').value;
    const fd = new FormData(); fd.append('kind', kind); fd.append('file', file);
    $('aiXOut').innerHTML = '<div class="note">กำลังวิเคราะห์…</div>';
    try {
      const d = (await api('/ai/excel-map', { method: 'POST', form: fd })).data;
      const opts = (sel) => `<option value="">— ไม่นำเข้า —</option>${d.targets.map((t) => `<option value="${esc(t.key)}" ${t.key === sel ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}`;
      const src = (c) => (c.password ? '<span class="badge op-OFFLINE">รหัสผ่าน · ล้างทิ้ง</span>' : c.source === 'dictionary' ? '<span class="badge op-ONLINE">พจนานุกรม</span>'
        : c.source === 'ai' ? `<span class="badge ${c.unsure ? 'op-WARNING' : 'on'}">AI ${Math.round((c.confidence || 0) * 100)}%</span>` : '<span class="badge">ไม่รู้จัก</span>');
      $('aiXOut').innerHTML = `<p class="note">ชีต "${esc(d.sheet)}" หัวตารางแถวที่ ${d.headerRow}</p>
        <div class="tblwrap"><table class="grid"><thead><tr><th>คอลัมน์ในไฟล์</th><th>ค่าตัวอย่าง (รูปแบบ)</th><th>ที่มา</th><th>จับคู่กับ</th></tr></thead><tbody>
        ${d.columns.map((c) => `<tr><td>${esc(c.header)}</td><td class="note">${esc((c.samples || []).join(' · '))}</td><td>${src(c)}</td>
          <td>${c.password ? '—' : `<select data-col="${c.index}">${opts(c.key)}</select>`}</td></tr>`).join('')}</tbody></table></div>
        <button id="aiXApply" type="button">ยืนยันการจับคู่และดาวน์โหลดไฟล์</button> <a class="btnlink" href="${kind === 'software' ? '#/software' : '#/equipment'}">ไปหน้านำเข้า ›</a><div id="aiXErr"></div>`;
      $('aiXApply').addEventListener('click', async () => {
        const mapping = {};
        document.querySelectorAll('[data-col]').forEach((s2) => { mapping[s2.dataset.col] = s2.value || null; });
        const keys = Object.values(mapping).filter(Boolean);
        if (new Set(keys).size !== keys.length) { $('aiXErr').innerHTML = '<div class="alert bad">มีช่องข้อมูลเดียวกันถูกเลือกซ้ำ</div>'; return; }
        const fd2 = new FormData(); fd2.append('kind', kind); fd2.append('mapping', JSON.stringify(mapping)); fd2.append('file', file);
        try {
          const blob = await (await aiPost('/ai/excel-map/apply', fd2)).blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = file.name.replace(/\.xlsx$/i, '') + '-จับคู่แล้ว.xlsx'; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          flash('ดาวน์โหลดไฟล์แล้ว นำไปนำเข้าที่หน้าทะเบียนได้เลย');
        } catch (e) { $('aiXErr').innerHTML = errorBox(e); }
      });
    } catch (e) { $('aiXOut').innerHTML = errorBox(e); }
  });
}
function aiPlan(head) {
  main(`${head}<p class="note">ใช้กับผังที่ไม่ได้มาจาก AutoCAD (สแกน ภาพถ่าย วาดมือ) <b>ตัดเฉพาะส่วนผัง ไม่รวมตารางที่มี IP</b> · AI เสนอจุดฉบับร่าง ลากปรับตำแหน่ง แก้เลขจุด หรือลบได้ แล้วดาวน์โหลดเป็น CSV (x, y เป็นเมตร) ไปกรอกแบบฟอร์มนำเข้า</p>
    <form id="aiPF" class="airow"><input type="file" id="aiPFile" accept="image/png,image/jpeg" required>
    <label>ความกว้างผังจริง <input id="aiPW" type="number" min="1" step="0.1" value="40" style="width:80px"> ม.</label>
    <label>โซน <input id="aiPZ" placeholder="เช่น 1A2" style="width:80px"></label><button type="submit">อ่านผัง</button></form><div id="aiPOut"></div>`);
  $('aiPF').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const file = $('aiPFile').files[0];
    const fd = new FormData(); fd.append('image', file);
    $('aiPOut').innerHTML = '<div class="note">กำลังอ่านผัง (อาจใช้เวลาหลายนาที)…</div>';
    try {
      const d = (await api('/ai/plan-points', { method: 'POST', form: fd })).data;
      let pts = d.points.map((p) => ({ ...p }));
      const url = URL.createObjectURL(file);
      $('aiPOut').innerHTML = `<p class="note">พบ ${pts.length} จุด ${d.zones.length} โซน · ลากจุดเพื่อย้าย ดับเบิลคลิกเพื่อแก้เลข · โมเดล ${esc(d.model)}</p>
        <div id="aiPWrap" style="position:relative;display:inline-block;max-width:100%"><img id="aiPImg" src="${url}" style="max-width:100%;display:block"></div>
        <div><button id="aiPCsv" type="button">ยืนยันและดาวน์โหลด CSV</button></div><div id="aiPList"></div>`;
      const wrap = $('aiPWrap');
      const draw = () => {
        wrap.querySelectorAll('.aipt').forEach((n) => n.remove());
        d.zones.forEach((z) => wrap.insertAdjacentHTML('beforeend', `<span class="aipt" style="position:absolute;left:${z.x * 100}%;top:${z.y * 100}%;transform:translate(-50%,-50%);background:#ffe8b0;border:1px solid #c0620a;border-radius:4px;padding:0 4px;font-size:11px;pointer-events:none">${esc(z.label)}</span>`));
        pts.forEach((p, i) => wrap.insertAdjacentHTML('beforeend', `<span class="aipt" data-i="${i}" title="ลากเพื่อย้าย ดับเบิลคลิกเพื่อแก้" style="position:absolute;left:${p.x * 100}%;top:${p.y * 100}%;transform:translate(-50%,-50%);background:#11505e;color:#fff;border-radius:10px;min-width:18px;padding:0 4px;text-align:center;font-size:11px;cursor:move;touch-action:none">${esc(p.label)}</span>`));
        $('aiPList').innerHTML = `<div class="tblwrap"><table class="grid"><thead><tr><th>จุด</th><th>x (ม.)</th><th>y (ม.)</th><th></th></tr></thead><tbody>${pts.map((p, i) => {
          const W = Number($('aiPW').value) || 1, img = $('aiPImg'), H2 = W * (img.naturalHeight / img.naturalWidth || 1);
          return `<tr><td>${esc(p.label)}</td><td style="text-align:right">${(p.x * W).toFixed(2)}</td><td style="text-align:right">${(p.y * H2).toFixed(2)}</td><td><button type="button" data-del="${i}">ลบ</button></td></tr>`;
        }).join('')}</tbody></table></div>`;
        $('aiPList').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { pts.splice(Number(b.dataset.del), 1); draw(); }));
      };
      $('aiPImg').addEventListener('load', draw);
      $('aiPW').addEventListener('input', draw);
      wrap.addEventListener('pointerdown', (e) => {
        const el = e.target.closest('[data-i]'); if (!el) return;
        e.preventDefault();
        const i = Number(el.dataset.i), r = wrap.getBoundingClientRect();
        const move = (m) => { pts[i].x = Math.max(0, Math.min(1, (m.clientX - r.left) / r.width)); pts[i].y = Math.max(0, Math.min(1, (m.clientY - r.top) / r.height)); el.style.left = `${pts[i].x * 100}%`; el.style.top = `${pts[i].y * 100}%`; };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); draw(); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      });
      wrap.addEventListener('dblclick', (e) => {
        const el = e.target.closest('[data-i]'); if (!el) return;
        const v = prompt('เลขจุด', pts[Number(el.dataset.i)].label);
        if (v !== null && v.trim()) { pts[Number(el.dataset.i)].label = v.trim().slice(0, 20); draw(); }
      });
      $('aiPCsv').addEventListener('click', () => {
        const W = Number($('aiPW').value) || 1, img = $('aiPImg'), H2 = W * (img.naturalHeight / img.naturalWidth || 1), zone = $('aiPZ').value.trim();
        const rows = [['โซน', 'จุด', 'x (ม.)', 'y (ม.)'], ...pts.map((p) => [zone, p.label, (p.x * W).toFixed(2), (p.y * H2).toFixed(2)])];
        const blob = new Blob(['\ufeff' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')], { type: 'text/csv' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'จุดจากผัง.csv'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      });
    } catch (e) { $('aiPOut').innerHTML = errorBox(e); }
  });
}

// ------------------------------------------------------------------ เส้นทาง
const UUID_RE = '[0-9a-fA-F-]{36}';
/** คืน true ถ้าเป็นเส้นทางของโมดูลสินทรัพย์ */
// ================================================================== แจ้งปัญหาเครื่อง (Service Desk · FR-49)
const TK_BADGE = { NEW: 'op-OFFLINE', ASSIGNED: 'op-WARNING', IN_PROGRESS: 'op-WARNING', WAITING: 'op-WARNING', RESOLVED: 'op-ONLINE', CLOSED: 'op-ONLINE', CANCELLED: '' };
const TK_PRI = { CRITICAL: 'op-OFFLINE', HIGH: 'op-OFFLINE', MEDIUM: '', LOW: '' };
let tkMetaCache = null;
const tkMeta = async () => (tkMetaCache ||= (await api('/tickets/meta')).data);
const tkBadge = (t) => `<span class="badge ${TK_BADGE[t.status] || ''}">${esc(t.statusName)}</span>`;
const tkPri = (t) => `<span class="badge ${TK_PRI[t.priority] || ''}">${esc(t.priorityName)}</span>`;
function tkTabs(active) {
  return `<div class="tabs">${[['queue', '#/tickets', 'คิวงาน'], ['new', '#/tickets/new', '+ รับแจ้ง (โทรศัพท์/walk-in)'], ['stickers', '#/tickets/stickers', 'พิมพ์สติกเกอร์ QR'],
    ...(isCentral() ? [['staff', '#/tickets/staff', 'ผู้ใช้เครื่อง (พอร์ทัล)']] : [])]
    .map(([k, href, t]) => `<a class="btnlink ${k === active ? 'tabon' : ''}" href="${href}">${t}</a>`).join('')}</div>`;
}
// ------------------------------------------------------------------ แจ้งเตือนใบแจ้งใหม่ถึง Central Admin
// ถามเซิร์ฟเวอร์ทุก 30 วินาทีขณะเปิดระบบอยู่ · มีเรื่องใหม่ = กล่องแจ้งเตือนมุมขวาบน + แจ้งเตือนเดสก์ท็อป (ถ้าอนุญาต) + ตัวเลขที่เมนู
const TK_ALERT_KEY = 'sats.tkAlertSince';
const tkAlert = { timer: null, user: null };
function startTicketAlerts() {
  const me = H.me();
  if (tkAlert.timer && tkAlert.user === me.id) return;
  clearInterval(tkAlert.timer);
  tkAlert.user = me.id;
  const key = `${TK_ALERT_KEY}.${me.id}`;
  let since = null;
  try { since = localStorage.getItem(key); } catch { /* ไม่มีที่เก็บก็ใช้เวลาปัจจุบัน */ }
  if (!since) since = new Date().toISOString();
  const tick = async () => {
    if (!H.me() || H.me().id !== tkAlert.user) { clearInterval(tkAlert.timer); tkAlert.timer = null; return; }
    try {
      const r = await api(`/tickets/alerts?since=${encodeURIComponent(since)}`);
      since = r.meta.now || new Date().toISOString();
      try { localStorage.setItem(key, since); } catch { /* ข้าม */ }
      if (r.data.length) {
        showTicketToast(r.data);
        api('/tickets/stats').then((x) => { const b = $('navTk'); if (b) { b.textContent = x.data.newCount; b.hidden = !x.data.newCount; } }).catch(() => {});
      }
    } catch { /* ออฟไลน์ชั่วคราว ลองรอบหน้า */ }
  };
  tick();
  tkAlert.timer = setInterval(tick, 30000);
}
function showTicketToast(items) {
  let box = $('tkToasts');
  if (!box) { box = document.createElement('div'); box.id = 'tkToasts'; box.setAttribute('aria-live', 'assertive'); document.body.appendChild(box); }
  const urgent = items.some((t) => ['HIGH', 'CRITICAL'].includes(t.priority));
  const el = document.createElement('div');
  el.className = `tk-toast ${urgent ? 'urgent' : ''}`;
  el.innerHTML = `<button type="button" class="x" aria-label="ปิด">×</button><b>🛠 ใบแจ้งปัญหาเครื่องใหม่ ${items.length} เรื่อง</b>
    ${items.slice(0, 3).map((t) => `<a href="#/tickets/${t.ticketId}"><span class="badge ${TK_PRI[t.priority] || ''}">${esc(t.priorityName)}</span> ${esc(t.ticketNo)} · ${esc(t.categoryName)}
      <span class="note">${esc(t.assetTag || 'ไม่ระบุเครื่อง')}${t.locationName ? ` · ${esc(t.locationName)}` : ''}${t.provinceName ? ` · ${esc(t.provinceName)}` : ''}</span></a>`).join('')}
    ${items.length > 3 ? `<a href="#/tickets?status=NEW">ดูทั้งหมด ›</a>` : ''}`;
  el.querySelector('.x').addEventListener('click', () => el.remove());
  el.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => el.remove()));
  box.prepend(el);
  setTimeout(() => el.remove(), urgent ? 120000 : 30000);
  try {
    if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
      const t = items[0];
      const n = new Notification(`SATS · ใบแจ้งปัญหาเครื่องใหม่ ${items.length} เรื่อง`, { body: `${t.ticketNo} · ${t.priorityName} · ${t.categoryName} · ${t.assetTag || ''}`, icon: 'img/treasury-logo.png', tag: 'sats-ticket' });
      n.onclick = () => { window.focus(); location.hash = items.length === 1 ? `#/tickets/${t.ticketId}` : '#/tickets?status=NEW'; n.close(); };
    }
  } catch { /* เบราว์เซอร์ไม่รองรับ */ }
}

async function ticketList(h) {
  setNav('tk');
  const qs = parseHashQuery(h);
  const status = qs.get('status') || 'OPEN', term = qs.get('q') || '', mine = qs.get('mine') === '1';
  const [meta, stats, list, regPending] = await Promise.all([tkMeta(), api('/tickets/stats'), api(`/tickets?${new URLSearchParams({ status, q: term, ...(mine ? { mine: '1' } : {}) })}`),
    isCentral() ? api('/staff?reg=PENDING&q=').then((x) => x.meta.pending).catch(() => 0) : 0]);
  const st = stats.data.byStatus;
  const chip = (k, label, n) => `<a class="btnlink ${status === k ? 'tabon' : ''}" href="#/tickets?status=${k}${mine ? '&mine=1' : ''}">${label} <b>${n}</b></a>`;
  main(`<div class="page-h"><h1>แจ้งปัญหาเครื่อง</h1></div>
    ${meta.canHandle ? tkTabs('queue') : ''}
    <div class="airow">${chip('OPEN', 'งานค้างทั้งหมด', stats.data.open)}${chip('NEW', 'รอรับเรื่อง', st.NEW)}${chip('IN_PROGRESS', 'กำลังดำเนินการ', st.IN_PROGRESS)}
      ${chip('WAITING', 'รออะไหล่/ผู้ใช้', st.WAITING)}${chip('RESOLVED', isCentral() ? 'รออนุมัติปิดงาน' : 'แก้ไขแล้ว รออนุมัติ', st.RESOLVED)}${chip('CLOSED', 'ปิดงาน', st.CLOSED)}</div>
    <form id="tkF" class="airow"><input id="tkQ" value="${esc(term)}" placeholder="ค้นหาเลขที่ใบแจ้ง เลขครุภัณฑ์ ชื่อผู้แจ้ง อาการ" style="flex:1;min-width:220px">
      ${meta.canHandle ? `<label><input type="checkbox" id="tkMine" ${mine ? 'checked' : ''}> เฉพาะงานของฉัน</label>` : ''}<button type="submit">ค้นหา</button></form>
    ${isCentral() && 'Notification' in window && Notification.permission === 'default' ? '<div class="alert">รับแจ้งเตือนบนเดสก์ท็อปเมื่อมีใบแจ้งใหม่ แม้เปิดหน้าอื่นอยู่ <button type="button" id="tkNotif">เปิดการแจ้งเตือน</button></div>' : ''}
    ${stats.data.urgentOpen ? `<div class="alert bad">มีเรื่องเร่งด่วน/วิกฤตค้างอยู่ ${stats.data.urgentOpen} เรื่อง</div>` : ''}
    ${regPending ? `<div class="alert">มีคำขอลงทะเบียนเจ้าหน้าที่แจ้งซ่อมรออนุมัติ ${regPending} คน · <a href="#/tickets/staff">ตรวจและอนุมัติ ›</a></div>` : ''}
    ${list.data.length ? `<div class="tblwrap"><table class="grid"><thead><tr><th>เลขที่</th><th>สถานะ</th><th>ความเร่งด่วน</th><th>เครื่อง</th><th>อาการ</th><th>ผู้แจ้ง</th><th>ช่องทาง</th><th>ผู้รับผิดชอบ</th><th>เวลาแจ้ง</th></tr></thead><tbody>
      ${list.data.map((t) => `<tr class="click" data-href="#/tickets/${t.ticketId}"><td><a href="#/tickets/${t.ticketId}">${esc(t.ticketNo)}</a></td><td>${tkBadge(t)}</td><td>${tkPri(t)}</td>
        <td>${t.equipment ? `${esc(t.equipment.assetTag)}<div class="note">${esc(t.equipment.equipmentName || '')}${t.equipment.locationName ? ` · ${esc(t.equipment.locationName)}` : ''}</div>` : `<span class="note">${esc(t.assetTagText || 'ไม่ระบุเครื่อง')}</span>`}</td>
        <td><span class="badge">${esc(t.categoryName)}</span> ${esc(t.symptom.slice(0, 90))}${t.symptom.length > 90 ? '…' : ''}</td>
        <td>${esc(t.reporterName)}<div class="note">${esc(t.reporterUnit || '')}</div></td><td>${esc(t.channelName)}</td><td>${esc(t.assignedName || '–')}</td><td>${fmtDT(t.createdAt)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="note" style="padding:20px 0">ไม่มีใบแจ้งในหมวดนี้</div>'}`);
  $('tkF').addEventListener('submit', (ev) => {
    ev.preventDefault();
    location.hash = `#/tickets?${new URLSearchParams({ status, q: $('tkQ').value.trim(), ...($('tkMine')?.checked ? { mine: '1' } : {}) })}`;
  });
  $('tkMine')?.addEventListener('change', () => $('tkF').requestSubmit());
  $('tkNotif')?.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch { /* ข้าม */ } route(location.hash, true); });
  document.querySelectorAll('#assetMain tr.click').forEach((tr) => tr.addEventListener('click', (ev) => { if (ev.target.tagName !== 'A') location.hash = tr.dataset.href; }));
}

/** สแกน QR บนสติกเกอร์หรือบาร์โค้ดเลขครุภัณฑ์ด้วยกล้อง (BarcodeDetector) · เครื่องอ่านบาร์โค้ดแบบ USB พิมพ์ลงช่องเลขครุภัณฑ์ได้เลย */
async function scanCode(box) {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) throw new Error('เบราว์เซอร์นี้สแกนด้วยกล้องไม่ได้ ใช้ Chrome บนมือถือ หรือพิมพ์/ยิงบาร์โค้ดเลขครุภัณฑ์ลงช่องแทน');
  const det = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  box.innerHTML = '<video playsinline muted style="width:100%;max-width:360px;border-radius:10px;border:1px solid var(--line)"></video><div><button type="button" id="scanStop">ปิดกล้อง</button></div>';
  const v = box.querySelector('video');
  v.srcObject = stream; await v.play();
  let stop = false;
  const end = () => { stop = true; stream.getTracks().forEach((t) => t.stop()); box.innerHTML = ''; };
  box.querySelector('#scanStop').addEventListener('click', end);
  return new Promise((resolve) => {
    const tick = async () => {
      if (stop) return resolve(null);
      try { const c = await det.detect(v); if (c[0]?.rawValue) { end(); return resolve(c[0].rawValue); } } catch { /* ลองเฟรมถัดไป */ }
      setTimeout(tick, 250);
    };
    tick();
  });
}

async function ticketNew(h) {
  setNav('tk');
  const meta = await tkMeta();
  if (!meta.canHandle) { main('<div class="alert bad">เฉพาะผู้รับเรื่อง/ผู้ดูแลอุปกรณ์</div>'); return; }
  const opt = (o, sel = '') => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
  main(`<div class="page-h"><h1>แจ้งปัญหาเครื่อง</h1></div>${tkTabs('new')}
    <form id="tkNew" class="form-grid" style="max-width:820px">
      <fieldset><legend>1. เครื่องที่มีปัญหา</legend>
        <div class="airow"><input id="tkTag" placeholder="เลขครุภัณฑ์ (พิมพ์ หรือยิงบาร์โค้ด แล้วกด Enter)" style="flex:1;min-width:220px" autocomplete="off">
          <button type="button" id="tkFind">ค้นหา</button><button type="button" id="tkScan">📷 สแกน QR/บาร์โค้ด</button></div>
        <div id="tkScanBox"></div><div id="tkEq" class="note">ยังไม่ได้เลือกเครื่อง · ถ้าผู้แจ้งไม่ทราบเลขครุภัณฑ์ บันทึกต่อได้เลย</div>
      </fieldset>
      <fieldset><legend>2. ผู้แจ้ง</legend>
        <div class="airow"><select id="tkCh"><option value="PHONE">โทรศัพท์</option><option value="WALKIN">มาติดต่อด้วยตนเอง</option></select>
          <input id="tkName" placeholder="ชื่อ-นามสกุล *" required maxlength="150" style="flex:1;min-width:180px">
          <input id="tkPhone" placeholder="เบอร์ติดต่อ / เบอร์ภายใน" maxlength="40"><input id="tkUnit" placeholder="หน่วยงาน/ฝ่าย" maxlength="200" style="flex:1;min-width:160px"></div>
      </fieldset>
      <fieldset><legend>3. อาการ</legend>
        <textarea id="tkSym" rows="4" maxlength="2000" required placeholder="เช่น เปิดเครื่องไม่ติด มีเสียงปี๊บ 3 ครั้ง / พิมพ์ไม่ออก ไฟกะพริบสีส้ม" style="width:100%"></textarea>
        <div class="airow"><label>หมวด <select id="tkCat"><option value="">ให้ AI/ระบบเสนอ</option>${opt(meta.categories)}</select></label>
          <label>ความเร่งด่วน <select id="tkPri"><option value="">ให้ AI/ระบบเสนอ</option>${opt(meta.priorities)}</select></label>
          <label><input type="checkbox" id="tkAi" checked> ให้ AI ช่วยวิเคราะห์อาการ</label></div>
      </fieldset>
      <div class="airow"><button type="submit" class="primary">บันทึกใบแจ้ง</button><span class="note">AI ได้รับเฉพาะอาการ (ตัดชื่อ เบอร์ เลขครุภัณฑ์ และ IP ออกแล้ว)</span></div>
      <div id="tkNewErr"></div>
    </form>`);
  let eq = null;
  const showEq = (d) => {
    eq = d;
    $('tkEq').innerHTML = d ? `<div class="cmp-card ok"><b>${esc(d.assetTag)}</b> ${esc(d.equipmentName || '')}<div class="note">${esc(d.typeName || '')} · ${esc(d.locationName || '-')} · ${esc(d.provinceName || '')}</div>
        ${d.recent?.length ? `<div class="note">เรื่องล่าสุดของเครื่องนี้: ${d.recent.map((t) => `<a href="#/tickets/${t.ticketId}">${esc(t.ticketNo)}</a> ${esc(t.statusName)}`).join(' · ')}</div>` : ''}</div>`
      : '<div class="alert">ไม่พบเครื่องนี้ในจังหวัดที่คุณดูแล · บันทึกต่อได้ ระบบจะเก็บเลขที่พิมพ์ไว้</div>';
  };
  const find = async (raw) => {
    const v = String(raw || '').trim();
    if (!v) return;
    const isQr = /[?&]t=|^[A-Za-z0-9_-]{20,}$/.test(v);
    try { showEq((await api(`/tickets/lookup?${new URLSearchParams(isQr ? { qr: v } : { tag: v })}`)).data); } catch (e) { $('tkEq').innerHTML = errorBox(e); }
  };
  $('tkFind').addEventListener('click', () => find($('tkTag').value));
  $('tkTag').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); find($('tkTag').value); } });
  $('tkScan').addEventListener('click', async () => {
    try { const code = await scanCode($('tkScanBox')); if (code) { $('tkTag').value = /[?&]t=/.test(code) ? '(สแกน QR)' : code; await find(code); } } catch (e) { $('tkEq').innerHTML = `<div class="alert">${esc(e.message)}</div>`; }
  });
  $('tkNew').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; btn.disabled = true; btn.textContent = $('tkAi').checked ? 'กำลังบันทึกและวิเคราะห์…' : 'กำลังบันทึก…';
    try {
      const d = (await api('/tickets', { method: 'POST', body: {
        equipmentId: eq?.equipmentId, assetTagText: eq ? '' : $('tkTag').value.trim(), channel: $('tkCh').value,
        reporterName: $('tkName').value, reporterPhone: $('tkPhone').value, reporterUnit: $('tkUnit').value, symptom: $('tkSym').value,
        category: $('tkCat').value || undefined, priority: $('tkPri').value || undefined, useAi: $('tkAi').checked } })).data;
      flash(`บันทึกใบแจ้ง ${d.ticketNo} แล้ว`);
      location.hash = `#/tickets/${d.ticketId}`;
    } catch (e) { $('tkNewErr').innerHTML = errorBox(e); btn.disabled = false; btn.textContent = 'บันทึกใบแจ้ง'; }
  });
  const pre = parseHashQuery(h).get('tag');
  if (pre) { $('tkTag').value = pre; find(pre); }
  $('tkTag').focus();
}

// ---- แบบฟอร์มแก้ปัญหาและ Flow การแก้ไข
const dtLocal = (d) => { if (!d) return ''; const x = new Date(d); const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };
const fmtMin = (m) => { if (m === null || m === undefined) return '–'; const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60; return [d ? `${d} วัน` : '', h ? `${h} ชม.` : '', `${mm} นาที`].filter(Boolean).join(' '); };
const tkAppt = (m) => m === 'APPOINTMENT' || m === 'APPOINTMENT_SPARE';
const tkSpare = (m) => m === 'SPARE' || m === 'APPOINTMENT_SPARE';
/** ขั้นตอนตามรูปแบบการแก้: รับแจ้ง → รับเรื่อง → แจ้งผู้รับผิดชอบ → (นัดหมาย) → เริ่มแก้ → (วาง Spare) → แก้เสร็จ → (นำเครื่องคืน/เก็บ Spare) → ยืนยันกับผู้แจ้ง → อนุมัติปิดงาน */
function tkFlowSteps(t) {
  const w = t.work, m = w.mode;
  return [
    ['รับแจ้ง', t.createdAt], ['รับเรื่อง', t.assignedAt], ['แจ้งผู้รับผิดชอบ', w.vendorNotifiedAt],
    ...(tkAppt(m) ? [['นัดเข้าดำเนินการ', w.apptStartAt]] : []),
    ['เริ่มแก้ปัญหา', w.workStartedAt],
    ...(tkSpare(m) ? [['วางเครื่อง Spare', w.sparePlacedAt]] : []),
    ['แก้ปัญหาเสร็จ', w.fixedAt || t.resolvedAt],
    ...(tkSpare(m) ? [[w.permanentApprovedAt && !w.deviceReturnedAt ? 'อนุมัติเปลี่ยนถาวร' : 'นำเครื่องคืน/เก็บ Spare', w.deviceReturnedAt || w.permanentApprovedAt]] : []),
    ['ยืนยันผลกับผู้แจ้ง', w.userConfirmedAt], ['อนุมัติปิดงาน', w.approvedAt],
  ];
}
function tkFlowHtml(t) {
  const steps = tkFlowSteps(t);
  const cur = steps.findIndex((x) => !x[1]);
  return `<ol class="tk-flow">${steps.map(([label, at], i) => `<li class="${at ? 'done' : i === cur ? 'cur' : ''}"><b>${esc(label)}</b><span>${at ? fmtDT(at) : i === cur ? 'ขั้นถัดไป' : ''}</span></li>`).join('')}</ol>`;
}
function tkWorkForm(t, meta, editable) {
  const w = t.work, m = w.mode;
  const dis = editable ? '' : 'disabled';
  const tm = (k, label, extra = '') => `<label class="wk-f">${esc(label)}<span class="wk-in"><input type="datetime-local" data-wt="${k}" value="${dtLocal(w[k])}" ${dis}>${editable ? `<button type="button" class="mini" data-now="${k}" title="ใส่เวลาปัจจุบัน">ตอนนี้</button>` : ''}</span>${extra}</label>`;
  const d = w.durations;
  return `<div class="cmp-card" style="margin-top:12px" id="wkCard"><h3>แบบฟอร์มแก้ปัญหา</h3>
    ${tkFlowHtml(t)}
    <div class="wk-grid">
      <label class="wk-f wk-wide">รูปแบบการแก้ปัญหา (สถานะ Call)<select id="wkMode" ${dis}>${Object.entries(meta.resolveModes).map(([k, v]) => `<option value="${k}" ${k === m ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label class="wk-f">หน่วยงาน/บริษัทผู้แก้ปัญหา<input id="wkOrg" maxlength="200" value="${esc(w.resolverOrg)}" placeholder="เช่น SD หรือชื่อบริษัทผู้รับจ้าง MA" ${dis}></label>
      <label class="wk-f">ผู้แก้ปัญหา (ช่าง)<input id="wkName" maxlength="150" value="${esc(w.resolverName)}" ${dis}></label>
      <label class="wk-f">โทรศัพท์ผู้แก้ปัญหา<input id="wkPhone" maxlength="40" value="${esc(w.resolverPhone)}" ${dis}></label>
      <label class="wk-f">แจ้งกลับผู้แจ้งภายใน (ชั่วโมง)<input id="wkCb" type="number" min="1" max="720" value="${w.callbackHours ?? ''}" placeholder="ไม่ระบุ" ${dis}>${w.callbackDue ? `<small class="${!w.userConfirmedAt && new Date(w.callbackDue) < new Date() ? 'bad' : 'note'}">ครบกำหนด ${fmtDT(w.callbackDue)}</small>` : ''}</label>
    </div>
    <h4>เวลาดำเนินการ</h4>
    <div class="wk-grid">
      ${tm('vendorNotifiedAt', 'แจ้งผู้รับผิดชอบ')}${tm('workStartedAt', 'เริ่มแก้ปัญหา')}
      <div class="wk-sub ${tkAppt(m) ? '' : 'hide'}" data-for="appt"><b>Call นัด</b>${tm('apptStartAt', 'นัดเข้าดำเนินการ (เริ่ม)')}${tm('apptDoneAt', 'ดำเนินการตามนัดเสร็จ')}<div class="note">ใช้เวลาตามนัด ${fmtMin(d.appointment)}</div></div>
      <div class="wk-sub ${tkSpare(m) ? '' : 'hide'}" data-for="spare"><b>วางเครื่อง Spare</b>
        <label class="wk-f">เลขครุภัณฑ์เครื่อง Spare<input id="wkSpare" maxlength="60" value="${esc(w.spareTag)}" placeholder="เช่น Spare-CPU-xxx" ${dis}>${w.spareEquipmentId ? `<small class="note"><a href="#/equipment/${w.spareEquipmentId}">${esc(w.spareName || 'เปิดทะเบียน')}</a></small>` : w.spareTag ? '<small class="note">ไม่พบในทะเบียน (บันทึกตามที่กรอก)</small>' : ''}</label>
        ${tm('sparePlacedAt', 'วางเครื่อง Spare')}${tm('deviceReturnedAt', 'นำเครื่องที่ส่งซ่อมคืน / เก็บ Spare กลับ')}
        ${tm('permanentApprovedAt', 'อนุมัติเปลี่ยนทดแทนถาวร (ถ้ามี)')}
        <label class="wk-f">เลขที่เอกสารขออนุมัติเปลี่ยนทดแทนถาวร<input id="wkDoc" maxlength="60" value="${esc(w.permanentDocNo)}" ${dis}></label>
        <div class="note">ใช้เวลาวาง Spare ${fmtMin(d.spare)}</div></div>
      ${tm('fixedAt', 'แก้ปัญหาเสร็จ')}${tm('userConfirmedAt', 'ติดต่อผู้แจ้งยืนยันผลแล้ว')}
    </div>
    <h4>ผลการแก้ไข</h4>
    <div class="wk-grid">
      <label class="wk-f">โปรแกรมรีโมท<select id="wkRemote" ${dis}><option value="">ไม่ใช้</option>${meta.remoteTools.map((x) => `<option ${x === w.remoteTool ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <label class="wk-f">ใบ Service<span class="wk-in"><label><input type="radio" name="wkSheet" value="1" ${w.hasServiceSheet ? 'checked' : ''} ${dis}> มีใบ Service</label><label><input type="radio" name="wkSheet" value="0" ${w.hasServiceSheet ? '' : 'checked'} ${dis}> ไม่มี</label></span></label>
      <label class="wk-f">เป็นปัญหาเดียวกับใบแจ้งเลขที่<input id="wkSame" maxlength="30" value="${esc(w.sameAsTicketNo)}" placeholder="SR-…" ${dis}>${w.sameAsTicketId ? `<small><a href="#/tickets/${w.sameAsTicketId}">เปิดใบ ${esc(w.sameAsTicketNo)}</a></small>` : ''}</label>
      <label class="wk-f wk-wide">สาเหตุ<textarea id="wkCause" rows="2" maxlength="2000" ${dis}>${esc(w.cause)}</textarea></label>
      <label class="wk-f wk-wide">การแก้ปัญหา <small class="note">(ผู้แจ้งเห็นข้อความนี้ · ต้องกรอกก่อนกด "แก้ไขแล้ว")</small><textarea id="wkRes" rows="3" maxlength="2000" ${dis}>${esc(t.resolution || '')}</textarea></label>
      <label class="wk-f wk-wide">หมายเหตุ <small class="note">(ภายใน)</small><textarea id="wkRemark" rows="2" maxlength="2000" ${dis}>${esc(w.remark)}</textarea></label>
    </div>
    <div class="wk-dur"><span>รับแจ้ง → แจ้งผู้รับผิดชอบ <b>${fmtMin(d.toVendor)}</b></span><span>→ เริ่มแก้ <b>${fmtMin(d.toStart)}</b></span><span>เริ่มแก้ → เสร็จ <b>${fmtMin(d.work)}</b></span><span>รวมรับแจ้ง → เสร็จ <b>${fmtMin(d.total)}</b></span></div>
    ${w.approvedAt ? `<div class="note">อนุมัติปิดงานโดย ${esc(w.approvedName)} · ${fmtDT(w.approvedAt)}</div>` : ''}
    ${editable ? '<div class="airow"><button type="button" class="primary" id="wkSave">บันทึกแบบฟอร์ม</button><span id="wkErr"></span></div>' : ''}
  </div>`;
}

/** ขั้นตอนของผู้รับเรื่อง/ช่าง: แต่ละขั้นมีเฉพาะช่องของขั้นนั้น · status = สถานะใบที่ตั้งให้อัตโนมัติเมื่อบันทึกขั้น */
function tkWizSteps(t) {
  const w = t.work, m = w.mode, closedLike = ['RESOLVED', 'CLOSED'].includes(t.status);
  return [
    { key: 'take', label: 'รับเรื่อง ส่งต่อผู้แก้', done: !!w.vendorNotifiedAt, fields: ['mode', 'resolverOrg', 'resolverName', 'resolverPhone', 'vendorNotifiedAt', 'callbackHours'],
      sum: () => `${esc(w.modeName)}${w.resolverOrg ? ` · ${esc(w.resolverOrg)}` : ''}${w.resolverName ? ` · ${esc(w.resolverName)}` : ''}` },
    ...(tkAppt(m) ? [{ key: 'appt', label: 'นัดหมายช่าง', done: !!w.apptStartAt, fields: ['apptStartAt'], sum: () => `นัด ${fmtDT(w.apptStartAt)}` }] : []),
    { key: 'work', label: 'ดำเนินการแก้ไข', done: !!w.workStartedAt && (!tkSpare(m) || !!w.sparePlacedAt) && (!tkAppt(m) || !!w.apptDoneAt),
      fields: ['workStartedAt', ...(tkAppt(m) ? ['apptDoneAt'] : []), ...(tkSpare(m) ? ['spareTag', 'sparePlacedAt'] : []), 'remoteTool'], status: 'IN_PROGRESS',
      sum: () => `เริ่ม ${fmtDT(w.workStartedAt)}${tkSpare(m) && w.spareTag ? ` · Spare ${esc(w.spareTag)}` : ''}` },
    { key: 'fix', label: 'แก้ไขเสร็จ', done: closedLike, fields: ['cause', 'resolution', 'fixedAt', 'hasServiceSheet', 'sameAsTicketNo'], status: 'RESOLVED',
      sum: () => esc((t.resolution || '').slice(0, 90)) },
    ...(tkSpare(m) ? [{ key: 'return', label: 'คืนเครื่อง/เก็บ Spare', done: !!(w.deviceReturnedAt || w.permanentApprovedAt), fields: ['deviceReturnedAt', 'permanentApprovedAt', 'permanentDocNo'],
      sum: () => (w.deviceReturnedAt ? `คืนเครื่อง ${fmtDT(w.deviceReturnedAt)}` : `อนุมัติเปลี่ยนถาวร ${esc(w.permanentDocNo)}`) }] : []),
    { key: 'confirm', label: 'โทรยืนยันผลกับผู้แจ้ง', done: !!w.userConfirmedAt, fields: ['userConfirmedAt'], sum: () => fmtDT(w.userConfirmedAt) },
    { key: 'approve', label: 'Central Admin อนุมัติปิดงาน', done: !!w.approvedAt, fields: [], sum: () => `${esc(w.approvedName)} · ${fmtDT(w.approvedAt)}` },
  ];
}
const WK_FIELD = {
  mode: ['รูปแบบการแก้ปัญหา', 'mode'], resolverOrg: ['หน่วยงาน/บริษัทผู้แก้ปัญหา', 'text', 200, 'เช่น SD หรือบริษัทผู้รับจ้าง MA'], resolverName: ['ผู้แก้ปัญหา (ช่าง)', 'text', 150],
  resolverPhone: ['โทรศัพท์ผู้แก้ปัญหา', 'text', 40], callbackHours: ['แจ้งกลับผู้แจ้งภายใน (ชั่วโมง)', 'num'],
  vendorNotifiedAt: ['เวลาที่แจ้งผู้รับผิดชอบ', 'time'], apptStartAt: ['วัน/เวลานัดช่างเข้าดำเนินการ', 'time'], apptDoneAt: ['ดำเนินการตามนัดเสร็จ', 'time'],
  workStartedAt: ['เวลาเริ่มแก้ปัญหา', 'time'], spareTag: ['เลขครุภัณฑ์เครื่อง Spare ที่วางให้', 'text', 60, 'เช่น Spare-CPU-xxx'], sparePlacedAt: ['เวลาที่วางเครื่อง Spare', 'time'],
  remoteTool: ['โปรแกรมรีโมท', 'remote'], cause: ['สาเหตุ', 'area'], resolution: ['การแก้ปัญหา (ผู้แจ้งเห็นข้อความนี้)', 'area'], fixedAt: ['เวลาที่แก้ปัญหาเสร็จ', 'time'],
  hasServiceSheet: ['ใบ Service', 'sheet'], sameAsTicketNo: ['เป็นปัญหาเดียวกับใบแจ้งเลขที่ (ถ้ามี)', 'text', 30, 'SR-…'],
  deviceReturnedAt: ['นำเครื่องที่ส่งซ่อมคืน / เก็บ Spare กลับ', 'time'], permanentApprovedAt: ['หรือ: อนุมัติเปลี่ยนทดแทนถาวรเมื่อ', 'time'], permanentDocNo: ['เลขที่เอกสารขออนุมัติเปลี่ยนถาวร', 'text', 60],
  userConfirmedAt: ['เวลาที่ติดต่อผู้แจ้งยืนยันผลแล้ว', 'time'],
};
function wkFieldHtml(k, t, meta, prefillNow) {
  const [label, kind, max, ph] = WK_FIELD[k], w = t.work;
  const cur = k === 'resolution' ? t.resolution || '' : w[k];
  const id = `wz_${k}`;
  if (kind === 'mode') return `<fieldset class="wz-modes"><legend>${label}</legend>${Object.entries(meta.resolveModes).map(([v, n]) => `<label class="wz-mode"><input type="radio" name="${id}" value="${v}" ${v === w.mode ? 'checked' : ''}><span>${esc(n)}</span></label>`).join('')}</fieldset>`;
  if (kind === 'time') return `<label class="wk-f">${label}<span class="wk-in"><input type="datetime-local" id="${id}" value="${dtLocal(cur) || (prefillNow ? dtLocal(new Date()) : '')}"><button type="button" class="mini" data-nowfor="${id}">ตอนนี้</button></span></label>`;
  if (kind === 'area') return `<label class="wk-f wk-wide">${label}<textarea id="${id}" rows="3" maxlength="2000">${esc(cur || '')}</textarea></label>`;
  if (kind === 'num') return `<label class="wk-f">${label}<input id="${id}" type="number" min="1" max="720" value="${cur ?? ''}" placeholder="ไม่ระบุ"></label>`;
  if (kind === 'remote') return `<label class="wk-f">${label}<select id="${id}"><option value="">ไม่ใช้</option>${meta.remoteTools.map((x) => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>`;
  if (kind === 'sheet') return `<label class="wk-f">${label}<select id="${id}"><option value="0">ไม่มีใบ Service</option><option value="1" ${cur ? 'selected' : ''}>มีใบ Service</option></select></label>`;
  return `<label class="wk-f">${label}<input id="${id}" maxlength="${max}" value="${esc(cur === '•••' ? '' : cur || '')}" placeholder="${esc(ph || '')}"></label>`;
}
function wkReadFields(keys, t) {
  const w = t.work, body = {};
  for (const k of keys) {
    const kind = WK_FIELD[k][1], el = document.getElementById(`wz_${k}`);
    if (kind === 'mode') { const v = document.querySelector(`input[name="wz_${k}"]:checked`)?.value; if (v && v !== w.mode) body.mode = v; continue; }
    if (!el) continue;
    const v = el.value.trim();
    if (kind === 'time') { if (v !== dtLocal(w[k])) body[k] = v ? new Date(v).toISOString() : null; }
    else if (kind === 'num') { if (v !== String(w[k] ?? '')) body[k] = v === '' ? null : Number(v); }
    else if (kind === 'sheet') { if ((v === '1') !== w[k]) body[k] = v === '1'; }
    else if (k === 'resolution') { if (v !== (t.resolution || '')) body.resolution = v; }
    else if (!(k === 'resolverPhone' && w[k] === '•••') && v !== (w[k] || '')) body[k] = v;
  }
  return body;
}
let tkWizOpen = null, tkWizFull = false;
function tkWizardHtml(t, meta) {
  const steps = tkWizSteps(t);
  const cur = steps.findIndex((x) => !x.done);
  const open = tkWizOpen && steps.some((x) => x.key === tkWizOpen) ? tkWizOpen : steps[cur]?.key;
  return `<div class="cmp-card wz" style="margin-top:12px"><div class="wz-h"><h3>ขั้นตอนแก้ปัญหา</h3><button type="button" class="mini" id="wzFull">${tkWizFull ? 'กลับเป็นทีละขั้น' : 'แสดงฟอร์มทุกช่อง'}</button></div>
    <ol class="wz-steps">${steps.map((x, i) => {
      const isOpen = x.key === open && x.fields.length;
      return `<li class="${x.done ? 'done' : i === cur ? 'cur' : 'todo'} ${isOpen ? 'open' : ''}">
        <div class="wz-row"><span class="wz-dot">${x.done ? '✓' : i + 1}</span><b>${esc(x.label)}</b>
          ${x.done ? `<span class="note wz-sum">${x.sum()}</span>` : i === cur ? '<span class="badge">ขั้นปัจจุบัน</span>' : ''}
          ${x.fields.length && !isOpen && (x.done || i === cur) ? `<button type="button" class="mini" data-wzopen="${x.key}">${x.done ? 'แก้ไข' : 'เปิด'}</button>` : ''}</div>
        ${isOpen ? `<div class="wz-body"><div class="wk-grid">${x.fields.map((k) => wkFieldHtml(k, t, meta, !x.done)).join('')}</div>
          <div class="airow"><button type="button" class="primary" data-wzsave="${x.key}">${x.key === 'fix' && !x.done ? 'บันทึกและแจ้งว่าแก้เสร็จ' : x.done ? 'บันทึกการแก้ไข' : 'บันทึกขั้นนี้'}</button><span id="wzErr"></span></div></div>` : ''}
        ${x.key === 'approve' && !x.done && i === cur ? `<div class="note wz-body">${meta.canApprove ? 'ตรวจสรุปด้านบนแล้วกด "อนุมัติปิดงาน"' : 'รอ Central Admin ตรวจและอนุมัติปิดงาน'}</div>` : ''}
      </li>`;
    }).join('')}</ol></div>`;
}
/** หน้าสรุปให้ Central Admin ตรวจก่อนอนุมัติปิดงาน */
function tkApproveHtml(t) {
  const w = t.work, d = w.durations;
  const checks = [
    ['บันทึกการแก้ปัญหาแล้ว', (t.resolution || '').length >= 3],
    ...(tkAppt(w.mode) ? [['มีเวลานัดและเวลาที่ดำเนินการตามนัดเสร็จ', !!(w.apptStartAt && w.apptDoneAt)]] : []),
    ...(tkSpare(w.mode) ? [['นำเครื่องที่ส่งซ่อมคืนและเก็บ Spare กลับแล้ว (หรืออนุมัติเปลี่ยนถาวร)', !!(w.deviceReturnedAt || w.permanentApprovedAt)]] : []),
    ['ติดต่อผู้แจ้งยืนยันผลแล้ว', !!w.userConfirmedAt],
  ];
  const ready = checks.every((x) => x[1]);
  const row = (k, v) => `<tr><th>${k}</th><td>${v || '<span class="note">–</span>'}</td></tr>`;
  return `<div class="cmp-card apv ${ready ? 'ok' : 'warn'}" style="margin-top:12px"><h3>สรุปเพื่ออนุมัติปิดงาน</h3>
    <table class="kv">${row('เครื่อง', t.equipment ? `${esc(t.equipment.assetTag)} ${esc(t.equipment.equipmentName || '')} · ${esc(t.equipment.locationName || '')}` : esc(t.assetTagText))}
      ${row('อาการที่แจ้ง', esc(t.symptom))}${row('รูปแบบการแก้', esc(w.modeName))}${row('ผู้แก้ปัญหา', [w.resolverOrg, w.resolverName].filter(Boolean).map(esc).join(' · '))}
      ${row('สาเหตุ', esc(w.cause))}${row('การแก้ปัญหา', esc(t.resolution))}
      ${tkSpare(w.mode) ? row('เครื่อง Spare', `${esc(w.spareTag)} · วาง ${fmtDT(w.sparePlacedAt)} · คืน ${fmtDT(w.deviceReturnedAt)}${w.permanentDocNo ? ` · เปลี่ยนถาวร ${esc(w.permanentDocNo)}` : ''}`) : ''}
      ${row('ระยะเวลา', `รับแจ้ง → เริ่มแก้ ${fmtMin(d.toVendor !== null && d.toStart !== null ? d.toVendor + d.toStart : d.toStart)} · แก้ ${fmtMin(d.work)} · รวม ${fmtMin(d.total)}${tkSpare(w.mode) ? ` · วาง Spare ${fmtMin(d.spare)}` : ''}`)}</table>
    <ul class="apv-check">${checks.map(([k, okv]) => `<li class="${okv ? 'okc' : 'noc'}">${okv ? '✓' : '✗'} ${esc(k)}</li>`).join('')}</ul>
    <textarea id="apvNote" rows="2" maxlength="2000" placeholder="ความเห็น (ต้องกรอกถ้าส่งกลับให้แก้ไข)" style="width:100%"></textarea>
    <div class="airow"><button type="button" class="primary" id="apvOk" ${ready ? '' : 'disabled'}>อนุมัติปิดงาน</button><button type="button" id="apvBack">ส่งกลับให้แก้ไข</button><span id="apvErr"></span></div>
    ${ready ? '' : '<div class="note">ยังอนุมัติไม่ได้: รอผู้รับเรื่องทำรายการที่มีเครื่องหมาย ✗ ให้ครบ</div>'}</div>`;
}

async function ticketDetail(id) {
  setNav('tk');
  if (ticketDetail.last !== id) { tkWizOpen = null; tkWizFull = false; ticketDetail.last = id; }
  const [meta, res] = await Promise.all([tkMeta(), api(`/tickets/${id}`)]);
  const t = res.data;
  const ai = t.aiSuggestion;
  const nextBtn = { ASSIGNED: 'รับเรื่อง', IN_PROGRESS: 'เริ่มดำเนินการ', WAITING: 'รออะไหล่/รอผู้ใช้', RESOLVED: 'แก้ไขแล้ว', CLOSED: 'ปิดงาน', CANCELLED: 'ยกเลิก', NEW: 'คืนเป็นรอรับเรื่อง' };
  const opt = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
  main(`<div class="page-h"><div><h1>${esc(t.ticketNo)} ${tkBadge(t)} ${tkPri(t)}</h1>
      <div class="note">แจ้งเมื่อ ${fmtDT(t.createdAt)} · ทาง${esc(t.channelName)} · บันทึกโดย ${esc(t.createdByName || '-')}${t.assignedName ? ` · ผู้รับผิดชอบ <b>${esc(t.assignedName)}</b>` : ''}</div></div>
      <div class="actions"><a class="btnlink" href="#/tickets">‹ คิวงาน</a></div></div>
    <div class="cmp-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px">
      <div class="cmp-card"><h3>อาการที่แจ้ง</h3><div style="white-space:pre-wrap">${esc(t.symptom)}</div><div><span class="badge">${esc(t.categoryName)}</span></div>
        ${t.resolution ? `<h3>วิธีแก้ไข</h3><div style="white-space:pre-wrap">${esc(t.resolution)}</div>` : ''}</div>
      <div class="cmp-card"><h3>ผู้แจ้ง</h3><div>${esc(t.reporterName)}</div><div class="note">${esc(t.reporterUnit || '')}</div>
        <div>${t.reporterPhone ? `☎ ${t.reporterPhone === '•••' ? '•••' : `<a href="tel:${esc(t.reporterPhone.replace(/[^\d+#]/g, ''))}">${esc(t.reporterPhone)}</a>`}` : '<span class="note">ไม่ได้ให้เบอร์</span>'}</div>
        <h3>เครื่อง</h3>${t.equipment ? `<div><a href="#/equipment/${t.equipment.equipmentId}">${esc(t.equipment.assetTag)}</a> ${esc(t.equipment.equipmentName || '')}</div>
          <div class="note">${esc(t.equipment.typeName || '')} · ${esc(t.equipment.locationName || '-')} · ${esc(t.provinceName || '')}</div>` : `<div class="note">${esc(t.assetTagText || 'ไม่ระบุเครื่อง')}</div>`}
        <div class="note">ผู้แจ้งดูสถานะได้ที่ลิงก์: <a href="${esc(t.statusUrl)}" target="_blank" rel="noopener">เปิดหน้าติดตาม</a></div></div>
      <div class="cmp-card ${ai ? 'ok' : ''}"><h3>AI วิเคราะห์อาการ</h3>
        ${ai ? `<div>เสนอหมวด <b>${esc(meta.categories[ai.category] || ai.category)}</b> · ความเร่งด่วน <b>${esc(meta.priorities[ai.priority] || ai.priority)}</b></div>
          ${ai.summary ? `<div>${esc(ai.summary)}</div>` : ''}${ai.tips?.length ? `<div class="note">ขั้นตอนที่แนะนำผู้ใช้:</div><ol style="margin:0 0 0 18px">${ai.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
          <div class="note">ฉบับร่างจาก AI · ${fmtDT(ai.at)}</div>` : '<div class="note">ยังไม่มีผลวิเคราะห์</div>'}
        ${meta.canHandle ? '<div><button type="button" id="tkTriage">ให้ AI วิเคราะห์อีกครั้ง</button></div>' : ''}</div>
    </div>
    ${meta.canApprove && t.status === 'RESOLVED' ? tkApproveHtml(t) : ''}
    ${t.status === 'CANCELLED' ? '' : meta.canHandle && tkWizFull && t.status !== 'CLOSED' ? tkWorkForm(t, meta, true).replace('<h3>แบบฟอร์มแก้ปัญหา</h3>', '<div class="wz-h"><h3>แบบฟอร์มแก้ปัญหา (ทุกช่อง)</h3><button type="button" class="mini" id="wzFull">กลับเป็นทีละขั้น</button></div>')
      : meta.canHandle && t.status !== 'CLOSED' ? tkWizardHtml(t, meta) : tkWorkForm(t, meta, false)}
    ${meta.canHandle && t.nextStatuses.length ? `<details class="cmp-card" style="margin-top:12px"><summary><b>การดำเนินการอื่น</b> <span class="note">มอบหมาย · รออะไหล่ · ยกเลิก · บันทึกภายใน</span></summary>
      <div class="airow">${!t.assignedTo || t.status === 'NEW' ? '<button type="button" class="primary" id="tkMe">รับเรื่องนี้ (มอบหมายให้ฉัน)</button>' : ''}
        ${t.nextStatuses.filter((x) => !['ASSIGNED', 'CLOSED', 'RESOLVED'].includes(x)).map((x) => `<button type="button" data-st="${x}">${esc(nextBtn[x] || x)}</button>`).join('')}</div>
      <div class="airow"><label>หมวด <select id="tkCat">${opt(meta.categories, t.category)}</select></label><label>ความเร่งด่วน <select id="tkPri">${opt(meta.priorities, t.priority)}</select></label></div>
      <textarea id="tkNote" rows="2" maxlength="2000" placeholder="บันทึกภายใน (ผู้แจ้งไม่เห็น) · ต้องระบุเหตุผลถ้ายกเลิก" style="width:100%"></textarea>
      <div class="airow"><button type="button" id="tkSave">บันทึก</button><span id="tkErr"></span></div></details>` : ''}
    <div class="cmp-card" style="margin-top:12px"><h3>ไทม์ไลน์</h3>
      ${t.notes.length ? `<ul class="timeline">${t.notes.map((n) => `<li><span class="note">${fmtDT(n.at)} · ${esc(n.by)}</span><div>${n.kind === 'NOTE' ? '📝 ' : n.kind === 'ASSIGN' ? '👤 ' : '● '}${esc(n.note)}</div></li>`).join('')}</ul>` : '<div class="note">ยังไม่มีการดำเนินการ</div>'}</div>
    ${t.history.length ? `<div class="cmp-card" style="margin-top:12px"><h3>เรื่องก่อนหน้าของเครื่องนี้</h3>${t.history.map((x) => `<div><a href="#/tickets/${x.ticketId}">${esc(x.ticketNo)}</a> ${esc(x.statusName)} · ${esc(x.categoryName)} · ${fmtDT(x.createdAt)}<div class="note">${esc(x.symptom)}</div></div>`).join('')}</div>` : ''}`);
  const patch = async (body) => {
    try { await api(`/tickets/${id}`, { method: 'PATCH', body: { rowVersion: t.rowVersion, ...body } }); flash('บันทึกแล้ว'); tkMetaCache = null; route(location.hash, true); }
    catch (e) { const el = $('apvErr') || $('tkErr'); if (el) el.innerHTML = errorBox(e); else flash(e.message, 'bad'); }
  };
  const form = () => ({ note: $('tkNote').value.trim() || undefined, resolution: $('wkRes') && $('wkRes').value.trim() !== (t.resolution || '') ? $('wkRes').value.trim() : undefined,
    category: $('tkCat').value !== t.category ? $('tkCat').value : undefined, priority: $('tkPri').value !== t.priority ? $('tkPri').value : undefined });
  $('tkMe')?.addEventListener('click', () => patch({ assignToMe: true }));
  // ขั้นตอนแก้ปัญหา (ทีละขั้น)
  $('wzFull')?.addEventListener('click', () => { tkWizFull = !tkWizFull; route(location.hash, true); });
  document.querySelectorAll('[data-wzopen]').forEach((b) => b.addEventListener('click', () => { tkWizOpen = b.dataset.wzopen; route(location.hash, true); }));
  document.querySelectorAll('[data-nowfor]').forEach((b) => b.addEventListener('click', () => { $(b.dataset.nowfor).value = dtLocal(new Date()); }));
  document.querySelectorAll('[data-wzsave]').forEach((btn) => btn.addEventListener('click', async () => {
    const step = tkWizSteps(t).find((x) => x.key === btn.dataset.wzsave);
    const body = wkReadFields(step.fields, t);
    const err = $('wzErr');
    if (step.key === 'fix' && !$('wz_resolution').value.trim()) { err.innerHTML = '<span class="bad">กรอกการแก้ปัญหาก่อน</span>'; return; }
    btn.disabled = true;
    try {
      let rv = t.rowVersion;
      if (Object.keys(body).length) rv = (await api(`/tickets/${id}/work`, { method: 'PUT', body: { rowVersion: rv, ...body } })).data.rowVersion;
      // ตั้งสถานะใบตามขั้นโดยอัตโนมัติ
      const want = step.key === 'take' && t.status === 'NEW' ? { assignToMe: true }
        : step.status === 'IN_PROGRESS' && ['NEW', 'ASSIGNED'].includes(t.status) ? { status: 'IN_PROGRESS' }
        : step.status === 'RESOLVED' && t.nextStatuses.includes('RESOLVED') ? { status: 'RESOLVED' } : null;
      if (want) await api(`/tickets/${id}`, { method: 'PATCH', body: { rowVersion: rv, ...want } });
      if (!Object.keys(body).length && !want) { flash('ไม่มีอะไรเปลี่ยน'); btn.disabled = false; return; }
      tkWizOpen = null; flash('บันทึกแล้ว'); route(location.hash, true);
    } catch (e) { err.innerHTML = errorBox(e); btn.disabled = false; }
  }));
  // Central Admin: อนุมัติ / ส่งกลับ
  $('apvOk')?.addEventListener('click', () => patch({ status: 'CLOSED', note: $('apvNote').value.trim() || undefined }));
  $('apvBack')?.addEventListener('click', () => {
    if ($('apvNote').value.trim().length < 3) { $('apvErr').innerHTML = '<span class="bad">ระบุสิ่งที่ต้องแก้ไข</span>'; return; }
    patch({ status: 'IN_PROGRESS', note: `ส่งกลับให้แก้ไข: ${$('apvNote').value.trim()}` });
  });
  // แบบฟอร์มแก้ปัญหา (ทุกช่อง)
  $('wkMode')?.addEventListener('change', () => {
    const m = $('wkMode').value;
    document.querySelector('[data-for="appt"]').classList.toggle('hide', !tkAppt(m));
    document.querySelector('[data-for="spare"]').classList.toggle('hide', !tkSpare(m));
  });
  document.querySelectorAll('[data-now]').forEach((b) => b.addEventListener('click', () => { document.querySelector(`[data-wt="${b.dataset.now}"]`).value = dtLocal(new Date()); }));
  $('wkSave')?.addEventListener('click', async () => {
    const w = t.work, body = { rowVersion: t.rowVersion };
    const val = (elId, key, cur) => { const v = $(elId).value.trim(); if (v !== (cur ?? '')) body[key] = v; };
    if ($('wkMode').value !== w.mode) body.mode = $('wkMode').value;
    val('wkOrg', 'resolverOrg', w.resolverOrg); val('wkName', 'resolverName', w.resolverName); val('wkCause', 'cause', w.cause); val('wkRemark', 'remark', w.remark);
    val('wkRes', 'resolution', t.resolution); val('wkSpare', 'spareTag', w.spareTag); val('wkDoc', 'permanentDocNo', w.permanentDocNo); val('wkSame', 'sameAsTicketNo', w.sameAsTicketNo);
    if (w.resolverPhone !== '•••') val('wkPhone', 'resolverPhone', w.resolverPhone);
    if ($('wkRemote').value !== w.remoteTool) body.remoteTool = $('wkRemote').value;
    const cb = $('wkCb').value.trim(); if (cb !== String(w.callbackHours ?? '')) body.callbackHours = cb === '' ? null : Number(cb);
    const sheet = document.querySelector('input[name="wkSheet"]:checked')?.value === '1'; if (sheet !== w.hasServiceSheet) body.hasServiceSheet = sheet;
    document.querySelectorAll('[data-wt]').forEach((i) => { const k = i.dataset.wt; const cur = dtLocal(w[k]); if (i.value !== cur) body[k] = i.value ? new Date(i.value).toISOString() : null; });
    if (Object.keys(body).length === 1) { flash('ไม่มีอะไรเปลี่ยน'); return; }
    try { await api(`/tickets/${id}/work`, { method: 'PUT', body }); flash('บันทึกแบบฟอร์มแล้ว'); route(location.hash, true); }
    catch (e) { $('wkErr').innerHTML = errorBox(e); }
  });
  document.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => patch({ ...form(), status: b.dataset.st })));
  $('tkSave')?.addEventListener('click', () => patch(form()));
  $('tkTriage')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'กำลังวิเคราะห์…';
    try { await api(`/tickets/${id}/triage`, { method: 'POST', body: {} }); route(location.hash, true); } catch (e) { flash(e.message, 'bad'); ev.target.disabled = false; ev.target.textContent = 'ให้ AI วิเคราะห์อีกครั้ง'; }
  });
}

async function staffPortalAdmin(h) {
  setNav('tk');
  if (!isCentral()) { main('<div class="alert bad">เฉพาะ Central Admin</div>'); return; }
  const term = parseHashQuery(h).get('q') || '';
  const [r, pend] = await Promise.all([api(`/staff?${new URLSearchParams({ q: term })}`), api('/staff?reg=PENDING')]);
  const REG = { PENDING: ['op-WARNING', 'รออนุมัติ'], REJECTED: ['op-OFFLINE', 'ไม่อนุมัติ'] };
  const portal = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}me.html`;
  main(`<div class="page-h"><h1>แจ้งปัญหาเครื่อง</h1></div>${tkTabs('staff')}
    <div class="cmp-card ${r.meta.smsEnabled ? 'ok' : 'warn'}"><b>พอร์ทัลผู้ใช้เครื่อง:</b> <a href="${esc(portal)}" target="_blank" rel="noopener">${esc(portal)}</a>
      <div class="note">เจ้าหน้าที่เข้าด้วยรหัสพนักงาน + OTP ทาง SMS หรือรหัสเข้าใช้ที่ Central Admin ออกให้ แล้วเห็นเครื่องและ License ที่ลงทะเบียนในชื่อตัวเอง แจ้งปัญหาและติดตามเรื่องได้
        ${r.meta.smsEnabled ? '' : '<br><b>ยังไม่ได้ตั้งค่าบริการ SMS</b> เจ้าหน้าที่เข้าได้ด้วยรหัสเข้าใช้เท่านั้น กดปุ่ม "ออกรหัสเข้าใช้" ในตารางด้านล่าง แล้วแจ้งรหัสให้เจ้าหน้าที่ทางโทรศัพท์หรือช่องทางที่ยืนยันตัวตนได้'}</div></div>
    <div id="sfCode"></div>
    <div class="cmp-card ${pend.data.length ? 'warn' : ''}" style="margin:12px 0"><h3>คำขอลงทะเบียนรออนุมัติ ${pend.data.length ? `<span class="badge op-WARNING">${pend.data.length}</span>` : ''}</h3>
      <div class="note">เจ้าหน้าที่ลงทะเบียนเองที่หน้า <a href="${esc(portal)}" target="_blank" rel="noopener">พอร์ทัล</a> · ตรวจตัวตน (เช่น โทรกลับเบอร์ที่ให้ไว้ หรือเทียบกับทะเบียนบุคลากร) ก่อนอนุมัติ เพราะเมื่ออนุมัติแล้วผู้ลงทะเบียนจะเห็นเครื่องและ License ที่ลงชื่อนี้</div>
      ${pend.data.length ? `<div class="tblwrap"><table class="grid"><thead><tr><th>ส่งเมื่อ</th><th>รหัส</th><th>ชื่อ-สกุล</th><th>ตำแหน่ง</th><th>หน่วยงาน</th><th>จังหวัด</th><th>มือถือ</th><th>เครื่องที่จับคู่ได้</th><th></th></tr></thead><tbody>
        ${pend.data.map((x) => `<tr><td>${fmtDT(x.registeredAt)}</td><td>${esc(x.employeeCode)}</td><td>${esc(x.fullName)}</td><td>${esc(x.position || '–')}</td><td>${esc(x.unit)}</td><td>${esc(x.provinceName || '')}</td>
          <td class="mono">${esc(x.phone)}</td><td>${x.devices}</td>
          <td style="white-space:nowrap"><button type="button" class="primary" data-apv="${esc(x.staffId)}" data-name="${esc(x.fullName)}">อนุมัติ + ออกรหัส</button> <button type="button" data-rej="${esc(x.staffId)}" data-name="${esc(x.fullName)}">ไม่อนุมัติ</button></td></tr>`).join('')}</tbody></table></div>`
        : '<div class="note">ไม่มีคำขอค้าง</div>'}</div>
    <form id="sfImp" class="airow"><b>นำเข้ารายชื่อ</b><input type="file" id="sfFile" accept=".xlsx" required><button type="submit">นำเข้า</button>
      <span class="note">คอลัมน์: รหัสพนักงาน · ชื่อ-สกุล · เบอร์มือถือ · หน่วยงาน · จังหวัด (ปรับปรุงตามรหัสพนักงาน · แถวผิดแถวเดียวไม่บันทึกทั้งไฟล์)</span></form><div id="sfOut"></div>
    <form id="sfF" class="airow"><input id="sfQ" value="${esc(term)}" placeholder="ค้นหารหัส ชื่อ หน่วยงาน" style="flex:1;min-width:220px"><button type="submit">ค้นหา</button></form>
    <p class="note">${r.meta.count} คน · "เครื่อง" คือจำนวนเครื่องที่จับคู่ได้จากชื่อผู้ถือครองหรือเบอร์โทรในทะเบียน License · 0 = ชื่อในทะเบียนสะกดไม่ตรง ให้แก้ที่ทะเบียน License</p>
    ${r.data.length ? `<div class="tblwrap"><table class="grid"><thead><tr><th>รหัส</th><th>ชื่อ-สกุล</th><th>มือถือ</th><th>หน่วยงาน</th><th>จังหวัด</th><th>เครื่อง</th><th>เข้าล่าสุด</th><th>รหัสเข้าใช้</th><th>สถานะ</th></tr></thead><tbody>
      ${r.data.map((x) => `<tr><td>${esc(x.employeeCode)}</td><td>${esc(x.fullName)}</td><td class="mono">${esc(x.phone)}</td><td>${esc(x.unit || '')}</td><td>${esc(x.provinceName || '')}</td>
        <td>${x.devices ? x.devices : '<span class="badge op-WARNING">0</span>'}</td><td>${x.lastLoginAt ? fmtDT(x.lastLoginAt) : '–'}</td>
        <td>${x.active ? `<button type="button" data-ac="${esc(x.staffId)}" data-name="${esc(x.fullName)}">${x.accessCodeUntil ? 'ออกใหม่' : 'ออกรหัสเข้าใช้'}</button>${x.accessCodeUntil ? `<div class="note">ค้างอยู่ถึง ${fmtDT(x.accessCodeUntil)}</div>` : ''}` : '–'}</td>
        <td>${REG[x.regStatus] ? `<span class="badge ${REG[x.regStatus][0]}" title="${esc(x.regNote || '')}">${REG[x.regStatus][1]}</span>` : `<button type="button" data-sf="${esc(x.staffId)}" data-on="${x.active ? '0' : '1'}">${x.active ? 'ใช้งาน · ปิด' : 'ปิดอยู่ · เปิด'}</button>`}${x.regSource === 'SELF' ? '<div class="note">ลงทะเบียนเอง</div>' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="note">ยังไม่มีรายชื่อ นำเข้าจากไฟล์ Excel ด้านบน</div>'}`);
  $('sfF').addEventListener('submit', (ev) => { ev.preventDefault(); location.hash = `#/tickets/staff?${new URLSearchParams({ q: $('sfQ').value.trim() })}`; });
  $('sfImp').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(); fd.append('file', $('sfFile').files[0]);
    $('sfOut').innerHTML = '<div class="note">กำลังนำเข้า…</div>';
    try { const x = (await api('/staff/import', { method: 'POST', form: fd })).data; flash(`นำเข้า ${x.total} คน (ใหม่ ${x.inserted} · ปรับปรุง ${x.updated})`); route(location.hash, true); }
    catch (e) { $('sfOut').innerHTML = errorBox(e); }
  });
  document.querySelectorAll('[data-ac]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`ออกรหัสเข้าใช้ให้ ${b.dataset.name}?\nรหัสเดิมที่ยังไม่ได้ใช้จะถูกยกเลิก`)) return;
    try {
      const x = (await api(`/staff/${b.dataset.ac}/access-code`, { method: 'POST', body: {} })).data;
      $('sfCode').innerHTML = `<div class="cmp-card ok"><b>รหัสเข้าใช้ของ ${esc(x.fullName)} (รหัสพนักงาน ${esc(x.employeeCode)})</b>
        <div class="mono" style="font-size:28px;letter-spacing:4px;margin:6px 0">${esc(x.accessCode)}</div>
        <div class="note">แสดงครั้งเดียว ระบบไม่เก็บรหัสจริง · ใช้ได้ครั้งเดียวภายใน ${fmtDT(x.expiresAt)} · เข้าที่ <span class="mono">me.html</span> แล้วกรอกรหัสพนักงาน + รหัสนี้
          · แจ้งเฉพาะตัวเจ้าหน้าที่ ห้ามส่งในกลุ่มแชท · การออกรหัสบันทึกใน Audit</div></div>`;
      $('sfCode').scrollIntoView({ block: 'nearest' });
    } catch (e) { flash(e.message, 'bad'); }
  }));
  const showCode = (x) => {
    $('sfCode').innerHTML = `<div class="cmp-card ok"><b>อนุมัติแล้ว · รหัสเข้าใช้ของ ${esc(x.fullName)} (รหัสพนักงาน ${esc(x.employeeCode)})</b>
      <div class="mono" style="font-size:28px;letter-spacing:4px;margin:6px 0">${esc(x.accessCode)}</div>
      <div class="note">โทรแจ้งเจ้าหน้าที่ที่เบอร์ <span class="mono">${esc(x.phone)}</span> · แสดงครั้งเดียว · ใช้ได้ครั้งเดียวภายใน ${fmtDT(x.expiresAt)} · ห้ามส่งในกลุ่มแชท</div></div>`;
    $('sfCode').scrollIntoView({ block: 'nearest' });
  };
  document.querySelectorAll('[data-apv]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`อนุมัติการลงทะเบียนของ ${b.dataset.name} และออกรหัสเข้าใช้?\nตรวจตัวตนแล้วใช่หรือไม่`)) return;
    try { const x = (await api(`/staff/${b.dataset.apv}/approve`, { method: 'POST', body: {} })).data; b.closest('tr').remove(); showCode(x); flash('อนุมัติแล้ว'); } catch (e) { flash(e.message, 'bad'); }
  }));
  document.querySelectorAll('[data-rej]').forEach((b) => b.addEventListener('click', async () => {
    const note = prompt(`เหตุผลที่ไม่อนุมัติ ${b.dataset.name}`);
    if (note === null) return;
    try { await api(`/staff/${b.dataset.rej}/reject`, { method: 'POST', body: { note } }); flash('บันทึกแล้ว'); route(location.hash, true); } catch (e) { flash(e.message, 'bad'); }
  }));
  document.querySelectorAll('[data-sf]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/staff/${b.dataset.sf}`, { method: 'PATCH', body: { active: b.dataset.on === '1' } }); route(location.hash, true); } catch (e) { flash(e.message, 'bad'); }
  }));
}

async function ticketStickers() {
  setNav('tk');
  const meta = await tkMeta();
  if (!meta.canHandle) { main('<div class="alert bad">เฉพาะผู้รับเรื่อง/ผู้ดูแลอุปกรณ์</div>'); return; }
  main(`<div class="page-h"><h1>แจ้งปัญหาเครื่อง</h1></div>${tkTabs('stickers')}
    <p class="note">พิมพ์สติกเกอร์ QR ติดที่เครื่อง เจ้าหน้าที่สแกนด้วยกล้องมือถือแล้วกรอก e-form แจ้งปัญหาได้ทันทีโดยไม่ต้องเข้าระบบ
      QR เก็บรหัสสุ่ม ไม่ใช่เลขครุภัณฑ์ (ถ้าสติกเกอร์หาย ผู้ดูแลทะเบียนออกรหัสใหม่ได้ที่หน้าเครื่อง)</p>
    <form id="stF" class="form-grid" style="max-width:820px"><textarea id="stTags" rows="5" placeholder="เลขครุภัณฑ์ คั่นด้วยขึ้นบรรทัดใหม่ ช่องว่าง หรือจุลภาค (สูงสุด 300 เครื่อง)" style="width:100%"></textarea>
      <div class="airow"><button type="submit" class="primary">สร้างสติกเกอร์</button><span class="note">ขนาดสติกเกอร์ 6.3 × 3.8 ซม. (A4 21 ดวง)</span></div></form><div id="stOut"></div>`);
  $('stF').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('stOut').innerHTML = '<div class="note">กำลังสร้าง…</div>';
    try {
      const r = await api('/tickets/stickers', { method: 'POST', body: { assetTags: $('stTags').value } });
      if (!r.data.length) { $('stOut').innerHTML = '<div class="alert">ไม่พบเครื่องที่ระบุในจังหวัดที่คุณดูแล</div>'; return; }
      $('stOut').innerHTML = `${r.meta.notFound?.length ? `<div class="alert">ไม่พบ: ${esc(r.meta.notFound.join(', '))}</div>` : ''}
        <div class="airow"><b>${r.data.length} ดวง</b><button type="button" class="primary" id="stPrint">พิมพ์</button></div>
        <div class="sticker-sheet">${r.data.map(stickerHtml).join('')}</div>`;
      $('stPrint').addEventListener('click', () => printStickers(r.data));
    } catch (e) { $('stOut').innerHTML = errorBox(e); }
  });
}
// svg มาจากไลบรารี qrcode ฝั่งเซิร์ฟเวอร์ (ไม่มีข้อความจากผู้ใช้) · ข้อความอื่น escape ทั้งหมด
const stickerHtml = (x) => `<div class="sticker"><div class="qr">${x.svg}</div><div class="txt"><div class="h">สแกนแจ้งปัญหาเครื่อง</div>
  <div class="tag">${esc(x.assetTag)}</div><div class="sm">${esc(x.equipmentName || x.typeName || '')}</div><div class="sm">SATS · กรมธนารักษ์</div></div></div>`;
function printStickers(items) {
  const w = window.open('', '_blank');
  if (!w) { flash('เบราว์เซอร์บล็อกหน้าต่างใหม่ อนุญาต pop-up แล้วลองอีกครั้ง', 'bad'); return; }
  w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>สติกเกอร์ QR แจ้งปัญหาเครื่อง</title><style>
    @page { size: A4; margin: 15mm 7mm; } body { margin: 0; font-family: 'Sarabun', 'Noto Sans Thai', sans-serif; }
    .sheet { display: grid; grid-template-columns: repeat(3, 63.5mm); grid-auto-rows: 38.1mm; gap: 0 2.5mm; }
    .sticker { display: flex; gap: 2mm; align-items: center; padding: 2mm 3mm; box-sizing: border-box; border: 0.2mm dashed #bbb; overflow: hidden; break-inside: avoid; }
    .qr svg { width: 30mm; height: 30mm; display: block; } .txt { min-width: 0; } .h { font-weight: 700; font-size: 9pt; color: #1f0685; }
    .tag { font-weight: 700; font-size: 10pt; word-break: break-all; } .sm { font-size: 7pt; color: #444; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style></head><body><div class="sheet">${items.map(stickerHtml).join('')}</div></body></html>`);
  w.document.close();
  setTimeout(() => { w.focus(); w.print(); }, 400); // CSP ไม่อนุญาตสคริปต์ในหน้า จึงสั่งพิมพ์จากหน้าหลัก
}

export function isAssetRoute(h) {
  return h === '' || h === '#' || h === '#/' || /^#\/(equipment|locations|reference|audit|inventory|changes|software|issues|compliance|ai|tickets)(\/|\?|#|$)/.test(h);
}
// กันหน้าที่โหลดช้าเขียนทับหน้าที่ผู้ใช้กดไปแล้ว (เช่น แดชบอร์ดโหลดเสร็จหลังเปิดทะเบียนครุภัณฑ์)
// หน้าเก่าโหลดเสร็จทีหลังหน้าล่าสุด = วาดหน้าล่าสุดใหม่อีกครั้ง
const nav = { gen: 0, done: 0 };
export async function route(h, force = false) {
  const g = ++nav.gen;
  await renderRoute(h, force);
  if (g === nav.gen) { nav.done = g; return; }
  if (nav.done === nav.gen && isAssetRoute(location.hash)) { nav.done = 0; await route(location.hash || '#/'); }
}
async function renderRoute(h, force = false) {
  void force;
  H.show('assetView');
  await loadMeta();
  renderNav();
  try {
    let m;
    if (h === '' || h === '#' || h === '#/') await dashboard();
    else if (/^#\/equipment\/new$/.test(h)) await equipmentForm(null);
    else if ((m = h.match(new RegExp(`^#/equipment/(${UUID_RE})/edit$`)))) await equipmentForm(m[1]);
    else if ((m = h.match(new RegExp(`^#/equipment/(${UUID_RE})(\\?.*)?$`)))) await equipmentDetail(m[1], h);
    else if (/^#\/equipment(\?|$)/.test(h)) await equipmentList(h);
    else if (/^#\/locations/.test(h)) await locationsPage();
    else if (/^#\/inventory/.test(h) && moduleOff('inv')) main('<div class="alert">เมนูเบิก-ยืม-คืนปิดใช้งานอยู่</div><p><a href="#/">กลับหน้าภาพรวม</a></p>');
    else if (/^#\/ai(\?|$)/.test(h) && moduleOff('ai') && !isCentral()) main('<div class="alert">เมนูผู้ช่วย AI ปิดใช้งานอยู่</div><p><a href="#/">กลับหน้าภาพรวม</a></p>');
    else if ((m = h.match(new RegExp(`^#/inventory/req/(${UUID_RE})/edit$`)))) await reqForm(m[1]);
    else if ((m = h.match(new RegExp(`^#/inventory/req/(${UUID_RE})$`)))) await reqDetail(m[1]);
    else if (/^#\/inventory\/new/.test(h)) await reqForm(null);
    else if (/^#\/inventory\/docs/.test(h)) await reqList(h);
    else if (/^#\/inventory/.test(h)) await inventoryPage(h);
    else if (/^#\/reference/.test(h)) await referencePage(h);
    else if (/^#\/changes/.test(h)) await changesPage(h);
    else if (/^#\/software/.test(h)) await softwarePage(h);
    else if (/^#\/issues/.test(h)) await issuesPage(h);
    else if (/^#\/compliance/.test(h)) await compliancePage(h);
    else if (/^#\/ai(\?|$)/.test(h)) await aiPage(h);
    else if (/^#\/tickets\/new/.test(h)) await ticketNew(h);
    else if (/^#\/tickets\/stickers/.test(h)) await ticketStickers(h);
    else if (/^#\/tickets\/staff/.test(h)) await staffPortalAdmin(h);
    else if ((m = h.match(new RegExp(`^#/tickets/(${UUID_RE})$`)))) await ticketDetail(m[1]);
    else if (/^#\/tickets/.test(h)) await ticketList(h);
    else if (/^#\/audit/.test(h)) {
      if (!perm('audit.read') || H.me().province_ids) main('<div class="alert bad">Audit Log รวมดูได้เฉพาะ Central Admin และ Auditor ส่วนกลาง</div>');
      else await auditPage(h);
    }
  } catch (e) {
    if (e.status === 401) return;
    main(errorBox(e) + `<p><a href="#/">กลับหน้าภาพรวม</a></p>`);
  }
}
// เมนูที่ปิดไว้ (ซ่อนจากเมนูและแดชบอร์ด · เปิดตรงจาก URL ไม่ได้) · ข้อมูลและ API ยังอยู่ เปิดกลับได้โดยเอาออกจากรายการนี้
// ai: ซ่อนเมนู แต่ Central Admin ยังเข้า #/ai ได้เพื่อตั้งค่า AI (เช่น วิเคราะห์ใบแจ้งปัญหา)
const HIDDEN_MODULES = new Set(['inv', 'ai']);
const moduleOff = (k) => HIDDEN_MODULES.has(k);
function renderNav() {
  const me = H.me();
  const items = [
    ['dash', '#/', '▦', 'แดชบอร์ด'],
    ['eq', '#/equipment', '☰', 'ทะเบียนครุภัณฑ์'],
    ['loc', '#/locations', '⌂', 'สถานที่'],
    ['sw', '#/software', '⧉', 'ซอฟต์แวร์ / License <span id="navSw" class="cnt" hidden title="License หมดอายุแล้วหรือจะหมดใน 30 วัน"></span>'],
    ['tk', '#/tickets', '✆', 'แจ้งปัญหาเครื่อง <span id="navTk" class="cnt" hidden title="เรื่องใหม่ที่ยังไม่มีผู้รับ"></span>'],
    ['inv', '#/inventory', '▤', 'เบิก-ยืม-คืน'],
    ['chg', '#/changes', '⇄', 'คำขอเปลี่ยนแปลง <span id="navChg" class="cnt" hidden></span>'],
    ['ref', '#/reference', '⚑', 'ข้อมูลอ้างอิง'],
    ['cctv', '#/cctv', '◈', 'ผังอาคาร 3 มิติ'],
    ...(perm('audit.read') && !me.province_ids ? [['audit', '#/audit', '✎', 'Audit Log']] : []),
    ['ai', '#/ai', '✦', 'ผู้ช่วย AI'],
    ...(perm('audit.read') && !me.province_ids ? [['comp', '#/compliance', '⛨', 'ควบคุมและตรวจสอบ <span id="navComp" class="cnt" hidden title="ถึงกำหนดทบทวน หรือ Finding เลยกำหนด"></span>']] : []),
  ].filter(([k]) => !moduleOff(k));
  $('sideNav').innerHTML = items.map(([k, href, ic, t]) => `<a data-nav="${k}" href="${href}"><span class="ic">${ic}</span>${t}</a>`).join('');
  const aiLink = document.querySelector('#sideNav [data-nav="ai"]');
  if (aiLink) {
    aiLink.hidden = true;
    api('/ai/status').then((r) => { aiLink.hidden = !(r.data.canManage || Object.values(r.data.features).some((f) => f.enabled && f.allowed)); }).catch(() => {});
  }
  if (isCentral()) startTicketAlerts();
  api('/tickets/stats').then((r) => { const b = $('navTk'); if (b) { b.textContent = r.data.newCount; b.hidden = !r.data.newCount; } }).catch(() => {});
  api('/change-requests?status=PENDING&limit=1').then((r) => { const b = $('navChg'); if (b) { b.textContent = r.meta.pending; b.hidden = !r.meta.pending; } }).catch(() => {});
  api('/software/expiry?limit=1').then((r) => { const b = $('navSw'), n = r.data.expired + r.data.d30; if (b) { b.textContent = n; b.hidden = !n; } }).catch(() => {});
  if (isCentral()) {
    api('/health/summary').then((r) => {
      const n = r.data.checks.filter((c) => ['sec_chain', 'sec_review_due', 'sec_actions_overdue'].includes(c.code)).reduce((a, c) => a + c.count, 0);
      const b = $('navComp'); if (b) { b.textContent = n; b.hidden = !n; }
    }).catch(() => {});
  }
}

// ------------------------------------------------------------------ คำขอเปลี่ยนแปลงจากหน้างาน (Central Admin อนุมัติ)
const CHG_TH = { MOVE: 'ย้ายตำแหน่ง', REPLACE: 'เปลี่ยนเครื่อง', ADD: 'ติดตั้งเพิ่ม', REMOVE: 'ถอดออก' };
const CHGST_TH = { PENDING: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', REJECTED: 'ไม่อนุมัติ', CANCELLED: 'ยกเลิก' };
const AFTER_TH = { IN_STOCK: 'เก็บเข้าคลัง', IN_MAINTENANCE: 'ส่งซ่อม', RETIRED: 'ปลดระวาง' };
function chgDetail(c) {
  const p = c.payload || {}, b = c.before || {};
  const pos = (f, x, y, code) => `ชั้น ${esc(f)} (${esc(x)}, ${esc(y)} ม.)${code ? ` จุด ${esc(code)}` : ''}`;
  if (c.changeType === 'MOVE') return `${esc(b.assetTag)}: ${b.posFloor != null ? pos(b.posFloor, b.posX, b.posY, b.pointCode) : '–'} → ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
  if (c.changeType === 'ADD') return `${esc(p.equipment?.assetTag)} ${esc(p.equipment?.equipmentName)}${p.equipment?.ip ? ` · ${ipv(p.equipment.ip)}` : ''} · ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
  if (c.changeType === 'REPLACE') return `${esc(b.assetTag)} → ${esc(p.newEquipment?.assetTag)} ${esc(p.newEquipment?.equipmentName)} · เครื่องเดิม${AFTER_TH[p.oldStatus] || ''}`;
  return `${esc(b.assetTag)} · ${AFTER_TH[p.targetStatus] || ''}`;
}
async function changesPage(h) {
  setNav('chg');
  const qs = parseHashQuery(h);
  const status = qs.get('status') ?? 'PENDING';
  const r = await api(`/change-requests?limit=300${status ? `&status=${status}` : ''}`);
  const central = r.meta.canApprove;
  main(`<div class="page-h"><h1>คำขอเปลี่ยนแปลงอุปกรณ์จากหน้างาน</h1></div>
    <p class="note">ผู้ปฏิบัติงานแจ้งจากผังอาคาร 3 มิติ (คลิกจุดครุภัณฑ์ › ย้าย / เปลี่ยน / ถอด หรือ ＋ ติดตั้งเพิ่ม)
      ${central ? 'อนุมัติแล้วระบบปรับทะเบียนครุภัณฑ์และตำแหน่งบนผัง 2D/3D ทันที และบันทึก Audit ทุกขั้นตอน' : 'รอ Central Admin อนุมัติ'}</p>
    <div class="chips">${[['PENDING', `รออนุมัติ (${r.meta.pending})`], ['APPROVED', 'อนุมัติแล้ว'], ['REJECTED', 'ไม่อนุมัติ'], ['CANCELLED', 'ยกเลิก'], ['', 'ทั้งหมด']]
      .map(([k, t]) => `<a class="chip ${k === status ? 'on' : ''}" href="#/changes?status=${k}">${t}</a>`).join('')}</div>
    ${r.data.length ? `<div class="tablewrap"><table class="grid chg"><tr><th>เลขที่</th><th>อาคาร</th><th>ประเภท</th><th>รายละเอียด</th><th>ผู้แจ้ง</th><th>สถานะ</th><th></th></tr>
    ${r.data.map((c) => `<tr><td class="mono">${esc(c.requestNo)}<div class="note">${fmtDT(c.requestedAt)}</div></td>
      <td><a href="#/site/${esc(c.siteId)}">${esc(c.siteCode)}</a><div class="note">${esc(c.provinceName)}</div></td><td>${CHG_TH[c.changeType]}</td>
      <td>${chgDetail(c)}${c.note ? `<div class="note">เหตุผล: ${esc(c.note)}</div>` : ''}${c.reviewNote ? `<div class="note">ผู้อนุมัติ: ${esc(c.reviewNote)}</div>` : ''}${c.result?.warning ? `<div class="note warn">${esc(c.result.warning)}</div>` : ''}</td>
      <td>${esc(c.requestedByName)}</td><td><span class="chgst ${c.status}">${CHGST_TH[c.status]}</span>${c.reviewedByName ? `<div class="note">${esc(c.reviewedByName)} · ${fmtDT(c.reviewedAt)}</div>` : ''}</td>
      <td class="acts">${c.status === 'PENDING' && central ? `<button class="primary" data-ok="${esc(c.requestId)}">อนุมัติ</button><button class="danger" data-no="${esc(c.requestId)}">ไม่อนุมัติ</button>` : ''}
        ${c.status === 'PENDING' && (central || c.requestedBy === H.me().id) ? `<button data-cancel="${esc(c.requestId)}">ยกเลิก</button>` : ''}</td></tr>`).join('')}</table></div>`
    : '<p class="note">ไม่มีรายการ</p>'}`);
  const act = async (id, path, body, msg) => {
    try { const x = await api(`/change-requests/${id}/${path}`, { method: 'POST', body }); flash(`${x.data.requestNo}: ${msg}`); route(location.hash, true); } catch (e) { flash(e.message, 'bad'); }
  };
  const box = $('assetMain');
  box.querySelectorAll('[data-ok]').forEach((b) => { b.onclick = () => { const n = prompt('บันทึกการอนุมัติ (ไม่บังคับ)', ''); if (n !== null) act(b.dataset.ok, 'approve', { note: n }, 'อนุมัติแล้ว ทะเบียนและผังปรับแล้ว'); }; });
  box.querySelectorAll('[data-no]').forEach((b) => { b.onclick = () => { const n = prompt('เหตุผลที่ไม่อนุมัติ', ''); if (n) act(b.dataset.no, 'reject', { note: n }, 'ไม่อนุมัติ'); }; });
  box.querySelectorAll('[data-cancel]').forEach((b) => { b.onclick = () => { if (confirm('ยกเลิกคำขอนี้?')) act(b.dataset.cancel, 'cancel', {}, 'ยกเลิกแล้ว'); }; });
}

// ------------------------------------------------------------------ ซอฟต์แวร์ / ใบอนุญาตใช้งาน (ผูกกับเครื่องด้วยเลข Sticker)
const SW_TH = { INSTALLED: 'ติดตั้งแล้ว', ALLOCATED: 'รอติดตั้ง', REMOVED: 'ถอนการติดตั้ง' };
/** ชื่อผู้ถือครอง IP และบัญชี License เห็นได้เฉพาะ Central Admin (เซิร์ฟเวอร์ไม่ส่งค่ามาให้ผู้ใช้อื่น) */
const isCentral = () => H.me().role === 'admin' && !H.me().province_ids;
/** วันหมดอายุ License: แดง = หมดแล้ว, ส้ม = เหลือไม่เกิน 60 วัน */
function swExpiry(d) {
  if (!d) return '–';
  const days = Math.round((new Date(`${d}T00:00:00`) - new Date(new Date().toDateString())) / 864e5);
  const cls = days < 0 ? 'op-ERROR' : days <= 60 ? 'op-WARNING' : '';
  return `${fmtD(d)}${cls ? `<div><span class="badge ${cls}">${days < 0 ? 'หมดอายุแล้ว' : `อีก ${days} วัน`}</span></div>` : ''}`;
}
function swTable(rows, { eqCols = true } = {}) {
  const canW = perm('equipment.write');
  const sens = isCentral();
  return `<div class="tablewrap"><table class="grid sw"><tr>${eqCols ? '<th>จังหวัด / อาคาร</th><th>หน่วยงาน</th>' : ''}<th>ซอฟต์แวร์</th><th>Sticker</th>
    ${eqCols ? '<th>เครื่องในทะเบียน</th>' : ''}${sens ? '<th>IP</th><th>บัญชี License</th><th>ผู้ถือครอง</th>' : ''}<th>ติดตั้ง</th><th>หมดอายุ</th><th>สถานะ</th>${canW ? '<th></th>' : ''}</tr>
  ${rows.map((x) => `<tr>${eqCols ? `<td>${esc(x.provinceName || '–')}<div class="note">${esc(x.siteCode || '')}</div></td><td>${esc(x.orgUnitName)}</td>` : ''}
    <td>${esc(x.vendor)} ${esc(x.productName)}<div class="note">${esc(x.category)}</div></td><td class="mono">${esc(x.stickerNo || '–')}</td>
    ${eqCols ? `<td>${x.equipmentId ? `<a href="#/equipment/${esc(x.equipmentId)}">${esc(x.assetTag)}</a><div class="note">${esc(x.locationName || '')}</div>
      ${x.siteId ? `<a class="note" href="#/site/${esc(x.siteId)}?eq=${esc(x.equipmentId)}">◈ ดูในผัง 3D</a>` : ''}`
      : x.stickerNo ? '<span class="badge op-WARNING">ยังไม่ผูกเครื่อง</span>' : '–'}${x.matchNote ? `<div class="note warn">${esc(x.matchNote)}</div>` : ''}</td>` : ''}
    ${sens ? `<td class="mono">${ipv(x.ipAddress)}</td><td class="mono">${esc(x.licenseAccount)}</td>
    <td>${esc(x.userName || '–')}<div class="note">${esc(x.userPosition)}${x.phone ? ` · ${esc(x.phone)}` : ''}</div></td>` : ''}
    <td class="date">${fmtD(x.installedOn)}</td><td class="date">${swExpiry(x.expiresOn)}</td><td><span class="chgst ${x.status === 'INSTALLED' ? 'APPROVED' : x.status === 'ALLOCATED' ? 'PENDING' : 'CANCELLED'}">${SW_TH[x.status]}</span></td>
    ${canW ? `<td class="acts"><button data-swedit="${esc(x.licenseId)}">แก้ไข</button></td>` : ''}</tr>`).join('')}</table></div>`;
}
let swRows = [];
function bindSwActions(box, reload) {
  box.querySelectorAll('[data-swedit]').forEach((b) => { b.onclick = () => swEdit(b.dataset.swedit, reload); });
}
async function swEdit(id, reload) {
  let x = swRows.find((r) => r.licenseId === id);
  if (!x) x = (await api(`/software?limit=5000`)).data.find((r) => r.licenseId === id);
  if (!x) return;
  H.showDialog(`<h2>${esc(x.vendor)} ${esc(x.productName)}</h2><div class="form">
    <p class="note">${x.sensitiveVisible ? `บัญชี ${esc(x.licenseAccount || '–')} · ` : ''}Sticker ${esc(x.stickerNo || '–')}</p>
    <label>เลขครุภัณฑ์ของเครื่อง (เช่น C.6302-0311 เว้นว่าง = ไม่ผูก) <input id="swTag" value="${esc(x.assetTag || '')}"></label>
    <label>สถานะ <select id="swSt">${Object.entries(SW_TH).map(([k, t]) => `<option value="${k}" ${k === x.status ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    ${x.sensitiveVisible ? `<label>ผู้ถือครอง <input id="swUser" value="${esc(x.userName)}"></label>
    <label>ตำแหน่ง <input id="swPos" value="${esc(x.userPosition)}"></label>
    <label>โทรศัพท์ <input id="swPhone" value="${esc(x.phone)}"></label>
    <label>IP Address <input id="swIp" value="${esc(x.ipAddress)}"></label>` : ''}
    <label>วันที่ติดตั้ง <input type="date" id="swDate" value="${esc(x.installedOn || '')}"></label>
    <label>วันที่สิ้นสุด (หมดอายุ) <input type="date" id="swExp" value="${esc(x.expiresOn || '')}"></label>
    <label>หมายเหตุ <input id="swNote" value="${esc(x.note)}"></label>
    <div id="swErr"></div></div>`, [['del', 'ลบรายการ'], ['save', 'บันทึก']]);
  H.onDialogClose(async (v) => {
    try {
      if (v === 'del') {
        if (!confirm('ลบรายการซอฟต์แวร์นี้?')) return;
        await api(`/software/${id}`, { method: 'DELETE' });
        flash('ลบแล้ว');
      } else if (v === 'save') {
        const body = { status: $('swSt').value, installedOn: $('swDate').value, expiresOn: $('swExp').value, note: $('swNote').value };
        if (x.sensitiveVisible) Object.assign(body, { userName: $('swUser').value, userPosition: $('swPos').value, phone: $('swPhone').value, ipAddress: $('swIp').value });
        if ($('swTag').value.trim() !== (x.assetTag || '')) body.assetTag = $('swTag').value.trim();
        await api(`/software/${id}`, { method: 'PATCH', body });
        flash('บันทึกแล้ว');
      } else return;
      reload();
    } catch (e) { flash(e.message, 'bad'); }
  });
}
async function softwarePage(h) {
  setNav('sw');
  const qs = parseHashQuery(h);
  const params = new URLSearchParams();
  for (const k of ['q', 'provinceId', 'status', 'linked', 'product', 'expiring', 'expiry', 'sort']) if (qs.get(k)) params.set(k, qs.get(k));
  params.set('limit', '2000');
  const [list, sum] = await Promise.all([api(`/software?${params}`), api(`/software/summary?${new URLSearchParams([...params].filter(([k]) => !['limit', 'status', 'linked', 'expiring', 'expiry', 'sort'].includes(k)))}`)]);
  swRows = list.data;
  const provs = H.provinces().filter((p) => !H.me().province_ids || H.me().province_ids.includes(p.id));
  const tot = sum.data.reduce((a, x) => ({ total: a.total + x.total, installed: a.installed + x.installed, allocated: a.allocated + x.allocated,
    linked: a.linked + x.linked, unlinked: a.unlinked + x.unlinked, expired: a.expired + x.expired, expiring: a.expiring + x.expiring }),
  { total: 0, installed: 0, allocated: 0, linked: 0, unlinked: 0, expired: 0, expiring: 0 });
  const link = (k, v) => { const n = new URLSearchParams(params); n.delete('limit'); if (v) n.set(k, v); else n.delete(k); return `#/software${n.toString() ? `?${n}` : ''}`; };
  const canW = perm('equipment.write');
  main(`<div class="page-h"><h1>ซอฟต์แวร์ / ใบอนุญาตใช้งาน (License)</h1>
      <div class="actions">${canW ? `${isCentral() ? '<button class="primary" id="swImp">IMPORT EXCEL</button>' : ''}<button id="swRe" title="จับคู่รายการที่ยังไม่ผูกเครื่องอีกครั้ง หลังนำเข้าครุภัณฑ์เพิ่ม">จับคู่เครื่องใหม่</button>` : ''}
        <a class="btnlink" href="api/v1/software/export?${esc(new URLSearchParams([...params].filter(([k]) => k !== 'limit')).toString())}" download>EXPORT EXCEL</a></div></div>
    <p class="note">ผูกกับเครื่องในทะเบียนครุภัณฑ์ด้วยเลข Sticker ที่ติดเครื่อง (เช่น 6302-0311 → C.6302-0311) · ระบบไม่เก็บรหัสผ่าน
      · ชื่อผู้ถือครอง IP Address และบัญชี License เห็นได้เฉพาะ Central Admin</p>
    <div class="kpis">
      <a class="kpi" href="${link('status', '')}"><span class="k">ทั้งหมด</span><span class="v">${tot.total}</span></a>
      <a class="kpi" href="${link('status', 'INSTALLED')}"><span class="k">ติดตั้งแล้ว</span><span class="v">${tot.installed}</span></a>
      <a class="kpi" href="${link('status', 'ALLOCATED')}"><span class="k">จัดสรรแล้ว รอติดตั้ง</span><span class="v">${tot.allocated}</span></a>
      <a class="kpi" href="${link('linked', 'true')}"><span class="k">ผูกกับเครื่องแล้ว</span><span class="v">${tot.linked}</span></a>
      <a class="kpi ${tot.unlinked ? 'warn' : ''}" href="${link('linked', 'false')}"><span class="k">มี Sticker แต่ไม่พบเครื่อง</span><span class="v">${tot.unlinked}</span></a>
      <a class="kpi ${tot.expired ? 'bad' : tot.expiring ? 'warn' : ''}" href="${link('expiring', '60')}"><span class="k">หมดอายุแล้ว / ใน 60 วัน</span><span class="v">${tot.expired} / ${tot.expiring}</span></a>
    </div>
    <div class="filters">
      <input id="swQ" placeholder="${isCentral() ? 'ค้นหา Sticker, เลขครุภัณฑ์, อีเมล, ผู้ถือครอง, หน่วยงาน, IP' : 'ค้นหา Sticker, เลขครุภัณฑ์, หน่วยงาน'}" value="${esc(qs.get('q') || '')}">
      <select id="swProv"><option value="">ทุกจังหวัด</option>${provs.map((p) => `<option value="${p.id}" ${String(p.id) === qs.get('provinceId') ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <select id="swProd"><option value="">ทุกซอฟต์แวร์</option>${sum.data.map((x) => `<option ${x.productName === qs.get('product') ? 'selected' : ''}>${esc(x.productName)}</option>`).join('')}</select>
      <select id="swStat"><option value="">ทุกสถานะ</option>${Object.entries(SW_TH).map(([k, t]) => `<option value="${k}" ${k === qs.get('status') ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select id="swLink"><option value="">ผูก/ไม่ผูกเครื่อง</option><option value="true" ${qs.get('linked') === 'true' ? 'selected' : ''}>ผูกกับเครื่องแล้ว</option>
        <option value="false" ${qs.get('linked') === 'false' ? 'selected' : ''}>มี Sticker แต่ไม่พบเครื่อง</option></select>
    </div>
    <div class="chips"><span class="note">วันหมดอายุ:</span>${[['', 'ทั้งหมด'], ['expired', 'หมดอายุแล้ว'], ['30', 'ภายใน 30 วัน'], ['60', '31–60 วัน'], ['90', '61–90 วัน']]
      .map(([k2, t]) => `<a class="chip ${(qs.get('expiry') || '') === k2 && !qs.get('expiring') ? 'on' : ''}" href="${link('expiry', k2).replace(/([?&])expiring=[^&]*&?/, '$1').replace(/[?&]$/, '')}">${t}</a>`).join('')}
      <a class="chip ${qs.get('sort') === 'expires' ? 'on' : ''}" href="${link('sort', qs.get('sort') === 'expires' ? '' : 'expires')}">เรียงตามวันหมดอายุ</a></div>
    <p class="note">แสดง ${list.data.length.toLocaleString()} จาก ${list.meta.total.toLocaleString()} รายการ</p>
    ${list.data.length ? swTable(list.data) : '<p class="note">ไม่มีรายการ</p>'}`);
  const go = () => {
    const n = new URLSearchParams();
    for (const [k, id] of [['q', 'swQ'], ['provinceId', 'swProv'], ['product', 'swProd'], ['status', 'swStat'], ['linked', 'swLink']]) if ($(id).value.trim()) n.set(k, $(id).value.trim());
    location.hash = `#/software${n.toString() ? `?${n}` : ''}`;
  };
  $('swQ').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  ['swProv', 'swProd', 'swStat', 'swLink'].forEach((id) => { $(id).onchange = go; });
  bindSwActions($('assetMain'), () => route(location.hash, true));
  if ($('swImp')) $('swImp').onclick = () => swImport();
  if ($('swRe')) $('swRe').onclick = async () => {
    try { const r = (await api('/software/rematch', { method: 'POST', body: {} })).data; flash(`ตรวจ ${r.checked} รายการ ผูกเครื่องเพิ่ม ${r.linked}`); route(location.hash, true); } catch (e) { flash(e.message, 'bad'); }
  };
}
function swImport(out = '', dry = true) {
  H.showDialog(`<h2>นำเข้าซอฟต์แวร์ / License จาก Excel</h2><div class="form">
    <div class="tplbox"><b>รูปแบบไฟล์</b><div>ไฟล์ "รายละเอียดการติดตั้งซอฟต์แวร์" (คอลัมน์ หน่วยงาน · ยี่ห้อ · รุ่น · Sticker No. · IP Address · E-Mail · ผู้ใช้งาน · ตำแหน่ง · วันที่ติดตั้ง · โทรศัพท์)
      หรือไฟล์จากปุ่ม EXPORT EXCEL · อ่านทุกชีตที่มีหัวตารางนี้</div>
      <div class="note">ระบบจับคู่เครื่องจาก Sticker No. กับเลขครุภัณฑ์ (6302-0311 → C.6302-0311) · คอลัมน์รหัสผ่านจะไม่ถูกนำเข้า · นำเข้าซ้ำได้ (ปรับปรุงรายการเดิม)</div></div>
    <label>ไฟล์ .xlsx <input type="file" id="swFile" accept=".xlsx"></label>
    <label class="toggle"><input type="checkbox" id="swDry" ${dry ? 'checked' : ''}> ตรวจอย่างเดียว (ยังไม่บันทึก)</label>
    <div id="swOut">${out}</div></div>`, [['run', 'ตรวจ / นำเข้า']]);
  H.onDialogClose(async (v) => {
    if (v !== 'run') return;
    const f = $('swFile').files[0];
    if (!f) return alert('เลือกไฟล์ก่อน');
    const d = $('swDry').checked;
    const fd = new FormData();
    fd.append('file', f);
    let html;
    try {
      const r = (await api(`/software/import${d ? '?dryRun=true' : ''}`, { method: 'POST', form: fd })).data;
      html = `<div class="alert ${r.errors.length ? 'warn' : 'ok'}">${d ? 'ตรวจแล้ว' : 'นำเข้าแล้ว'} ${r.rows} แถว (ชีต ${r.sheets.map(esc).join(', ')})
        ${d ? '' : `· ใหม่ ${r.created} · ปรับปรุง ${r.updated}`}<br>ติดตั้งแล้ว ${r.installed} · รอติดตั้ง ${r.allocated} · ผูกกับเครื่อง ${r.linked} · มี Sticker แต่ไม่พบเครื่อง ${r.unlinked}
        ${r.ipDiffers ? ` · IP ต่างจากทะเบียน ${r.ipDiffers}` : ''}${r.productFixed ? ` · แก้ชื่อสะกดผิด (Acobat → Acrobat) ${r.productFixed}` : ''}
        ${r.ignoredColumns.length ? `<br><b>ไม่ได้นำเข้าคอลัมน์รหัสผ่าน:</b> ${r.ignoredColumns.map(esc).join(', ')} — ระบบไม่เก็บรหัสผ่าน` : ''}
        ${d ? '<br>เอาเครื่องหมาย "ตรวจอย่างเดียว" ออกแล้วกดอีกครั้งเพื่อบันทึก' : ''}</div>
        ${r.errors.length ? `<b>แถวที่ข้าม ${r.errors.length}</b><div class="scroll"><table class="grid">${r.errors.map((x) => `<tr><td>${esc(x.row)}</td><td>${esc(x.message)}</td></tr>`).join('')}</table></div>` : ''}
        ${r.unmatched.length ? `<b>ไม่พบเครื่อง ${r.unlinked}</b><div class="scroll"><table class="grid">${r.unmatched.map((x) => `<tr><td>${esc(x.row)}</td><td class="mono">${esc(x.stickerNo)}</td><td>${esc(x.orgUnitName)}</td><td class="note">${esc(x.reason)}</td></tr>`).join('')}</table></div>` : ''}`;
      if (!d) flash('นำเข้าซอฟต์แวร์สำเร็จ');
    } catch (e) { html = errorBox(e); }
    swImport(html, d);
    if (!d && !html.includes('alert bad')) route(location.hash, true);
  });
}

// ------------------------------------------------------------------ ตรวจปัญหาล่วงหน้า (เฉพาะ Central Admin)
const SEV = { critical: ['วิกฤต', 'bad'], warning: ['เตือน', 'warn'], info: ['ควรตรวจสอบ', 'info'] };
let ipTimer;
/** ตรวจ IP ระหว่างพิมพ์: ใช้อยู่กับเครื่องอื่นหรือใน License ของเครื่องอื่นหรือไม่ */
function ipCheck(v, equipmentId, box) {
  clearTimeout(ipTimer);
  ipTimer = setTimeout(async () => {
    const ip = String(v || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { box.innerHTML = ''; return; }
    try {
      const r = (await api(`/health/ip-check?ip=${encodeURIComponent(ip)}&equipmentId=${encodeURIComponent(equipmentId || '')}`)).data;
      const used = [...r.equipment.map((x) => `ครุภัณฑ์ <a href="#/equipment/${esc(x.equipmentId)}">${esc(x.assetTag)}</a> <span class="note">${esc(x.locationName || '')}</span>`),
        ...r.software.map((x) => `License Sticker ${esc(x.stickerNo || '–')}${x.assetTag ? ` (${esc(x.assetTag)})` : ''} <span class="note">${esc(x.orgUnitName)}</span>`)];
      box.innerHTML = !r.valid ? '<div class="alert warn">รูปแบบ IP ไม่ถูกต้อง</div>'
        : used.length ? `<div class="alert bad">⚠ IP ${ipv(ip)} ถูกใช้อยู่แล้ว: ${used.join(' · ')}</div>` : `<div class="alert ok">IP ${ipv(ip)} ยังไม่มีเครื่องอื่นใช้</div>`;
    } catch { box.innerHTML = ''; }
  }, 400);
}
async function issuesPage(h) {
  setNav('dash');   // เปิดจากแถวแจ้งเตือนบนแดชบอร์ด (ไม่มีเมนูแยก)
  if (!isCentral()) { main('<div class="alert bad">การตรวจปัญหาล่วงหน้าใช้ได้เฉพาะ Central Admin</div>'); return; }
  const qs = parseHashQuery(h.split('#').slice(0, 2).join('#'));
  const provs = H.provinces();
  const pid = qs.get('provinceId') || '';
  main('<div class="note">กำลังตรวจข้อมูลทั้งระบบ…</div>');
  const r = (await api(`/health/issues?${new URLSearchParams([...(pid ? [['provinceId', pid]] : []), ...(issuesPage.refresh ? [['refresh', '1']] : [])])}`)).data;
  issuesPage.refresh = false;
  const item = (x) => `<tr><td>${x.equipmentId ? `<a href="#/equipment/${esc(x.equipmentId)}">${esc(x.assetTag)}</a>` : x.siteId ? `<a href="#/site/${esc(x.siteId)}">${esc(x.assetTag || '')}</a>` : `<span class="mono">${esc(x.assetTag || '')}</span>`}</td>
    <td>${x.siteName ? `${esc(x.siteName)}<div class="note">${esc([x.provinceName, x.siteCode].filter(Boolean).join(' · '))}</div>` : esc(x.siteCode || x.provinceName || '–')}${x.locationName ? `<div class="note">${esc(x.locationName)}</div>` : ''}</td><td class="mono">${x.ip ? ipv(x.ip) : '–'}</td>
    <td>${esc(x.detail || '')}${x.since ? `<div class="note">ตั้งแต่ ${fmtDT(x.since)}</div>` : ''}${x.date ? `<div class="note">${fmtD(x.date)}</div>` : ''}</td></tr>`;
  main(`<div class="page-h"><h1>ตรวจปัญหาล่วงหน้า</h1><div class="actions"><a class="btnlink" href="api/v1/health/export${pid ? `?provinceId=${esc(pid)}` : ''}" download>EXPORT EXCEL</a><button id="issRe">ตรวจอีกครั้ง</button></div></div>
    <p class="note">ตรวจเมื่อ ${fmtDT(r.generatedAt)} · ระบบสแกนทะเบียนครุภัณฑ์ ทะเบียนซอฟต์แวร์ และประวัติอุปกรณ์ดับ ทุกจังหวัด · เห็นเฉพาะ Central Admin</p>
    <div class="kpis">
      <div class="kpi ${r.critical ? 'bad' : 'ok'}"><span class="k">วิกฤต</span><span class="v">${r.critical}</span></div>
      <div class="kpi ${r.warning ? 'warn' : 'ok'}"><span class="k">เตือน</span><span class="v">${r.warning}</span></div>
      <div class="kpi info"><span class="k">ควรตรวจสอบ</span><span class="v">${r.info}</span></div>
    </div>
    <div class="filters"><select id="issProv"><option value="">ทุกจังหวัด</option>${provs.map((p) => `<option value="${p.id}" ${String(p.id) === pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
    ${r.checks.map((c) => `<details class="box issue" id="${esc(c.code)}" ${c.count && c.severity !== 'info' ? 'open' : ''}>
      <summary><span class="badge ${c.count ? `sev-${c.severity}` : ''}">${SEV[c.severity][0]}</span> <b>${esc(c.title)}</b> <span class="cnt">${c.count}</span></summary>
      <p class="note">${esc(c.hint)}</p>
      ${c.count ? `<div class="tablewrap"><table class="grid"><tr><th>เครื่อง / รหัส</th><th>อาคาร / สถานที่</th><th>IP</th><th>รายละเอียด</th></tr>${c.items.map(item).join('')}</table></div>
        ${c.count > c.items.length ? `<p class="note">แสดง ${c.items.length} จาก ${c.count} รายการ</p>` : ''}` : '<p class="note">ไม่พบปัญหา ✓</p>'}
    </details>`).join('')}`);
  $('issProv').onchange = (e) => { location.hash = `#/issues${e.target.value ? `?provinceId=${e.target.value}` : ''}`; };
  $('issRe').onclick = () => { issuesPage.refresh = true; issuesPage(location.hash); };
  const anchor = h.split('#')[2];
  if (anchor && $(anchor)) { $(anchor).open = true; $(anchor).scrollIntoView(); }
}

export function mountAssets(helpers) { H = helpers; }
