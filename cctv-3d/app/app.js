// CCTV 3D Floor Monitor — ต้นแบบตามเอกสาร "กระบวนการกลาง"
// ทำงานได้ 2 โหมด: จำลอง (ไม่มี Gateway) และ Gateway (เรียก API ตาม resources/03-gateway-api.md)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

// ------------------------------------------------------------------ ค่าคงที่
const FLOOR_GAP = 11;               // ระยะห่างระหว่างชั้นในฉาก (หน่วยฉาก = เมตรตามแนวราบ)
const PLAN_DIR = 'plans/';
const SAMPLE_URL = 'data/sample-site.json';
const XLSX_SOURCES = [              // ลองไฟล์ในเครื่องก่อน (ใช้ออฟไลน์ในไซต์) แล้วค่อย CDN ทางการของ SheetJS
  'vendor/xlsx.full.min.js',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  // สำรองเมื่อเข้า cdn.sheetjs.com ไม่ได้ (เช่นหน้าที่โฮสต์บน claude.ai) — รุ่นนี้มีช่องโหว่กับไฟล์ที่ถูกแต่งมา ใช้กับไฟล์ของหน่วยงานเองเท่านั้น
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
];
const COLORS = { on: 0x22c55e, off: 0xef4444, unk: 0x94a3b8, unreg: 0xa78bfa, rack: 0xf59e0b, cable: 0xfacc15, cone: 0x6cc4ff, review: 0xfbbf24 };

// คอลัมน์ Excel ต้องตรงกับ scripts/make_resources.py
const COLUMNS = {
  Floors: ['floor', 'name', 'plan_file', 'width_m', 'depth_m', 'elevation_m'],
  Racks: ['rack_id', 'name', 'floor', 'x_m', 'y_m', 'uplink_to'],
  Switches: ['switch_stk', 'ip', 'rack_id', 'ports', 'sfp_ports', 'surge_stk', 'psu_sn'],
  NVRs: ['nvr_code', 'ip', 'rack_id', 'channels'],
  Cameras: ['camera_name', 'type', 'stk_code', 'ip', 'floor', 'point_no', 'x_m', 'y_m', 'direction_deg', 'fov_deg',
    'range_m', 'stream_url', 'switch_stk', 'switch_port', 'rack_id', 'nvr_code', 'nvr_channel', 'in_out'],
};
const NUMERIC = new Set(['floor', 'width_m', 'depth_m', 'elevation_m', 'x_m', 'y_m', 'ports', 'sfp_ports', 'channels',
  'point_no', 'direction_deg', 'fov_deg', 'range_m', 'switch_port', 'nvr_channel']);

// ------------------------------------------------------------------ สถานะแอป
const state = {
  site: null,
  status: { cam: {}, sw: {}, nvr: {} },   // ค่า: 'on' | 'off' | 'unk'
  rebooting: new Set(),                    // โหมดจำลอง: กล้องที่สั่งรีบูตแล้ว จะกลับมา ON รอบ RE-PING ถัดไป
  ptz: {},                                 // ค่า PTZ ชั่วคราวต่อกล้อง {pan, zoom}
  review: new Set(),                       // กล้องที่ตำแหน่งมาจาก Gemini รอคนยืนยัน (E3)
  planOverrides: {},                       // ไฟล์ผังที่อัปโหลด: plan_file → objectURL
  floorFilter: 'all',
  selected: null,                          // {kind:'camera'|'rack', id}
  edit: false,
  dirty: false,
  lastPing: null,
  gateway: loadPref('gatewayUrl', ''),
};

function loadPref(k, d) { try { return localStorage.getItem('cctv3d.' + k) ?? d; } catch { return d; } }
function savePref(k, v) { try { localStorage.setItem('cctv3d.' + k, v); } catch { /* ไม่มีที่เก็บก็ใช้งานต่อได้ */ } }

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (d) => d.toLocaleTimeString('th-TH', { hour12: false });

// ------------------------------------------------------------------ log
function log(msg, cls = '') {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = `[${fmtTime(new Date())}] ${msg}`;
  $('log').prepend(el);
}

// ------------------------------------------------------------------ three.js
const stage = $('stage');
// เครื่องที่ปิด WebGL (เช่นปิดการเร่งกราฟิก) ยังใช้รายการ, Virtual Rack, คอนโซล และ Excel ได้ แค่ไม่มีภาพ 3 มิติ
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x0b1220);
} catch {
  renderer = null;
  const msg = document.createElement('div');
  msg.className = 'nogl';
  msg.textContent = 'เบราว์เซอร์นี้เปิด WebGL ไม่ได้ จึงแสดงผัง 3 มิติไม่ได้ ใช้รายการด้านซ้ายเพื่อดูสถานะ เปิด Virtual Rack และสั่งงานกล้องได้ตามปกติ (ลองเปิดการเร่งกราฟิกในการตั้งค่าเบราว์เซอร์)';
  stage.appendChild(msg);
}
const canvasEl = renderer ? renderer.domElement : document.createElement('canvas');
if (renderer) stage.appendChild(canvasEl);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0b1220, 120, 260);
const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000);
camera.position.set(55, 70, 75);
const controls = new OrbitControls(camera, canvasEl);
controls.enableDamping = true;
controls.target.set(0, 15, 0);
controls.maxPolarAngle = Math.PI * 0.49;
scene.add(new THREE.AmbientLight(0xffffff, 0.8));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(30, 80, 40);
scene.add(sun);

const world = new THREE.Group();
scene.add(world);
const texLoader = new THREE.TextureLoader();
let floorGroups = {};      // floor → Group
let camObjs = {};          // camera_name → {dot, cone, ring}
let rackObjs = {};         // rack_id → mesh
let cableGroup = null;
let pickables = [];

function resize() {
  const { clientWidth: w, clientHeight: h } = stage;
  if (!renderer) return;
  renderer.setSize(w, h, false);
  canvasEl.style.width = w + 'px';
  canvasEl.style.height = h + 'px';
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);

function floorOf(n) { return state.site.floors.find((f) => f.floor === n); }
function floorY(n) {
  const idx = state.site.floors.map((f) => f.floor).sort((a, b) => a - b).indexOf(n);
  return Math.max(idx, 0) * FLOOR_GAP;
}
// x_m, y_m (เมตรจากมุมซ้ายบนของผัง) → ตำแหน่งในฉาก
function toScene(floor, x, y, lift = 0) {
  const f = floorOf(floor) || { width_m: 60, depth_m: 30 };
  return new THREE.Vector3(x - f.width_m / 2, floorY(floor) + lift, y - f.depth_m / 2);
}
function toPlan(floor, v) {
  const f = floorOf(floor);
  return { x: clamp(v.x + f.width_m / 2, 0, f.width_m), y: clamp(v.z + f.depth_m / 2, 0, f.depth_m) };
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round1 = (v) => Math.round(v * 10) / 10;

function makeTextSprite(text, color = '#6cc4ff') {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 96;
  const g = c.getContext('2d');
  g.font = 'bold 64px sans-serif';
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.fillText(text, 8, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(8, 3, 1);
  return s;
}

function disposeTree(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose();
    const m = o.material;
    (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => { mm.map?.dispose(); mm.dispose(); });
  });
}

