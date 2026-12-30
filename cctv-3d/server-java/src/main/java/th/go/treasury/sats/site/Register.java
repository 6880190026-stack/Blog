package th.go.treasury.sats.site;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import th.go.treasury.sats.core.Js;

/**
 * ทะเบียนอุปกรณ์กล้อง (ชีต Floors / Racks / Switches / NVRs / Cameras): คอลัมน์ การแปลงค่า และการตรวจความถูกต้อง
 * แปลงจาก public/js/register.js (ไฟล์นั้นยังใช้ในเบราว์เซอร์ตอนแก้ไข กติกาต้องตรงกัน — แก้ที่หนึ่งต้องแก้อีกที่)
 * แถว = Map: คอลัมน์ตัวเลขเป็น Double (ไม่ใช่ตัวเลข = NaN) ค่าว่างเป็น "" คอลัมน์ข้อความเป็น String
 */
public final class Register {
  private Register() {}
  public static final Map<String, List<String>> SHEETS = new LinkedHashMap<>();
  public static final Map<String, String> KEYS = new LinkedHashMap<>();
  static {
    SHEETS.put("Floors", List.of("floor", "name", "plan_file", "width_m", "depth_m", "elevation_m"));
    SHEETS.put("Racks", List.of("rack_id", "name", "floor", "x_m", "y_m", "uplink_to"));
    SHEETS.put("Switches", List.of("switch_stk", "ip", "rack_id", "ports", "sfp_ports", "surge_stk", "psu_sn"));
    SHEETS.put("NVRs", List.of("nvr_code", "ip", "rack_id", "channels"));
    SHEETS.put("Cameras", List.of("camera_name", "type", "stk_code", "ip", "floor", "point_no", "x_m", "y_m", "direction_deg", "fov_deg",
        "range_m", "stream_url", "switch_stk", "switch_port", "rack_id", "nvr_code", "nvr_channel", "in_out", "cable_path"));
    KEYS.put("Floors", "floors"); KEYS.put("Racks", "racks"); KEYS.put("Switches", "switches"); KEYS.put("NVRs", "nvrs"); KEYS.put("Cameras", "cameras");
  }
  static final Set<String> NUMERIC = Set.of("floor", "width_m", "depth_m", "elevation_m", "x_m", "y_m", "ports", "sfp_ports", "channels",
      "point_no", "direction_deg", "fov_deg", "range_m", "switch_port", "nvr_channel");
  static final int MAX_ROWS = 5000, MAX_TEXT = 300;
  /** เส้นทางสาย LAN ที่ลากเอง: จุด x,y (เมตรบนผัง) คั่นด้วย ; ไม่เกิน 50 จุด */
  static final Pattern CABLE_PATH = Pattern.compile("^-?\\d+(\\.\\d+)?,-?\\d+(\\.\\d+)?(;-?\\d+(\\.\\d+)?,-?\\d+(\\.\\d+)?){0,49}$");
  static final Pattern IPV4 = Pattern.compile("^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}$");

  /** แปลงแถวดิบ (จาก Excel หรือ JSON) ให้มีเฉพาะคอลัมน์ที่รู้จัก ค่าตัวเลขเป็น number ค่าว่างเป็น '' */
  public static Map<String, Object> normalizeRow(Object row, List<String> cols) {
    Map<String, Object> o = new LinkedHashMap<>();
    for (String k : cols) {
      Object v = Js.get(row, k);
      if (v == null) v = "";
      if (v instanceof String s) v = s.trim();
      if (NUMERIC.contains(k)) {
        if ("".equals(v)) o.put(k, "");
        else { double n = Js.num(v); o.put(k, Js.isFinite(n) ? n : Double.NaN); }
      } else o.put(k, Js.slice(Js.string(v), k.equals("cable_path") ? 1000 : MAX_TEXT));
    }
    return o;
  }
  @SuppressWarnings("unchecked")
  static List<Map<String, Object>> rows(Map<String, Object> reg, String key) { return (List<Map<String, Object>>) (List<?>) reg.get(key); }

