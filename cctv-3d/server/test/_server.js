// ตัวเริ่มเซิร์ฟเวอร์สำหรับชุดทดสอบ
//   ปกติ: รันฉบับ Node ในโปรเซสเดียวกับการทดสอบ
//   JAVA_SERVER_JAR=../server-java/target/sats-server.jar: รันฉบับ Java แทน (ใช้ชุดทดสอบเดียวกันตรวจว่าทั้งสองฉบับทำงานตรงกัน)
//     ฉบับ Java เริ่มเป็นโปรเซสแยกต่อไฟล์ทดสอบ ใช้ค่า environment ณ ตอนเริ่ม และเปิดเส้นทาง /__test/* สำหรับการทดสอบเท่านั้น
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const isJava = () => !!process.env.JAVA_SERVER_JAR;

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on('error', reject);
});

let current = null;
export async function listen(createApp) {
  if (!isJava()) {
    const server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  }
  const port = await freePort();
  const jar = path.resolve(HERE, '..', process.env.JAVA_SERVER_JAR);
  const child = spawn('java', ['-XX:TieredStopAtLevel=1', '-jar', jar], {
    env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', PORT: String(port), SATS_TEST_ENDPOINTS: '1',
      PUBLIC_DIR: path.resolve(HERE, '..', 'public'), MIGRATIONS_DIR: path.resolve(HERE, '..', 'src', 'migrations'), FONTS_DIR: path.resolve(HERE, '..', 'assets', 'fonts') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; if (process.env.JAVA_LOG) process.stdout.write(d); });
  child.stderr.on('data', (d) => { log += d; if (process.env.JAVA_LOG) process.stderr.write(d); });
  const base = `http://127.0.0.1:${port}`;
  const end = Date.now() + 90000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`เซิร์ฟเวอร์ Java หยุดทำงาน:\n${log.slice(-3000)}`);
    try { const r = await fetch(`${base}/api/health`); if (r.status === 200) break; } catch { /* ยังไม่พร้อม */ }
    if (Date.now() > end) { child.kill(); throw new Error(`เซิร์ฟเวอร์ Java ไม่พร้อมใน 90 วินาที:\n${log.slice(-3000)}`); }
    await new Promise((r) => setTimeout(r, 250));
  }
  current = base;
  return { server: { close: () => { child.kill(); }, address: () => ({ port }) }, base };
}

/** ข้อความ SMS ที่ส่งในโหมด console (ฉบับ Java อ่านผ่าน /__test/sms) */
export async function smsBox(local) {
  if (!isJava()) return local;
  return (await (await fetch(`${current}/__test/sms`)).json()).map((m) => ({ ...m, at: new Date(m.at) }));
}
/** เปลี่ยนค่าตั้งระหว่างทดสอบ (ฉบับ Node แก้ config ตรง ฉบับ Java ผ่าน /__test/config) */
export async function setConfig(local, patch) {
  Object.assign(local, patch);
  if (isJava()) await fetch(`${current}/__test/config`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cctv3d' }, body: JSON.stringify(patch) });
}
