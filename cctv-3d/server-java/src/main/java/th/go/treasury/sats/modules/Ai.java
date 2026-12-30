package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Xlsx;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;
import th.go.treasury.sats.web.Uploads;

/**
 * ฟีเจอร์ AI (FR-48) — เรียกโมเดลผ่าน API รูปแบบ OpenAI (/v1/chat/completions) — แปลงจาก src/ai.js
 * กติกาทุกฟีเจอร์: ตัดข้อมูลอ่อนไหวก่อนส่งให้โมเดล · ผลเป็นฉบับร่างให้ผู้ใช้ยืนยัน · บันทึก Audit · ปิดได้ทันที
 */
public final class Ai {
  private Ai() {}
  public static final List<String> AI_FEATURES = List.of("excel_map", "qa", "summary", "plan_vision", "ticket_triage");
  public static final Map<String, String> FEATURE_TH = Map.of("excel_map", "จับคู่คอลัมน์ Excel", "qa", "ถาม-ตอบทะเบียน", "summary", "สรุปรายงานผู้บริหาร",
      "plan_vision", "อ่านผังที่เป็นภาพ", "ticket_triage", "วิเคราะห์ใบแจ้งปัญหาเครื่อง");

  // ------------------------------------------------------------------ ตัดข้อมูลอ่อนไหว (C-01)
  static final Pattern IP_RE = Pattern.compile("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b");
  static final Pattern MAC_RE = Pattern.compile("\\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\\b", Pattern.CASE_INSENSITIVE);
  static final Pattern EMAIL_RE = Pattern.compile("[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+");
  static final Pattern PHONE_RE = Pattern.compile("(?<!\\d)0\\d{1,2}[-\\s]?\\d{3}[-\\s]?\\d{3,4}(?!\\d)");
  /** แทน IP / MAC / อีเมล / เบอร์โทร ในข้อความด้วยป้ายกำกับ */
  public static String scrub(Object s) {
    String t = Js.string(s);
    t = EMAIL_RE.matcher(t).replaceAll("<อีเมล>");
    t = MAC_RE.matcher(t).replaceAll("<MAC>");
    t = IP_RE.matcher(t).replaceAll("<IP>");
    return PHONE_RE.matcher(t).replaceAll("<โทรศัพท์>");
  }
  static final Pattern SENSITIVE_KEY = Pattern.compile("^(ip|ipAddress|ips|mac|userName|userPosition|licenseAccount|account|phone|email|holder|password|token|gatewayToken|matchNote|username|changedBy|createdBy|updatedBy|requestedBy|approvedBy|displayName)$", Pattern.CASE_INSENSITIVE);
  /** ลบคีย์อ่อนไหวและรหัสภายในออกจากผลลัพธ์ API ก่อนส่งให้โมเดล แล้วตัดข้อความอ่อนไหวที่เหลือ */
  public static Object sanitize(Object v, int depth) {
    if (depth > 6) return null;
    if (v instanceof List<?> l) { List<Object> out = new ArrayList<>(); for (Object x : l.subList(0, Math.min(50, l.size()))) out.add(sanitize(x, depth + 1)); return out; }
    if (v instanceof Map<?, ?> m) {
      Map<String, Object> out = new LinkedHashMap<>();
      for (var e : m.entrySet()) {
        String k = String.valueOf(e.getKey());
        Object x = e.getValue();
        if (SENSITIVE_KEY.matcher(k).find() || k.matches(".*Id$|^id$|.*Uuid$") || x == null || "".equals(x)) continue;
        out.put(k, sanitize(x, depth + 1));
      }
      return out;
    }
    return v instanceof String s ? Js.slice(scrub(s), 300) : v;
  }
  /** ค่าตัวอย่างในคอลัมน์ Excel: ส่งเฉพาะ "รูปแบบ" ไม่ส่งชื่อคนหรือข้อความจริง */
  public static String sampleShape(Object v) {
    String t = Js.string(v).trim();
    if (t.isEmpty()) return null;
    if (IP_RE.matcher(t).find()) return "<IP>";
    if (EMAIL_RE.matcher(t).find()) return "<อีเมล>";
    if (t.matches("^0\\d{8,9}$|^0\\d{1,2}-\\d{3}-\\d{3,4}$")) return "<โทรศัพท์>";
    if (t.matches("^\\d{4}-\\d{2}-\\d{2}.*") || t.matches("^\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}$")) return Js.slice(t, 10);
    if (t.matches("^[A-Za-z0-9.\\-/_:]{1,20}$") && t.matches(".*\\d.*")) return t;
    if (t.matches("^\\d+(\\.\\d+)?$")) return t;
    return "<ข้อความ " + t.codePointCount(0, t.length()) + " ตัวอักษร>";
  }

  // ------------------------------------------------------------------ เรียกโมเดล
  record Conf(String baseUrl, String model, String visionModel, String apiKey, boolean gcpAuth, int timeoutMs) {}
  static Conf conf() {
    String m = Config.env("AI_MODEL", "");
    return new Conf(Config.env("AI_BASE_URL", "").replaceAll("/+$", ""), m, Config.env("AI_VISION_MODEL", m).isEmpty() ? m : Config.env("AI_VISION_MODEL", m),
        Config.env("AI_API_KEY", ""), "gcp".equals(Config.env("AI_AUTH")), Integer.parseInt(Config.env("AI_TIMEOUT_MS", "90000")));
  }
  public static boolean aiConfigured() { Conf c = conf(); return !c.baseUrl().isEmpty() && !c.model().isEmpty(); }
  static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build();
  static String gcpToken; static long gcpExp;
  /** Gemini บน Vertex AI: ใช้ token ของ service account ที่รันแอป (ขอจาก metadata server) */
  static synchronized String gcpToken() throws Exception {
    if (gcpToken != null && System.currentTimeMillis() < gcpExp) return gcpToken;
    HttpResponse<String> res = HTTP.send(HttpRequest.newBuilder(URI.create("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"))
        .header("Metadata-Flavor", "Google").build(), HttpResponse.BodyHandlers.ofString());
    if (res.statusCode() != 200) throw new RuntimeException("ขอ token ของ service account ไม่สำเร็จ (HTTP " + res.statusCode() + ")");
    Map<String, Object> j = Js.map(Json.parse(res.body()));
    gcpToken = Js.string(j.get("access_token"));
    gcpExp = System.currentTimeMillis() + (long) Math.max(60, Js.num(Js.or(j.get("expires_in"), 300)) - 120) * 1000;
    return gcpToken;
  }
  /** ข้อผิดพลาดจากการเรียกโมเดล (แปลงเป็น 502 AI_UNAVAILABLE) */
  public static final class AiException extends RuntimeException { AiException(String m) { super(m); } }
  record Chat(String text, String model, long ms) {}

