package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.inScope;
import static th.go.treasury.sats.modules.V1Util.ok;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Qr;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;

/**
 * แจ้งปัญหาเครื่อง (Service Desk · FR-49) — แปลงจาก src/tickets.js
 * ผู้ใช้ทั่วไปสแกน QR บนสติกเกอร์ → e-form แจ้งปัญหา → ผู้รับ call รับเรื่องและติดตามจนปิดงาน
 * สาธารณะ: /public/qr/:token, /public/qr/:token/tickets, /public/tickets/:publicToken
 * เข้าระบบ: /tickets (meta, stats, alerts, lookup, list, detail, create, patch, work, notes, triage, stickers, qr rotate)
 */
public final class Tickets {
  private Tickets() {}
  public static final Map<String, String> TICKET_STATUS = new LinkedHashMap<>();
  public static final Map<String, List<String>> TICKET_NEXT = new LinkedHashMap<>();
  static final List<String> OPEN = List.of("NEW", "ASSIGNED", "IN_PROGRESS", "WAITING");
  /** รูปแบบการแก้ปัญหา (Flow) · นัด = ต้องมีช่วงเวลานัด · Spare = ต้องวางเครื่องสำรองและนำเครื่องคืน (หรืออนุมัติเปลี่ยนถาวร) ก่อนปิดงาน */
  public static final Map<String, String> RESOLVE_MODE = new LinkedHashMap<>();
  public static final List<String> REMOTE_TOOLS = List.of("VNC", "AnyDesk", "TeamViewer", "Remote Desktop", "อื่นๆ");
  static final Map<String, String> WORK_TIMES = new LinkedHashMap<>();
  static final Map<String, String> WORK_TIME_TH = new LinkedHashMap<>();
  public static final Map<String, String> CHANNEL_TH = new LinkedHashMap<>();
  static {
    String[][] st = {{"NEW", "รอรับเรื่อง"}, {"ASSIGNED", "รับเรื่องแล้ว"}, {"IN_PROGRESS", "กำลังดำเนินการ"}, {"WAITING", "รออะไหล่/รอผู้ใช้"},
        {"RESOLVED", "แก้ไขแล้ว"}, {"CLOSED", "ปิดงาน"}, {"CANCELLED", "ยกเลิก"}};
    for (String[] x : st) TICKET_STATUS.put(x[0], x[1]);
    TICKET_NEXT.put("NEW", List.of("ASSIGNED", "IN_PROGRESS", "RESOLVED", "CANCELLED"));
    TICKET_NEXT.put("ASSIGNED", List.of("IN_PROGRESS", "WAITING", "RESOLVED", "CANCELLED", "NEW"));
    TICKET_NEXT.put("IN_PROGRESS", List.of("WAITING", "RESOLVED", "CANCELLED"));
    TICKET_NEXT.put("WAITING", List.of("IN_PROGRESS", "RESOLVED", "CANCELLED"));
    TICKET_NEXT.put("RESOLVED", List.of("CLOSED", "IN_PROGRESS"));
    TICKET_NEXT.put("CLOSED", List.of());
    TICKET_NEXT.put("CANCELLED", List.of());
    RESOLVE_MODE.put("DIRECT", "แก้ไขได้ทันที (โทรศัพท์/รีโมท/หน้างาน)");
    RESOLVE_MODE.put("APPOINTMENT", "Call นัด (นัดช่างเข้าดำเนินการ)");
    RESOLVE_MODE.put("SPARE", "Call วางเครื่อง Spare");
    RESOLVE_MODE.put("APPOINTMENT_SPARE", "Call นัดวางเครื่อง Spare");
    String[][] wt = {{"vendorNotifiedAt", "vendor_notified_at", "แจ้งผู้รับผิดชอบ"}, {"workStartedAt", "work_started_at", "เริ่มแก้ปัญหา"},
        {"apptStartAt", "appt_start_at", "เริ่มนัดเข้าดำเนินการ"}, {"apptDoneAt", "appt_done_at", "ดำเนินการตามนัดเสร็จ"},
        {"sparePlacedAt", "spare_placed_at", "วางเครื่อง Spare"}, {"deviceReturnedAt", "device_returned_at", "นำเครื่องที่ส่งซ่อมคืน/เก็บ Spare กลับ"},
        {"permanentApprovedAt", "permanent_approved_at", "อนุมัติเปลี่ยนทดแทนถาวร"}, {"fixedAt", "fixed_at", "แก้ปัญหาเสร็จ"}, {"userConfirmedAt", "user_confirmed_at", "ยืนยันผลกับผู้แจ้ง"}};
    for (String[] x : wt) { WORK_TIMES.put(x[0], x[1]); WORK_TIME_TH.put(x[0], x[2]); }
    CHANNEL_TH.put("QR", "สแกน QR"); CHANNEL_TH.put("PHONE", "โทรศัพท์"); CHANNEL_TH.put("WALKIN", "มาติดต่อด้วยตนเอง"); CHANNEL_TH.put("WEB", "เว็บ");
  }
  static boolean hasAppt(Object m) { return "APPOINTMENT".equals(m) || "APPOINTMENT_SPARE".equals(m); }
  static boolean hasSpare(Object m) { return "SPARE".equals(m) || "APPOINTMENT_SPARE".equals(m); }
  static Integer mins(Object a, Object b) {
    if (!(a instanceof Instant x) || !(b instanceof Instant y)) return null;
    return (int) Math.max(0, Math.round((y.toEpochMilli() - x.toEpochMilli()) / 60000.0));
  }
  static final String[] MON = {"ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."};
  /** แบบ toLocaleString('th-TH', {day, month:'short', hour, minute}) เช่น 5 ม.ค. 14:30 */
  static String thTime(Object d) {
    ZonedDateTime z = ((Instant) d).atZone(Th.BKK);
    return z.getDayOfMonth() + " " + MON[z.getMonthValue() - 1] + " " + String.format("%02d:%02d", z.getHour(), z.getMinute());
  }

  /** ขั้นตอนแบบง่ายสำหรับผู้แจ้ง: แจ้งแล้ว → รับเรื่อง → กำลังแก้ไข → แก้ไขเสร็จ (ไม่มีชื่อช่าง/บริษัท/เวลาภายใน) */
  public static List<Map<String, Object>> simpleFlow(Map<String, Object> r) {
    Object status = r.get("status");
    boolean done = "RESOLVED".equals(status) || "CLOSED".equals(status);
    boolean working = done || "IN_PROGRESS".equals(status) || "WAITING".equals(status) || r.get("work_started_at") != null;
    boolean taken = working || !"NEW".equals(status) || r.get("assigned_at") != null;
    boolean spareOut = r.get("spare_placed_at") != null && r.get("device_returned_at") == null && r.get("permanent_approved_at") == null;
    List<String> wn = new ArrayList<>();
    if (r.get("appt_start_at") != null && r.get("appt_done_at") == null) wn.add("นัดช่างเข้าดำเนินการ " + thTime(r.get("appt_start_at")));
    if (spareOut) wn.add("มีเครื่องสำรองให้ใช้ระหว่างส่งซ่อม");
    if ("WAITING".equals(status)) wn.add("รออะไหล่หรือรอข้อมูลจากผู้แจ้ง");
    String workNote = String.join(" · ", wn);
    List<Map<String, Object>> steps = new ArrayList<>(List.of(
        o("key", "REPORTED", "label", "แจ้งเรื่องแล้ว", "done", true, "at", r.get("created_at"), "note", ""),
        o("key", "TAKEN", "label", "เจ้าหน้าที่รับเรื่อง", "done", taken, "at", r.get("assigned_at"), "note", taken ? "" : "รอเจ้าหน้าที่รับเรื่อง"),
        o("key", "WORKING", "label", "กำลังแก้ไข", "done", done, "at", r.get("work_started_at"), "note", working && !done ? (workNote.isEmpty() ? "ช่างกำลังดำเนินการ" : workNote) : ""),
        o("key", "DONE", "label", "แก้ไขเสร็จ", "done", done, "at", r.get("fixed_at") != null ? r.get("fixed_at") : r.get("resolved_at"),
            "note", done ? (spareOut ? "ใช้เครื่องสำรองได้ตามปกติ รอนำเครื่องที่ซ่อมเสร็จมาคืน" : "CLOSED".equals(status) ? "ปิดงานแล้ว"
                : r.get("user_confirmed_at") != null ? "ยืนยันผลกับคุณแล้ว" : "เจ้าหน้าที่จะติดต่อยืนยันผลกับคุณ") : "")));
    if ("CANCELLED".equals(status)) return List.of(steps.get(0), o("key", "CANCELLED", "label", "ยกเลิกเรื่อง", "done", true, "at", r.get("updated_at"), "note", ""));
    int cur = -1;
    for (int i = 0; i < steps.size(); i++) if (!Boolean.TRUE.equals(steps.get(i).get("done"))) { cur = i; break; }
    List<Map<String, Object>> out = new ArrayList<>();
    for (int i = 0; i < steps.size(); i++) {
      Map<String, Object> x = new LinkedHashMap<>(steps.get(i));
      x.put("current", i == cur);
      if (!Boolean.TRUE.equals(x.get("done"))) x.put("at", null);
      out.add(x);
    }
    return out;
  }

