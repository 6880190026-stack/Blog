package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.*;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.apache.poi.xwpf.usermodel.ParagraphAlignment;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.apache.poi.xwpf.usermodel.XWPFParagraph;
import org.apache.poi.xwpf.usermodel.XWPFRun;
import org.apache.poi.xwpf.usermodel.XWPFTable;
import org.apache.poi.xwpf.usermodel.XWPFTableCell;
import org.apache.poi.xwpf.usermodel.XWPFTableRow;
import org.openxmlformats.schemas.wordprocessingml.x2006.main.CTPageMar;
import org.openxmlformats.schemas.wordprocessingml.x2006.main.CTPageSz;
import org.openxmlformats.schemas.wordprocessingml.x2006.main.CTSectPr;
import org.openxmlformats.schemas.wordprocessingml.x2006.main.STPageOrientation;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Res;
import th.go.treasury.sats.web.Router;

/** Inventory: คลังอุปกรณ์/อะไหล่ และเอกสาร เบิก / ยืม / คืน พร้อมออกแบบฟอร์ม Word — แปลงจาก src/inventory.js */
public final class Inventory {
  private Inventory() {}
  public static final List<String> CATEGORIES = List.of("CCTV", "COMPUTER", "NETWORK", "POWER", "ACCESSORY", "OTHER");
  public static final Map<String, String> DOC_TYPES = new LinkedHashMap<>();
  static final Map<String, String> TYPE_CODE = Map.of("ISSUE", "REQ", "BORROW", "BRW", "RETURN", "RTN");
  public static final Map<String, String> STATUS_TH = Map.of("DRAFT", "ร่าง", "SUBMITTED", "รออนุมัติ", "APPROVED", "อนุมัติแล้ว", "COMPLETED", "จ่าย/รับแล้ว", "RETURNED", "คืนครบแล้ว", "CANCELLED", "ยกเลิก");
  static { DOC_TYPES.put("ISSUE", "เบิก"); DOC_TYPES.put("BORROW", "ยืม"); DOC_TYPES.put("RETURN", "คืน"); }
  /** การกระทำที่ทำได้ในแต่ละสถานะ และสิทธิ์ที่ต้องมี */
  record Action(List<String> from, String to, String perm, String only) {}
  static final Map<String, Action> ACTIONS = new LinkedHashMap<>();
  static {
    ACTIONS.put("submit", new Action(List.of("DRAFT"), "SUBMITTED", "inventory.request", null));
    ACTIONS.put("approve", new Action(List.of("SUBMITTED"), "APPROVED", "inventory.manage", null));
    ACTIONS.put("complete", new Action(List.of("APPROVED"), "COMPLETED", "inventory.manage", null));
    ACTIONS.put("return", new Action(List.of("COMPLETED"), "RETURNED", "inventory.manage", "BORROW"));
    ACTIONS.put("cancel", new Action(List.of("DRAFT", "SUBMITTED", "APPROVED"), "CANCELLED", "inventory.request", null));
  }

  static Map<String, Object> itemApi(Row i) {
    Map<String, Object> m = o("itemId", i.get("item_id"), "itemCode", i.get("item_code"), "itemName", i.get("item_name"), "category", i.get("category"), "brand", i.get("brand"),
        "model", i.get("model"), "unit", i.get("unit"), "stockQty", i.get("stock_qty"), "minQty", i.get("min_qty"), "lowStock", i.integer("stock_qty") <= i.integer("min_qty"),
        "locationId", i.get("location_id"));
    if (i.get("location_name") != null) m.put("locationName", i.get("location_name"));
    m.put("note", i.get("note")); m.put("isActive", i.get("is_active"));
    if (i.get("on_loan") != null) m.put("onLoan", i.get("on_loan"));
    m.put("updatedAt", i.get("updated_at"));
    return m;
  }
  static Map<String, Object> reqApi(Row r, List<Row> lines) {
    Map<String, Object> m = o("reqId", r.get("req_id"), "reqNo", r.get("req_no"), "docType", r.get("doc_type"), "status", r.get("status"), "locationId", r.get("location_id"),
        "locationName", r.get("location_name"), "orgUnitId", r.get("org_unit_id"), "orgUnitName", r.get("org_unit_name"), "requesterName", r.get("requester_name"),
        "requesterPosition", r.get("requester_position"), "requesterPhone", r.get("requester_phone"), "purpose", r.get("purpose"), "neededDate", day(r.get("needed_date")),
        "dueDate", day(r.get("due_date")), "version", r.get("row_version"), "createdBy", r.get("created_by_name"), "createdById", r.get("created_by"), "createdAt", r.get("created_at"),
        "approvedBy", r.get("approved_by_name"), "approvedAt", r.get("approved_at"), "completedBy", r.get("completed_by_name"), "completedAt", r.get("completed_at"),
        "returnedAt", r.get("returned_at"));
    if (r.get("item_count") != null) m.put("itemCount", r.get("item_count"));
    if (r.get("total_qty") != null) m.put("totalQty", r.get("total_qty"));
    if (lines != null) m.put("lines", lines.stream().map(l -> o("lineId", l.get("line_id"), "lineNo", l.get("line_no"), "itemId", l.get("item_id"), "itemCode", l.get("item_code"),
        "itemName", l.get("item_name"), "brand", l.get("brand"), "model", l.get("model"), "unit", l.get("unit"), "qty", l.get("qty"), "serialNo", l.get("serial_no"),
        "stkCode", l.get("stk_code"), "note", l.get("note"), "stockQty", l.get("stock_qty"))).toList());
    return m;
  }
  static final String REQ_SELECT = """
      SELECT r.*, l.location_name, o.org_unit_name, cu.username AS created_by_name, au.username AS approved_by_name,
          pu.username AS completed_by_name FROM requisitions r LEFT JOIN locations l ON l.location_id=r.location_id
          LEFT JOIN org_units o ON o.org_unit_id=r.org_unit_id LEFT JOIN users cu ON cu.id=r.created_by LEFT JOIN users au ON au.id=r.approved_by
          LEFT JOIN users pu ON pu.id=r.completed_by""";

