// Enterprise Asset & Infrastructure Management — หน้าเว็บโมดูลทะเบียนสินทรัพย์ (Phase 1)
// ตาม UI Wireframe ในเอกสาร BRD v1.0 Part E: Dashboard / Equipment List / Detail / Register-Edit / Lifecycle Transition
// เส้นทาง: #/  #/equipment?…  #/equipment/new  #/equipment/<id>  #/equipment/<id>/edit  #/locations  #/reference  #/audit

const LC_TH = { PLANNED: 'วางแผน', ORDERED: 'สั่งซื้อแล้ว', RECEIVED: 'รับมอบแล้ว', IN_STOCK: 'อยู่ในคลัง', DEPLOYED: 'ติดตั้งใช้งาน',
  IN_MAINTENANCE: 'ซ่อมบำรุง', TRANSFERRED: 'โอนย้าย', RETIRED: 'ปลดระวาง', DISPOSED: 'จำหน่ายแล้ว' };
const OP_TH = { UNKNOWN: 'ไม่ทราบ', ONLINE: 'ออนไลน์', OFFLINE: 'ออฟไลน์', WARNING: 'คำเตือน', ERROR: 'ขัดข้อง', MAINTENANCE: 'ปิดซ่อมบำรุง' };
const CR_TH = { LOW: 'ต่ำ', MEDIUM: 'ปานกลาง', HIGH: 'สูง', CRITICAL: 'วิกฤต' };
const CAT_TH = { IT_NETWORK: 'IT & Network', SECURITY: 'Security', POWER: 'Electrical & Power', FACILITY: 'Facility & Building', IOT: 'IoT & Other', OTHER: 'อื่น ๆ' };
const LT_TH = { SITE: 'ไซต์', BUILDING: 'อาคาร', FLOOR: 'ชั้น', ROOM: 'ห้อง', OTHER: 'อื่น ๆ' };
const ACTION_TH = { CREATE: 'สร้าง', UPDATE: 'แก้ไข', DELETE: 'ลบ', STATUS_CHANGE: 'เปลี่ยนสถานะ', TRANSFER: 'โอนย้าย', IMPORT: 'นำเข้า', EXPORT: 'ส่งออก' };

let H; // helper จาก app.js: { esc, showDialog, onDialogClose, me, provinces, show }
const st = { meta: null, ref: null, lastList: '#/equipment' };
const $ = (id) => document.getElementById(id);
const esc = (s) => H.esc(s);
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
const refOptions = (list, idKey, label, sel, blank = '— ไม่ระบุ —') => `<option value="">${esc(blank)}</option>`
  + list.filter((x) => x.isActive !== false || x[idKey] === sel).map((x) => `<option value="${x[idKey]}" ${x[idKey] === sel ? 'selected' : ''}>${esc(label(x))}</option>`).join('');

