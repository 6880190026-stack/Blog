import { config } from './config.js';
import { migrate, pool } from './db.js';
import { store } from './storage.js';
import { bootstrapAdmin, cleanupSessions } from './auth.js';
import { createApp } from './app.js';
import { archiveSoon, logSystemStart } from './audit-archive.js';

async function main() {
  await migrate();
  await store.init();
  await bootstrapAdmin();
  await logSystemStart().catch((e) => console.error('system_started', e.message));
  archiveSoon();
  const server = createApp().listen(config.port, () => console.log(`CCTV 3D พร้อมใช้งานที่พอร์ต ${config.port}`));
  const timer = setInterval(() => cleanupSessions().catch((e) => console.error('session cleanup', e)), 3600 * 1000);
  const stop = () => {
    clearInterval(timer);
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => {
  console.error('เริ่มระบบไม่สำเร็จ:', e.message);
  process.exit(1);
});
