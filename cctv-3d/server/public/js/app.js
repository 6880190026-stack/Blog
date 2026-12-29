// CCTV 3D Floor Monitor — ฉบับใช้งานจริง (ข้อมูลอยู่บนเซิร์ฟเวอร์ของหน่วยงาน)
// หลายจังหวัด หลายไซต์ · ผังเก็บในถังเก็บข้อมูลแยกโฟลเดอร์ จังหวัด/ไซต์ · ทะเบียนมีเวอร์ชัน · สั่งกล้องผ่าน Gateway ฝั่งเซิร์ฟเวอร์
import * as THREE from '../vendor/three/three.module.min.js';
import { OrbitControls } from '../vendor/three/addons/OrbitControls.js';
import { mountAssets, route as assetRoute, isAssetRoute, openPlanImport } from './assets-ui.js';
import { parseCablePath } from './register.js';
import { typeColor, typeColorCss, TYPE_LABEL } from './type-colors.js';
import { makeDeviceModel, makeDesk, makeShelf, DESK } from './device-models.js';
import * as hints from './hints.js';

// ------------------------------------------------------------------ ค่าคงที่
const FLOOR_GAP = 11;               // ระยะห่างระหว่างชั้นในฉาก (หน่วยฉาก = เมตรตามแนวราบ)
const isLight = () => document.documentElement.dataset.theme === 'light';
const blueprintOn = () => state.blueprint;
const sceneBg = () => (blueprintOn() ? (isLight() ? 0xe6eefa : 0x061a3a) : (isLight() ? 0xe8eef7 : 0x0b1220));
/** สีเส้นผัง: โหมด blueprint ลงสีฟ้าแบบพิมพ์เขียว */
const planTint = () => (blueprintOn() ? (isLight() ? 0x1d4ed8 : 0x7fdcff) : (isLight() ? 0x475569 : 0xffffff));
const COLORS = { asset: 0x8b5cf6, on: 0x22c55e, off: 0xef4444, unk: 0x94a3b8, unreg: 0xa78bfa, rack: 0xf59e0b, cable: 0xfacc15, cone: 0x6cc4ff, review: 0xfbbf24 };
const ROLE_RANK = { viewer: 1, auditor: 1, operator: 2, asset_manager: 2, admin: 3 };
const ROLE_TH = { admin: 'Central Admin (ผู้ดูแล)', asset_manager: 'Asset Manager', operator: 'ผู้ปฏิบัติงาน', auditor: 'ผู้ตรวจสอบ (Auditor)', viewer: 'ผู้ดู (Read Only)' };

// ------------------------------------------------------------------ สถานะแอป
const state = {
  me: null,
  provinces: [],
  provinceId: null,
  siteId: null,
  meta: null,                              // ข้อมูลไซต์จากเซิร์ฟเวอร์ (ชื่อ, จังหวัด, gateway_configured)
  version: 0,                              // เวอร์ชันทะเบียนที่กำลังแก้ (ใช้กันบันทึกทับกัน)
  plans: {},                               // floor → {id, original_name, size_bytes, uploaded_at}
  site: null,                              // ทะเบียนอุปกรณ์ {floors, racks, switches, nvrs, cameras}
  status: { cam: {}, sw: {}, nvr: {}, asset: {} },   // ค่า: 'on' | 'off' | 'unk' (asset ใช้ IP เป็นคีย์)
  rebooting: new Set(),                    // กล้องที่สั่งรีบูตแล้ว รอ RE-PING ยืนยัน
  ptz: {},                                 // ค่า PTZ ชั่วคราวต่อกล้อง {pan, zoom}
  review: new Set(),                       // กล้องที่ตำแหน่งมาจาก Gemini รอคนยืนยัน (E3)
  floorFilter: 'all',
  selected: null,                          // {kind:'camera'|'rack', id}
  edit: false,
  dirty: false,
  saveSource: 'edit',
  lastPing: null,
  explode: false,                          // EXPLODE: กางชั้นห่างกันเพื่อดูทีละชั้นในมุม 3 มิติ
  view: 'iso',                             // 'iso' | 'top' (TOP 2D มองลงตรง ๆ หมุนไม่ได้)
  cableMode: 'all',                        // 'all' | 'selected' | 'none'
  routing: null,                           // กล้องที่กำลังลากเส้นทางสาย (Shift+คลิกบนผัง)
  assetPoints: [],                         // จุดติดตั้งครุภัณฑ์จากทะเบียนสินทรัพย์
  showAssets: true,
  showZones: true,
  walls: {},                               // floor → [[x1,y1,x2,y2], ...] ผนังห้องจากผัง PDF (เมตร)
  showWalls: true,                         // โซน (รหัสหน้าเลขจุด เช่น 1A2) เป็นพื้นที่สีบนผัง
  detail: 'auto',                          // 'auto' | 'simple' | 'full' — จุดครุภัณฑ์แบบหมุดเดียว หรือแสดงทุกชิ้น
  blueprint: true,                         // BLUEPRINT: ผังเส้นสีฟ้าบนพื้นน้ำเงินแบบพิมพ์เขียว
  hiddenTypes: new Set(),                  // ประเภทครุภัณฑ์ที่ซ่อนจากคำอธิบายสัญลักษณ์
  changes: [],                             // คำขอเปลี่ยนแปลงจากหน้างานที่รออนุมัติของไซต์นี้
  pick: null,                              // โหมดเลือกตำแหน่งบนผัง {floor, done(x,y)}
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** IP บนหน้าจอ: ซ่อนด้วย CSS ตามปุ่ม IP (สลับได้ทันทีโดยไม่ต้องวาดใหม่) */
const ipv = (ip, empty = '—') => (ip ? `<span class="ipv">${esc(ip)}</span>` : empty);
/** IP ในข้อความล้วน (tooltip / title) */
/** ข้อความที่มี IP ปนอยู่ (แจ้งเตือน บันทึก ประวัติ) → escape แล้วครอบ IP ให้ซ่อนได้ */
const escIp = (text) => esc(text).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => `<span class="ipv">${m}</span>`);
const ipText = (ip) => (!ip ? '' : window.appIp?.hidden() ? '•••.•••.•••.•••' : ip);
const fmtTime = (d) => d.toLocaleTimeString('th-TH', { hour12: false });
const fmtDate = (d) => new Date(d).toLocaleString('th-TH', { hour12: false, dateStyle: 'medium', timeStyle: 'short' });
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const can = (role) => !!state.me && ROLE_RANK[state.me.role] >= ROLE_RANK[role];
const isSuperAdmin = () => can('admin') && !state.me.province_ids;

// ------------------------------------------------------------------ เรียก API
async function api(path, { method = 'GET', body, form } = {}) {
  const opt = { method, headers: { 'X-Requested-With': 'cctv3d' }, credentials: 'same-origin' };
  if (form) opt.body = form;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch('api' + path, opt);
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
  if (res.status === 401 && !path.startsWith('/auth/')) { showLogin('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง'); }
  if (!res.ok) throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}
const planUrl = (floor) => (state.plans[floor] ? `api/sites/${state.siteId}/plans/${floor}?v=${state.plans[floor].id}` : '');

function markDirty(source) {
  state.dirty = true;
  if (source) state.saveSource = source;
  $('btnSave').hidden = !can('admin');
  $('btnSave').textContent = 'บันทึก *';
}

// ------------------------------------------------------------------ log
function log(msg, cls = '') {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = escIp(`[${fmtTime(new Date())}] ${msg}`);
  $('log').prepend(el);
  if (cls === 'bad' && $('siteView').hidden) alert(msg); // นอกหน้าผังไม่มีแถบบันทึกให้เห็น
}


// ------------------------------------------------------------------ three.js
const stage = $('stage');
// เครื่องที่ปิด WebGL (เช่นปิดการเร่งกราฟิก) ยังใช้รายการ, Virtual Rack, คอนโซล และ Excel ได้ แค่ไม่มีภาพ 3 มิติ
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(sceneBg());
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
scene.fog = new THREE.Fog(sceneBg(), 120, 260);
// สีฉากตามโหมดสว่าง / มืด
window.addEventListener('themechange', () => {
  renderer?.setClearColor(sceneBg());
  scene.fog.color.setHex(sceneBg());
  if (state.site && !$('siteView').hidden) buildScene();
});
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
let pointObjs = {};        // key → mesh
let pointLabels = [];      // ป้ายชื่อจุดติดตั้ง แสดงเฉพาะที่อยู่ใกล้กล้อง
let zoneObjs = {};         // key → {mesh, line}
let zones = new Map();     // key `${floor}|${code}` → {key, floor, code, points}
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
  return Math.max(idx, 0) * FLOOR_GAP * (state.explode ? 2.6 : 1);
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
  floorGroups = {}; camObjs = {}; rackObjs = {}; pointObjs = {}; pointLabels = []; zoneObjs = {}; pickables = []; beaconObjs = [];
  const site = state.site;

  for (const f of site.floors) {
    const g = new THREE.Group();
    g.userData.floor = f.floor;
    const y = floorY(f.floor);
    // แผ่นพื้นจาง ๆ + กรอบ
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(f.width_m, f.depth_m),
      new THREE.MeshBasicMaterial({ color: blueprintOn() ? (isLight() ? 0xdbe8fb : 0x0b2a5c) : (isLight() ? 0xffffff : 0x10203a),
        transparent: true, opacity: blueprintOn() ? 0.35 : isLight() ? 0.4 : 0.55, depthWrite: false, side: THREE.DoubleSide }));
    slab.rotation.x = -Math.PI / 2;
    slab.position.y = y - 0.02;
    g.add(slab);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(f.width_m, 0.01, f.depth_m)),
      new THREE.LineBasicMaterial({ color: blueprintOn() ? (isLight() ? 0x2563eb : 0x38bdf8) : (isLight() ? 0x0b3d7a : 0x2a5a8a) }));
    edge.position.y = y;
    g.add(edge);
    // ภาพผัง
    const hasWalls = state.showWalls && state.walls[f.floor]?.length;
    // มีผนังห้องแล้ว ภาพผังจางลงเป็นพื้นหลัง (ผนัง 3 มิติแทนเส้นผนังในภาพ)
    const planMat = new THREE.MeshBasicMaterial({ color: planTint(), transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: hasWalls ? 0.55 : 0.95 });
    const plan = new THREE.Mesh(new THREE.PlaneGeometry(f.width_m, f.depth_m), planMat);
    plan.rotation.x = -Math.PI / 2;
    plan.position.y = y;
    plan.renderOrder = 1;
    g.add(plan);
    const url = planUrl(f.floor);
    if (url && renderer) {
      texLoader.load(url, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = renderer.capabilities.getMaxAnisotropy();
        planMat.map = t; planMat.needsUpdate = true;
      }, undefined, () => log(`โหลดผัง F${f.floor} ไม่ได้ — อัปโหลดใหม่ที่ปุ่ม "ผังรายชั้น"`, 'warn'));
    }
    const label = makeTextSprite(`F${f.floor}`, isLight() ? '#0b3d7a' : '#6cc4ff');
    label.position.set(-f.width_m / 2 - 6, y + 1, -f.depth_m / 2 + 2);
    g.add(label);
    floorGroups[f.floor] = g;
    world.add(g);
    if (hasWalls) addWalls(g, f);
  }

  if (blueprintOn() && site.floors.length) {
    // ตารางพื้นแบบพิมพ์เขียวใต้ชั้นล่างสุด
    const size = Math.max(...site.floors.map((f) => Math.max(f.width_m, f.depth_m))) * 1.8;
    const grid = new THREE.GridHelper(size, Math.round(size / 2), isLight() ? 0x93b4e8 : 0x1e6fb8, isLight() ? 0xc7d8f2 : 0x0f3f7a);
    grid.position.y = -0.3;
    grid.material.transparent = true; grid.material.opacity = 0.6;
    world.add(grid);
  }
  for (const r of site.racks) addRack(r);
  for (const c of site.cameras) addCamera(c);
  for (const p of state.assetPoints) addAssetPoint(p);
  buildZones();
  for (const cr of state.changes) addChangeMarker(cr);
  rebuildCables();
  applyFloorFilter();
  refreshColors();
  renderAssetLegend();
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

// จุดติดตั้งครุภัณฑ์: ครุภัณฑ์แต่ละชิ้นเป็นกล่องเล็กสีตามประเภท จัดเรียงรอบจุด
// สถานะการทำงานของครุภัณฑ์: ผล RE-PING ล่าสุดตาม IP ก่อน ถ้าไม่มีใช้สถานะในทะเบียนครุภัณฑ์
const OP_COLOR = { ONLINE: 0x22c55e, OFFLINE: 0xef4444, ERROR: 0xef4444, WARNING: 0xf59e0b, MAINTENANCE: 0x38bdf8, UNKNOWN: 0x94a3b8 };
const OP_TH = { ONLINE: 'ออนไลน์', OFFLINE: 'ออฟไลน์', ERROR: 'ขัดข้อง', WARNING: 'คำเตือน', MAINTENANCE: 'ปิดซ่อมบำรุง', UNKNOWN: 'ไม่ทราบ' };
function assetStatus(it) {
  const st = it.ip ? state.status.asset?.[it.ip] : null;
  if (st === 'on') return 'ONLINE';
  if (st === 'off') return 'OFFLINE';
  if (it.downSince) return 'OFFLINE';
  return it.operational || 'UNKNOWN';
}
const isDown = (st) => st === 'OFFLINE' || st === 'ERROR';
let beaconObjs = [];   // ไฟสถานะที่ต้องกะพริบ

// ลำดับการจัดวางบนโต๊ะ: จอด้านหน้า คอมพิวเตอร์ถัดไป อุปกรณ์ต่อพ่วงด้านหลัง
const DESK_ORDER = ['M', 'ML', 'AIO', 'NB', 'TB', 'C', 'SE', 'PL', 'PC', 'PB', 'DP', 'PT', 'SC', 'SR', 'HC', 'SW', 'H', 'R', 'MO', 'ME', 'U', 'SSD', 'RAM'];
// ดูง่าย: ดูทุกชั้นพร้อมกันและครุภัณฑ์เยอะ → จุดละหนึ่งหมุด สีตามสถานะ ไม่มีป้ายชื่อ (เลือกชั้นเดียวจึงแสดงทุกชิ้น)
const SIMPLE_AT = 200;
function simpleAssets() {
  if (state.detail !== 'auto') return state.detail === 'simple';
  return state.floorFilter === 'all' && state.assetPoints.reduce((a, p) => a + p.items.length, 0) > SIMPLE_AT;
}
// หมุดหนึ่งอันต่อจุด: เสาบาง + หัวกลมสีตามชนิดครุภัณฑ์หลักของจุด (ไม่ใช่ก้อนทึบสีเข้ม)
// สถานะแสดงเป็นวงที่โคนหมุด: เขียว = มีเครื่องออนไลน์ แดง (กะพริบ) = มีเครื่องดับ ไม่มีวง = ยังไม่ตรวจ
const PIN_MAIN = ['C', 'NB', 'AIO', 'PL', 'PC', 'PB', 'SW', 'U', 'M', 'ML', 'SC', 'AP'];
function addAssetPin(g, p, items) {
  const down = items.some((i) => isDown(assetStatus(i)));
  const on = items.some((i) => assetStatus(i) === 'ONLINE');
  const types = items.map((i) => i.typeCode);
  const main = PIN_MAIN.find((t) => types.includes(t)) || types[0];
  const color = typeColor(main);
  const r = Math.min(0.32, 0.16 + Math.sqrt(items.length) * 0.04);
  const h = 1.1;
  const c = toScene(p.floor, p.x, p.y, 0.05);
  const pin = new THREE.Group();
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, h, 8), new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.5 }));
  stick.position.y = h / 2;
  const head = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14),
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.4 }));
  head.position.y = h + r * 0.8;
  pin.add(stick, head);
  pin.position.set(c.x, c.y, c.z);
  pin.userData = { kind: 'point', id: p.key };
  stick.userData = head.userData = pin.userData;
  g.add(pin);
  pickables.push(head, stick);
  pointObjs[p.key] = pin;
  if (down || on) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.36, 28),
      new THREE.MeshBasicMaterial({ color: down ? 0xef4444 : 0x22c55e, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(c.x, c.y + 0.03, c.z);
    g.add(ring);
    if (down) beaconObjs.push(ring);
  }
}
function addAssetPoint(p) {
  const g = floorGroups[p.floor];
  if (!g || !state.showAssets) return;
  const rank = (t) => { const i = DESK_ORDER.indexOf(t); return i < 0 ? 99 : i; };
  const items = p.items.filter((i) => !state.hiddenTypes.has(i.typeCode)).sort((a, b) => rank(a.typeCode) - rank(b.typeCode));
  if (!items.length) return;
  if (simpleAssets()) { addAssetPin(g, p, items); return; }
  // จัดวางแบบโต๊ะทำงานขนาดจริง (ไม่กางเป็นตารางจนทะลุผนังห้อง)
  const lay = pointLayout(items);
  const glow = blueprintOn() && !isLight() ? 0.3 : 0.1;
  let top = 0;
  const center = toScene(p.floor, p.x, p.y, 0.02);
  const down = items.some((i) => isDown(assetStatus(i)));
  // พรมใต้จุดติดตั้ง (คลิกเลือกจุด) แดงเมื่อมีเครื่องดับ
  const pad = new THREE.Mesh(new THREE.BoxGeometry(lay.w + 0.3, 0.02, lay.d + 0.3),
    new THREE.MeshStandardMaterial({ color: down ? (isLight() ? 0xfca5a5 : 0x7f1d1d) : (isLight() ? 0xe2e8f0 : 0x1e3a5f), transparent: true, opacity: 0.7, roughness: 0.95 }));
  pad.position.set(center.x, center.y, center.z);
  pad.userData = { kind: 'point', id: p.key };
  g.add(pad);
  pickables.push(pad);
  pointObjs[p.key] = pad;
  const tag = (o, item = null) => o.traverse((m) => { if (m.isMesh) { m.userData = { kind: 'point', id: p.key, item }; pickables.push(m); } });
  for (const d of lay.desks) {
    const desk = makeDesk(isLight() ? 0xd6bc94 : 0x8b6f4e);
    desk.position.set(center.x + d.x, center.y, center.z + d.z);
    tag(desk); g.add(desk);
  }
  for (const pl of lay.places) {
    const it = pl.item;
    const { group, height } = makeDeviceModel(it.typeCode, typeColor(it.typeCode), { glow, realistic: true });
    group.position.set(center.x + pl.x, center.y + pl.y, center.z + pl.z);
    group.rotation.y = pl.rot || 0;
    // ไฟสถานะเหนืออุปกรณ์: เขียวออนไลน์ แดงกะพริบเมื่อดับ เหลืองคำเตือน (อุปกรณ์ไม่มี IP แสดงเฉพาะเมื่อทะเบียนระบุสถานะ)
    const st = assetStatus(it);
    if (it.ip || st !== 'UNKNOWN') {
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), new THREE.MeshBasicMaterial({ color: OP_COLOR[st] || OP_COLOR.UNKNOWN }));
      beacon.position.set(group.position.x, group.position.y + height + 0.08, group.position.z);
      beacon.userData = { kind: 'point', id: p.key, item: it.equipmentId };
      g.add(beacon);
      pickables.push(beacon);
      if (isDown(st)) {
        beaconObjs.push(beacon);
        const halo = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 24), new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
        halo.rotation.x = -Math.PI / 2;
        halo.position.set(group.position.x, center.y + 0.03, group.position.z);
        g.add(halo);
        beaconObjs.push(halo);
      }
    }
    tag(group, it.equipmentId);
    g.add(group);
    top = Math.max(top, pl.y + height);
  }
  if (lay.overflow) {
    // อุปกรณ์ที่เหลือ (เช่น ห้องเก็บของ) แสดงเป็นชั้นวาง ดูรายการครบได้ที่แผงรายละเอียด
    const shelf = makeShelf(Math.min(4, 1 + Math.ceil(lay.overflow / 12)));
    shelf.position.set(center.x + lay.shelf.x, center.y, center.z + lay.shelf.z);
    tag(shelf); g.add(shelf);
    top = Math.max(top, 1.9);
  }
  // (ไม่วาดวงแหวนรอบจุดแล้ว: จุดอยู่ในพื้นที่โซนอยู่แล้ว วงแหวนซ้อนกันทำให้ผังรก)
  // ป้ายเลขจุด (ซ่อนไว้ แสดงเมื่อเลือกจุดนั้น)
  if (p.pointCode) {
    const lab = makeTextSprite(p.pointCode, isLight() ? '#1e3a8a' : '#bae6fd');
    // ขนาดคงที่บนจอ ไม่ขยายตามการซูม จะได้ไม่บังอุปกรณ์
    lab.material.sizeAttenuation = false;
    lab.scale.set(0.075, 0.028, 1);
    lab.position.copy(toScene(p.floor, p.x, p.y, top + 0.5));
    lab.userData.pointKey = p.key;
    lab.visible = false;
    g.add(lab);
    pointLabels.push(lab);
  }
}