  /** แยก JSON ก้อนแรกออกจากคำตอบ (บางโมเดลใส่ข้อความหรือ ``` มาด้วย) */
  public static Object parseJson(String text) {
    String t = String.valueOf(text == null ? "" : text).replaceAll("(?i)```(?:json)?", "");
    for (String[] oc : new String[][] {{"{", "}"}, {"[", "]"}}) {
      int a = t.indexOf(oc[0]), b = t.lastIndexOf(oc[1]);
      if (a >= 0 && b > a) { try { return Json.parse(t.substring(a, b + 1)); } catch (Exception e) { /* ลองแบบถัดไป */ } }
    }
    return null;
  }

  static Chat chat(List<Object> messages, boolean json, boolean vision) {
    Conf c = conf();
    String model = vision ? c.visionModel() : c.model();
    long t0 = System.currentTimeMillis();
    try {
      Map<String, Object> body = o("model", model, "messages", messages, "temperature", 0, "stream", false);
      if (json) body.put("response_format", o("type", "json_object"));
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(c.baseUrl() + "/chat/completions")).timeout(Duration.ofMillis(c.timeoutMs()))
          .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(Json.stringify(body)));
      if (c.gcpAuth()) b.header("Authorization", "Bearer " + gcpToken());
      else if (!c.apiKey().isEmpty()) b.header("Authorization", "Bearer " + c.apiKey());
      HttpResponse<String> res = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
      if (res.statusCode() < 200 || res.statusCode() >= 300) throw new RuntimeException("โมเดลตอบกลับ HTTP " + res.statusCode());
      Map<String, Object> j = Js.map(Json.parse(res.body()));
      Object text = Js.get(Js.get(Js.list(Js.get(j, "choices")) == null || Js.list(Js.get(j, "choices")).isEmpty() ? null : Js.list(Js.get(j, "choices")).get(0), "message"), "content");
      if (!(text instanceof String s)) throw new RuntimeException("โมเดลตอบกลับในรูปแบบที่ไม่รู้จัก");
      return new Chat(s, Js.truthy(Js.get(j, "model")) ? Js.string(Js.get(j, "model")) : model, System.currentTimeMillis() - t0);
    } catch (java.net.http.HttpTimeoutException e) {
      throw new AiException("โมเดล AI ตอบช้าเกินกำหนด");
    } catch (Exception e) {
      throw new AiException("เรียกโมเดล AI ไม่สำเร็จ: " + e.getMessage());
    }
  }
  static Map<String, Object> msg(String role, Object content) { return o("role", role, "content", content); }

  // ------------------------------------------------------------------ ตรวจตัวเลขในคำตอบ
  static List<String> numsIn(String s) {
    List<String> out = new ArrayList<>();
    Matcher m = Pattern.compile("\\d[\\d,]*(?:\\.\\d+)?").matcher(s);
    while (m.find()) out.add(m.group().replace(",", "").replaceAll("\\.0+$", ""));
    return out;
  }
  public record Verified(boolean ok, List<String> unknown) {}
  /** ตัวเลขทุกตัวในคำตอบต้องมีอยู่ในข้อมูลต้นทาง (ยกเว้น 0–10 และปี พ.ศ./ค.ศ.) */
  public static Verified numbersVerified(String answer, Object... sources) {
    Set<String> allowed = new HashSet<>();
    for (Object s : sources) allowed.addAll(numsIn(s instanceof String str ? str : Json.stringify(s)));
    Set<String> bad = new LinkedHashSet<>();
    for (String n : numsIn(answer)) if (!allowed.contains(n) && !(Js.num(n) <= 10) && !n.matches("^(19|20|25)\\d{2}$")) bad.add(n);
    return new Verified(bad.isEmpty(), new ArrayList<>(bad));
  }

  // ------------------------------------------------------------------ เครื่องมือของ AI-02 (เรียก API เดิมด้วยสิทธิ์ของผู้ถาม)
  static final List<String> LC = List.of("PLANNED", "ORDERED", "RECEIVED", "IN_STOCK", "DEPLOYED", "IN_MAINTENANCE", "TRANSFERRED", "RETIRED", "DISPOSED");
  static final List<String> OPS = List.of("ONLINE", "OFFLINE", "WARNING", "ERROR", "UNKNOWN");
  static final Map<String, String[]> TOOLS = new LinkedHashMap<>();
  static {
    TOOLS.put("dashboard", new String[] {"ภาพรวมจำนวนครุภัณฑ์ตามสถานะ ประเภท และหมวด", "{}"});
    TOOLS.put("equipment_search", new String[] {"ค้นหา/นับครุภัณฑ์ กรองตามคำค้น จังหวัด สถานะ Life cycle สถานะการทำงาน รหัสประเภท",
        "{\"q\":\"คำค้น\",\"province\":\"ชื่อจังหวัด\",\"lifecycleStatus\":\"" + String.join("|", LC) + "\",\"operationalStatus\":\"" + String.join("|", OPS) + "\",\"equipmentType\":\"รหัสประเภท เช่น C, CAM\"}"});
    TOOLS.put("license_expiry", new String[] {"จำนวน License ที่หมดอายุแล้วและจะหมดใน 30/90 วัน", "{}"});
    TOOLS.put("software_search", new String[] {"ค้นหาทะเบียนซอฟต์แวร์/License ตามชื่อซอฟต์แวร์ ยี่ห้อ หรือจังหวัด", "{\"q\":\"คำค้น\",\"province\":\"ชื่อจังหวัด\"}"});
    TOOLS.put("alerts", new String[] {"อุปกรณ์ที่ดับหรือมีการแจ้งเตือนอยู่ตอนนี้ รายอาคาร", "{}"});
    TOOLS.put("tickets", new String[] {"ใบแจ้งปัญหาเครื่อง (Service Desk): จำนวนตามสถานะ เรื่องค้าง เรื่องเร่งด่วน และรายการล่าสุด",
        "{\"status\":\"OPEN|NEW|IN_PROGRESS|WAITING|RESOLVED|CLOSED\",\"q\":\"คำค้น เช่น เลขครุภัณฑ์ หรือเลขที่ใบแจ้ง\"}"});
  }
  static Object callApi(Req req, String path) throws Exception {
    int port = req.raw.getLocalPort() > 0 ? req.raw.getLocalPort() : Config.port;
    HttpResponse<String> res = HTTP.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
        .header("Cookie", Js.string(req.get("Cookie"))).header("X-Requested-With", "cctv3d").build(), HttpResponse.BodyHandlers.ofString());
    Object j = null;
    try { j = Json.parse(res.body()); } catch (Exception e) { /* ไม่ใช่ JSON */ }
    if (res.statusCode() < 200 || res.statusCode() >= 300) {
      Object e = Js.get(j, "error");
      throw new RuntimeException(Js.truthy(Js.get(e, "message")) ? Js.string(Js.get(e, "message")) : Js.truthy(e) ? Js.string(e) : "HTTP " + res.statusCode());
    }
    return j;
  }
  static String qs(Map<String, Object> m) {
    List<String> p = new ArrayList<>();
    for (var e : m.entrySet()) if (e.getValue() != null && !"".equals(e.getValue())) p.add(e.getKey() + "=" + URLEncoder.encode(Js.string(e.getValue()), StandardCharsets.UTF_8));
    return String.join("&", p);
  }
  static Object runTool(Req req, String name, Object args) throws Exception {
    Map<String, Object> a = Js.map(args) == null ? new LinkedHashMap<>() : Js.map(args);
    java.util.function.BiFunction<Object, Integer, String> str = (v, n) -> Js.slice(Js.string(v).trim(), n);
    String provinceId = "";
    if (Js.truthy(a.get("province"))) {
      Object list = callApi(req, "/api/provinces");
      List<Object> l = Js.list(list) != null ? Js.list(list) : Js.list(Js.get(list, "data"));
      String pv = str.apply(a.get("province"), 80);
      if (l != null) for (Object p : l) { String n = Js.string(Js.get(p, "name")); if (n.contains(pv) || pv.contains(n)) { provinceId = Js.string(Js.get(p, "id")); break; } }
    }
    switch (name) {
      case "dashboard": {
        Map<String, Object> d = Js.map(Js.get(callApi(req, "/api/v1/dashboard"), "data"));
        return o("kpi", d.get("kpi"), "byLifecycle", d.get("byLifecycle"), "byOperational", d.get("byOperational"), "byCategory", d.get("byCategory"), "byType", d.get("byType"));
      }
      case "equipment_search": {
        Map<String, Object> p = o("q", str.apply(a.get("q"), 80), "provinceId", provinceId, "pageSize", 20,
            "lifecycleStatus", LC.contains(Js.string(a.get("lifecycleStatus"))) ? a.get("lifecycleStatus") : "",
            "operationalStatus", OPS.contains(Js.string(a.get("operationalStatus"))) ? a.get("operationalStatus") : "", "equipmentType", str.apply(a.get("equipmentType"), 12));
        Object r = callApi(req, "/api/v1/equipment?" + qs(p));
        Object total = Js.get(Js.get(Js.get(r, "meta"), "pagination"), "total");
        Map<String, Object> filter = new LinkedHashMap<>(p); filter.put("province", Js.or(a.get("province"), ""));
        return o("total", total != null ? total : Js.list(Js.get(r, "data")).size(), "filter", filter, "items", Js.get(r, "data"));
      }
      case "license_expiry": return Js.get(callApi(req, "/api/v1/software/expiry?limit=10"), "data");
      case "software_search": {
        Object r = callApi(req, "/api/v1/software?" + qs(o("q", str.apply(a.get("q"), 80), "provinceId", provinceId, "limit", 20)));
        Object total = Js.get(Js.get(r, "meta"), "total");
        return o("total", total != null ? total : Js.list(Js.get(r, "data")).size(), "items", Js.get(r, "data"));
      }
      case "alerts": return callApi(req, "/api/alerts");
      case "tickets": {
        String st = Js.string(a.get("status")).toUpperCase();
        if (!List.of("NEW", "ASSIGNED", "IN_PROGRESS", "WAITING", "RESOLVED", "CLOSED", "CANCELLED", "OPEN").contains(st)) st = "OPEN";
        Object stats = callApi(req, "/api/v1/tickets/stats");
        Object list = callApi(req, "/api/v1/tickets?" + qs(o("status", st, "q", str.apply(a.get("q"), 60), "limit", 20)));
        List<Object> tickets = new ArrayList<>();
        for (Object t : Js.list(Js.get(list, "data"))) {
          Object eq = Js.get(t, "equipment");
          tickets.add(o("ticketNo", Js.get(t, "ticketNo"), "status", Js.get(t, "statusName"), "category", Js.get(t, "categoryName"), "priority", Js.get(t, "priorityName"),
              "assetTag", Js.or(Js.get(eq, "assetTag"), Js.get(t, "assetTagText")), "equipmentName", Js.get(eq, "equipmentName"), "location", Js.get(eq, "locationName"), "createdAt", Js.get(t, "createdAt")));
        }
        return o("stats", Js.get(stats, "data"), "tickets", tickets);
      }
      default: return null;
    }
  }

  // ------------------------------------------------------------------ Excel (AI-01)
  static List<Map<String, String>> excelTargets(String kind) {
    List<Map<String, String>> out = new ArrayList<>();
    if (kind.equals("software")) { for (var e : Software.SW_LABELS.entrySet()) out.add(Map.of("key", e.getKey(), "label", e.getValue())); return out; }
    for (String[] c : ExcelTh.TH_COLS) if (!c[1].startsWith("_")) out.add(Map.of("key", c[1], "label", c[0]));
    return out;
  }
  static String headerKey(String kind, String text) {
    if (kind.equals("software")) { String k = Software.swHeaderKey(text); return "password".equals(k) ? "__password" : k; }
    return ExcelTh.thHeaderKey(text);
  }
  record Header(Sheet ws, int row, List<Object[]> cells, int score) {}
  /** หาชีตและแถวหัวตาราง: แถวที่มีข้อความมากที่สุดใน 8 แถวแรกของแต่ละชีต (row นับแบบ Excel เริ่ม 1) */
  static Header findHeader(XSSFWorkbook wb) {
    Header best = null;
    for (Sheet ws : wb) {
      for (int r = 0; r <= Math.min(ws.getLastRowNum(), 7); r++) {
        org.apache.poi.ss.usermodel.Row row = ws.getRow(r);
        if (row == null) continue;
        List<Object[]> cells = new ArrayList<>();
        for (Cell c : row) { String t = Xlsx.cellText(c).trim(); if (!t.isEmpty()) cells.add(new Object[] {c.getColumnIndex() + 1, t}); }
        int textual = (int) cells.stream().filter(x -> !((String) x[1]).matches("^[\\d.,\\-/ ]+$")).count();
        if (textual >= 2 && (best == null || textual > best.score())) best = new Header(ws, r + 1, cells, textual);
      }
    }
    return best;
  }
  static XSSFWorkbook loadXlsx(byte[] buf) {
    if (buf == null || buf.length < 2 || buf[0] != 0x50 || buf[1] != 0x4b) throw new ApiError(400, "VALIDATION_ERROR", "ต้องเป็นไฟล์ .xlsx");
    try { return new XSSFWorkbook(new ByteArrayInputStream(buf)); } catch (Exception e) { throw new ApiError(400, "VALIDATION_ERROR", "อ่านไฟล์ Excel ไม่ได้"); }
  }

  // ------------------------------------------------------------------ AI-05 วิเคราะห์ใบแจ้งปัญหาเครื่อง
  public static final Map<String, String> TICKET_CATEGORIES = new LinkedHashMap<>();
  public static final Map<String, String> TICKET_PRIORITY = new LinkedHashMap<>();
  static {
    String[][] c = {{"HARDWARE", "ตัวเครื่อง/อุปกรณ์"}, {"SOFTWARE", "โปรแกรม"}, {"NETWORK", "เครือข่าย/อินเทอร์เน็ต"}, {"PRINTER", "เครื่องพิมพ์"},
        {"ACCOUNT", "บัญชีผู้ใช้/รหัสผ่าน"}, {"POWER", "ไฟฟ้า/UPS"}, {"CCTV", "กล้องวงจรปิด"}, {"OTHER", "อื่น ๆ"}};
    for (String[] x : c) TICKET_CATEGORIES.put(x[0], x[1]);
    TICKET_PRIORITY.put("LOW", "ไม่เร่งด่วน"); TICKET_PRIORITY.put("MEDIUM", "ปกติ"); TICKET_PRIORITY.put("HIGH", "เร่งด่วน"); TICKET_PRIORITY.put("CRITICAL", "วิกฤต (กระทบหลายคน/งานบริการ)");
  }
  public static boolean aiFeatureEnabled(String f) { Row r = Db.q("SELECT enabled FROM ai_settings WHERE feature=$1", f).first(); return r != null && r.bool("enabled"); }
  static final Pattern TAG_LIKE = Pattern.compile("(?<![\\w])[A-Za-z\\u0E01-\\u0E2E]{1,8}[.\\-/]?\\d[\\w.\\-/]{2,}");
  /** อ่านอาการที่ผู้ใช้พิมพ์ (ตัดข้อมูลอ่อนไหวก่อน) แล้วเสนอหมวด ความเร่งด่วน สรุปสั้น และขั้นตอนที่ผู้ใช้ลองทำเองได้อย่างปลอดภัย */
  public static Map<String, Object> triageTicket(String symptom, String typeName, String assetTag) {
    String text = scrub(symptom);
    if (assetTag != null && !assetTag.isEmpty()) text = text.replace(assetTag, "<เลขครุภัณฑ์>");
    text = Js.slice(TAG_LIKE.matcher(text).replaceAll("<รหัส>"), 1500);
    StringBuilder cats = new StringBuilder();
    for (var e : TICKET_CATEGORIES.entrySet()) { if (cats.length() > 0) cats.append(", "); cats.append(e.getKey()).append('=').append(e.getValue()); }
    String tn = Js.slice(scrub(typeName == null ? "" : typeName), 80);
    Chat r = chat(List.of(
        msg("system", "คุณช่วยคัดกรองใบแจ้งปัญหาคอมพิวเตอร์และอุปกรณ์ไอทีของหน่วยงานราชการ ตอบเป็น JSON เท่านั้น\nหมวด: " + cats
            + "\nความเร่งด่วน: LOW=ไม่เร่งด่วน, MEDIUM=ปกติ, HIGH=ใช้งานไม่ได้ 1 เครื่อง, CRITICAL=กระทบหลายคนหรืองานบริการประชาชน"
            + "\ntips = ขั้นตอนที่ผู้ใช้ทั่วไปลองทำเองได้อย่างปลอดภัย 0–4 ข้อ (ห้ามแนะนำให้เปิดฝาเครื่อง แก้ registry ลงโปรแกรมเอง หรือส่งรหัสผ่าน)"
            + "\nรูปแบบ: {\"category\":\"...\",\"priority\":\"...\",\"summary\":\"สรุปอาการ 1 ประโยค\",\"tips\":[\"...\"]}"),
        msg("user", "ประเภทเครื่อง: " + (tn.isEmpty() ? "ไม่ทราบ" : tn) + "\nอาการที่แจ้ง: " + text)), true, false);
    Map<String, Object> j = Js.map(parseJson(r.text()));
    if (j == null) j = new LinkedHashMap<>();
    List<String> tips = new ArrayList<>();
    List<Object> tl = Js.list(j.get("tips"));
    if (tl != null) for (Object t : tl.subList(0, Math.min(4, tl.size()))) { String x = Js.slice(scrub(t).trim(), 160); if (!x.isEmpty()) tips.add(x); }
    return o("category", TICKET_CATEGORIES.containsKey(Js.string(j.get("category"))) ? j.get("category") : "OTHER",
        "priority", TICKET_PRIORITY.containsKey(Js.string(j.get("priority"))) ? j.get("priority") : "MEDIUM",
        "summary", Js.slice(scrub(Js.or(j.get("summary"), "")), 200), "tips", tips, "model", r.model(), "ms", r.ms());
  }

  // ------------------------------------------------------------------ Router
  static boolean central(Req req) { return V1Util.isCentralAdmin(req.user); }
  static boolean allowed(Req req, String f) {
    return switch (f) {
      case "excel_map" -> Auth.hasPerm(req.user, "equipment.write");
      case "qa" -> req.user != null;
      case "summary", "plan_vision" -> central(req);
      case "ticket_triage" -> Auth.hasPerm(req.user, "equipment.operational");
      default -> false;
    };
  }
  static Map<String, Boolean> enabledMap() {
    Map<String, Boolean> m = new HashMap<>();
    for (Row x : Db.q("SELECT feature, enabled FROM ai_settings").rows()) m.put(x.s("feature"), x.bool("enabled"));
    return m;
  }
  static void aiAudit(Req req, String feature, String target, String model, long ms, Map<String, Object> detail) {
    Map<String, Object> d = o("feature", feature, "model", model == null ? "" : model, "ms", ms);
    if (detail != null) d.putAll(detail);
    V1Util.audit(req, o("action", "AI_SUGGEST", "entity", "AI", "target", FEATURE_TH.get(feature) + (target == null || target.isEmpty() ? "" : " · " + target), "detail", d));
  }
  /** แปลงข้อผิดพลาดจากโมเดลเป็น 502 */
  static Handler wrapAi(Handler fn) {
    return (req, res) -> { try { fn.handle(req, res); } catch (AiException e) { throw new ApiError(502, "AI_UNAVAILABLE", e.getMessage()); } };
  }
  static String fmtTh(Object v) {
    double n = Js.num(v);
    if (!Js.isFinite(n)) return Js.string(v);
    if (n == Math.rint(n)) return String.format("%,d", (long) n);
    return String.format("%,.3f", n).replaceAll("0+$", "").replaceAll("\\.$", "");
  }

  public static Router router() {
    Router r = new Router();
    Handler upload = Uploads.single("file", Config.maxExcelBytes), uploadImg = Uploads.single("image", 10L * 1024 * 1024);
    // จำกัด 20 คำขอต่อนาทีต่อผู้ใช้ กันเครื่อง GPU ถูกใช้หนักเกิน
    Map<Object, List<Long>> hits = new java.util.concurrent.ConcurrentHashMap<>();
    Handler rate = (req, res) -> {
      Object k = req.user != null ? req.user.get("id") : req.ip();
      long now = System.currentTimeMillis();
      List<Long> arr = new ArrayList<>(hits.getOrDefault(k, List.of()).stream().filter(t -> now - t < 60000).toList());
      if (arr.size() >= 20) throw new ApiError(429, "AI_RATE_LIMIT", "เรียกใช้ AI ถี่เกินไป กรุณารอสักครู่");
      arr.add(now);
      hits.put(k, arr);
    };
    java.util.function.Function<String, Handler> need = feature -> (req, res) -> {
      if (req.user == null) throw new ApiError(401, "UNAUTHENTICATED", "กรุณาเข้าสู่ระบบ");
      if (!allowed(req, feature)) throw new ApiError(403, "FORBIDDEN", "ไม่มีสิทธิ์ใช้ " + FEATURE_TH.get(feature));
      if (!aiConfigured()) throw new ApiError(503, "AI_NOT_CONFIGURED", "ยังไม่ได้เชื่อมต่อโมเดล AI (ตั้งค่า AI_BASE_URL และ AI_MODEL)");
      if (!Boolean.TRUE.equals(enabledMap().get(feature))) throw new ApiError(409, "AI_DISABLED", "ผู้ดูแลระบบปิดฟีเจอร์ " + FEATURE_TH.get(feature) + " อยู่ ระบบยังทำงานแบบปกติได้ครบ");
    };

    r.get("/status", (req, res) -> {
      Map<String, Boolean> en = enabledMap();
      Conf c = conf();
      Map<String, Object> feats = new LinkedHashMap<>();
      for (String f : AI_FEATURES) feats.put(f, o("name", FEATURE_TH.get(f), "enabled", Boolean.TRUE.equals(en.get(f)), "allowed", allowed(req, f)));
      V1Util.ok(req, res, o("configured", aiConfigured(), "provider", c.gcpAuth() ? "vertex" : "openai-compatible", "model", c.model().isEmpty() ? null : c.model(),
          "visionModel", c.visionModel().isEmpty() ? null : c.visionModel(), "canManage", central(req), "features", feats));
    });

    r.patch("/settings/:feature", (req, res) -> {
      if (!central(req)) throw new ApiError(403, "FORBIDDEN", "เปิด/ปิดฟีเจอร์ AI ได้เฉพาะ Central Admin");
      String f = req.param("feature");
      if (!AI_FEATURES.contains(f)) throw new ApiError(404, "NOT_FOUND", "ไม่พบฟีเจอร์นี้");
      if (!(req.b("enabled") instanceof Boolean en)) throw new ApiError(400, "VALIDATION_ERROR", "enabled ต้องเป็น true/false");
      Db.q("UPDATE ai_settings SET enabled=$2, updated_by=$3, updated_at=now() WHERE feature=$1", f, en, req.user.get("username"));
      V1Util.audit(req, o("action", "UPDATE", "entity", "AiSetting", "recordId", f, "target", FEATURE_TH.get(f), "before", o("enabled", !en), "after", o("enabled", en)));
      V1Util.ok(req, res, o("feature", f, "enabled", en));
    });

    // ---------------------------------------------------------------- AI-01
    r.post("/excel-map", need.apply("excel_map"), rate, upload, wrapAi((req, res) -> {
      String kind = "software".equals(req.b("kind")) ? "software" : "equipment";
      if (kind.equals("software") && !central(req)) throw new ApiError(403, "FORBIDDEN", "นำเข้าทะเบียนซอฟต์แวร์ได้เฉพาะ Central Admin");
      if (req.file == null) throw new ApiError(400, "VALIDATION_ERROR", "ไม่พบไฟล์");
      try (XSSFWorkbook wb = loadXlsx(req.file.buffer())) {
        Header h = findHeader(wb);
        if (h == null) throw new ApiError(422, "TEMPLATE_INVALID", "ไม่พบแถวหัวตารางใน 8 แถวแรก");
        List<Map<String, String>> targets = excelTargets(kind);
        List<Map<String, Object>> cols = new ArrayList<>();
        for (Object[] cell : h.cells()) {
          int index = (Integer) cell[0];
          String header = (String) cell[1];
          String key = headerKey(kind, header);
          List<String> samples = new ArrayList<>();
          for (int rr = h.row() + 1; rr <= Math.min(h.ws().getLastRowNum() + 1, h.row() + 30) && samples.size() < 3; rr++) {
            org.apache.poi.ss.usermodel.Row row = h.ws().getRow(rr - 1);
            String v = sampleShape(row == null ? "" : Xlsx.cellText(row.getCell(index - 1)));
            if (v != null && !samples.contains(v)) samples.add(v);
          }
          cols.add(o("index", index, "header", header, "key", "__password".equals(key) ? null : key, "password", "__password".equals(key), "source", key != null ? "dictionary" : "none", "samples", samples));
        }
        List<Map<String, Object>> unknown = cols.stream().filter(c -> c.get("key") == null && !Boolean.TRUE.equals(c.get("password"))).toList();
        String model = "";
        long ms = 0;
        if (!unknown.isEmpty()) {
          Set<String> used = new HashSet<>();
          for (Map<String, Object> c : cols) if (c.get("key") != null) used.add((String) c.get("key"));
          List<Map<String, String>> free = targets.stream().filter(t -> !used.contains(t.get("key"))).toList();
          StringBuilder prompt = new StringBuilder("จับคู่หัวคอลัมน์ Excel กับช่องข้อมูลของระบบทะเบียน" + (kind.equals("software") ? "ซอฟต์แวร์" : "ครุภัณฑ์") + "\nช่องข้อมูลที่ยังว่าง (key: ความหมาย):\n");
          for (Map<String, String> t : free) prompt.append("- ").append(t.get("key")).append(": ").append(t.get("label")).append('\n');
          prompt.append("คอลัมน์ที่ต้องจับคู่ (ค่าตัวอย่างแสดงเฉพาะรูปแบบ):\n");
          for (Map<String, Object> c : unknown) prompt.append("- คอลัมน์ ").append(c.get("index")).append(": \"").append(Js.slice(scrub(c.get("header")), 60)).append("\" ตัวอย่าง ").append(Json.stringify(c.get("samples"))).append('\n');
          prompt.append("ตอบเป็น JSON เท่านั้น: {\"mapping\":[{\"column\":เลขคอลัมน์,\"key\":\"key หรือ null ถ้าไม่ตรงช่องใด\",\"confidence\":0 ถึง 1}]}\nห้ามใช้ key ซ้ำ ไม่แน่ใจให้ตอบ null");
          Chat out = chat(List.of(msg("system", "คุณช่วยจับคู่หัวคอลัมน์ไฟล์ Excel ภาษาไทยกับช่องข้อมูลของระบบ ตอบเป็น JSON ตามรูปแบบที่กำหนดเท่านั้น"), msg("user", prompt.toString())), true, false);
          model = out.model(); ms = out.ms();
          Object j = parseJson(out.text());
          Set<String> taken = new HashSet<>(used);
          List<Object> mapping = Js.list(Js.get(j, "mapping"));
          if (mapping != null) for (Object m : mapping) {
            double colN = Js.num(Js.get(m, "column"));
            Map<String, Object> c = unknown.stream().filter(x -> ((Integer) x.get("index")) == colN).findFirst().orElse(null);
            String key = Js.get(m, "key") instanceof String s ? s : null;
            if (c == null || key == null || taken.contains(key) || free.stream().noneMatch(t -> t.get("key").equals(key))) continue;
            double conf = Math.max(0, Math.min(1, Js.truthy(Js.num(Js.get(m, "confidence"))) ? Js.num(Js.get(m, "confidence")) : 0));
            taken.add(key);
            c.put("key", key); c.put("source", "ai"); c.put("confidence", conf); c.put("unsure", conf < 0.6);
          }
        }
        List<Object> suggested = new ArrayList<>();
        for (Map<String, Object> c : cols) if ("ai".equals(c.get("source"))) suggested.add(o("header", Js.slice(scrub(c.get("header")), 60), "key", c.get("key"), "confidence", c.get("confidence")));
        aiAudit(req, "excel_map", req.file.originalname(), model, ms, o("kind", kind, "columns", cols.size(), "unknown", unknown.size(), "suggested", suggested));
        V1Util.ok(req, res, o("kind", kind, "sheet", h.ws().getSheetName(), "headerRow", h.row(), "targets", targets, "columns", cols, "model", model.isEmpty() ? null : model));
      }
    }));

    r.post("/excel-map/apply", need.apply("excel_map"), upload, (req, res) -> {
      String kind = "software".equals(req.b("kind")) ? "software" : "equipment";
      if (kind.equals("software") && !central(req)) throw new ApiError(403, "FORBIDDEN", "นำเข้าทะเบียนซอฟต์แวร์ได้เฉพาะ Central Admin");
      if (req.file == null) throw new ApiError(400, "VALIDATION_ERROR", "ไม่พบไฟล์");
      Map<String, Object> mapping;
      try { mapping = Js.map(Json.parse(Js.string(Js.or(req.b("mapping"), "{}")))); if (mapping == null) throw new Exception(); } catch (Exception e) { throw new ApiError(400, "VALIDATION_ERROR", "mapping ไม่ถูกรูปแบบ"); }
      Map<String, String> labels = new HashMap<>();
      for (Map<String, String> t : excelTargets(kind)) labels.put(t.get("key"), t.get("label"));
      List<String> keys = mapping.values().stream().filter(Js::truthy).map(Js::string).toList();
      if (keys.stream().anyMatch(k -> !labels.containsKey(k))) throw new ApiError(400, "VALIDATION_ERROR", "มีช่องข้อมูลที่ไม่รู้จัก");
      if (new HashSet<>(keys).size() != keys.size()) throw new ApiError(400, "VALIDATION_ERROR", "จับคู่ช่องข้อมูลเดียวกันซ้ำหลายคอลัมน์");
      byte[] buf;
      try (XSSFWorkbook wb = loadXlsx(req.file.buffer()); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        Header h = findHeader(wb);
        if (h == null) throw new ApiError(422, "TEMPLATE_INVALID", "ไม่พบแถวหัวตาราง");
        Sheet ws = h.ws();
        // คอลัมน์รหัสผ่าน: ล้างค่าทิ้งทั้งคอลัมน์ (ระบบไม่นำเข้าและไม่เก็บรหัสผ่าน)
        for (Object[] cell : h.cells()) {
          if ("__password".equals(headerKey(kind, (String) cell[1]))) {
            int ci = (Integer) cell[0] - 1;
            for (int rr = h.row() - 1; rr <= ws.getLastRowNum(); rr++) { var row = ws.getRow(rr); if (row != null && row.getCell(ci) != null) row.removeCell(row.getCell(ci)); }
          }
        }
        var hr = ws.getRow(h.row() - 1);
        for (Object[] cell : h.cells()) {
          int ci = (Integer) cell[0];
          Object k = mapping.get(String.valueOf(ci));
          Cell c = hr.getCell(ci - 1);
          if (Js.truthy(k)) { if (c == null) c = hr.createCell(ci - 1); c.setCellValue(labels.get(Js.string(k))); }
          else if (c != null) hr.removeCell(c);
        }
        if (h.row() > 1) {
          for (int rr = 0; rr < h.row() - 1; rr++) { var row = ws.getRow(rr); if (row != null) ws.removeRow(row); }
          ws.shiftRows(h.row() - 1, Math.max(h.row() - 1, ws.getLastRowNum()), -(h.row() - 1));
        }
        if (kind.equals("equipment") && !ws.getSheetName().equals("อุปกรณ์") && wb.getSheet("อุปกรณ์") == null) wb.setSheetName(wb.getSheetIndex(ws), "อุปกรณ์");
        wb.write(out);
        buf = out.toByteArray();
      }
      V1Util.audit(req, o("action", "AI_APPLY", "entity", "AI", "target", FEATURE_TH.get("excel_map") + " · " + req.file.originalname(), "detail", o("feature", "excel_map", "kind", kind, "mapping", mapping)));
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"mapped.xlsx\"");
      res.send(buf);
    });

    // ---------------------------------------------------------------- AI-02
    r.post("/ask", need.apply("qa"), rate, wrapAi((req, res) -> {
      String question = Js.string(req.b("question")).trim();
      if (question.isEmpty() || question.length() > 500) throw new ApiError(400, "VALIDATION_ERROR", "คำถามต้องยาว 1–500 ตัวอักษร");
      String qClean = scrub(question);
      List<Object> hist = Js.list(req.b("history"));
      List<Map<String, Object>> history = new ArrayList<>();
      if (hist != null) for (Object m : hist.subList(Math.max(0, hist.size() - 6), hist.size())) {
        Object role = Js.get(m, "role"), content = Js.get(m, "content");
        if (("user".equals(role) || "assistant".equals(role)) && content instanceof String s && !s.trim().isEmpty()) history.add(msg((String) role, Js.slice(scrub(s), 800)));
      }
      StringBuilder convo = new StringBuilder();
      if (!history.isEmpty()) {
        convo.append("บทสนทนาก่อนหน้า:\n");
        for (Map<String, Object> m : history) convo.append("user".equals(m.get("role")) ? "ผู้ใช้" : "ผู้ช่วย").append(": ").append(m.get("content")).append('\n');
        convo.setLength(convo.length() - 1);
        convo.append("\n\n");
      }
      StringBuilder tools = new StringBuilder();
      for (var e : TOOLS.entrySet()) tools.append("- ").append(e.getKey()).append(": ").append(e.getValue()[0]).append(" · args ").append(e.getValue()[1]).append('\n');
      Chat plan = chat(List.of(
          msg("system", "คุณช่วยเลือกเครื่องมือดึงข้อมูลจากระบบ SATS (ทะเบียนครุภัณฑ์ของกรมธนารักษ์) ตอบเป็น JSON เท่านั้น\nถ้าคำถามล่าสุดเป็นการถามต่อจากบทสนทนาก่อนหน้า ให้เติมเงื่อนไขที่ขาดจากบทสนทนา (เช่น จังหวัด สถานะ ประเภท)\nเครื่องมือ:\n"
              + tools + "รูปแบบคำตอบ: {\"tool\":\"ชื่อเครื่องมือ\",\"args\":{...}} หรือ {\"tool\":\"none\"} ถ้าเป็นคำทักทาย คำถามวิธีใช้ หรือไม่เกี่ยวกับข้อมูลในระบบ"),
          msg("user", convo + "คำถามล่าสุด: " + qClean)), true, false);
      Object p = parseJson(plan.text());
      String tool = TOOLS.containsKey(Js.string(Js.get(p, "tool"))) ? Js.string(Js.get(p, "tool")) : "none";
      if (tool.equals("none")) {
        String answer = "ผมช่วยตอบเรื่องข้อมูลในระบบ SATS ได้ เช่น จำนวนครุภัณฑ์ตามจังหวัดหรือสถานะ อุปกรณ์ที่ดับอยู่ License ที่ใกล้หมดอายุ หรือค้นหาซอฟต์แวร์ ลองพิมพ์ถามได้เลยครับ";
        String model = plan.model();
        long ms = plan.ms();
        try {
          List<Object> msgs = new ArrayList<>();
          msgs.add(msg("system", "คุณคือผู้ช่วยของระบบ SATS (ระบบติดตามครุภัณฑ์อัจฉริยะ กรมธนารักษ์) ตอบภาษาไทยสุภาพ สั้นไม่เกิน 3 ประโยค ห้ามระบุตัวเลขหรือข้อมูลครุภัณฑ์ใด ๆ เพราะคำถามนี้ยังไม่ได้ดึงข้อมูลจากระบบ ถ้าคำถามไม่เกี่ยวกับงานครุภัณฑ์ ให้บอกสุภาพว่าช่วยได้เฉพาะเรื่องในระบบ แล้วยกตัวอย่างคำถามที่ถามได้"));
          msgs.addAll(history);
          msgs.add(msg("user", qClean));
          Chat small = chat(msgs, false, false);
          String t = Js.slice(scrub(small.text()).trim(), 800);
          if (!t.isEmpty() && numbersVerified(t, qClean).ok()) answer = t;
          model = small.model(); ms += small.ms();
        } catch (AiException e) { /* ใช้ข้อความแม่แบบ */ }
        aiAudit(req, "qa", Js.slice(qClean, 80), model, ms, o("question", qClean, "tool", tool, "answer", answer));
        V1Util.ok(req, res, o("answer", answer, "tool", tool, "verified", true, "model", model));
        return;
      }
      Object data;
      try { data = runTool(req, tool, Js.get(p, "args")); } catch (Exception e) { throw new ApiError(400, "AI_TOOL_FAILED", "ดึงข้อมูลไม่สำเร็จ: " + e.getMessage()); }
      Object safe = sanitize(data, 0);
      String ctx = Js.slice(Json.stringify(safe), 8000);
      List<Object> msgs = new ArrayList<>();
      msgs.add(msg("system", "คุณคือผู้ช่วยของระบบ SATS ตอบคำถามเป็นภาษาไทยแบบสนทนา สั้น กระชับ ใช้เฉพาะตัวเลขและข้อมูลที่ให้มาเท่านั้น ห้ามเดาหรือแต่งตัวเลข ถ้าข้อมูลไม่พอให้ตอบว่าไม่พบข้อมูล"));
      msgs.addAll(history);
      msgs.add(msg("user", "คำถาม: " + qClean + "\nข้อมูลจากระบบ (" + TOOLS.get(tool)[0] + "):\n" + ctx));
      Chat ans = chat(msgs, false, false);
      String answer = Js.slice(scrub(ans.text()).trim(), 2000);
      Verified v = numbersVerified(answer, safe, qClean);
      aiAudit(req, "qa", Js.slice(qClean, 80), ans.model(), plan.ms() + ans.ms(), o("question", qClean, "tool", tool, "args", Js.or(Js.get(p, "args"), new LinkedHashMap<>()),
          "answer", Js.slice(answer, 1000), "verified", v.ok(), "unknownNumbers", v.unknown(), "dataSent", Js.slice(ctx, 4000)));
      V1Util.ok(req, res, o("answer", answer, "tool", tool, "toolName", TOOLS.get(tool)[0], "verified", v.ok(), "unknownNumbers", v.unknown(), "model", ans.model()));
    }));

    // ---------------------------------------------------------------- AI-03
    r.get("/summary", need.apply("summary"), rate, wrapAi((req, res) -> {
      Object dash = callApi(req, "/api/v1/dashboard"), exp = callApi(req, "/api/v1/software/expiry?limit=1");
      Object health = null;
      try { health = callApi(req, "/api/v1/health/summary"); } catch (Exception e) { /* ไม่มีผลตรวจ */ }
      Map<String, Object> k = Js.map(Js.get(Js.get(dash, "data"), "kpi"));
      Object ed = Js.get(exp, "data");
      List<Object[]> raw = new ArrayList<>(List.of(
          new Object[] {"ครุภัณฑ์ทั้งหมด (ไม่รวมจำหน่าย)", k.get("totalAssets")}, new Object[] {"ติดตั้งใช้งาน", k.get("deployed")}, new Object[] {"ส่งซ่อม", k.get("inMaintenance")},
          new Object[] {"อุปกรณ์ดับหรือมีการแจ้งเตือน", k.get("offlineAlert")}, new Object[] {"ประกันหมดใน 90 วัน", k.get("warrantyExpiring90d")}, new Object[] {"ประกันหมดแล้ว", k.get("warrantyExpired")},
          new Object[] {"ความครบถ้วนของข้อมูล (%)", k.get("dataCompleteness")}, new Object[] {"สัดส่วนอุปกรณ์ที่ตรวจสถานะได้ (%)", k.get("monitoringCoverage")},
          new Object[] {"License หมดอายุแล้ว", Js.get(ed, "expired")}, new Object[] {"License หมดใน 30 วัน", Js.get(ed, "d30")}));
      List<Object> checks = Js.list(Js.get(Js.get(health, "data"), "checks"));
      if (checks != null) checks.stream().filter(c -> Js.num(Js.get(c, "count")) > 0).limit(8)
          .forEach(c -> raw.add(new Object[] {"ปัญหาที่ตรวจพบ: " + Js.string(Js.or(Js.get(c, "title"), Js.get(c, "code"))), Js.get(c, "count")}));
      List<Map<String, Object>> facts = new ArrayList<>();
      for (Object[] f : raw) if (f[1] != null) facts.add(o("label", scrub(f[0]), "value", f[1]));
      StringBuilder factText = new StringBuilder();
      for (Map<String, Object> f : facts) { if (factText.length() > 0) factText.append('\n'); factText.append("- ").append(f.get("label")).append(": ").append(Js.string(f.get("value"))); }
      Chat out = chat(List.of(msg("system", "เขียนสรุปสถานการณ์ครุภัณฑ์สำหรับผู้บริหารเป็นภาษาไทย 1–2 ย่อหน้า ใช้เฉพาะตัวเลขในรายการที่ให้มา ห้ามคำนวณหรือแต่งตัวเลขใหม่ เน้นเรื่องที่ควรดำเนินการ"),
          msg("user", "ข้อมูล ณ วันนี้:\n" + factText)), false, false);
      String text = Js.slice(scrub(out.text()).trim(), 3000);
      Verified v = numbersVerified(text, facts);
      boolean fallback = !v.ok();
      if (fallback) text = "สรุปจากข้อมูลในระบบ: " + String.join(" · ", facts.stream().map(f -> f.get("label") + " " + fmtTh(f.get("value"))).toList());
      aiAudit(req, "summary", "", out.model(), out.ms(), o("facts", facts.size(), "verified", v.ok(), "unknownNumbers", v.unknown(), "fallback", fallback));
      V1Util.ok(req, res, o("text", text, "facts", facts, "verified", v.ok(), "fallback", fallback, "unknownNumbers", v.unknown(), "model", out.model(), "at", Instant.now()));
    }));

    // ---------------------------------------------------------------- AI-04
    r.post("/plan-points", need.apply("plan_vision"), rate, uploadImg, wrapAi((req, res) -> {
      var f = req.file;
      if (f == null) throw new ApiError(400, "VALIDATION_ERROR", "ไม่พบไฟล์ภาพ");
      byte[] b = f.buffer();
      boolean isPng = b.length > 1 && (b[0] & 0xff) == 0x89 && b[1] == 0x50, isJpg = b.length > 1 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8;
      if (!isPng && !isJpg) throw new ApiError(400, "VALIDATION_ERROR", "รองรับเฉพาะภาพ PNG หรือ JPEG");
      String url = "data:image/" + (isPng ? "png" : "jpeg") + ";base64," + Base64.getEncoder().encodeToString(b);
      Chat out = chat(List.of(
          msg("system", "คุณอ่านผังพื้นอาคารสำนักงาน หาตำแหน่งจุดติดตั้งอุปกรณ์ (ตัวเลขหรือรหัสจุดในวงกลมหรือกรอบเล็ก) และป้ายโซน (เช่น 1A1, 1B2) ตอบเป็น JSON เท่านั้น"),
          msg("user", List.of(o("type", "text", "text", "ตอบรูปแบบ {\"points\":[{\"label\":\"เลขหรือรหัสจุด\",\"x\":0-1,\"y\":0-1}],\"zones\":[{\"label\":\"รหัสโซน\",\"x\":0-1,\"y\":0-1}]} โดย x,y เป็นสัดส่วนจากมุมซ้ายบนของภาพ ไม่ต้องอ่านตารางหรือข้อความอื่น"),
              o("type", "image_url", "image_url", o("url", url))))), true, true);
      Object j = parseJson(out.text());
      java.util.function.Function<Object, List<Object>> clean = arr -> {
        List<Object> outL = new ArrayList<>();
        List<Object> l = Js.list(arr);
        if (l == null) return outL;
        for (Object p : l.subList(0, Math.min(500, l.size()))) {
          String label = Js.slice(Js.string(Js.get(p, "label")).trim(), 20);
          double x = Js.num(Js.get(p, "x")), y = Js.num(Js.get(p, "y"));
          x = Js.round(Math.max(0, Math.min(1, x)) * 10000) / 10000; y = Js.round(Math.max(0, Math.min(1, y)) * 10000) / 10000;
          if (!label.isEmpty() && Js.isFinite(x) && Js.isFinite(y) && label.matches("^[\\p{L}\\p{N}.\\-/]+$") && !IP_RE.matcher(label).find()) outL.add(o("label", label, "x", x, "y", y));
        }
        return outL;
      };
      List<Object> points = clean.apply(Js.get(j, "points")), zones = clean.apply(Js.get(j, "zones"));
      aiAudit(req, "plan_vision", f.originalname(), out.model(), out.ms(), o("bytes", f.size(), "points", points.size(), "zones", zones.size()));
      V1Util.ok(req, res, o("points", points, "zones", zones, "model", out.model()));
    }));
    return r;
  }
}
