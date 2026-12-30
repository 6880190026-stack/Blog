package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.*;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;

/**
 * คำขอเปลี่ยนแปลงอุปกรณ์จากหน้างาน (ย้ายจุด / เปลี่ยนเครื่อง / ติดตั้งเพิ่ม / ถอดออก) — แปลงจาก src/changes.js
 * ผู้ปฏิบัติงานส่งคำขอ → Central Admin อนุมัติ → ระบบปรับทะเบียนและตำแหน่งบนผังให้ทันที
 */
public final class Changes {
  private Changes() {}
  static final List<String> TYPES = List.of("MOVE", "REPLACE", "ADD", "REMOVE");
  static final Map<String, String> TYPE_TH = Map.of("MOVE", "ย้ายตำแหน่ง", "REPLACE", "เปลี่ยนเครื่อง", "ADD", "ติดตั้งเพิ่ม", "REMOVE", "ถอดออก");
  static final List<String> AFTER_REMOVE = List.of("IN_STOCK", "IN_MAINTENANCE", "RETIRED");
  static final String SITE_LOCS = "WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1 UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)";

  /** เลขที่คำขอ <รหัสไซต์>-CHG-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ> เช่น KBI-CHG-6912-001 */
  static String nextNo(Db.Q c, Object code) {
    ZonedDateTime bkk = Instant.now().plusSeconds(7 * 3600).atZone(ZoneOffset.UTC);
    String sc = Js.slice(Js.string(Js.or(code, "HQ")).toUpperCase().replaceAll("[^A-Z0-9]", ""), 10);
    if (sc.isEmpty()) sc = "HQ";
    String head = sc + "-CHG-" + String.valueOf(bkk.getYear() + 543).substring(2) + String.format("%02d", bkk.getMonthValue()) + "-";
    c.query("SELECT pg_advisory_xact_lock(hashtext($1))", head);
    Row last = c.query("SELECT request_no FROM change_requests WHERE request_no LIKE $1 ORDER BY request_no DESC LIMIT 1", head + "%").first();
    return head + String.format("%03d", last == null ? 1 : Integer.parseInt(last.s("request_no").substring(head.length())) + 1);
  }

  static final String SELECT = """
      SELECT r.*, s.code AS site_code, s.name AS site_name, s.province_id, p.name AS province_name,
          e.asset_tag, e.equipment_name, e.point_code, e.pos_floor, e.pos_x_m, e.pos_y_m, t.type_code, t.type_name,
          coalesce(nullif(ru.display_name,''), ru.username) AS requested_by_name, coalesce(nullif(vu.display_name,''), vu.username) AS reviewed_by_name
        FROM change_requests r LEFT JOIN sites s ON s.id=r.site_id LEFT JOIN provinces p ON p.id=s.province_id
        LEFT JOIN equipment e ON e.equipment_id=r.equipment_id LEFT JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id
        LEFT JOIN users ru ON ru.id=r.requested_by LEFT JOIN users vu ON vu.id=r.reviewed_by""";