  /** ระยะเวลาแต่ละช่วง (นาที) ตามแบบรายงานปัญหาประจำเดือน */
  static Map<String, Object> durations(Row r) {
    return o("toVendor", mins(r.get("created_at"), r.get("vendor_notified_at")),
        "toStart", mins(r.get("vendor_notified_at") != null ? r.get("vendor_notified_at") : r.get("created_at"), r.get("work_started_at")),
        "work", mins(r.get("work_started_at"), r.get("fixed_at")), "appointment", mins(r.get("appt_start_at"), r.get("appt_done_at")),
        "spare", mins(r.get("spare_placed_at"), r.get("device_returned_at")), "total", mins(r.get("created_at"), r.get("fixed_at")));
  }

  static final SecureRandom RND = new SecureRandom();
  public static String token(int n) { byte[] b = new byte[n]; RND.nextBytes(b); return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
  public static String token() { return token(16); }
  static final Pattern TOKEN_RE = Pattern.compile("^[A-Za-z0-9_-]{16,64}$");
  static final Pattern UUID_RE = V1Util.UUID;
  static final Pattern PHONE_RE = Pattern.compile("^[0-9+\\-\\s#()ต่อ.]{0,40}$");
  static String s(Object v) { return Js.s(v); }
  static boolean tok(Object v) { return TOKEN_RE.matcher(Js.string(v)).find(); }
  static boolean uuid(Object v) { return UUID_RE.matcher(Js.string(v)).find(); }

  /** เลขที่ SR-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ 4 หลัก> เช่น SR-6912-0001 */
  public static String nextNo(Db.Q c) {
    ZonedDateTime bkk = Instant.now().atZone(Th.BKK);
    String head = "SR-" + String.valueOf(bkk.getYear() + 543).substring(2) + String.format("%02d", bkk.getMonthValue()) + "-";
    c.query("SELECT pg_advisory_xact_lock(hashtext($1))", head);
    Row last = c.query("SELECT ticket_no FROM service_tickets WHERE ticket_no LIKE $1 ORDER BY ticket_no DESC LIMIT 1", head + "%").first();
    return head + String.format("%04d", last != null ? Integer.parseInt(last.s("ticket_no").substring(head.length())) + 1 : 1);
  }

  static final String EQ_BRIEF = """
      SELECT e.equipment_id, e.asset_tag, e.equipment_name, e.operational_status, e.qr_token, ty.type_name, l.location_name, l.province_id, p.name AS province_name
        FROM equipment e JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
        LEFT JOIN locations l ON l.location_id=e.location_id LEFT JOIN provinces p ON p.id=l.province_id""";
  static Map<String, Object> eqBrief(Row r) {
    if (r == null) return null;
    return o("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "equipmentName", r.get("equipment_name"), "typeName", r.get("type_name"),
        "locationName", r.get("location_name"), "provinceId", r.get("province_id"), "provinceName", r.get("province_name"), "operationalStatus", r.get("operational_status"));
  }
  static String ensureQr(Db.Q c, Object equipmentId) {
    Row cur = c.query("SELECT qr_token FROM equipment WHERE equipment_id=$1", equipmentId).first();
    if (cur == null) return null;
    if (cur.get("qr_token") != null) return cur.s("qr_token");
    return c.query("UPDATE equipment SET qr_token=coalesce(qr_token,$2) WHERE equipment_id=$1 RETURNING qr_token", equipmentId, token()).first().s("qr_token");
  }

  static final String SELECT = """
      SELECT t.*, p.name AS province_name, e.asset_tag, e.equipment_name, e.operational_status, ty.type_name, l.location_name,
          coalesce(nullif(au.display_name,''), au.username) AS assigned_name, coalesce(nullif(cu.display_name,''), cu.username) AS created_by_name,
          coalesce(nullif(pu.display_name,''), pu.username) AS approved_name, se.asset_tag AS spare_asset_tag, se.equipment_name AS spare_name, st.ticket_no AS same_as_no
        FROM service_tickets t LEFT JOIN provinces p ON p.id=t.province_id
        LEFT JOIN users pu ON pu.id=t.approved_by LEFT JOIN equipment se ON se.equipment_id=t.spare_equipment_id
        LEFT JOIN service_tickets st ON st.ticket_id=t.same_as_ticket_id
        LEFT JOIN equipment e ON e.equipment_id=t.equipment_id LEFT JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
        LEFT JOIN locations l ON l.location_id=e.location_id
        LEFT JOIN users au ON au.id=t.assigned_to LEFT JOIN users cu ON cu.id=t.created_by""";
  static Object orEmpty(Object v) { return Js.truthy(v) ? v : null; }
  static Map<String, Object> toApi(Row r, boolean contact) {
    Map<String, Object> work = o("mode", r.get("resolve_mode"), "modeName", RESOLVE_MODE.get(Js.string(r.get("resolve_mode"))), "resolverOrg", r.get("resolver_org"),
        "resolverName", r.get("resolver_name"), "resolverPhone", contact ? r.get("resolver_phone") : (Js.truthy(r.get("resolver_phone")) ? "•••" : ""));
    for (var e : WORK_TIMES.entrySet()) work.put(e.getKey(), orEmpty(r.get(e.getValue())));
    Object cbh = r.get("callback_hours");
    work.putAll(o("spareTag", Js.truthy(r.get("spare_asset_tag")) ? r.get("spare_asset_tag") : Js.truthy(r.get("spare_tag_text")) ? r.get("spare_tag_text") : "",
        "spareEquipmentId", orEmpty(r.get("spare_equipment_id")), "spareName", Js.truthy(r.get("spare_name")) ? r.get("spare_name") : "",
        "permanentDocNo", r.get("permanent_doc_no"), "cause", r.get("cause"), "remark", contact ? r.get("remark") : "", "remoteTool", r.get("remote_tool"),
        "hasServiceSheet", r.get("has_service_sheet"), "callbackHours", cbh,
        "callbackDue", Js.truthy(cbh) ? r.time("created_at").plusMillis((long) (Js.num(cbh) * 3600000)) : null,
        "sameAsTicketId", r.get("same_as_ticket_id"), "sameAsTicketNo", Js.truthy(r.get("same_as_no")) ? r.get("same_as_no") : "",
        "approvedAt", r.get("approved_at"), "approvedName", Js.truthy(r.get("approved_name")) ? r.get("approved_name") : "", "durations", durations(r)));
    return o("ticketId", r.get("ticket_id"), "ticketNo", r.get("ticket_no"), "status", r.get("status"), "statusName", TICKET_STATUS.get(r.s("status")),
        "channel", r.get("channel"), "channelName", CHANNEL_TH.get(r.s("channel")), "category", r.get("category"), "categoryName", Ai.TICKET_CATEGORIES.get(r.s("category")),
        "priority", r.get("priority"), "priorityName", Ai.TICKET_PRIORITY.get(r.s("priority")), "symptom", r.get("symptom"), "resolution", r.get("resolution"),
        "reporterName", r.get("reporter_name"), "reporterUnit", r.get("reporter_unit"),
        "reporterPhone", contact ? r.get("reporter_phone") : (Js.truthy(r.get("reporter_phone")) ? "•••" : ""),
        "equipment", Js.truthy(r.get("equipment_id")) ? o("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "equipmentName", r.get("equipment_name"),
            "typeName", r.get("type_name"), "locationName", r.get("location_name"), "operationalStatus", r.get("operational_status")) : null,
        "assetTagText", r.get("asset_tag_text"), "provinceId", r.get("province_id"), "provinceName", r.get("province_name"),
        "assignedTo", r.get("assigned_to"), "assignedName", r.get("assigned_name"),
        "createdByName", Js.truthy(r.get("created_by_name")) ? r.get("created_by_name") : ("QR".equals(r.get("channel")) ? "ผู้ใช้แจ้งผ่าน QR" : ""),
        "aiSuggestion", orEmpty(r.get("ai_suggestion")), "rowVersion", r.get("row_version"), "work", work,
        "createdAt", r.get("created_at"), "updatedAt", r.get("updated_at"), "assignedAt", r.get("assigned_at"), "resolvedAt", r.get("resolved_at"),
        "closedAt", r.get("closed_at"), "nextStatuses", TICKET_NEXT.getOrDefault(r.s("status"), List.of()));
  }

  /** ตัวจำกัดความถี่แบบหน้าต่างเลื่อน (ต่อ instance) */
  public static Predicate<Object> limiter(int max, long windowMs) {
    Map<Object, List<Long>> hits = new ConcurrentHashMap<>();
    return key -> {
      synchronized (hits) {
        long now = System.currentTimeMillis();
        List<Long> arr = new ArrayList<>(hits.getOrDefault(key, List.of()).stream().filter(t -> now - t < windowMs).toList());
        if (arr.size() >= max) return false;
        arr.add(now);
        hits.put(key, arr);
        if (hits.size() > 5000) hits.entrySet().removeIf(e -> e.getValue().stream().noneMatch(t -> now - t < windowMs));
        return true;
      }
    };
  }

  /** AI-05 แบบมีเพดานเวลา: ถ้าช้าหรือผิดพลาดก็บันทึกเรื่องได้ตามปกติ */
  public static Map<String, Object> tryTriage(String symptom, String typeName, String assetTag, long ms) {
    if (!Ai.aiConfigured() || !Ai.aiFeatureEnabled("ticket_triage")) return null;
    try {
      return CompletableFuture.supplyAsync(() -> Ai.triageTicket(symptom, typeName, assetTag)).get(ms, TimeUnit.MILLISECONDS);
    } catch (Exception e) { return null; }
  }

  static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  static String base(Req req) { return req.protocol() + "://" + req.host(); }
  /** แจ้ง Central Admin ผ่าน webhook (TICKET_NOTIFY_WEBHOOK) · ไม่ส่งชื่อ/เบอร์ผู้แจ้ง · ไม่รอผล ไม่ทำให้การแจ้งล้ม */
  public static void notifyNewTicket(Req req, Row t, Row e) {
    String url = System.getenv("TICKET_NOTIFY_WEBHOOK");
    if (url == null || !url.matches("^(https://|http://127\\.0\\.0\\.1[:/]).*")) return;
    String link = base(req) + "/#/tickets/" + t.s("ticket_id");
    String text = String.join("\n",
        "🛠 ใบแจ้งปัญหาเครื่องใหม่ " + t.s("ticket_no") + " · " + Ai.TICKET_PRIORITY.get(t.s("priority")),
        Ai.TICKET_CATEGORIES.get(t.s("category")) + (e != null ? " · " + e.s("asset_tag") + " " + e.s("equipment_name") : "")
            + (e != null && Js.truthy(e.get("location_name")) ? " · " + e.s("location_name") : "") + (e != null && Js.truthy(e.get("province_name")) ? " (" + e.s("province_name") + ")" : ""),
        "อาการ: " + Js.slice(Ai.scrub(t.get("symptom")).replaceAll("\\s+", " "), 120), "ช่องทาง: " + CHANNEL_TH.get(t.s("channel")) + " · เปิดดู: " + link);
    try {
      HTTP.sendAsync(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(5)).header("Content-Type", "application/json")
          .POST(HttpRequest.BodyPublishers.ofString(Json.stringify(o("text", text)))).build(), HttpResponse.BodyHandlers.discarding())
          .whenComplete((r, er) -> {
            if (er != null) System.err.println("แจ้งเตือน webhook ไม่สำเร็จ: " + er.getMessage());
            else if (r.statusCode() < 200 || r.statusCode() >= 300) System.err.println("แจ้งเตือน webhook ไม่สำเร็จ HTTP " + r.statusCode());
          });
    } catch (Exception ex) { System.err.println("แจ้งเตือน webhook ไม่สำเร็จ: " + ex.getMessage()); }
  }