// ------------------------------------------------------------------ จัดวางอุปกรณ์ในจุดติดตั้ง (ขนาดจริง)
// RAM / SSD เป็นชิ้นส่วนภายในเครื่อง ไม่วาดแยก (ดูได้ในแผงรายละเอียด)
// บนโต๊ะ: จอ โน้ตบุ๊ก สแกนเนอร์ เครื่องพิมพ์เล็ก ฯลฯ (2 ชิ้นต่อโต๊ะ) · ข้างโต๊ะ/พื้น: คอมพิวเตอร์ UPS เครื่องพิมพ์เลเซอร์ (3 ชิ้นต่อโต๊ะ)
// โต๊ะไม่เกิน 4 ตัว (2 × 2 หันหลังชนกัน) ที่เหลือเป็นชั้นวาง ขนาดรวมไม่เกินราว 3 × 2 ม.
const INTERNAL_PARTS = new Set(['RAM', 'SSD']);
const ON_DESK = new Set(['M', 'ML', 'AIO', 'NB', 'TB', 'SC', 'PT', 'SR', 'HC', 'ME', 'PB', 'DP', 'ED', 'PJ']);
const FLOOR_ONLY = new Set(['SE', 'ST', 'COPY', 'RA']);
function pointLayout(items) {
  const vis = items.filter((i) => !INTERNAL_PARTS.has(i.typeCode));
  const deskIt = vis.filter((i) => ON_DESK.has(i.typeCode));
  const floorIt = vis.filter((i) => !ON_DESK.has(i.typeCode));
  const nDesk = Math.max(1, Math.min(4, Math.ceil(Math.max(deskIt.length / 2, floorIt.filter((i) => !FLOOR_ONLY.has(i.typeCode)).length / 3))));
  const cols = nDesk > 1 ? 2 : 1, rows = Math.ceil(nDesk / cols);
  const desks = Array.from({ length: nDesk }, (_, k) => {
    const c = k % cols, r = Math.floor(k / cols);
    // แถวที่สองหันกลับ (โต๊ะหันหลังชนกัน)
    return { x: (c - (cols - 1) / 2) * (DESK.w + 0.1), z: (r - (rows - 1) / 2) * (DESK.d + 0.05), rot: r % 2 ? Math.PI : 0 };
  });
  const places = [];
  const onTop = [-0.3, 0.3], beside = [[0.42, 0.02], [-0.42, 0.02], [0, 0.55]];
  let di = 0, fi = 0, big = 0;
  for (const d of desks) {
    const flip = d.rot ? -1 : 1;
    for (const ox of onTop) { const it = deskIt[di]; if (!it) break; di++; places.push({ item: it, x: d.x + ox * flip, y: DESK.h, z: d.z - 0.05 * flip, rot: d.rot }); }
  }
  for (const d of desks) {
    const flip = d.rot ? -1 : 1;
    for (const [ox, oz] of beside) {
      while (floorIt[fi] && FLOOR_ONLY.has(floorIt[fi].typeCode)) fi++;
      const it = floorIt[fi]; if (!it) break; fi++;
      places.push({ item: it, x: d.x + ox * flip, y: 0, z: d.z + oz * flip, rot: d.rot });
    }
  }
  const w = cols * (DESK.w + 0.1), dd = rows * (DESK.d + 0.05) + 0.6;
  // เครื่องใหญ่ที่ตั้งพื้น (แม่ข่าย ตู้ Rack เครื่องถ่ายเอกสาร) เรียงด้านข้างกลุ่มโต๊ะ
  for (const it of floorIt.filter((i) => FLOOR_ONLY.has(i.typeCode)).slice(0, 3)) places.push({ item: it, x: w / 2 + 0.45, y: 0, z: -dd / 2 + 0.4 + big++ * 0.75 });
  const shown = new Set(places.map((pl) => pl.item));
  const overflow = vis.filter((i) => !shown.has(i)).length;
  return { desks, places, overflow, shelf: { x: -w / 2 - 0.7, z: 0 }, w: w + (big ? 1 : 0) + (overflow ? 1.4 : 0), d: Math.max(dd, big * 0.75) };
}

// ------------------------------------------------------------------ ผนังห้อง (แบบ Pascal Editor: ผนังเตี้ยตัดครึ่ง มองเห็นภายในห้อง)
// ผนังแต่ละเส้นเป็นกล่องบาง รวมเป็นรูปทรงเดียวต่อชั้นเพื่อให้วาดเร็ว + เส้นขอบบนสีเข้มให้เห็นห้องชัด
const WALL_T = 0.14;
function addWalls(g, f) {
  const segs = state.walls[f.floor];
  const H = state.floorFilter === 'all' ? 0.9 : 1.5;     // ดูทุกชั้นผนังเตี้ยลง ไม่บังชั้นล่าง
  const y0 = floorY(f.floor);
  const pos = [], nor = [], top = [];
  const quad = (a, b, c, d, n) => { for (const v of [a, b, c, a, c, d]) { pos.push(...v); nor.push(...n); } };
  for (const [x1, y1, x2, y2] of segs) {
    const A = toScene(f.floor, x1, y1), B = toScene(f.floor, x2, y2);
    const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const nx = -dz / len * WALL_T / 2, nz = dx / len * WALL_T / 2;   // ครึ่งความหนาตั้งฉากกับแนวผนัง
    const ex = dx / len * WALL_T / 2, ez = dz / len * WALL_T / 2;    // ยื่นปลายผนังให้มุมชนกันสนิท
    const p = (x, z, y) => [x, y, z];
    const a0 = [A.x - ex + nx, A.z - ez + nz], a1 = [A.x - ex - nx, A.z - ez - nz];
    const b0 = [B.x + ex + nx, B.z + ez + nz], b1 = [B.x + ex - nx, B.z + ez - nz];
    const lo = y0, hi = y0 + H;
    const n1 = [nx / (WALL_T / 2), 0, nz / (WALL_T / 2)];
    quad(p(...a0, lo), p(...b0, lo), p(...b0, hi), p(...a0, hi), n1);
    quad(p(...b1, lo), p(...a1, lo), p(...a1, hi), p(...b1, hi), n1.map((v) => -v));
    quad(p(...a0, hi), p(...b0, hi), p(...b1, hi), p(...a1, hi), [0, 1, 0]);
    quad(p(...a1, lo), p(...a0, lo), p(...a0, hi), p(...a1, hi), [-dx / len, 0, -dz / len]);
    quad(p(...b0, lo), p(...b1, lo), p(...b1, hi), p(...b0, hi), [dx / len, 0, dz / len]);
    top.push(A.x, hi + 0.01, A.z, B.x, hi + 0.01, B.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: isLight() ? 0xffffff : 0xcbd5e1, emissive: isLight() ? 0x8b95a5 : 0x1e293b, emissiveIntensity: 0.55, roughness: 0.9, metalness: 0,
    side: THREE.DoubleSide, transparent: true, opacity: state.floorFilter === 'all' ? 0.85 : 0.96 }));
  mesh.renderOrder = 1;
  g.add(mesh);
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.Float32BufferAttribute(top, 3));
  g.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: isLight() ? 0x334155 : 0x0f172a, transparent: true, opacity: 0.7 })));
}

