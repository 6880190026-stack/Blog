package th.go.treasury.sats.core;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import th.go.treasury.sats.auth.Auth;

/**
 * AA-01 / AA-05: ตรวจ hash chain และส่งสำเนา Audit Log ไปถังเก็บแบบล็อกระยะเวลา — แปลงจาก src/audit-archive.js
 * ค่าแฮชคำนวณโดย trigger ในฐานข้อมูล (migration 014) จึงได้ผลเดียวกันไม่ว่าแอปฉบับไหนเขียน
 * ไฟล์: audit-archive/<ปี>/<เดือน>/<วันที่ส่ง>-<seq แรก>-<seq สุดท้าย>.jsonl
 */
public final class AuditArchive {
  private AuditArchive() {}
  static final String PREFIX = "audit-archive";
  static final int BATCH = 20000;
  private static Storage archiveStore;
  static synchronized Storage target() {
    if (archiveStore == null) archiveStore = Config.auditArchiveBucket.isEmpty() ? Storage.store : Storage.make(Config.auditArchiveBucket);
    return archiveStore;
  }

  /** ตรวจ hash chain ทั้งตาราง คืน { ok, total, broken: [{seq, id, reason}] } */
  public static Map<String, Object> verifyChain(int limit) {
    Row r = Db.q("""
        WITH c AS (
          SELECT a.id, a.chain_seq, a.hash, a.prev_hash, audit_row_digest(a.prev_hash, a) AS calc,
            lag(a.hash) OVER (ORDER BY a.chain_seq) AS lh, lag(a.chain_seq) OVER (ORDER BY a.chain_seq) AS ls
          FROM audit_log a)
        SELECT (SELECT count(*)::int FROM c) AS total,
          (SELECT coalesce(json_agg(x ORDER BY x.seq), '[]') FROM (
            SELECT chain_seq AS seq, id, CASE WHEN hash <> calc THEN 'ข้อมูลในแถวไม่ตรงกับค่าแฮช (ถูกแก้ไข)'
              WHEN coalesce(lh, '') <> prev_hash THEN 'ลำดับขาดหาย (แถวก่อนหน้าถูกลบหรือแทรก)'
              ELSE 'ลำดับ chain_seq ไม่ต่อเนื่อง' END AS reason
            FROM c WHERE hash <> calc OR coalesce(lh, '') <> prev_hash OR (ls IS NOT NULL AND chain_seq <> ls + 1) OR (ls IS NULL AND chain_seq <> 1)
            ORDER BY chain_seq LIMIT """ + " " + limit + ") x) AS broken").first();
    List<Object> broken = r.list("broken");
    return Json.o("ok", broken.isEmpty(), "total", r.get("total"), "broken", broken, "checkedAt", Instant.now());
  }

  /** ส่งสำเนาแถวที่ยังไม่ได้ส่ง (ก่อนวันนี้ตามเวลาไทย) คืนจำนวนแถวที่ส่ง */
  public static int archiveAuditLog(Instant now) {
    int sent = 0;
    while (true) {
      int n = Db.tx(c -> {
        if (!c.query("SELECT pg_try_advisory_xact_lock(424244) AS ok").first().bool("ok")) return 0;
        String last = c.query("SELECT coalesce(max(last_seq), 0)::bigint AS s FROM audit_archives").first().s("s");
        List<Row> rows = c.query("""
            SELECT * FROM audit_log WHERE chain_seq > $1
              AND at < (date_trunc('day', $2::timestamptz AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')
            ORDER BY chain_seq LIMIT """ + " " + BATCH, last, now).rows();
        if (rows.isEmpty()) return 0;
        long lastN = Long.parseLong(last);
        int end = 0;
        while (end < rows.size() && Long.parseLong(rows.get(end).s("chain_seq")) == lastN + end + 1) end++;
        List<Row> batch = rows.subList(0, end);
        if (batch.isEmpty()) return 0;
        StringBuilder sb = new StringBuilder();
        for (Row a : batch) sb.append(Json.stringify(a)).append('\n');
        byte[] body = sb.toString().getBytes(StandardCharsets.UTF_8);
        String sha = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(body));
        String first = batch.get(0).s("chain_seq"), lastSeq = batch.get(batch.size() - 1).s("chain_seq");
        String day = DateTimeFormatter.ISO_LOCAL_DATE.withZone(ZoneId.of("Asia/Bangkok")).format(now);
        String key = PREFIX + "/" + day.substring(0, 4) + "/" + day.substring(5, 7) + "/" + day + "-" + first + "-" + lastSeq + ".jsonl";
        target().put(key, body, "application/x-ndjson");
        c.query("INSERT INTO audit_archives (first_seq, last_seq, rows, last_hash, object_key, sha256) VALUES ($1,$2,$3,$4,$5,$6)",
            first, lastSeq, batch.size(), batch.get(batch.size() - 1).get("hash"), key, sha);
        return batch.size();
      });
      sent += n;
      if (n < BATCH) return sent;
    }
  }

  private static volatile long lastTry = 0;
  /** เรียกได้บ่อย: ส่งสำเนาไม่เกินชั่วโมงละครั้งต่อ instance (ทำระหว่างคำขอ ไม่บล็อกคำตอบ) */
  public static void archiveSoon() {
    if (System.currentTimeMillis() - lastTry < 3600 * 1000) return;
    lastTry = System.currentTimeMillis();
    Thread.startVirtualThread(() -> {
      try { archiveAuditLog(Instant.now()); } catch (Exception e) { System.err.println("audit archive " + e.getMessage()); }
    });
  }

  public static Map<String, Object> archiveStatus() {
    Row r = Db.q("""
        SELECT (SELECT row_to_json(a) FROM (SELECT * FROM audit_archives ORDER BY id DESC LIMIT 1) a) AS last,
          (SELECT count(*)::int FROM audit_archives) AS batches,
          (SELECT count(*)::int FROM audit_log WHERE chain_seq > coalesce((SELECT max(last_seq) FROM audit_archives), 0)) AS pending,
          (SELECT min(at) FROM audit_log WHERE chain_seq > coalesce((SELECT max(last_seq) FROM audit_archives), 0)) AS oldest_pending""").first();
    Map<String, Object> last = r.map("last");
    return Json.o(
        "destination", !Config.auditArchiveBucket.isEmpty() ? "gs://" + Config.auditArchiveBucket + "/" + PREFIX + "/" : Config.bucket + " › " + PREFIX + "/",
        "retentionBucket", !Config.auditArchiveBucket.isEmpty(),
        "batches", r.get("batches"), "pending", r.get("pending"), "oldestPending", r.get("oldest_pending"),
        "last", last == null ? null : Json.o("archivedAt", last.get("archived_at"), "firstSeq", last.get("first_seq"), "lastSeq", last.get("last_seq"),
            "rows", last.get("rows"), "objectKey", last.get("object_key"), "sha256", last.get("sha256")));
  }

  /** AA-08: บันทึกการเริ่มระบบพร้อม commit / revision ที่ deploy */
  public static void logSystemStart() {
    String revision = Config.env("K_REVISION", "");
    String commit = Config.appCommit;
    String t = !revision.isEmpty() ? revision : !commit.isEmpty() ? commit : "local";
    if (Db.q("SELECT 1 FROM audit_log WHERE action='system_started' AND target=$1 LIMIT 1", t).rowCount() > 0) return;
    Db.q("INSERT INTO audit_log (username, action, target, detail) VALUES ('system', 'system_started', $1, $2)",
        t, Json.o("revision", revision, "commit", commit, "runtime", "java " + System.getProperty("java.version")));
  }
  static { Auth.class.getName(); }
}
