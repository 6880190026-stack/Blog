// AA-01 / AA-05: ตรวจความถูกต้องของ hash chain และส่งสำเนา Audit Log ไปถังเก็บแบบล็อกระยะเวลา
//   ส่งเป็นชุดตามลำดับ chain_seq (JSON Lines หนึ่งแถวต่อบรรทัด มี hash ของแต่ละแถว) เฉพาะแถวก่อนวันนี้ (เวลาไทย)
//   ชื่อไฟล์: audit-archive/<ปี>/<เดือน>/<วันที่ส่ง>-<seq แรก>-<seq สุดท้าย>.jsonl
//   ถังที่ตั้ง Retention ไว้จะไม่ยอมให้ลบหรือเขียนทับไฟล์จนครบกำหนด (ตั้งใน deploy/gcp/setup.sh)
import crypto from 'node:crypto';
import { q, tx } from './db.js';
import { config } from './config.js';
import { store, makeStore } from './storage.js';

const PREFIX = 'audit-archive';
const BATCH = 20000;
let archiveStore = null;
const target = () => {
  if (!archiveStore) archiveStore = config.auditArchiveBucket ? makeStore({ ...config.storage, bucket: config.auditArchiveBucket }) : store;
  return archiveStore;
};

/** ตรวจ hash chain ทั้งตาราง คืน { ok, total, broken: [{seq, id, reason}] } */
export async function verifyChain({ limit = 20 } = {}) {
  const r = await q(`WITH c AS (
      SELECT a.id, a.chain_seq, a.hash, a.prev_hash, audit_row_digest(a.prev_hash, a) AS calc,
        lag(a.hash) OVER (ORDER BY a.chain_seq) AS lh, lag(a.chain_seq) OVER (ORDER BY a.chain_seq) AS ls
      FROM audit_log a)
    SELECT (SELECT count(*)::int FROM c) AS total,
      (SELECT coalesce(json_agg(x ORDER BY x.seq), '[]') FROM (
        SELECT chain_seq AS seq, id, CASE WHEN hash <> calc THEN 'ข้อมูลในแถวไม่ตรงกับค่าแฮช (ถูกแก้ไข)'
          WHEN coalesce(lh, '') <> prev_hash THEN 'ลำดับขาดหาย (แถวก่อนหน้าถูกลบหรือแทรก)'
          ELSE 'ลำดับ chain_seq ไม่ต่อเนื่อง' END AS reason
        FROM c WHERE hash <> calc OR coalesce(lh, '') <> prev_hash OR (ls IS NOT NULL AND chain_seq <> ls + 1) OR (ls IS NULL AND chain_seq <> 1)
        ORDER BY chain_seq LIMIT ${Number(limit)}) x) AS broken`);
  const { total, broken } = r.rows[0];
  return { ok: broken.length === 0, total, broken, checkedAt: new Date().toISOString() };
}

/** ส่งสำเนาแถวที่ยังไม่ได้ส่ง (ก่อนวันนี้ตามเวลาไทย) คืนจำนวนแถวที่ส่ง */
export async function archiveAuditLog({ now = new Date() } = {}) {
  let sent = 0;
  for (;;) {
    const n = await tx(async (c) => {
      const lock = (await c.query('SELECT pg_try_advisory_xact_lock(424244) AS ok')).rows[0].ok;
      if (!lock) return 0;
      const last = (await c.query('SELECT coalesce(max(last_seq), 0)::bigint AS s FROM audit_archives')).rows[0].s;
      const rows = (await c.query(`SELECT * FROM audit_log WHERE chain_seq > $1
          AND at < (date_trunc('day', $2::timestamptz AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')
        ORDER BY chain_seq LIMIT ${BATCH}`, [last, now])).rows;
      if (!rows.length) return 0;
      // ต้องต่อเนื่องจากชุดก่อน: ถ้ามีแถวที่ seq ถัดไปยังเป็นของวันนี้ หยุดที่ก่อนหน้านั้น
      let end = 0;
      while (end < rows.length && Number(rows[end].chain_seq) === Number(last) + end + 1) end++;
      const batch = rows.slice(0, end);
      if (!batch.length) return 0;
      const body = Buffer.from(batch.map((a) => JSON.stringify(a)).join('\n') + '\n', 'utf8');
      const sha = crypto.createHash('sha256').update(body).digest('hex');
      const first = batch[0].chain_seq, lastSeq = batch[batch.length - 1].chain_seq;
      const day = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
      const key = `${PREFIX}/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}-${first}-${lastSeq}.jsonl`;
      await target().put(key, body, 'application/x-ndjson');
      await c.query('INSERT INTO audit_archives (first_seq, last_seq, rows, last_hash, object_key, sha256) VALUES ($1,$2,$3,$4,$5,$6)',
        [first, lastSeq, batch.length, batch[batch.length - 1].hash, key, sha]);
      return batch.length;
    });
    sent += n;
    if (n < BATCH) return sent;
  }
}

/** เรียกได้บ่อย: ส่งสำเนาไม่เกินชั่วโมงละครั้งต่อ instance (Cloud Run ให้ CPU เฉพาะตอนมีคำขอ จึงทำระหว่างคำขอ) */
let lastTry = 0;
export function archiveSoon() {
  if (Date.now() - lastTry < 3600 * 1000) return;
  lastTry = Date.now();
  archiveAuditLog().catch((e) => console.error('audit archive', e.message));
}

export async function archiveStatus() {
  const r = (await q(`SELECT (SELECT row_to_json(a) FROM (SELECT * FROM audit_archives ORDER BY id DESC LIMIT 1) a) AS last,
      (SELECT count(*)::int FROM audit_archives) AS batches,
      (SELECT count(*)::int FROM audit_log WHERE chain_seq > coalesce((SELECT max(last_seq) FROM audit_archives), 0)) AS pending,
      (SELECT min(at) FROM audit_log WHERE chain_seq > coalesce((SELECT max(last_seq) FROM audit_archives), 0)) AS oldest_pending`)).rows[0];
  return {
    destination: config.auditArchiveBucket ? `gs://${config.auditArchiveBucket}/${PREFIX}/` : `${config.storage.bucket} › ${PREFIX}/`,
    retentionBucket: !!config.auditArchiveBucket,
    batches: r.batches, pending: r.pending, oldestPending: r.oldest_pending,
    last: r.last ? { archivedAt: r.last.archived_at, firstSeq: r.last.first_seq, lastSeq: r.last.last_seq, rows: r.last.rows, objectKey: r.last.object_key, sha256: r.last.sha256 } : null,
  };
}

/** AA-08: บันทึกการเริ่มระบบพร้อม commit / revision ที่ deploy (ตามรอยว่าเวอร์ชันไหนขึ้นเมื่อไร) */
export async function logSystemStart() {
  const revision = process.env.K_REVISION || '';
  const commit = config.appCommit;
  const seen = (await q(`SELECT 1 FROM audit_log WHERE action='system_started' AND target=$1 LIMIT 1`, [revision || commit || 'local'])).rowCount;
  if (seen) return;
  await q(`INSERT INTO audit_log (username, action, target, detail) VALUES ('system', 'system_started', $1, $2)`,
    [revision || commit || 'local', { revision, commit, node: process.version }]);
}