// ------------------------------------------------------------------ โซนเป็นพื้นที่สี
// โซนมาจากรหัสหน้าเลขจุดติดตั้ง (1A2-15 → โซน 1A2) พื้นที่ = ช่องโซนตามผัง (ป้ายโซน + เส้นแบ่งโซน) หรือสี่เหลี่ยมครอบจุดถ้าผังไม่มีข้อมูลช่อง
// สี: แดง = มีเครื่องดับ · เขียว = มีเครื่องออนไลน์ · ยังไม่ตรวจ = สีอ่อนต่างกันต่อโซนให้แยกโซนได้
const ZONE_RE = /^(\d+[A-Z]+\d*)-/i;
const ZONE_TINTS = [0x60a5fa, 0xa78bfa, 0x2dd4bf, 0xfbbf24, 0xf472b6, 0x38bdf8, 0xfb923c, 0x94a3b8, 0x818cf8, 0x4ade80];
const zoneCode = (p) => ZONE_RE.exec(p.pointCode || '')?.[1]?.toUpperCase() || null;
function zoneStats(z) {
  const items = z.points.flatMap((p) => p.items);
  const sts = items.map(assetStatus);
  return { items, down: sts.filter(isDown).length, online: sts.filter((x) => x === 'ONLINE').length };
}
function buildZones() {
  zones = new Map();
  for (const p of state.assetPoints) {
    const c = zoneCode(p);
    if (!c) continue;
    const k = `${p.floor}|${c}`;
    if (!zones.has(k)) zones.set(k, { key: k, floor: p.floor, code: c, points: [] });
    zones.get(k).points.push(p);
  }
  // ช่องโซนตามผัง (รวมโซนที่ยังไม่มีครุภัณฑ์ ให้เห็นการแบ่งโซนครบตามแบบ)
  for (const [fl, rects] of Object.entries(state.zoneRects || {})) {
    for (const [code, r] of Object.entries(rects)) {
      const k = `${fl}|${code}`;
      if (!zones.has(k)) zones.set(k, { key: k, floor: Number(fl), code, points: [] });
      zones.get(k).rect = r;
    }
  }
  if (!state.showZones || !state.showAssets) return;
  let i = 0;
  for (const z of [...zones.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    const g = floorGroups[z.floor];
    if (!g) continue;
    // ช่องสี่เหลี่ยมตามเส้นแบ่งโซนในผัง (เว้นขอบ 0.12 ม. ให้เห็นเส้นแบ่งระหว่างโซน)
    // ผังที่ไม่มีข้อมูลช่องโซน: สี่เหลี่ยมครอบจุดติดตั้งในโซน
    let rx0, rz0, rx1, rz1;
    if (z.rect) {
      const a = toScene(z.floor, z.rect[0], z.rect[1]), b = toScene(z.floor, z.rect[2], z.rect[3]);
      [rx0, rz0, rx1, rz1] = [a.x + 0.12, a.z + 0.12, b.x - 0.12, b.z - 0.12];
    } else {
      rx0 = rz0 = Infinity; rx1 = rz1 = -Infinity;
      for (const p of z.points) {
        const lay = simpleAssets() ? null : pointLayout(p.items);
        const pad = (lay ? Math.max(lay.w, lay.d) / 2 : 0.8) + 0.5;
        const c = toScene(z.floor, p.x, p.y);
        rx0 = Math.min(rx0, c.x - pad); rz0 = Math.min(rz0, c.z - pad); rx1 = Math.max(rx1, c.x + pad); rz1 = Math.max(rz1, c.z + pad);
      }
    }
    if (!(rx1 > rx0 && rz1 > rz0)) continue;
    const hp = [[rx0, rz0], [rx1, rz0], [rx1, rz1], [rx0, rz1]];

    const st = zoneStats(z);
    const color = st.down ? 0xef4444 : st.online ? 0x22c55e : ZONE_TINTS[i++ % ZONE_TINTS.length];
    const shape = new THREE.Shape(hp.map(([x, zz]) => new THREE.Vector2(x, -zz)));
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = floorY(z.floor) + 0.015;
    mesh.renderOrder = 2;
    mesh.userData = { kind: 'zone', id: z.key };
    g.add(mesh);
    pickables.push(mesh);
    const y = floorY(z.floor) + 0.02;
    const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(hp.map(([x, zz]) => new THREE.Vector3(x, y, zz))),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 }));
    g.add(line);
    // ผนังโปร่งใสเตี้ยรอบโซน จางขึ้นด้านบน แสดงเมื่อชี้/เลือกโซน (โซนที่มีเครื่องดับแสดงตลอด)
    const H = 1.6, pos = [], col = [], cc = new THREE.Color(color);
    hp.forEach(([x0, z0], j) => {
      const [x1, z1] = hp[(j + 1) % hp.length];
      const v = [[x0, y, z0, 0.6], [x1, y, z1, 0.6], [x1, y + H, z1, 0], [x0, y, z0, 0.6], [x1, y + H, z1, 0], [x0, y + H, z0, 0]];
      for (const [vx, vy, vz, va] of v) { pos.push(vx, vy, vz); col.push(cc.r, cc.g, cc.b, va); }
    });
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    wg.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    const walls = new THREE.Mesh(wg, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    walls.renderOrder = 3;
    walls.visible = false;
    g.add(walls);
    zoneObjs[z.key] = { mesh, line, walls, down: st.down > 0, k: 0 };
  }
}
/** ไฮไลต์โซนแบบค่อย ๆ เปลี่ยน (เรียกทุกเฟรม): ชี้/เลือก = พื้นเข้มขึ้น + ผนังขึ้น · เลือกโซนอื่นอยู่ = โซนนี้จางลง */
function animateZones() {
  const sel = state.selected?.kind === 'zone' ? state.selected.id : null;
  const hov = state.hoverZone;
  for (const [key, o] of Object.entries(zoneObjs)) {
    const on = key === sel || key === hov;
    const target = on ? 1 : o.down ? 0.7 : 0;
    if (Math.abs(o.k - target) < 0.01 && o.settled === target) continue;
    o.k += (target - o.k) * 0.18;
    if (Math.abs(o.k - target) < 0.01) { o.k = target; o.settled = target; } else o.settled = null;
    o.walls.visible = o.k > 0.01;
    o.walls.material.opacity = o.k;
    o.mesh.material.opacity = (sel && !on ? 0.1 : 0.2) + o.k * 0.25;
    o.line.material.opacity = 0.5 + o.k * 0.5;
  }
}
function highlightZone() { for (const o of Object.values(zoneObjs)) o.settled = null; }
function renderZonePanel(key) {
  const z = zones.get(key);
  if (!z) return closePanel();
  const st = zoneStats(z);
  const types = {};
  for (const i of st.items) types[i.typeCode] = (types[i.typeCode] || 0) + 1;
  $('panelBody').innerHTML = `<h2>โซน ${esc(z.code)}</h2>
    <div class="note">ชั้น ${z.floor} · ${z.points.length} จุดติดตั้ง · ครุภัณฑ์ ${st.items.length} ชิ้น</div>
    <div class="zone-kpis"><span class="badge ${st.down ? 'off' : 'unk'}">ดับ ${st.down}</span><span class="badge on">ออนไลน์ ${st.online}</span><span class="badge unk">ยังไม่ตรวจ ${st.items.length - st.down - st.online}</span></div>
    <div class="zone-types">${Object.entries(types).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span><i class="sw" style="background:${typeColorCss(t)}"></i>${esc(TYPE_LABEL[t] || t)} ${n}</span>`).join('')}</div>
    <table class="grid"><tr><th>จุด</th><th>ครุภัณฑ์</th><th>สถานะ</th></tr>
    ${z.points.sort((a, b) => String(a.pointCode).localeCompare(String(b.pointCode), 'th', { numeric: true })).map((p) => { const d = p.items.filter((i) => isDown(assetStatus(i))).length;
      return `<tr class="${d ? 'open' : ''}"><td><a href="#" data-zpt="${esc(p.key)}">${esc(p.pointCode)}</a></td><td>${p.items.length} ชิ้น</td><td>${d ? `<b style="color:var(--off)">ดับ ${d}</b>` : '–'}</td></tr>`; }).join('')}</table>`;
  $('panelBody').querySelectorAll('[data-zpt]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); select('point', a.dataset.zpt, true); }));
}

/** ตำแหน่งที่คำขอเปลี่ยนแปลงอ้างถึง: ย้าย/ติดตั้งเพิ่ม = ตำแหน่งใหม่ เปลี่ยน/ถอด = ตำแหน่งปัจจุบัน */
function changeTarget(cr) {
  const p = cr.payload || {};
  if ((cr.changeType === 'MOVE' || cr.changeType === 'ADD') && p.posFloor != null) return { floor: p.posFloor, x: p.posX, y: p.posY };
  const e = cr.equipment;
  return e && e.posFloor != null ? { floor: e.posFloor, x: e.posX, y: e.posY } : null;
}
/** เครื่องหมายคำขอรออนุมัติบนผัง (วงสีส้ม + เส้นประจากตำแหน่งเดิมเมื่อย้าย) */
function addChangeMarker(cr) {
  const t = changeTarget(cr);
  const g = t && floorGroups[t.floor];
  if (!g) return;
  const col = 0xf59e0b;
  const at = toScene(t.floor, t.x, t.y, 0.06);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.25, 36), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.copy(at);
  ring.userData = { kind: 'change', id: cr.requestId };
  g.add(ring); pickables.push(ring); beaconObjs.push(ring);
  if (cr.changeType === 'ADD' || cr.changeType === 'MOVE') {
    const pin = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.1, 16), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85 }));
    pin.rotation.x = Math.PI;
    pin.position.set(at.x, at.y + 0.6, at.z);
    pin.userData = { kind: 'change', id: cr.requestId };
    g.add(pin); pickables.push(pin);
  }
  const e = cr.equipment;
  if (cr.changeType === 'MOVE' && e?.posFloor === t.floor) {
    const from = toScene(t.floor, e.posX, e.posY, 0.08);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, at]), new THREE.LineDashedMaterial({ color: col, dashSize: 0.5, gapSize: 0.3 }));
    line.computeLineDistances();
    g.add(line);
  }
  const lab = makeTextSprite(`${{ MOVE: 'ย้าย', ADD: 'เพิ่ม', REPLACE: 'เปลี่ยน', REMOVE: 'ถอด' }[cr.changeType]} รออนุมัติ`, '#f59e0b');
  lab.material.sizeAttenuation = false;
  lab.scale.set(0.075, 0.028, 1);
  lab.position.set(at.x, at.y + 1.8, at.z);
  g.add(lab);
}

/** คำอธิบายสีประเภทครุภัณฑ์ (คลิกเพื่อซ่อน/แสดงประเภทนั้น) */
function renderAssetLegend() {
  const box = $('assetLegend');
  if (!box) return;
  const counts = {};
  for (const p of state.assetPoints) for (const i of p.items) counts[i.typeCode] = (counts[i.typeCode] || 0) + 1;
  const types = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  box.hidden = !types.length || !state.showAssets;
  const pinNote = simpleAssets() ? `<div class="legend-note"><b>จุดละหนึ่งหมุด</b> สีหัวหมุด = ชนิดครุภัณฑ์หลักของจุด · วงที่โคน <i style="background:#22c55e"></i>มีเครื่องออนไลน์ <i style="background:#ef4444"></i>มีเครื่องดับ (ไม่มีวง = ยังไม่ตรวจ)<br>เลือกชั้น (F1, F2 …) หรือคลิกหมุดเพื่อดูทุกชิ้น</div>` : '';
  const zoneNote = state.showZones && zones.size ? `<div class="legend-note"><b>พื้นที่สี = โซน</b> <i style="background:#ef4444"></i>มีเครื่องดับ <i style="background:#22c55e"></i>ออนไลน์<br>สีอ่อนอื่น = ยังไม่ตรวจ · ชี้เพื่อไฮไลต์ คลิกเพื่อดูสรุปโซน</div>` : '';
  box.innerHTML = zoneNote + pinNote + types.map(([t, n]) => `<button type="button" data-type="${esc(t)}" class="${state.hiddenTypes.has(t) ? 'off' : ''}" title="คลิกเพื่อซ่อน/แสดง">
    <i style="background:${typeColorCss(t)}"></i>${esc(TYPE_LABEL[t] || t)} <b>${n}</b></button>`).join('');
}
$('assetLegend')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-type]');
  if (!b) return;
  const t = b.dataset.type;
  if (state.hiddenTypes.has(t)) state.hiddenTypes.delete(t); else state.hiddenTypes.add(t);
  buildScene();
  renderAssetLegend();
});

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
  const routed = new THREE.LineBasicMaterial({ color: 0xff9f1a, transparent: true, opacity: 0.95 });
  for (const c of site.cameras) {
    const r = rackById[c.rack_id];
    const way = parseCablePath(c.cable_path);
    const drawing = state.routing === c.camera_name;
    if (!floorGroups[c.floor] || ((!r || r.floor !== c.floor) && !drawing)) continue;
    const a = toScene(c.floor, c.x_m, c.y_m, 0.08);
    let pts;
    if (way.length || drawing) {
      // เส้นทางที่ลากเองตามแนวท่อ/รางสายจริง: กล้อง → จุดที่ลาก → ตู้
      pts = [a, ...way.map((w) => toScene(c.floor, w.x, w.y, 0.08))];
      if (r && r.floor === c.floor) pts.push(toScene(r.floor, r.x_m, r.y_m, 0.08));
    } else {
      // ยังไม่ได้ลาก: เดินสายแบบตั้งฉากจากกล้องไปที่ระดับตู้ แล้วแนวนอนเข้าตู้
      pts = [a, toScene(r.floor, c.x_m, r.y_m, 0.08), toScene(r.floor, r.x_m, r.y_m, 0.08)];
    }
    if (pts.length < 2) continue;
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), way.length || drawing ? routed : mat);
    line.userData = { floor: c.floor, cam: c.camera_name, rack: c.rack_id };
    cableGroup.add(line);
    if (drawing) {
      for (const w of way) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff9f1a }));
        m.position.copy(toScene(c.floor, w.x, w.y, 0.1));
        m.userData = { floor: c.floor, cam: c.camera_name, marker: true };
        cableGroup.add(m);
      }
    }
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
    line.userData = { uplink: [r.floor, up.floor], rack: r.rack_id, uprack: up.rack_id };
    cableGroup.add(line);
  }
  world.add(cableGroup);
  applyFloorFilter();
}

function applyFloorFilter() {
  const f = state.floorFilter;
  for (const [n, g] of Object.entries(floorGroups)) g.visible = f === 'all' || Number(n) === f;
  if (cableGroup) {
    const sel = state.selected;
    const mode = state.cableMode;
    for (const l of cableGroup.children) {
      const u = l.userData;
      let show = u.uplink ? f === 'all' : f === 'all' || u.floor === f;
      if (show && u.cam !== state.routing) {
        if (mode === 'none') show = false;
        else if (mode === 'selected') {
          show = !!sel && ((sel.kind === 'camera' && u.cam === sel.id) || (sel.kind === 'rack' && (u.rack === sel.id || u.uprack === sel.id)));
        }
      }
      l.visible = show;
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


// ------------------------------------------------------------------ RE-PING (ผ่านเซิร์ฟเวอร์ → Gateway ของไซต์)
async function rePing() {
  const btn = $('btnPing');
  btn.disabled = true; btn.textContent = 'กำลัง PING…';
  try {
    const site = state.site;
    const r = await api(`/sites/${state.siteId}/ping`, { method: 'POST' });
    state.status = { cam: r.cameras || {}, sw: r.switches || {}, nvr: r.nvrs || {}, asset: r.assets || {} };
    state.rebooting.clear();
    state.lastPing = new Date(r.at || Date.now());
    $('lastPing').textContent = `RE-PING ล่าสุด ${fmtTime(state.lastPing)}${r.mode === 'simulated' ? ' (จำลอง)' : ''}`;
    const off = site.cameras.filter((c) => state.status.cam[c.camera_name] === 'off');
    if (!site.cameras.length) { /* อาคารที่มีแต่ครุภัณฑ์ ไม่มีกล้อง */ }
    else if (off.length === 0) log(`RE-PING: ทุกกล้อง ONLINE (${site.cameras.length} ตัว) — บันทึกผลตรวจประจำรอบแล้ว`, 'ok');
    else log(`RE-PING: OFF ${off.length} ตัว → ${off.map((c) => c.camera_name).join(', ')} — เข้าระยะ C`, 'bad');
    if (r.incidents?.opened || r.incidents?.resolved) log(`ประวัติดับ: เปิดเหตุใหม่ ${r.incidents.opened} · ปิดเหตุ ${r.incidents.resolved}`, 'warn');
    refreshColors();
    refreshAlerts();
    const nAsset = Object.keys(r.assets || {}).length;
    if (nAsset) {
      const offA = Object.values(r.assets).filter((x) => x === 'off').length;
      log(`ครุภัณฑ์บนผัง: ตรวจ ${nAsset} IP · ออฟไลน์ ${offA}${r.mode === 'simulated' ? ' (จำลอง)' : ''}`, offA ? 'bad' : 'ok');
      loadAssetPoints(state.siteId);
    }
  } catch (e) {
    log(e.message, 'bad');
  } finally {
    btn.disabled = false; btn.textContent = 'RE-PING';
  }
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
  const before = simpleAssets(), wasAll = state.floorFilter === 'all';
  state.floorFilter = v;
  // ดูทุกชั้น = จุดละหนึ่งหมุด ผนังเตี้ย · เลือกชั้นเดียว = ทุกชิ้น ผนังสูง → วาดใหม่เมื่อเปลี่ยน
  const wallsChange = Object.keys(state.walls || {}).length && wasAll !== (v === 'all');
  if ((state.assetPoints.length && before !== simpleAssets()) || wallsChange) buildScene();
  applyFloorFilter();
  renderFloorTabs();
  renderList();
  const [t, d] = viewCenter();
  flyTo(t, d);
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
    const pts = state.showAssets ? state.assetPoints.filter((p) => p.floor === f.floor && match(p.pointCode, ...p.items.map((i) => i.assetTag), ...p.items.map((i) => i.ip))) : [];
    if (!cams.length && !racks.length && !pts.length) continue;
    const off = cams.filter((c) => state.status.cam[c.camera_name] === 'off').length;
    html.push(`<div class="group-h">${esc(f.name)} · ${cams.length} กล้อง${off ? ` · <span style="color:var(--off)">OFF ${off}</span>` : ''}</div>`);
    for (const r of racks) {
      const sel = state.selected?.kind === 'rack' && state.selected.id === r.rack_id ? ' sel' : '';
      html.push(`<div class="item rack${sel}" data-kind="rack" data-id="${esc(r.rack_id)}"><span class="dot" style="background:var(--rack);border-radius:2px"></span><span class="n">${esc(r.name)}</span><span class="ip">${esc(r.rack_id)}</span></div>`);
    }
    for (const p of pts) {
      const sel = state.selected?.kind === 'point' && state.selected.id === p.key ? ' sel' : '';
      const sw = [...new Set(p.items.map((i) => i.typeCode))].slice(0, 5).map((t) => `<i style="background:${typeColorCss(t)}"></i>`).join('');
      const downN = p.items.filter((i) => isDown(assetStatus(i))).length;
      html.push(`<div class="item${sel}" data-kind="point" data-id="${esc(p.key)}"><span class="ptsw">${sw}</span><span class="n">จุด ${esc(p.pointCode)} · ${p.items.length} ชิ้น${downN ? ` <b style="color:var(--off)">· OFF ${downN}</b>` : ''}</span><span class="ip">${ipv(p.items.find((i) => i.typeCode === 'C')?.ip || p.items[0]?.ip, '')}</span></div>`);
    }
    for (const c of cams) {
      const st = c._unregistered ? 'unreg' : camStatus(c.camera_name);
      const sel = state.selected?.kind === 'camera' && state.selected.id === c.camera_name ? ' sel' : '';
      html.push(`<div class="item${sel}" data-kind="camera" data-id="${esc(c.camera_name)}"><span class="dot ${st}"></span><span class="n" title="${esc(c.camera_name)}">${esc(c.camera_name)}</span><span class="ip">${ipv(c.ip)}</span></div>`);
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
  const dev = devOf(kind, id);
  if (!dev) return;
  // C1: เลือกจากรายการ → แสดงเฉพาะชั้นของอุปกรณ์แล้วซูมเข้าไป
  if (state.floorFilter !== dev.floor && (fly || state.floorFilter !== 'all')) {
    state.floorFilter = dev.floor;
    applyFloorFilter();
    renderFloorTabs();
  }
  if (fly) flyTo(toScene(dev.floor, dev.x_m, dev.y_m), kind === 'point' ? 9 : kind === 'zone' ? 18 : 30);
  highlightZone();
  if (state.routing && state.routing !== id) stopRouting();
  applyFloorFilter();
  renderList();
  renderPanel();
}
function devOf(kind, id) {
  if (kind === 'camera') return state.site.cameras.find((c) => c.camera_name === id);
  if (kind === 'point') { const p = state.assetPoints.find((x) => x.key === id); return p && { floor: p.floor, x_m: p.x, y_m: p.y }; }
  if (kind === 'zone') {
    const z = zones.get(id);
    if (!z) return null;
    if (z.rect) return { floor: z.floor, x_m: (z.rect[0] + z.rect[2]) / 2, y_m: (z.rect[1] + z.rect[3]) / 2 };
    return z.points.length ? { floor: z.floor, x_m: z.points.reduce((a, p) => a + p.x, 0) / z.points.length, y_m: z.points.reduce((a, p) => a + p.y, 0) / z.points.length } : null;
  }
  return state.site.racks.find((r) => r.rack_id === id);
}
function closePanel() {
  state.selected = null;
  highlightZone();
  stopRouting();
  applyFloorFilter();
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
  else if (s.kind === 'point') renderPointPanel(s.id);
  else if (s.kind === 'zone') renderZonePanel(s.id);
  else renderRackPanel(s.id);
  if (!can('operator')) $('panelBody').querySelectorAll('[data-act],[data-ptz]').forEach((b) => { b.disabled = true; b.title = 'สิทธิ์ผู้ดูใช้คำสั่งกล้องไม่ได้'; });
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
      <tr><td>IP</td><td>${ipv(c.ip)}</td></tr>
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
    <h3>ประวัติดับ / ซ่อมบำรุง</h3>
    <div id="camHistory" class="note">กำลังโหลด…</div>
    ${can('operator') ? `<div class="mnote"><input type="text" id="noteText" maxlength="2000" placeholder="บันทึกการซ่อม เช่น เปลี่ยนหัว RJ45, เปลี่ยน PoE"><button id="btnNote">บันทึก</button></div>` : ''}
    ${state.edit ? `
      <h3>แก้ไขทะเบียน (ขั้นที่ 6)</h3>
      <div class="edit-box">
        <label>ทิศกล้อง <input type="range" min="0" max="359" value="${Math.round(c.direction_deg)}" data-edit="direction_deg"><span>${Math.round(c.direction_deg)}°</span></label>
        <label>มุมมองกว้าง <input type="range" min="10" max="360" value="${Math.round(c.fov_deg)}" data-edit="fov_deg"><span>${Math.round(c.fov_deg)}°</span></label>
        <label>ระยะมอง <input type="range" min="2" max="30" value="${Math.round(c.range_m)}" data-edit="range_m"><span>${Math.round(c.range_m)} m</span></label>
        <div class="note">ลากจุดกล้องบนผังเพื่อย้ายตำแหน่ง แล้วกด "บันทึก" ด้านบน</div>
        <div class="route-box">
          <div class="note">เส้นทางสาย LAN: ${parseCablePath(c.cable_path).length ? `ลากไว้ ${parseCablePath(c.cable_path).length} จุด` : 'เส้นตั้งฉากอัตโนมัติ'}</div>
          <button id="btnRoute" class="${state.routing === name ? 'primary' : ''}">${state.routing === name ? 'เสร็จสิ้นการลากเส้นทาง' : 'ลากเส้นทางสาย (Shift + คลิกบนผัง)'}</button>
          <button id="btnRouteUndo" ${parseCablePath(c.cable_path).length ? '' : 'disabled'}>ย้อน 1 จุด</button>
          <button id="btnRouteClear" class="danger" ${c.cable_path ? '' : 'disabled'}>ล้างเส้นทาง</button>
        </div>
      </div>` : ''}
  `;
  startLive(c, st);
  loadCamHistory(name);
  body.querySelector('#btnNote')?.addEventListener('click', async () => {
    const t = $('noteText').value.trim();
    if (!t) return;
    try {
      await api(`/sites/${state.siteId}/devices/${encodeURIComponent(name)}/notes`, { method: 'POST', body: { note: t } });
      log(`บันทึกการซ่อม ${name}: ${t}`, 'ok');
      $('noteText').value = '';
      loadCamHistory(name);
    } catch (e) { log(e.message, 'bad'); }
  });
  body.querySelector('#lnkRack')?.addEventListener('click', (e) => { e.preventDefault(); select('rack', c.rack_id, true); });
  body.querySelector('#btnConfirmPos')?.addEventListener('click', () => {
    state.review.delete(name); markDirty();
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
  body.querySelector('#btnRoute')?.addEventListener('click', () => {
    if (state.routing === name) stopRouting();
    else { state.routing = name; $('hint').textContent = `ลากเส้นทางสายของ ${name}: กด Shift ค้างแล้วคลิกบนผังทีละจุดจากกล้องไปหาตู้ Rack`; rebuildCables(); }
    renderPanel();
  });
  body.querySelector('#btnRouteUndo')?.addEventListener('click', () => {
    const pts = parseCablePath(c.cable_path);
    pts.pop();
    c.cable_path = pts.map((p) => `${p.x},${p.y}`).join(';');
    markDirty(); rebuildCables(); renderPanel();
  });
  body.querySelector('#btnRouteClear')?.addEventListener('click', () => {
    c.cable_path = '';
    markDirty(); rebuildCables(); renderPanel();
  });
  body.querySelectorAll('[data-edit]').forEach((inp) => inp.addEventListener('input', () => {
    c[inp.dataset.edit] = Number(inp.value);
    inp.nextElementSibling.textContent = inp.value + (inp.dataset.edit === 'range_m' ? ' m' : '°');
    markDirty();
    placeCamera(c);
  }));
}

async function loadCamHistory(name) {
  const box = $('camHistory');
  if (!box) return;
  try {
    const [inc, notes] = await Promise.all([
      api(`/sites/${state.siteId}/incidents?device=${encodeURIComponent(name)}&limit=10`),
      api(`/sites/${state.siteId}/devices/${encodeURIComponent(name)}/notes`),
    ]);
    if (state.selected?.id !== name || !$('camHistory')) return;
    const items = [
      ...inc.map((i) => ({ at: i.startedAt, html: `<span class="badge ${i.resolvedAt ? 'unk' : 'off'}">${i.resolvedAt ? `ดับ ${i.minutes} นาที` : 'ยังดับอยู่'}</span> ${fmtDateTime(i.startedAt)}${i.cause ? ` · ${esc(i.cause)}` : ''}${i.action ? ` → ${esc(i.action)}` : ''}` })),
      ...notes.map((n) => ({ at: n.at, html: `🛠 ${fmtDateTime(n.at)} · ${esc(n.note)} <span class="note">(${esc(n.by)})</span>` })),
    ].sort((a, b) => new Date(b.at) - new Date(a.at));
    box.innerHTML = items.length ? `<ul class="hist">${items.slice(0, 15).map((x) => `<li>${x.html}</li>`).join('')}</ul>` : 'ยังไม่มีประวัติ';
  } catch (e) { box.textContent = e.message; }
}
const fmtDateTime = (d) => new Date(d).toLocaleString('th-TH', { hour12: false, dateStyle: 'short', timeStyle: 'short' });

// ------------------------------------------------------------------ ศูนย์แจ้งเตือน
async function refreshAlerts() {
  if (!state.siteId) return;
  try {
    const list = await api(`/sites/${state.siteId}/alerts`);
    state.alerts = list;
    $('alertCount').textContent = list.length;
    $('btnAlerts').classList.toggle('hot', list.some((a) => a.level !== 'medium'));
  } catch { /* ไม่เป็นไร */ }
}
function openAlerts() {
  const list = state.alerts || [];
  const lvl = { critical: 'bad', high: 'bad', medium: 'warn' };
  showDialog(`<h2>🔔 ศูนย์แจ้งเตือน (Local Alerts) · ${esc(state.meta.code)}</h2>
    <p class="note">คำนวณจากเหตุที่ยังไม่ปิดหลัง RE-PING ล่าสุด · จุดเชื่อมรวม = กล้องใต้ Switch เดียวดับพร้อมกันตั้งแต่ 2 ตัว (มักเป็นปัญหา Switch / ไฟเลี้ยง / สาย Uplink)</p>
    ${list.length ? `<div class="scroll">${list.map((a, i) => `<div class="alert ${lvl[a.level]}"><b>${esc(a.title)}</b> <span class="note">ตั้งแต่ ${fmtDateTime(a.since)}</span>
      <div class="note">${escIp(a.detail)}</div><button type="button" data-go="${i}">ดูบนผัง</button></div>`).join('')}</div>` : '<div class="alert ok">ไม่มีการแจ้งเตือน</div>'}`);
  $('dialogBody').querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
    const a = list[Number(b.dataset.go)];
    $('dialog').close();
    if (a.type === 'long_outage') return select('camera', a.device, true);
    if (a.type === 'asset_down') {
      const pt = state.assetPoints.find((x) => x.items.some((i) => i.assetTag === a.device));
      if (pt) { if (!state.showAssets) setViewMode('assets'); select('point', pt.key, true); }
      return;
    }
    const sw = state.site.switches.find((x) => x.switch_stk === a.device);
    if (sw?.rack_id) select('rack', sw.rack_id, true);
    else if (state.site.cameras.some((c) => c.camera_name === a.device)) select('camera', a.device, true);
  }));
}