  /** เลขที่เอกสาร <รหัสไซต์>-REQ|BRW|RTN-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ 3 หลัก> */
  static String nextReqNo(Db.Q c, String prefix, String type) {
    ZonedDateTime bkk = Instant.now().plusSeconds(7 * 3600).atZone(ZoneOffset.UTC);
    String head = prefix + "-" + TYPE_CODE.get(type) + "-" + String.valueOf(bkk.getYear() + 543).substring(2) + String.format("%02d", bkk.getMonthValue()) + "-";
    c.query("SELECT pg_advisory_xact_lock(hashtext($1))", head);
    Row last = c.query("SELECT req_no FROM requisitions WHERE req_no LIKE $1 ORDER BY req_no DESC LIMIT 1", head + "%").first();
    return head + String.format("%03d", last == null ? 1 : Integer.parseInt(last.s("req_no").substring(head.length())) + 1);
  }
  /** รหัสนำหน้าเอกสาร = รหัสสถานที่ระดับบนสุดของสถานที่ที่เลือก (ส่วนแรกก่อนขีด) */
  static String prefixFor(Db.Q c, Object locationId) {
    if (locationId == null) return "HQ";
    Row r = c.query("""
        WITH RECURSIVE up AS (SELECT location_id, location_code, parent_location_id, 0 AS d FROM locations WHERE location_id=$1
            UNION ALL SELECT l.location_id, l.location_code, l.parent_location_id, up.d+1 FROM locations l JOIN up ON l.location_id=up.parent_location_id WHERE up.d < 20)
          SELECT location_code FROM up ORDER BY d DESC LIMIT 1""", locationId).first();
    String code = (r == null || !Js.truthy(r.get("location_code")) ? "HQ" : r.s("location_code")).split("[-_.\\s/]")[0].toUpperCase().replaceAll("[^A-Z0-9]", "");
    code = Js.slice(code, 10);
    return code.isEmpty() ? "HQ" : code;
  }
  static Integer intVal(Object v) { double n = Js.num(v); return Js.isFinite(n) && n == Math.rint(n) ? (int) n : null; }