  record Form(String name, String phone, String unit, String symptom, String category, String priority) {}
  static Form readForm(Map<String, Object> b, boolean requireName) {
    List<Map<String, Object>> errors = new ArrayList<>();
    String name = s(b.get("reporterName")), phone = s(b.get("reporterPhone")), unit = s(b.get("reporterUnit")), symptom = s(b.get("symptom"));
    if (requireName && (name.length() < 2 || name.length() > 150)) errors.add(o("field", "reporterName", "message", "กรอกชื่อผู้แจ้ง 2–150 ตัวอักษร"));
    if (!PHONE_RE.matcher(phone).find()) errors.add(o("field", "reporterPhone", "message", "เบอร์โทรไม่ถูกรูปแบบ"));
    if (unit.length() > 200) errors.add(o("field", "reporterUnit", "message", "หน่วยงานยาวเกิน 200 ตัวอักษร"));
    if (symptom.length() < 3 || symptom.length() > 2000) errors.add(o("field", "symptom", "message", "อธิบายอาการ 3–2000 ตัวอักษร"));
    String category = Js.truthy(b.get("category")) && Ai.TICKET_CATEGORIES.containsKey(Js.string(b.get("category"))) ? Js.string(b.get("category")) : null;
    String priority = Js.truthy(b.get("priority")) && Ai.TICKET_PRIORITY.containsKey(Js.string(b.get("priority"))) ? Js.string(b.get("priority")) : null;
    if (!errors.isEmpty()) throw new ApiError(422, "VALIDATION_ERROR", String.join(" · ", errors.stream().map(e -> (String) e.get("message")).toList()), errors);
    return new Form(name, phone, unit, symptom, category, priority);
  }
  static Map<String, Object> aiSug(Map<String, Object> ai) {
    return ai == null ? null : o("category", ai.get("category"), "priority", ai.get("priority"), "summary", ai.get("summary"), "tips", ai.get("tips"), "model", ai.get("model"), "at", Instant.now());
  }