  static Map<String, Object> toApi(Row r) {
    return o("requestId", r.get("request_id"), "requestNo", r.get("request_no"), "changeType", r.get("change_type"), "changeTypeName", TYPE_TH.get(r.s("change_type")),
        "status", r.get("status"), "siteId", r.get("site_id"), "siteCode", r.get("site_code"), "siteName", r.get("site_name"), "provinceName", r.get("province_name"),
        "equipment", r.get("equipment_id") == null ? null : o("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "equipmentName", r.get("equipment_name"),
            "typeCode", r.get("type_code"), "typeName", r.get("type_name"), "pointCode", r.get("point_code"), "posFloor", r.get("pos_floor"),
            "posX", r.get("pos_x_m") == null ? null : Js.num(r.get("pos_x_m")), "posY", r.get("pos_y_m") == null ? null : Js.num(r.get("pos_y_m"))),
        "payload", r.get("payload"), "before", r.get("before_data"), "note", r.get("note"), "requestedBy", r.get("requested_by"), "requestedByName", r.get("requested_by_name"),
        "requestedAt", r.get("requested_at"), "reviewedByName", r.get("reviewed_by_name"), "reviewedAt", r.get("reviewed_at"), "reviewNote", r.get("review_note"), "result", r.get("result"));
  }
  static void central(Req req) { if (!isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "เฉพาะ Central Admin อนุมัติคำขอได้"); }
  static Row siteFor(Db.Q c, Row user, Object siteId) {
    Row site = c.query("SELECT id, code, name, province_id FROM sites WHERE id=$1 AND NOT archived", siteId).first();
    if (site == null || !inScope(user, site.get("province_id"))) throw ApiError.notFound("อาคาร");
    return site;
  }
  /** สถานที่ทั้งหมดที่เชื่อมกับอาคาร (สถานที่หลักอยู่แรก) */
  static List<Row> siteLocations(Db.Q c, Object siteId) {
    return c.query(SITE_LOCS + " SELECT l.location_id, l.site_id FROM locations l WHERE l.location_id IN (SELECT location_id FROM sub) ORDER BY (l.site_id IS NULL), l.location_code", siteId).rows();
  }
  static boolean hasLoc(List<Row> locs, Object id) { return locs.stream().anyMatch(l -> Js.same(l.get("location_id"), id)); }
  static Object locInSite(Db.Q c, Object siteId, String locationId, List<Map<String, Object>> errors) {
    List<Row> locs = siteLocations(c, siteId);
    if (locs.isEmpty()) { err(errors, "locationId", "อาคารนี้ยังไม่ได้เชื่อมกับสถานที่ในทะเบียนครุภัณฑ์"); return null; }
    if (locationId == null) return locs.get(0).get("location_id");
    if (!hasLoc(locs, locationId)) err(errors, "locationId", "สถานที่ไม่ได้อยู่ในอาคารนี้");
    return locationId;
  }
  /** ตำแหน่งบนผัง (บังคับครบ ชั้น/x/y) */
  static Map<String, Object> readPos(Map<String, Object> b, List<Map<String, Object>> errors) {
    Map<String, Object> in = new LinkedHashMap<>();
    in.put("posFloor", b.get("posFloor")); in.put("posX", b.get("posX")); in.put("posY", b.get("posY")); in.put("pointCode", b.get("pointCode"));
    Map<String, Object> m = Assets.readMaster(in, errors, true);
    if (m.get("pos_floor") == null && errors.isEmpty()) err(errors, "posFloor", "ต้องเลือกตำแหน่งบนผัง");
    return o("posFloor", m.get("pos_floor"), "posX", m.get("pos_x_m"), "posY", m.get("pos_y_m"), "pointCode", m.get("point_code"));
  }
  /** ข้อมูลเครื่องใหม่ (ADD / REPLACE) */
  static Map<String, Object> readNewEquipment(Map<String, Object> b, List<Map<String, Object>> errors, boolean typeOptional) {
    Map<String, Object> raw = new LinkedHashMap<>(b);
    if (typeOptional && !Js.truthy(raw.get("equipmentTypeId"))) raw.put("equipmentTypeId", "00000000-0000-0000-0000-000000000000");
    Map<String, Object> in = new LinkedHashMap<>();
    for (String k : List.of("assetTag", "equipmentName", "equipmentTypeId", "serialNumber", "manufacturerId", "model")) in.put(k, raw.get(k));
    Map<String, Object> m = Assets.readMaster(in, errors, true);
    Ident ip = !s(b.get("ip")).isEmpty() ? normIdentifier(errors, "IP", b.get("ip"), "ip") : null;
    return o("assetTag", m.get("asset_tag"), "equipmentName", m.get("equipment_name"),
        "equipmentTypeId", typeOptional && !Js.truthy(b.get("equipmentTypeId")) ? null : m.get("equipment_type_id"),
        "serialNumber", Js.truthy(m.get("serial_number")) ? m.get("serial_number") : null, "manufacturerId", Js.truthy(m.get("manufacturer_id")) ? m.get("manufacturer_id") : null,
        "model", Js.truthy(m.get("model")) ? m.get("model") : null, "ip", ip == null ? null : ip.value());
  }
  static Row loadReq(Db.Q c, Req req, boolean lock) {
    String id = uuidParam(req.param("id"), "คำขอ");
    if (lock) c.query("SELECT 1 FROM change_requests WHERE request_id=$1 FOR UPDATE", id);
    Row row = c.query(SELECT + " WHERE r.request_id=$1", id).first();
    if (row == null || !inScope(req.user, row.get("province_id"))) throw ApiError.notFound("คำขอ");
    return row;
  }
  static Double numOrNull(Object v) { return v == null ? null : Js.num(v); }