// ------------------------------------------------------------------ รายงาน Excel / PDF + ประวัติดับ (SLA)
async function openReports(err = '') {
  const d = new Date();
  const iso = (x) => new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const from0 = state.repFrom || iso(new Date(d - 30 * 86400000));
  const to0 = state.repTo || iso(d);
  let inc = [];
  try { inc = await api(`/sites/${state.siteId}/incidents?limit=300`); } catch (e) { err = e.message; }
  const cards = [['offline', '1. อุปกรณ์ดับประจำวัน', 'รายการที่ยังออฟไลน์ ณ ปัจจุบัน'], ['sla', '2. ประวัติข้อขัดข้อง SLA', 'เวลาเริ่มดับ-ออนไลน์ และ Downtime'],
    ['assets', '3. ทะเบียนทรัพย์สิน', 'กล้อง IP โซน Switch/Port NVR'], ['risk', '4. วิเคราะห์จุดเสี่ยงสวิตช์', 'จุดเชื่อมรวมที่กล้องดับพร้อมกัน']];
  showDialog(`<h2>รายงาน (Excel / PDF) และประวัติอุปกรณ์ดับ · ${esc(state.meta.code)}</h2>
    <div class="row3"><label>ตั้งแต่ <input type="date" id="repFrom" value="${from0}"></label><label>ถึง <input type="date" id="repTo" value="${to0}"></label>
      <span class="note">ใช้กับรายงานข้อ 2 และ 4</span></div>
    <div class="repcards">${cards.map(([k, t, dsc]) => `<div class="repcard"><b>${t}</b><div class="note">${dsc}</div>
      <div class="btns"><a class="btnlink" data-rep="${k}" data-fmt="xlsx" href="#">Excel</a><a class="btnlink" data-rep="${k}" data-fmt="pdf" href="#">PDF</a></div></div>`).join('')}</div>
    ${err ? `<div class="alert bad">${esc(err)}</div>` : ''}
    <h3>ประวัติอุปกรณ์ดับล่าสุด (${inc.length})</h3>
    <div class="scroll"><table class="grid"><tr><th>อุปกรณ์</th><th>เริ่มดับ</th><th>ออนไลน์</th><th>นาที</th><th>สาเหตุ / การแก้ไข</th></tr>
    ${inc.map((i) => `<tr class="${i.resolvedAt ? '' : 'open'}"><td>${esc(i.deviceId)}<div class="note">${ipv(i.ip, '')}${i.source === 'simulated' ? ' · จำลอง' : ''}</div></td>
      <td>${fmtDateTime(i.startedAt)}</td><td>${i.resolvedAt ? fmtDateTime(i.resolvedAt) : '<span class="badge off">ยังไม่กลับมา</span>'}</td><td>${i.minutes}</td>
      <td>${esc(i.cause)}${i.action ? ` → ${esc(i.action)}` : ''}${can('operator') ? ` <a href="#" data-inc="${i.id}">${i.cause || i.action ? 'แก้' : '+ ระบุสาเหตุ'}</a>` : ''}</td></tr>`).join('')}
    </table>${inc.length ? '' : '<div class="note">ยังไม่มีประวัติ — กด RE-PING เพื่อเริ่มบันทึก</div>'}</div>`);
  const body = $('dialogBody');
  const range = () => {
    state.repFrom = $('repFrom').value; state.repTo = $('repTo').value;
    const p = new URLSearchParams();
    if (state.repFrom) p.set('from', `${state.repFrom}T00:00:00+07:00`);
    if (state.repTo) p.set('to', `${state.repTo}T23:59:59+07:00`);
    return p;
  };
  body.querySelectorAll('[data-rep]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const p = range();
    p.set('format', a.dataset.fmt);
    const link = document.createElement('a');
    link.href = `api/sites/${state.siteId}/reports/${a.dataset.rep}?${p}`;
    link.download = '';
    document.body.appendChild(link); link.click(); link.remove();
    log(`ดาวน์โหลดรายงาน ${a.dataset.rep}.${a.dataset.fmt}`, 'ok');
  }));
  body.querySelectorAll('[data-inc]').forEach((a) => a.addEventListener('click', async (e) => {
    e.preventDefault();
    const i = inc.find((x) => x.id === a.dataset.inc);
    const cause = prompt(`สาเหตุที่ ${i.deviceId} ดับ`, i.cause);
    if (cause === null) return;
    const action = prompt('การแก้ไข', i.action);
    if (action === null) return;
    try {
      await api(`/sites/${state.siteId}/incidents/${i.id}`, { method: 'PATCH', body: { cause, action } });
      openReports();
    } catch (er) { openReports(er.message); }
  }));
}

async function cameraAction(c, act) {
  if (act === 'ping') return rePing();
  const label = act === 'sync' ? 'SYNC TIME' : 'REBOOT';
  try {
    const r = await api(`/sites/${state.siteId}/cameras/${encodeURIComponent(c.camera_name)}/${act === 'sync' ? 'sync-time' : 'reboot'}`, { method: 'POST' });
    const sim = r.simulated ? ' (จำลอง)' : '';
    if (act === 'reboot') {
      state.rebooting.add(c.camera_name);
      state.status.cam[c.camera_name] = 'unk';
      log(`${label} ${c.camera_name}: ส่งคำสั่งแล้ว รอประมาณ 1–2 นาทีแล้วกด RE-PING เพื่อยืนยันผล${sim}`, 'ok');
      refreshColors();
    } else {
      log(`${label} ${c.camera_name}: ตั้งเวลาตามเซิร์ฟเวอร์ NTP ของ Gateway แล้ว${sim}`, 'ok');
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
  const base = `/sites/${state.siteId}/cameras/${encodeURIComponent(c.camera_name)}`;
  try {
    if (v === 'home') await api(`${base}/preset`, { method: 'POST', body: { preset: 1 } });
    else await api(`${base}/ptz`, { method: 'POST', body: { pan, tilt, zoom } });
  } catch (e) { log(`PTZ ${c.camera_name} ไม่สำเร็จ: ${e.message}`, 'bad'); }
}

// Live view: โหมด Gateway เปิด stream_url ใน iframe, โหมดจำลองวาดภาพแทน
let liveTimer = null;
function stopLive() { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } }
function startLive(c, st) {
  const box = $('live');
  if (!box) return;
  if (state.meta?.gateway_configured && c.stream_url && st !== 'off') {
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
        g.fillText(state.meta?.gateway_configured ? (st === 'off' ? '' : 'ไม่มี stream_url ในทะเบียน') : 'ภาพจำลอง — ตั้ง Gateway ของไซต์เพื่อดูภาพจริง', 320, 345);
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

function renderPointPanel(key) {
  const p = state.assetPoints.find((x) => x.key === key);
  if (!p) return closePanel();
  const LC = { PLANNED: 'วางแผน', ORDERED: 'สั่งซื้อแล้ว', RECEIVED: 'รับมอบแล้ว', IN_STOCK: 'อยู่ในคลัง', DEPLOYED: 'ใช้งาน', IN_MAINTENANCE: 'ซ่อมบำรุง', TRANSFERRED: 'โอนย้าย', RETIRED: 'ปลดระวาง' };
  $('panelBody').innerHTML = `<h2>จุดติดตั้ง ${esc(p.pointCode || '')}</h2>
    <div class="note">ชั้น ${p.floor} · ${esc(p.locationName || '')} · ครุภัณฑ์ ${p.items.length} รายการ</div>
    ${(() => { const down = p.items.filter((i) => isDown(assetStatus(i))); return down.length
      ? `<div class="alert bad">ออฟไลน์ ${down.length} รายการ: ${down.map((i) => esc(i.assetTag)).join(', ')}${down.some((i) => i.downSince) ? ` · ดับตั้งแต่ ${fmtDateTime(down.find((i) => i.downSince).downSince)}` : ''}
          <div class="note">ระบุสาเหตุ/การแก้ไขได้ที่ปุ่ม "รายงาน" › ประวัติอุปกรณ์ดับ</div></div>` : ''; })()}
    <table class="grid"><tr><th>รหัสครุภัณฑ์</th><th>ประเภท</th><th>IP</th><th>สถานะการทำงาน</th><th>Life cycle</th></tr>
    ${p.items.map((i) => { const st = assetStatus(i); const nsw = state.software?.get(i.equipmentId)?.length || 0; return `<tr class="${isDown(st) ? 'open' : ''}"><td><a href="#/equipment/${esc(i.equipmentId)}">${esc(i.assetTag)}</a>${nsw ? ` <span class="swbadge" title="ซอฟต์แวร์ที่ติดตั้ง">⧉ ${nsw}</span>` : ''}${can('operator') ? `<div class="acts">${(() => {
        const pend = state.changes.find((c) => c.equipment?.equipmentId === i.equipmentId);
        return pend ? `<a href="#" data-chg="${esc(pend.requestId)}">⏳ ${esc(CHG_TH[pend.changeType])}รออนุมัติ</a>`
          : `<button type="button" data-req="MOVE" data-eq="${esc(i.equipmentId)}" title="แจ้งย้ายตำแหน่ง">ย้าย</button><button type="button" data-req="REPLACE" data-eq="${esc(i.equipmentId)}" title="แจ้งเปลี่ยนเครื่องใหม่">เปลี่ยน</button><button type="button" data-req="REMOVE" data-eq="${esc(i.equipmentId)}" title="แจ้งถอดออก">ถอด</button>`;
      })()}</div>` : ''}</td><td><i class="sw" style="background:${typeColorCss(i.typeCode)}"></i>${esc(i.typeName)}</td>
      <td>${ipv(i.ip, '–')}</td><td><span class="opdot" style="background:#${(OP_COLOR[st] || OP_COLOR.UNKNOWN).toString(16).padStart(6, '0')}"></span>${esc(OP_TH[st] || st)}${i.downSince ? `<div class="note">ตั้งแต่ ${fmtDateTime(i.downSince)}</div>` : ''}</td>
      <td>${esc(LC[i.lifecycle] || i.lifecycle)}</td></tr>`; }).join('')}</table>
    ${(() => {
      const sw = p.items.flatMap((i) => (state.software?.get(i.equipmentId) || []).map((x) => ({ ...x, tag: i.assetTag })));
      if (!sw.length) return '';
      const full = sw.some((x) => x.sensitiveVisible);
      const SWT = { INSTALLED: 'ติดตั้งแล้ว', ALLOCATED: 'รอติดตั้ง', REMOVED: 'ถอนการติดตั้ง' };
      return `<h3>ซอฟต์แวร์ / License ที่ติดตั้ง (${sw.length})</h3>
      <table class="grid"><tr><th>เครื่อง</th><th>ซอฟต์แวร์</th><th>สถานะ</th><th>ติดตั้ง</th><th>หมดอายุ</th>${full ? '<th>ผู้ถือครอง</th><th>บัญชี License</th>' : ''}</tr>
      ${sw.map((x) => `<tr><td class="mono">${esc(x.tag)}</td><td>${esc(x.vendor)} ${esc(x.productName)}</td><td>${esc(SWT[x.status] || x.status)}</td>
        <td>${x.installedOn ? esc(new Date(`${x.installedOn}T00:00:00`).toLocaleDateString('th-TH', { dateStyle: 'medium' })) : '–'}</td>
        <td>${(() => { if (!x.expiresOn) return '–'; const dd = Math.round((new Date(`${x.expiresOn}T00:00:00`) - new Date(new Date().toDateString())) / 864e5);
          const t = esc(new Date(`${x.expiresOn}T00:00:00`).toLocaleDateString('th-TH', { dateStyle: 'medium' }));
          return dd < 0 ? `<span style="color:var(--off)">${t} · หมดอายุแล้ว</span>` : dd <= 60 ? `<span style="color:var(--warn)">${t} · อีก ${dd} วัน</span>` : t; })()}</td>
        ${full ? `<td>${esc(x.userName || '–')}<div class="note">${esc(x.userPosition || '')}</div></td><td class="mono">${esc(x.licenseAccount || '')}</td>` : ''}</tr>`).join('')}</table>
      <p class="note"><a href="#/software?q=${encodeURIComponent(p.items[0]?.assetTag || '')}">ดูในทะเบียนซอฟต์แวร์</a></p>`;
    })()}
    ${can('operator') ? `<p><button type="button" id="btnAddHere">＋ แจ้งติดตั้งเพิ่มที่จุดนี้</button></p>` : ''}
    <p class="note">${Object.keys(state.status.asset || {}).length ? 'สถานะจาก RE-PING ล่าสุด' : 'กด RE-PING เพื่อตรวจสถานะครุภัณฑ์ที่มี IP'} · อุปกรณ์ที่ไม่มี IP แสดงสถานะตามทะเบียนครุภัณฑ์</p>
    <p class="note">ข้อมูลมาจากทะเบียนครุภัณฑ์ คลิกรหัสเพื่อดูรายละเอียด · ลงพื้นที่แล้วพบว่าอุปกรณ์เปลี่ยน ใช้ปุ่มแจ้งเปลี่ยนแปลงเพื่อส่งให้ Central Admin อนุมัติ</p>`;
  const body = $('panelBody');
  body.querySelectorAll('[data-req]').forEach((b) => b.addEventListener('click', () => {
    const it = p.items.find((i) => i.equipmentId === b.dataset.eq);
    requestChange(b.dataset.req, it, b.dataset.req === 'MOVE' ? { posFloor: p.floor, posX: p.x, posY: p.y } : {});
  }));
  body.querySelectorAll('[data-chg]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openChanges(a.dataset.chg); }));
  $('btnAddHere')?.addEventListener('click', () => requestChange('ADD', null, { posFloor: p.floor, posX: p.x, posY: p.y, pointCode: p.pointCode }));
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
      ports.push(`<div class="port ${c ? 'used ' + cs : ''}" ${c ? `data-cam="${esc(c.camera_name)}" title="${esc(c.camera_name)} · ${esc(ipText(c.ip))}"` : 'title="ว่าง"'}><i></i>${p}</div>`);
    }
    for (let p = 1; p <= (s.sfp_ports || 0); p++) {
      const used = (p === 1 && up) || (p === 2 && downstream.length) || (p === 1 && !up && downstream.length);
      ports.push(`<div class="port sfp ${used ? ss : ''}" title="SFP ${p}${used ? ' · Uplink' : ' · ว่าง'}"><i></i>SFP${p}</div>`);
    }
    html.push(`<div class="switch"><div class="sw-h"><span>Switch ${esc(s.switch_stk)} · ${ipv(s.ip)}</span>${stBadge(ss)}</div>
      <div class="ports">${ports.join('')}</div>
      <div class="note">Surge ${esc(s.surge_stk) || '—'} · PSU ${esc(s.psu_sn) || '—'}</div></div>`);
  }
  if (!sws.length) html.push('<div class="note">ไม่มี Switch ในตู้นี้ในทะเบียน</div>');
  for (const n of nvrs) {
    const used = state.site.cameras.filter((c) => c.nvr_code === n.nvr_code).length;
    html.push(`<div class="nvr">NVR ${esc(n.nvr_code)} · ${ipv(n.ip)} · ใช้ ${used}/${n.channels} ช่อง ${stBadge(state.status.nvr[n.nvr_code] || 'unk')}</div>`);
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
  if (state.pick && ev.button === 0) { down = { x: ev.clientX, y: ev.clientY, hit: null, pick: true }; return; }
  if (state.edit && state.routing && ev.shiftKey && ev.button === 0) {
    const c = state.site.cameras.find((x) => x.camera_name === state.routing);
    pick(ev);
    const p = new THREE.Vector3();
    if (c && ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -floorY(c.floor)), p)) {
      const pts = parseCablePath(c.cable_path);
      if (pts.length >= 50) { log('เส้นทางสายมีได้ไม่เกิน 50 จุด', 'warn'); return; }
      const q = toPlan(c.floor, p);
      pts.push({ x: round1(q.x), y: round1(q.y) });
      c.cable_path = pts.map((w) => `${w.x},${w.y}`).join(';');
      markDirty();
      rebuildCables();
      renderPanel();
    }
    return;
  }
  const hit = pick(ev);
  down = { x: ev.clientX, y: ev.clientY, hit };
  if (state.edit && hit && ev.button === 0 && !['point', 'zone'].includes(hit.object.userData.kind)) {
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
  const hz = hit?.object.userData.kind === 'zone' ? hit.object.userData.id
    : hit?.object.userData.kind === 'point' ? (() => { const pt = state.assetPoints.find((x) => x.key === hit.object.userData.id); const c = pt && zoneCode(pt); return c ? `${pt.floor}|${c}` : null; })() : null;
  if (hz !== state.hoverZone) { state.hoverZone = hz; highlightZone(); }
  if (hit) {
    const { kind, id } = hit.object.userData;
    const rect = stage.getBoundingClientRect();
    let text = id;
    if (kind === 'camera') { const c = state.site.cameras.find((x) => x.camera_name === id); text = `${id} · ${ipText(c?.ip) || '—'}`; }
    else if (kind === 'zone') { const z = zones.get(id); const st = z && zoneStats(z); text = z ? `โซน ${z.code} · ${z.points.length} จุด · ${st.items.length} ชิ้น${st.down ? ` · ดับ ${st.down}` : ''}` : id; }
    else if (kind === 'point') { const pt = state.assetPoints.find((x) => x.key === id); text = `จุด ${pt?.pointCode || ''} · ${pt?.items.map((i) => i.assetTag).slice(0, 4).join(', ')}${pt?.items.length > 4 ? ' …' : ''}`; }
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
      markDirty();
      rebuildCables();
      log(`ย้าย ${dragging.id} ไปที่ x=${dragging.dev.x_m} m, y=${dragging.dev.y_m} m`, 'warn');
    }
    const d = dragging; dragging = null;
    select(d.kind, d.id);
    return;
  }
  if (!down) return;
  const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5;
  if (down.pick && state.pick) {
    // คลิก (ไม่ใช่ลากหมุนมุมมอง) บนพื้นชั้นที่เลือก = ตำแหน่งใหม่
    if (!moved) {
      pick(ev);
      const p = new THREE.Vector3();
      const f = floorOf(state.pick.floor);
      if (f && ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -floorY(f.floor)), p)) {
        const q = { x: p.x + f.width_m / 2, y: p.z + f.depth_m / 2 };
        if (q.x >= 0 && q.y >= 0 && q.x <= f.width_m && q.y <= f.depth_m) { const done = state.pick.done; endPick(); done(round1(q.x), round1(q.y)); }
        else log('คลิกให้อยู่ในขอบเขตผังของชั้นนี้', 'warn');
      }
    }
    down = null;
    return;
  }
  if (!moved && ev.button === 0 && down.hit?.object.userData.kind === 'change') {
    const id = down.hit.object.userData.id;
    down = null;
    return openChange(id);
  }
  if (!moved && ev.button === 0) {
    if (down.hit) select(down.hit.object.userData.kind, down.hit.object.userData.id);
  }
  down = null;
});

