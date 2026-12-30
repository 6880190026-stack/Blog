package th.go.treasury.sats.site;

import static th.go.treasury.sats.core.Json.o;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.site.Reports.Col;
import th.go.treasury.sats.site.Reports.Report;
import th.go.treasury.sats.web.HttpError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;

/** งานปฏิบัติการของผัง CCTV: ประวัติอุปกรณ์ดับ (SLA), ศูนย์แจ้งเตือน, บันทึกการซ่อม และรายงาน Excel / PDF — แปลงจาก src/ops.js */
public final class Ops {
  private Ops() {}
  static final Map<String, String> KIND_TH = Map.of("camera", "กล้อง", "switch", "Switch", "nvr", "NVR", "asset", "ครุภัณฑ์");
  /** จุดเชื่อมรวมที่มีกล้องดับพร้อมกันตั้งแต่กี่ตัวขึ้นไปจึงแจ้งเตือน */
  public static final int AGGREGATION_MIN = 2;
  /** กล้องดับนานเกินกี่นาทีจึงแจ้งเตือนว่าดับนาน */
  public static final int LONG_OUTAGE_MIN = 240;
  static final String SITE_LOCS = """
      WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1
          UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)""";

  /** ครุภัณฑ์ที่มี IP ในสถานที่ที่เชื่อมกับอาคารนี้ (ใช้ตรวจพร้อม RE-PING) */
  public static List<Row> siteAssetDevices(Object siteId) {
    return Db.q(SITE_LOCS + " " + """
         SELECT e.equipment_id, e.asset_tag, e.pos_floor, e.point_code,
          (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP'
             ORDER BY is_primary DESC LIMIT 1) AS ip
        FROM equipment e WHERE e.location_id IN (SELECT location_id FROM sub) AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')""", siteId)
        .rows().stream().filter(r -> Js.truthy(r.get("ip")) && !"0.0.0.0".equals(r.get("ip"))).toList();
  }

  record Dev(String kind, String id, Object ip, Object floor, String sw, String rack, Object st) {}
  static Object st(Map<String, Object> m, Object key) { return m == null ? null : m.get(Js.string(key)); }

  /** บันทึกผล RE-PING: เปิดเหตุเมื่อพบ OFF ปิดเหตุเมื่อกลับมา ON (สถานะไม่ทราบไม่เปลี่ยนอะไร) */
  public static Map<String, Object> recordPing(Row site, Map<String, Object> reg, Map<String, Object> result, List<Row> assetDevices) {
    Map<String, Object> rackFloor = new HashMap<>(), swRack = new HashMap<>();
    for (Object r : list(reg.get("racks"))) rackFloor.put(Js.string(Js.get(r, "rack_id")), Js.get(r, "floor"));
    for (Object s : list(reg.get("switches"))) swRack.put(Js.string(Js.get(s, "switch_stk")), Js.get(s, "rack_id"));
    Map<String, Object> cams = Js.map(result.get("cameras")), sws = Js.map(result.get("switches")), nvrs = Js.map(result.get("nvrs")), assets = Js.map(result.get("assets"));
    List<Dev> devices = new ArrayList<>();
    for (Object c : list(reg.get("cameras"))) devices.add(new Dev("camera", Js.string(Js.get(c, "camera_name")), Js.get(c, "ip"), Js.get(c, "floor"),
        Js.string(Js.get(c, "switch_stk")), Js.string(Js.get(c, "rack_id")), st(cams, Js.get(c, "camera_name"))));
    for (Object s : list(reg.get("switches"))) devices.add(new Dev("switch", Js.string(Js.get(s, "switch_stk")), Js.get(s, "ip"), rackFloor.get(Js.string(Js.get(s, "rack_id"))),
        Js.string(Js.get(s, "switch_stk")), Js.string(Js.get(s, "rack_id")), st(sws, Js.get(s, "switch_stk"))));
    for (Object n : list(reg.get("nvrs"))) devices.add(new Dev("nvr", Js.string(Js.get(n, "nvr_code")), Js.get(n, "ip"), rackFloor.get(Js.string(Js.get(n, "rack_id"))), "",
        Js.string(Js.or(Js.get(n, "rack_id"), Js.or(swRack.get(Js.string(Js.get(n, "nvr_code"))), ""))), st(nvrs, Js.get(n, "nvr_code"))));
    for (Row a : assetDevices) devices.add(new Dev("asset", a.s("asset_tag"), a.get("ip"), a.get("pos_floor"), "", a.s("point_code"), st(assets, a.get("ip"))));
    devices.removeIf(d -> d.id.isEmpty());
    String source = "gateway".equals(result.get("mode")) ? "gateway" : "simulated";
    return Db.tx(c -> {
      int opened = 0, resolved = 0;
      for (Dev d : devices) {
        if (!"off".equals(d.st)) continue;
        opened += c.query("""
            INSERT INTO incidents (site_id, device_kind, device_id, ip, floor, switch_stk, rack_id, source)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (site_id, device_kind, device_id) WHERE resolved_at IS NULL DO NOTHING""",
            site.get("id"), d.kind, d.id, Js.string(d.ip), Js.isInteger(d.floor) ? ((Number) d.floor).intValue() : null, d.sw, d.rack, source).rowCount();
      }
      for (String kind : List.of("camera", "switch", "nvr", "asset")) {
        List<String> on = devices.stream().filter(x -> x.kind.equals(kind) && "on".equals(x.st)).map(Dev::id).toList();
        if (on.isEmpty()) continue;
        resolved += c.query("UPDATE incidents SET resolved_at=now() WHERE site_id=$1 AND device_kind=$2 AND device_id = ANY($3::text[]) AND resolved_at IS NULL",
            site.get("id"), kind, on).rowCount();
      }
      return o("opened", opened, "resolved", resolved);
    });
  }
  static List<Object> list(Object v) { List<Object> l = Js.list(v); return l == null ? List.of() : l; }