  /** ทำให้ทะเบียนทั้งชุดอยู่ในรูปมาตรฐาน และเติมค่าเริ่มต้นที่ขาด */
  public static Map<String, Object> normalize(Object input) {
    Map<String, Object> reg = new LinkedHashMap<>();
    for (var e : SHEETS.entrySet()) {
      List<Object> src = Js.list(Js.get(input, KEYS.get(e.getKey())));
      List<Map<String, Object>> out = new ArrayList<>();
      if (src != null) {
        for (Object r : src.subList(0, Math.min(src.size(), MAX_ROWS))) {
          Map<String, Object> n = normalizeRow(r, e.getValue());
          if (n.values().stream().anyMatch(v -> !"".equals(v))) out.add(n);
        }
      }
      reg.put(KEYS.get(e.getKey()), out);
    }
    for (Map<String, Object> c : rows(reg, "cameras")) {
      Map<String, Object> f = rows(reg, "floors").stream().filter(x -> Js.same(x.get("floor"), c.get("floor"))).findFirst().orElse(null);
      if (f != null) {
        if ("".equals(c.get("x_m"))) c.put("x_m", Js.num(f.get("width_m")) / 2);
        if ("".equals(c.get("y_m"))) c.put("y_m", Js.num(f.get("depth_m")) / 2);
      }
      if (Js.truthy(c.get("type"))) c.put("type", Js.string(c.get("type")).toUpperCase());
      if ("".equals(c.get("direction_deg"))) c.put("direction_deg", 0.0);
      if ("".equals(c.get("fov_deg"))) c.put("fov_deg", 90.0);
      if ("".equals(c.get("range_m"))) c.put("range_m", 7.0);
      if ("".equals(c.get("in_out"))) c.put("in_out", "in");
    }
    for (Map<String, Object> f : rows(reg, "floors")) {
      if ("".equals(f.get("name"))) f.put("name", "ชั้น " + Js.string(f.get("floor")));
      if ("".equals(f.get("elevation_m"))) f.put("elevation_m", 0.0);
    }
    // ช่องจำลองสถานะ (ใช้เมื่อไซต์ยังไม่มี Gateway)
    Map<String, Object> sim = Js.map(Js.get(input, "simulate"));
    if (sim != null) {
      reg.put("simulate", Map.of(
          "offline_cameras", strList(sim.get("offline_cameras"), 500),
          "offline_switches", strList(sim.get("offline_switches"), 500),
          "offline_ips", strList(sim.get("offline_ips"), 2000)));
    }
    return reg;
  }
  static List<String> strList(Object v, int max) {
    List<String> out = new ArrayList<>();
    List<Object> l = Js.list(v);
    if (l != null) for (Object x : l) { if (out.size() >= max) break; out.add(Js.string(x)); }
    return out;
  }

  public record Check(List<String> errors, List<String> warnings) {}
  static boolean num(Object v) { return v instanceof Number n && Js.isFinite(n.doubleValue()); }
  static boolean isNaN(Object v) { return v instanceof Double d && d.isNaN(); }