  // -------------------------------------------------------------- อนุมัติ = ปรับทะเบียนและตำแหน่งบนผัง
  static Row createEquipment(Db.Q c, Req req, Map<String, Object> n, Object locationId, Object orgId, Map<String, Object> pos) {
    Assets.assertUniqueTag(c, n.get("assetTag"), null);
    Object id = c.query("""
        INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model, description,
          criticality, lifecycle_status, currency_code, location_id, owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
        VALUES ($1,$2,$3,$4,$5,$6,'',$7,'DEPLOYED','THB',$8,$9,$10,$10,$11,$12,$13,$14) RETURNING equipment_id""",
        n.get("assetTag"), n.get("serialNumber"), n.get("equipmentName"), n.get("equipmentTypeId"), n.get("manufacturerId"), n.get("model"),
        Js.truthy(n.get("criticality")) ? n.get("criticality") : "MEDIUM", locationId, orgId, req.user.get("id"),
        pos.get("pointCode"), pos.get("posFloor"), pos.get("posX"), pos.get("posY")).first().get("equipment_id");
    Map<String, Object> eqm = new HashMap<>(); eqm.put("equipment_id", id); eqm.put("lifecycle_status", null);
    Assets.writeStatus(c, req, eqm, "LIFECYCLE", "DEPLOYED", "ติดตั้งตามคำขอจากหน้างาน", null, null);
    if (orgId != null) c.query("INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, location_id, reason, created_by) VALUES ($1,$2,$3,'ติดตั้งตามคำขอจากหน้างาน',$4)",
        id, orgId, locationId, req.user.get("id"));
    if (Js.truthy(n.get("ip"))) Assets.addIdentifier(c, id, new Ident("IP", Js.string(n.get("ip"))), true);
    Row created = Assets.loadEquipment(c, req.user, id);
    audit(c, req, o("action", "CREATE", "entity", "Equipment", "recordId", id, "target", n.get("assetTag"), "after", Assets.toApi(created)));
    return created;
  }
  static void setPos(Db.Q c, Req req, Row eq, Map<String, Object> pos, String reason) {
    c.query("UPDATE equipment SET point_code=$2, pos_floor=$3, pos_x_m=$4, pos_y_m=$5, row_version=row_version+1, updated_at=now(), updated_by=$6 WHERE equipment_id=$1",
        eq.get("equipment_id"), pos.get("pointCode"), pos.get("posFloor"), pos.get("posX"), pos.get("posY"), req.user.get("id"));
    audit(c, req, o("action", "POSITION_CHANGE", "entity", "Equipment", "recordId", eq.get("equipment_id"), "target", eq.get("asset_tag"),
        "before", o("point_code", eq.get("point_code"), "pos_floor", eq.get("pos_floor"), "pos_x_m", numOrNull(eq.get("pos_x_m")), "pos_y_m", numOrNull(eq.get("pos_y_m"))),
        "after", o("point_code", pos.get("pointCode"), "pos_floor", pos.get("posFloor"), "pos_x_m", pos.get("posX"), "pos_y_m", pos.get("posY")), "detail", o("reason", reason)));
  }
  static void moveLocation(Db.Q c, Req req, Row eq, Object locationId, String reason) {
    if (locationId == null || Js.same(locationId, eq.get("location_id"))) return;
    if (eq.get("owner_org_unit_id") != null) { Assets.transfer(c, req, eq, locationId, Assets.UNDEF, Assets.UNDEF, reason); return; }
    c.query("UPDATE equipment SET location_id=$2, row_version=row_version+1, updated_at=now(), updated_by=$3 WHERE equipment_id=$1", eq.get("equipment_id"), locationId, req.user.get("id"));
    audit(c, req, o("action", "TRANSFER", "entity", "Equipment", "recordId", eq.get("equipment_id"), "target", eq.get("asset_tag"),
        "before", o("location_id", eq.get("location_id")), "after", o("location_id", locationId), "detail", o("reason", reason)));
  }
  static String takeOut(Db.Q c, Req req, Row eq, String target, String reason) {
    Row fresh = Assets.loadEquipment(c, req.user, eq.get("equipment_id"));
    Map<String, Object> empty = new HashMap<>(); empty.put("pointCode", null); empty.put("posFloor", null); empty.put("posX", null); empty.put("posY", null);
    setPos(c, req, fresh, empty, reason);
    Row now = Assets.loadEquipment(c, req.user, eq.get("equipment_id"));
    if (!target.equals(now.s("lifecycle_status")) && Assets.TRANSITIONS.getOrDefault(now.s("lifecycle_status"), List.of()).contains(target)) {
      Assets.transition(c, req, now, target, reason, null);
      return target;
    }
    return now.s("lifecycle_status");
  }