function stopRouting() {
  if (!state.routing) return;
  state.routing = null;
  $('chkEdit').dispatchEvent(new Event('change'));
  rebuildCables();
}

// ------------------------------------------------------------------ มุมมอง: EXPLODE / TOP 2D / ISO 3D / สาย
function renderViewTools() {
  const box = $('viewTools');
  if (!box) return;
  const cableTxt = { all: 'สาย: ทั้งหมด', selected: 'สาย: ที่เลือก', none: 'สาย: ซ่อน' }[state.cableMode];
  box.innerHTML = `<button data-v="blueprint" class="${state.blueprint ? 'active' : ''}" title="ผังแบบพิมพ์เขียว">BLUEPRINT</button>`
    + `<button data-v="explode" class="${state.explode ? 'active' : ''}" title="กางชั้นให้ห่างกัน">EXPLODE</button>`
    + `<button data-v="iso" class="${state.view === 'iso' ? 'active' : ''}" title="มุมมอง 3 มิติ หมุนได้">ISO 3D</button>`
    + `<button data-v="top" class="${state.view === 'top' ? 'active' : ''}" title="มองจากด้านบนเหมือนผัง 2 มิติ">TOP 2D</button>`
    + `<button data-v="cable" title="แสดงสาย LAN ทั้งหมด / เฉพาะอุปกรณ์ที่เลือก / ซ่อน">${cableTxt}</button>`
    + (state.assetPoints.length ? `<button data-v="assets" class="${state.showAssets ? 'active' : ''}" title="แสดงจุดติดตั้งครุภัณฑ์จากทะเบียน">ครุภัณฑ์ ${state.assetPoints.reduce((a, p) => a + p.items.length, 0)}</button>` : '')
    + (Object.keys(state.walls || {}).length ? `<button data-v="walls" class="${state.showWalls ? 'active' : ''}" title="ผนังห้องจากผังต้นฉบับ (แบ่งห้องเป็นสัดส่วน)">ผนังห้อง</button>` : '')
    + (state.assetPoints.length && state.showAssets && zones.size ? `<button data-v="zones" class="${state.showZones ? 'active' : ''}" title="ระบายสีพื้นที่ตามโซน (แดง: มีเครื่องดับ · เขียว: ออนไลน์)">โซน ${zones.size}</button>` : '')
    + (state.assetPoints.length && state.showAssets ? `<button data-v="detail" title="อัตโนมัติ: ดูทุกชั้นแสดงจุดละหนึ่งหมุด เลือกชั้นเดียวแสดงทุกชิ้น">${{ auto: 'แสดง: อัตโนมัติ', simple: 'แสดง: จุดละหมุด', full: 'แสดง: ทุกชิ้น' }[state.detail]}</button>` : '');
}
function viewCenter() {
  const f = state.floorFilter;
  const span = Math.max(30, ...state.site.floors.map((x) => Math.max(x.width_m, x.depth_m)));
  return f === 'all' ? [new THREE.Vector3(0, floorY(state.site.floors.at(-1).floor) / 2, 0), (state.explode ? 140 : 95) * span / 60]
    : [new THREE.Vector3(0, floorY(f), 0), Math.max(28, span * 0.95)];
}
function setViewMode(v) {
  if (v === 'explode') {
    state.explode = !state.explode;
    buildScene();
    const [t, d] = viewCenter();
    flyTo(t, d);
  } else if (v === 'blueprint') {
    state.blueprint = !state.blueprint;
    renderer?.setClearColor(sceneBg());
    scene.fog.color.setHex(sceneBg());
    buildScene();
  } else if (v === 'assets') {
    state.showAssets = !state.showAssets;
    if (state.selected?.kind === 'point') closePanel();
    buildScene();
    renderList();
    renderAssetLegend();
  } else if (v === 'walls') {
    state.showWalls = !state.showWalls;
    buildScene();
  } else if (v === 'zones') {
    state.showZones = !state.showZones;
    if (state.selected?.kind === 'zone') closePanel();
    buildScene();
  } else if (v === 'detail') {
    state.detail = { auto: 'simple', simple: 'full', full: 'auto' }[state.detail];
    buildScene();
  } else if (v === 'cable') {
    state.cableMode = { all: 'selected', selected: 'none', none: 'all' }[state.cableMode];
    applyFloorFilter();
  } else {
    state.view = v;
    controls.enableRotate = v !== 'top';
    const [t, d] = viewCenter();
    flyTo(t, d, v === 'iso' ? new THREE.Vector3(0.55, 0.6, 0.7) : null);
  }
  renderViewTools();
}
$('viewTools')?.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) setViewMode(b.dataset.v); });

// กล้องบินไปยังจุด
let flight = null;
function flyTo(target, dist, forceDir = null) {
  let dir = forceDir ? forceDir.clone().normalize() : camera.position.clone().sub(controls.target).normalize();
  if (state.view === 'top') { dir = new THREE.Vector3(0, 1, 0.001).normalize(); dist *= 1.25; }
  else if (dir.y < 0.35 || dir.y > 0.98) { dir.y = 0.6; dir.normalize(); if (!Number.isFinite(dir.x) || Math.hypot(dir.x, dir.z) < 0.05) dir = new THREE.Vector3(0.55, 0.6, 0.7).normalize(); }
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
  for (const b of beaconObjs) b.scale.setScalar(1 + blink * 0.6);
  if (!renderer || $('siteView').hidden) return;
  // ป้ายเลขจุดบนผัง: แสดงเฉพาะจุดที่เลือก (แสดงทุกจุดแล้วซ้อนกันเป็นก้อน อ่านไม่ออก) เลขจุดดูได้ในรายการด้านซ้าย
  if (zoneObjs && Object.keys(zoneObjs).length) animateZones();
  if (pointLabels.length) {
    const sel = state.selected?.kind === 'point' ? state.selected.id : null;
    for (const l of pointLabels) l.visible = l.userData.pointKey === sel;
  }
  controls.update();
  renderer.render(scene, camera);
}


