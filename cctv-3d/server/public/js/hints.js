// คำแนะนำการใช้งาน
//  1) ป้ายคำอธิบาย (tooltip) แทน title ของเบราว์เซอร์: ขึ้นเร็ว อ่านง่าย ใช้คีย์บอร์ดได้ อยู่ในกรอบหน้าจอเสมอ
//  2) การ์ด "💡 คำแนะนำ" ประจำหน้า: ขั้นตอนสั้นๆ ตามสิทธิ์ผู้ใช้ กด "เข้าใจแล้ว" เพื่อซ่อนหน้านั้น ปุ่ม ? ที่แถบบนเรียกกลับมาได้

const KEY = 'cctv3d.hints.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* โหมดส่วนตัว: จำไม่ได้ ไม่เป็นไร */ } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** **คำ** = ตัวหนา (ชื่อปุ่ม/เมนู) */
const fmt = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

// ------------------------------------------------------------------ 1) ป้ายคำอธิบาย
const tip = document.createElement('div');
tip.className = 'hintbubble';
tip.setAttribute('role', 'tooltip');
tip.id = 'hintBubble';
tip.hidden = true;
let cur = null, timer = 0;

function place(el) {
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return hide();
  (el.closest('dialog[open]') || document.body).append(tip);   // อยู่บนหน้าต่าง dialog ด้วย
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight, m = 8;
  const left = Math.max(m, Math.min(innerWidth - w - m, r.left + r.width / 2 - w / 2));
  let top = r.bottom + m, up = false;
  if (top + h > innerHeight - m) { top = r.top - h - m; up = true; }
  tip.style.left = `${left}px`;
  tip.style.top = `${Math.max(m, top)}px`;
  tip.classList.toggle('up', up);
  tip.style.setProperty('--ax', `${Math.max(12, Math.min(w - 12, r.left + r.width / 2 - left))}px`);
}
function hide() {
  clearTimeout(timer);
  tip.hidden = true;
  if (cur) cur.removeAttribute('aria-describedby');
  cur = null;
}
/** ย้าย title → data-hint (กันป้ายของเบราว์เซอร์ซ้อน) และคงชื่อให้โปรแกรมอ่านหน้าจอ */
function adopt(el) {
  const t = el.getAttribute('title');
  if (t) {
    el.dataset.hint = t;
    el.removeAttribute('title');
    if (!el.getAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', t);
  }
  return el.dataset.hint;
}
function arm(el, delay) {
  if (el === cur) return;
  hide();
  if (!el || !adopt(el)) return;
  cur = el;
  timer = setTimeout(() => {
    if (cur !== el || !el.isConnected) return;
    tip.textContent = el.dataset.hint;
    el.setAttribute('aria-describedby', tip.id);
    place(el);
  }, delay);
}
const target = (n) => (n instanceof Element ? n.closest('[title]:not(svg *):not(title),[data-hint]') : null);
// จอสัมผัส: ไม่แสดงป้ายตอนแตะ (บังปุ่มอื่น) · คีย์บอร์ด: แสดงเมื่อโฟกัสด้วย Tab เท่านั้น
const touchOnly = window.matchMedia && window.matchMedia('(hover: none)').matches;
document.addEventListener('mouseover', (e) => { if (!touchOnly) arm(target(e.target), 280); });
document.addEventListener('mouseout', (e) => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
document.addEventListener('focusin', (e) => {
  let kb = true;
  try { kb = e.target.matches(':focus-visible'); } catch { /* เบราว์เซอร์เก่า */ }
  if (kb) arm(target(e.target), 120);
});
document.addEventListener('focusout', hide);
document.addEventListener('pointerdown', hide, true);
document.addEventListener('scroll', hide, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });

// ------------------------------------------------------------------ 2) คำแนะนำประจำหน้า
// who: central = Central Admin · admin = ผู้ดูแลทุกระดับ · write = แก้ข้อมูลได้ (ไม่ใช่ผู้ดู/ผู้ตรวจสอบ)
const PAGES = {
  dash: { title: 'แดชบอร์ด', steps: [
    'คลิกการ์ดตัวเลขเพื่อเปิดรายการที่ตรงกับตัวเลขนั้น',
    'แถว **License ใกล้หมดอายุ** บอกว่า License ไหนต้องต่ออายุก่อน',
    { who: 'central', t: 'แถว **⚠ ตรวจปัญหาล่วงหน้า** กดการ์ดเพื่อดูรายการปัญหา เช่น IP ซ้ำ หรืออุปกรณ์ดับบ่อย' },
    'ผังอาคารอยู่ที่เมนู **ผังอาคาร 3 มิติ** ด้านซ้าย',
  ] },
  eq: { title: 'ทะเบียนครุภัณฑ์', steps: [
    'พิมพ์เลขครุภัณฑ์ ชื่อ หรือ IP ในช่องค้นหา แล้วเลือกตัวกรองจังหวัด อาคาร ประเภท และสถานะ',
    'คลิกเลขครุภัณฑ์เพื่อดูรายละเอียด ซอฟต์แวร์ที่ติดตั้ง และตำแหน่งในผัง 3 มิติ',
    { who: 'write', t: 'เพิ่มทีละเครื่องที่ **+ ลงทะเบียนครุภัณฑ์** หรือหลายเครื่องด้วย **แบบฟอร์ม Excel** แล้ว **IMPORT EXCEL**' },
    '**EXPORT EXCEL** ส่งออกตามตัวกรองที่เลือกอยู่',
  ] },
  eqdetail: { title: 'รายละเอียดครุภัณฑ์', steps: [
    'แท็บด้านบนแยกข้อมูลทั่วไป ตัวระบุ (IP, Serial) ซอฟต์แวร์ และประวัติ',
    'กด **ดูในผัง CCTV 3 มิติ** เพื่อเปิดผังที่จุดของเครื่องนี้',
    { who: 'write', t: 'ย้ายหรือเปลี่ยนเครื่องบนผัง ให้ส่ง **คำขอเปลี่ยนแปลง** จากผัง 3 มิติ Central Admin จะอนุมัติก่อนผังเปลี่ยน' },
  ] },
  eqform: { title: 'ลงทะเบียน / แก้ไขครุภัณฑ์', steps: [
    'ช่องที่มี * ต้องกรอก เลขครุภัณฑ์ห้ามซ้ำกับที่มีอยู่',
    'เลือก **สถานที่** ให้ถึงโซนหรือห้อง เพื่อให้เครื่องขึ้นในผังของอาคารนั้น',
    'IP ใส่ที่ส่วนตัวระบุ ระบบเตือนทันทีถ้า IP นี้มีเครื่องอื่นใช้อยู่',
  ] },
  loc: { title: 'สถานที่', steps: [
    'สถานที่เรียงเป็นชั้น: จังหวัด › อาคาร › ชั้น › โซน/ห้อง กดชื่อเพื่อเปิดดูชั้นย่อย',
    { who: 'admin', t: '**+ ลูก** เพิ่มชั้นหรือห้องใต้สถานที่นั้น **แก้ไข** เปลี่ยนชื่อหรือรหัส' },
    'อาคารที่มีผัง 3 มิติ กด **เปิดผัง 3 มิติ ›** ได้เลย',
  ] },
  sw: { title: 'ซอฟต์แวร์ / License', steps: [
    'กรองด้วยจังหวัด ซอฟต์แวร์ สถานะ และปุ่มวันหมดอายุ (หมดแล้ว / 30 / 60 / 90 วัน)',
    'ป้ายแดง = หมดอายุแล้ว ป้ายส้ม = ใกล้หมด ตัวเลขที่เมนูคือจำนวนที่ต้องดูแล',
    'คลิกเลขครุภัณฑ์เพื่อไปที่เครื่อง หรือ **◈ ดูในผัง 3D** เพื่อเปิดผังที่เครื่องนั้น',
    { who: 'central', t: 'นำเข้าไฟล์ติดตั้งซอฟต์แวร์ที่ **IMPORT EXCEL** (ติ๊กตรวจอย่างเดียวก่อน) ผูกเครื่องเองที่ **แก้ไข**' },
  ] },
  inv: { title: 'เบิก-ยืม-คืน', steps: [
    'กด **+** ที่อุปกรณ์ในคลังเพื่อใส่ตะกร้า แล้วกด **สร้างเอกสาร ›**',
    'เลือกประเภท เบิก / ยืม / คืน กรอกผู้ขอและวัตถุประสงค์ แล้ว **บันทึกและส่งอนุมัติ**',
    'ผู้อนุมัติเปิด **ประวัติเอกสาร** › อนุมัติ › จ่ายแล้ว ยอดคงคลังปรับเอง',
    'กด **Word** เพื่อดาวน์โหลดแบบฟอร์มพร้อมลงนาม',
  ] },
  reqform: { title: 'เอกสารเบิก-ยืม-คืน', steps: [
    'ปรับจำนวนด้วยปุ่ม − / + ใต้รายการ',
    '**บันทึกร่าง** เก็บไว้แก้ต่อ **บันทึกและส่งอนุมัติ** ส่งให้ผู้อนุมัติ',
    'กรณียืม ใส่วันกำหนดคืน ระบบแจ้งเตือนที่แดชบอร์ดเมื่อเลยกำหนด',
  ] },
  chg: { title: 'คำขอเปลี่ยนแปลง', steps: [
    'คำขอย้าย เปลี่ยน ติดตั้งเพิ่ม หรือถอดอุปกรณ์ ส่งมาจากผัง 3 มิติ',
    { who: 'central', t: 'ตรวจรายละเอียดแล้วกด **อนุมัติ** ผังและทะเบียนปรับทันที หรือ **ไม่อนุมัติ** พร้อมเหตุผล' },
    { who: 'write', t: 'คำขอที่ยังรออนุมัติ ผู้แจ้ง **ยกเลิก** ได้' },
  ] },
  ref: { title: 'ข้อมูลอ้างอิง', steps: [
    'แท็บด้านบน: ประเภทอุปกรณ์ ผู้ผลิต และหน่วยงาน',
    { who: 'admin', t: 'แก้ชื่อประเภทที่ยังไม่ทราบชนิดได้ที่ **แก้ไข** ชื่อใหม่ใช้ทั้งระบบ' },
  ] },
  issues: { title: 'ตรวจปัญหาล่วงหน้า', steps: [
    'หมวดที่มีปัญหาระดับวิกฤตหรือเตือนจะเปิดไว้ให้ เลือกจังหวัดเพื่อกรอง',
    'คลิกรหัสครุภัณฑ์เพื่อไปแก้ที่เครื่อง แก้แล้วกด **ตรวจอีกครั้ง**',
    '**EXPORT EXCEL** ได้ทุกรายการพร้อมชื่ออาคารภาษาไทย ใช้แบ่งงานให้แต่ละจังหวัด',
  ] },
  audit: { title: 'Audit Log', steps: [
    'กรองตามผู้ใช้ ประเภทข้อมูล และช่วงวันที่ แล้วกด **ค้นหา**',
    'ทุกการสร้าง แก้ไข นำเข้า อนุมัติ และเข้าสู่ระบบมีบันทึก ระบุผู้ทำและเวลา',
  ] },
  compliance: { title: 'ควบคุมและตรวจสอบ', steps: [
    '**ความถูกต้องของ Log** ตรวจว่า Audit Log ไม่ถูกแก้ไขหรือลบ และสำเนาส่งไปถังเก็บแล้ว',
    'ทุกเดือนเปิด **ทบทวน Log** ดูสรุป ตรวจรายการผิดปกติ แล้วกด **บันทึกผลการทบทวน**',
    { who: 'central', t: 'ทุกไตรมาสเปิด **ทบทวนสิทธิ์ผู้ใช้** ปิดบัญชีที่ไม่ใช้ แล้วบันทึกผล' },
    'ติดตามการแก้ไขข้อบกพร่องที่ **ติดตาม Finding** ปิดได้เมื่อมีหลักฐานและทดสอบซ้ำผ่าน',
  ] },
  pick: { title: 'เลือกอาคาร', steps: [
    'เลือกจังหวัดด้านซ้าย แล้วคลิกการ์ดอาคารเพื่อเปิดผัง 3 มิติ',
    { who: 'admin', t: '**นำเข้าผัง PDF** สร้างผัง 3 มิติและทะเบียนจากไฟล์ผังของกรม' },
  ] },
  site: { title: 'ผังอาคาร 3 มิติ', steps: [
    'ลากเพื่อหมุน ล้อเมาส์เพื่อซูม คลิกขวาลากเพื่อเลื่อน เลือกชั้นที่แท็บด้านซ้าย',
    'คลิกจุดอุปกรณ์เพื่อดูรายละเอียด ซอฟต์แวร์ และส่งคำขอเปลี่ยนแปลง',
    { who: 'write', t: '**RE-PING** ตรวจสถานะเครื่องที่มี IP ผ่าน Gateway จุดแดง = ออฟไลน์' },
    '**พิมพ์ผัง** ได้ผัง 2D แบบไอคอนพร้อมตารางรายการ บันทึกเป็น PDF ได้',
  ] },
};

let me = null;
let curKey = null;
let curHost = null;
const allowed = (s) => {
  if (typeof s === 'string') return true;
  if (!me) return false;
  const central = me.role === 'admin' && !me.province_ids;
  if (s.who === 'central') return central;
  if (s.who === 'admin') return me.role === 'admin';
  if (s.who === 'write') return !['viewer', 'auditor'].includes(me.role);
  return true;
};

/** เส้นทาง → คีย์ของหน้า */
export function keyFor(h) {
  if (h === '' || h === '#' || h === '#/') return 'dash';
  if (/^#\/equipment\/new$|^#\/equipment\/[^/?]+\/edit$/.test(h)) return 'eqform';
  if (/^#\/equipment\/[^/?]+/.test(h)) return 'eqdetail';
  if (/^#\/equipment/.test(h)) return 'eq';
  if (/^#\/inventory\/(new|req\/[^/]+\/edit)/.test(h)) return 'reqform';
  const m = h.match(/^#\/(locations|software|inventory|changes|reference|issues|audit|compliance|site|province|cctv)/);
  return m ? ({ locations: 'loc', software: 'sw', inventory: 'inv', changes: 'chg', reference: 'ref', province: 'pick', cctv: 'pick' }[m[1]] || m[1]) : null;
}

function card(key) {
  const p = PAGES[key];
  const steps = p.steps.filter(allowed).map((s) => (typeof s === 'string' ? s : s.t));
  return `<div class="pagehint${key === 'site' ? ' float' : ''}" role="note" aria-label="คำแนะนำการใช้งาน ${esc(p.title)}">
    <div class="ph-h"><span class="ph-ic" aria-hidden="true">💡</span><b>คำแนะนำ · ${esc(p.title)}</b>
      <button type="button" class="ph-x" data-hint-close aria-label="ซ่อนคำแนะนำหน้านี้">×</button></div>
    <ol>${steps.map((s) => `<li>${fmt(s)}</li>`).join('')}</ol>
    <div class="ph-f"><button type="button" class="primary" data-hint-close>เข้าใจแล้ว</button>
      <button type="button" class="link" data-hint-alloff>ไม่ต้องแสดงคำแนะนำอีก</button>
      <span class="ph-n">เรียกดูอีกครั้งได้ที่ปุ่ม <b>?</b> แถบด้านบน</span></div></div>`;
}

function hostFor(key) {
  if (key === 'site') return document.getElementById('stage');
  if (key === 'pick') return document.querySelector('#pickView .sites');
  return document.getElementById('assetMain');
}

/** วาดการ์ดของหน้าปัจจุบัน (เรียกหลังเปลี่ยนหน้า และหลังหน้าวาดเนื้อหาใหม่) */
export function refresh(force = false) {
  document.querySelectorAll('.pagehint').forEach((n) => n.remove());
  const key = curKey, host = curHost;
  if (!key || !host || !PAGES[key]) return;
  const s = load();
  if (!force && (s.off || s.seen?.[key])) return;
  const at = key === 'pick' ? host.querySelector('.sites-h') : null;
  if (at) at.insertAdjacentHTML('afterend', card(key)); else host.insertAdjacentHTML('afterbegin', card(key));
}

export function setUser(u) { me = u; }
export function page(h) {
  curKey = keyFor(h);
  curHost = curKey ? hostFor(curKey) : null;
  refresh();
}
/** ปุ่ม ?: แสดง/ซ่อนคำแนะนำของหน้านี้ */
export function toggle() {
  if (document.querySelector('.pagehint')) { dismiss(); return; }
  const s = load();
  delete s.off;
  if (s.seen) delete s.seen[curKey];
  save(s);
  refresh(true);
}
function dismiss() {
  const s = load();
  s.seen = { ...(s.seen || {}), [curKey]: 1 };
  save(s);
  document.querySelectorAll('.pagehint').forEach((n) => n.remove());
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-hint-close]')) dismiss();
  else if (e.target.closest('[data-hint-alloff]')) {
    save({ ...load(), off: 1 });
    document.querySelectorAll('.pagehint').forEach((n) => n.remove());
  } else if (e.target.closest('[data-hint-toggle]')) toggle();
});