  public static Router router() {
    Router r = new Router();
    Handler read = Auth.requirePerm("equipment.read");

    // -------------------------------------------------------------- สร้างคำขอ
    r.post("/", Auth.requirePerm("inventory.request"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      String type = s(b.get("changeType")).toUpperCase();
      if (!TYPES.contains(type)) err(errors, "changeType", "changeType ต้องเป็น " + String.join("/", TYPES));
      double siteIdD = Js.num(b.get("siteId"));
      if (!(Js.isFinite(siteIdD) && siteIdD == Math.rint(siteIdD))) err(errors, "siteId", "ต้องระบุอาคาร");
      String note = Js.slice(s(b.get("note")), 2000);
      throwIf(errors);
      int siteId = (int) siteIdD;
      Row out = Db.tx(c -> {
        Row site = siteFor(c, req.user, siteId);
        Row eq = null;
        if (!type.equals("ADD")) {
          String id = uuidField(errors, "equipmentId", b.get("equipmentId"), true);
          throwIf(errors);
          eq = Assets.loadEquipment(c, req.user, id, true);
          if (!hasLoc(siteLocations(c, site.get("id")), eq.get("location_id"))) throw ApiError.bad("NOT_IN_SITE", eq.s("asset_tag") + " ไม่ได้อยู่ในอาคาร " + site.s("code"));
          Row pend = c.query("SELECT request_no FROM change_requests WHERE equipment_id=$1 AND status='PENDING'", eq.get("equipment_id")).first();
          if (pend != null) throw ApiError.conflict("PENDING_EXISTS", eq.s("asset_tag") + " มีคำขอ " + pend.s("request_no") + " รออนุมัติอยู่แล้ว");
        }
        Map<String, Object> p = new LinkedHashMap<>();
        switch (type) {
          case "MOVE" -> {
            p.putAll(readPos(b, errors));
            if (Js.truthy(b.get("locationId"))) p.put("locationId", locInSite(c, site.get("id"), uuidField(errors, "locationId", b.get("locationId"), false), errors));
            throwIf(errors);
            Object pc = p.get("pointCode") != null ? p.get("pointCode") : eq.get("point_code");
            if (Js.same(p.get("posFloor"), eq.get("pos_floor")) && Js.same(p.get("posX"), numOrNull(eq.get("pos_x_m"))) && Js.same(p.get("posY"), numOrNull(eq.get("pos_y_m")))
                && Js.same(pc, eq.get("point_code")) && (p.get("locationId") == null || Js.same(p.get("locationId"), eq.get("location_id"))))
              throw ApiError.bad("NO_CHANGE", "ตำแหน่งใหม่เหมือนเดิม");
          }
          case "REPLACE" -> {
            Map<String, Object> ne = readNewEquipment(Js.map(b.get("newEquipment")) == null ? new LinkedHashMap<>() : Js.map(b.get("newEquipment")), errors, true);
            p.put("newEquipment", ne);
            String os = s(b.get("oldStatus")).toUpperCase();
            p.put("oldStatus", AFTER_REMOVE.contains(os) ? os : "IN_STOCK");
            throwIf(errors);
            Assets.checkRefs(c, req.user, (String) ne.get("equipmentTypeId"), (String) ne.get("manufacturerId"), eq.s("location_id"), null, errors);
            throwIf(errors);
            Assets.assertUniqueTag(c, ne.get("assetTag"), null);
          }
          case "ADD" -> {
            Map<String, Object> ne = readNewEquipment(Js.map(b.get("equipment")) == null ? new LinkedHashMap<>() : Js.map(b.get("equipment")), errors, false);
            p.put("equipment", ne);
            p.putAll(readPos(b, errors));
            p.put("locationId", locInSite(c, site.get("id"), uuidField(errors, "locationId", b.get("locationId"), false), errors));
            throwIf(errors);
            Assets.checkRefs(c, req.user, (String) ne.get("equipmentTypeId"), (String) ne.get("manufacturerId"), Js.string(p.get("locationId")), null, errors);
            throwIf(errors);
            Assets.assertUniqueTag(c, ne.get("assetTag"), null);
          }
          default -> {
            String ts = s(b.get("targetStatus")).toUpperCase();
            p.put("targetStatus", AFTER_REMOVE.contains(ts) ? ts : "IN_STOCK");
          }
        }
        if (note.isEmpty() && !type.equals("MOVE")) err(errors, "note", "กรุณาระบุเหตุผล");
        throwIf(errors);
        Map<String, Object> before = eq == null ? null : o("assetTag", eq.get("asset_tag"), "equipmentName", eq.get("equipment_name"), "pointCode", eq.get("point_code"),
            "posFloor", eq.get("pos_floor"), "posX", numOrNull(eq.get("pos_x_m")), "posY", numOrNull(eq.get("pos_y_m")),
            "locationId", eq.get("location_id"), "lifecycle", eq.get("lifecycle_status"), "rowVersion", eq.get("row_version"));
        String no = nextNo(c, site.get("code"));
        Object rid = c.query("INSERT INTO change_requests (request_no, site_id, change_type, equipment_id, payload, before_data, note, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING request_id",
            no, site.get("id"), type, eq == null ? null : eq.get("equipment_id"), p, before, note, req.user.get("id")).first().get("request_id");
        Object tag = eq != null ? eq.get("asset_tag") : Js.get(p.get("equipment"), "assetTag");
        audit(c, req, o("action", "CHANGE_REQUEST", "entity", "ChangeRequest", "recordId", rid, "target", no, "after", o("type", type, "payload", p),
            "detail", o("site", site.get("code"), "assetTag", tag, "note", note)));
        return c.query(SELECT + " WHERE r.request_id=$1", rid).first();
      });
      ok(req, res, toApi(out), 201);
    });

    // -------------------------------------------------------------- รายการ
    r.get("/", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>();
      if (req.user.get("province_ids") != null) { params.add(req.user.get("province_ids")); where.add("s.province_id = ANY($" + params.size() + "::int[])"); }
      String st = s(req.q("status")).toUpperCase();
      if (List.of("PENDING", "APPROVED", "REJECTED", "CANCELLED").contains(st)) { params.add(st); where.add("r.status=$" + params.size()); }
      if (Js.truthy(req.q("siteId"))) { double v = Js.num(req.q("siteId")); params.add(Js.truthy(v) ? v : 0); where.add("r.site_id=$" + params.size()); }
      double lim = Js.num(req.q("limit"));
      int limit = (int) Math.min(500, Math.max(1, Js.truthy(lim) ? lim : 200));
      List<Row> rows = Db.q(SELECT + " " + (where.isEmpty() ? "" : "WHERE " + String.join(" AND ", where)) + " ORDER BY (r.status='PENDING') DESC, r.requested_at DESC LIMIT " + limit, params.toArray()).rows();
      boolean scoped = req.user.get("province_ids") != null;
      int pending = Db.q("SELECT count(*)::int n FROM change_requests r JOIN sites s ON s.id=r.site_id WHERE r.status='PENDING' " + (scoped ? "AND s.province_id = ANY($1::int[])" : ""),
          scoped ? new Object[] {req.user.get("province_ids")} : new Object[0]).first().integer("n");
      ok(req, res, rows.stream().map(Changes::toApi).toList(), 200, o("pending", pending, "canApprove", isCentralAdmin(req.user), "canRequest", Auth.hasPerm(req.user, "inventory.request")));
    });
    r.get("/:id", read, (req, res) -> ok(req, res, toApi(loadReq(Db.POOL, req, false))));

