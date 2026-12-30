package th.go.treasury.sats.cli;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import th.go.treasury.sats.SatsApplication;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Storage;

/**
 * คำสั่งดูแลระบบ — แปลงจาก src/cli.js · รัน: java -jar sats-server.jar cli <คำสั่ง> …
 * ใช้ API ของแอปเองผ่าน localhost จึงผ่านการตรวจแบบเดียวกับหน้าเว็บ
 *   create-admin <username> "<ชื่อ>"   (รหัสผ่านจาก NEW_ADMIN_PASSWORD)
 *   disable-user <username> · reset-mfa <username>
 *   import-plan <prefix> --site --province --name --floors --width --depth
 *   import-batch <prefix> [--only A,B] [--reassign-ip] · import-geometry <prefix> [--only A,B]
 *   import-software <key> · retire-tags <key.json> · software-rematch · software-link <Sticker>=<เลขครุภัณฑ์> … [--note]
 * คำสั่งที่เรียก API ใช้บัญชี CLI_USERNAME + NEW_ADMIN_PASSWORD
 */
public final class Cli {
  private Cli() {}
  static List<String> rest = List.of();
  static int exitCode = 0;
  static String flag(String name, String def) { int i = rest.indexOf("--" + name); return i >= 0 && i + 1 < rest.size() ? rest.get(i + 1) : def; }
  static boolean hasFlag(String name) { return rest.contains("--" + name); }
  static void die(String m) { System.err.println("ผิดพลาด: " + m); exitCode = 1; }
  static void log(String m) { System.out.println(m); }
  static String arg(int i) { return i < rest.size() ? rest.get(i) : null; }
  static String cut(String s, int n) { return Js.slice(s == null ? "" : s, n); }

  public static int run(String[] args) {
    String cmd = args.length > 0 ? args[0] : "";
    rest = Arrays.asList(Arrays.copyOfRange(args, Math.min(1, args.length), args.length));
    try {
      Db.init();
      Db.migrate();
      switch (cmd) {
        case "create-admin" -> createAdmin(arg(0), arg(1));
        case "disable-user" -> disableUser(arg(0));
        case "reset-mfa" -> resetMfa(arg(0));
        case "import-plan" -> importPlan(arg(0));
        case "import-batch" -> importBatch(arg(0));
        case "import-software" -> importSoftware(arg(0));
        case "retire-tags" -> retireTags(arg(0));
        case "import-geometry" -> importGeometry(arg(0));
        case "software-link" -> softwareLink();
        case "software-rematch" -> {
          try (Api api = session()) {
            Object r = Js.get(api.call("POST", "/api/v1/software/rematch", Map.of()), "data");
            log("จับคู่ซอฟต์แวร์กับเครื่องใหม่: ตรวจ " + Js.string(Js.get(r, "checked")) + " รายการ ผูกเพิ่ม " + Js.string(Js.get(r, "linked")));
          }
        }
        default -> die("คำสั่งที่มี: create-admin, disable-user, reset-mfa, import-plan, import-batch, import-software, retire-tags, import-geometry, software-rematch, software-link");
      }
    } catch (Exception e) {
      die(e.getMessage());
    }
    return exitCode;
  }

