package th.go.treasury.sats.site;

import static th.go.treasury.sats.core.Json.o;

import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.modules.AssetStatus;
import th.go.treasury.sats.web.HttpError;
import th.go.treasury.sats.web.Router;

/**
 * Gateway แบบเชื่อมออก (agent): โปรแกรมในเครือข่ายสำนักงานเรียกออกมาหาระบบเป็นระยะ — แปลงจาก src/agent.js
 * ขอรายการ IP ที่ต้องตรวจ ส่งผล ping กลับ และรับคำสั่งกล้องไปทำ ไม่ต้องเปิดพอร์ตหรือทำ VPN เข้าเครือข่ายภายใน
 * ยืนยันตัวด้วย Bearer token ต่ออาคาร (เก็บเฉพาะ hash) ไม่มีสิทธิ์อื่นนอกจากอาคารของตัวเอง
 */
public final class Agent {
  private Agent() {}
  public static boolean isAgent(Row site) { return !Js.truthy(site.get("gateway_url")) && Js.truthy(site.get("agent_token_hash")); }
  /** ช่วงเวลาที่ agent ควรส่งผลตรวจตามรอบปกติ (วินาที) */
  static final int INTERVAL_S = 300;
  /** agent ถามหางานทุกกี่วินาที */
  static final int POLL_S = 10;

  /** แปลงผล ping ตาม IP เป็นรูปแบบเดียวกับ Gateway แบบเรียกเข้า */
  public static Map<String, Object> resultFromIps(Map<String, Object> reg, List<String> assetIps, Map<String, Object> results) {
    java.util.function.Function<Object, String> st = ip -> Js.truthy(ip) && results.containsKey(Js.string(ip)) ? (Js.truthy(results.get(Js.string(ip))) ? "on" : "off") : "unk";
    Map<String, Object> cameras = new LinkedHashMap<>(), switches = new LinkedHashMap<>(), nvrs = new LinkedHashMap<>(), assets = new LinkedHashMap<>();
    for (Object c : Ops.list(reg.get("cameras"))) cameras.put(Js.string(Js.get(c, "camera_name")), st.apply(Js.get(c, "ip")));
    for (Object s : Ops.list(reg.get("switches"))) switches.put(Js.string(Js.get(s, "switch_stk")), st.apply(Js.get(s, "ip")));
    for (Object n : Ops.list(reg.get("nvrs"))) nvrs.put(Js.string(Js.get(n, "nvr_code")), st.apply(Js.get(n, "ip")));
    for (String ip : assetIps) assets.put(ip, st.apply(ip));
    return o("mode", "gateway", "cameras", cameras, "switches", switches, "nvrs", nvrs, "assets", assets);
  }

  /** ส่งผลตรวจเข้าทะเบียนครุภัณฑ์ (สถานะอัตโนมัติ) และประวัติดับ ใช้ทั้ง RE-PING และรายงานจาก agent */
  public static Map<String, Object> processPingResult(Row site, Map<String, Object> reg, List<Row> assetDevices, Map<String, Object> result, Object userId) {
    int assetsUpdated = 0;
    if ("gateway".equals(result.get("mode"))) {
      Map<String, String> ipStatus = new LinkedHashMap<>();
      put(ipStatus, reg.get("cameras"), "camera_name", Js.map(result.get("cameras")));
      put(ipStatus, reg.get("switches"), "switch_stk", Js.map(result.get("switches")));
      put(ipStatus, reg.get("nvrs"), "nvr_code", Js.map(result.get("nvrs")));
      Map<String, Object> a = Js.map(result.get("assets"));
      if (a != null) for (var e : a.entrySet()) if (!"unk".equals(e.getValue())) ipStatus.put(e.getKey(), "on".equals(e.getValue()) ? "ONLINE" : "OFFLINE");
      try { assetsUpdated = AssetStatus.applyAutomatedStatus(ipStatus, userId); } catch (Exception e) { e.printStackTrace(); }
    }
    Object incidents;
    try { incidents = Ops.recordPing(site, reg, result, assetDevices); } catch (Exception e) { e.printStackTrace(); incidents = null; }
    return o("assetsUpdated", assetsUpdated, "incidents", incidents);
  }
  static void put(Map<String, String> ipStatus, Object list, String key, Map<String, Object> map) {
    if (map == null) return;
    for (Object d : Ops.list(list)) {
      Object st = map.get(Js.string(Js.get(d, key)));
      if (Js.truthy(Js.get(d, "ip")) && Js.truthy(st) && !"unk".equals(st)) ipStatus.put(Js.string(Js.get(d, "ip")), "on".equals(st) ? "ONLINE" : "OFFLINE");
    }
  }