    // -------------------------------------------------------------- ยกเลิก / ไม่อนุมัติ
    r.post("/:id/cancel", Auth.requirePerm("inventory.request"), (req, res) -> {
      Row out = Db.tx(c -> {
        Row x = loadReq(c, req, true);
        if (!"PENDING".equals(x.get("status"))) throw ApiError.conflict("NOT_PENDING", "คำขอ " + x.s("request_no") + " ไม่ได้อยู่ในสถานะรออนุมัติ");
        if (!Js.same(x.get("requested_by"), req.user.get("id")) && !isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "ยกเลิกได้เฉพาะผู้ส่งคำขอ");
        c.query("UPDATE change_requests SET status='CANCELLED', reviewed_by=$2, reviewed_at=now() WHERE request_id=$1", x.get("request_id"), req.user.get("id"));
        audit(c, req, o("action", "CHANGE_CANCEL", "entity", "ChangeRequest", "recordId", x.get("request_id"), "target", x.get("request_no")));
        return loadReq(c, req, false);
      });
      ok(req, res, toApi(out));
    });
    r.post("/:id/reject", (req, res) -> {
      central(req);
      String note = Js.slice(s(req.b("note")), 2000);
      if (note.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "กรุณาระบุเหตุผลที่ไม่อนุมัติ");
      Row out = Db.tx(c -> {
        Row x = loadReq(c, req, true);
        if (!"PENDING".equals(x.get("status"))) throw ApiError.conflict("NOT_PENDING", "คำขอ " + x.s("request_no") + " ไม่ได้อยู่ในสถานะรออนุมัติ");
        c.query("UPDATE change_requests SET status='REJECTED', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE request_id=$1", x.get("request_id"), req.user.get("id"), note);
        audit(c, req, o("action", "CHANGE_REJECT", "entity", "ChangeRequest", "recordId", x.get("request_id"), "target", x.get("request_no"), "detail", o("note", note)));
        return loadReq(c, req, false);
      });
      ok(req, res, toApi(out));
    });