  // ------------------------------------------------------------------ บัญชีผู้ใช้ (ตรงกับฐานข้อมูล)
  static void createAdmin(String username, String display) {
    String pw = Config.env("NEW_ADMIN_PASSWORD", "");
    if (username == null || !username.matches("^[A-Za-z0-9._-]{3,40}$")) { die("ชื่อผู้ใช้ใช้ A–Z 0–9 . _ - ยาว 3–40 ตัว"); return; }
    String bad = Auth.checkPasswordPolicy(pw);
    if (bad != null) { die("NEW_ADMIN_PASSWORD: " + bad); return; }
    Row r = Db.q("""
        INSERT INTO users (username, display_name, password_hash, role, province_ids) VALUES ($1,$2,$3,'admin',NULL)
          ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', province_ids=NULL, disabled=false,
            display_name=EXCLUDED.display_name RETURNING id, (xmax = 0) AS created""", username, display != null ? display : username, Auth.hashPassword(pw)).first();
    Db.q("DELETE FROM sessions WHERE user_id=$1", r.get("id"));
    Db.q("INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', $1, $2, '{\"role\":\"admin\",\"province_ids\":null}')",
        r.bool("created") ? "user_created" : "user_updated", username);
    log((r.bool("created") ? "สร้าง" : "ปรับปรุง") + "ผู้ดูแลส่วนกลาง " + username + " แล้ว (ทุกจังหวัด)");
  }
  static void disableUser(String username) {
    Row r = Db.q("UPDATE users SET disabled=true WHERE username=$1 RETURNING id", username == null ? "" : username).first();
    if (r == null) { die("ไม่พบผู้ใช้ " + username); return; }
    Db.q("DELETE FROM sessions WHERE user_id=$1", r.get("id"));
    Db.q("INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', 'user_disabled', $1, '{}')", username);
    log("ปิดใช้งานบัญชี " + username + " แล้ว");
  }
  static void resetMfa(String username) {
    Row r = Db.q("UPDATE users SET mfa_secret=NULL, mfa_enabled_at=NULL, mfa_last_step=NULL, mfa_recovery=NULL WHERE username=$1 RETURNING id", username == null ? "" : username).first();
    if (r == null) { die("ไม่พบผู้ใช้ " + username); return; }
    Db.q("DELETE FROM sessions WHERE user_id=$1", r.get("id"));
    Db.q("INSERT INTO audit_log (username, action, target, detail) VALUES ('cli', 'user_updated', $1, '{\"mfa_reset\":true}')", username);
    log("ล้าง MFA ของ " + username + " แล้ว ต้องตั้งใหม่ตอนล็อกอินครั้งถัดไป");
  }