function main(html) { $('assetMain').innerHTML = html; $('assetMain').scrollTop = 0; }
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
  const d = (await api('/dashboard')).data;
  const k = d.kpi;
  const card = (label, v, href, cls = '') => `<a class="kpi ${cls}" href="${href}"><span class="k">${label}</span><span class="v">${v ?? '–'}</span></a>`;
  const bars = (obj, labels, order) => {
    const keys = (order || Object.keys(obj)).filter((x) => obj[x]);
    const max = Math.max(1, ...keys.map((x) => obj[x]));
    return keys.length ? keys.map((x) => `<div class="bar"><span class="bl">${esc(labels[x] || x)}</span><span class="bt"><i style="width:${(obj[x] / max) * 100}%"></i></span><span class="bn">${obj[x]}</span></div>`).join('')
      : '<div class="note">ยังไม่มีข้อมูล</div>';
  };
  main(`
    <div class="page-h"><h1>ภาพรวมสินทรัพย์</h1>${perm('equipment.write') ? '<a class="btnlink primary" href="#/equipment/new">+ ลงทะเบียนอุปกรณ์</a>' : ''}</div>
    <div class="kpis">
      ${card('อุปกรณ์ทั้งหมด', k.totalAssets, '#/equipment')}
      ${card('ติดตั้งใช้งาน', k.deployed, '#/equipment?lifecycleStatus=DEPLOYED', 'ok')}
      ${card('อยู่ระหว่างซ่อมบำรุง', k.inMaintenance, '#/equipment?lifecycleStatus=IN_MAINTENANCE', 'info')}
      ${card('ประกันหมดใน 90 วัน', k.warrantyExpiring90d, '#/equipment?warrantyExpiringDays=90', 'warn')}
      ${card('Offline / Alert', k.offlineAlert, '#/equipment?alert=true', 'bad')}
    </div>
    <div class="kpis small">
      <div class="kpi"><span class="k">Monitoring Coverage</span><span class="v">${k.monitoringCoverage === null ? '–' : `${k.monitoringCoverage}%`}</span></div>
      <div class="kpi"><span class="k">Data Completeness</span><span class="v">${k.dataCompleteness === null ? '–' : `${k.dataCompleteness}%`}</span></div>
      <div class="kpi"><span class="k">ประกันหมดแล้ว (ยังใช้งาน)</span><span class="v">${k.warrantyExpired}</span></div>
    </div>
    <div class="cols">
      <section class="box"><h2>ตามวงจรชีวิต</h2>${bars(d.byLifecycle, LC_TH, st.meta.lifecycle)}</section>
      <section class="box"><h2>ตามกลุ่มอุปกรณ์</h2>${bars(d.byCategory, CAT_TH, st.meta.categories)}</section>
      <section class="box"><h2>สถานะการทำงาน</h2>${bars(d.byOperational, OP_TH, st.meta.operational)}</section>
    </div>
    <section class="box"><h2>การเปลี่ยนสถานะล่าสุด</h2>
      ${d.recentChanges.length ? `<div class="tblwrap"><table class="grid"><tr><th>เวลา</th><th>อุปกรณ์</th><th>มิติ</th><th>สถานะ</th><th>โดย</th><th>เหตุผล</th></tr>
      ${d.recentChanges.map((r) => `<tr><td>${fmtDT(r.changedAt)}</td><td><a href="#/equipment/${r.equipmentId}">${esc(r.assetTag)}</a> <span class="note">${esc(r.equipmentName)}</span></td>
        <td>${r.domain === 'LIFECYCLE' ? 'Lifecycle' : 'Operational'}</td>
        <td>${r.oldStatus ? `${badge(r.domain === 'LIFECYCLE' ? 'lc' : 'op', r.oldStatus)} → ` : ''}${badge(r.domain === 'LIFECYCLE' ? 'lc' : 'op', r.newStatus)}</td>
        <td>${esc(r.changedBy || (r.source === 'AUTOMATED' ? 'อัตโนมัติ' : '–'))}</td><td class="note">${esc(r.reason)}</td></tr>`).join('')}</table></div>`
    : '<div class="empty">ยังไม่มีอุปกรณ์ในทะเบียน</div>'}
    </section>`);
}