    r.post("/:id/approve", (req, res) -> {
      central(req);
      String note = Js.slice(s(req.b("note")), 2000);
      Row out = Db.tx(c -> {
        Row x = loadReq(c, req, true);
        if (!"PENDING".equals(x.get("status"))) throw ApiError.conflict("NOT_PENDING", "คำขอ " + x.s("request_no") + " ไม่ได้อยู่ในสถานะรออนุมัติ");
        Map<String, Object> p = x.map("payload");
        String reason = Js.slice(TYPE_TH.get(x.s("change_type")) + "ตามคำขอ " + x.s("request_no") + (Js.truthy(x.get("note")) ? " · " + x.s("note") : ""), 500);
        Map<String, Object> result = new LinkedHashMap<>();
        Row eq = x.get("equipment_id") != null ? Assets.loadEquipment(c, req.user, x.get("equipment_id"), true) : null;
        Object rv = Js.get(x.get("before_data"), "rowVersion");
        if (eq != null && rv != null && !Js.same(eq.get("row_version"), rv)) result.put("warning", "ข้อมูลอุปกรณ์ถูกแก้ไขหลังส่งคำขอ");
        switch (x.s("change_type")) {
          case "MOVE" -> {
            moveLocation(c, req, eq, p.get("locationId"), reason);
            Object code = p.get("pointCode");
            if (!Js.truthy(code) && Js.truthy(eq.get("point_code"))) {
              List<Object> locIds = siteLocations(c, x.get("site_id")).stream().map(l -> l.get("location_id")).toList();
              int shared = c.query("SELECT count(*)::int n FROM equipment WHERE point_code=$1 AND pos_floor=$2 AND equipment_id<>$3 AND location_id=ANY($4::uuid[])",
                  eq.get("point_code"), eq.get("pos_floor"), eq.get("equipment_id"), locIds).first().integer("n");
              code = shared > 0 ? null : eq.get("point_code");
            }
            Map<String, Object> pos = new HashMap<>();
            pos.put("pointCode", Js.truthy(code) ? code : null); pos.put("posFloor", p.get("posFloor")); pos.put("posX", p.get("posX")); pos.put("posY", p.get("posY"));
            setPos(c, req, Assets.loadEquipment(c, req.user, eq.get("equipment_id")), pos, reason);
            result.put("moved", eq.get("asset_tag"));
          }
          case "REMOVE" -> {
            result.put("removed", eq.get("asset_tag"));
            result.put("status", takeOut(c, req, eq, Js.truthy(p.get("targetStatus")) ? Js.string(p.get("targetStatus")) : "IN_STOCK", reason));
          }
          case "REPLACE" -> {
            Map<String, Object> n = new LinkedHashMap<>(Js.map(p.get("newEquipment")));
            if (!Js.truthy(n.get("equipmentTypeId"))) n.put("equipmentTypeId", eq.get("equipment_type_id"));
            n.put("criticality", eq.get("criticality"));
            Map<String, Object> pos = new HashMap<>();
            pos.put("pointCode", eq.get("point_code")); pos.put("posFloor", eq.get("pos_floor")); pos.put("posX", numOrNull(eq.get("pos_x_m"))); pos.put("posY", numOrNull(eq.get("pos_y_m")));
            Row oip = c.query("SELECT identifier_value FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type='IP' ORDER BY is_primary DESC LIMIT 1", eq.get("equipment_id")).first();
            Object oldIp = oip == null ? null : oip.get("identifier_value");
            if (!Js.truthy(n.get("ip"))) n.put("ip", oldIp);
            if (Js.truthy(n.get("ip")) && Js.same(n.get("ip"), oldIp)) c.query("DELETE FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type='IP' AND identifier_value=$2", eq.get("equipment_id"), oldIp);
            result.put("status", takeOut(c, req, eq, Js.truthy(p.get("oldStatus")) ? Js.string(p.get("oldStatus")) : "IN_STOCK", reason));
            Row created = createEquipment(c, req, n, eq.get("location_id"), eq.get("owner_org_unit_id"), pos);
            result.put("replaced", eq.get("asset_tag")); result.put("newEquipmentId", created.get("equipment_id")); result.put("newAssetTag", created.get("asset_tag"));
          }
          case "ADD" -> {
            Object loc = hasLoc(siteLocations(c, x.get("site_id")), p.get("locationId")) ? p.get("locationId") : null;
            if (loc == null) throw ApiError.bad("LOCATION_REQUIRED", "สถานที่ของคำขอไม่อยู่ในอาคารแล้ว");
            Row created = createEquipment(c, req, Js.map(p.get("equipment")), loc, null, p);
            result.put("added", created.get("asset_tag")); result.put("newEquipmentId", created.get("equipment_id"));
          }
          default -> { }
        }
        c.query("UPDATE change_requests SET status='APPROVED', reviewed_by=$2, reviewed_at=now(), review_note=$3, result=$4 WHERE request_id=$1", x.get("request_id"), req.user.get("id"), note, result);
        audit(c, req, o("action", "CHANGE_APPROVE", "entity", "ChangeRequest", "recordId", x.get("request_id"), "target", x.get("request_no"), "detail", o("note", note, "result", result)));
        return loadReq(c, req, false);
      });
      ok(req, res, toApi(out));
    });
    return r;
  }
}