  record Targets(List<String> ips, List<Row> assets) {}
  static Targets targetsFor(Row site, Map<String, Object> reg) {
    List<Row> assets = Ops.siteAssetDevices(site.get("id"));
    Set<String> ips = new LinkedHashSet<>();
    for (String k : List.of("cameras", "switches", "nvrs")) for (Object d : Ops.list(reg == null ? null : reg.get(k))) if (Js.truthy(Js.get(d, "ip"))) ips.add(Js.string(Js.get(d, "ip")));
    for (Row a : assets) ips.add(a.s("ip"));
    return new Targets(new ArrayList<>(ips), assets);
  }

  /** ขอให้ agent ตรวจทันที แล้วรอผล (ไม่เกิน timeoutMs) */
  public static Map<String, Object> pingViaAgent(Row site, long timeoutMs) throws InterruptedException {
    Instant asked = Db.q("UPDATE sites SET ping_requested_at=now() WHERE id=$1 RETURNING ping_requested_at", site.get("id")).first().time("ping_requested_at");
    long end = System.currentTimeMillis() + timeoutMs;
    while (System.currentTimeMillis() < end) {
      Thread.sleep(1000);
      Row r = Db.q("SELECT last_report, last_report_at FROM sites WHERE id=$1", site.get("id")).first();
      if (r.get("last_report_at") != null && !r.time("last_report_at").isBefore(asked)) {
        Map<String, Object> out = new LinkedHashMap<>(r.map("last_report") == null ? Map.of() : r.map("last_report"));
        out.put("reported_at", r.get("last_report_at"));
        return out;
      }
    }
    Row last = Db.q("SELECT last_report_at, agent_seen_at FROM sites WHERE id=$1", site.get("id")).first();
    String seen = last.get("agent_seen_at") != null ? "ติดต่อล่าสุด " + Th.fmtDateTime(last.get("agent_seen_at")) : "ยังไม่เคยติดต่อเข้ามา";
    throw new HttpError(502, "Gateway ในสำนักงานไม่ตอบภายใน " + Math.round(timeoutMs / 1000.0) + " วินาที (" + seen + ") — ตรวจว่าโปรแกรม Gateway ทำงานและออกอินเทอร์เน็ตได้");
  }

  /** ส่งคำสั่งกล้องให้ agent แล้วรอผล */
  public static Map<String, Object> commandViaAgent(Row site, Object ip, String action, Map<String, Object> params, Object userId, long timeoutMs) throws InterruptedException {
    Object id = Db.q("INSERT INTO agent_commands (site_id, action, ip, params, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", site.get("id"), action, ip, params, userId).first().get("id");
    long end = System.currentTimeMillis() + timeoutMs;
    while (System.currentTimeMillis() < end) {
      Thread.sleep(1000);
      Row c = Db.q("SELECT status, result FROM agent_commands WHERE id=$1", id).first();
      if ("done".equals(c.get("status"))) { Map<String, Object> out = o("ok", true); if (c.map("result") != null) out.putAll(c.map("result")); return out; }
      if ("failed".equals(c.get("status"))) {
        Object err = c.map("result") == null ? null : c.map("result").get("error");
        throw new HttpError(502, Js.truthy(err) ? Js.string(err) : "Gateway ทำคำสั่งไม่สำเร็จ");
      }
    }
    Db.q("UPDATE agent_commands SET status='expired' WHERE id=$1 AND status IN ('queued','sent')", id);
    throw new HttpError(502, "Gateway ในสำนักงานไม่รับคำสั่งภายในเวลาที่กำหนด");
  }

  static final Pattern BEARER = Pattern.compile("^Bearer\\s+(\\d+)\\.([A-Za-z0-9_-]{20,})$");