  // ------------------------------------------------------------------ ส่วนสาธารณะ
  public static Router publicRouter() {
    Router r = new Router();
    Predicate<Object> readLimit = limiter(60, 60000), postLimit = limiter(5, 15 * 60000);
    r.use((req, res) -> {
      req.requestId = UUID.randomUUID().toString();
      res.set("X-Request-Id", req.requestId);
      res.set("Cache-Control", "no-store");
      if ("GET".equals(req.method) && !readLimit.test(req.ip())) throw new ApiError(429, "RATE_LIMIT", "เรียกถี่เกินไป กรุณารอสักครู่");
    });
    java.util.function.Function<String, Row> byToken = t -> {
      if (!tok(t)) throw new ApiError(404, "NOT_FOUND", "QR นี้ไม่ถูกต้องหรือถูกยกเลิกแล้ว ติดต่อผู้ดูแลระบบ");
      Row e = Db.q(EQ_BRIEF + " WHERE e.qr_token=$1", t).first();
      if (e == null) throw new ApiError(404, "NOT_FOUND", "QR นี้ไม่ถูกต้องหรือถูกยกเลิกแล้ว ติดต่อผู้ดูแลระบบ");
      return e;
    };

    r.get("/qr/:token", (req, res) -> {
      Row e = byToken.apply(req.param("token"));
      List<Row> open = Db.q("SELECT ticket_no, status, category, created_at FROM service_tickets WHERE equipment_id=$1 AND status = ANY($2) ORDER BY created_at DESC LIMIT 5",
          e.get("equipment_id"), OPEN).rows();
      Map<String, Object> b = eqBrief(e);
      ok(req, res, o("equipment", o("assetTag", b.get("assetTag"), "equipmentName", b.get("equipmentName"), "typeName", b.get("typeName"), "locationName", b.get("locationName"),
          "provinceName", b.get("provinceName")),
          "openTickets", open.stream().map(t -> o("ticketNo", t.get("ticket_no"), "status", t.get("status"), "statusName", TICKET_STATUS.get(t.s("status")),
              "categoryName", Ai.TICKET_CATEGORIES.get(t.s("category")), "createdAt", t.get("created_at"))).toList(),
          "categories", Ai.TICKET_CATEGORIES));
    });

    r.post("/qr/:token/tickets", (req, res) -> {
      Row e = byToken.apply(req.param("token"));
      if (!s(req.b("website")).isEmpty()) { ok(req, res, o("ticketNo", "-", "received", true), 201); return; } // กับดักบอท
      if (!postLimit.test(req.ip())) throw new ApiError(429, "RATE_LIMIT", "ส่งแจ้งปัญหาถี่เกินไป กรุณารอ 15 นาที หรือโทรแจ้งผู้ดูแลระบบ");
      Form f = readForm(req.bodyMap(), true);
      Map<String, Object> ai = tryTriage(f.symptom(), e.s("type_name"), e.s("asset_tag"), 20000);
      Row row = Db.tx(c -> {
        String no = nextNo(c);
        Row t = c.query("""
            INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
                reporter_unit, category, priority, symptom, ai_suggestion) VALUES ($1,$2,$3,$4,$5,'QR',$6,$7,$8,$9,$10,$11,$12) RETURNING *""",
            no, token(18), e.get("equipment_id"), e.get("asset_tag"), e.get("province_id"), f.name(), f.phone(), f.unit(),
            f.category() != null ? f.category() : ai != null ? ai.get("category") : "OTHER", ai != null ? ai.get("priority") : "MEDIUM", f.symptom(), aiSug(ai)).first();
        V1Util.audit(c, req, o("action", "CREATE", "entity", "ServiceTicket", "recordId", t.get("ticket_id"), "target", no + " · " + e.s("asset_tag"),
            "detail", o("channel", "QR", "category", t.get("category"), "priority", t.get("priority"))));
        if (ai != null) V1Util.audit(c, req, o("action", "AI_SUGGEST", "entity", "AI", "target", "วิเคราะห์ใบแจ้งปัญหาเครื่อง · " + no,
            "detail", o("feature", "ticket_triage", "model", ai.get("model"), "ms", ai.get("ms"), "category", ai.get("category"), "priority", ai.get("priority"))));
        return t;
      });
      notifyNewTicket(req, row, e);
      ok(req, res, o("ticketNo", row.get("ticket_no"), "statusToken", row.get("public_token"), "status", row.get("status"), "statusName", TICKET_STATUS.get(row.s("status")),
          "categoryName", Ai.TICKET_CATEGORIES.get(row.s("category")), "tips", ai != null ? ai.get("tips") : List.of()), 201);
    });

    r.get("/tickets/:publicToken", (req, res) -> {
      String pt = req.param("publicToken");
      if (!tok(pt)) throw new ApiError(404, "NOT_FOUND", "ไม่พบเรื่องแจ้งนี้");
      Row t = Db.q(SELECT + " WHERE t.public_token=$1", pt).first();
      if (t == null) throw new ApiError(404, "NOT_FOUND", "ไม่พบเรื่องแจ้งนี้");
      List<Row> steps = Db.q("SELECT note, created_at FROM service_ticket_notes WHERE ticket_id=$1 AND kind='STATUS' ORDER BY created_at", t.get("ticket_id")).rows();
      boolean fin = "RESOLVED".equals(t.get("status")) || "CLOSED".equals(t.get("status"));
      Object tips = Js.get(t.get("ai_suggestion"), "tips");
      ok(req, res, o("ticketNo", t.get("ticket_no"), "status", t.get("status"), "statusName", TICKET_STATUS.get(t.s("status")), "categoryName", Ai.TICKET_CATEGORIES.get(t.s("category")),
          "assetTag", Js.or(t.get("asset_tag"), t.get("asset_tag_text")), "equipmentName", t.get("equipment_name"), "locationName", t.get("location_name"),
          "createdAt", t.get("created_at"), "resolvedAt", t.get("resolved_at"), "resolution", fin ? Ai.scrub(t.get("resolution")) : "",
          "timeline", steps.stream().map(x -> o("note", x.get("note"), "at", x.get("created_at"))).toList(), "flow", simpleFlow(t),
          "tips", tips != null ? tips : List.of()));
    });
    return r;
  }

  // ------------------------------------------------------------------ ส่วนเจ้าหน้าที่ (เข้าระบบแล้ว)
  static boolean canRead(Row u) { return Auth.hasPerm(u, "equipment.read"); }
  static boolean canHandle(Row u) { return Auth.hasPerm(u, "equipment.operational"); }
  /** อนุมัติปิดงาน (Approve คำตอบ): ผู้ดูแลระบบหรือผู้จัดการครุภัณฑ์ */
  static boolean canApprove(Row u) { return "admin".equals(u.get("role")) || "asset_manager".equals(u.get("role")); }
  static Handler need(Predicate<Row> fn, String msg) { return (req, res) -> { if (!fn.test(req.user)) throw new ApiError(403, "FORBIDDEN", msg); }; }
  static String scope(Row user, List<Object> params) {
    if (user.get("province_ids") == null) return "true";
    params.add(user.get("province_ids")); params.add(user.get("id"));
    return "(t.province_id = ANY($" + (params.size() - 1) + "::int[]) OR t.created_by=$" + params.size() + ")";
  }
  static Row getOne(Db.Q c, Req req, Object id) {
    if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบใบแจ้ง");
    Row t = c.query(SELECT + " WHERE t.ticket_id=$1", Js.string(id)).first();
    if (t == null || (req.user.get("province_ids") != null && !inScope(req.user, t.get("province_id")) && !Js.same(t.get("created_by"), req.user.get("id"))))
      throw new ApiError(404, "NOT_FOUND", "ไม่พบใบแจ้ง");
    return t;
  }
  static void note(Db.Q c, Object ticketId, String kind, String note, Object by) {
    c.query("INSERT INTO service_ticket_notes (ticket_id, kind, note, created_by) VALUES ($1,$2,$3,$4)", ticketId, kind, note, by);
  }
  static Instant jsDate(Object v) { return V1Util.parseDate(v); }

  public static Router router() {
    Router r = new Router();
    Handler read = need(Tickets::canRead, "ไม่มีสิทธิ์ดูใบแจ้งปัญหา");
    Handler handle = need(Tickets::canHandle, "เฉพาะผู้รับเรื่อง/ผู้ดูแลอุปกรณ์");

    r.get("/meta", read, (req, res) -> ok(req, res, o("statuses", TICKET_STATUS, "next", TICKET_NEXT, "categories", Ai.TICKET_CATEGORIES, "priorities", Ai.TICKET_PRIORITY,
        "channels", CHANNEL_TH, "resolveModes", RESOLVE_MODE, "remoteTools", REMOTE_TOOLS, "canHandle", canHandle(req.user),
        "canRotate", Auth.hasPerm(req.user, "equipment.write"), "canApprove", canApprove(req.user))));

    r.get("/stats", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<Row> rows = Db.q("SELECT status, priority, count(*)::int AS n FROM service_tickets t WHERE " + scope(req.user, params) + " GROUP BY 1,2", params.toArray()).rows();
      Map<String, Object> byStatus = new LinkedHashMap<>();
      for (String k : TICKET_STATUS.keySet()) byStatus.put(k, 0);
      int urgentOpen = 0;
      for (Row x : rows) {
        byStatus.put(x.s("status"), ((Integer) byStatus.get(x.s("status"))) + x.integer("n"));
        if (OPEN.contains(x.s("status")) && ("HIGH".equals(x.get("priority")) || "CRITICAL".equals(x.get("priority")))) urgentOpen += x.integer("n");
      }
      int open = 0;
      for (String k : OPEN) open += (Integer) byStatus.get(k);
      ok(req, res, o("byStatus", byStatus, "open", open, "newCount", byStatus.get("NEW"), "urgentOpen", urgentOpen));
    });