function buildScene() {
  disposeTree(world);
  world.clear();
  floorGroups = {}; camObjs = {}; rackObjs = {}; pickables = [];
  const site = state.site;

  for (const f of site.floors) {
    const g = new THREE.Group();
    g.userData.floor = f.floor;
    const y = floorY(f.floor);
    // แผ่นพื้นจาง ๆ + กรอบ
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(f.width_m, f.depth_m),
      new THREE.MeshBasicMaterial({ color: 0x10203a, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
    slab.rotation.x = -Math.PI / 2;
    slab.position.y = y - 0.02;
    g.add(slab);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(f.width_m, 0.01, f.depth_m)),
      new THREE.LineBasicMaterial({ color: 0x2a5a8a }));
    edge.position.y = y;
    g.add(edge);
    // ภาพผัง
    const planMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0.95 });
    const plan = new THREE.Mesh(new THREE.PlaneGeometry(f.width_m, f.depth_m), planMat);
    plan.rotation.x = -Math.PI / 2;
    plan.position.y = y;
    plan.renderOrder = 1;
    g.add(plan);
    const url = state.planOverrides[f.plan_file] || (f.plan_file ? PLAN_DIR + f.plan_file : '');
    if (url && renderer) {
      texLoader.load(url, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = renderer.capabilities.getMaxAnisotropy();
        planMat.map = t; planMat.needsUpdate = true;
      }, undefined, () => log(`โหลดผัง ${f.plan_file} ไม่ได้ — อัปโหลดผังของ ${f.name} ด้วยปุ่ม "อัปโหลดผัง"`, 'warn'));
    }
    const label = makeTextSprite(`F${f.floor}`);
    label.position.set(-f.width_m / 2 - 6, y + 1, -f.depth_m / 2 + 2);
    g.add(label);
    floorGroups[f.floor] = g;
    world.add(g);
  }

  for (const r of site.racks) addRack(r);
  for (const c of site.cameras) addCamera(c);
  rebuildCables();
  applyFloorFilter();
  refreshColors();
}

function addRack(r) {
  const g = floorGroups[r.floor];
  if (!g) return;
  const m = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.2, 1),
    new THREE.MeshStandardMaterial({ color: COLORS.rack, emissive: 0x6b3a00, roughness: 0.5 }));
  m.position.copy(toScene(r.floor, r.x_m, r.y_m, 1.1));
  m.userData = { kind: 'rack', id: r.rack_id };
  g.add(m);
  rackObjs[r.rack_id] = m;
  pickables.push(m);
}

function addCamera(c) {
  const g = floorGroups[c.floor];
  if (!g) return;
  const dot = new THREE.Mesh(new THREE.SphereGeometry(c.type === 'PTZ' ? 0.6 : 0.5, 20, 14),
    new THREE.MeshStandardMaterial({ color: COLORS.unk, emissive: 0x000000, roughness: 0.4 }));
  dot.userData = { kind: 'camera', id: c.camera_name };
  const cone = new THREE.Mesh(new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ color: COLORS.cone, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }));
  cone.renderOrder = 2;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1.1, 32),
    new THREE.MeshBasicMaterial({ color: COLORS.review, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
  ring.rotation.x = -Math.PI / 2;
  g.add(dot, cone, ring);
  camObjs[c.camera_name] = { dot, cone, ring };
  pickables.push(dot);
  placeCamera(c);
}

function placeCamera(c) {
  const o = camObjs[c.camera_name];
  if (!o) return;
  const p = toScene(c.floor, c.x_m, c.y_m);
  o.dot.position.set(p.x, p.y + 0.7, p.z);
  o.ring.position.set(p.x, p.y + 0.06, p.z);
  o.ring.visible = state.review.has(c.camera_name);
  const ptz = state.ptz[c.camera_name] || { pan: 0, zoom: 1 };
  const dir = THREE.MathUtils.degToRad((c.direction_deg || 0) + ptz.pan);
  const fov = THREE.MathUtils.degToRad(clamp((c.fov_deg || 90) / ptz.zoom, 5, 360));
  const range = (c.range_m || 7) * Math.sqrt(ptz.zoom);
  // CircleGeometry อยู่บนระนาบ XY เริ่มมุมจาก +x ทวนเข็ม หมุน -90° รอบแกน X แล้ว (cos θ, sin θ) → (cos θ, 0, −sin θ)
  // ซึ่งตรงกับนิยาม direction_deg: 0 = ขวาของผัง, 90 = บนของผัง
  const geo = new THREE.CircleGeometry(range, 28, dir - fov / 2, fov);
  geo.rotateX(-Math.PI / 2);
  o.cone.geometry.dispose();
  o.cone.geometry = geo;
  o.cone.position.set(p.x, p.y + 0.04, p.z);
}

function rebuildCables() {
  if (cableGroup) { disposeTree(cableGroup); cableGroup.parent?.remove(cableGroup); }
  cableGroup = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: COLORS.cable, transparent: true, opacity: 0.85 });
  const site = state.site;
  const rackById = Object.fromEntries(site.racks.map((r) => [r.rack_id, r]));
  for (const c of site.cameras) {
    const r = rackById[c.rack_id];
    if (!r || r.floor !== c.floor || !floorGroups[c.floor]) continue;
    // เดินสายแบบตั้งฉาก: จากกล้องแนวตั้งของผังไปที่ระดับตู้ แล้วแนวนอนเข้าตู้
    const a = toScene(c.floor, c.x_m, c.y_m, 0.08);
    const b = toScene(r.floor, c.x_m, r.y_m, 0.08);
    const d = toScene(r.floor, r.x_m, r.y_m, 0.08);
    const geo = new THREE.BufferGeometry().setFromPoints([a, b, d]);
    const line = new THREE.Line(geo, mat);
    line.userData.floor = c.floor;
    cableGroup.add(line);
  }
  // Uplink ระหว่างตู้ (เส้นประ)
  const dash = new THREE.LineDashedMaterial({ color: COLORS.rack, dashSize: 0.8, gapSize: 0.6 });
  for (const r of site.racks) {
    const up = rackById[r.uplink_to];
    if (!up || up.rack_id === r.rack_id) continue;
    const a = toScene(r.floor, r.x_m, r.y_m, 2.2);
    const b = toScene(up.floor, up.x_m, up.y_m, 2.2);
    const pts = a.y === b.y ? [a, b] : [a, new THREE.Vector3(a.x, b.y, a.z), b];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, dash);
    line.computeLineDistances();
    line.userData.uplink = [r.floor, up.floor];
    cableGroup.add(line);
  }
  world.add(cableGroup);
  applyFloorFilter();
}

function applyFloorFilter() {
  const f = state.floorFilter;
  for (const [n, g] of Object.entries(floorGroups)) g.visible = f === 'all' || Number(n) === f;
  if (cableGroup) {
    for (const l of cableGroup.children) {
      if (l.userData.uplink) l.visible = f === 'all';
      else l.visible = f === 'all' || l.userData.floor === f;
    }
  }
}

// ------------------------------------------------------------------ สถานะ / สี
function camStatus(name) {
  return state.status.cam[name] || 'unk';
}
function refreshColors() {
  for (const c of state.site.cameras) {
    const o = camObjs[c.camera_name];
    if (!o) continue;
    const st = c._unregistered ? 'unreg' : camStatus(c.camera_name);
    o.dot.material.color.setHex(COLORS[st]);
    o.dot.material.emissive.setHex(st === 'on' ? 0x0b4d22 : st === 'off' ? 0x5a0d0d : 0x000000);
    o.cone.material.opacity = st === 'off' ? 0.1 : 0.28;
    o.ring.visible = state.review.has(c.camera_name);
  }
  const cams = state.site.cameras.filter((c) => !c._unregistered);
  $('stTotal').textContent = cams.length;
  $('stOn').textContent = cams.filter((c) => state.status.cam[c.camera_name] === 'on').length;
  $('stOff').textContent = cams.filter((c) => state.status.cam[c.camera_name] === 'off').length;
  $('stRacks').textContent = state.site.racks.length;
  renderList();
  if (state.selected) renderPanel();
}