  /** แจ้งเตือนจากเหตุที่ยังไม่ปิด: จุดรวมกล้องดับพร้อมกัน, Switch/NVR ดับ, กล้องดับนาน */
  static List<Object> alertsFor(List<Object> siteIds) {
    List<Object> out = new ArrayList<>();
    if (siteIds.isEmpty()) return out;
    Map<Object, Row> sites = new HashMap<>();
    for (Row s : Db.q("SELECT id, code, name FROM sites WHERE id = ANY($1::int[])", siteIds).rows()) sites.put(s.get("id"), s);
    List<Row> agg = Db.q("""
        SELECT site_id, switch_stk, max(rack_id) AS rack_id, count(*)::int AS n, min(started_at) AS since,
          array_agg(device_id ORDER BY device_id) AS devices
        FROM incidents WHERE resolved_at IS NULL AND device_kind='camera' AND switch_stk<>'' AND site_id = ANY($1::int[])
        GROUP BY 1,2 HAVING count(*) >= $2 ORDER BY n DESC""", siteIds, AGGREGATION_MIN).rows();
    List<Row> infra = Db.q("""
        SELECT site_id, device_kind, device_id, ip, rack_id, started_at FROM incidents
        WHERE resolved_at IS NULL AND device_kind IN ('switch','nvr') AND site_id = ANY($1::int[]) ORDER BY started_at""", siteIds).rows();
    List<Row> lng = Db.q("""
        SELECT site_id, device_id, ip, started_at FROM incidents WHERE resolved_at IS NULL AND device_kind='camera'
        AND started_at < now() - make_interval(mins => $2) AND site_id = ANY($1::int[]) ORDER BY started_at LIMIT 200""", siteIds, LONG_OUTAGE_MIN).rows();
    List<Row> assets = Db.q("""
        SELECT site_id, device_id, ip, rack_id, started_at FROM incidents WHERE resolved_at IS NULL AND device_kind='asset'
        AND site_id = ANY($1::int[]) ORDER BY started_at LIMIT 300""", siteIds).rows();
    java.util.function.Function<Row, Map<String, Object>> site = x -> {
      Row s = sites.get(x.get("site_id"));
      return o("siteId", x.get("site_id"), "siteCode", s == null ? null : s.get("code"), "siteName", s == null ? null : s.get("name"));
    };
    for (Row x : infra) {
      Map<String, Object> m = o("level", "critical", "type", x.s("device_kind") + "_down");
      m.putAll(site.apply(x));
      m.putAll(o("since", x.get("started_at"), "title", KIND_TH.get(x.s("device_kind")) + " " + x.s("device_id") + " ดับ",
          "detail", "IP " + or(x.s("ip"), "—") + " · ตู้ " + or(x.s("rack_id"), "—"), "device", x.get("device_id")));
      out.add(m);
    }
    for (Row x : agg) {
      int n = x.integer("n");
      List<Object> devs = x.list("devices");
      List<String> first8 = devs.stream().limit(8).map(Js::string).toList();
      Map<String, Object> m = o("level", n >= 5 ? "critical" : "high", "type", "aggregation");
      m.putAll(site.apply(x));
      m.putAll(o("since", x.get("since"), "title", "จุดเชื่อมรวม " + x.s("switch_stk") + ": กล้องออฟไลน์พร้อมกัน " + n + " ตัว",
          "detail", "ตู้ " + or(x.s("rack_id"), "—") + " · " + String.join(", ", first8) + (n > 8 ? " …" : ""), "device", x.get("switch_stk"), "count", n));
      out.add(m);
    }
    for (Row x : assets) {
      Map<String, Object> m = o("level", "high", "type", "asset_down");
      m.putAll(site.apply(x));
      m.putAll(o("since", x.get("started_at"), "title", "ครุภัณฑ์ " + x.s("device_id") + " ออฟไลน์",
          "detail", "IP " + or(x.s("ip"), "—") + (x.s("rack_id").isEmpty() ? "" : " · จุด " + x.s("rack_id")), "device", x.get("device_id")));
      out.add(m);
    }
    for (Row x : lng) {
      Map<String, Object> m = o("level", "medium", "type", "long_outage");
      m.putAll(site.apply(x));
      m.putAll(o("since", x.get("started_at"), "title", x.s("device_id") + " ดับนานกว่า " + Math.round(LONG_OUTAGE_MIN / 60.0) + " ชั่วโมง",
          "detail", "IP " + or(x.s("ip"), "—"), "device", x.get("device_id")));
      out.add(m);
    }
    return out;
  }
  static String or(String a, String b) { return a == null || a.isEmpty() ? b : a; }