  /** ตรวจทะเบียน คืน {errors, warnings} — มี errors แล้วห้ามบันทึก */
  public static Check validate(Map<String, Object> reg) {
    Set<String> errors = new LinkedHashSet<>(), warnings = new LinkedHashSet<>();
    for (var e : SHEETS.entrySet()) {
      for (Map<String, Object> r : rows(reg, KEYS.get(e.getKey()))) {
        for (String k : e.getValue()) if (isNaN(r.get(k))) {
          Object id = r.get(e.getValue().get(0));
          errors.add(e.getKey() + ": ค่า " + k + " ต้องเป็นตัวเลข (" + (Js.truthy(id) ? Js.string(id) : "แถวไม่มีรหัส") + ")");
        }
      }
    }
    if (rows(reg, "floors").isEmpty()) errors.add("ต้องมีอย่างน้อย 1 ชั้นในชีต Floors");
    Set<Double> floors = new HashSet<>();
    for (Map<String, Object> f : rows(reg, "floors")) {
      if (!num(f.get("floor"))) { errors.add("Floors: ทุกแถวต้องมีเลขชั้น"); continue; }
      double fl = Js.num(f.get("floor"));
      if (floors.contains(fl)) errors.add("Floors: ชั้น " + Js.numStr(fl) + " ซ้ำ");
      floors.add(fl);
      if (!(Js.num(f.get("width_m")) > 0 && Js.num(f.get("depth_m")) > 0)) errors.add("ชั้น " + Js.numStr(fl) + ": ต้องมี width_m และ depth_m มากกว่า 0 เพื่อตั้งสเกล");
    }
    Set<String> racks = uniq(rows(reg, "racks"), "rack_id", "Racks", errors);
    uniq(rows(reg, "switches"), "switch_stk", "Switches", errors);
    Set<String> nvrs = uniq(rows(reg, "nvrs"), "nvr_code", "NVRs", errors);
    uniq(rows(reg, "cameras"), "camera_name", "Cameras", errors);
    Map<String, Map<String, Object>> sws = new HashMap<>();
    for (Map<String, Object> s : rows(reg, "switches")) sws.put(Js.string(s.get("switch_stk")), s);

    Map<String, String> ips = new HashMap<>();
    List<Map<String, Object>> all = new ArrayList<>(rows(reg, "cameras"));
    all.addAll(rows(reg, "switches"));
    all.addAll(rows(reg, "nvrs"));
    for (Map<String, Object> d : all) {
      Object idv = Js.or(d.get("camera_name"), Js.or(d.get("switch_stk"), d.get("nvr_code")));
      String id = Js.string(idv), ip = Js.string(d.get("ip"));
      if (ip.isEmpty()) { if (Js.truthy(d.get("camera_name"))) warnings.add(id + ": ไม่มี IP (RE-PING ตรวจไม่ได้)"); continue; }
      if (!IPV4.matcher(ip).find()) errors.add(id + ": IP ไม่ถูกรูปแบบ (" + ip + ")");
      if (ips.containsKey(ip)) errors.add("IP ซ้ำ " + ip + ": " + ips.get(ip) + " กับ " + id); else ips.put(ip, id);
    }
    for (Map<String, Object> r : rows(reg, "racks")) {
      if (!hasFloor(floors, r.get("floor"))) errors.add("ตู้ " + Js.string(r.get("rack_id")) + ": ชั้น " + Js.string(r.get("floor")) + " ไม่มีในชีต Floors");
      if (Js.truthy(r.get("uplink_to")) && !racks.contains(Js.string(r.get("uplink_to")))) warnings.add("ตู้ " + Js.string(r.get("rack_id")) + ": uplink_to " + Js.string(r.get("uplink_to")) + " ไม่มีในชีต Racks");
    }
    for (Map<String, Object> s : rows(reg, "switches")) if (Js.truthy(s.get("rack_id")) && !racks.contains(Js.string(s.get("rack_id")))) errors.add("Switch " + Js.string(s.get("switch_stk")) + ": rack_id " + Js.string(s.get("rack_id")) + " ไม่มีในชีต Racks");
    for (Map<String, Object> n : rows(reg, "nvrs")) if (Js.truthy(n.get("rack_id")) && !racks.contains(Js.string(n.get("rack_id")))) errors.add("NVR " + Js.string(n.get("nvr_code")) + ": rack_id " + Js.string(n.get("rack_id")) + " ไม่มีในชีต Racks");
    Map<String, String> portUse = new HashMap<>();
    for (Map<String, Object> c : rows(reg, "cameras")) {
      String id = Js.string(c.get("camera_name"));
      if (!hasFloor(floors, c.get("floor"))) errors.add(id + ": ชั้น " + Js.string(c.get("floor")) + " ไม่มีในชีต Floors");
      String type = Js.string(c.get("type"));
      if (!type.isEmpty() && !List.of("FIX", "PTZ").contains(type)) warnings.add(id + ": type ควรเป็น FIX หรือ PTZ");
      String cp = Js.string(c.get("cable_path"));
      if (!cp.isEmpty() && !CABLE_PATH.matcher(cp).find()) errors.add(id + ": cable_path ต้องเป็นจุด x,y คั่นด้วย ; เช่น 12.5,3;12.5,8 (ไม่เกิน 50 จุด)");
      String su = Js.string(c.get("stream_url"));
      if (!su.isEmpty() && !su.toLowerCase().matches("^https?://.*")) warnings.add(id + ": stream_url ควรขึ้นต้นด้วย http:// หรือ https://");
      String rack = Js.string(c.get("rack_id")), stk = Js.string(c.get("switch_stk")), nvr = Js.string(c.get("nvr_code"));
      if (!rack.isEmpty() && !racks.contains(rack)) errors.add(id + ": rack_id " + rack + " ไม่มีในชีต Racks");
      if (!stk.isEmpty() && !sws.containsKey(stk)) errors.add(id + ": switch_stk " + stk + " ไม่มีในชีต Switches");
      if (!nvr.isEmpty() && !nvrs.contains(nvr)) errors.add(id + ": nvr_code " + nvr + " ไม่มีในชีต NVRs");
      Map<String, Object> sw = sws.get(stk);
      if (sw != null && !rack.isEmpty() && !Js.string(sw.get("rack_id")).equals(rack)) warnings.add(id + ": Switch อยู่ตู้ " + Js.string(sw.get("rack_id")) + " แต่กล้องระบุตู้ " + rack);
      if (sw != null && num(c.get("switch_port")) && num(sw.get("ports")) && Js.num(c.get("switch_port")) > Js.num(sw.get("ports")))
        errors.add(id + ": พอร์ต " + Js.string(c.get("switch_port")) + " เกินจำนวนพอร์ตของ " + stk);
      if (!stk.isEmpty() && !"".equals(c.get("switch_port"))) {
        String key = stk + "#" + Js.string(c.get("switch_port"));
        if (portUse.containsKey(key)) errors.add("พอร์ตซ้ำ " + stk + " พอร์ต " + Js.string(c.get("switch_port")) + ": " + portUse.get(key) + " กับ " + id);
        else portUse.put(key, id);
      }
    }
    return new Check(new ArrayList<>(errors), new ArrayList<>(warnings));
  }
  static boolean hasFloor(Set<Double> floors, Object v) { return v instanceof Number n && floors.contains(n.doubleValue()); }
  static Set<String> uniq(List<Map<String, Object>> list, String key, String label, Set<String> errors) {
    Set<String> seen = new HashSet<>();
    for (Map<String, Object> r : list) {
      if (!Js.truthy(r.get(key))) { errors.add(label + ": มีแถวที่ไม่มี " + key); continue; }
      String v = Js.string(r.get(key));
      if (seen.contains(v)) errors.add(label + ": " + key + " ซ้ำ " + v);
      seen.add(v);
    }
    return seen;
  }

  /** ทะเบียนเริ่มต้นของไซต์ใหม่: มีแต่ชั้น */
  public static Map<String, Object> empty(int floorCount, double width, double depth) {
    List<Object> floors = new ArrayList<>();
    for (int f = 1; f <= floorCount; f++) {
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("floor", f); m.put("name", "ชั้น " + f); m.put("plan_file", "F" + f); m.put("width_m", width); m.put("depth_m", depth); m.put("elevation_m", (f - 1) * 4);
      floors.add(m);
    }
    Map<String, Object> reg = new LinkedHashMap<>();
    reg.put("floors", floors); reg.put("racks", new ArrayList<>()); reg.put("switches", new ArrayList<>()); reg.put("nvrs", new ArrayList<>()); reg.put("cameras", new ArrayList<>());
    return reg;
  }
  /** หาชั้นในทะเบียน (reg.data.floors.find(x => x.floor === floor)) */
  public static Map<String, Object> floor(Object regData, double floor) {
    List<Object> fl = Js.list(Js.get(regData, "floors"));
    if (fl == null) return null;
    for (Object f : fl) if (Js.num(Js.get(f, "floor")) == floor && Js.get(f, "floor") instanceof Number) return Js.map(f);
    return null;
  }
}