// ------------------------------------------------------------------ RE-PING
async function rePing() {
  const btn = $('btnPing');
  btn.disabled = true; btn.textContent = 'กำลัง PING…';
  try {
    const site = state.site;
    if (state.gateway) {
      const ips = [...site.cameras, ...site.switches, ...site.nvrs].map((d) => d.ip).filter(Boolean);
      const res = await gatewayCall('/api/ping', { ips });
      const r = res.results || {};
      for (const c of site.cameras) state.status.cam[c.camera_name] = c.ip in r ? (r[c.ip] ? 'on' : 'off') : 'unk';
      for (const s of site.switches) state.status.sw[s.switch_stk] = s.ip in r ? (r[s.ip] ? 'on' : 'off') : 'unk';
      for (const n of site.nvrs) state.status.nvr[n.nvr_code] = n.ip in r ? (r[n.ip] ? 'on' : 'off') : 'unk';
    } else {
      await new Promise((ok) => setTimeout(ok, 600));
      const sim = site.simulate || {};
      const offCam = new Set(sim.offline_cameras || []);
      const offSw = new Set(sim.offline_switches || []);
      for (const name of state.rebooting) offCam.delete(name);
      // เมื่อรีบูตแล้วถือว่าซ่อมได้ ให้ลบออกจากรายการจำลองถาวร
      if (sim.offline_cameras) sim.offline_cameras = sim.offline_cameras.filter((n) => !state.rebooting.has(n));
      state.rebooting.clear();
      for (const s of site.switches) state.status.sw[s.switch_stk] = offSw.has(s.switch_stk) ? 'off' : 'on';
      for (const n of site.nvrs) state.status.nvr[n.nvr_code] = 'on';
      for (const c of site.cameras) {
        const swOff = state.status.sw[c.switch_stk] === 'off';
        state.status.cam[c.camera_name] = c._unregistered ? 'unk' : (offCam.has(c.camera_name) || swOff ? 'off' : 'on');
      }
    }
    state.lastPing = new Date();
    $('lastPing').textContent = `RE-PING ล่าสุด ${fmtTime(state.lastPing)}`;
    const off = site.cameras.filter((c) => state.status.cam[c.camera_name] === 'off');
    if (off.length === 0) log(`RE-PING: ทุกกล้อง ONLINE (${site.cameras.length} ตัว) — บันทึกผลตรวจประจำรอบแล้ว`, 'ok');
    else log(`RE-PING: OFF ${off.length} ตัว → ${off.map((c) => c.camera_name).join(', ')} — เข้าระยะ C`, 'bad');
    refreshColors();
  } catch (e) {
    log(`RE-PING ไม่สำเร็จ: ${e.message}`, 'bad');
  } finally {
    btn.disabled = false; btn.textContent = 'RE-PING';
  }
}

async function gatewayCall(path, body) {
  const url = state.gateway.replace(/\/+$/, '') + path;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ------------------------------------------------------------------ รายการซ้าย
function renderFloorTabs() {
  const box = $('floorTabs');
  box.innerHTML = '';
  const opts = [['all', 'ทั้งหมด'], ...state.site.floors.map((f) => [f.floor, `F${f.floor}`])];
  for (const [v, t] of opts) {
    const b = document.createElement('button');
    b.textContent = t;
    b.className = state.floorFilter === v ? 'active' : '';
    b.onclick = () => setFloor(v);
    box.appendChild(b);
  }
}
function setFloor(v) {
  state.floorFilter = v;
  applyFloorFilter();
  renderFloorTabs();
  renderList();
  if (v === 'all') flyTo(new THREE.Vector3(0, floorY(state.site.floors.at(-1).floor) / 2, 0), 95);
  else flyTo(new THREE.Vector3(0, floorY(v), 0), 55);
}

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const box = $('deviceList');
  const match = (...xs) => !q || xs.some((x) => String(x ?? '').toLowerCase().includes(q));
  const html = [];
  for (const f of state.site.floors) {
    if (state.floorFilter !== 'all' && state.floorFilter !== f.floor) continue;
    const cams = state.site.cameras.filter((c) => c.floor === f.floor && match(c.camera_name, c.ip, c.stk_code, c.point_no));
    const racks = state.site.racks.filter((r) => r.floor === f.floor && match(r.rack_id, r.name));
    if (!cams.length && !racks.length) continue;
    const off = cams.filter((c) => state.status.cam[c.camera_name] === 'off').length;
    html.push(`<div class="group-h">${esc(f.name)} · ${cams.length} กล้อง${off ? ` · <span style="color:var(--off)">OFF ${off}</span>` : ''}</div>`);
    for (const r of racks) {
      const sel = state.selected?.kind === 'rack' && state.selected.id === r.rack_id ? ' sel' : '';
      html.push(`<div class="item rack${sel}" data-kind="rack" data-id="${esc(r.rack_id)}"><span class="dot" style="background:var(--rack);border-radius:2px"></span><span class="n">${esc(r.name)}</span><span class="ip">${esc(r.rack_id)}</span></div>`);
    }
    for (const c of cams) {
      const st = c._unregistered ? 'unreg' : camStatus(c.camera_name);
      const sel = state.selected?.kind === 'camera' && state.selected.id === c.camera_name ? ' sel' : '';
      html.push(`<div class="item${sel}" data-kind="camera" data-id="${esc(c.camera_name)}"><span class="dot ${st}"></span><span class="n" title="${esc(c.camera_name)}">${esc(c.camera_name)}</span><span class="ip">${esc(c.ip || '—')}</span></div>`);
    }
  }
  box.innerHTML = html.join('') || '<div class="note" style="padding:10px">ไม่พบอุปกรณ์</div>';
}
$('deviceList').addEventListener('click', (e) => {
  const it = e.target.closest('.item');
  if (!it) return;
  select(it.dataset.kind, it.dataset.id, true);
});
$('search').addEventListener('input', renderList);

// ------------------------------------------------------------------ เลือกอุปกรณ์ / แผงขวา
function select(kind, id, fly = false) {
  state.selected = { kind, id };
  const dev = kind === 'camera' ? state.site.cameras.find((c) => c.camera_name === id) : state.site.racks.find((r) => r.rack_id === id);
  if (!dev) return;
  // C1: เลือกจากรายการ → แสดงเฉพาะชั้นของอุปกรณ์แล้วซูมเข้าไป
  if (state.floorFilter !== dev.floor && (fly || state.floorFilter !== 'all')) {
    state.floorFilter = dev.floor;
    applyFloorFilter();
    renderFloorTabs();
  }
  if (fly) flyTo(toScene(dev.floor, dev.x_m, dev.y_m), 30);
  renderList();
  renderPanel();
}
function closePanel() {
  state.selected = null;
  stopLive();
  $('panel').hidden = true;
  renderList();
  resize();
}
$('panelClose').onclick = closePanel;

function renderPanel() {
  const s = state.selected;
  if (!s) return;
  const p = $('panel');
  const wasHidden = p.hidden;
  p.hidden = false;
  stopLive();
  if (s.kind === 'camera') renderCameraPanel(s.id);
  else renderRackPanel(s.id);
  if (wasHidden) resize();
}

function stBadge(st) {
  const t = { on: 'ONLINE', off: 'OFFLINE', unk: 'ไม่ทราบ', unreg: 'ยังไม่ลงทะเบียน' }[st];
  return `<span class="badge ${st}">${t}</span>`;
}