  // ------------------------------------------------------------------ เปิดแอปในโปรเซสนี้แล้วเรียก API ผ่าน localhost
  record Part(String name, String filename, String contentType, byte[] data) {}
  static final class Api implements AutoCloseable {
    final ConfigurableApplicationContext ctx;
    final String base;
    final HttpClient http = HttpClient.newHttpClient();
    String cookie = "";
    Api(ConfigurableApplicationContext ctx, int port) { this.ctx = ctx; this.base = "http://127.0.0.1:" + port; }
    Object call(String method, String path, Object body) throws Exception {
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path)).header("X-Requested-With", "cctv3d");
      if (!cookie.isEmpty()) b.header("Cookie", cookie);
      HttpRequest.BodyPublisher pub = HttpRequest.BodyPublishers.noBody();
      if (body instanceof Part p) {
        String boundary = "----sats" + UUID.randomUUID().toString().replace("-", "");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + p.name() + "\"; filename=\"" + p.filename() + "\"\r\nContent-Type: "
            + p.contentType() + "\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(p.data());
        out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
        b.header("Content-Type", "multipart/form-data; boundary=" + boundary);
        pub = HttpRequest.BodyPublishers.ofByteArray(out.toByteArray());
      } else if (body != null) {
        b.header("Content-Type", "application/json");
        pub = HttpRequest.BodyPublishers.ofString(Json.stringify(body));
      }
      HttpResponse<String> res = http.send(b.method(method, pub).build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
      res.headers().firstValue("set-cookie").ifPresent(c -> cookie = c.split(";")[0]);
      Object j = null;
      try { j = Json.parse(res.body()); } catch (Exception e) { /* ไม่ใช่ JSON */ }
      if (res.statusCode() < 200 || res.statusCode() >= 300) throw new RuntimeException(method + " " + path + " → " + res.statusCode() + " " + cut(Json.stringify(j), 2000));
      return j;
    }
    @Override public void close() { ctx.close(); }
  }
  static Api session() throws Exception {
    // CLI เข้าฐานข้อมูลได้โดยตรงอยู่แล้ว จึงไม่บังคับ MFA กับบัญชีชั่วคราวที่ใช้นำเข้า (บัญชีที่ตั้ง MFA ไว้แล้วยังต้องใส่รหัส)
    Config.mfaRoles = List.of();
    Storage.store.init();
    SpringApplication app = new SpringApplication(SatsApplication.class);
    app.setDefaultProperties(Map.of("server.port", "0", "server.address", "127.0.0.1", "spring.main.banner-mode", "off",
        "server.tomcat.max-swallow-size", "-1", "spring.servlet.multipart.enabled", "false", "logging.level.root", "WARN"));
    ConfigurableApplicationContext ctx = app.run();
    int port = ((ServletWebServerApplicationContext) ctx).getWebServer().getPort();
    Api api = new Api(ctx, port);
    try {
      api.call("POST", "/api/auth/login", Map.of("username", Config.env("CLI_USERNAME", ""), "password", Config.env("NEW_ADMIN_PASSWORD", "")));
    } catch (Exception e) {
      api.close();
      throw new RuntimeException("เข้าสู่ระบบด้วย " + Config.env("CLI_USERNAME", "") + " ไม่ได้ (รหัสผ่านใน NEW_ADMIN_PASSWORD ไม่ตรงกับบัญชี) " + cut(e.getMessage(), 200));
    }
    return api;
  }

  static byte[] getObj(String key) { try { return Storage.store.get(key).readAll(); } catch (Exception e) { return null; } }
  static Object getJson(String key) throws Exception {
    byte[] b = Storage.store.get(key).readAll();
    return Json.parse(new String(b, StandardCharsets.UTF_8));
  }
  static void delQuiet(String key) { try { Storage.store.del(key); } catch (Exception e) { /* ไม่มีไฟล์ */ } }
  static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8); }
  static Set<String> only() {
    Set<String> s = new HashSet<>();
    for (String x : flag("only", "").split(",")) if (!x.trim().isEmpty()) s.add(x.trim().toUpperCase());
    return s;
  }

  // ------------------------------------------------------------------ นำเข้าผังและทะเบียน
  static void importPlan(String prefix) throws Exception {
    String site = flag("site", ""), provName = flag("province", ""), name = flag("name", site);
    int floors = Integer.parseInt(flag("floors", "1"));
    double width = Double.parseDouble(flag("width", "40")), depth = Double.parseDouble(flag("depth", "24"));
    if (prefix == null || site.isEmpty() || provName.isEmpty()) { die("ต้องระบุ <prefix> --site --province"); return; }
    try (Api api = session()) { importOne(api, prefix, site, provName, name, floors, width, depth, null); }
  }

  static void importBatch(String prefix) throws Exception {
    if (prefix == null) { die("ต้องระบุ <prefix>"); return; }
    Set<String> only = only();
    List<Object> list = new ArrayList<>();
    for (Object b : Js.list(getJson(prefix + "/manifest.json"))) if (only.isEmpty() || only.contains(Js.string(Js.get(b, "code")).toUpperCase())) list.add(b);
    log("นำเข้า " + list.size() + " อาคาร");
    List<String> failed = new ArrayList<>();
    try (Api api = session()) {
      for (int i = 0; i < list.size(); i++) {
        Object b = list.get(i);
        log("\n[" + (i + 1) + "/" + list.size() + "] " + Js.string(Js.get(b, "code")) + " · " + Js.string(Js.get(b, "province")) + " · " + Js.string(Js.get(b, "name")));
        try {
          importOne(api, prefix + "/" + Js.string(Js.get(b, "dir")), Js.string(Js.get(b, "code")), Js.string(Js.get(b, "province")), Js.string(Js.get(b, "name")),
              (int) Js.num(Js.get(b, "floors")), Js.num(Js.get(b, "width")), Js.num(Js.get(b, "depth")), Js.list(Js.get(b, "levels")));
        } catch (Exception e) { failed.add(Js.string(Js.get(b, "code"))); System.err.println("  ผิดพลาด: " + cut(e.getMessage(), 1500)); }
      }
    }
    log("\nเสร็จ " + (list.size() - failed.size()) + "/" + list.size() + " อาคาร" + (failed.isEmpty() ? "" : " · ไม่สำเร็จ: " + String.join(", ", failed)));
    if (!failed.isEmpty()) exitCode = 1;
    else delQuiet(prefix + "/manifest.json");
  }

  static String num(double d) { return Js.numStr(d); }
  @SuppressWarnings("unchecked")
  static void importOne(Api api, String prefix, String site, String provName, String name, int floors, double width, double depth, List<Object> levels) throws Exception {
    Object prov = Js.list(api.call("GET", "/api/provinces", null)).stream().filter(p -> provName.equals(Js.get(p, "name"))).findFirst().orElse(null);
    if (prov == null) throw new RuntimeException("ไม่พบจังหวัด " + provName);
    Object provId = Js.get(prov, "id");
    Object s = Js.list(api.call("GET", "/api/sites?province=" + Js.string(provId), null)).stream()
        .filter(x -> Js.string(Js.get(x, "code")).equalsIgnoreCase(site)).findFirst().orElse(null);
    if (s == null) {
      s = api.call("POST", "/api/sites", Json.o("province_id", provId, "code", site, "name", name, "floors", floors, "width_m", width, "depth_m", depth));
      log("สร้างอาคาร " + site + " (" + floors + " ชั้น " + num(width) + "×" + num(depth) + " m)");
    } else log("ใช้อาคาร " + site + " ที่มีอยู่ (id " + Js.string(Js.get(s, "id")) + ")");
    String sid = Js.string(Js.get(s, "id"));
    if (levels != null && !levels.isEmpty()) {
      // ชื่อและขนาดแต่ละระดับตามผัง จำนวนชั้นเท่ากับ floors
      Object cur = api.call("GET", "/api/sites/" + sid, null);
      Map<String, Object> reg = Js.map(Js.get(cur, "register"));
      Map<Integer, Object> byFloor = new LinkedHashMap<>(), old = new LinkedHashMap<>();
      for (Object l : levels) byFloor.put((int) Js.num(Js.get(l, "floor")), l);
      List<Object> of = Js.list(reg.get("floors"));
      if (of != null) for (Object f : of) old.put((int) Js.num(Js.get(f, "floor")), f);
      List<Object> nf = new ArrayList<>();
      for (int f = 1; f <= floors; f++) {
        Object l = byFloor.get(f);
        Map<String, Object> o = old.containsKey(f) ? new LinkedHashMap<>(Js.map(old.get(f))) : new LinkedHashMap<>();
        o.put("floor", f);
        o.put("name", Js.truthy(Js.get(l, "name")) ? Js.get(l, "name") : Js.truthy(o.get("name")) ? o.get("name") : "ชั้น " + f);
        o.put("plan_file", Js.truthy(o.get("plan_file")) ? o.get("plan_file") : "F" + f);
        o.put("width_m", Js.get(l, "width_m") != null ? Js.get(l, "width_m") : o.get("width_m") != null ? o.get("width_m") : width);
        o.put("depth_m", Js.get(l, "depth_m") != null ? Js.get(l, "depth_m") : o.get("depth_m") != null ? o.get("depth_m") : depth);
        o.put("elevation_m", o.get("elevation_m") != null ? o.get("elevation_m") : (f - 1) * 4);
        nf.add(o);
      }
      reg.put("floors", nf);
      api.call("PUT", "/api/sites/" + sid + "/register", Json.o("base_version", Js.get(cur, "version"), "register", reg));
      log("ตั้งชื่อ/ขนาด " + floors + " ระดับ: " + String.join(", ", levels.stream().map(l -> Js.string(Js.get(l, "name"))).toList()));
    }
    for (int f = 1; f <= floors; f++) {
      byte[] png = getObj(prefix + "/F" + f + ".png");
      if (png == null) { log("ชั้น " + f + ": ไม่มีไฟล์ผัง ข้าม"); continue; }
      api.call("POST", "/api/sites/" + sid + "/plans/" + f, new Part("file", site + "-F" + f + ".png", "image/png", png));
      log("ชั้น " + f + ": อัปโหลดผังแล้ว");
    }
    // ผนังห้อง (W<n>.json) และช่องโซน (Z<n>.json) ถ้ามี
    for (int f = 1; f <= floors; f++) {
      byte[] w = getObj(prefix + "/W" + f + ".json");
      if (w == null) continue;
      Object segments = Json.parse(new String(w, StandardCharsets.UTF_8));
      try {
        api.call("PUT", "/api/sites/" + sid + "/walls/" + f, Json.o("segments", segments));
        log("ชั้น " + f + ": ผนัง " + Js.list(segments).size() + " เส้น");
      } catch (Exception e) { log("ชั้น " + f + ": อัปโหลดผนังไม่ได้ ข้าม (" + cut(e.getMessage(), 200) + ")"); }
    }
    for (int f = 1; f <= floors; f++) {
      byte[] z = getObj(prefix + "/Z" + f + ".json");
      if (z == null) continue;
      Object zones = Json.parse(new String(z, StandardCharsets.UTF_8));
      try {
        api.call("PUT", "/api/sites/" + sid + "/zones/" + f, Json.o("zones", zones));
        log("ชั้น " + f + ": โซน " + Js.map(zones).size() + " ช่อง");
      } catch (Exception e) { log("ชั้น " + f + ": อัปโหลดช่องโซนไม่ได้ ข้าม (" + cut(e.getMessage(), 200) + ")"); }
    }
    byte[] x = Storage.store.get(prefix + "/register.xlsx").readAll();
    Object r = Js.get(api.call("POST", "/api/v1/equipment/import" + (hasFlag("reassign-ip") ? "?reassignIp=true" : ""),
        new Part("file", site + "-register.xlsx", "application/octet-stream", x)), "data");
    log("นำเข้าครุภัณฑ์: ใหม่ " + Js.string(Js.get(r, "created")) + " · ปรับปรุง " + Js.string(Js.get(r, "updated")) + " · ไม่เปลี่ยน " + Js.string(Js.get(r, "unchanged"))
        + " · หน่วยงานใหม่ " + Js.string(Js.get(r, "createdOrgs")) + " · สถานที่ใหม่ " + Js.string(Js.get(r, "createdLocs"))
        + (Js.truthy(Js.get(r, "reassignedIdentifiers")) ? " · ย้าย IP จากเครื่องเดิม " + Js.string(Js.get(r, "reassignedIdentifiers")) : ""));
    delQuiet(prefix + "/register.xlsx");
    for (int f = 1; f <= floors; f++) for (String p : new String[] {"F" + f + ".png", "W" + f + ".json", "Z" + f + ".json"}) delQuiet(prefix + "/" + p);
    log("ลบไฟล์นำเข้าชั่วคราวในถังแล้ว");
  }

  /** เลิกใช้ครุภัณฑ์ตามรายการ {"tags": [...], "reason": "..."}: เอาออกจากผัง แล้วเปลี่ยนเป็น RETIRED (ไม่ลบถาวร) */
  static void retireTags(String key) throws Exception {
    if (key == null) throw new RuntimeException("ระบุไฟล์ในถัง เช่น imports/retire.json");
    Object j = getJson(key);
    List<Object> tags = Js.list(Js.get(j, "tags"));
    Object reason = Js.get(j, "reason");
    if (tags == null || tags.isEmpty() || !Js.truthy(reason)) throw new RuntimeException("ไฟล์ต้องมี tags (รายการ) และ reason");
    int done = 0, skipped = 0;
    try (Api api = session()) {
      for (Object t : tags) {
        String tag = Js.string(t);
        Object hit = Js.list(Js.get(api.call("GET", "/api/v1/equipment?q=" + enc(tag) + "&limit=20", null), "data")).stream()
            .filter(e -> tag.equals(Js.get(e, "assetTag"))).findFirst().orElse(null);
        if (hit == null) { log("ข้าม " + tag + ": ไม่พบในระบบ"); skipped++; continue; }
        String id = Js.string(Js.get(hit, "equipmentId"));
        try {
          if (Js.get(hit, "posFloor") != null) {
            Object d = Js.get(api.call("GET", "/api/v1/equipment/" + id, null), "data");
            api.call("PATCH", "/api/v1/equipment/" + id, Json.o("posFloor", "", "posX", "", "posY", "", "version", Js.get(d, "version")));
          }
          if (!"RETIRED".equals(Js.get(hit, "lifecycleStatus")))
            api.call("POST", "/api/v1/equipment/" + id + "/lifecycle-transitions", Json.o("targetStatus", "RETIRED", "reason", reason));
          log("เลิกใช้ " + tag + " (เดิม " + Js.string(Js.get(hit, "lifecycleStatus")) + ")");
          done++;
        } catch (Exception e) { log("ข้าม " + tag + ": " + cut(e.getMessage(), 300)); skipped++; }
      }
      delQuiet(key);
    }
    log("เลิกใช้ " + done + " รายการ · ข้าม " + skipped);
    if (skipped > 0) exitCode = 1;
  }

  /** อัปโหลดเฉพาะผนังห้องและช่องโซนให้อาคารที่นำเข้าไว้แล้ว ไม่แตะผัง ทะเบียน หรือครุภัณฑ์ */
  static void importGeometry(String prefix) throws Exception {
    if (prefix == null) { die("ต้องระบุ <prefix>"); return; }
    Set<String> only = only();
    List<Object> list = new ArrayList<>();
    for (Object b : Js.list(getJson(prefix + "/manifest.json"))) if (only.isEmpty() || only.contains(Js.string(Js.get(b, "code")).toUpperCase())) list.add(b);
    int walls = 0, zonesN = 0, skipped = 0;
    try (Api api = session()) {
      List<Object> provs = Js.list(api.call("GET", "/api/provinces", null));
      for (Object b : list) {
        String bcode = Js.string(Js.get(b, "code")), bprov = Js.string(Js.get(b, "province"));
        Object prov = provs.stream().filter(p -> bprov.equals(Js.get(p, "name"))).findFirst().orElse(null);
        List<Object> inProv = prov != null ? Js.list(api.call("GET", "/api/sites?province=" + Js.string(Js.get(prov, "id")), null)) : List.of();
        Object s = inProv.stream().filter(x -> Js.string(Js.get(x, "code")).equalsIgnoreCase(bcode)).findFirst().orElse(null);
        if (s == null) {
          // รหัสเดียวกันแต่อยู่จังหวัดอื่น ใช้ได้ถ้ามีอาคารเดียว
          List<Object> any = Js.list(api.call("GET", "/api/sites", null)).stream().filter(x -> Js.string(Js.get(x, "code")).equalsIgnoreCase(bcode)).toList();
          if (any.size() == 1) { s = any.get(0); log(bcode + ": พบในจังหวัด " + Js.string(Js.or(Js.get(s, "province_name"), Js.get(s, "province_id"))) + " (ผังระบุ " + bprov + ")"); }
        }
        if (s == null) {
          String codes = String.join(", ", inProv.stream().map(x -> Js.string(Js.get(x, "code"))).toList());
          log("ข้าม " + bcode + ": ไม่พบอาคารในระบบ" + (prov != null ? " · อาคารในจังหวัด" + bprov + ": " + (codes.isEmpty() ? "(ไม่มี)" : codes) : " · ไม่พบจังหวัด " + bprov));
          skipped++;
          continue;
        }
        String sid = Js.string(Js.get(s, "id"));
        Set<Integer> floors = new HashSet<>();
        List<Object> fl = Js.list(Js.get(Js.get(api.call("GET", "/api/sites/" + sid, null), "register"), "floors"));
        if (fl != null) for (Object f : fl) floors.add((int) Js.num(Js.get(f, "floor")));
        List<Object> plans = Js.list(Js.get(b, "plans"));
        for (Object fo : plans == null ? List.of() : plans) {
          int f = (int) Js.num(fo);
          if (!floors.contains(f)) { log("ข้าม " + bcode + " ชั้น " + f + ": ไม่มีชั้นนี้ในระบบ"); skipped++; continue; }
          for (String[] kind : new String[][] {{"W", "walls", "segments"}, {"Z", "zones", "zones"}}) {
            byte[] o = getObj(prefix + "/" + Js.string(Js.get(b, "dir")) + "/" + kind[0] + f + ".json");
            if (o == null) continue;
            Object body = Json.parse(new String(o, StandardCharsets.UTF_8));
            try {
              api.call("PUT", "/api/sites/" + sid + "/" + kind[1] + "/" + f, Json.o(kind[2], body));
              if (kind[0].equals("W")) walls++; else zonesN++;
            } catch (Exception e) { log("ข้าม " + bcode + " ชั้น " + f + " " + kind[1] + ": " + cut(e.getMessage(), 200)); skipped++; }
          }
        }
        log(bcode + ": เสร็จ");
      }
    }
    log("อัปโหลดผนัง " + walls + " ชั้น · ช่องโซน " + zonesN + " ชั้น · ข้าม " + skipped);
  }

  static void importSoftware(String key) throws Exception {
    if (key == null) throw new RuntimeException("ระบุไฟล์ในถัง เช่น imports/software.xlsx");
    try (Api api = session()) {
      byte[] x = Storage.store.get(key).readAll();
      Object r = Js.get(api.call("POST", "/api/v1/software/import", new Part("file", key.substring(key.lastIndexOf('/') + 1), "application/octet-stream", x)), "data");
      log("นำเข้าซอฟต์แวร์ " + Js.string(Js.get(r, "rows")) + " แถว (ชีต " + String.join(", ", Js.list(Js.get(r, "sheets")).stream().map(Js::string).toList()) + "): ใหม่ "
          + Js.string(Js.get(r, "created")) + " · ปรับปรุง " + Js.string(Js.get(r, "updated")));
      log("ติดตั้งแล้ว " + Js.string(Js.get(r, "installed")) + " · รอติดตั้ง " + Js.string(Js.get(r, "allocated")) + " · ผูกกับเครื่อง " + Js.string(Js.get(r, "linked"))
          + " · มี Sticker แต่ไม่พบเครื่อง " + Js.string(Js.get(r, "unlinked")) + " · IP ต่างจากทะเบียน " + Js.string(Js.get(r, "ipDiffers")));
      List<Object> ign = Js.list(Js.get(r, "ignoredColumns"));
      if (ign != null && !ign.isEmpty()) log("ไม่ได้นำเข้าคอลัมน์รหัสผ่าน: " + String.join(", ", ign.stream().map(Js::string).toList()));
      for (Object e : Js.list(Js.get(r, "errors"))) log("ข้าม " + Js.string(Js.get(e, "row")) + ": " + Js.string(Js.get(e, "message")));
      delQuiet(key);
      log("ลบไฟล์นำเข้าชั่วคราวในถังแล้ว");
    }
  }

  static void softwareLink() throws Exception {
    List<String> pairs = new ArrayList<>();
    for (int i = 0; i < rest.size(); i++) if (rest.get(i).contains("=") && !(i > 0 && rest.get(i - 1).equals("--note"))) pairs.add(rest.get(i));
    if (pairs.isEmpty()) throw new RuntimeException("ระบุ <Sticker>=<เลขครุภัณฑ์>");
    String note = flag("note", "");
    try (Api api = session()) {
      for (String p : pairs) {
        String[] kv = p.split("=", 2);
        String sticker = kv[0].trim(), tag = kv[1].trim();
        List<Object> rows = Js.list(Js.get(api.call("GET", "/api/v1/software?q=" + enc(sticker) + "&limit=50", null), "data")).stream()
            .filter(x -> sticker.equals(Js.get(x, "stickerNo"))).toList();
        if (rows.size() != 1) { log("ข้าม " + sticker + ": พบ " + rows.size() + " รายการ"); exitCode = 1; continue; }
        Map<String, Object> body = Json.o("assetTag", tag);
        if (!note.isEmpty()) {
          List<String> n = new ArrayList<>();
          if (Js.truthy(Js.get(rows.get(0), "note"))) n.add(Js.string(Js.get(rows.get(0), "note")));
          n.add(note);
          body.put("note", String.join(" · ", n));
        }
        Object r = Js.get(api.call("PATCH", "/api/v1/software/" + Js.string(Js.get(rows.get(0), "licenseId")), body), "data");
        log("ผูก " + sticker + " → " + Js.string(Js.get(r, "assetTag")) + " (" + Js.string(Js.or(Js.get(r, "siteCode"), "-")) + " · "
            + Js.string(Js.or(Js.get(r, "provinceName"), "-")) + ") สถานะ " + Js.string(Js.get(r, "status")));
      }
    }
  }
}