// ------------------------------------------------------------------ นำเข้าผลอ่านผังจาก Gemini (E2 → E3)
function openDetectDialog() {
  const floors = state.site.floors.map((f) => `<option value="${f.floor}" ${state.floorFilter === f.floor ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  showDialog(`<h2>นำเข้าผลอ่านผัง (JSON จาก Gemini)</h2>
    <p class="note">ไฟล์ตาม resources/floorplan-detection.schema.json · ระบบแปลง box_2d เป็นพิกัด แล้วจับคู่กับทะเบียนด้วย point_no</p>
    <p><label>ชั้นของผังนี้ <select id="detFloor">${floors}</select></label></p>
    <p><input type="file" id="detFile" accept=".json,application/json"></p>
    <p class="note">ผลจะยังไม่ถูกบันทึกจนกว่าจะกด "บันทึก" จุดที่ยังไม่ลงทะเบียนจะถูกบันทึกเป็นกล้องที่ยังไม่มี IP ให้เติมใน Excel ภายหลัง</p>`, [['ok', 'นำเข้า']]);
  onDialogClose(async (v) => {
    if (v !== 'ok') return;
    const file = $('detFile')?.files?.[0];
    if (!file) return;
    try { applyDetection(Number($('detFloor').value), JSON.parse(await file.text())); }
    catch (e) { log(`อ่านไฟล์ JSON ไม่ได้: ${e.message}`, 'bad'); }
  });
}

function applyDetection(floor, json) {
  const f = floorOf(floor);
  if (!f) return log(`ไซต์นี้ไม่มีชั้น ${floor}`, 'bad');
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
  markDirty('detection');
  buildScene();
  setFloor(floor);
  log(`นำเข้าผลอ่านผัง ${f.name}: ย้ายตำแหน่ง ${moved} จุด, จุดใหม่ที่ยังไม่ลงทะเบียน ${added} จุด, ตู้ ${racksMoved} ตู้ — วงแหวนเหลือง = รอตรวจทาน`, 'warn');
  showDialog(`<h2>นำเข้าผลอ่านผังแล้ว (${esc(f.name)})</h2>
    <ul><li>กล้องที่จับคู่ได้และตำแหน่งเปลี่ยน: ${moved} จุด</li><li>จุดใหม่ที่ยังไม่มีในทะเบียน (สีม่วง): ${added} จุด</li><li>ตู้ Rack ที่จับคู่ได้: ${racksMoved} ตู้</li></ul>
    <p class="note">ขั้น E3: เปิดโหมดแก้ไข ลากจุดที่เพี้ยนให้ตรง แล้วกด "ยืนยันตำแหน่ง" ในแผงกล้อง หรือยืนยันทั้งหมดด้านล่าง</p>`,
  [['confirmAll', 'ยืนยันทั้งหมด']]);
  onDialogClose((v) => {
    if (v === 'confirmAll') {
      const n = [...state.review].filter((x) => !state.site.cameras.find((c) => c.camera_name === x)?._unregistered).length;
      for (const c of state.site.cameras) if (!c._unregistered) state.review.delete(c.camera_name);
      log(`ยืนยันตำแหน่งจากผลอ่านผัง ${n} จุด (จุดที่ยังไม่ลงทะเบียนต้องเพิ่มใน Excel ก่อน)`, 'ok');
      refreshColors();
    }
  });
}


// ------------------------------------------------------------------ Excel (อ่าน/เขียนบนเซิร์ฟเวอร์ ไฟล์ต้นฉบับเก็บในถัง)
function showList(title, items, more = '') {
  return `<h2>${esc(title)}</h2>${items.length ? `<ul>${items.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}${more}`;
}

async function importExcel(file) {
  if (state.dirty && !confirm('มีการแก้ไขที่ยังไม่บันทึก ถ้านำเข้า Excel การแก้ไขนั้นจะหายไป ทำต่อไหม')) return;
  const fd = new FormData();
  fd.append('file', file);
  const btn = $('btnImport');
  btn.disabled = true;
  try {
    const r = await api(`/sites/${state.siteId}/register/import`, { method: 'POST', form: fd });
    log(`IMPORT EXCEL ${file.name}: เวอร์ชัน ${r.version} · กล้อง ${r.counts.cameras} ตัว, Rack ${r.counts.racks} ตู้, Switch ${r.counts.switches} ตัว`, 'ok');
    await openSite(state.siteId, { keepView: true });
    if (r.warnings?.length) showDialog(showList(`นำเข้าแล้ว (เวอร์ชัน ${r.version}) มีคำเตือน ${r.warnings.length} รายการ`, r.warnings));
  } catch (e) {
    const d = e.data || {};
    if (d.errors) {
      showDialog(showList(`นำเข้าไม่ได้ — พบข้อผิดพลาด ${d.errors.length} รายการ`, d.errors,
        d.warnings?.length ? `<h3>คำเตือน</h3><ul>${d.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''));
      log(`IMPORT EXCEL ${file.name}: ไม่ผ่าน ${d.errors.length} ข้อ`, 'bad');
    } else log(`IMPORT EXCEL ไม่สำเร็จ: ${e.message}`, 'bad');
  } finally {
    btn.disabled = false;
  }
}

function download(url) {
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
}
function exportExcel(version) {
  if (state.dirty && !version) log('EXPORT EXCEL ส่งออกเวอร์ชันที่บันทึกแล้ว การแก้ไขที่ยังไม่บันทึกจะไม่อยู่ในไฟล์ — กด "บันทึก" ก่อน', 'warn');
  download(`api/sites/${state.siteId}/register/export${version ? `?version=${version}` : ''}`);
  log(`EXPORT EXCEL: ทะเบียนเวอร์ชัน ${version || state.version}`, 'ok');
}

// ------------------------------------------------------------------ บันทึกการแก้ไข (ขั้นที่ 6)
async function saveRegister() {
  const btn = $('btnSave');
  btn.disabled = true;
  try {
    const r = await api(`/sites/${state.siteId}/register`, {
      method: 'PUT', body: { base_version: state.version, register: state.site, source: state.saveSource },
    });
    state.version = r.version;
    state.dirty = false;
    state.saveSource = 'edit';
    btn.hidden = true;
    for (const c of state.site.cameras) delete c._unregistered;
    refreshColors();
    updateTitle();
    log(`บันทึกทะเบียนแล้ว เวอร์ชัน ${r.version}`, 'ok');
    if (r.warnings?.length) showDialog(showList(`บันทึกแล้ว มีคำเตือน ${r.warnings.length} รายการ`, r.warnings));
  } catch (e) {
    if (e.status === 409) {
      showDialog(`<h2>มีคนบันทึกไปก่อน</h2><p>${esc(e.message)}</p><p class="note">กด "โหลดใหม่" เพื่อดึงเวอร์ชันล่าสุด (การแก้ไขในหน้านี้จะหายไป) หรือปิดหน้าต่างนี้แล้ว EXPORT ไว้ก่อน</p>`, [['reload', 'โหลดใหม่']]);
      onDialogClose((v) => { if (v === 'reload') { state.dirty = false; openSite(state.siteId); } });
    } else if (e.data?.errors) {
      showDialog(showList(`บันทึกไม่ได้ — พบข้อผิดพลาด ${e.data.errors.length} รายการ`, e.data.errors));
    } else log(`บันทึกไม่สำเร็จ: ${e.message}`, 'bad');
  } finally {
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------ ผังรายชั้น (ขั้นที่ 2) → ถังเก็บข้อมูล
function openPlansDialog() {
  const rows = state.site.floors.map((f) => {
    const p = state.plans[f.floor];
    return `<tr><td><b>F${f.floor}</b><div class="note">${esc(f.name)} · ${f.width_m}×${f.depth_m} m</div></td>
      <td>${p ? `${esc(p.original_name)}<div class="note">${fmtSize(p.size_bytes)} · ${fmtDate(p.uploaded_at)}</div>` : '<span class="note">ยังไม่มีผัง</span>'}</td>
      <td><input type="file" accept=".svg,.png,.jpg,.jpeg,.webp" data-floor="${f.floor}"></td></tr>`;
  }).join('');
  showDialog(`<h2>ผังรายชั้น · ${esc(state.meta.code)}</h2>
    <p class="note">ไฟล์ SVG, PNG, JPG หรือ WEBP ครอปกรอบชื่อแบบ (title block) ออกก่อน ผังจะถูกยืดให้เต็มขนาด width_m × depth_m ของชั้น
      (แก้ขนาดได้ในชีต Floors ของ Excel) ไฟล์เก็บที่ <code>${esc(state.meta.province_name)}/${esc(state.meta.code)}/plans/F&lt;ชั้น&gt;/</code> ในถังเก็บข้อมูล อัปโหลดใหม่ได้ ของเดิมยังเก็บไว้เป็นประวัติ</p>
    <div class="scroll"><table class="grid"><tr><th>ชั้น</th><th>ผังปัจจุบัน</th><th>เลือกไฟล์ใหม่</th></tr>${rows}</table></div>
    <div id="planMsg"></div>`, [['upload', 'อัปโหลดที่เลือก']]);
  onDialogClose(async (v) => {
    if (v !== 'upload') return;
    const inputs = [...document.querySelectorAll('#dialogBody input[type=file]')].filter((i) => i.files[0]);
    if (!inputs.length) return;
    let ok = 0;
    for (const inp of inputs) {
      const floor = Number(inp.dataset.floor), file = inp.files[0];
      const fd = new FormData();
      fd.append('file', file);
      try {
        await api(`/sites/${state.siteId}/plans/${floor}`, { method: 'POST', form: fd });
        log(`อัปโหลดผัง F${floor}: ${file.name} (${fmtSize(file.size)})`, 'ok');
        ok++;
      } catch (e) { log(`อัปโหลดผัง F${floor} ไม่สำเร็จ: ${e.message}`, 'bad'); }
    }
    if (ok) await reloadPlans();
  });
}
async function reloadPlans() {
  const d = await api(`/sites/${state.siteId}`);
  state.plans = Object.fromEntries(d.plans.map((p) => [p.floor, p]));
  buildScene();
}

// ------------------------------------------------------------------ dialog
let dialogCloseFn = null;
function showDialog(html, buttons = []) {
  $('dialogBody').innerHTML = html;
  $('dialogMenu').innerHTML = buttons.map(([v, t]) => `<button value="${v}" class="primary">${esc(t)}</button>`).join('') + '<button value="close" formnovalidate>ปิด</button>';
  $('dialog').returnValue = '';
  dialogCloseFn = null;
  // ปิดกล่องเดิมเพื่อเปิดใหม่: เหตุการณ์ close ที่ตามมาต้องไม่ไปเรียกตัวจัดการของกล่องใหม่
  if ($('dialog').open) { $('dialog').dataset.reopen = '1'; $('dialog').close(); }
  $('dialog').showModal();
}
function onDialogClose(fn) { dialogCloseFn = fn; }
// ลิงก์ไปหน้าอื่นในกล่องข้อความ: ปิดกล่องก่อนเปลี่ยนหน้า
$('dialogBody').addEventListener('click', (e) => { if (e.target.closest('a[href^="#/"]')) $('dialog').close(); });
$('dialog').addEventListener('close', () => {
  if ($('dialog').dataset.reopen) { delete $('dialog').dataset.reopen; return; }
  const fn = dialogCloseFn;
  dialogCloseFn = null;
  if (fn) fn($('dialog').returnValue);
});

// ------------------------------------------------------------------ ตั้งค่าไซต์ / Gateway (ขั้นที่ 7)
function openSettings() {
  const m = state.meta;
  showDialog(`<h2>ตั้งค่าไซต์ ${esc(m.code)}</h2>
    <div class="form">
      <label>ชื่อไซต์ <input type="text" id="setName" value="${esc(m.name)}" maxlength="200"></label>
      <label>ที่อยู่ <input type="text" id="setAddr" value="${esc(m.address)}" maxlength="500"></label>
      <label>URL ของ Gateway ในไซต์ (เว้นว่าง = โหมดจำลอง)
        <input type="url" id="setGw" placeholder="http://10.20.0.5:8080" value="${esc(m.gateway_url)}"></label>
      <label>Token ของ Gateway
        <input type="password" id="setTok" autocomplete="off" placeholder="${m.has_gateway_token ? 'ตั้งไว้แล้ว — เว้นว่างเพื่อใช้ค่าเดิม' : 'ไม่บังคับ'}"></label>
      <p class="note">เซิร์ฟเวอร์เป็นผู้เรียก Gateway เอง เบราว์เซอร์ไม่เห็น Token และไม่ต้องเข้าถึงเครือข่ายกล้องโดยตรง รหัสผ่านกล้องเก็บไว้ที่ Gateway เท่านั้น
        ภาพสด (stream_url) เปิดจากเบราว์เซอร์โดยตรง ต้นทางของสตรีมต้องอยู่ใน STREAM_ORIGINS ของเซิร์ฟเวอร์</p>
      ${can('admin') ? `<div class="agentbox"><b>Gateway แบบเชื่อมออก (แนะนำ)</b>
        <p class="note">ติดตั้งโปรแกรม <code>gateway.mjs</code> บนเครื่องในเครือข่ายสำนักงาน แล้วใส่ Token ในไฟล์ gateway.env
          Gateway จะเชื่อมออกมาหาระบบเอง ไม่ต้องเปิดพอร์ตหรือทำ VPN (เว้น URL ด้านบนว่างไว้)</p>
        <div id="agentState" class="note">${agentStateText(m)}</div>
        <div class="row"><button type="button" id="agentNew">${m.agent_configured ? 'สร้าง Token ใหม่' : 'สร้าง Token Gateway'}</button>
          ${m.agent_configured ? '<button type="button" id="agentRevoke" class="danger">ยกเลิก Token</button>' : ''}</div>
        <div id="agentToken"></div></div>` : ''}
      <label class="toggle"><input type="checkbox" id="setArchive"> เก็บไซต์นี้เข้าคลัง (ซ่อนจากรายการ ข้อมูลและไฟล์ยังอยู่)</label>
      ${isSuperAdmin() ? `<div class="dangerzone"><b>ลบไซต์ถาวร</b>
        <p class="note">ลบทะเบียนกล้องทุกเวอร์ชัน ผังทุกชั้น ประวัติดับ บันทึกซ่อม และไฟล์ของไซต์ในถังเก็บข้อมูล ย้อนกลับไม่ได้
          (ครุภัณฑ์ในทะเบียนครุภัณฑ์ไม่ถูกลบ) พิมพ์รหัสไซต์ <b>${esc(m.code)}</b> เพื่อยืนยัน แล้วกด "ลบไซต์ถาวร"</p>
        <input type="text" id="delConfirm" autocomplete="off" placeholder="${esc(m.code)}"></div>` : ''}
    </div>`, isSuperAdmin() ? [['save', 'บันทึก'], ['delete', 'ลบไซต์ถาวร']] : [['save', 'บันทึก']]);
  if (isSuperAdmin()) $('dialogMenu').querySelector('[value=delete]').className = 'danger';
  $('agentNew')?.addEventListener('click', async () => {
    if (m.agent_configured && !confirm('สร้าง Token ใหม่? Token เดิมจะใช้ไม่ได้ทันที')) return;
    try {
      const r = await api(`/sites/${m.id}/agent-token`, { method: 'POST' });
      m.agent_configured = true; m.gateway_configured = true; m.agent_seen_at = null;
      $('agentToken').innerHTML = `<p class="note"><b>คัดลอกบรรทัดนี้ไปไว้ในไฟล์ gateway.env</b> (แสดงครั้งเดียว ปิดหน้าต่างแล้วดูอีกไม่ได้)</p>
        <textarea readonly rows="3" class="tokenbox">SERVER_URL=${esc(location.origin)}
AGENT_TOKEN=${esc(r.token)}</textarea>`;
      $('agentToken').querySelector('textarea').select();
      $('agentState').textContent = agentStateText(m);
      updateMode();
    } catch (e) { alert(`สร้าง Token ไม่สำเร็จ: ${e.message}`); }
  });
  $('agentRevoke')?.addEventListener('click', async () => {
    if (!confirm('ยกเลิก Token? Gateway ของไซต์นี้จะเชื่อมต่อไม่ได้จนกว่าจะสร้างใหม่')) return;
    try {
      await api(`/sites/${m.id}/agent-token`, { method: 'DELETE' });
      m.agent_configured = false; m.gateway_configured = !!m.gateway_url;
      $('agentState').textContent = agentStateText(m); $('agentRevoke').remove(); $('agentToken').textContent = '';
      updateMode();
    } catch (e) { alert(`ยกเลิกไม่สำเร็จ: ${e.message}`); }
  });
  onDialogClose(async (v) => {
    if (v === 'delete') return deleteSite(m, $('delConfirm').value.trim());
    if (v !== 'save') return;
    const body = { name: $('setName').value, address: $('setAddr').value, gateway_url: $('setGw').value.trim() };
    if ($('setTok').value) body.gateway_token = $('setTok').value;
    if ($('setArchive').checked) {
      if (!confirm(`เก็บไซต์ ${m.code} เข้าคลัง?`)) return;
      body.archived = true;
    }
    try {
      await api(`/sites/${state.siteId}`, { method: 'PATCH', body });
      if (body.archived) { log(`เก็บไซต์ ${m.code} เข้าคลังแล้ว`, 'ok'); state.dirty = false; location.hash = `#/province/${m.province_id}`; return; }
      const d = await api(`/sites/${state.siteId}`);
      state.meta = d.site;
      updateMode(); updateTitle();
      log(body.gateway_url ? `ตั้ง Gateway ของไซต์: ${body.gateway_url}` : 'ไซต์นี้ใช้โหมดจำลอง', 'ok');
    } catch (e) { log(`บันทึกการตั้งค่าไม่สำเร็จ: ${e.message}`, 'bad'); }
  });
}
async function deleteSite(m, confirmCode) {
  if (confirmCode !== m.code) { alert(`พิมพ์รหัสไซต์ ${m.code} ให้ตรงก่อน`); return; }
  if (!confirm(`ลบไซต์ ${m.code} (${m.name}) ถาวร? ย้อนกลับไม่ได้`)) return;
  try {
    const r = await api(`/sites/${m.id}`, { method: 'DELETE', body: { confirm: confirmCode } });
    state.dirty = false;
    alert(`ลบไซต์ ${r.code} แล้ว · ลบไฟล์ ${r.files_deleted} ไฟล์${r.files_failed ? ` (ลบไม่สำเร็จ ${r.files_failed})` : ''}`);
    location.hash = '#/cctv';
  } catch (e) { alert(`ลบไม่สำเร็จ: ${e.message}`); }
}

/** กล่องยืนยันลบไซต์ถาวร: ต้องพิมพ์รหัสไซต์ให้ตรงปุ่มลบจึงกดได้ */
function openDeleteSite(x, done) {
  showDialog(`<h2>ลบไซต์ ${esc(x.code)} ถาวร</h2>
    <div class="dangerzone"><b>${esc(x.name || '')}${x.province_name ? ` · ${esc(x.province_name)}` : ''}</b>
      <p class="note">ลบทะเบียนกล้องทุกเวอร์ชัน ผังทุกชั้น ประวัติดับ บันทึกซ่อม และไฟล์ของไซต์ในถังเก็บข้อมูล ย้อนกลับไม่ได้
        · ครุภัณฑ์ในทะเบียนครุภัณฑ์ไม่ถูกลบ · บันทึกใน Audit Log</p>
      <label>พิมพ์รหัสไซต์ <b>${esc(x.code)}</b> เพื่อยืนยัน <input type="text" id="delCode" autocomplete="off" spellcheck="false"></label></div>`,
  [['delete', 'ลบไซต์ถาวร']]);
  const btn = $('dialogMenu').querySelector('[value=delete]');
  btn.className = 'danger';
  btn.disabled = true;
  $('delCode').addEventListener('input', (e) => { btn.disabled = e.target.value.trim() !== x.code; });
  $('delCode').focus();
  onDialogClose(async (v) => {
    if (v !== 'delete') return;
    try {
      const r = await api(`/sites/${x.id}`, { method: 'DELETE', body: { confirm: x.code } });
      alert(`ลบไซต์ ${r.code} แล้ว · ลบไฟล์ ${r.files_deleted} ไฟล์${r.files_failed ? ` (ลบไม่สำเร็จ ${r.files_failed})` : ''}`);
      done?.();
    } catch (e) { alert(`ลบไม่สำเร็จ: ${e.message}`); }
  });
}

// ไซต์ในคลัง: กู้คืน หรือลบถาวร
async function openArchived() {
  let list = [];
  try { list = await api('/sites-archived'); } catch (e) { return alert(e.message); }
  showDialog(`<h2>ไซต์ในคลัง</h2>
    ${list.length ? `<table class="grid"><tr><th>รหัส</th><th>ชื่อ</th><th>จังหวัด</th><th></th></tr>${list.map((x) => `<tr><td class="mono">${esc(x.code)}</td><td>${esc(x.name)}</td>
      <td>${esc(x.province_name)}</td><td><button type="button" data-restore="${x.id}">กู้คืน</button> <button type="button" class="danger" data-del="${x.id}">ลบถาวร</button></td></tr>`).join('')}</table>`
    : '<div class="note">ไม่มีไซต์ในคลัง</div>'}`);
  $('dialogBody').querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/sites/${b.dataset.restore}/restore`, { method: 'POST' }); $('dialog').close(); showPicker(state.provinceId); } catch (e) { alert(e.message); }
  }));
  $('dialogBody').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const x = list.find((y) => String(y.id) === b.dataset.del);
    openDeleteSite(x, openArchived);
  }));
}

function agentStateText(m) {
  if (!m.agent_configured) return 'ยังไม่ได้สร้าง Token';
  if (!m.agent_seen_at) return 'สร้าง Token แล้ว · ยังไม่เคยเชื่อมต่อ';
  const ago = Math.round((Date.now() - new Date(m.agent_seen_at)) / 1000);
  const when = ago < 90 ? `${ago} วินาทีที่แล้ว` : ago < 5400 ? `${Math.round(ago / 60)} นาทีที่แล้ว` : new Date(m.agent_seen_at).toLocaleString('th-TH');
  const i = m.agent_info || {};
  return `${ago < 120 ? '● ออนไลน์' : '○ ขาดการติดต่อ'} · ติดต่อล่าสุด ${when}${i.host ? ` · เครื่อง ${i.host}` : ''}${i.version ? ` · v${i.version}` : ''}`;
}
function updateMode() {
  const b = $('modeBadge');
  const live = state.meta?.gateway_configured;
  b.textContent = live ? (state.meta.agent_configured && !state.meta.gateway_url ? 'Gateway (agent)' : 'Gateway') : 'โหมดจำลอง';
  b.className = 'mode' + (live ? ' live' : '');
  b.title = live ? 'RE-PING และคำสั่งกล้องส่งผ่าน Gateway ของไซต์' : 'ยังไม่ได้ตั้ง Gateway ผลเป็นการจำลอง';
}
function updateTitle() {
  const m = state.meta;
  $('siteTitle').textContent = `${m.code} · ${m.name}`;
  $('siteName').textContent = `${m.province_name} · ${state.site.floors.length} ชั้น · ทะเบียนเวอร์ชัน ${state.version}`;
  document.title = `${m.code} · ผังอาคาร 3 มิติ`;
}

// ------------------------------------------------------------------ ประวัติ (เวอร์ชันทะเบียน + บันทึกการใช้งาน)
const SOURCE_TH = { create: 'สร้างไซต์', import: 'IMPORT EXCEL', edit: 'แก้บนผัง', restore: 'กู้คืน', detection: 'ผลอ่านผัง' };
async function openHistory(tab = 'versions') {
  showDialog(`<h2>ประวัติ · ${esc(state.meta.code)}</h2>
    <div class="tabs"><button type="button" data-tab="versions">เวอร์ชันทะเบียน</button>${can('operator') ? '<button type="button" data-tab="audit">บันทึกการใช้งาน</button>' : ''}</div>
    <div class="scroll" id="histBody"><p class="note">กำลังโหลด…</p></div>`);
  document.querySelectorAll('#dialogBody [data-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
    b.onclick = () => openHistory(b.dataset.tab);
  });
  const box = $('histBody');
  try {
    if (tab === 'versions') {
      const rows = await api(`/sites/${state.siteId}/register/versions`);
      box.innerHTML = `<table class="grid"><tr><th>เวอร์ชัน</th><th>ที่มา</th><th>โดย</th><th>เมื่อ</th><th>กล้อง</th><th></th></tr>${rows.map((r) => `
        <tr><td>v${r.version}${r.version === state.version ? ' <span class="badge on">ใช้อยู่</span>' : ''}</td><td>${esc(SOURCE_TH[r.source] || r.source)}</td>
        <td>${esc(r.username || '—')}</td><td>${fmtDate(r.created_at)}</td><td>${r.cameras}</td>
        <td><button type="button" data-exp="${r.version}">Excel</button>
        ${can('admin') && r.version !== state.version ? `<button type="button" data-restore="${r.version}">กู้คืน</button>` : ''}</td></tr>`).join('')}</table>`;
      box.querySelectorAll('[data-exp]').forEach((b) => { b.onclick = () => exportExcel(Number(b.dataset.exp)); });
      box.querySelectorAll('[data-restore]').forEach((b) => {
        b.onclick = async () => {
          if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'กดอีกครั้งเพื่อยืนยัน'; return; }
          try {
            const r = await api(`/sites/${state.siteId}/register/restore`, { method: 'POST', body: { version: Number(b.dataset.restore) } });
            $('dialog').close();
            state.dirty = false;
            log(`กู้คืนทะเบียนจาก v${b.dataset.restore} เป็นเวอร์ชัน ${r.version}`, 'ok');
            await openSite(state.siteId, { keepView: true });
          } catch (e) { log(`กู้คืนไม่สำเร็จ: ${e.message}`, 'bad'); }
        };
      });
    } else {
      const rows = await api(`/sites/${state.siteId}/audit`);
      box.innerHTML = rows.length ? `<table class="grid"><tr><th>เมื่อ</th><th>ผู้ใช้</th><th>การกระทำ</th><th>รายละเอียด</th></tr>${rows.map((r) => `
        <tr><td>${fmtDate(r.at)}</td><td>${esc(r.username)}</td><td>${esc(r.action)}</td>
        <td>${esc(r.target)} ${r.detail && Object.keys(r.detail).length ? `<div class="note">${escIp(JSON.stringify(r.detail).slice(0, 300))}</div>` : ''}</td></tr>`).join('')}</table>`
        : '<p class="note">ยังไม่มีบันทึก</p>';
    }
  } catch (e) { box.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
}

// ------------------------------------------------------------------ ผู้ใช้ (ผู้ดูแลที่เห็นทุกจังหวัด)
async function openUsers() {
  let users = [];
  try { users = await api('/users'); } catch (e) { return log(e.message, 'bad'); }
  const provName = (ids) => (ids ? ids.map((id) => state.provinces.find((p) => p.id === id)?.name || id).join(', ') : 'ทุกจังหวัด');
  const provOpts = state.provinces.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  showDialog(`<h2>ผู้ใช้</h2>
    <div class="scroll"><table class="grid"><tr><th>ชื่อผู้ใช้</th><th>สิทธิ์</th><th>จังหวัด</th><th>MFA</th><th>ล็อกอินล่าสุด</th><th></th></tr>${users.map((u) => `
      <tr${u.disabled ? ' class="dim"' : ''}><td>${esc(u.username)}<div class="note">${esc(u.display_name)}${u.disabled ? ' · ปิดบัญชีแล้ว' : ''}</div></td>
      <td><select data-role-of="${u.id}">${Object.entries(ROLE_TH).map(([k, t]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
      <td class="note">${esc(provName(u.province_ids))}</td>
      <td>${u.mfa_enabled ? `<span class="badge on" title="รหัสสำรองเหลือ ${u.mfa_recovery_left} ชุด">เปิดแล้ว</span>`
        : u.mfa_required ? '<span class="badge warnb" title="ต้องตั้ง MFA ตอนล็อกอินครั้งถัดไป">ยังไม่ตั้ง</span>' : '<span class="note">–</span>'}</td>
      <td class="note">${u.last_login_at ? new Date(u.last_login_at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : 'ยังไม่เคย'}</td>
      <td>${u.id === state.me.id ? '<span class="note">คุณ</span>' : `<button type="button" data-toggle="${u.id}" data-dis="${u.disabled ? 1 : 0}">${u.disabled ? 'เปิดใช้' : 'ปิดบัญชี'}</button>`}
        <button type="button" data-reset="${u.id}">ตั้งรหัสใหม่</button>
        ${u.mfa_enabled && u.id !== state.me.id ? `<button type="button" data-mfa-reset="${u.id}" data-name="${esc(u.username)}" title="ใช้เมื่อผู้ใช้ทำโทรศัพท์หาย ผู้ใช้ต้องตั้ง MFA ใหม่ตอนล็อกอินครั้งถัดไป">รีเซ็ต MFA</button>` : ''}</td></tr>`).join('')}</table></div>
    <p class="note">ผู้ดูแลระบบต้องใช้ MFA (รหัส 6 หลักจากแอป Authenticator) ทุกครั้งที่เข้าระบบ · ทบทวนสิทธิ์รายไตรมาสได้ที่เมนู ควบคุมและตรวจสอบ</p>
    <h3>เพิ่มผู้ใช้</h3>
    <div class="form">
      <div class="row">
        <label>ชื่อผู้ใช้ <input type="text" id="nuName" autocomplete="off"></label>
        <label>ชื่อที่แสดง <input type="text" id="nuDisp"></label>
        <label>สิทธิ์ <select id="nuRole">${Object.entries(ROLE_TH).map(([k, t]) => `<option value="${k}" ${k === 'operator' ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      </div>
      <label>รหัสผ่านเริ่มต้น (อย่างน้อย 10 ตัว) <input type="password" id="nuPass" autocomplete="new-password"></label>
      <label>จังหวัดที่ดูแล (ไม่เลือก = ทุกจังหวัด กด Ctrl เพื่อเลือกหลายจังหวัด) <select id="nuProv" multiple size="5">${provOpts}</select></label>
      <div id="nuMsg"></div>
    </div>`, [['create', 'เพิ่มผู้ใช้']]);
  const body = $('dialogBody');
  body.querySelectorAll('[data-role-of]').forEach((s) => {
    s.onchange = () => api(`/users/${s.dataset.roleOf}`, { method: 'PATCH', body: { role: s.value } })
      .then(() => log('เปลี่ยนสิทธิ์แล้ว', 'ok')).catch((e) => log(e.message, 'bad'));
  });
  body.querySelectorAll('[data-toggle]').forEach((b) => {
    b.onclick = () => api(`/users/${b.dataset.toggle}`, { method: 'PATCH', body: { disabled: b.dataset.dis !== '1' } })
      .then(openUsers).catch((e) => log(e.message, 'bad'));
  });
  body.querySelectorAll('[data-reset]').forEach((b) => {
    b.onclick = () => {
      const pw = prompt('รหัสผ่านใหม่ (อย่างน้อย 10 ตัว) ผู้ใช้จะถูกออกจากระบบทุกเครื่อง');
      if (pw) api(`/users/${b.dataset.reset}`, { method: 'PATCH', body: { password: pw } }).then(() => log('ตั้งรหัสผ่านใหม่แล้ว', 'ok')).catch((e) => alert(e.message));
    };
  });
  body.querySelectorAll('[data-mfa-reset]').forEach((b) => {
    b.onclick = () => {
      if (!confirm(`รีเซ็ต MFA ของ ${b.dataset.name}? ผู้ใช้จะถูกออกจากระบบทุกเครื่อง และต้องสแกน QR ตั้งใหม่ตอนล็อกอินครั้งถัดไป`)) return;
      api(`/users/${b.dataset.mfaReset}`, { method: 'PATCH', body: { mfa_reset: true } }).then(() => { log('รีเซ็ต MFA แล้ว', 'ok'); openUsers(); }).catch((e) => alert(e.message));
    };
  });
  onDialogClose(async (v) => {
    if (v !== 'create') return;
    const prov = [...$('nuProv').selectedOptions].map((o) => Number(o.value));
    try {
      await api('/users', { method: 'POST', body: { username: $('nuName').value.trim(), display_name: $('nuDisp').value.trim(), role: $('nuRole').value, password: $('nuPass').value, province_ids: prov } });
      log(`เพิ่มผู้ใช้ ${$('nuName').value} แล้ว`, 'ok');
      openUsers();
    } catch (e) { alert(e.message); openUsers(); }
  });
}

// ------------------------------------------------------------------ ล็อกอิน
function show(view) {
  for (const id of ['loginView', 'pickView', 'siteView', 'assetView']) $(id).hidden = id !== view;
  if (view === 'siteView') resize();
}
// ล็อกอิน 3 สถานะ: ชื่อผู้ใช้+รหัสผ่าน → (ผู้ดูแล) รหัส 6 หลัก / ตั้ง MFA → (ตั้งครั้งแรก) แสดงรหัสสำรอง
const login = { ticket: null, stage: 'creds' };
function loginStage(stage, data = {}) {
  login.stage = stage;
  $('loginCreds').hidden = stage !== 'creds';
  $('mfaStep').hidden = !['verify', 'enroll'].includes(stage);
  $('mfaEnroll').hidden = stage !== 'enroll';
  $('mfaRecovery').hidden = stage !== 'recovery';
  $('mfaCancel').hidden = stage === 'creds' || stage === 'recovery';
  $('loginBtn').textContent = { creds: 'เข้าสู่ระบบ', verify: 'ยืนยันรหัส', enroll: 'ยืนยันและเปิดใช้ MFA', recovery: 'บันทึกรหัสสำรองแล้ว เข้าสู่ระบบ' }[stage];
  $('mfaHelp').hidden = stage !== 'verify';
  $('loginUser').required = $('loginPass').required = stage === 'creds';
  if (stage === 'enroll') { $('mfaQr').src = data.qr; $('mfaSecret').textContent = data.secret.replace(/(.{4})/g, '$1 ').trim(); }
  if (stage === 'recovery') $('mfaCodes').innerHTML = data.recovery.map((c) => `<li><code>${esc(c)}</code></li>`).join('');
  if (stage === 'verify' || stage === 'enroll') { $('mfaCode').value = ''; setTimeout(() => $('mfaCode').focus(), 0); }
  if (stage === 'creds') { login.ticket = null; $('mfaQr').removeAttribute('src'); }
}
function showLogin(msg) {
  state.me = null;
  show('loginView');
  loginStage('creds');
  $('loginErr').hidden = !msg;
  $('loginErr').textContent = msg || '';
  $('loginUser').focus();
}
$('mfaCancel').onclick = () => { loginStage('creds'); $('loginErr').hidden = true; $('loginPass').focus(); };
$('mfaCopy').onclick = () => {
  const t = [...$('mfaCodes').querySelectorAll('code')].map((c) => c.textContent).join('\n');
  navigator.clipboard?.writeText(t).then(() => { $('mfaCopy').textContent = 'คัดลอกแล้ว ✓'; }).catch(() => {});
};
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginErr').hidden = true;
  try {
    if (login.stage === 'recovery') { loginStage('creds'); await boot(); return; }
    if (login.stage === 'creds') {
      const r = await api('/auth/login', { method: 'POST', body: { username: $('loginUser').value, password: $('loginPass').value } });
      $('loginPass').value = '';
      if (r.mfa) { login.ticket = r.ticket; loginStage(r.mfa, r); return; }
    } else {
      const r = await api('/auth/mfa', { method: 'POST', body: { ticket: login.ticket, code: $('mfaCode').value } });
      if (r.recovery) { loginStage('recovery', r); return; }
      loginStage('creds');
    }
    await boot();
  } catch (err) {
    if (err.data?.restart || err.status === 429) loginStage('creds');
    $('loginErr').hidden = false;
    $('loginErr').textContent = err.message;
    if (login.stage !== 'creds') $('mfaCode').select();
  }
});
async function logout() {
  if (state.dirty && !confirm('มีการแก้ไขที่ยังไม่บันทึก ออกจากระบบเลยไหม')) return;
  state.dirty = false;
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  location.hash = '';
  showLogin();
}
function applyRoles() {
  document.querySelectorAll('[data-role]').forEach((el) => {
    el.hidden = el.dataset.role === 'superadmin' ? !isSuperAdmin() : !can(el.dataset.role);
  });
  const who = `${state.me.display_name || state.me.username} · ${ROLE_TH[state.me.role]}`;
  $('whoPick').textContent = who;
  $('whoSite').textContent = who;
  $('whoAsset').textContent = who;
  hints.setUser(state.me);
}

// ------------------------------------------------------------------ เลือกจังหวัด / ไซต์
async function showPicker(provinceId) {
  show('pickView');
  document.title = 'ผังอาคาร 3 มิติ · SATS · กรมธนารักษ์';
  state.provinceId = provinceId;
  state.provinces = await api('/provinces');
  renderProvinces();
  const sites = await api(`/sites${provinceId ? `?province=${provinceId}` : ''}`);
  const prov = state.provinces.find((p) => p.id === provinceId);
  $('sitesTitle').textContent = prov ? `${prov.name} · ${sites.length} ไซต์` : `ไซต์ทั้งหมด · ${sites.length} ไซต์`;
  const canDel = isSuperAdmin();
  $('siteCards').innerHTML = sites.length ? sites.map((s) => `
    <div class="cardwrap">
      <button class="card" data-site="${s.id}">
        <span class="code">${esc(s.code)}</span><span class="nm">${esc(s.name)}</span>
        <span class="meta">${esc(s.province_name)} · กล้อง ${s.camera_count} ตัว</span>
        <span class="meta">${s.gateway_configured ? '● Gateway' : '○ โหมดจำลอง'}</span>
      </button>
      ${canDel ? `<button type="button" class="card-del danger" data-del="${s.id}" title="ลบไซต์ ${esc(s.code)} ถาวร" aria-label="ลบไซต์ ${esc(s.code)} ถาวร">🗑</button>` : ''}
    </div>`).join('')
    : `<div class="empty">ยังไม่มีไซต์${prov ? `ใน${esc(prov.name)}` : ''}${can('admin') ? ' — กด "+ เพิ่มไซต์" เพื่อเริ่ม' : ''}</div>`;
  $('siteCards').querySelectorAll('[data-site]').forEach((b) => { b.onclick = () => { location.hash = `#/site/${b.dataset.site}`; }; });
  $('siteCards').querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = () => {
      const x = sites.find((y) => String(y.id) === b.dataset.del);
      openDeleteSite(x, () => showPicker(provinceId));
    };
  });
}
function renderProvinces() {
  const q = $('provSearch').value.trim();
  const onlyUsed = $('provOnlyUsed').checked;
  const list = state.provinces.filter((p) => (!onlyUsed || p.site_count > 0 || p.id === state.provinceId) && (!q || p.name.includes(q)));
  const total = state.provinces.reduce((a, p) => a + p.site_count, 0);
  $('provList').innerHTML = `<div class="prov ${state.provinceId ? '' : 'sel'}" data-prov=""><span>ทุกจังหวัด</span><span class="c">${total}</span></div>`
    + list.map((p) => `<div class="prov ${p.id === state.provinceId ? 'sel' : ''}" data-prov="${p.id}"><span>${esc(p.name)}</span><span class="c">${p.site_count}</span></div>`).join('');
}
$('provList').addEventListener('click', (e) => {
  const el = e.target.closest('[data-prov]');
  if (el) location.hash = el.dataset.prov ? `#/province/${el.dataset.prov}` : '#/cctv';
});
$('provSearch').addEventListener('input', renderProvinces);
$('provOnlyUsed').addEventListener('change', renderProvinces);