  static Map<String, Object> readItem(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> o = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("itemCode")) o.put("item_code", str(errors, "itemCode", b.get("itemCode"), true, 50, CODE, "รหัสอุปกรณ์"));
    if (has.test("itemName")) o.put("item_name", str(errors, "itemName", b.get("itemName"), true, 200, null, "ชื่ออุปกรณ์"));
    if (has.test("category")) o.put("category", oneOf(errors, "category", b.get("category"), CATEGORIES, false, "OTHER"));
    if (has.test("brand")) { String v = str(errors, "brand", b.get("brand"), 100); o.put("brand", v == null ? "" : v); }
    if (has.test("model")) { String v = str(errors, "model", b.get("model"), 150); o.put("model", v == null ? "" : v); }
    if (has.test("unit")) { String v = str(errors, "unit", b.get("unit"), 30); o.put("unit", v == null ? "ชิ้น" : v); }
    if (has.test("minQty")) {
      Object mq = b.get("minQty");
      Integer v = mq == null || "".equals(mq) ? Integer.valueOf(0) : intVal(mq);
      if (v == null || v < 0) err(errors, "minQty", "จำนวนขั้นต่ำต้องเป็นจำนวนเต็มไม่ติดลบ");
      o.put("min_qty", v == null ? Js.num(mq) : v);
    }
    if (has.test("locationId")) o.put("location_id", uuidField(errors, "locationId", b.get("locationId"), false));
    if (has.test("note")) o.put("note", Js.slice(s(b.get("note")), 1000));
    if (has.test("isActive")) o.put("is_active", !Boolean.FALSE.equals(b.get("isActive")));
    return o;
  }

  record Loaded(Row row, List<Row> lines) {}
  static Loaded loadReq(Db.Q c, Req req, Object id, boolean lock) {
    String rid = uuidParam(id, "เอกสาร");
    if (lock) c.query("SELECT 1 FROM requisitions WHERE req_id=$1 FOR UPDATE", rid);
    Row row = c.query(REQ_SELECT + " WHERE r.req_id=$1", rid).first();
    if (row == null) throw ApiError.notFound("เอกสาร");
    if (req.user.get("province_ids") != null && !Js.same(row.get("created_by"), req.user.get("id"))) {
      Row p = row.get("location_id") != null ? c.query("SELECT province_id FROM locations WHERE location_id=$1", row.get("location_id")).first() : null;
      if (!inScope(req.user, p == null ? null : p.get("province_id"))) throw ApiError.notFound("เอกสาร");
    }
    List<Row> lines = c.query("SELECT rl.*, i.item_code, i.item_name, i.brand, i.model, i.unit, i.stock_qty FROM requisition_lines rl JOIN inventory_items i USING (item_id) WHERE rl.req_id=$1 ORDER BY rl.line_no", rid).rows();
    return new Loaded(row, lines);
  }

  @SuppressWarnings("unchecked")
  static Map<String, Object> readReq(Map<String, Object> b, List<Map<String, Object>> errors) {
    Map<String, Object> o = new LinkedHashMap<>();
    o.put("doc_type", oneOf(errors, "docType", b.get("docType"), new ArrayList<>(DOC_TYPES.keySet()), false, "ISSUE"));
    o.put("location_id", uuidField(errors, "locationId", b.get("locationId"), false));
    o.put("org_unit_id", uuidField(errors, "orgUnitId", b.get("orgUnitId"), false));
    o.put("requester_name", str(errors, "requesterName", b.get("requesterName"), true, 150, null, "ชื่อผู้เบิก"));
    String pos = str(errors, "requesterPosition", b.get("requesterPosition"), 150); o.put("requester_position", pos == null ? "" : pos);
    String ph = str(errors, "requesterPhone", b.get("requesterPhone"), false, 40, Pattern.compile("^[0-9+\\-\\s()]*$"), "เบอร์โทร"); o.put("requester_phone", ph == null ? "" : ph);
    o.put("purpose", Js.slice(s(b.get("purpose")), 2000));
    o.put("needed_date", dateField(errors, "neededDate", b.get("neededDate")));
    o.put("due_date", dateField(errors, "dueDate", b.get("dueDate")));
    if ("BORROW".equals(o.get("doc_type")) && o.get("due_date") == null) err(errors, "dueDate", "การยืมต้องระบุวันกำหนดคืน");
    List<Object> lines = Js.list(b.get("lines"));
    if (lines == null) lines = List.of();
    if (lines.isEmpty()) err(errors, "lines", "ต้องมีรายการอุปกรณ์อย่างน้อย 1 รายการ");
    if (lines.size() > 200) err(errors, "lines", "รายการต้องไม่เกิน 200 บรรทัด");
    List<Map<String, Object>> out = new ArrayList<>();
    for (int i = 0; i < Math.min(200, lines.size()); i++) {
      Object l = lines.get(i);
      Integer qty = intVal(Js.get(l, "qty"));
      if (qty == null || qty <= 0 || qty > 100000) err(errors, "lines[" + i + "].qty", "บรรทัด " + (i + 1) + ": จำนวนต้องเป็นจำนวนเต็มมากกว่า 0");
      out.add(o("item_id", uuidField(errors, "lines[" + i + "].itemId", Js.get(l, "itemId"), true), "qty", qty,
          "serial_no", Js.slice(s(Js.get(l, "serialNo")), 200), "stk_code", Js.slice(s(Js.get(l, "stkCode")), 100), "note", Js.slice(s(Js.get(l, "note")), 500)));
    }
    o.put("lines", out);
    return o;
  }
  @SuppressWarnings("unchecked")
  static void checkReqRefs(Db.Q c, Req req, Map<String, Object> o, List<Map<String, Object>> errors) {
    if (o.get("location_id") != null) {
      Row l = c.query("SELECT province_id FROM locations WHERE location_id=$1", o.get("location_id")).first();
      if (l == null || !inScope(req.user, l.get("province_id"))) err(errors, "locationId", "ไม่พบสถานที่ หรือไม่มีสิทธิ์");
    }
    if (o.get("org_unit_id") != null && c.query("SELECT 1 FROM org_units WHERE org_unit_id=$1", o.get("org_unit_id")).rowCount() == 0) err(errors, "orgUnitId", "ไม่พบหน่วยงาน");
    List<Map<String, Object>> lines = (List<Map<String, Object>>) o.get("lines");
    List<Object> ids = new ArrayList<>(new LinkedHashSet<>(lines.stream().map(l -> l.get("item_id")).filter(java.util.Objects::nonNull).toList()));
    Set<String> found = new HashSet<>();
    for (Row x : c.query("SELECT item_id FROM inventory_items WHERE item_id = ANY($1::uuid[]) AND is_active", ids).rows()) found.add(x.s("item_id"));
    for (int i = 0; i < lines.size(); i++) {
      Object id = lines.get(i).get("item_id");
      if (id != null && !found.contains(Js.string(id))) err(errors, "lines[" + i + "].itemId", "บรรทัด " + (i + 1) + ": ไม่พบอุปกรณ์หรือถูกปิดใช้งาน");
    }
  }
  @SuppressWarnings("unchecked")
  static void writeLines(Db.Q c, Object reqId, Object lines) {
    c.query("DELETE FROM requisition_lines WHERE req_id=$1", reqId);
    int n = 0;
    for (Map<String, Object> l : (List<Map<String, Object>>) lines)
      c.query("INSERT INTO requisition_lines (req_id, line_no, item_id, qty, serial_no, stk_code, note) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          reqId, ++n, l.get("item_id"), l.get("qty"), l.get("serial_no"), l.get("stk_code"), l.get("note"));
  }
  static List<String> allowed(Req req, Row row) {
    List<String> out = new ArrayList<>();
    for (var e : ACTIONS.entrySet()) {
      Action a = e.getValue();
      if (a.from().contains(row.s("status")) && (a.only() == null || a.only().equals(row.s("doc_type"))) && Auth.hasPerm(req.user, a.perm())
          && (!a.perm().equals("inventory.request") || Js.same(row.get("created_by"), req.user.get("id")) || Auth.hasPerm(req.user, "inventory.manage")))
        out.add(e.getKey());
    }
    return out;
  }

  /** รับเข้า (+) หรือปรับยอดให้ตรงของจริง (ตั้งยอดใหม่) */
  static void moveStock(Req req, Res res, String mode) {
    String id = uuidParam(req.param("id"), "อุปกรณ์");
    Integer n = intVal(req.b("qty"));
    if (n == null || (mode.equals("receive") ? n <= 0 : n < 0) || n > 1000000)
      throw ApiError.bad("VALIDATION_ERROR", mode.equals("receive") ? "จำนวนรับเข้าต้องเป็นจำนวนเต็มมากกว่า 0" : "ยอดที่นับได้ต้องเป็นจำนวนเต็มไม่ติดลบ");
    String note = Js.slice(s(req.b("note")), 500);
    if (mode.equals("adjust") && note.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "ปรับยอดต้องระบุเหตุผล");
    Row row = Db.tx(c -> {
      Row cur = c.query("SELECT * FROM inventory_items WHERE item_id=$1 FOR UPDATE", id).first();
      if (cur == null) throw ApiError.notFound("อุปกรณ์");
      int change = mode.equals("receive") ? n : n - cur.integer("stock_qty");
      if (change == 0) throw ApiError.bad("NO_CHANGE", "ยอดเท่าเดิม");
      Row x = c.query("UPDATE inventory_items SET stock_qty=stock_qty+$2, updated_at=now() WHERE item_id=$1 RETURNING *", id, change).first();
      c.query("INSERT INTO stock_movements (item_id, qty_change, balance, reason, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)",
          id, change, x.get("stock_qty"), mode.equals("receive") ? "RECEIVE" : "ADJUST", note, req.user.get("id"));
      audit(c, req, o("action", mode.equals("receive") ? "RECEIVE" : "ADJUST", "entity", "InventoryItem", "recordId", id, "target", x.get("item_code"),
          "before", o("stock_qty", cur.get("stock_qty")), "after", o("stock_qty", x.get("stock_qty")), "detail", o("note", note)));
      return x;
    });
    ok(req, res, itemApi(row));
  }

  public static Router router() {
    Router r = new Router();
    Handler read = Auth.requirePerm("equipment.read");

    // ---------------------------------------------------------------- คลังอุปกรณ์
    r.get("/items", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of("true"));
      if ("true".equals(req.q("activeOnly"))) where.add("i.is_active");
      if (!s(req.q("category")).isEmpty()) { params.add(s(req.q("category")).toUpperCase()); where.add("i.category=$" + params.size()); }
      if (!s(req.q("q")).isEmpty()) {
        params.add(likeEscape(s(req.q("q"))));
        int k = params.size();
        where.add("(i.item_code ILIKE $" + k + " OR i.item_name ILIKE $" + k + " OR i.brand ILIKE $" + k + " OR i.model ILIKE $" + k + ")");
      }
      if ("true".equals(req.q("lowStock"))) where.add("i.stock_qty <= i.min_qty");
      List<Row> rows = Db.q("""
          SELECT i.*, l.location_name,
            coalesce((SELECT sum(-m.qty_change) FROM stock_movements m WHERE m.item_id=i.item_id AND m.reason IN ('BORROW')), 0)
            - coalesce((SELECT sum(rl.qty) FROM requisition_lines rl JOIN requisitions rq USING (req_id)
                WHERE rl.item_id=i.item_id AND rq.doc_type='BORROW' AND rq.status='RETURNED'), 0) AS on_loan
          FROM inventory_items i LEFT JOIN locations l ON l.location_id=i.location_id WHERE""" + " " + String.join(" AND ", where) + " " + """
           ORDER BY i.category, i.item_name LIMIT 2000""", params.toArray()).rows();
      ok(req, res, rows.stream().map(x -> { Row y = new Row(x); y.put("on_loan", Js.numOrZero(x.get("on_loan"))); return itemApi(y); }).toList());
    });

    r.post("/items", Auth.requirePerm("inventory.manage"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readItem(b, errors, false);
      Integer initial = b.get("stockQty") == null || "".equals(b.get("stockQty")) ? Integer.valueOf(0) : intVal(b.get("stockQty"));
      if (initial == null || initial < 0) err(errors, "stockQty", "จำนวนเริ่มต้นต้องเป็นจำนวนเต็มไม่ติดลบ");
      throwIf(errors);
      Row row = Db.tx(c -> {
        if (c.query("SELECT 1 FROM inventory_items WHERE lower(item_code)=lower($1)", o.get("item_code")).rowCount() > 0)
          throw ApiError.conflict("ITEM_CODE_DUPLICATE", "รหัสอุปกรณ์ " + Js.string(o.get("item_code")) + " มีอยู่แล้ว");
        Row x = c.query("""
            INSERT INTO inventory_items (item_code, item_name, category, brand, model, unit, stock_qty, min_qty, location_id, note, is_active)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *""",
            o.get("item_code"), o.get("item_name"), o.get("category"), o.get("brand"), o.get("model"), o.get("unit"), initial, o.get("min_qty"), o.get("location_id"),
            Js.truthy(o.get("note")) ? o.get("note") : "", o.get("is_active")).first();
        if (initial > 0) c.query("INSERT INTO stock_movements (item_id, qty_change, balance, reason, note, created_by) VALUES ($1,$2,$2,'RECEIVE','ยอดยกมา',$3)", x.get("item_id"), initial, req.user.get("id"));
        audit(c, req, o("action", "CREATE", "entity", "InventoryItem", "recordId", x.get("item_id"), "target", x.get("item_code"), "after", itemApi(x)));
        return x;
      });
      ok(req, res, itemApi(row), 201);
    });

    r.patch("/items/:id", Auth.requirePerm("inventory.manage"), (req, res) -> {
      String id = uuidParam(req.param("id"), "อุปกรณ์");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readItem(req.bodyMap(), errors, true);
      if (req.hasBodyKey("stockQty")) err(errors, "stockQty", "ปรับยอดคงคลังผ่านการรับเข้า / ปรับยอด เพื่อเก็บประวัติ");
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM inventory_items WHERE item_id=$1 FOR UPDATE", id).first();
        if (cur == null) throw ApiError.notFound("อุปกรณ์");
        if (Js.truthy(o.get("item_code")) && c.query("SELECT 1 FROM inventory_items WHERE lower(item_code)=lower($1) AND item_id<>$2", o.get("item_code"), id).rowCount() > 0)
          throw ApiError.conflict("ITEM_CODE_DUPLICATE", "รหัสอุปกรณ์ " + Js.string(o.get("item_code")) + " มีอยู่แล้ว");
        List<String> keys = o.keySet().stream().filter(k -> !Js.string(cur.get(k)).equals(Js.string(o.get(k)))).toList();
        if (keys.isEmpty()) return cur;
        List<Object> vals = new ArrayList<>(List.of(id));
        List<String> sets = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) { sets.add(keys.get(i) + "=$" + (i + 2)); vals.add(o.get(keys.get(i))); }
        Row x = c.query("UPDATE inventory_items SET " + String.join(",", sets) + ", updated_at=now() WHERE item_id=$1 RETURNING *", vals.toArray()).first();
        Map<String, Object> before = new LinkedHashMap<>(), after = new LinkedHashMap<>();
        for (String k : keys) { before.put(k, cur.get(k)); after.put(k, x.get(k)); }
        audit(c, req, o("action", "UPDATE", "entity", "InventoryItem", "recordId", id, "target", x.get("item_code"), "before", before, "after", after));
        return x;
      });
      ok(req, res, itemApi(row));
    });
    r.post("/items/:id/receive", Auth.requirePerm("inventory.manage"), (req, res) -> moveStock(req, res, "receive"));
    r.post("/items/:id/adjust", Auth.requirePerm("inventory.manage"), (req, res) -> moveStock(req, res, "adjust"));

    r.get("/items/:id/movements", read, (req, res) -> {
      String id = uuidParam(req.param("id"), "อุปกรณ์");
      List<Row> rows = Db.q("""
          SELECT m.*, u.username, rq.req_no FROM stock_movements m LEFT JOIN users u ON u.id=m.created_by
          LEFT JOIN requisitions rq ON rq.req_id=m.req_id WHERE m.item_id=$1 ORDER BY m.movement_id DESC LIMIT 300""", id).rows();
      ok(req, res, rows.stream().map(m -> o("movementId", m.s("movement_id"), "qtyChange", m.get("qty_change"), "balance", m.get("balance"), "reason", m.get("reason"),
          "reqId", m.get("req_id"), "reqNo", m.get("req_no"), "note", m.get("note"), "by", m.get("username"), "at", m.get("created_at"))).toList());
    });

    // ---------------------------------------------------------------- เอกสาร เบิก / ยืม / คืน
    r.get("/requisitions", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of("true"));
      java.util.function.Function<Object, String> p = v -> { params.add(v); return "$" + params.size(); };
      if (req.user.get("province_ids") != null) where.add("(r.created_by=" + p.apply(req.user.get("id")) + " OR l.province_id = ANY(" + p.apply(req.user.get("province_ids")) + "::int[]))");
      if (!s(req.q("status")).isEmpty()) where.add("r.status = ANY(" + p.apply(List.of(s(req.q("status")).toUpperCase().split(","))) + "::varchar[])");
      if (!s(req.q("docType")).isEmpty()) where.add("r.doc_type=" + p.apply(s(req.q("docType")).toUpperCase()));
      if ("true".equals(req.q("mine"))) where.add("r.created_by=" + p.apply(req.user.get("id")));
      if (!s(req.q("q")).isEmpty()) {
        String like = p.apply(likeEscape(s(req.q("q"))));
        where.add("(r.req_no ILIKE " + like + " OR r.requester_name ILIKE " + like + " OR r.purpose ILIKE " + like + ")");
      }
      if ("true".equals(req.q("overdue"))) where.add("r.doc_type='BORROW' AND r.status='COMPLETED' AND r.due_date < current_date");
      String sel = REQ_SELECT.replaceFirst("SELECT r\\.\\*,", "SELECT r.*, (SELECT count(*)::int FROM requisition_lines x WHERE x.req_id=r.req_id) AS item_count, (SELECT coalesce(sum(qty),0)::int FROM requisition_lines x WHERE x.req_id=r.req_id) AS total_qty,");
      List<Row> rows = Db.q(sel + " WHERE " + String.join(" AND ", where) + " ORDER BY r.created_at DESC LIMIT 500", params.toArray()).rows();
      ok(req, res, rows.stream().map(x -> reqApi(x, null)).toList());
    });

    r.post("/requisitions", Auth.requirePerm("inventory.request"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readReq(b, errors);
      throwIf(errors);
      Loaded out = Db.tx(c -> {
        checkReqRefs(c, req, o, errors);
        throwIf(errors);
        String reqNo = nextReqNo(c, prefixFor(c, o.get("location_id")), (String) o.get("doc_type"));
        String status = Js.truthy(b.get("submit")) ? "SUBMITTED" : "DRAFT";
        Object rid = c.query("""
            INSERT INTO requisitions (req_no, doc_type, status, location_id, org_unit_id, requester_name, requester_position,
              requester_phone, purpose, needed_date, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING req_id""",
            reqNo, o.get("doc_type"), status, o.get("location_id"), o.get("org_unit_id"), o.get("requester_name"), o.get("requester_position"), o.get("requester_phone"),
            o.get("purpose"), o.get("needed_date"), o.get("due_date"), req.user.get("id")).first().get("req_id");
        writeLines(c, rid, o.get("lines"));
        audit(c, req, o("action", "CREATE", "entity", "Requisition", "recordId", rid, "target", reqNo,
            "after", o("doc_type", o.get("doc_type"), "status", status, "lines", ((List<?>) o.get("lines")).size())));
        return loadReq(c, req, rid, false);
      });
      ok(req, res, reqApi(out.row(), out.lines()), 201);
    });

    r.get("/requisitions/:id", read, (req, res) -> {
      Loaded l = loadReq(Db.POOL, req, req.param("id"), false);
      Map<String, Object> m = reqApi(l.row(), l.lines());
      m.put("allowedActions", allowed(req, l.row()));
      ok(req, res, m);
    });

    r.patch("/requisitions/:id", Auth.requirePerm("inventory.request"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readReq(b, errors);
      if (!Js.isInteger(b.get("version"))) err(errors, "version", "ต้องส่ง version ล่าสุด");
      throwIf(errors);
      Loaded out = Db.tx(c -> {
        Row row = loadReq(c, req, req.param("id"), true).row();
        if (!List.of("DRAFT", "SUBMITTED").contains(row.s("status"))) throw ApiError.conflict("NOT_EDITABLE", "เอกสารสถานะ " + STATUS_TH.get(row.s("status")) + " แก้ไขไม่ได้");
        if (!Js.same(row.get("created_by"), req.user.get("id")) && !Auth.hasPerm(req.user, "inventory.manage")) throw new ApiError(403, "FORBIDDEN", "แก้ได้เฉพาะผู้สร้างเอกสาร");
        if (!Js.same(row.get("row_version"), b.get("version"))) throw ApiError.conflict("VERSION_CONFLICT", "เอกสารถูกแก้ไขไปแล้ว กรุณาโหลดใหม่");
        if (!Js.same(o.get("doc_type"), row.get("doc_type"))) throw ApiError.bad("VALIDATION_ERROR", "เปลี่ยนประเภทเอกสารไม่ได้ ให้ยกเลิกแล้วสร้างใหม่");
        checkReqRefs(c, req, o, errors);
        throwIf(errors);
        c.query("""
            UPDATE requisitions SET location_id=$2, org_unit_id=$3, requester_name=$4, requester_position=$5, requester_phone=$6,
              purpose=$7, needed_date=$8, due_date=$9, row_version=row_version+1, updated_at=now() WHERE req_id=$1""",
            row.get("req_id"), o.get("location_id"), o.get("org_unit_id"), o.get("requester_name"), o.get("requester_position"), o.get("requester_phone"),
            o.get("purpose"), o.get("needed_date"), o.get("due_date"));
        writeLines(c, row.get("req_id"), o.get("lines"));
        audit(c, req, o("action", "UPDATE", "entity", "Requisition", "recordId", row.get("req_id"), "target", row.get("req_no"), "after", o("lines", ((List<?>) o.get("lines")).size())));
        return loadReq(c, req, row.get("req_id"), false);
      });
      ok(req, res, reqApi(out.row(), out.lines()));
    });

    r.post("/requisitions/:id/actions/:action", Auth.requirePerm("equipment.read"), (req, res) -> {
      String act = req.param("action");
      Action a = ACTIONS.get(act);
      if (a == null) throw ApiError.notFound("คำสั่ง");
      String note = Js.slice(s(req.b("note")), 500);
      Loaded out = Db.tx(c -> {
        Loaded l = loadReq(c, req, req.param("id"), true);
        Row row = l.row();
        if (!allowed(req, row).contains(act)) {
          if (!Auth.hasPerm(req.user, a.perm())) throw new ApiError(403, "FORBIDDEN", "สิทธิ์ไม่พอสำหรับคำสั่งนี้");
          throw ApiError.conflict("INVALID_TRANSITION", "เอกสารสถานะ " + STATUS_TH.get(row.s("status")) + " ทำคำสั่งนี้ไม่ได้");
        }
        if (Js.isInteger(req.b("version")) && !Js.same(req.b("version"), row.get("row_version"))) throw ApiError.conflict("VERSION_CONFLICT", "เอกสารถูกแก้ไขไปแล้ว กรุณาโหลดใหม่");
        int sign = 0;
        String reason = null;
        if (act.equals("complete")) { sign = "RETURN".equals(row.get("doc_type")) ? 1 : -1; reason = row.s("doc_type"); }
        if (act.equals("return")) { sign = 1; reason = "RETURN"; }
        if (sign != 0) {
          List<Map<String, Object>> shortList = new ArrayList<>();
          for (Row ln : l.lines()) {
            Row it = c.query("SELECT stock_qty, item_code FROM inventory_items WHERE item_id=$1 FOR UPDATE", ln.get("item_id")).first();
            if (sign < 0 && it.integer("stock_qty") < ln.integer("qty"))
              shortList.add(o("itemId", ln.get("item_id"), "itemCode", it.get("item_code"), "stock", it.get("stock_qty"), "need", ln.get("qty"),
                  "message", it.s("item_code") + " คงเหลือ " + it.s("stock_qty") + " ไม่พอจ่าย " + ln.s("qty")));
          }
          if (!shortList.isEmpty()) throw ApiError.conflict("INSUFFICIENT_STOCK", "สต็อกไม่พอจ่าย", shortList);
          for (Row ln : l.lines()) {
            Row x = c.query("UPDATE inventory_items SET stock_qty=stock_qty+$2, updated_at=now() WHERE item_id=$1 RETURNING stock_qty", ln.get("item_id"), sign * ln.integer("qty")).first();
            c.query("INSERT INTO stock_movements (item_id, qty_change, balance, reason, req_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
                ln.get("item_id"), sign * ln.integer("qty"), x.get("stock_qty"), reason, row.get("req_id"), row.s("req_no") + (note.isEmpty() ? "" : " · " + note), req.user.get("id"));
          }
        }
        String extra = switch (act) { case "approve" -> ", approved_by=$3, approved_at=now()"; case "complete" -> ", completed_by=$3, completed_at=now()"; case "return" -> ", returned_at=now()"; default -> ""; };
        if (extra.contains("$3")) c.query("UPDATE requisitions SET status=$2, row_version=row_version+1, updated_at=now()" + extra + " WHERE req_id=$1", row.get("req_id"), a.to(), req.user.get("id"));
        else c.query("UPDATE requisitions SET status=$2, row_version=row_version+1, updated_at=now()" + extra + " WHERE req_id=$1", row.get("req_id"), a.to());
        audit(c, req, o("action", "STATUS_CHANGE", "entity", "Requisition", "recordId", row.get("req_id"), "target", row.get("req_no"),
            "before", o("status", row.get("status")), "after", o("status", a.to()), "detail", o("reason", note)));
        return loadReq(c, req, row.get("req_id"), false);
      });
      Map<String, Object> m = reqApi(out.row(), out.lines());
      m.put("allowedActions", allowed(req, out.row()));
      ok(req, res, m);
    });

    // แบบฟอร์ม Word "รายการเบิก / ยืม / คืน อุปกรณ์คอมพิวเตอร์" (A4 แนวนอน ฟอนต์ TH Sarabun New)
    r.get("/requisitions/:id/docx", read, (req, res) -> {
      Loaded l = loadReq(Db.POOL, req, req.param("id"), false);
      byte[] buf = requisitionDocx(l.row(), l.lines());
      audit(req, o("action", "EXPORT", "entity", "Requisition", "recordId", l.row().get("req_id"), "target", l.row().s("req_no") + ".docx"));
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.set("Content-Disposition", "attachment; filename=\"" + l.row().s("req_no") + ".docx\"");
      res.send(buf);
    });

    r.get("/summary", read, (req, res) -> {
      Row k = Db.q("""
          SELECT
            (SELECT count(*)::int FROM inventory_items WHERE is_active) AS items,
            (SELECT count(*)::int FROM inventory_items WHERE is_active AND stock_qty <= min_qty) AS low_stock,
            (SELECT count(*)::int FROM requisitions WHERE status='SUBMITTED') AS pending,
            (SELECT count(*)::int FROM requisitions WHERE status='APPROVED') AS to_issue,
            (SELECT count(*)::int FROM requisitions WHERE doc_type='BORROW' AND status='COMPLETED') AS on_loan,
            (SELECT count(*)::int FROM requisitions WHERE doc_type='BORROW' AND status='COMPLETED' AND due_date < current_date) AS overdue""").first();
      ok(req, res, o("items", k.get("items"), "lowStock", k.get("low_stock"), "pendingApproval", k.get("pending"), "toIssue", k.get("to_issue"), "onLoan", k.get("on_loan"), "overdue", k.get("overdue")));
    });
    return r;
  }

  // ------------------------------------------------------------------ Word (Apache POI XWPF แทนไลบรารี docx)
  static final String FONT = "TH Sarabun New";
  static final String[] MONTHS = {"มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"};
  static String thDate(Object d) {
    if (d == null) return "........................";
    ZonedDateTime z = ((Instant) d).atZone(Th.BKK);
    return z.getDayOfMonth() + " " + MONTHS[z.getMonthValue() - 1] + " " + (z.getYear() + 543);
  }
  static XWPFRun run(XWPFParagraph p, String text, int halfPoints, boolean bold) {
    XWPFRun r = p.createRun();
    r.setText(text == null ? "" : text);
    r.setFontFamily(FONT);
    r.setFontSize(halfPoints / 2.0);
    r.setBold(bold);
    return r;
  }
  static void cell(XWPFTableCell c, String text, int w, boolean bold, boolean left) {
    c.setWidth(String.valueOf(w));
    XWPFParagraph p = c.getParagraphs().get(0);
    p.setAlignment(left ? ParagraphAlignment.LEFT : ParagraphAlignment.CENTER);
    p.setSpacingAfter(0);
    run(p, text, 26, bold);
    c.setVerticalAlignment(XWPFTableCell.XWPFVertAlign.CENTER);
  }

  public static byte[] requisitionDocx(Row row, List<Row> lines) throws Exception {
    int[] cols = {700, 2900, 1500, 1800, 2000, 1500, 900, 900, 2300};
    String[] head = {"ลำดับ", "รายการอุปกรณ์", "ยี่ห้อ", "รุ่น / Model", "SERIAL NO.", "STK NO.", "จำนวน", "หน่วย", "หมายเหตุ"};
    try (XWPFDocument doc = new XWPFDocument(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      doc.getProperties().getCoreProperties().setCreator("Enterprise Asset Platform");
      doc.getProperties().getCoreProperties().setTitle(row.s("req_no"));
      CTSectPr sect = doc.getDocument().getBody().addNewSectPr();
      CTPageSz sz = sect.addNewPgSz();
      sz.setOrient(STPageOrientation.LANDSCAPE); sz.setW(BigInteger.valueOf(16838)); sz.setH(BigInteger.valueOf(11906));
      CTPageMar mar = sect.addNewPgMar();
      for (var f : List.<java.util.function.Consumer<BigInteger>>of(mar::setTop, mar::setBottom, mar::setLeft, mar::setRight)) f.accept(BigInteger.valueOf(720));
      String dt = DOC_TYPES.get(row.s("doc_type"));
      XWPFParagraph t = doc.createParagraph(); t.setAlignment(ParagraphAlignment.CENTER); t.setSpacingAfter(60);
      run(t, "รายการ" + dt + " อุปกรณ์คอมพิวเตอร์และอุปกรณ์เครือข่าย", 36, true);
      XWPFParagraph p1 = doc.createParagraph(); p1.setAlignment(ParagraphAlignment.RIGHT); p1.setSpacingAfter(40);
      run(p1, "เลขที่เอกสาร: ", 28, true); run(p1, row.s("req_no"), 28, false); run(p1, "     วันที่: ", 28, true); run(p1, thDate(row.get("created_at")), 28, false);
      XWPFParagraph p2 = doc.createParagraph(); p2.setSpacingAfter(40);
      run(p2, "ผู้ขอ: ", 28, true); run(p2, row.s("requester_name"), 28, false); run(p2, "  ตำแหน่ง: ", 28, true);
      run(p2, Js.truthy(row.get("requester_position")) ? row.s("requester_position") : "-", 28, false);
      run(p2, "  โทร: ", 28, true); run(p2, Js.truthy(row.get("requester_phone")) ? row.s("requester_phone") : "-", 28, false);
      XWPFParagraph p3 = doc.createParagraph(); p3.setSpacingAfter(40);
      run(p3, "หน่วยงาน: ", 28, true); run(p3, Js.truthy(row.get("org_unit_name")) ? row.s("org_unit_name") : "-", 28, false);
      run(p3, "  สถานที่ใช้งาน: ", 28, true); run(p3, Js.truthy(row.get("location_name")) ? row.s("location_name") : "-", 28, false);
      run(p3, "  ต้องการใช้วันที่: ", 28, true); run(p3, row.get("needed_date") != null ? thDate(row.get("needed_date")) : "-", 28, false);
      if ("BORROW".equals(row.get("doc_type"))) { run(p3, "  กำหนดคืน: ", 28, true); run(p3, thDate(row.get("due_date")), 28, false); }
      XWPFParagraph p4 = doc.createParagraph(); p4.setSpacingAfter(120);
      run(p4, "วัตถุประสงค์: ", 28, true); run(p4, Js.truthy(row.get("purpose")) ? row.s("purpose") : "-", 28, false);
      int minRows = Math.max(lines.size(), 8);
      XWPFTable table = doc.createTable(minRows + 1, cols.length);
      XWPFTableRow hr = table.getRow(0);
      hr.setRepeatHeader(true);
      for (int k = 0; k < cols.length; k++) cell(hr.getCell(k), head[k], cols[k], true, false);
      for (int i = 0; i < minRows; i++) {
        XWPFTableRow tr = table.getRow(i + 1);
        Row l = i < lines.size() ? lines.get(i) : null;
        String[] v = l == null ? new String[cols.length] : new String[] {String.valueOf(i + 1), l.s("item_name"), l.s("brand"), l.s("model"), l.s("serial_no"), l.s("stk_code"), l.s("qty"), l.s("unit"), l.s("note")};
        for (int k = 0; k < cols.length; k++) cell(tr.getCell(k), v[k] == null ? "" : v[k], cols[k], false, l != null && (k == 1 || k == 8));
      }
      XWPFParagraph st = doc.createParagraph(); st.setSpacingAfter(300);
      run(st, "สถานะเอกสาร: " + STATUS_TH.get(row.s("status")) + (row.get("approved_at") != null ? " · อนุมัติ " + thDate(row.get("approved_at")) : "")
          + (row.get("completed_at") != null ? " · จ่าย/รับ " + thDate(row.get("completed_at")) : ""), 24, false);
      XWPFTable sign = doc.createTable(1, 3);
      sign.removeBorders();
      String[] labels = {"ผู้" + dt, "ผู้อนุมัติ", "RETURN".equals(row.get("doc_type")) ? "ผู้รับคืน" : "ผู้จ่าย"};
      for (int k = 0; k < 3; k++) {
        XWPFTableCell c = sign.getRow(0).getCell(k);
        c.setWidth("4833");
        XWPFParagraph a = c.getParagraphs().get(0); a.setAlignment(ParagraphAlignment.CENTER); a.setSpacingAfter(0);
        run(a, "ลงชื่อ .............................. " + labels[k], 28, false);
        XWPFParagraph b = c.addParagraph(); b.setAlignment(ParagraphAlignment.CENTER); b.setSpacingAfter(0);
        run(b, "(........................................)", 28, false);
        XWPFParagraph d = c.addParagraph(); d.setAlignment(ParagraphAlignment.CENTER); d.setSpacingAfter(200);
        run(d, "วันที่ ......../......../........", 28, false);
      }
      doc.write(out);
      return out.toByteArray();
    }
  }
}
