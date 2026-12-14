// โมเดลอุปกรณ์ 3 มิติอย่างง่ายตามประเภทครุภัณฑ์ (ประกอบจากกล่อง/ทรงกระบอก ไม่ต้องโหลดไฟล์โมเดล)
// ทุกโมเดลวางบนพื้นที่ y = 0 หันด้านหน้าไปทาง +z ตัวเครื่องใช้สีประจำประเภท จอและช่องต่าง ๆ สีเข้ม
import * as THREE from '../vendor/three/three.module.min.js';

const DARK = 0x1b2230;
const SCREEN = 0x0b2a4a;

function mats(color, glow) {
  return {
    body: new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1, emissive: color, emissiveIntensity: glow }),
    dark: new THREE.MeshStandardMaterial({ color: DARK, roughness: 0.6 }),
    screen: new THREE.MeshStandardMaterial({ color: SCREEN, emissive: 0x1d6fd8, emissiveIntensity: 0.55, roughness: 0.25 }),
    paper: new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 }),
    led: new THREE.MeshBasicMaterial({ color: 0x22c55e }),
    pcb: new THREE.MeshStandardMaterial({ color: 0x166534, roughness: 0.7 }),
    chip: new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5 }),
  };
}
function box(g, w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y + h / 2, z);
  g.add(m);
  return m;
}