function openNewSite() {
  const opts = state.provinces.map((p) => `<option value="${p.id}" ${p.id === state.provinceId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  showDialog(`<h2>เพิ่มไซต์</h2>
    <div class="form">
      <label>จังหวัด <select id="nsProv">${opts}</select></label>
      <div class="row">
        <label>รหัสไซต์ (A–Z 0–9 - _) <input type="text" id="nsCode" placeholder="CMI-HQ" maxlength="40"></label>
        <label style="grid-column: span 2">ชื่อไซต์ <input type="text" id="nsName" placeholder="อาคารสำนักงาน ชั้น 1–4"></label>
      </div>
      <label>ที่อยู่ <input type="text" id="nsAddr"></label>
      <div class="row">
        <label>จำนวนชั้น <input type="number" id="nsFloors" value="1" min="1" max="200"></label>
        <label>กว้าง (m) <input type="number" id="nsW" value="60" min="1" step="0.1"></label>
        <label>ลึก (m) <input type="number" id="nsD" value="30" min="1" step="0.1"></label>
      </div>
      <label>URL ของ Gateway (เว้นว่างได้ ตั้งภายหลังที่ ⚙) <input type="url" id="nsGw" placeholder="http://10.20.0.5:8080"></label>
      <p class="note">ไฟล์ของไซต์เก็บในถังที่โฟลเดอร์ &lt;จังหวัด&gt;/&lt;รหัสไซต์&gt;/ หลังสร้างแล้ว อัปโหลดผังที่ปุ่ม "ผังรายชั้น" และ IMPORT EXCEL ทะเบียนอุปกรณ์</p>
    </div>`, [['create', 'สร้างไซต์']]);
  onDialogClose(async (v) => {
    if (v !== 'create') return;
    try {
      const s = await api('/sites', { method: 'POST', body: {
        province_id: Number($('nsProv').value), code: $('nsCode').value.trim(), name: $('nsName').value.trim(), address: $('nsAddr').value,
        floors: Number($('nsFloors').value), width_m: Number($('nsW').value), depth_m: Number($('nsD').value), gateway_url: $('nsGw').value.trim(),
      } });
      location.hash = `#/site/${s.id}`;
    } catch (e) { alert(e.message); }
  });
}

// ------------------------------------------------------------------ โหลดไซต์
async function openSite(id, { keepView = false } = {}) {
  const d = await api(`/sites/${id}`);
  state.siteId = id;
  state.meta = d.site;
  state.version = d.version;
  state.plans = Object.fromEntries(d.plans.map((p) => [p.floor, p]));
  show('siteView');
  if (!keepView) state.assetPoints = [];
  loadSite(d.register, keepView);
  fillZones(d.site);
  loadAssetPoints(id);
  state.changes = [];
  loadChanges(id);
  state.alerts = [];
  $('alertCount').textContent = '0';
  refreshAlerts();
  updateMode();
  updateTitle();
}
function loadSite(site, keepView = false) {
  const keepFloor = keepView ? state.floorFilter : 'all';
  state.site = site;
  state.status = { cam: {}, sw: {}, nvr: {}, asset: {} };
  state.rebooting.clear();
  state.review.clear();
  state.ptz = {};
  state.selected = null;
  state.lastPing = null;
  state.dirty = false;
  state.saveSource = 'edit';
  state.routing = null;
  state.floorFilter = site.floors.some((f) => f.floor === keepFloor) ? keepFloor : 'all';
  renderViewTools();
  $('btnSave').hidden = true;
  $('panel').hidden = true;
  $('lastPing').textContent = 'ยังไม่ได้ RE-PING';
  buildScene();
  renderFloorTabs();
  refreshColors();
  resize();
  setFloor(state.floorFilter);
}

// ------------------------------------------------------------------ คำขอเปลี่ยนแปลงจากหน้างาน → Central Admin อนุมัติ
const CHG_TH = { MOVE: 'ย้ายตำแหน่ง', REPLACE: 'เปลี่ยนเครื่อง', ADD: 'ติดตั้งเพิ่ม', REMOVE: 'ถอดออก' };
const CHG_ST = { PENDING: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', REJECTED: 'ไม่อนุมัติ', CANCELLED: 'ยกเลิก' };
const AFTER_TH = { IN_STOCK: 'เก็บเข้าคลัง', IN_MAINTENANCE: 'ส่งซ่อม', RETIRED: 'ปลดระวาง' };
const isCentral = () => isSuperAdmin();
let eqTypes = null;

async function loadChanges(id) {
  try {
    const r = await api(`/v1/change-requests?siteId=${id}&status=PENDING`);
    if (state.siteId !== id) return;
    state.changes = r.data;
  } catch { state.changes = []; }
  const b = $('chgCount');
  if (b) { b.textContent = state.changes.length; b.hidden = !state.changes.length; }
  buildScene();
}
function startPick(floor, done) {
  state.pick = { floor, done };
  if (state.floorFilter !== floor) setFloor(floor);
  let hint = $('pickHint');
  if (!hint) { hint = document.createElement('div'); hint.id = 'pickHint'; hint.className = 'pickhint'; $('stage').appendChild(hint); }
  hint.innerHTML = `📍 คลิกบนผังชั้น ${floor} เพื่อเลือกตำแหน่ง · ลากเพื่อหมุน/เลื่อนมุมมองได้ <button type="button">ยกเลิก (Esc)</button>`;
  hint.querySelector('button').onclick = () => { const d = state.pick?.cancel; endPick(); d?.(); };
  hint.hidden = false;
  canvasEl.style.cursor = 'crosshair';
}
function endPick() {
  state.pick = null;
  if ($('pickHint')) $('pickHint').hidden = true;
  canvasEl.style.cursor = '';
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.pick) { const d = state.pick.cancel; endPick(); d?.(); } });