function renderCameraPanel(name) {
  const c = state.site.cameras.find((x) => x.camera_name === name);
  if (!c) return closePanel();
  const st = c._unregistered ? 'unreg' : camStatus(name);
  const rack = state.site.racks.find((r) => r.rack_id === c.rack_id);
  const rebooting = state.rebooting.has(name);
  const body = $('panelBody');
  body.innerHTML = `
    <h2>${esc(c.camera_name)}</h2>
    <div>${stBadge(st)} <span class="badge unk">${esc(c.type)}</span> ${rebooting ? '<span class="badge unk">สั่งรีบูตแล้ว รอ RE-PING</span>' : ''}</div>
    ${state.review.has(name) ? `<div class="alert warn">ตำแหน่งนี้มาจากผลอ่านผัง (Gemini) ตรวจให้ตรงหน้างานแล้วกดยืนยัน
      <div style="margin-top:6px"><button id="btnConfirmPos">ยืนยันตำแหน่ง</button></div></div>` : ''}
    <h3>Live View</h3>
    <div class="live" id="live"></div>
    <h3>ข้อมูลอุปกรณ์</h3>
    <table class="kv">
      <tr><td>STK Code</td><td>${esc(c.stk_code) || '—'}</td></tr>
      <tr><td>IP</td><td>${esc(c.ip) || '—'}</td></tr>
      <tr><td>ชั้น / จุดที่</td><td>F${c.floor} / ${esc(c.point_no)}</td></tr>
      <tr><td>ตำแหน่ง (x, y)</td><td>${round1(c.x_m)} m, ${round1(c.y_m)} m · ทิศ ${Math.round(c.direction_deg)}°</td></tr>
      <tr><td>Switch / พอร์ต</td><td>${esc(c.switch_stk) || '—'} / ${esc(c.switch_port) || '—'}</td></tr>
      <tr><td>Rack</td><td>${rack ? `<a href="#" id="lnkRack">${esc(rack.name)}</a>` : esc(c.rack_id) || '—'}</td></tr>
      <tr><td>NVR / ช่อง</td><td>${esc(c.nvr_code) || '—'} / ${esc(c.nvr_channel) || '—'}</td></tr>
    </table>
    <h3>คอนโซลกล้อง</h3>
    <div class="console">
      <button data-act="sync">SYNC TIME</button>
      <button data-act="reboot" class="danger">REBOOT CAMERA</button>
      ${c.ip ? `<a class="btnlink" href="http://${esc(c.ip)}/" target="_blank" rel="noopener noreferrer">WEB CONSOLE ↗</a>` : '<button disabled>WEB CONSOLE</button>'}
      <button data-act="ping">RE-PING</button>
    </div>
    ${c.type === 'PTZ' ? `
      <div class="ptz">
        <span></span><button data-ptz="0,1,0" title="ขึ้น">▲</button><span></span><span></span>
        <button data-ptz="0,0,1" title="ซูมเข้า">＋</button><button data-ptz="0,0,-1" title="ซูมออก">－</button>
        <button data-ptz="-1,0,0" title="ซ้าย">◀</button><button data-ptz="home" title="กลับตำแหน่งเริ่ม">⌂</button><button data-ptz="1,0,0" title="ขวา">▶</button>
        <span></span><span></span><span></span>
        <span></span><button data-ptz="0,-1,0" title="ลง">▼</button><span></span>
      </div>
      <div class="note">PTZ ขยับกรวยมุมมองบนผังด้วย (ไม่แก้ค่าในทะเบียน)</div>` : ''}
    ${state.edit ? `
      <h3>แก้ไขทะเบียน (ขั้นที่ 6)</h3>
      <div class="edit-box">
        <label>ทิศกล้อง <input type="range" min="0" max="359" value="${Math.round(c.direction_deg)}" data-edit="direction_deg"><span>${Math.round(c.direction_deg)}°</span></label>
        <label>มุมมองกว้าง <input type="range" min="10" max="360" value="${Math.round(c.fov_deg)}" data-edit="fov_deg"><span>${Math.round(c.fov_deg)}°</span></label>
        <label>ระยะมอง <input type="range" min="2" max="30" value="${Math.round(c.range_m)}" data-edit="range_m"><span>${Math.round(c.range_m)} m</span></label>
        <div class="note">ลากจุดกล้องบนผังเพื่อย้ายตำแหน่ง แล้วกด EXPORT EXCEL เพื่อเก็บไฟล์ที่อัปเดต</div>
      </div>` : ''}
  `;
  startLive(c, st);
  body.querySelector('#lnkRack')?.addEventListener('click', (e) => { e.preventDefault(); select('rack', c.rack_id, true); });
  body.querySelector('#btnConfirmPos')?.addEventListener('click', () => {
    state.review.delete(name); state.dirty = true;
    log(`ยืนยันตำแหน่ง ${name} แล้ว`, 'ok');
    refreshColors();
  });
  body.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    // REBOOT ต้องกดยืนยันซ้ำภายใน 4 วินาที (ไม่ใช้ confirm() เพราะบางที่เปิดหน้าแบบ sandbox)
    if (b.dataset.act === 'reboot' && !b.dataset.armed) {
      b.dataset.armed = '1';
      b.textContent = 'กดอีกครั้งเพื่อยืนยันรีบูต';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'REBOOT CAMERA'; } }, 4000);
      return;
    }
    cameraAction(c, b.dataset.act);
  }));
  body.querySelectorAll('[data-ptz]').forEach((b) => b.addEventListener('click', () => ptzAction(c, b.dataset.ptz)));
  body.querySelectorAll('[data-edit]').forEach((inp) => inp.addEventListener('input', () => {
    c[inp.dataset.edit] = Number(inp.value);
    inp.nextElementSibling.textContent = inp.value + (inp.dataset.edit === 'range_m' ? ' m' : '°');
    state.dirty = true;
    placeCamera(c);
  }));
}

async function cameraAction(c, act) {
  if (act === 'ping') return rePing();
  const label = act === 'sync' ? 'SYNC TIME' : 'REBOOT';
  try {
    if (state.gateway) await gatewayCall(`/api/cameras/${encodeURIComponent(c.ip)}/${act === 'sync' ? 'sync-time' : 'reboot'}`);
    if (act === 'reboot') {
      state.rebooting.add(c.camera_name);
      state.status.cam[c.camera_name] = 'unk';
      log(`${label} ${c.camera_name}: ส่งคำสั่งแล้ว รอประมาณ 1–2 นาทีแล้วกด RE-PING เพื่อยืนยันผล${state.gateway ? '' : ' (จำลอง)'}`, 'ok');
      refreshColors();
    } else {
      log(`${label} ${c.camera_name}: ตั้งเวลาเป็น ${new Date().toLocaleString('th-TH')}${state.gateway ? '' : ' (จำลอง)'}`, 'ok');
    }
  } catch (e) {
    log(`${label} ${c.camera_name} ไม่สำเร็จ: ${e.message} → ส่งช่างภาคสนามพร้อมตำแหน่งและพอร์ต`, 'bad');
  }
}

async function ptzAction(c, v) {
  const cur = state.ptz[c.camera_name] || { pan: 0, zoom: 1 };
  let pan = 0, tilt = 0, zoom = 0;
  if (v === 'home') { state.ptz[c.camera_name] = { pan: 0, zoom: 1 }; }
  else {
    [pan, tilt, zoom] = v.split(',').map(Number);
    // pan บวก = หมุนตามเข็ม (ขวา) จึงลดมุมทวนเข็ม
    state.ptz[c.camera_name] = { pan: cur.pan - pan * 15, zoom: clamp(cur.zoom * (zoom > 0 ? 1.3 : zoom < 0 ? 1 / 1.3 : 1), 1, 6) };
  }
  placeCamera(c);
  try {
    if (state.gateway && v !== 'home') await gatewayCall(`/api/cameras/${encodeURIComponent(c.ip)}/ptz`, { pan, tilt, zoom, durationMs: 500 });
    if (state.gateway && v === 'home') await gatewayCall(`/api/cameras/${encodeURIComponent(c.ip)}/preset/1`);
  } catch (e) { log(`PTZ ${c.camera_name} ไม่สำเร็จ: ${e.message}`, 'bad'); }
}