// ------------------------------------------------------------------ Equipment List (Screen 2)
const LIST_FILTERS = ['q', 'equipmentType', 'locationId', 'lifecycleStatus', 'operationalStatus', 'criticality', 'ownerOrgUnitId', 'warrantyExpiringDays', 'alert', 'includeDisposed', 'sort', 'page'];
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
  const special = [qs.get('warrantyExpiringDays') && `ประกันหมดใน ${esc(qs.get('warrantyExpiringDays'))} วัน`, qs.get('alert') === 'true' && 'Offline / Alert']
    .filter(Boolean);
  main(`
    <div class="page-h"><h1>ทะเบียนอุปกรณ์</h1>
      <div class="actions">
        <a class="btnlink" id="eqExport" href="api/v1/equipment/export?${esc(params.toString())}" download>EXPORT EXCEL</a>
        ${perm('equipment.write') ? '<button id="eqImport">IMPORT EXCEL</button><a class="btnlink primary" href="#/equipment/new">+ ลงทะเบียนอุปกรณ์</a>' : ''}
      </div></div>
    <form id="eqFilter" class="filters">
      <input type="search" name="q" placeholder="ค้นหา Asset Tag / Serial / ชื่อ / IP / MAC" value="${esc(qs.get('q') || '')}">
      <select name="equipmentType">${refOptions(ref.types, 'typeCode', (t) => `${t.typeCode} · ${t.typeName}`, qs.get('equipmentType'), 'ทุกประเภท')}</select>
      <select name="locationId">${locOptions(ref.locs, qs.get('locationId'), 'ทุกสถานที่', { activeOnly: false })}</select>
      <select name="lifecycleStatus">${opt(st.meta.lifecycle, qs.get('lifecycleStatus'), LC_TH, 'ทุก Lifecycle')}</select>
      <select name="operationalStatus">${opt(st.meta.operational, qs.get('operationalStatus'), OP_TH, 'ทุก Operational')}</select>
      <select name="criticality">${opt(st.meta.criticality, qs.get('criticality'), CR_TH, 'ทุกระดับความสำคัญ')}</select>
      <select name="ownerOrgUnitId">${refOptions(ref.orgs, 'orgUnitId', (o) => `${o.orgUnitCode} · ${o.orgUnitName}`, qs.get('ownerOrgUnitId'), 'ทุกหน่วยงาน')}</select>
      <label class="toggle"><input type="checkbox" name="includeDisposed" value="true" ${qs.get('includeDisposed') === 'true' ? 'checked' : ''}> รวมที่จำหน่ายแล้ว</label>
      <button class="primary" type="submit">ค้นหา</button><a class="btnlink" href="#/equipment">ล้าง</a>
    </form>
    ${special.length ? `<div class="alert warn">ตัวกรองพิเศษ: ${special.join(' · ')}</div>` : ''}
    <div class="note">พบ ${pg.total.toLocaleString('th-TH')} รายการ</div>
    ${res.data.length ? `<div class="tblwrap"><table class="grid eq"><tr>${th('assetTag', 'Asset Tag')}${th('equipmentName', 'ชื่ออุปกรณ์')}${th('type', 'ประเภท')}${th('location', 'สถานที่')}
      ${th('lifecycleStatus', 'Lifecycle')}${th('operationalStatus', 'Operational')}${th('criticality', 'ความสำคัญ')}<th>เจ้าของ</th>${th('updatedAt', 'อัปเดต')}</tr>
      ${res.data.map((e) => `<tr data-go="${e.equipmentId}"><td class="mono"><a href="#/equipment/${e.equipmentId}">${esc(e.assetTag)}</a></td>
        <td>${esc(e.equipmentName)}${e.primaryIp ? `<div class="note mono">${esc(e.primaryIp)}</div>` : ''}</td><td>${esc(e.typeCode)}</td>
        <td>${esc(e.locationName || '–')}</td><td>${badge('lc', e.lifecycleStatus)}</td><td>${badge('op', e.operationalStatus)}</td>
        <td>${badge('cr', e.criticality)}</td><td>${esc(e.ownerOrgUnitCode || '–')}</td><td class="note">${fmtDT(e.updatedAt)}</td></tr>`).join('')}</table></div>
      <div class="pager">${pg.page > 1 ? `<a href="#" data-page="${pg.page - 1}">‹ ก่อนหน้า</a>` : ''}<span>หน้า ${pg.page} / ${Math.max(1, pg.totalPages)}</span>
        ${pg.page < pg.totalPages ? `<a href="#" data-page="${pg.page + 1}">ถัดไป ›</a>` : ''}</div>`
    : `<div class="empty">ไม่พบอุปกรณ์${perm('equipment.write') && !params.toString() ? ' — กด "+ ลงทะเบียนอุปกรณ์" หรือ IMPORT EXCEL เพื่อเริ่ม' : ''}</div>`}`);
  const go = (patch) => {
    const n = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
    location.hash = `#/equipment${n.toString() ? `?${n}` : ''}`;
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
}

