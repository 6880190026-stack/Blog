package th.go.treasury.sats.core;

import java.util.Arrays;
import java.util.List;

/** ค่าตั้งทั้งหมดอ่านจาก environment ชื่อเดียวกับฉบับ Node (ดู deploy/.env.example) — แปลงจาก src/config.js */
public final class Config {
  private Config() {}
  public static String env(String k, String def) { String v = System.getenv(k); return v == null ? def : v; }
  public static String env(String k) { return env(k, null); }
  static boolean bool(String v, boolean d) { return v == null || v.isEmpty() ? d : List.of("1", "true", "yes").contains(v.toLowerCase()); }

  public static final int port = Integer.parseInt(env("PORT", "8080"));
  public static final String databaseUrl = env("DATABASE_URL", "postgres://cctv3d:cctv3d@localhost:5432/cctv3d");
  // ถังเก็บข้อมูล: s3 (S3 API ทุกเจ้า), gcs (Google Cloud Storage) หรือ fs (โฟลเดอร์ในเครื่อง)
  public static final String storageDriver = env("STORAGE_DRIVER", "s3");
  public static final String bucket = firstNonBlank(env("S3_BUCKET"), env("GCS_BUCKET"), "cctv3d");
  public static final String storageEndpoint = firstNonBlank(env("S3_ENDPOINT"), env("GCS_ENDPOINT"), null);
  public static final String s3Region = env("S3_REGION", "us-east-1");
  public static final String s3AccessKey = env("S3_ACCESS_KEY", "");
  public static final String s3SecretKey = env("S3_SECRET_KEY", "");
  public static final boolean s3ForcePathStyle = bool(env("S3_FORCE_PATH_STYLE"), true);
  public static final String fsRoot = env("STORAGE_FS_ROOT", "./data/bucket");
  public static final boolean cookieSecure = bool(env("COOKIE_SECURE"), "production".equals(env("NODE_ENV")));
  public static final double sessionHours = Double.parseDouble(env("SESSION_HOURS", "12"));
  public static final String trustProxy = env("TRUST_PROXY", "");
  public static final String adminUsername = env("ADMIN_USERNAME", "");
  public static final String adminPassword = env("ADMIN_PASSWORD", "");
  public static final long maxPlanBytes = (long) (Double.parseDouble(env("MAX_PLAN_MB", "25")) * 1024 * 1024);
  public static final long maxExcelBytes = (long) (Double.parseDouble(env("MAX_EXCEL_MB", "10")) * 1024 * 1024);
  public static final int gatewayTimeoutMs = Integer.parseInt(env("GATEWAY_TIMEOUT_MS", "8000"));
  public static final String streamOrigins = env("STREAM_ORIGINS", "");
  /** บทบาทที่ต้องใช้ MFA (TOTP) ค่าว่าง = ไม่บังคับ */
  public static volatile List<String> mfaRoles = Arrays.stream(env("MFA_REQUIRED_ROLES", "admin").split(",")).map(String::trim).filter(x -> !x.isEmpty()).toList();
  public static final String auditArchiveBucket = env("AUDIT_ARCHIVE_BUCKET", "");
  public static final String appCommit = env("APP_COMMIT", "");
  public static final String mfaIssuer = env("MFA_ISSUER", "CCTV3D กรมธนารักษ์");
  /** โฟลเดอร์หน้าเว็บ (ใช้ชุดเดียวกับฉบับ Node) */
  public static final String publicDir = env("PUBLIC_DIR", "../server/public");
  /** โฟลเดอร์ไฟล์ migration SQL (ใช้ชุดเดียวกับฉบับ Node) */
  public static final String migrationsDir = env("MIGRATIONS_DIR", "../server/src/migrations");
  public static final boolean production = "production".equals(env("NODE_ENV"));

  static String firstNonBlank(String... v) { for (String x : v) if (x != null && !x.isEmpty()) return x; return null; }
}