// Live view: โหมด Gateway เปิด stream_url ใน iframe, โหมดจำลองวาดภาพแทน
let liveTimer = null;
function stopLive() { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } }
function startLive(c, st) {
  const box = $('live');
  if (!box) return;
  if (state.gateway && c.stream_url && st !== 'off') {
    const u = /^https?:\/\//i.test(c.stream_url) ? c.stream_url : '';
    box.innerHTML = u ? `<iframe src="${esc(u)}" allow="autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>` : '<div class="note" style="padding:10px">stream_url ต้องขึ้นต้นด้วย http:// หรือ https://</div>';
  } else {
    box.innerHTML = '<canvas width="640" height="360"></canvas>';
    const cv = box.querySelector('canvas');
    const g = cv.getContext('2d');
    const draw = () => {
      const t = Date.now() / 1000;
      if (st === 'off') {
        g.fillStyle = '#000'; g.fillRect(0, 0, 640, 360);
        for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.25})`; g.fillRect(Math.random() * 640, Math.random() * 360, 2, 2); }
        g.fillStyle = '#ef4444'; g.font = 'bold 34px sans-serif'; g.textAlign = 'center'; g.fillText('NO SIGNAL', 320, 190);
      } else {
        const grd = g.createLinearGradient(0, 0, 0, 360);
        grd.addColorStop(0, '#1d2b3f'); grd.addColorStop(1, '#3a3b33');
        g.fillStyle = grd; g.fillRect(0, 0, 640, 360);
        // ทางเดินจำลองแบบ perspective
        g.strokeStyle = 'rgba(200,210,230,.35)'; g.lineWidth = 2;
        const ox = 320 + Math.sin(t / 3 + (state.ptz[c.camera_name]?.pan || 0) / 30) * 40;
        for (const x of [-400, -150, 150, 400]) { g.beginPath(); g.moveTo(ox, 150); g.lineTo(320 + x * 1.6, 360); g.stroke(); }
        for (let k = 0; k < 6; k++) { const y = 150 + (k ** 2) * 7 + ((t * 10) % 7); g.beginPath(); g.moveTo(0, y); g.lineTo(640, y); g.globalAlpha = 0.15; g.stroke(); g.globalAlpha = 1; }
        g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(0, 0, 640, 30);
        g.fillStyle = '#fff'; g.font = '16px monospace'; g.textAlign = 'left';
        g.fillText(`${c.camera_name}`, 10, 21);
        g.textAlign = 'right'; g.fillText(new Date().toLocaleString('th-TH', { hour12: false }), 630, 21);
        g.fillStyle = 'rgba(251,191,36,.9)'; g.textAlign = 'center'; g.font = 'bold 15px sans-serif';
        g.fillText(state.gateway ? 'ไม่มี stream_url ในทะเบียน' : 'ภาพจำลอง — ตั้ง Gateway เพื่อดูภาพจริง', 320, 345);
      }
    };
    draw();
    liveTimer = setInterval(draw, 500);
  }
  const fs = document.createElement('button');
  fs.className = 'fs'; fs.textContent = 'เต็มจอ';
  fs.onclick = () => box.requestFullscreen?.();
  box.appendChild(fs);
}

function renderRackPanel(id) {
  const r = state.site.racks.find((x) => x.rack_id === id);
  if (!r) return closePanel();
  const sws = state.site.switches.filter((s) => s.rack_id === id);
  const nvrs = state.site.nvrs.filter((n) => n.rack_id === id);
  const cams = state.site.cameras.filter((c) => c.rack_id === id);
  const downstream = state.site.racks.filter((x) => x.uplink_to === id && x.rack_id !== id);
  const up = state.site.racks.find((x) => x.rack_id === r.uplink_to && x.rack_id !== id);
  const html = [`<h2>Virtual Rack · ${esc(r.name)}</h2>
    <div class="note">${esc(r.rack_id)} · ชั้น ${r.floor} · กล้อง ${cams.length} ตัว${up ? ` · Uplink → ${esc(up.name)}` : ' · ตู้หลัก'}</div>`];

  // คำแนะนำตามจุดตัดสินใจ C2 ของเอกสาร
  const offCams = cams.filter((c) => state.status.cam[c.camera_name] === 'off');
  const swOff = sws.filter((s) => state.status.sw[s.switch_stk] === 'off');
  if (state.lastPing) {
    if (swOff.length || offCams.length > 1) html.push(`<div class="alert bad">พอร์ตดับ ${offCams.length} พอร์ต${swOff.length ? ' และ Switch OFFLINE' : ''} → ปัญหาน่าจะอยู่ที่ Switch / ไฟเลี้ยง <b>ส่งช่างภาคสนาม</b></div>`);
    else if (offCams.length === 1) html.push(`<div class="alert warn">พอร์ตเดียวดับ → ปัญหาอยู่ที่กล้อง <a href="#" data-cam="${esc(offCams[0].camera_name)}">${esc(offCams[0].camera_name)}</a> เปิดกล้องแล้วแก้จากคอนโซล</div>`);
    else html.push('<div class="alert ok">ทุกพอร์ตปกติ</div>');
  } else html.push('<div class="alert warn">ยังไม่ได้ RE-PING สถานะพอร์ตยังไม่ทราบ</div>');

  for (const s of sws) {
    const ss = state.status.sw[s.switch_stk] || 'unk';
    const ports = [];
    for (let p = 1; p <= (s.ports || 8); p++) {
      const c = cams.find((x) => x.switch_stk === s.switch_stk && Number(x.switch_port) === p);
      const cs = c ? (ss === 'off' ? 'off' : camStatus(c.camera_name)) : '';
      ports.push(`<div class="port ${c ? 'used ' + cs : ''}" ${c ? `data-cam="${esc(c.camera_name)}" title="${esc(c.camera_name)} · ${esc(c.ip)}"` : 'title="ว่าง"'}><i></i>${p}</div>`);
    }
    for (let p = 1; p <= (s.sfp_ports || 0); p++) {
      const used = (p === 1 && up) || (p === 2 && downstream.length) || (p === 1 && !up && downstream.length);
      ports.push(`<div class="port sfp ${used ? ss : ''}" title="SFP ${p}${used ? ' · Uplink' : ' · ว่าง'}"><i></i>SFP${p}</div>`);
    }
    html.push(`<div class="switch"><div class="sw-h"><span>Switch ${esc(s.switch_stk)} · ${esc(s.ip)}</span>${stBadge(ss)}</div>
      <div class="ports">${ports.join('')}</div>
      <div class="note">Surge ${esc(s.surge_stk) || '—'} · PSU ${esc(s.psu_sn) || '—'}</div></div>`);
  }
  if (!sws.length) html.push('<div class="note">ไม่มี Switch ในตู้นี้ในทะเบียน</div>');
  for (const n of nvrs) {
    const used = state.site.cameras.filter((c) => c.nvr_code === n.nvr_code).length;
    html.push(`<div class="nvr">NVR ${esc(n.nvr_code)} · ${esc(n.ip)} · ใช้ ${used}/${n.channels} ช่อง ${stBadge(state.status.nvr[n.nvr_code] || 'unk')}</div>`);
  }
  if (downstream.length) html.push(`<h3>ตู้ที่ Uplink เข้ามา</h3><div class="note">${downstream.map((d) => `<a href="#" data-rack="${esc(d.rack_id)}">${esc(d.name)}</a>`).join(' · ')}</div>`);
  if (state.edit) html.push('<div class="edit-box note">โหมดแก้ไข: ลากกล่อง Rack บนผังเพื่อย้ายตำแหน่ง</div>');
  const body = $('panelBody');
  body.innerHTML = html.join('');
  body.querySelectorAll('[data-cam]').forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); select('camera', el.dataset.cam, true); }));
  body.querySelectorAll('[data-rack]').forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); select('rack', el.dataset.rack, true); }));
}

// ------------------------------------------------------------------ คลิก / ลาก / hover
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down = null;     // {x, y, hit}
let dragging = null; // {kind, id, dev, plane}

function pick(ev) {
  const rect = canvasEl.getBoundingClientRect();
  ndc.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const vis = pickables.filter((o) => o.parent?.visible);
  return ray.intersectObjects(vis, false)[0] || null;
}
canvasEl.addEventListener('pointerdown', (ev) => {
  const hit = pick(ev);
  down = { x: ev.clientX, y: ev.clientY, hit };
  if (state.edit && hit && ev.button === 0) {
    const { kind, id } = hit.object.userData;
    const dev = kind === 'camera' ? state.site.cameras.find((c) => c.camera_name === id) : state.site.racks.find((r) => r.rack_id === id);
    dragging = { kind, id, dev, plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -floorY(dev.floor)) };
    controls.enabled = false;
    canvasEl.setPointerCapture(ev.pointerId);
  }
});
canvasEl.addEventListener('pointermove', (ev) => {
  if (dragging) {
    pick(ev);
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(dragging.plane, p)) {
      const q = toPlan(dragging.dev.floor, p);
      dragging.dev.x_m = round1(q.x); dragging.dev.y_m = round1(q.y);
      if (dragging.kind === 'camera') placeCamera(dragging.dev);
      else rackObjs[dragging.id].position.copy(toScene(dragging.dev.floor, dragging.dev.x_m, dragging.dev.y_m, 1.1));
      dragging.moved = true;
    }
    return;
  }
  const hit = pick(ev);
  const tip = $('tooltip');
  if (hit) {
    const { kind, id } = hit.object.userData;
    const rect = stage.getBoundingClientRect();
    let text = id;
    if (kind === 'camera') { const c = state.site.cameras.find((x) => x.camera_name === id); text = `${id} · ${c?.ip || '—'}`; }
    else text = state.site.racks.find((r) => r.rack_id === id)?.name || id;
    tip.textContent = text;
    tip.style.left = ev.clientX - rect.left + 'px';
    tip.style.top = ev.clientY - rect.top + 'px';
    tip.hidden = false;
    canvasEl.style.cursor = state.edit ? 'grab' : 'pointer';
  } else {
    tip.hidden = true;
    canvasEl.style.cursor = '';
  }
});
canvasEl.addEventListener('pointerup', (ev) => {
  if (dragging) {
    controls.enabled = true;
    if (dragging.moved) {
      state.dirty = true;
      rebuildCables();
      log(`ย้าย ${dragging.id} ไปที่ x=${dragging.dev.x_m} m, y=${dragging.dev.y_m} m`, 'warn');
    }
    const d = dragging; dragging = null;
    select(d.kind, d.id);
    return;
  }
  if (!down) return;
  const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5;
  if (!moved && ev.button === 0) {
    if (down.hit) select(down.hit.object.userData.kind, down.hit.object.userData.id);
  }
  down = null;
});

// กล้องบินไปยังจุด
let flight = null;
function flyTo(target, dist) {
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.y < 0.35) { dir.y = 0.6; dir.normalize(); }
  flight = { t0: performance.now(), fromT: controls.target.clone(), toT: target.clone(),
    fromP: camera.position.clone(), toP: target.clone().add(dir.multiplyScalar(dist)) };
}

function animate(now) {
  requestAnimationFrame(animate);
  if (flight) {
    const k = Math.min(1, (now - flight.t0) / 700);
    const e = 1 - (1 - k) ** 3;
    controls.target.lerpVectors(flight.fromT, flight.toT, e);
    camera.position.lerpVectors(flight.fromP, flight.toP, e);
    if (k === 1) flight = null;
  }
  // กล้อง OFF กะพริบ
  const blink = (Math.sin(now / 200) + 1) / 2;
  for (const [name, o] of Object.entries(camObjs)) {
    if (state.status.cam[name] === 'off') o.dot.scale.setScalar(1 + blink * 0.5);
    else if (o.dot.scale.x !== 1) o.dot.scale.setScalar(1);
  }
  if (!renderer) return;
  controls.update();
  renderer.render(scene, camera);
}

// ------------------------------------------------------------------ Excel
let xlsxPromise = null;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxPromise ??= (async () => {
    for (const src of XLSX_SOURCES) {
      try {
        await new Promise((ok, bad) => {
          const s = document.createElement('script');
          s.src = src; s.onload = ok; s.onerror = bad;
          document.head.appendChild(s);
        });
        if (window.XLSX) return window.XLSX;
      } catch { /* ลองแหล่งถัดไป */ }
    }
    xlsxPromise = null;
    throw new Error('โหลดไลบรารี SheetJS ไม่ได้ (ดู README หัวข้อใช้งานออฟไลน์)');
  })();
  return xlsxPromise;
}

function normalizeRow(row, cols) {
  const o = {};
  for (const k of cols) {
    let v = row[k];
    if (v === undefined || v === null) v = '';
    if (typeof v === 'string') v = v.trim();
    if (NUMERIC.has(k)) v = v === '' ? '' : Number(v);
    else v = String(v);
    o[k] = v;
  }
  return o;
}

function validate(site) {
  const errs = [], warns = [];
  const need = Object.keys(COLUMNS).filter((k) => !site[k.toLowerCase()]);
  if (need.length) errs.push(`ไม่พบชีต: ${need.join(', ')}`);
  const floors = new Set(site.floors.map((f) => f.floor));
  const racks = new Set(site.racks.map((r) => r.rack_id));
  const sws = Object.fromEntries(site.switches.map((s) => [s.switch_stk, s]));
  const nvrs = new Set(site.nvrs.map((n) => n.nvr_code));
  for (const f of site.floors) {
    if (!(f.width_m > 0 && f.depth_m > 0)) errs.push(`ชั้น ${f.floor}: ต้องมี width_m และ depth_m เพื่อตั้งสเกล`);
    if (!f.plan_file) warns.push(`ชั้น ${f.floor}: ยังไม่ระบุ plan_file`);
  }
  const ips = {};
  for (const d of [...site.cameras, ...site.switches, ...site.nvrs]) {
    const id = d.camera_name || d.switch_stk || d.nvr_code;
    if (!d.ip) { if (d.camera_name) warns.push(`${id}: ไม่มี IP (RE-PING ตรวจไม่ได้)`); continue; }
    if (ips[d.ip]) errs.push(`IP ซ้ำ ${d.ip}: ${ips[d.ip]} กับ ${id}`); else ips[d.ip] = id;
  }
  const names = new Set();
  const portUse = {};
  for (const c of site.cameras) {
    if (!c.camera_name) { errs.push('มีกล้องที่ไม่มี camera_name'); continue; }
    if (names.has(c.camera_name)) errs.push(`ชื่อกล้องซ้ำ: ${c.camera_name}`);
    names.add(c.camera_name);
    if (!floors.has(c.floor)) errs.push(`${c.camera_name}: ชั้น ${c.floor} ไม่มีในชีต Floors`);
    if (c.x_m === '' || c.y_m === '') warns.push(`${c.camera_name}: ยังไม่มีพิกัด x_m/y_m จะวางไว้กลางผัง`);
    if (!['FIX', 'PTZ'].includes(c.type)) warns.push(`${c.camera_name}: type ควรเป็น FIX หรือ PTZ`);
    if (c.rack_id && !racks.has(c.rack_id)) errs.push(`${c.camera_name}: rack_id ${c.rack_id} ไม่มีในชีต Racks`);
    if (c.switch_stk && !sws[c.switch_stk]) errs.push(`${c.camera_name}: switch_stk ${c.switch_stk} ไม่มีในชีต Switches`);
    if (c.nvr_code && !nvrs.has(c.nvr_code)) errs.push(`${c.camera_name}: nvr_code ${c.nvr_code} ไม่มีในชีต NVRs`);
    const sw = sws[c.switch_stk];
    if (sw && sw.rack_id !== c.rack_id) warns.push(`${c.camera_name}: Switch อยู่ตู้ ${sw.rack_id} แต่กล้องระบุตู้ ${c.rack_id}`);
    if (sw && c.switch_port > sw.ports) errs.push(`${c.camera_name}: พอร์ต ${c.switch_port} เกินจำนวนพอร์ตของ ${c.switch_stk}`);
    const key = `${c.switch_stk}#${c.switch_port}`;
    if (c.switch_stk && c.switch_port !== '') {
      if (portUse[key]) errs.push(`พอร์ตซ้ำ ${c.switch_stk} พอร์ต ${c.switch_port}: ${portUse[key]} กับ ${c.camera_name}`);
      else portUse[key] = c.camera_name;
    }
  }
  for (const r of site.racks) {
    if (!floors.has(r.floor)) errs.push(`ตู้ ${r.rack_id}: ชั้น ${r.floor} ไม่มีในชีต Floors`);
    if (r.uplink_to && !racks.has(r.uplink_to)) warns.push(`ตู้ ${r.rack_id}: uplink_to ${r.uplink_to} ไม่มีในชีต Racks`);
  }
  for (const s of site.switches) if (s.rack_id && !racks.has(s.rack_id)) errs.push(`Switch ${s.switch_stk}: rack_id ${s.rack_id} ไม่มีในชีต Racks`);
  return { errs, warns };
}