  public static Router router() {
    Router r = new Router();
    // ---------------------------------------------------------------- ฝั่งผู้ดูแล: ออก / ยกเลิก token
    r.post("/sites/:id/agent-token", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      String token = site.s("id") + "." + Auth.randomToken(32);
      Db.q("UPDATE sites SET agent_token_hash=$2, agent_seen_at=NULL, agent_info=NULL WHERE id=$1", site.get("id"), Auth.sha(token));
      Sites.audit(req, "agent_token_created", site.get("id"), site.get("code"), null);
      res.status(201).json(o("token", token, "note", "แสดงครั้งเดียว เก็บไว้ในไฟล์ตั้งค่าของ Gateway"));
    });
    r.delete("/sites/:id/agent-token", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Db.q("UPDATE sites SET agent_token_hash=NULL WHERE id=$1", site.get("id"));
      Sites.audit(req, "agent_token_revoked", site.get("id"), site.get("code"), null);
      res.json(o("ok", true));
    });

    // ---------------------------------------------------------------- ฝั่ง Gateway
    th.go.treasury.sats.web.Handler agentAuth = (req, res) -> {
      String auth = req.get("authorization");
      Matcher m = BEARER.matcher(auth == null ? "" : auth);
      if (!m.find()) throw new HttpError(401, "ต้องมี token ของ Gateway");
      Row site = Db.q("SELECT * FROM sites WHERE id=$1 AND NOT archived", Long.parseLong(m.group(1))).first();
      byte[] want = site != null && Js.truthy(site.get("agent_token_hash")) ? HexFormat.of().parseHex(site.s("agent_token_hash")) : null;
      byte[] got = HexFormat.of().parseHex(Auth.sha(m.group(1) + "." + m.group(2)));
      if (want == null || want.length != got.length || !MessageDigest.isEqual(want, got)) throw new HttpError(401, "token ไม่ถูกต้องหรือถูกยกเลิกแล้ว");
      req.attrs.put("site", site);
    };
    r.get("/agent/targets", agentAuth, (req, res) -> {
      Row site = (Row) req.attrs.get("site");
      Row cur = Sites.currentRegister(site.get("id"));
      Map<String, Object> reg = cur == null ? Map.of() : Sites.data(cur);
      Targets t = targetsFor(site, reg);
      Map<String, Object> info = o("version", Js.slice(Js.string(req.get("x-agent-version")), 40), "host", Js.slice(Js.string(req.get("x-agent-host")), 100));
      Db.q("UPDATE sites SET agent_seen_at=now(), agent_info=$2 WHERE id=$1", site.get("id"), info);
      Db.q("UPDATE agent_commands SET status='expired' WHERE site_id=$1 AND status IN ('queued','sent') AND created_at < now() - interval '2 minutes'", site.get("id"));
      List<Row> cmds = Db.q("""
          UPDATE agent_commands SET status='sent', sent_at=now() WHERE id IN (
            SELECT id FROM agent_commands WHERE site_id=$1 AND status='queued' ORDER BY id LIMIT 20) RETURNING id, action, ip, params""", site.get("id")).rows();
      Instant lastAt = site.time("last_report_at"), reqAt = site.time("ping_requested_at");
      boolean due = lastAt == null || System.currentTimeMillis() - lastAt.toEpochMilli() > INTERVAL_S * 1000L;
      boolean requested = reqAt != null && (lastAt == null || reqAt.isAfter(lastAt));
      res.json(o("site", o("code", site.get("code"), "name", site.get("name")), "poll_s", POLL_S, "interval_s", INTERVAL_S,
          "ping_now", due || requested, "ips", t.ips(),
          "commands", cmds.stream().map(c -> o("id", c.s("id"), "action", c.get("action"), "ip", c.get("ip"), "params", c.get("params"))).toList()));
    });
    r.post("/agent/report", agentAuth, (req, res) -> {
      Row site = (Row) req.attrs.get("site");
      Map<String, Object> raw = Js.map(req.b("results"));
      if (raw == null) throw new HttpError(400, "ต้องส่ง results {ip: true|false}");
      Map<String, Object> results = new LinkedHashMap<>();
      int i = 0;
      for (var e : raw.entrySet()) { if (i++ >= 5000) break; if (e.getKey().matches("^[\\d.]{7,15}$")) results.put(e.getKey(), Js.truthy(e.getValue())); }
      Row cur = Sites.currentRegister(site.get("id"));
      Map<String, Object> reg = cur == null ? Map.of() : Sites.data(cur);
      Targets t = targetsFor(site, reg);
      List<String> assetIps = new ArrayList<>(new LinkedHashSet<>(t.assets().stream().map(a -> a.s("ip")).toList()));
      Map<String, Object> result = resultFromIps(reg, assetIps, results);
      Map<String, Object> out = processPingResult(site, reg, t.assets(), result, null);
      Map<String, Object> stored = new LinkedHashMap<>(result);
      stored.put("mode", "agent");
      Db.q("UPDATE sites SET last_report=$2, last_report_at=now(), agent_seen_at=now() WHERE id=$1", site.get("id"), stored);
      long on = results.values().stream().filter(Js::truthy).count();
      Db.q("INSERT INTO audit_log (username, site_id, action, target, detail) VALUES ('gateway', $1, 'ping', $2, $3)", site.get("id"), site.get("code"),
          o("mode", "agent", "ips", results.size(), "on", on, "off", results.size() - on, "incidents", out.get("incidents")));
      res.json(o("ok", true, "received", results.size(), "incidents", out.get("incidents")));
    });
    r.post("/agent/commands/:cid/result", agentAuth, (req, res) -> {
      Row site = (Row) req.attrs.get("site");
      int cid = Sites.intParam(req.param("cid"), "command");
      boolean ok = Boolean.TRUE.equals(req.b("ok"));
      Map<String, Object> result = ok ? o("info", req.b("info")) : o("error", Js.slice(Js.string(Js.or(req.b("error"), "ไม่สำเร็จ")), 500));
      int n = Db.q("UPDATE agent_commands SET status=$3, result=$4, done_at=now() WHERE id=$1 AND site_id=$2 AND status='sent' RETURNING id",
          cid, site.get("id"), ok ? "done" : "failed", result).rowCount();
      if (n == 0) throw new HttpError(404, "ไม่พบคำสั่งที่รอผล");
      res.json(o("ok", true));
    });
    return r;
  }
}
