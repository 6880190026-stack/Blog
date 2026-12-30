package th.go.treasury.sats.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.crypto.generators.SCrypt;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.HttpError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Res;

/**
 * ล็อกอินด้วย session cookie (HttpOnly, SameSite=Strict) รหัสผ่านเก็บแบบ scrypt — แปลงจาก src/auth.js
 * รูปแบบค่าแฮชเหมือนฉบับ Node ทุกตัวอักษร (scrypt$16384$8$1$salt$key) จึงใช้ฐานข้อมูลผู้ใช้ชุดเดิมได้
 */
public final class Auth {
  private Auth() {}
  public static final SecureRandom RND = new SecureRandom();
  static final String COOKIE = "cctv3d_sid";
  /** ลำดับสิทธิ์ของโมดูลผัง CCTV: asset_manager เทียบ operator, auditor เทียบ viewer */
  static final Map<String, Integer> ROLE_RANK = Map.of("viewer", 1, "auditor", 1, "operator", 2, "asset_manager", 2, "admin", 3);
  public static final List<String> ROLES = List.of("viewer", "auditor", "operator", "asset_manager", "admin");

  /** สิทธิ์ของโมดูลทะเบียนสินทรัพย์ (BRD ข้อ 5 และ 20) */
  static final Map<String, Set<String>> PERMS = Map.of(
      "equipment.read", Set.of("admin", "asset_manager", "operator", "auditor", "viewer"),
      "equipment.write", Set.of("admin", "asset_manager"),
      "equipment.lifecycle", Set.of("admin", "asset_manager"),
      "equipment.assign", Set.of("admin", "asset_manager"),
      "equipment.operational", Set.of("admin", "asset_manager", "operator"),
      "refdata.write", Set.of("admin"),
      "audit.read", Set.of("admin", "auditor"),
      "inventory.request", Set.of("admin", "asset_manager", "operator"),
      "inventory.manage", Set.of("admin", "asset_manager"));
  public static boolean hasPerm(Row user, String perm) {
    return user != null && PERMS.getOrDefault(perm, Set.of()).contains(user.s("role"));
  }
  /** requirePerm(perm) ของ API v1 */
  public static Handler requirePerm(String perm) {
    return (req, res) -> {
      if (req.user == null) { res.status(401).json(Json.o("error", Json.o("code", "UNAUTHENTICATED", "message", "กรุณาเข้าสู่ระบบ"))); return; }
      if (!hasPerm(req.user, perm)) res.status(403).json(Json.o("error", Json.o("code", "FORBIDDEN", "message", "สิทธิ์ไม่พอสำหรับคำสั่งนี้")));
    };
  }
  /** requireRole(role) ของ API เดิม */
  public static Handler requireRole(String role) {
    return (req, res) -> {
      if (req.user == null) { res.status(401).json(Json.o("error", "กรุณาเข้าสู่ระบบ")); return; }
      if (ROLE_RANK.getOrDefault(req.user.s("role"), 0) < ROLE_RANK.get(role)) res.status(403).json(Json.o("error", "สิทธิ์ไม่พอสำหรับคำสั่งนี้"));
    };
  }

  // ---------------------------------------------------------------- รหัสผ่าน (scrypt N=16384 r=8 p=1 ยาว 64 ไบต์)
  public static String hashPassword(String pw) {
    byte[] salt = new byte[16];
    RND.nextBytes(salt);
    byte[] key = SCrypt.generate(pw.getBytes(StandardCharsets.UTF_8), salt, 16384, 8, 1, 64);
    return "scrypt$16384$8$1$" + Base64.getEncoder().encodeToString(salt) + "$" + Base64.getEncoder().encodeToString(key);
  }
  public static boolean verifyPassword(String pw, String stored) {
    String[] p = String.valueOf(stored).split("\\$");
    if (p.length != 6 || !p[0].equals("scrypt")) return false;
    byte[] want = Base64.getDecoder().decode(p[5]);
    byte[] got = SCrypt.generate(pw.getBytes(StandardCharsets.UTF_8), Base64.getDecoder().decode(p[4]),
        Integer.parseInt(p[1]), Integer.parseInt(p[2]), Integer.parseInt(p[3]), want.length);
    return MessageDigest.isEqual(want, got);
  }
  public static String checkPasswordPolicy(Object pw) {
    if (!(pw instanceof String s) || s.length() < 10) return "รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร";
    if (s.length() > 200) return "รหัสผ่านยาวเกินไป";
    return null;
  }