    /* ฟีดแจ้งเตือนของ Central Admin: ใบแจ้งที่เข้ามาหลังเวลาที่ระบุ (หน้าเว็บถามทุก 30 วินาที) */
    r.get("/alerts", read, (req, res) -> {
      if (!V1Util.isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "แจ้งเตือนใบแจ้งใหม่สำหรับ Central Admin");
      Instant since = jsDate(req.q("since"));
      Instant from = since == null ? Instant.now().minusSeconds(3600) : since;
      List<Row> rows = Db.q(SELECT + " WHERE t.created_at > $1 ORDER BY t.created_at DESC LIMIT 20", from).rows();
      ok(req, res, rows.stream().map(t -> o("ticketId", t.get("ticket_id"), "ticketNo", t.get("ticket_no"), "priority", t.get("priority"),
          "priorityName", Ai.TICKET_PRIORITY.get(t.s("priority")), "categoryName", Ai.TICKET_CATEGORIES.get(t.s("category")), "channelName", CHANNEL_TH.get(t.s("channel")),
          "assetTag", Js.or(t.get("asset_tag"), t.get("asset_tag_text")), "locationName", t.get("location_name"), "provinceName", t.get("province_name"),
          "createdAt", t.get("created_at"))).toList(), 200, o("now", Instant.now()));
    });

    /* หาเครื่องจากเลขครุภัณฑ์ หรือจาก QR ที่สแกน (ตามสิทธิ์จังหวัด) */
    r.get("/lookup", read, (req, res) -> {
      String qrTok = s(req.q("qr"));
      Matcher m = Pattern.compile("[?&]t=([A-Za-z0-9_-]{16,64})").matcher(qrTok);
      if (m.find()) qrTok = m.group(1);
      String tag = Js.slice(s(req.q("tag")), 60);
      Row e = null;
      if (tok(qrTok)) e = Db.q(EQ_BRIEF + " WHERE e.qr_token=$1", qrTok).first();
      else if (!tag.isEmpty()) e = Db.q(EQ_BRIEF + " WHERE lower(e.asset_tag)=lower($1) ORDER BY e.created_at LIMIT 1", tag).first();
      if (e != null && req.user.get("province_ids") != null && !inScope(req.user, e.get("province_id"))) e = null;
      if (e == null) { ok(req, res, null); return; }
      List<Row> recent = Db.q("SELECT ticket_id, ticket_no, status, category, created_at FROM service_tickets WHERE equipment_id=$1 ORDER BY created_at DESC LIMIT 5", e.get("equipment_id")).rows();
      Map<String, Object> out = eqBrief(e);
      out.put("recent", recent.stream().map(t -> o("ticketId", t.get("ticket_id"), "ticketNo", t.get("ticket_no"), "status", t.get("status"), "statusName", TICKET_STATUS.get(t.s("status")),
          "categoryName", Ai.TICKET_CATEGORIES.get(t.s("category")), "createdAt", t.get("created_at"))).toList());
      ok(req, res, out);
    });