const BUILDERS = {
  // คอมพิวเตอร์ตั้งโต๊ะ (ทาวเวอร์)
  C(g, M) {
    box(g, 0.2, 0.44, 0.42, M.body);
    box(g, 0.16, 0.06, 0.005, M.dark, 0, 0.32, 0.211);          // ช่องไดรฟ์
    box(g, 0.012, 0.3, 0.005, M.dark, -0.06, 0.04, 0.211);       // แถบช่องระบายอากาศ
    box(g, 0.025, 0.025, 0.004, M.led, 0.05, 0.38, 0.212);       // ไฟสถานะ
  },
  AIO(g, M) { BUILDERS.M(g, M, 0.62, 0.42, 0.05); },
  // จอภาพบนขาตั้ง
  M(g, M, w = 0.52, h = 0.32, depth = 0.03) {
    box(g, 0.22, 0.015, 0.15, M.body);
    box(g, 0.04, 0.16, 0.03, M.body, 0, 0.015, -0.03);
    box(g, w, h, depth, M.body, 0, 0.15, 0);
    box(g, w - 0.04, h - 0.04, 0.004, M.screen, 0, 0.17, depth / 2 + 0.002);
  },
  ML(g, M) { BUILDERS.M(g, M, 0.62, 0.36, 0.025); },
  // โน้ตบุ๊กกางจอ
  NB(g, M) {
    box(g, 0.34, 0.022, 0.24, M.body);
    box(g, 0.28, 0.002, 0.12, M.dark, 0, 0.022, 0.03);           // คีย์บอร์ด
    const lid = new THREE.Group();
    box(lid, 0.34, 0.22, 0.012, M.body, 0, 0, 0);
    box(lid, 0.3, 0.18, 0.003, M.screen, 0, 0.02, 0.008);
    lid.position.set(0, 0.022, -0.12);
    lid.rotation.x = -0.32;
    g.add(lid);
  },
  TB(g, M) { box(g, 0.2, 0.012, 0.28, M.body); box(g, 0.18, 0.002, 0.25, M.screen, 0, 0.012, 0); },
  // เครื่องสำรองไฟ
  U(g, M) {
    box(g, 0.16, 0.26, 0.38, M.body);
    box(g, 0.1, 0.045, 0.004, M.screen, 0, 0.18, 0.191);         // หน้าจอแสดงผล
    box(g, 0.03, 0.03, 0.004, M.dark, 0, 0.1, 0.191);            // ปุ่มเปิด
  },
  // เครื่องพิมพ์เลเซอร์
  PL(g, M) {
    box(g, 0.4, 0.24, 0.36, M.body);
    box(g, 0.28, 0.012, 0.16, M.dark, 0, 0.235, -0.04);          // ช่องกระดาษออก
    box(g, 0.2, 0.006, 0.26, M.paper, 0, 0.245, -0.03);          // กระดาษที่พิมพ์แล้ว
    box(g, 0.34, 0.05, 0.1, M.body, 0, 0.02, 0.22);              // ถาดใส่กระดาษด้านหน้า
    box(g, 0.08, 0.04, 0.004, M.screen, 0.12, 0.17, 0.181);      // แผงควบคุม
  },
  PC(g, M) { BUILDERS.PL(g, M); },
  // เครื่องพิมพ์สมุดคู่ฝาก / ดอทเมตริกซ์ (เตี้ย กว้าง มีช่องสอด)
  PB(g, M) {
    box(g, 0.48, 0.16, 0.3, M.body);
    box(g, 0.36, 0.018, 0.006, M.dark, 0, 0.08, 0.151);          // ช่องสอดสมุด
    box(g, 0.32, 0.004, 0.16, M.paper, 0, 0.16, 0.02);
  },
  DP(g, M) { BUILDERS.PB(g, M); },
  PT(g, M) { box(g, 0.2, 0.16, 0.24, M.body); box(g, 0.1, 0.005, 0.12, M.paper, 0, 0.16, 0.1); },
  // สแกนเนอร์ (แท่นวาง ฝาแง้ม)
  SC(g, M) {
    box(g, 0.3, 0.07, 0.42, M.body);
    box(g, 0.26, 0.003, 0.36, M.screen, 0, 0.07, 0);             // กระจก
    const lid = box(g, 0.3, 0.02, 0.42, M.body, 0, 0, 0);
    lid.geometry.translate(0, 0, 0.21);
    lid.position.set(0, 0.08, -0.21);
    lid.rotation.x = -0.35;
  },
  // Switch / Hub / Router (1U มีพอร์ตด้านหน้า)
  SW(g, M) {
    box(g, 0.46, 0.055, 0.28, M.body);
    for (let i = 0; i < 8; i++) {
      box(g, 0.035, 0.022, 0.004, M.dark, -0.17 + i * 0.045, 0.015, 0.141);
      box(g, 0.008, 0.008, 0.004, M.led, -0.17 + i * 0.045, 0.04, 0.142);
    }
  },
  H(g, M) { BUILDERS.SW(g, M); },
  R(g, M) { box(g, 0.3, 0.05, 0.2, M.body); box(g, 0.01, 0.16, 0.01, M.dark, -0.1, 0.05, -0.08); box(g, 0.01, 0.16, 0.01, M.dark, 0.1, 0.05, -0.08); },
  MO(g, M) { BUILDERS.R(g, M); },
  ME(g, M) { box(g, 0.14, 0.04, 0.1, M.body); box(g, 0.02, 0.015, 0.004, M.led, 0.03, 0.015, 0.051); },
  // เครื่องแม่ข่าย / Storage (ทาวเวอร์ใหญ่ มีช่องดิสก์)
  SE(g, M) {
    box(g, 0.3, 0.62, 0.6, M.body);
    for (let i = 0; i < 6; i++) box(g, 0.22, 0.03, 0.004, M.dark, 0, 0.3 + i * 0.045, 0.301);
    box(g, 0.025, 0.025, 0.004, M.led, 0.1, 0.56, 0.302);
  },
  ST(g, M) { BUILDERS.SE(g, M); },
  NAS(g, M) { box(g, 0.2, 0.22, 0.25, M.body); for (let i = 0; i < 4; i++) box(g, 0.035, 0.16, 0.004, M.dark, -0.06 + i * 0.04, 0.03, 0.126); },
  ED(g, M) { box(g, 0.08, 0.02, 0.12, M.body); },
  // ชิ้นส่วนภายใน: แสดงขยายให้เห็นได้
  SSD(g, M) { box(g, 0.2, 0.018, 0.14, M.body); box(g, 0.12, 0.002, 0.06, M.dark, 0, 0.018, 0); },
  RAM(g, M) {
    box(g, 0.3, 0.06, 0.012, M.pcb);
    for (let i = 0; i < 4; i++) box(g, 0.05, 0.035, 0.006, M.chip, -0.1 + i * 0.066, 0.012, 0.008);
    box(g, 0.3, 0.008, 0.013, M.body, 0, 0, 0);                  // แถบสีประเภท
  },
  // สมาร์ทการ์ด / บาร์โค้ด
  SR(g, M) { box(g, 0.1, 0.03, 0.14, M.body); box(g, 0.07, 0.004, 0.004, M.dark, 0, 0.02, 0.071); },
  HC(g, M) { box(g, 0.05, 0.12, 0.05, M.body); box(g, 0.08, 0.05, 0.1, M.body, 0, 0.12, 0.02); },
  PJ(g, M) { box(g, 0.3, 0.1, 0.24, M.body); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 16), M.screen); l.rotation.x = Math.PI / 2; l.position.set(0.08, 0.05, 0.125); g.add(l); },
  COPY(g, M) { box(g, 0.6, 0.9, 0.6, M.body); box(g, 0.5, 0.04, 0.4, M.paper, 0, 0.9, 0); box(g, 0.14, 0.06, 0.004, M.screen, 0.18, 0.8, 0.301); },
  RA(g, M) { box(g, 0.6, 1.6, 0.8, M.body); box(g, 0.5, 1.4, 0.004, M.dark, 0, 0.1, 0.401); },
};

/** สร้างโมเดลอุปกรณ์ตามรหัสประเภท คืน { group, height } */
export function makeDeviceModel(typeCode, color, { glow = 0.12, scale = 1.6 } = {}) {
  const g = new THREE.Group();
  const M = mats(color, glow);
  (BUILDERS[typeCode] || ((gg, MM) => box(gg, 0.28, 0.28, 0.28, MM.body)))(g, M);
  g.scale.setScalar(scale);
  const bb = new THREE.Box3().setFromObject(g);
  return { group: g, height: bb.max.y - bb.min.y, width: Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) };
}