/** ฟอร์มคำขอ: type = MOVE|REPLACE|ADD|REMOVE, item = ครุภัณฑ์ในจุด, d = ค่าที่กรอกค้างไว้ (กลับมาจากการเลือกตำแหน่ง) */
async function requestChange(type, item = null, d = {}) {
  if (type === 'ADD' && !eqTypes) { try { eqTypes = (await api('/v1/equipment-types')).data.filter((t) => t.isActive !== false); } catch { eqTypes = []; } }
  const floors = state.site.floors.map((f) => f.floor).sort((a, b) => a - b);
  const posFields = () => `<fieldset class="pos"><legend>ตำแหน่งใหม่บนผัง</legend>
      <div class="row3"><label>ชั้น <select id="cFloor">${floors.map((f) => `<option ${Number(d.posFloor) === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label>x (ม.) <input type="number" id="cX" step="0.1" min="0" value="${esc(d.posX ?? '')}"></label>
      <label>y (ม.) <input type="number" id="cY" step="0.1" min="0" value="${esc(d.posY ?? '')}"></label></div>
      <button type="button" id="cPick">📍 เลือกบนผัง</button>
      <label>รหัสจุดติดตั้ง <input type="text" id="cCode" maxlength="40" value="${esc(d.pointCode ?? '')}" placeholder="${type === 'MOVE' ? 'เว้นว่าง = ใช้รหัสเดิมถ้าย้ายทั้งจุด' : 'เช่น 21'}"></label></fieldset>`;
  const newEq = (pre) => `<label>รหัสครุภัณฑ์ (Asset Tag) * <input type="text" id="cTag" maxlength="50" required value="${esc(d.assetTag ?? '')}"></label>
      <label>ชื่ออุปกรณ์ * <input type="text" id="cName" maxlength="255" required value="${esc(d.equipmentName ?? pre ?? '')}"></label>
      ${type === 'ADD' ? `<label>ประเภท * <select id="cType">${(eqTypes || []).map((t) => `<option value="${esc(t.equipmentTypeId)}" ${d.equipmentTypeId === t.equipmentTypeId ? 'selected' : ''}>${esc(t.typeCode)} · ${esc(t.typeName)}</option>`).join('')}</select></label>` : ''}
      <div class="row3"><label>Serial No. <input type="text" id="cSn" maxlength="100" value="${esc(d.serialNumber ?? '')}"></label>
      <label>รุ่น <input type="text" id="cModel" maxlength="150" value="${esc(d.model ?? '')}"></label>
      <label>IP <input type="text" id="cIp" maxlength="15" value="${esc(d.ip ?? '')}" placeholder="${type === 'REPLACE' ? 'ว่าง = ใช้ IP เดิม' : ''}"></label></div>`;
  const head = item ? `<p class="note">${esc(item.assetTag)} · ${esc(item.name || '')} · ${esc(item.typeName || '')}${item.ip ? ` · ${ipv(item.ip)}` : ''}</p>` : '';
  const body = {
    MOVE: posFields(),
    ADD: newEq() + posFields(),
    REPLACE: `<p class="note">เครื่องใหม่จะติดตั้งที่จุดเดิม</p>${newEq(item?.name)}
      <label>เครื่องเดิม <select id="cOld">${Object.entries(AFTER_TH).map(([k, v]) => `<option value="${k}" ${d.oldStatus === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`,
    REMOVE: `<label>หลังถอดออก <select id="cOld">${Object.entries(AFTER_TH).map(([k, v]) => `<option value="${k}" ${d.targetStatus === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`,
  }[type];
  showDialog(`<h2>แจ้ง${CHG_TH[type]} · ${esc(state.meta.code)}</h2>${head}<div class="form">${body}
      <label>เหตุผล / รายละเอียดจากหน้างาน ${type === 'MOVE' ? '' : '*'}<textarea id="cNote" rows="2" maxlength="2000">${esc(d.note ?? '')}</textarea></label>
      <p class="note">คำขอจะส่งให้ Central Admin อนุมัติ ทะเบียนและผังจะเปลี่ยนเมื่ออนุมัติแล้วเท่านั้น</p></div>`, [['send', 'ส่งคำขออนุมัติ']]);
  const read = () => {
    const v = (id) => $(id)?.value.trim() ?? '';
    const x = { ...d, note: v('cNote') };
    if ($('cFloor')) Object.assign(x, { posFloor: Number(v('cFloor')), posX: v('cX'), posY: v('cY'), pointCode: v('cCode') });
    if ($('cTag')) Object.assign(x, { assetTag: v('cTag'), equipmentName: v('cName'), equipmentTypeId: v('cType') || undefined, serialNumber: v('cSn'), model: v('cModel'), ip: v('cIp') });
    if (type === 'REPLACE') x.oldStatus = v('cOld');
    if (type === 'REMOVE') x.targetStatus = v('cOld');
    return x;
  };
  $('cPick')?.addEventListener('click', () => {
    const x = read();
    $('dialog').dataset.reopen = '1';
    $('dialog').close();
    startPick(x.posFloor, (px, py) => requestChange(type, item, { ...x, posX: px, posY: py }));
    state.pick.cancel = () => requestChange(type, item, x);
  });
  onDialogClose(async (btn) => {
    if (btn !== 'send') return;
    const x = read();
    const req = { siteId: state.siteId, changeType: type, note: x.note };
    if (item) req.equipmentId = item.equipmentId;
    if (type === 'MOVE' || type === 'ADD') Object.assign(req, { posFloor: x.posFloor, posX: x.posX, posY: x.posY, pointCode: x.pointCode || undefined });
    const ne = { assetTag: x.assetTag, equipmentName: x.equipmentName, equipmentTypeId: x.equipmentTypeId, serialNumber: x.serialNumber, model: x.model, ip: x.ip };
    if (type === 'ADD') req.equipment = ne;
    if (type === 'REPLACE') Object.assign(req, { newEquipment: ne, oldStatus: x.oldStatus });
    if (type === 'REMOVE') req.targetStatus = x.targetStatus;
    try {
      const r = await api('/v1/change-requests', { method: 'POST', body: req });
      log(`ส่งคำขอ ${r.data.requestNo} (${CHG_TH[type]}) แล้ว รอ Central Admin อนุมัติ`, 'ok');
      loadChanges(state.siteId);
    } catch (e) {
      alert(`ส่งคำขอไม่สำเร็จ: ${e.data?.error?.message || e.message}`);
      requestChange(type, item, x);
    }
  });
}

function changeSummary(cr) {
  const p = cr.payload || {};
  const e = cr.equipment;
  const pos = (f, x, y, c) => `ชั้น ${f} (${x}, ${y} ม.)${c ? ` จุด ${esc(c)}` : ''}`;
  switch (cr.changeType) {
    case 'MOVE': return `${esc(e?.assetTag)}: ${cr.before?.posFloor != null ? pos(cr.before.posFloor, cr.before.posX, cr.before.posY, cr.before.pointCode) : 'ไม่มีตำแหน่ง'} → ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
    case 'ADD': return `${esc(p.equipment?.assetTag)} ${esc(p.equipment?.equipmentName)} ที่ ${pos(p.posFloor, p.posX, p.posY, p.pointCode)}`;
    case 'REPLACE': return `${esc(e?.assetTag || cr.before?.assetTag)} → ${esc(p.newEquipment?.assetTag)} ${esc(p.newEquipment?.equipmentName)} (เครื่องเดิม: ${AFTER_TH[p.oldStatus] || ''})`;
    case 'REMOVE': return `${esc(e?.assetTag || cr.before?.assetTag)} (${AFTER_TH[p.targetStatus] || ''})`;
    default: return '';
  }
}
/** รายการคำขอของไซต์นี้ (Central Admin อนุมัติ/ไม่อนุมัติได้ในหน้าต่างนี้) */
async function openChanges(focusId = null) {
  let rows = [];
  try { rows = (await api(`/v1/change-requests?siteId=${state.siteId}&limit=100`)).data; } catch (e) { alert(e.message); return; }
  const canReq = can('operator');
  showDialog(`<h2>คำขอเปลี่ยนแปลงจากหน้างาน · ${esc(state.meta.code)}</h2>
    <p class="note">ผู้ปฏิบัติงานแจ้งย้าย/เปลี่ยน/ติดตั้งเพิ่ม/ถอดอุปกรณ์จากจุดบนผัง (คลิกจุดครุภัณฑ์) แล้วส่งให้ Central Admin อนุมัติ
      เมื่ออนุมัติ ทะเบียนครุภัณฑ์และผัง 2D/3D ปรับตามทันที พิมพ์ผังฉบับปรับปรุงได้ที่ปุ่ม "พิมพ์ผัง"</p>
    ${canReq ? '<p><button type="button" id="cAdd">＋ แจ้งติดตั้งอุปกรณ์เพิ่ม</button></p>' : ''}
    ${rows.length ? `<table class="grid chg"><tr><th>เลขที่</th><th>ประเภท</th><th>รายละเอียด</th><th>ผู้แจ้ง</th><th>สถานะ</th><th></th></tr>
      ${rows.map((r) => `<tr class="${r.requestId === focusId ? 'focus' : ''}"><td>${esc(r.requestNo)}<div class="note">${fmtDate(r.requestedAt)}</div></td><td>${esc(CHG_TH[r.changeType])}</td>
        <td>${changeSummary(r)}${r.note ? `<div class="note">${esc(r.note)}</div>` : ''}${r.reviewNote ? `<div class="note">ผู้อนุมัติ: ${esc(r.reviewNote)}</div>` : ''}${r.result?.warning ? `<div class="note warn">${esc(r.result.warning)}</div>` : ''}</td>
        <td>${esc(r.requestedByName)}</td><td><span class="chgst ${r.status}">${CHG_ST[r.status]}</span>${r.reviewedByName ? `<div class="note">${esc(r.reviewedByName)}</div>` : ''}</td>
        <td class="acts">${r.status === 'PENDING' ? `${changeTarget(r) ? `<button type="button" data-show="${esc(r.requestId)}">ดูบนผัง</button>` : ''}
          ${isCentral() ? `<button type="button" class="primary" data-ok="${esc(r.requestId)}">อนุมัติ</button><button type="button" class="danger" data-no="${esc(r.requestId)}">ไม่อนุมัติ</button>` : ''}
          ${r.requestedBy === state.me.id || isCentral() ? `<button type="button" data-cancel="${esc(r.requestId)}">ยกเลิก</button>` : ''}` : ''}</td></tr>`).join('')}</table>`
    : '<p class="note">ยังไม่มีคำขอ</p>'}`);
  const body = $('dialogBody');
  $('cAdd')?.addEventListener('click', () => requestChange('ADD', null, { posFloor: state.floorFilter === 'all' ? state.site.floors[0].floor : state.floorFilter }));
  const act = async (id, path, payload, msg) => {
    try {
      const r = await api(`/v1/change-requests/${id}/${path}`, { method: 'POST', body: payload });
      log(`${r.data.requestNo}: ${msg}`, 'ok');
      await Promise.all([loadAssetPoints(state.siteId), loadChanges(state.siteId)]);
      openChanges(id);
    } catch (e) { alert(`ไม่สำเร็จ: ${e.data?.error?.message || e.message}`); }
  };
  body.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () => {
    const note = prompt('บันทึกการอนุมัติ (ไม่บังคับ)', '');
    if (note !== null) act(b.dataset.ok, 'approve', { note }, 'อนุมัติแล้ว ทะเบียนและผังปรับตามคำขอ');
  }));
  body.querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () => {
    const note = prompt('เหตุผลที่ไม่อนุมัติ', '');
    if (note) act(b.dataset.no, 'reject', { note }, 'ไม่อนุมัติ');
  }));
  body.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => { if (confirm('ยกเลิกคำขอนี้?')) act(b.dataset.cancel, 'cancel', {}, 'ยกเลิกแล้ว'); }));
  body.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => {
    const t = changeTarget(rows.find((r) => r.requestId === b.dataset.show));
    $('dialog').close();
    if (t) { setFloor(t.floor); flyTo(toScene(t.floor, t.x, t.y), 18); }
  }));
}
function openChange(id) { openChanges(id); }

/** เปิดจุดติดตั้งของครุภัณฑ์ (ลิงก์ #/site/<id>?eq=<equipmentId> จากหน้าซอฟต์แวร์/ทะเบียน) */
async function focusEquipment(siteId, eqId) {
  for (let n = 0; n < 50 && state.siteId === siteId; n++) {
    const p = state.assetPoints.find((x) => x.items.some((i) => i.equipmentId === eqId));
    if (p) { select('point', p.key, true); return; }
    await new Promise((r) => setTimeout(r, 200));
  }
}
async function loadAssetPoints(id) {
  const [pts, sw, walls, zoneRects] = await Promise.all([api(`/sites/${id}/asset-points`).catch(() => []),
    api(`/v1/software?siteId=${id}&limit=5000`).then((r) => r.data).catch(() => []),
    api(`/sites/${id}/walls`).catch(() => ({})), api(`/sites/${id}/zones`).catch(() => ({}))]);
  state.assetPoints = pts;
  state.walls = walls || {};
  state.zoneRects = zoneRects || {};
  // ซอฟต์แวร์ / License ที่ผูกกับเครื่องในอาคารนี้ (ชื่อผู้ถือครอง IP บัญชี เซิร์ฟเวอร์ส่งให้เฉพาะ Central Admin)
  state.software = new Map();
  for (const x of sw) if (x.equipmentId) { if (!state.software.has(x.equipmentId)) state.software.set(x.equipmentId, []); state.software.get(x.equipmentId).push(x); }
  if (state.siteId !== id) return;
  const allItems = state.assetPoints.flatMap((p) => p.items);
  const offItems = allItems.filter((i) => isDown(assetStatus(i))).length;
  $('stAssets').innerHTML = `${allItems.length}${offItems ? ` <small style="color:var(--off)">OFF ${offItems}</small>` : ''}`;
  $('stAssetsBox').hidden = !state.assetPoints.length;
  buildScene();
  renderAssetLegend();
  renderList();
  renderViewTools();
}

// โซน: สลับไปอาคาร/ไซต์อื่นในจังหวัดเดียวกันได้ทันที (เหมือนตัวเลือก ZONE ในคลิป)
async function fillZones(site) {
  const sel = $('zoneSel');
  try {
    const sites = await api(`/sites?province=${site.province_id}`);
    sel.innerHTML = sites.map((x) => `<option value="${x.id}" ${x.id === site.id ? 'selected' : ''}>${esc(x.code)} · ${esc(x.name)}</option>`).join('');
    sel.hidden = sites.length < 2;
  } catch { sel.hidden = true; }
}
$('zoneSel').onchange = (e) => { location.hash = `#/site/${e.target.value}`; };

// ------------------------------------------------------------------ เส้นทาง (#/ , #/province/<id> , #/site/<id>)
let currentHash = null;
async function route() {
  if (!state.me) return;
  const h = location.hash;
  if (h === currentHash) return;
  if (state.dirty && state.siteId && !h.startsWith(`#/site/${state.siteId}`)) {
    if (!confirm('มีการแก้ไขที่ยังไม่บันทึก ออกจากไซต์นี้เลยไหม')) { location.hash = currentHash; return; }
    state.dirty = false;
  }
  currentHash = h;
  if (isAssetRoute(h) || !/^#\/(site|province|cctv)/.test(h)) {
    state.siteId = null;
    hints.page(isAssetRoute(h) ? h : '#/');   // ตั้งก่อน: หน้าที่วาดใหม่จะใส่การ์ดคำแนะนำให้เอง
    await assetRoute(isAssetRoute(h) ? h : '#/');
    return;
  }
  const m = h.match(/^#\/(site|province)\/(\d+)/);
  try {
    if (m?.[1] === 'site') {
      await openSite(Number(m[2]));
      const eq = new URLSearchParams(h.split('?')[1] || '').get('eq');
      if (eq) focusEquipment(Number(m[2]), eq);
    }
    else { state.siteId = null; await showPicker(m ? Number(m[2]) : null); }
    hints.page(h);
  } catch (e) {
    if (e.status === 401) return;
    log(e.message, 'bad');
    if (m?.[1] === 'site') { alert(e.message); location.hash = '#/cctv'; }
  }
}
window.addEventListener('hashchange', route);

// ------------------------------------------------------------------ ปุ่ม
$('btnPing').onclick = rePing;
$('btnImport').onclick = () => $('fileExcel').click();
$('fileExcel').onchange = (e) => { const f = e.target.files[0]; if (f) importExcel(f); e.target.value = ''; };
$('btnExport').onclick = () => exportExcel();
$('btnPlans').onclick = openPlansDialog;
$('btnDetect').onclick = openDetectDialog;
$('btnSettings').onclick = openSettings;
// สลับแสดง/ซ่อน IP: ข้อความบนหน้าจอเปลี่ยนด้วย CSS ทันที ส่วน title ของช่องพอร์ตต้องวาดแผงใหม่
window.addEventListener('ipchange', () => { if (state.selected && !$('siteView').hidden) renderPanel(); });
$('btnChanges').onclick = () => openChanges();
$('btnPrint').onclick = () => window.open(`print.html?site=${state.siteId}`, '_blank', 'noopener');
$('btnSave').onclick = saveRegister;
$('btnHistory').onclick = () => openHistory();
$('btnReports').onclick = () => openReports();
$('btnAlerts').onclick = openAlerts;
$('btnBack').onclick = () => { location.hash = state.meta ? `#/province/${state.meta.province_id}` : '#/cctv'; };
$('btnLogout').onclick = logout;
$('btnLogout2').onclick = logout;
$('btnLogout3').onclick = logout;
$('btnUsers2').onclick = openUsers;
$('btnPlatform').onclick = () => { location.hash = '#/'; };
mountAssets({
  esc, showDialog, onDialogClose, show, api,
  me: () => state.me,
  provinces: () => state.provinces,
  onUnauthorized: () => showLogin('หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง'),
});
$('btnNewSite').onclick = openNewSite;
$('btnPlanPdf').onclick = () => openPlanImport();
$('btnArchived').onclick = openArchived;
$('btnUsers').onclick = openUsers;
$('chkEdit').onchange = (e) => {
  state.edit = e.target.checked;
  if (!state.edit) stopRouting();
  $('hint').textContent = state.edit
    ? 'โหมดแก้ไข: ลากจุดกล้องหรือตู้ Rack เพื่อย้าย · คลิกกล้องเพื่อปรับทิศ · เสร็จแล้วกด "บันทึก"'
    : 'ลากเพื่อหมุน · ล้อเมาส์เพื่อซูม · คลิกขวาลากเพื่อเลื่อน · คลิกจุดกล้องหรือตู้ Rack เพื่อดูรายละเอียด';
  if (state.selected) renderPanel();
};
window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.cctv = { state, rePing, select, applyDetection, saveRegister }; // ช่วยทดสอบจาก console

async function boot() {
  try {
    state.me = await api('/auth/me');
  } catch (e) {
    showLogin(e.status === 401 ? '' : `เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: ${e.message}`);
    return;
  }
  applyRoles();
  if (!state.provinces.length) state.provinces = await api('/provinces').catch(() => []);
  currentHash = null;
  await route();
}
requestAnimationFrame(animate);
boot();