  public static String sha(String s) {
    try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8))); }
    catch (Exception e) { throw new RuntimeException(e); }
  }
  public static String randomToken(int bytes) {
    byte[] b = new byte[bytes];
    RND.nextBytes(b);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
  }

  // ---------------------------------------------------------------- session
  public static void createSession(Res res, Object userId) {
    String token = randomToken(32);
    Instant expires = Instant.now().plusMillis((long) (Config.sessionHours * 3600 * 1000));
    Db.q("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)", sha(token), userId, expires);
    res.cookie(COOKIE, token, true, "strict", Config.cookieSecure, expires, null);
  }
  public static void destroySession(Req req, Res res) {
    String t = req.cookie(COOKIE);
    if (t != null) Db.q("DELETE FROM sessions WHERE token_hash=$1", sha(t));
    res.clearCookie(COOKIE);
  }
  /** loadUser: ใส่ req.user ถ้ามี session ที่ยังไม่หมดอายุ */
  public static final Handler loadUser = (req, res) -> {
    String t = req.cookie(COOKIE);
    if (t != null) {
      req.user = Db.q("""
          SELECT u.id, u.username, u.display_name, u.role, u.province_ids FROM sessions s JOIN users u ON u.id=s.user_id
           WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled""", sha(t)).first();
    }
  };
  /** ผู้ใช้เข้าถึงจังหวัดนี้ได้ไหม (province_ids NULL = ทุกจังหวัด) */
  public static boolean canSeeProvince(Row user, Object provinceId) {
    List<Object> p = user.list("province_ids");
    if (p == null) return true;
    for (Object x : p) if (Js.same(x, provinceId)) return true;
    return false;
  }
  public static List<Integer> provinceIds(Row user) {
    List<Object> p = user == null ? null : user.list("province_ids");
    if (p == null) return null;
    List<Integer> out = new ArrayList<>();
    for (Object x : p) out.add(((Number) x).intValue());
    return out;
  }
  /** กัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมี header X-Requested-With: cctv3d ซึ่งฟอร์มจากเว็บอื่นส่งมาไม่ได้ */
  public static final Handler csrfGuard = (req, res) -> {
    if (List.of("GET", "HEAD", "OPTIONS").contains(req.method)) return;
    if (!"cctv3d".equals(req.get("X-Requested-With"))) res.status(403).json(Json.o("error", "คำขอไม่ถูกต้อง (CSRF)"));
  };

  // ---------------------------------------------------------------- จำกัดการล็อกอินผิด: 10 ครั้งต่อ 15 นาที ต่อ IP+ชื่อผู้ใช้
  public static final int LOGIN_MAX_FAILS = 10;
  public static boolean loginBlocked(String key) {
    Row r = Db.q("SELECT count FROM login_attempts WHERE key=$1 AND first_at > now() - interval '15 minutes'", key).first();
    return (r == null ? 0 : r.integer("count")) >= LOGIN_MAX_FAILS;
  }
  public static int loginFailed(String key) {
    return Db.q("""
        INSERT INTO login_attempts (key, count, first_at) VALUES ($1, 1, now())
        ON CONFLICT (key) DO UPDATE SET
          count = CASE WHEN login_attempts.first_at > now() - interval '15 minutes' THEN login_attempts.count + 1 ELSE 1 END,
          first_at = CASE WHEN login_attempts.first_at > now() - interval '15 minutes' THEN login_attempts.first_at ELSE now() END
        RETURNING count""", key).first().integer("count");
  }
  public static void loginOk(String key) { Db.q("DELETE FROM login_attempts WHERE key=$1", key); }

  // ---------------------------------------------------------------- MFA แบบ TOTP (RFC 6238: SHA-1, 30 วินาที, 6 หลัก)
  static final String B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  public static String base32Encode(byte[] buf) {
    int bits = 0, val = 0;
    StringBuilder out = new StringBuilder();
    for (byte bb : buf) {
      val = (val << 8) | (bb & 0xff); bits += 8;
      while (bits >= 5) { out.append(B32.charAt((val >>> (bits - 5)) & 31)); bits -= 5; }
    }
    if (bits > 0) out.append(B32.charAt((val << (5 - bits)) & 31));
    return out.toString();
  }
  public static byte[] base32Decode(String s) {
    String clean = String.valueOf(s).toUpperCase().replaceAll("[^A-Z2-7]", "");
    int bits = 0, val = 0;
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    for (char c : clean.toCharArray()) {
      val = (val << 5) | B32.indexOf(c); bits += 5;
      if (bits >= 8) { out.write((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return out.toByteArray();
  }
  public static String newTotpSecret() { byte[] b = new byte[20]; RND.nextBytes(b); return base32Encode(b); }
  public static String totpAt(String secret, long step) {
    try {
      byte[] msg = java.nio.ByteBuffer.allocate(8).putLong(step).array();
      Mac mac = Mac.getInstance("HmacSHA1");
      mac.init(new SecretKeySpec(base32Decode(secret), "HmacSHA1"));
      byte[] h = mac.doFinal(msg);
      int o = h[h.length - 1] & 15;
      int bin = ((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff);
      return String.format("%06d", bin % 1000000);
    } catch (Exception e) { throw new RuntimeException(e); }
  }
  /** ตรวจรหัส 6 หลัก ยอมเวลาคลาด ±30 วินาที คืนช่วงเวลา (step) ที่ตรง หรือ null; ห้ามใช้ step เดิมซ้ำ */
  public static Long verifyTotp(String secret, String code, Object lastStep) {
    String c = String.valueOf(code == null ? "" : code).replaceAll("\\s", "");
    if (!c.matches("^\\d{6}$")) return null;
    long cur = Math.floorDiv(System.currentTimeMillis(), 30000L);
    for (long step : new long[] {cur - 1, cur, cur + 1}) {
      if (lastStep != null && step <= (long) Js.num(lastStep)) continue;
      if (MessageDigest.isEqual(totpAt(secret, step).getBytes(), c.getBytes())) return step;
    }
    return null;
  }
  /** รหัสสำรอง 8 ชุด รูปแบบ XXXXX-XXXXX (เก็บเฉพาะค่าแฮช) */
  public static List<String>[] newRecoveryCodes() {
    List<String> codes = new ArrayList<>(), hashes = new ArrayList<>();
    for (int i = 0; i < 8; i++) {
      byte[] b = new byte[7];
      RND.nextBytes(b);
      String c = base32Encode(b).substring(0, 10);
      c = c.substring(0, 5) + "-" + c.substring(5);
      codes.add(c);
      hashes.add(sha(c.replace("-", "")));
    }
    @SuppressWarnings("unchecked") List<String>[] out = new List[] {codes, hashes};
    return out;
  }
  public static String recoveryHash(String code) { return sha(String.valueOf(code == null ? "" : code).toUpperCase().replaceAll("[^A-Z2-7]", "")); }
  public static boolean mfaRequired(Row u) { return Config.mfaRoles.contains(u.s("role")) || u.get("mfa_enabled_at") != null; }

  public static void bootstrapAdmin() {
    String username = Config.adminUsername, password = Config.adminPassword;
    int n = Db.q("SELECT count(*)::int AS n FROM users").first().integer("n");
    if (n > 0) return;
    if (username.isEmpty() || password.isEmpty()) {
      System.err.println("ยังไม่มีผู้ใช้ในระบบ: ตั้ง ADMIN_USERNAME และ ADMIN_PASSWORD แล้วเริ่มเซิร์ฟเวอร์ใหม่เพื่อสร้างผู้ดูแลคนแรก");
      return;
    }
    String bad = checkPasswordPolicy(password);
    if (bad != null) throw new IllegalStateException("ADMIN_PASSWORD: " + bad);
    Db.q("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$1,$2,'admin')", username, hashPassword(password));
    System.out.println("สร้างผู้ดูแลระบบคนแรก: " + username);
  }
  public static void cleanupSessions() {
    Db.q("DELETE FROM sessions WHERE expires_at < now()");
    Db.q("DELETE FROM mfa_tickets WHERE expires_at < now()");
    Db.q("DELETE FROM login_attempts WHERE first_at < now() - interval '1 day'");
  }
  /** ใช้ใน guard ที่ต้องโยนข้อผิดพลาด */
  public static HttpError forbidden(String msg) { return new HttpError(403, msg); }
}