  static Map<String, Object> incidentApi(Row r) {
    return o("id", r.s("id"), "deviceKind", r.get("device_kind"), "deviceId", r.get("device_id"), "ip", r.get("ip"), "floor", r.get("floor"),
        "switchStk", r.get("switch_stk"), "rackId", r.get("rack_id"), "source", r.get("source"), "startedAt", r.get("started_at"),
        "resolvedAt", r.get("resolved_at"), "minutes", Js.round(Js.numOrZero(r.get("minutes"))), "cause", r.get("cause"), "action", r.get("action"),
        "updatedBy", r.get("updated_by_name"), "updatedAt", r.get("updated_at"));
  }
  static final String MINUTES = "EXTRACT(EPOCH FROM (coalesce(i.resolved_at, now()) - i.started_at)) / 60";

  record Range(Instant from, Instant to) {}
  static Instant parseDate(String s) {
    try {
      if (s.matches("^\\d{4}-\\d{2}-\\d{2}$")) return Instant.parse(s + "T00:00:00Z");
      return java.time.OffsetDateTime.parse(s).toInstant();
    } catch (Exception e) {
      try { return Instant.parse(s); } catch (Exception e2) { return null; }
    }
  }
  static Range range(Req req) {
    Instant now = Instant.now();
    Instant to = req.q("to") != null && !req.q("to").isEmpty() ? parseDate(req.q("to")) : now;
    Instant from = req.q("from") != null && !req.q("from").isEmpty() ? parseDate(req.q("from")) : to == null ? null : to.minusMillis(30L * 86400000);
    if (from == null || to == null || from.isAfter(to)) throw new HttpError(400, "ช่วงวันที่ไม่ถูกต้อง");
    if (to.toEpochMilli() - from.toEpochMilli() > 400L * 86400000) throw new HttpError(400, "ช่วงวันที่ยาวได้ไม่เกิน 400 วัน");
    return new Range(from, to);
  }