    r.get("/", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of(scope(req.user, params)));
      java.util.function.Function<Object, String> p = v -> { params.add(v); return "$" + params.size(); };
      String st = s(req.q("status")).toUpperCase();
      if (st.equals("OPEN")) where.add("t.status = ANY(" + p.apply(OPEN) + ")");
      else if (TICKET_STATUS.containsKey(st)) where.add("t.status=" + p.apply(st));
      if ("1".equals(req.q("mine"))) where.add("t.assigned_to=" + p.apply(req.user.get("id")));
      if (uuid(s(req.q("equipmentId")))) where.add("t.equipment_id=" + p.apply(s(req.q("equipmentId"))) + "::uuid");
      String term = Js.slice(s(req.q("q")), 80);
      if (!term.isEmpty()) {
        String like = p.apply(V1Util.likeEscape(term));
        where.add("(t.ticket_no ILIKE " + like + " OR t.symptom ILIKE " + like + " OR t.reporter_name ILIKE " + like + " OR t.reporter_unit ILIKE " + like
            + " OR e.asset_tag ILIKE " + like + " OR t.asset_tag_text ILIKE " + like + ")");
      }
      double ln = Js.num(req.q("limit"));
      int limit = (int) Math.min(200, Math.max(1, Js.truthy(ln) ? ln : 100));
      List<Row> rows = Db.q(SELECT + " WHERE " + String.join(" AND ", where) + " ORDER BY (t.status = ANY(" + p.apply(OPEN)
          + ")) DESC, CASE t.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, t.created_at DESC LIMIT " + limit, params.toArray()).rows();
      boolean contact = canHandle(req.user);
      ok(req, res, rows.stream().map(x -> toApi(x, contact)).toList(), 200, o("count", rows.size()));
    });

    r.get("/:id", read, (req, res) -> {
      Row t = getOne(Db.POOL, req, req.param("id"));
      List<Row> notes = Db.q("""
          SELECT n.kind, n.note, n.created_at, coalesce(nullif(u.display_name,''), u.username, 'ระบบ') AS by
            FROM service_ticket_notes n LEFT JOIN users u ON u.id=n.created_by WHERE n.ticket_id=$1 ORDER BY n.created_at""", t.get("ticket_id")).rows();
      List<Row> history = Js.truthy(t.get("equipment_id")) ? Db.q("""
          SELECT ticket_id, ticket_no, status, category, symptom, created_at FROM service_tickets
            WHERE equipment_id=$1 AND ticket_id<>$2 ORDER BY created_at DESC LIMIT 5""", t.get("equipment_id"), t.get("ticket_id")).rows() : List.of();
      Map<String, Object> out = toApi(t, canHandle(req.user));
      out.put("notes", notes.stream().map(n -> o("kind", n.get("kind"), "note", n.get("note"), "by", n.get("by"), "at", n.get("created_at"))).toList());
      out.put("history", history.stream().map(h -> o("ticketId", h.get("ticket_id"), "ticketNo", h.get("ticket_no"), "status", h.get("status"),
          "statusName", TICKET_STATUS.get(h.s("status")), "categoryName", Ai.TICKET_CATEGORIES.get(h.s("category")), "symptom", Js.slice(h.s("symptom"), 120),
          "createdAt", h.get("created_at"))).toList());
      out.put("statusUrl", base(req) + "/report.html?s=" + t.s("public_token"));
      ok(req, res, out);
    });

    r.post("/", handle, (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      Form f = readForm(b, true);
      String channel = List.of("PHONE", "WALKIN", "WEB").contains(Js.string(b.get("channel"))) ? Js.string(b.get("channel")) : "PHONE";
      Row e0 = null;
      if (uuid(s(b.get("equipmentId")))) {
        e0 = Db.q(EQ_BRIEF + " WHERE e.equipment_id=$1", s(b.get("equipmentId"))).first();
        if (e0 == null || (req.user.get("province_ids") != null && !inScope(req.user, e0.get("province_id"))))
          throw new ApiError(422, "VALIDATION_ERROR", "ไม่พบเครื่องนี้ในจังหวัดที่คุณดูแล");
      }
      final Row e = e0;
      Object pid = e != null && e.get("province_id") != null ? e.get("province_id") : Js.isInteger(b.get("provinceId")) ? ((Number) b.get("provinceId")).intValue() : null;
      if (req.user.get("province_ids") != null && !inScope(req.user, pid)) pid = req.user.list("province_ids").get(0);
      final Object provinceId = pid;
      Map<String, Object> ai = Boolean.FALSE.equals(b.get("useAi")) ? null : tryTriage(f.symptom(), e == null ? null : e.s("type_name"), e == null ? null : e.s("asset_tag"), 30000);
      Row row = Db.tx(c -> {
        String no = nextNo(c);
        Row t = c.query("""
            INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
                reporter_unit, category, priority, symptom, ai_suggestion, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ticket_id""",
            no, token(18), e == null ? null : e.get("equipment_id"), e != null ? e.get("asset_tag") : Js.slice(s(b.get("assetTagText")), 60), provinceId, channel,
            f.name(), f.phone(), f.unit(), f.category() != null ? f.category() : ai != null ? ai.get("category") : "OTHER",
            f.priority() != null ? f.priority() : ai != null ? ai.get("priority") : "MEDIUM", f.symptom(), aiSug(ai), req.user.get("id")).first();
        note(c, t.get("ticket_id"), "STATUS", "รับแจ้งทาง" + CHANNEL_TH.get(channel), req.user.get("id"));
        V1Util.audit(c, req, o("action", "CREATE", "entity", "ServiceTicket", "recordId", t.get("ticket_id"), "target", no + (e != null ? " · " + e.s("asset_tag") : ""),
            "detail", o("channel", channel)));
        if (ai != null) V1Util.audit(c, req, o("action", "AI_SUGGEST", "entity", "AI", "target", "วิเคราะห์ใบแจ้งปัญหาเครื่อง · " + no,
            "detail", o("feature", "ticket_triage", "model", ai.get("model"), "ms", ai.get("ms"))));
        return getOne(c, req, t.get("ticket_id"));
      });
      notifyNewTicket(req, row, e);
      ok(req, res, toApi(row, true), 201);
    });

    r.patch("/:id", handle, (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      Row out = Db.tx(c -> {
        Row t = getOne(c, req, req.param("id"));
        if (b.containsKey("rowVersion") && Js.num(b.get("rowVersion")) != Js.num(t.get("row_version")))
          throw new ApiError(409, "VERSION_CONFLICT", "มีผู้อื่นแก้ใบแจ้งนี้ก่อนหน้า กรุณาโหลดใหม่");
        List<String> sets = new ArrayList<>();
        List<Object> vals = new ArrayList<>(List.of(t.get("ticket_id")));
        List<String[]> notes = new ArrayList<>();
        java.util.function.BiConsumer<String, Object> set = (col, v) -> { vals.add(v); sets.add(col + "=$" + vals.size()); };
        String status = t.s("status");
        boolean toMe = Boolean.TRUE.equals(b.get("assignToMe"));
        if (toMe || (b.containsKey("assignedTo") && !Js.same(b.get("assignedTo"), t.get("assigned_to")))) {
          Object uid = toMe ? req.user.get("id") : b.get("assignedTo") == null ? null : (Object) (int) Js.num(b.get("assignedTo"));
          if (uid != null) {
            Row u = c.query("SELECT id, role, province_ids, coalesce(nullif(display_name,''), username) AS name FROM users WHERE id=$1 AND NOT disabled", uid).first();
            if (u == null || !Auth.hasPerm(u, "equipment.operational")) throw new ApiError(422, "VALIDATION_ERROR", "ผู้รับมอบหมายต้องเป็นผู้ดูแลอุปกรณ์ที่ใช้งานอยู่");
            notes.add(new String[] {"ASSIGN", "มอบหมายให้ " + u.s("name")});
          } else notes.add(new String[] {"ASSIGN", "ยกเลิกการมอบหมาย"});
          set.accept("assigned_to", uid); set.accept("assigned_at", uid != null ? Instant.now() : null);
          if (uid != null && "NEW".equals(t.get("status")) && !Js.truthy(b.get("status"))) status = "ASSIGNED";
        }
        String bs = Js.truthy(b.get("status")) ? Js.string(b.get("status")) : null;
        if (bs != null && !bs.equals(t.get("status"))) {
          if (!TICKET_NEXT.getOrDefault(t.s("status"), List.of()).contains(bs))
            throw new ApiError(422, "INVALID_TRANSITION", "เปลี่ยนจาก \"" + TICKET_STATUS.get(t.s("status")) + "\" เป็น \"" + TICKET_STATUS.getOrDefault(bs, bs) + "\" ไม่ได้");
          status = bs;
        }
        if (b.containsKey("category") && !Js.same(b.get("category"), t.get("category"))) {
          if (!Ai.TICKET_CATEGORIES.containsKey(Js.string(b.get("category")))) throw new ApiError(422, "VALIDATION_ERROR", "หมวดไม่ถูกต้อง");
          set.accept("category", b.get("category"));
        }
        if (b.containsKey("priority") && !Js.same(b.get("priority"), t.get("priority"))) {
          if (!Ai.TICKET_PRIORITY.containsKey(Js.string(b.get("priority")))) throw new ApiError(422, "VALIDATION_ERROR", "ความเร่งด่วนไม่ถูกต้อง");
          set.accept("priority", b.get("priority"));
        }
        String resolution = b.containsKey("resolution") ? Js.slice(s(b.get("resolution")), 2000) : t.s("resolution");
        if (b.containsKey("resolution")) set.accept("resolution", resolution);
        if (!status.equals(t.get("status"))) {
          if (status.equals("RESOLVED") && resolution.length() < 3) throw new ApiError(422, "VALIDATION_ERROR", "บันทึกวิธีแก้ไขก่อนปิดเรื่อง");
          if (status.equals("RESOLVED")) {
            List<String> miss = new ArrayList<>();
            Object mode = t.get("resolve_mode");
            if (hasAppt(mode) && !(t.get("appt_start_at") != null && t.get("appt_done_at") != null)) miss.add("วัน/เวลาเริ่มและเสร็จตามนัด");
            if (hasSpare(mode) && !((Js.truthy(t.get("spare_equipment_id")) || Js.truthy(t.get("spare_tag_text"))) && t.get("spare_placed_at") != null)) miss.add("เครื่อง Spare และเวลาที่วาง");
            if (!miss.isEmpty()) throw new ApiError(422, "VALIDATION_ERROR", RESOLVE_MODE.get(Js.string(mode)) + ": บันทึก" + String.join(" และ ", miss) + "ในแบบฟอร์มแก้ปัญหาก่อน");
            if (t.get("fixed_at") == null) set.accept("fixed_at", Instant.now());
          }
          if (status.equals("CLOSED")) {
            if (!canApprove(req.user)) throw new ApiError(403, "FORBIDDEN", "ปิดงาน (อนุมัติคำตอบ) ได้เฉพาะผู้ดูแลระบบหรือผู้จัดการครุภัณฑ์");
            if (hasSpare(t.get("resolve_mode")) && t.get("device_returned_at") == null && t.get("permanent_approved_at") == null)
              throw new ApiError(422, "VALIDATION_ERROR", "ยังไม่ได้นำเครื่องที่ส่งซ่อมคืนและเก็บเครื่อง Spare กลับ (หรือบันทึกอนุมัติเปลี่ยนทดแทนถาวร)");
            if (t.get("user_confirmed_at") == null) throw new ApiError(422, "VALIDATION_ERROR", "ยังไม่ได้บันทึกการยืนยันผลกับผู้แจ้ง");
            set.accept("approved_at", Instant.now()); set.accept("approved_by", req.user.get("id"));
          }
          if (status.equals("CANCELLED") && s(b.get("note")).length() < 3) throw new ApiError(422, "VALIDATION_ERROR", "ระบุเหตุผลที่ยกเลิก");
          set.accept("status", status);
          if (status.equals("RESOLVED")) set.accept("resolved_at", Instant.now());
          if (status.equals("CLOSED")) set.accept("closed_at", Instant.now());
          if (status.equals("IN_PROGRESS") && t.get("assigned_to") == null && sets.stream().noneMatch(x -> x.startsWith("assigned_to"))) {
            set.accept("assigned_to", req.user.get("id")); set.accept("assigned_at", Instant.now());
          }
          notes.add(new String[] {"STATUS", TICKET_STATUS.get(t.s("status")) + " → " + TICKET_STATUS.get(status)});
        }
        if (!s(b.get("note")).isEmpty()) notes.add(new String[] {"NOTE", Js.slice(s(b.get("note")), 2000)});
        if (sets.isEmpty() && notes.isEmpty()) throw new ApiError(400, "NO_CHANGE", "ไม่มีอะไรเปลี่ยน");
        if (!sets.isEmpty()) c.query("UPDATE service_tickets SET " + String.join(",", sets) + ", updated_at=now(), row_version=row_version+1 WHERE ticket_id=$1", vals.toArray());
        for (String[] n : notes) note(c, t.get("ticket_id"), n[0], n[1], req.user.get("id"));
        Row after = getOne(c, req, t.get("ticket_id"));
        V1Util.audit(c, req, o("action", !status.equals(t.get("status")) ? "STATUS_CHANGE" : "UPDATE", "entity", "ServiceTicket", "recordId", t.get("ticket_id"),
            "target", t.get("ticket_no"), "before", o("status", t.get("status"), "assignedTo", t.get("assigned_to"), "category", t.get("category"), "priority", t.get("priority")),
            "after", o("status", after.get("status"), "assignedTo", after.get("assigned_to"), "category", after.get("category"), "priority", after.get("priority"))));
        return after;
      });
      ok(req, res, toApi(out, true));
    });

    /* แบบฟอร์มแก้ปัญหา: ส่งเฉพาะช่องที่เปลี่ยน · เวลาที่บันทึกครั้งแรกจะลงไทม์ไลน์ให้อัตโนมัติ · กันแก้ทับด้วย rowVersion */
    r.put("/:id/work", handle, (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      Row out = Db.tx(c -> {
        Row t = getOne(c, req, req.param("id"));
        if (b.containsKey("rowVersion") && Js.num(b.get("rowVersion")) != Js.num(t.get("row_version")))
          throw new ApiError(409, "VERSION_CONFLICT", "มีผู้อื่นแก้ใบแจ้งนี้ก่อนหน้า กรุณาโหลดใหม่");
        if ("CLOSED".equals(t.get("status")) || "CANCELLED".equals(t.get("status"))) throw new ApiError(409, "TICKET_CLOSED", "ใบแจ้งนี้ปิดแล้ว แก้แบบฟอร์มไม่ได้");
        List<String> errors = new ArrayList<>(), sets = new ArrayList<>();
        List<Object> vals = new ArrayList<>(List.of(t.get("ticket_id")));
        List<String[]> notes = new ArrayList<>();
        Set<String> changed = new java.util.LinkedHashSet<>();
        interface Setter { void set(String col, Object v, String key); }
        Setter set = (col, v, key) -> { vals.add(v); sets.add(col + "=$" + vals.size()); if (key != null) changed.add(key); };
        interface Txt { void apply(String key, String col, int max); }
        Txt txt = (key, col, max) -> {
          if (!b.containsKey(key)) return;
          String v = s(b.get(key));
          if (v.length() > max) errors.add(key + " ยาวเกิน " + max + " ตัวอักษร");
          else if (!v.equals(t.s(col))) set.set(col, v, key);
        };
        if (b.containsKey("mode") && !Js.same(b.get("mode"), t.get("resolve_mode"))) {
          if (!RESOLVE_MODE.containsKey(Js.string(b.get("mode")))) errors.add("รูปแบบการแก้ปัญหาไม่ถูกต้อง");
          else { set.set("resolve_mode", b.get("mode"), "mode"); notes.add(new String[] {"STATUS", "รูปแบบการแก้: " + RESOLVE_MODE.get(Js.string(b.get("mode")))}); }
        }
        txt.apply("resolverOrg", "resolver_org", 200); txt.apply("resolverName", "resolver_name", 150); txt.apply("cause", "cause", 2000); txt.apply("remark", "remark", 2000);
        txt.apply("permanentDocNo", "permanent_doc_no", 60);
        if (b.containsKey("resolverPhone")) { if (!PHONE_RE.matcher(s(b.get("resolverPhone"))).find()) errors.add("เบอร์โทรผู้แก้ปัญหาไม่ถูกรูปแบบ"); else txt.apply("resolverPhone", "resolver_phone", 40); }
        if (b.containsKey("remoteTool")) {
          String v = s(b.get("remoteTool"));
          if (!v.isEmpty() && !REMOTE_TOOLS.contains(v)) errors.add("โปรแกรมรีโมทไม่ถูกต้อง");
          else if (!v.equals(t.get("remote_tool"))) set.set("remote_tool", v, "remoteTool");
        }
        if (b.containsKey("hasServiceSheet") && Js.truthy(b.get("hasServiceSheet")) != Boolean.TRUE.equals(t.get("has_service_sheet")))
          set.set("has_service_sheet", Js.truthy(b.get("hasServiceSheet")), "hasServiceSheet");
        if (b.containsKey("callbackHours")) {
          Object cb = b.get("callbackHours");
          Double v = cb == null || "".equals(cb) ? null : Js.num(cb);
          if (v != null && !(Js.isInteger(v) && v >= 1 && v <= 720)) errors.add("เวลาแจ้งกลับผู้แจ้ง 1–720 ชั่วโมง");
          else if (!(v == null ? t.get("callback_hours") == null : t.get("callback_hours") != null && v == Js.num(t.get("callback_hours"))))
            set.set("callback_hours", v == null ? null : (Object) v.intValue(), "callbackHours");
        }
        if (b.containsKey("resolution")) {
          String v = s(b.get("resolution"));
          if (v.length() > 2000) errors.add("วิธีแก้ไขยาวเกิน 2000 ตัวอักษร");
          else if (!v.equals(t.get("resolution"))) set.set("resolution", v, "resolution");
        }
        // เวลาแต่ละขั้น
        long now = System.currentTimeMillis() + 5 * 60000;
        Map<String, Instant> times = new LinkedHashMap<>();
        Instant created = t.time("created_at");
        for (var en : WORK_TIMES.entrySet()) {
          String k = en.getKey(), col = en.getValue();
          Instant cur = (Instant) t.get(col);
          times.put(k, cur);
          if (!b.containsKey(k)) continue;
          Object bv = b.get(k);
          if (bv == null || "".equals(bv)) { if (cur != null) { set.set(col, null, k); times.put(k, null); } continue; }
          Instant d = jsDate(bv);
          if (d == null) { errors.add(WORK_TIME_TH.get(k) + ": วันเวลาไม่ถูกต้อง"); continue; }
          if (!k.equals("apptStartAt") && d.toEpochMilli() > now) { errors.add(WORK_TIME_TH.get(k) + ": ต้องไม่เป็นเวลาในอนาคต"); continue; }
          if (d.toEpochMilli() < created.toEpochMilli() - 60000) { errors.add(WORK_TIME_TH.get(k) + ": ก่อนเวลารับแจ้งไม่ได้"); continue; }
          times.put(k, d);
          if (cur == null || cur.toEpochMilli() != d.toEpochMilli()) {
            set.set(col, d, k);
            if (cur == null) notes.add(new String[] {"STATUS", WORK_TIME_TH.get(k) + " " + Th.fmtDT(d)});
          }
        }
        String[][] order = {{"vendorNotifiedAt", "workStartedAt"}, {"workStartedAt", "fixedAt"}, {"apptStartAt", "apptDoneAt"}, {"sparePlacedAt", "deviceReturnedAt"}, {"fixedAt", "userConfirmedAt"}};
        for (String[] az : order) {
          Instant a = times.get(az[0]), z = times.get(az[1]);
          if (a != null && z != null && z.isBefore(a)) errors.add(WORK_TIME_TH.get(az[1]) + " ต้องไม่ก่อน" + WORK_TIME_TH.get(az[0]));
        }
        if (times.get("apptDoneAt") != null && times.get("apptDoneAt").toEpochMilli() > now) errors.add("ดำเนินการตามนัดเสร็จ: ต้องไม่เป็นเวลาในอนาคต");
        // เครื่อง Spare: หาในทะเบียน (ตามสิทธิ์จังหวัด) ไม่พบก็บันทึกเลขที่กรอกไว้
        if (b.containsKey("spareTag")) {
          String tag = Js.slice(s(b.get("spareTag")), 60);
          String cur = Js.truthy(t.get("spare_asset_tag")) ? t.s("spare_asset_tag") : t.s("spare_tag_text");
          if (!tag.equalsIgnoreCase(cur)) {
            Row se = null;
            if (!tag.isEmpty()) {
              se = c.query(EQ_BRIEF + " WHERE lower(e.asset_tag)=lower($1) ORDER BY e.created_at LIMIT 1", tag).first();
              if (se != null && req.user.get("province_ids") != null && !inScope(req.user, se.get("province_id"))) se = null;
              if (se != null && Js.same(se.get("equipment_id"), t.get("equipment_id"))) errors.add("เครื่อง Spare ต้องไม่ใช่เครื่องที่แจ้งปัญหา");
            }
            set.set("spare_equipment_id", se == null ? null : se.get("equipment_id"), "spareTag");
            set.set("spare_tag_text", se != null ? "" : tag, null);
            if (!tag.isEmpty()) notes.add(new String[] {"STATUS", "เครื่อง Spare: " + (se != null ? se.s("asset_tag") : tag) + (se != null ? "" : " (ไม่พบในทะเบียน)")});
          }
        }
        if (b.containsKey("sameAsTicketNo")) {
          String no = Js.slice(s(b.get("sameAsTicketNo")).toUpperCase(), 30);
          if (!no.equals(t.s("same_as_no"))) {
            Object id = null;
            if (!no.isEmpty()) {
              Row o2 = c.query("SELECT ticket_id, province_id, created_by FROM service_tickets WHERE upper(ticket_no)=$1", no).first();
              if (o2 == null || (req.user.get("province_ids") != null && !inScope(req.user, o2.get("province_id")) && !Js.same(o2.get("created_by"), req.user.get("id"))))
                errors.add("ไม่พบใบแจ้งเลขที่ " + no);
              else if (Js.same(o2.get("ticket_id"), t.get("ticket_id"))) errors.add("อ้างถึงใบแจ้งตัวเองไม่ได้");
              else id = o2.get("ticket_id");
            }
            set.set("same_as_ticket_id", id, "sameAsTicketNo");
          }
        }
        if (!errors.isEmpty()) throw new ApiError(422, "VALIDATION_ERROR", String.join(" · ", errors), errors.stream().map(m -> o("message", m)).toList());
        if (sets.isEmpty()) throw new ApiError(400, "NO_CHANGE", "ไม่มีอะไรเปลี่ยน");
        c.query("UPDATE service_tickets SET " + String.join(",", sets) + ", updated_at=now(), row_version=row_version+1 WHERE ticket_id=$1", vals.toArray());
        for (String[] n : notes) note(c, t.get("ticket_id"), n[0], n[1], req.user.get("id"));
        V1Util.audit(c, req, o("action", "UPDATE", "entity", "ServiceTicket", "recordId", t.get("ticket_id"), "target", t.get("ticket_no"), "detail", o("work", new ArrayList<>(changed))));
        return getOne(c, req, t.get("ticket_id"));
      });
      ok(req, res, toApi(out, true));
    });

    r.post("/:id/notes", handle, (req, res) -> {
      String n = s(req.b("note"));
      if (n.length() < 1 || n.length() > 2000) throw new ApiError(422, "VALIDATION_ERROR", "บันทึก 1–2000 ตัวอักษร");
      Row t = getOne(Db.POOL, req, req.param("id"));
      note(Db.POOL, t.get("ticket_id"), "NOTE", n, req.user.get("id"));
      Db.q("UPDATE service_tickets SET updated_at=now() WHERE ticket_id=$1", t.get("ticket_id"));
      ok(req, res, o("saved", true), 201);
    });

    r.post("/:id/triage", handle, (req, res) -> {
      Row t = getOne(Db.POOL, req, req.param("id"));
      if (!Ai.aiConfigured()) throw new ApiError(503, "AI_NOT_CONFIGURED", "ยังไม่ได้เชื่อมต่อโมเดล AI");
      if (!Ai.aiFeatureEnabled("ticket_triage")) throw new ApiError(409, "AI_DISABLED", "ผู้ดูแลระบบปิดฟีเจอร์วิเคราะห์ใบแจ้งปัญหาอยู่");
      Map<String, Object> ai;
      try { ai = Ai.triageTicket(t.s("symptom"), t.s("type_name"), Js.string(Js.or(t.get("asset_tag"), t.get("asset_tag_text")))); }
      catch (RuntimeException e) { throw new ApiError(502, "AI_UNAVAILABLE", e.getMessage()); }
      Map<String, Object> sug = aiSug(ai);
      Db.q("UPDATE service_tickets SET ai_suggestion=$2 WHERE ticket_id=$1", t.get("ticket_id"), sug);
      V1Util.audit(req, o("action", "AI_SUGGEST", "entity", "AI", "target", "วิเคราะห์ใบแจ้งปัญหาเครื่อง · " + t.s("ticket_no"),
          "detail", o("feature", "ticket_triage", "model", ai.get("model"), "ms", ai.get("ms"))));
      ok(req, res, sug);
    });

    r.post("/stickers", handle, (req, res) -> {
      Object at = req.b("assetTags");
      List<Object> rawTags = Js.list(at) != null ? Js.list(at) : new ArrayList<>(List.of((Object[]) Js.string(at).split("[\\s,;]+")));
      List<String> tags = rawTags.stream().map(x -> Js.slice(s(x), 60)).filter(x -> !x.isEmpty()).limit(300).toList();
      List<Object> params = new ArrayList<>();
      String where;
      if (uuid(s(req.b("locationId")))) { params.add(s(req.b("locationId"))); where = "e.location_id=$1"; }
      else if (!tags.isEmpty()) { params.add(tags.stream().map(String::toLowerCase).toList()); where = "lower(e.asset_tag) = ANY($1)"; }
      else throw new ApiError(422, "VALIDATION_ERROR", "ระบุเลขครุภัณฑ์หรือสถานที่");
      List<Row> rows = Db.q(EQ_BRIEF + " WHERE " + where + " AND e.lifecycle_status NOT IN ('DISPOSED','RETIRED') ORDER BY e.asset_tag LIMIT 300", params.toArray()).rows()
          .stream().filter(e -> req.user.get("province_ids") == null || inScope(req.user, e.get("province_id"))).toList();
      List<Object> out = new ArrayList<>();
      for (Row e : rows) {
        String t = ensureQr(Db.POOL, e.get("equipment_id"));
        String url = base(req) + "/report.html?t=" + t;
        out.add(o("assetTag", e.get("asset_tag"), "equipmentName", e.get("equipment_name"), "typeName", e.get("type_name"), "locationName", e.get("location_name"),
            "url", url, "svg", Qr.svg(url)));
      }
      Set<String> found = new HashSet<>();
      for (Row e : rows) found.add(e.s("asset_tag").toLowerCase());
      ok(req, res, out, 200, o("count", out.size(), "notFound", tags.stream().filter(x -> !found.contains(x.toLowerCase())).toList()));
    });

    r.post("/qr/:equipmentId/rotate", need(u -> Auth.hasPerm(u, "equipment.write"), "เฉพาะผู้ดูแลทะเบียน"), (req, res) -> {
      String id = req.param("equipmentId");
      if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบอุปกรณ์");
      Row e = Db.q(EQ_BRIEF + " WHERE e.equipment_id=$1", id).first();
      if (e == null || (req.user.get("province_ids") != null && !inScope(req.user, e.get("province_id")))) throw new ApiError(404, "NOT_FOUND", "ไม่พบอุปกรณ์");
      Db.q("UPDATE equipment SET qr_token=$2 WHERE equipment_id=$1", e.get("equipment_id"), token());
      V1Util.audit(req, o("action", "UPDATE", "entity", "Equipment", "recordId", e.get("equipment_id"), "target", e.get("asset_tag"), "detail", o("qrRotated", true)));
      ok(req, res, o("rotated", true));
    });
    return r;
  }
}
