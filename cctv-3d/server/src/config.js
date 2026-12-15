// ค่าตั้งทั้งหมดอ่านจาก environment (ดู deploy/.env.example)
const env = process.env;
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

export const config = {
  port: Number(env.PORT || 8080),
  databaseUrl: env.DATABASE_URL || 'postgres://cctv3d:cctv3d@localhost:5432/cctv3d',
  // ถังเก็บข้อมูล: s3 (S3 API ทุกเจ้า), gcs (Google Cloud Storage) หรือ fs (โฟลเดอร์ในเครื่อง สำหรับทดสอบหรือติดตั้งเล็ก)
  storage: {
    driver: env.STORAGE_DRIVER || 's3',
    bucket: env.S3_BUCKET || env.GCS_BUCKET || 'cctv3d',
    endpoint: env.S3_ENDPOINT || env.GCS_ENDPOINT || undefined,
    region: env.S3_REGION || 'us-east-1',
    accessKeyId: env.S3_ACCESS_KEY || '',
    secretAccessKey: env.S3_SECRET_KEY || '',
    forcePathStyle: bool(env.S3_FORCE_PATH_STYLE, true),
    fsRoot: env.STORAGE_FS_ROOT || './data/bucket',
  },
  cookieSecure: bool(env.COOKIE_SECURE, env.NODE_ENV === 'production'),
  sessionHours: Number(env.SESSION_HOURS || 12),
  trustProxy: env.TRUST_PROXY || false,
  bootstrapAdmin: { username: env.ADMIN_USERNAME || '', password: env.ADMIN_PASSWORD || '' },
  maxPlanBytes: Number(env.MAX_PLAN_MB || 25) * 1024 * 1024,
  maxExcelBytes: Number(env.MAX_EXCEL_MB || 10) * 1024 * 1024,
  gatewayTimeoutMs: Number(env.GATEWAY_TIMEOUT_MS || 8000),
  // ต้นทางที่ Live View เปิดใน iframe ได้ (Gateway ของแต่ละไซต์) คั่นด้วยช่องว่าง
  streamOrigins: env.STREAM_ORIGINS || '',
  // บทบาทที่ต้องใช้ MFA (TOTP) คั่นด้วยจุลภาค ค่าว่าง = ไม่บังคับ (ผู้ที่ตั้ง MFA ไว้แล้วยังต้องใส่รหัสเสมอ)
  mfaRoles: (env.MFA_REQUIRED_ROLES ?? 'admin').split(',').map((x) => x.trim()).filter(Boolean),
  // ถังเก็บสำเนา Audit Log (ตั้ง Retention ไว้ที่ถัง) ว่าง = เก็บในถังหลักใต้ audit-archive/
  auditArchiveBucket: env.AUDIT_ARCHIVE_BUCKET || '',
  appCommit: env.APP_COMMIT || '',
  mfaIssuer: env.MFA_ISSUER || 'CCTV3D กรมธนารักษ์',
};