  public static final Map<String, String> REPORT_TYPES = new LinkedHashMap<>();
  static {
    REPORT_TYPES.put("offline", "อุปกรณ์ดับประจำวัน"); REPORT_TYPES.put("sla", "ประวัติข้อขัดข้อง SLA");
    REPORT_TYPES.put("assets", "ทะเบียนทรัพย์สิน"); REPORT_TYPES.put("risk", "วิเคราะห์จุดเสี่ยงสวิตช์");
  }

  // ------------------------------------------------------------------ รายงาน 4 แบบตามคลิป
  static Report buildReport(String type, Row site, Map<String, Object> reg, Req req) {
    String subBase = site.s("province_name") + " · " + site.s("code") + " " + site.s("name");
    List<Object> cams = reg == null ? List.of() : list(reg.get("cameras"));
    Map<String, Object> floorName = new HashMap<>();
    if (reg != null) for (Object f : list(reg.get("floors"))) floorName.put(Js.string(Js.get(f, "floor")), Js.get(f, "name"));
    switch (type) {
      case "offline": {
        List<Row> rows = Db.q("SELECT i.*, " + MINUTES + " AS minutes FROM incidents i WHERE site_id=$1 AND resolved_at IS NULL ORDER BY device_kind DESC, started_at", site.get("id")).rows();
        int today = Db.q("SELECT count(*)::int AS n FROM incidents WHERE site_id=$1 AND started_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'", site.get("id")).first().integer("n");
        List<Map<String, Object>> out = new ArrayList<>();
        for (Row r : rows) {
          Row x = new Row(r);
          x.put("kind", KIND_TH.get(r.s("device_kind")));
          Object fn = floorName.get(r.s("floor"));
          x.put("floor", Js.truthy(fn) ? fn : Js.truthy(r.get("floor")) ? r.get("floor") : "");
          x.put("mins", Js.round(Js.numOrZero(r.get("minutes"))));
          List<String> ca = new ArrayList<>();
          if (!r.s("cause").isEmpty()) ca.add(r.s("cause"));
          if (!r.s("action").isEmpty()) ca.add(r.s("action"));
          x.put("cause", String.join(" / ", ca));
          x.put("_highlight", !"camera".equals(r.s("device_kind")));
          out.add(x);
        }
        return new Report("รายงานอุปกรณ์ดับประจำวัน", subBase + " · ณ " + Th.fmtDT(Instant.now()),
            List.of(new String[] {"อุปกรณ์ที่ยังดับอยู่", rows.size() + " รายการ"}, new String[] {"เหตุที่เกิดวันนี้", today + " ครั้ง"}, new String[] {"กล้องในทะเบียน", cams.size() + " ตัว"}),
            List.of(new Col("kind", "ประเภท", 0.7), new Col("device_id", "อุปกรณ์", 2), new Col("ip", "IP", 1.1), new Col("floor", "ชั้น", 0.9),
                new Col("switch_stk", "Switch", 1.4), new Col("started_at", "เริ่มดับ", 1.2), new Col("mins", "ดับมาแล้ว (นาที)", 0.9, "right"), new Col("cause", "สาเหตุ / การแก้ไข", 2.4)),
            out);
      }
      case "sla": {
        Range rg = range(req);
        List<Row> rows = Db.q("""
            SELECT i.*, EXTRACT(EPOCH FROM (least(coalesce(i.resolved_at, now()), $3) - greatest(i.started_at, $2))) / 60 AS minutes
            FROM incidents i WHERE site_id=$1 AND started_at <= $3 AND coalesce(resolved_at, now()) >= $2 ORDER BY started_at DESC""", site.get("id"), rg.from, rg.to).rows();
        double camMin = rows.stream().filter(r -> "camera".equals(r.s("device_kind"))).mapToDouble(r -> Math.max(0, Js.numOrZero(r.get("minutes")))).sum();
        double possible = cams.size() * ((rg.to.toEpochMilli() - rg.from.toEpochMilli()) / 60000.0);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Row r : rows) {
          Row x = new Row(r);
          x.put("kind", KIND_TH.get(r.s("device_kind")));
          x.put("end", r.get("resolved_at") != null ? Th.fmtDT(r.get("resolved_at")) : "ยังไม่กลับมา");
          x.put("mins", Js.round(Js.numOrZero(r.get("minutes"))));
          x.put("_highlight", r.get("resolved_at") == null);
          out.add(x);
        }
        return new Report("ประวัติข้อขัดข้องและ SLA", subBase + " · " + Th.fmtDT(rg.from) + " ถึง " + Th.fmtDT(rg.to),
            List.of(new String[] {"จำนวนเหตุ", rows.size() + " ครั้ง"},
                new String[] {"เวลากล้องดับรวม", Math.round(camMin) + " นาที (" + String.format("%.1f", camMin / 60) + " ชม.)"},
                new String[] {"ความพร้อมใช้งานกล้อง (Availability)", possible > 0 ? String.format("%.3f", 100 - (camMin / possible) * 100) + "%" : "–"}),
            List.of(new Col("kind", "ประเภท", 0.7), new Col("device_id", "อุปกรณ์", 1.9), new Col("ip", "IP", 1.1), new Col("started_at", "เริ่มดับ", 1.2),
                new Col("end", "กลับมาออนไลน์", 1.2), new Col("mins", "นาที", 0.6, "right"), new Col("cause", "สาเหตุ", 1.8), new Col("action", "การแก้ไข", 1.8)),
            out);
      }
      case "assets": {
        Map<String, Object> swByStk = new HashMap<>();
        for (Object s : reg == null ? List.of() : list(reg.get("switches"))) swByStk.put(Js.string(Js.get(s, "switch_stk")), s);
        long ptz = cams.stream().filter(c -> "PTZ".equals(Js.get(c, "type"))).count();
        List<Object> sorted = new ArrayList<>(cams);
        sorted.sort(Comparator.<Object>comparingDouble(c -> Js.num(Js.get(c, "floor"))).thenComparing(c -> Js.string(Js.get(c, "camera_name"))));
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object c : sorted) {
          Map<String, Object> x = new LinkedHashMap<>(Js.map(c));
          Object fn = floorName.get(Js.string(Js.get(c, "floor")));
          x.put("loc", (Js.truthy(fn) ? Js.string(fn) : "ชั้น " + Js.string(Js.get(c, "floor"))) + (!"".equals(Js.get(c, "point_no")) && Js.get(c, "point_no") != null ? " · จุด " + Js.string(Js.get(c, "point_no")) : ""));
          String stk = Js.string(Js.get(c, "switch_stk"));
          Object swRack = Js.get(swByStk.get(stk), "rack_id");
          x.put("sw", !stk.isEmpty() ? stk + (Js.truthy(swRack) ? " (" + Js.string(swRack) + ")" : "") + " / Port " + (Js.truthy(Js.get(c, "switch_port")) ? Js.string(Js.get(c, "switch_port")) : "–") : "–");
          String nvr = Js.string(Js.get(c, "nvr_code"));
          x.put("nvr", !nvr.isEmpty() ? nvr + " / CH " + (Js.truthy(Js.get(c, "nvr_channel")) ? Js.string(Js.get(c, "nvr_channel")) : "–") : "–");
          out.add(x);
        }
        return new Report("ทะเบียนทรัพย์สินกล้องและผังพอร์ตเครือข่าย", subBase + " · ทะเบียน ณ " + Th.fmtDT(Instant.now()),
            List.of(new String[] {"กล้อง", cams.size() + " ตัว (PTZ " + ptz + " · FIX " + (cams.size() - ptz) + ")"},
                new String[] {"Switch", (reg == null ? 0 : list(reg.get("switches")).size()) + " ตัว"}, new String[] {"NVR", (reg == null ? 0 : list(reg.get("nvrs")).size()) + " เครื่อง"},
                new String[] {"ตู้ Rack", (reg == null ? 0 : list(reg.get("racks")).size()) + " ตู้"}),
            List.of(new Col("stk_code", "รหัส STK", 1.1), new Col("camera_name", "ชื่อกล้อง (ID)", 1.9), new Col("type", "ประเภท", 0.6), new Col("ip", "IP Address", 1),
                new Col("loc", "โซน / ชั้น / จุด", 1.6), new Col("sw", "Switch / Port", 1.7), new Col("nvr", "NVR / CH", 1.3)),
            out);
      }
      case "risk": {
        Range rg = range(req);
        Map<String, Row> stats = new HashMap<>();
        for (Row r : Db.q("""
            SELECT switch_stk,
              count(*) FILTER (WHERE device_kind='camera')::int AS cam_incidents,
              coalesce(sum(EXTRACT(EPOCH FROM (least(coalesce(resolved_at, now()), $3) - greatest(started_at, $2))) / 60) FILTER (WHERE device_kind='camera'), 0) AS cam_minutes,
              count(*) FILTER (WHERE device_kind='switch')::int AS sw_incidents
            FROM incidents WHERE site_id=$1 AND switch_stk<>'' AND started_at <= $3 AND coalesce(resolved_at, now()) >= $2 GROUP BY 1""", site.get("id"), rg.from, rg.to).rows())
          stats.put(r.s("switch_stk"), r);
        Map<String, Row> aggr = new HashMap<>();
        for (Row r : Db.q("""
            SELECT switch_stk, count(*)::int AS events, max(n)::int AS worst FROM (
              SELECT switch_stk, started_at, count(*) AS n FROM incidents WHERE site_id=$1 AND device_kind='camera' AND switch_stk<>''
                AND started_at BETWEEN $2 AND $3 GROUP BY 1,2 HAVING count(*) >= $4) t GROUP BY 1""", site.get("id"), rg.from, rg.to, AGGREGATION_MIN).rows())
          aggr.put(r.s("switch_stk"), r);
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Object s : reg == null ? List.of() : list(reg.get("switches"))) {
          String stk = Js.string(Js.get(s, "switch_stk"));
          Row st = stats.getOrDefault(stk, new Row()), ag = aggr.getOrDefault(stk, new Row());
          long camsOn = cams.stream().filter(c -> stk.equals(Js.string(Js.get(c, "switch_stk")))).count();
          int events = ag.get("events") == null ? 0 : ag.integer("events"), worst = ag.get("worst") == null ? 0 : ag.integer("worst");
          int swInc = st.get("sw_incidents") == null ? 0 : st.integer("sw_incidents"), camInc = st.get("cam_incidents") == null ? 0 : st.integer("cam_incidents");
          double camMin = Js.numOrZero(st.get("cam_minutes"));
          long score = camsOn * 2 + events * 10L + swInc * 15L + Math.round(camMin / 60);
          rows.add(o("switch_stk", stk, "ip", Js.get(s, "ip"), "rack_id", Js.get(s, "rack_id"), "cams", camsOn,
              "ports", camsOn + "/" + (Js.truthy(Js.get(s, "ports")) ? Js.string(Js.get(s, "ports")) : "–"),
              "sw_incidents", swInc, "cam_incidents", camInc, "cam_minutes", Math.round(camMin), "events", events, "worst", worst, "score", score,
              "level", score >= 60 ? "สูง" : score >= 25 ? "ปานกลาง" : "ต่ำ", "_highlight", score >= 60));
        }
        rows.sort((a, b) -> Long.compare((Long) b.get("score"), (Long) a.get("score")));
        return new Report("วิเคราะห์จุดเสี่ยงสวิตช์ (Single Point of Failure)", subBase + " · " + Th.fmtDT(rg.from) + " ถึง " + Th.fmtDT(rg.to),
            List.<String[]>of(new String[] {"เกณฑ์", "จุดเชื่อมรวม = กล้องใต้ Switch เดียวดับพร้อมกันตั้งแต่ " + AGGREGATION_MIN + " ตัว · คะแนน = กล้องที่พึ่งพา×2 + เหตุรวม×10 + Switch ดับ×15 + ชั่วโมงกล้องดับ"}),
            List.of(new Col("switch_stk", "Switch", 1.5), new Col("ip", "IP", 1), new Col("rack_id", "ตู้", 0.9), new Col("ports", "กล้อง/พอร์ต", 0.8, "right"),
                new Col("sw_incidents", "Switch ดับ (ครั้ง)", 0.8, "right"), new Col("events", "เหตุจุดรวม (ครั้ง)", 0.8, "right"),
                new Col("worst", "ดับพร้อมกันสูงสุด", 0.8, "right"), new Col("cam_minutes", "นาทีกล้องดับรวม", 0.9, "right"),
                new Col("score", "คะแนน", 0.6, "right"), new Col("level", "ระดับความเสี่ยง", 0.8)),
            rows);
      }
      default: return null;
    }
  }

  public static Router router() {
    Router r = new Router();

    r.get("/sites/:id/incidents", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      List<Object> params = new ArrayList<>(List.of(site.get("id")));
      List<String> where = new ArrayList<>(List.of("i.site_id=$1"));
      if ("open".equals(req.q("status"))) where.add("i.resolved_at IS NULL");
      if (Js.truthy(req.q("device"))) { params.add(req.q("device")); where.add("i.device_id=$" + params.size()); }
      if (Js.truthy(req.q("from")) || Js.truthy(req.q("to"))) {
        Range rg = range(req);
        params.add(rg.from); params.add(rg.to);
        where.add("i.started_at <= $" + params.size() + " AND coalesce(i.resolved_at, now()) >= $" + (params.size() - 1));
      }
      int limit = 200;
      try { limit = Integer.parseInt(req.q("limit").replaceAll("^(\\d+).*", "$1")); if (limit == 0) limit = 200; } catch (Exception e) { limit = 200; }
      limit = Math.min(1000, Math.max(1, limit));
      List<Row> rows = Db.q("SELECT i.*, " + MINUTES + " AS minutes, u.username AS updated_by_name FROM incidents i LEFT JOIN users u ON u.id=i.updated_by WHERE "
          + String.join(" AND ", where) + " ORDER BY i.resolved_at IS NULL DESC, i.started_at DESC LIMIT " + limit, params.toArray()).rows();
      res.json(rows.stream().map(Ops::incidentApi).toList());
    });

    r.patch("/sites/:id/incidents/:iid", Auth.requireRole("operator"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      int iid = Sites.intParam(req.param("iid"), "incident");
      String cause = Js.slice(Js.string(req.b("cause")).trim(), 1000), action = Js.slice(Js.string(req.b("action")).trim(), 1000);
      Row row = Db.q("UPDATE incidents SET cause=$3, action=$4, updated_by=$5, updated_at=now() WHERE id=$2 AND site_id=$1 RETURNING *, "
          + MINUTES.replace("i.", "") + " AS minutes", site.get("id"), iid, cause, action, req.user.get("id")).first();
      if (row == null) throw new HttpError(404, "ไม่พบรายการ");
      Sites.audit(req, "incident_note", site.get("id"), row.get("device_id"), o("incident", iid, "cause", cause, "action", action));
      res.json(incidentApi(row));
    });

    r.get("/sites/:id/alerts", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      res.json(alertsFor(List.of(site.get("id"))));
    });
    r.get("/alerts", Auth.requireRole("viewer"), (req, res) -> {
      List<Object> ids = new ArrayList<>();
      for (Row s : Db.q("SELECT id, province_id FROM sites WHERE NOT archived").rows()) if (Auth.canSeeProvince(req.user, s.get("province_id"))) ids.add(s.get("id"));
      res.json(alertsFor(ids));
    });

    r.get("/sites/:id/devices/:dev/notes", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      List<Row> rows = Db.q("""
          SELECT n.*, u.username, u.display_name FROM maintenance_notes n LEFT JOIN users u ON u.id=n.created_by
          WHERE site_id=$1 AND device_id=$2 ORDER BY id DESC LIMIT 100""", site.get("id"), req.param("dev")).rows();
      res.json(rows.stream().map(n -> o("id", n.s("id"), "note", n.get("note"), "by", or(n.s("display_name"), n.s("username")), "at", n.get("created_at"))).toList());
    });
    r.post("/sites/:id/devices/:dev/notes", Auth.requireRole("operator"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      String note = Js.string(req.b("note")).trim();
      if (note.isEmpty()) throw new HttpError(400, "กรอกบันทึกก่อน");
      if (note.length() > 2000) throw new HttpError(400, "บันทึกยาวเกิน 2,000 ตัวอักษร");
      String dev = Js.slice(req.param("dev"), 200);
      Row n = Db.q("INSERT INTO maintenance_notes (site_id, device_id, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *", site.get("id"), dev, note, req.user.get("id")).first();
      Sites.audit(req, "maintenance_note", site.get("id"), dev, o("note", Js.slice(note, 200)));
      res.status(201).json(o("id", n.s("id"), "note", n.get("note"), "by", or(req.user.s("display_name"), req.user.s("username")), "at", n.get("created_at")));
    });

    // จุดติดตั้งครุภัณฑ์จากทะเบียนสินทรัพย์ ที่อยู่ในสถานที่ที่เชื่อมกับไซต์นี้ (แสดงบนผัง 3 มิติ)
    r.get("/sites/:id/asset-points", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      List<Row> rows = Db.q("""
          WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1
              UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)
            SELECT e.equipment_id, e.asset_tag, e.equipment_name, e.lifecycle_status, e.operational_status, e.point_code, e.pos_floor, e.pos_x_m, e.pos_y_m,
              t.type_code, t.type_name, l.location_name,
              (SELECT started_at FROM incidents x WHERE x.site_id=$1 AND x.device_kind='asset' AND x.device_id=e.asset_tag AND x.resolved_at IS NULL) AS down_since,
              (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP' ORDER BY is_primary DESC LIMIT 1) AS ip
            FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN locations l ON l.location_id=e.location_id
            WHERE e.location_id IN (SELECT location_id FROM sub) AND e.pos_floor IS NOT NULL AND e.lifecycle_status <> 'DISPOSED'
            ORDER BY e.pos_floor, e.point_code, t.type_code, e.asset_tag LIMIT 5000""", site.get("id")).rows();
      Map<String, Map<String, Object>> points = new LinkedHashMap<>();
      for (Row x : rows) {
        String key = x.s("pos_floor") + "|" + (Js.truthy(x.get("point_code")) ? x.s("point_code") : x.s("pos_x_m") + "," + x.s("pos_y_m"));
        points.computeIfAbsent(key, k -> o("key", k, "pointCode", x.s("point_code"), "floor", x.get("pos_floor"), "x", Js.numOrZero(x.get("pos_x_m")),
            "y", Js.numOrZero(x.get("pos_y_m")), "locationName", x.get("location_name"), "items", new ArrayList<>()));
        @SuppressWarnings("unchecked") List<Object> items = (List<Object>) points.get(key).get("items");
        items.add(o("equipmentId", x.get("equipment_id"), "assetTag", x.get("asset_tag"), "name", x.get("equipment_name"), "typeCode", x.get("type_code"),
            "typeName", x.get("type_name"), "ip", x.get("ip"), "lifecycle", x.get("lifecycle_status"), "operational", x.get("operational_status"), "downSince", x.get("down_since")));
      }
      res.json(new ArrayList<>(points.values()));
    });

    r.get("/sites/:id/reports/:type", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      if (!REPORT_TYPES.containsKey(req.param("type"))) throw new HttpError(404, "ไม่พบรายงาน");
      String format = "pdf".equals(req.q("format")) ? "pdf" : "xlsx";
      Row cur = Sites.currentRegister(site.get("id"));
      Report report = buildReport(req.param("type"), site, Sites.data(cur), req);
      byte[] buf = format.equals("pdf") ? Reports.toPdf(report) : Reports.toXlsx(report);
      Sites.audit(req, "report", site.get("id"), req.param("type") + "." + format, null);
      String name = "report_" + site.s("code") + "_" + req.param("type") + "_" + Json.ISO.format(Instant.now()).substring(0, 10) + "." + format;
      res.set("Content-Type", format.equals("pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"" + name + "\"");
      res.send(buf);
    });
    return r;
  }
}