async function importExcel(file) {
  try {
    const XLSX = await loadXLSX();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const site = { site: { code: file.name.replace(/\.[^.]+$/, ''), name: file.name }, simulate: {} };
    for (const [sheet, cols] of Object.entries(COLUMNS)) {
      const ws = wb.Sheets[sheet];
      site[sheet.toLowerCase()] = ws ? XLSX.utils.sheet_to_json(ws, { defval: '' }).map((r) => normalizeRow(r, cols)).filter((r) => Object.values(r).some((v) => v !== '')) : null;
    }
    const { errs, warns } = validate(site);
    if (errs.length) {
      showDialog(`<h2>นำเข้าไม่ได้ — พบข้อผิดพลาด ${errs.length} รายการ</h2><ul>${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
        ${warns.length ? `<h3>คำเตือน</h3><ul>${warns.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}`);
      log(`IMPORT EXCEL ${file.name}: ไม่ผ่าน ${errs.length} ข้อ`, 'bad');
      return;
    }
    for (const f of site.floors) for (const c of site.cameras) {
      if (c.floor !== f.floor) continue;
      if (c.x_m === '') c.x_m = f.width_m / 2;
      if (c.y_m === '') c.y_m = f.depth_m / 2;
      if (c.direction_deg === '') c.direction_deg = 0;
      if (c.fov_deg === '') c.fov_deg = 90;
      if (c.range_m === '') c.range_m = 7;
    }
    loadSite(site);
    log(`IMPORT EXCEL ${file.name}: กล้อง ${site.cameras.length} ตัว, Rack ${site.racks.length} ตู้, Switch ${site.switches.length} ตัว`, 'ok');
    if (warns.length) showDialog(`<h2>นำเข้าแล้ว มีคำเตือน ${warns.length} รายการ</h2><ul>${warns.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`);
  } catch (e) {
    log(`IMPORT EXCEL ไม่สำเร็จ: ${e.message}`, 'bad');
  }
}

async function exportExcel() {
  try {
    const XLSX = await loadXLSX();
    const wb = XLSX.utils.book_new();
    for (const [sheet, cols] of Object.entries(COLUMNS)) {
      // จุดที่ยังไม่ลงทะเบียนถูกส่งออกด้วย ให้ Admin เติม IP/STK แล้ว IMPORT กลับ
      const rows = state.site[sheet.toLowerCase()].map((r) => Object.fromEntries(cols.map((k) => [k, r[k] ?? ''])));
      const ws = XLSX.utils.json_to_sheet(rows, { header: cols });
      XLSX.utils.book_append_sheet(wb, ws, sheet);
    }
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const filename = `device-register-${state.site.site?.code || 'site'}-${stamp}.xlsx`;
    const downloads = await (window.claude?.use?.('downloads') ?? null);
    if (downloads) {
      // หน้าที่โฮสต์บน claude.ai ดาวน์โหลดตรงไม่ได้ ต้องส่งไฟล์ผ่าน capability downloads
      const data = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      try { await downloads.save({ filename, data }); }
      catch (e) { log(`EXPORT EXCEL: ไม่ได้บันทึก (${e.code || e.message})`, e.code === 'declined' ? 'warn' : 'bad'); return; }
    } else {
      XLSX.writeFile(wb, filename);
    }
    state.dirty = false;
    log(`EXPORT EXCEL: บันทึก ${filename} แล้ว`, 'ok');
  } catch (e) {
    log(`EXPORT EXCEL ไม่สำเร็จ: ${e.message}`, 'bad');
  }
}

// ------------------------------------------------------------------ อัปโหลดผัง (ขั้นที่ 2)
function uploadPlans(files) {
  const byName = Object.fromEntries(state.site.floors.map((f) => [f.plan_file.toLowerCase(), f]));
  const matched = [], unmatched = [];
  for (const file of files) {
    const f = byName[file.name.toLowerCase()];
    if (!f) { unmatched.push(file.name); continue; }
    if (state.planOverrides[f.plan_file]) URL.revokeObjectURL(state.planOverrides[f.plan_file]);
    state.planOverrides[f.plan_file] = URL.createObjectURL(file);
    matched.push(`${file.name} → ${f.name}`);
  }
  if (matched.length) { buildScene(); log(`อัปโหลดผัง: ${matched.join(', ')}`, 'ok'); }
  if (unmatched.length) {
    showDialog(`<h2>ชื่อไฟล์ไม่ตรงกับ plan_file</h2><p class="note">ตั้งชื่อไฟล์ให้ตรงกับคอลัมน์ plan_file ในชีต Floors แล้วอัปโหลดใหม่</p>
      <ul>${unmatched.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      <p class="note">ที่ระบบรอ: ${state.site.floors.map((f) => esc(f.plan_file)).join(', ')}</p>`);
  }
}

// ------------------------------------------------------------------ นำเข้าผลอ่านผังจาก Gemini (E2 → E3)
function openDetectDialog() {
  const floors = state.site.floors.map((f) => `<option value="${f.floor}" ${state.floorFilter === f.floor ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  showDialog(`<h2>นำเข้าผลอ่านผัง (JSON จาก Gemini)</h2>
    <p class="note">ไฟล์ตาม resources/floorplan-detection.schema.json · ระบบแปลง box_2d เป็นพิกัด แล้วจับคู่กับทะเบียนด้วย point_no</p>
    <p><label>ชั้นของผังนี้ <select id="detFloor">${floors}</select></label></p>
    <p><input type="file" id="detFile" accept=".json,application/json"></p>
    <p><button type="button" id="detSample">ใช้ไฟล์ตัวอย่างของชั้น 1</button></p>`, [['ok', 'นำเข้า']]);
  $('detSample').onclick = async () => {
    const json = await (await fetch('data/sample-detection-F1.json')).json();
    $('dialog').close();
    applyDetection(1, json);
  };
  $('dialog').onclose = async () => {
    $('dialog').onclose = null;
    if ($('dialog').returnValue !== 'ok') return;
    const file = $('detFile')?.files?.[0];
    if (!file) return;
    try { applyDetection(Number($('detFloor').value), JSON.parse(await file.text())); }
    catch (e) { log(`อ่านไฟล์ JSON ไม่ได้: ${e.message}`, 'bad'); }
  };
}

function applyDetection(floor, json) {
  const f = floorOf(floor);
  const items = Array.isArray(json.items) ? json.items : [];
  const center = (b) => ({ x: round1(((b[1] + b[3]) / 2 / 1000) * f.width_m), y: round1(((b[0] + b[2]) / 2 / 1000) * f.depth_m) });
  let moved = 0, added = 0, racksMoved = 0;
  for (const it of items) {
    if (!Array.isArray(it.box_2d) || it.box_2d.length !== 4) continue;
    const p = center(it.box_2d);
    if (it.kind === 'camera') {
      let c = it.point_no ? state.site.cameras.find((x) => x.floor === floor && Number(x.point_no) === Number(it.point_no)) : null;
      if (!c) {
        c = { camera_name: `UNREGISTERED-F${floor}-${it.point_no || it.label || added + 1}`, type: 'FIX', stk_code: '', ip: '', floor,
          point_no: it.point_no || '', x_m: p.x, y_m: p.y, direction_deg: it.direction_hint_deg >= 0 ? it.direction_hint_deg : 0,
          fov_deg: 90, range_m: 7, stream_url: '', switch_stk: '', switch_port: '', rack_id: '', nvr_code: '', nvr_channel: '', in_out: 'in',
          _unregistered: true };
        state.site.cameras.push(c);
        added++;
      } else {
        if (Math.hypot(c.x_m - p.x, c.y_m - p.y) > 0.5) moved++;
        c.x_m = p.x; c.y_m = p.y;
        if (it.direction_hint_deg >= 0) c.direction_deg = it.direction_hint_deg;
      }
      state.review.add(c.camera_name);
    } else if (it.kind === 'rack') {
      const r = state.site.racks.find((x) => x.floor === floor && (x.name === it.label || x.rack_id === it.label));
      if (r) { r.x_m = p.x; r.y_m = p.y; racksMoved++; }
    }
  }
  state.dirty = true;
  buildScene();
  setFloor(floor);
  log(`นำเข้าผลอ่านผัง ${f.name}: ย้ายตำแหน่ง ${moved} จุด, จุดใหม่ที่ยังไม่ลงทะเบียน ${added} จุด, ตู้ ${racksMoved} ตู้ — วงแหวนเหลือง = รอตรวจทาน`, 'warn');
  showDialog(`<h2>นำเข้าผลอ่านผังแล้ว (${esc(f.name)})</h2>
    <ul><li>กล้องที่จับคู่ได้และตำแหน่งเปลี่ยน: ${moved} จุด</li><li>จุดใหม่ที่ยังไม่มีในทะเบียน (สีม่วง): ${added} จุด</li><li>ตู้ Rack ที่จับคู่ได้: ${racksMoved} ตู้</li></ul>
    <p class="note">ขั้น E3: เปิดโหมดแก้ไข ลากจุดที่เพี้ยนให้ตรง แล้วกด "ยืนยันตำแหน่ง" ในแผงกล้อง หรือยืนยันทั้งหมดด้านล่าง</p>`,
  [['confirmAll', 'ยืนยันทั้งหมด']]);
  $('dialog').onclose = () => {
    $('dialog').onclose = null;
    if ($('dialog').returnValue === 'confirmAll') {
      const n = [...state.review].filter((x) => !state.site.cameras.find((c) => c.camera_name === x)?._unregistered).length;
      for (const c of state.site.cameras) if (!c._unregistered) state.review.delete(c.camera_name);
      log(`ยืนยันตำแหน่งจากผลอ่านผัง ${n} จุด (จุดที่ยังไม่ลงทะเบียนต้องเพิ่มใน Excel ก่อน)`, 'ok');
      refreshColors();
    }
  };
}

// ------------------------------------------------------------------ dialog / settings
function showDialog(html, buttons = []) {
  $('dialogBody').innerHTML = html;
  $('dialogMenu').innerHTML = buttons.map(([v, t]) => `<button value="${v}" class="primary">${esc(t)}</button>`).join('') + '<button value="close">ปิด</button>';
  $('dialog').returnValue = '';
  if ($('dialog').open) $('dialog').close();
  $('dialog').showModal();
}

function openSettings() {
  showDialog(`<h2>ตั้งค่าการเชื่อมข้อมูลสด (ขั้นที่ 7)</h2>
    <p class="note">ใส่ URL ของ Gateway ในไซต์ (ดู resources/03-gateway-api.md) เว้นว่าง = โหมดจำลอง</p>
    <p class="note">ใช้ได้เมื่อรันแอปนี้เองบนเครื่องในเครือข่ายเดียวกับ Gateway เวอร์ชันที่เปิดบน claude.ai เรียก Gateway ไม่ได้ ใช้ได้แค่โหมดจำลอง</p>
    <p><input type="url" id="gwUrl" placeholder="http://192.168.1.50:8080" value="${esc(state.gateway)}"></p>`, [['save', 'บันทึก']]);
  $('dialog').onclose = () => {
    $('dialog').onclose = null;
    if ($('dialog').returnValue !== 'save') return;
    state.gateway = $('gwUrl').value.trim();
    savePref('gatewayUrl', state.gateway);
    updateMode();
    log(state.gateway ? `ตั้ง Gateway: ${state.gateway}` : 'กลับเป็นโหมดจำลอง', 'ok');
  };
}
function updateMode() {
  const b = $('modeBadge');
  b.textContent = state.gateway ? 'Gateway' : 'โหมดจำลอง';
  b.className = 'mode' + (state.gateway ? ' live' : '');
}

// ------------------------------------------------------------------ โหลดไซต์
function loadSite(site) {
  state.site = site;
  state.status = { cam: {}, sw: {}, nvr: {} };
  state.rebooting.clear();
  state.review.clear();
  state.ptz = {};
  state.selected = null;
  state.lastPing = null;
  state.floorFilter = 'all';
  $('panel').hidden = true;
  $('lastPing').textContent = 'ยังไม่ได้ RE-PING';
  $('siteName').textContent = `${site.site?.name || ''} · ${site.floors.length} ชั้น`;
  buildScene();
  renderFloorTabs();
  refreshColors();
  resize();
  setFloor('all');
}

// ------------------------------------------------------------------ ปุ่ม
$('btnPing').onclick = rePing;
$('btnImport').onclick = () => $('fileExcel').click();
$('fileExcel').onchange = (e) => { const f = e.target.files[0]; if (f) importExcel(f); e.target.value = ''; };
$('btnExport').onclick = exportExcel;
$('btnPlans').onclick = () => $('filePlans').click();
$('filePlans').onchange = (e) => { uploadPlans([...e.target.files]); e.target.value = ''; };
$('btnDetect').onclick = openDetectDialog;
$('btnSettings').onclick = openSettings;
$('chkEdit').onchange = (e) => {
  state.edit = e.target.checked;
  $('hint').textContent = state.edit
    ? 'โหมดแก้ไข: ลากจุดกล้องหรือตู้ Rack เพื่อย้าย · คลิกกล้องเพื่อปรับทิศ · เสร็จแล้วกด EXPORT EXCEL'
    : 'ลากเพื่อหมุน · ล้อเมาส์เพื่อซูม · คลิกขวาลากเพื่อเลื่อน · คลิกจุดกล้องหรือตู้ Rack เพื่อดูรายละเอียด';
  if (state.selected) renderPanel();
};
window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.cctv = { state, rePing, select, applyDetection }; // ช่วยทดสอบจาก console

updateMode();
requestAnimationFrame(animate);
fetch(SAMPLE_URL).then((r) => r.json()).then((site) => {
  loadSite(site);
  log('โหลดข้อมูลไซต์ตัวอย่างแล้ว — กด RE-PING เพื่อเริ่มรอบเฝ้าระวัง หรือ IMPORT EXCEL เพื่อใช้ข้อมูลของไซต์จริง');
}).catch((e) => log(`โหลดข้อมูลตัวอย่างไม่ได้: ${e.message} (ต้องเปิดผ่าน web server ไม่ใช่ file://)`, 'bad'));
