// สีประจำประเภทครุภัณฑ์ ใช้ทั้งผัง 3 มิติ รายการ และคำอธิบายสัญลักษณ์
export const TYPE_COLORS = {
  C: 0x3b82f6, AIO: 0x2563eb, NB: 0x14b8a6, TB: 0x2dd4bf, PP: 0x5eead4,
  M: 0x06b6d4, ML: 0x22d3ee,
  U: 0xf59e0b,
  PL: 0xec4899, PC: 0xf472b6, DP: 0xdb2777, PB: 0xa855f7, PT: 0xc084fc, PO: 0xe879f9, COPY: 0xbe185d,
  SC: 0x8b5cf6, SR: 0x7c3aed, HC: 0x6d28d9,
  SW: 0x22c55e, H: 0x16a34a, R: 0x15803d, MO: 0x4ade80, ME: 0x86efac, IP: 0x65a30d, WM: 0x84cc16, RA: 0xd97706,
  SE: 0xef4444, TS: 0xf87171, ST: 0xdc2626, NAS: 0xb91c1c, ED: 0xfb7185, TAPE: 0x9f1239,
  SSD: 0x94a3b8, RAM: 0x64748b,
  SSL: 0xeab308, IDS: 0xca8a04, IPS: 0xa16207,
  PJ: 0xf97316, SB: 0xfb923c,
};
export const TYPE_LABEL = {
  C: 'คอมพิวเตอร์', AIO: 'All in One', NB: 'โน้ตบุ๊ก', TB: 'แท็บเล็ต', M: 'จอภาพ', ML: 'จอ LED', U: 'UPS', PL: 'เลเซอร์พรินเตอร์',
  PC: 'พรินเตอร์สี', DP: 'ดอทเมตริกซ์', PB: 'พิมพ์สมุดคู่ฝาก', PT: 'พิมพ์บาร์โค้ด', SC: 'สแกนเนอร์', SW: 'Switch', SE: 'Server',
  SSD: 'SSD', RAM: 'RAM', R: 'Router', H: 'Hub', NAS: 'NAS',
  AP: 'Access Point', FW: 'Firewall', AC: 'Access Control', FH: 'Firewall', FO: 'Firewall', RO: 'Router', EX: 'External Disk',
  ED: 'External Disk', RAD: 'RAM', B: 'RAM', PD: 'เครื่องพิมพ์', W: 'UPS', CAM: 'กล้อง', TV: 'โทรทัศน์', TE: 'อุปกรณ์ TE', VW: 'Video Wall', VP: 'Video Processor', SL: 'ชุดไฟเวที', VDO: 'อุปกรณ์วิดีโอ', MAC: 'คอมพิวเตอร์ Mac', CON: 'อุปกรณ์ CON',
};
/** สีของประเภทที่ไม่อยู่ในตาราง: คำนวณจากรหัส ให้ได้สีเดิมทุกครั้ง */
export function typeColor(code) {
  if (TYPE_COLORS[code] !== undefined) return TYPE_COLORS[code];
  let h = 0;
  for (const ch of String(code)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const s = 0.65, l = 0.55, a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}
export const typeColorCss = (code) => `#${typeColor(code).toString(16).padStart(6, '0')}`;