function openImport() {
  H.showDialog(`<h2>นำเข้าทะเบียนอุปกรณ์จาก Excel</h2>
    <div class="form">
      <p class="note">ใช้ไฟล์จากปุ่ม EXPORT EXCEL เป็นแม่แบบ (ชีต "Equipment") · แถวที่ asset_tag ตรงกับที่มีอยู่จะถูกปรับปรุง แถวใหม่จะถูกลงทะเบียน
        · ระบบตรวจทุกแถวก่อน ถ้ามีข้อผิดพลาดแม้แถวเดียวจะไม่บันทึกอะไรเลย · ห้ามใส่รหัสผ่านอุปกรณ์ในไฟล์</p>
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
      html = dry ? `<div class="alert ok">ตรวจผ่านทั้ง ${r.rows} แถว: ลงทะเบียนใหม่ ${r.toCreate} · ปรับปรุง/ตรวจ ${r.toUpdateOrCheck} — เอาเครื่องหมาย "ตรวจอย่างเดียว" ออกแล้วกดอีกครั้งเพื่อบันทึก</div>`
        : `<div class="alert ok">นำเข้าแล้ว ${r.rows} แถว: ใหม่ ${r.created} · ปรับปรุง ${r.updated} · ไม่เปลี่ยน ${r.unchanged}</div>`;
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
  const tabs = [['overview', 'ภาพรวม'], ['identifiers', `ตัวระบุ (${e.identifiers.length})`], ['ownership', 'สถานที่และเจ้าของ'], ['history', 'ประวัติสถานะ'],
    ...(canAudit ? [['audit', 'Audit']] : [])];
  main(`
    <div class="crumb"><a href="${esc(st.lastList)}">ทะเบียนอุปกรณ์</a> › ${esc(e.assetTag)}</div>
    <div class="page-h"><div><h1>${esc(e.equipmentName)}</h1>
      <div class="sum"><span class="mono tag">${esc(e.assetTag)}</span> ${esc(e.typeCode)} · ${esc(e.typeName)}
        ${badge('lc', e.lifecycleStatus)} ${badge('op', e.operationalStatus)} ${badge('cr', e.criticality)}</div></div>
      <div class="actions">
        ${perm('equipment.write') && !disposed ? `<a class="btnlink" href="#/equipment/${e.equipmentId}/edit">แก้ไข</a>` : ''}
        ${perm('equipment.lifecycle') && e.allowedTransitions.length ? '<button class="primary" id="acLife">เปลี่ยนสถานะ Lifecycle</button>' : ''}
        ${perm('equipment.operational') && !disposed ? '<button id="acOp">บันทึกสถานะการทำงาน</button>' : ''}
        ${perm('equipment.assign') && !disposed ? '<button id="acMove">โอนย้าย</button>' : ''}
        ${perm('equipment.lifecycle') && e.allowedTransitions.includes('RETIRED') ? '<button class="danger" id="acRetire">ปลดระวาง</button>' : ''}
        ${site ? `<a class="btnlink" href="#/site/${site.siteId}">ดูในผัง CCTV 3 มิติ</a>` : ''}
      </div></div>
    <div class="tabs">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div>
    <div id="eqTab"></div>`);
  $('assetMain').querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { location.hash = `#/equipment/${e.equipmentId}?tab=${b.dataset.tab}`; }; });
  const kv = (rows) => `<table class="kv">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
  const T = $('eqTab');
  if (tab === 'overview') {
    T.innerHTML = `<div class="cols"><section class="box"><h2>ข้อมูลอุปกรณ์</h2>${kv([
      ['Equipment ID', `<span class="mono">${esc(e.equipmentId)}</span>`], ['ผู้ผลิต', esc(e.manufacturerName || '–')], ['รุ่น', esc(e.model || '–')],
      ['Serial Number', `<span class="mono">${esc(e.serialNumber || '–')}</span>`], ['IP หลัก', `<span class="mono">${esc(e.primaryIp || '–')}</span>`],
      ['รายละเอียด', esc(e.description || '–')]])}</section>
      <section class="box"><h2>จัดซื้อและประกัน</h2>${kv([
      ['วันที่ซื้อ', fmtD(e.purchaseDate)], ['ราคาซื้อ', money(e.purchaseCost, e.currencyCode)],
      ['วันสิ้นสุดประกัน', `${fmtD(e.warrantyEndDate)}${e.warrantyEndDate && e.warrantyEndDate < new Date().toISOString().slice(0, 10) ? ' <span class="badge cr-CRITICAL">หมดประกัน</span>' : ''}`]])}
      <h2>สถานะ</h2>${kv([['Lifecycle', badge('lc', e.lifecycleStatus)],
      ['Operational', `${badge('op', e.operationalStatus)} <span class="note">${e.operationalSource === 'AUTOMATED' ? 'อัตโนมัติ' : 'บันทึกด้วยตนเอง'} · ${fmtDT(e.operationalAt)}</span>`],
      ['สร้างโดย', `${esc(e.createdBy)} · ${fmtDT(e.createdAt)}`], ['แก้ไขล่าสุด', `${esc(e.updatedBy)} · ${fmtDT(e.updatedAt)}`]])}</section></div>`;
  } else if (tab === 'identifiers') {
    T.innerHTML = `<section class="box">${e.identifiers.length ? `<table class="grid"><tr><th>ประเภท</th><th>ค่า</th><th>ค่าหลัก</th><th></th></tr>
      ${e.identifiers.map((i) => `<tr><td>${esc(i.identifierType)}</td><td class="mono">${esc(i.identifierValue)}</td><td>${i.isPrimary ? '✓' : ''}</td>
        <td>${perm('equipment.write') && !disposed ? `<button data-del="${i.identifierId}">ลบ</button>` : ''}</td></tr>`).join('')}</table>`
    : '<div class="note">ยังไม่มีตัวระบุ</div>'}
      ${perm('equipment.write') && !disposed ? `<form id="idForm" class="inline"><select name="t">${opt(st.meta.identifierTypes, 'IP')}</select>
        <input name="v" placeholder="10.109.1.10 / AA:BB:CC:DD:EE:FF / hostname" required><label class="toggle"><input type="checkbox" name="p"> ค่าหลัก</label>
        <button class="primary">เพิ่ม</button></form><div id="idErr"></div>` : ''}
      <p class="note">ไม่เก็บรหัสผ่านหรือ credential ของอุปกรณ์ในทะเบียน</p></section>`;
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
      ${hist.map((x) => { const k = x.domain === 'LIFECYCLE' ? 'lc' : 'op'; return `<tr><td>${fmtDT(x.effectiveAt)}</td><td>${x.domain === 'LIFECYCLE' ? 'Lifecycle' : 'Operational'}</td>
        <td>${x.oldStatus ? badge(k, x.oldStatus) : '–'}</td><td>${badge(k, x.newStatus)}</td><td>${x.source === 'AUTOMATED' ? 'อัตโนมัติ' : 'ผู้ใช้'}</td>
        <td>${esc(x.changedBy)}</td><td class="note">${esc(x.reason)}</td></tr>`; }).join('')}</table></div></section>`;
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
  H.showDialog(`<h2>เปลี่ยนสถานะ Lifecycle — ${esc(e.assetTag)}</h2>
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
      <p class="note">สถานะการทำงาน (Operational) แยกจากวงจรชีวิต ใช้บันทึกผลตรวจหน้างาน หรือยืนยันเหตุการณ์ที่ระบบแจ้ง</p>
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
    <div class="crumb"><a href="${esc(st.lastList)}">ทะเบียนอุปกรณ์</a> › ${e ? `<a href="#/equipment/${e.equipmentId}">${esc(e.assetTag)}</a> › แก้ไข` : 'ลงทะเบียนอุปกรณ์'}</div>
    <h1>${e ? `แก้ไข ${esc(e.assetTag)}` : 'ลงทะเบียนอุปกรณ์'}</h1>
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
      'purchaseDate', 'purchaseCost', 'currencyCode', 'warrantyEndDate']) body[n] = val(n) || null;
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
  main(`
    <div class="page-h"><h1>สถานที่</h1>${canEdit ? '<button class="primary" id="locNew">+ เพิ่มสถานที่</button>' : ''}</div>
    <p class="note">โครงสร้างลำดับชั้น ไซต์ › อาคาร › ชั้น › ห้อง · สถานที่ลูกใช้จังหวัดเดียวกับสถานที่แม่ · เชื่อมไซต์กับผัง CCTV 3 มิติได้</p>
    ${rows.length ? `<div class="tblwrap"><table class="grid"><tr><th>รหัส / ชื่อ</th><th>ประเภท</th><th>จังหวัด</th><th>ผัง 3 มิติ</th><th>อุปกรณ์</th><th></th></tr>
    ${rows.map((l) => `<tr class="${l.isActive ? '' : 'off'}"><td style="padding-left:${8 + l.depth * 18}px"><span class="mono">${esc(l.locationCode)}</span> · ${esc(l.locationName)}${l.isActive ? '' : ' <span class="note">(ปิดใช้งาน)</span>'}</td>
      <td>${esc(LT_TH[l.locationType] || l.locationType)}</td><td>${esc(l.provinceName || '–')}</td>
      <td>${l.siteId ? `<a href="#/site/${l.siteId}">เปิดผัง</a>` : ''}</td>
      <td><a href="#/equipment?locationId=${l.locationId}">${l.equipmentCount}</a></td>
      <td>${canEdit ? `<button data-edit="${l.locationId}">แก้ไข</button> <button data-child="${l.locationId}">+ ลูก</button>` : ''}</td></tr>`).join('')}</table></div>`
    : '<div class="empty">ยังไม่มีสถานที่</div>'}`);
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
function auditTable(rows) {
  if (!rows.length) return '<div class="note">ไม่มีรายการ</div>';
  const show = (o) => (o && Object.keys(o).length ? `<pre>${esc(JSON.stringify(o, null, 1).slice(0, 1500))}</pre>` : '');
  return `<div class="tblwrap"><table class="grid audit"><tr><th>เวลา</th><th>ผู้กระทำ</th><th>การกระทำ</th><th>รายการ</th><th>ก่อน</th><th>หลัง</th></tr>
    ${rows.map((a) => `<tr><td>${fmtDT(a.occurredAt)}</td><td>${esc(a.actor)}<div class="note">${esc(a.ip || '')}</div></td>
      <td>${esc(ACTION_TH[a.action] || a.action)}<div class="note">${esc(a.entityName || '')}</div></td>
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
      <select name="entity">${opt(['Equipment', 'EquipmentIdentifier', 'EquipmentType', 'Manufacturer', 'OrgUnit', 'Location'], qs.get('entity'), {}, 'ทุก Entity')}</select>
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

// ------------------------------------------------------------------ เส้นทาง
const UUID_RE = '[0-9a-fA-F-]{36}';
/** คืน true ถ้าเป็นเส้นทางของโมดูลสินทรัพย์ */
export function isAssetRoute(h) {
  return h === '' || h === '#' || h === '#/' || /^#\/(equipment|locations|reference|audit)(\/|\?|$)/.test(h);
}
export async function route(h, force = false) {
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
    else if (/^#\/reference/.test(h)) await referencePage(h);
    else if (/^#\/audit/.test(h)) {
      if (!perm('audit.read') || H.me().province_ids) main('<div class="alert bad">Audit Log รวมดูได้เฉพาะ Central Admin และ Auditor ส่วนกลาง</div>');
      else await auditPage(h);
    }
  } catch (e) {
    if (e.status === 401) return;
    main(errorBox(e) + `<p><a href="#/">กลับหน้าภาพรวม</a></p>`);
  }
}
function renderNav() {
  const me = H.me();
  const items = [
    ['dash', '#/', '▦', 'แดชบอร์ด'],
    ['eq', '#/equipment', '☰', 'ทะเบียนอุปกรณ์'],
    ['loc', '#/locations', '⌂', 'สถานที่'],
    ['ref', '#/reference', '⚑', 'ข้อมูลอ้างอิง'],
    ['cctv', '#/cctv', '◈', 'ผัง CCTV 3 มิติ'],
    ...(perm('audit.read') && !me.province_ids ? [['audit', '#/audit', '✎', 'Audit Log']] : []),
  ];
  const later = ['Inventory', 'Maintenance', 'Work Order', 'Reports'];
  $('sideNav').innerHTML = items.map(([k, href, ic, t]) => `<a data-nav="${k}" href="${href}"><span class="ic">${ic}</span>${t}</a>`).join('')
    + `<div class="soon">ระยะถัดไป<br>${later.map((x) => `<span>${x}</span>`).join('')}</div>`;
}

export function mountAssets(helpers) { H = helpers; }
