package th.go.treasury.sats.site;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.HttpError;

/**
 * ตัวกลางไปหา Gateway ของแต่ละไซต์ (resources/03-gateway-api.md) — แปลงจาก src/gateway.js
 * ไซต์ที่ยังไม่ตั้ง gateway_url และไม่มี agent ทำงานในโหมดจำลอง เพื่อให้ทดลองระบบได้ก่อนต่อกล้องจริง
 */
public final class Gateway {
  private Gateway() {}
  static final Map<Object, Set<String>> simRebooted = new ConcurrentHashMap<>();
  static final HttpClient HTTP = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(Duration.ofMillis(Config.gatewayTimeoutMs)).build();

  @SuppressWarnings("unchecked")
  static Map<String, Object> call(Row site, String path, Object body) {
    try {
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(site.s("gateway_url").replaceAll("/+$", "") + path))
          .timeout(Duration.ofMillis(Config.gatewayTimeoutMs)).header("Content-Type", "application/json")
          .POST(body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(Json.stringify(body)));
      if (Js.truthy(site.get("gateway_token"))) b.header("Authorization", "Bearer " + site.s("gateway_token"));
      HttpResponse<String> res = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
      Map<String, Object> data;
      try { data = (Map<String, Object>) Json.parse(res.body()); } catch (Exception e) { data = new LinkedHashMap<>(); }
      if (data == null) data = new LinkedHashMap<>();
      if (res.statusCode() < 200 || res.statusCode() >= 300 || Boolean.FALSE.equals(data.get("ok")))
        throw new RuntimeException(Js.truthy(data.get("error")) ? Js.string(data.get("error")) : "Gateway ตอบ HTTP " + res.statusCode());
      return data;
    } catch (java.net.http.HttpTimeoutException e) {
      throw new RuntimeException("Gateway ไม่ตอบภายในเวลาที่กำหนด");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new RuntimeException(e);
    } catch (java.io.IOException e) {
      throw new RuntimeException("fetch failed: " + e.getMessage());
    }
  }

  public static boolean isSimulated(Row site) { return !Js.truthy(site.get("gateway_url")) && !Js.truthy(site.get("agent_token_hash")); }

  /** คืน {mode, cameras:{name:'on'|'off'|'unk'}, switches:{}, nvrs:{}, assets:{ip:'on'|'off'|'unk'}} */
  public static Map<String, Object> ping(Row site, Map<String, Object> reg, List<String> assetIps) {
    List<Object> cams = Js.list(reg.get("cameras")), sws = Js.list(reg.get("switches")), nvrList = Js.list(reg.get("nvrs"));
    if (isSimulated(site)) {
      Map<String, Object> sim = Js.map(reg.get("simulate"));
      if (sim == null) sim = Map.of();
      Set<String> fixed = simRebooted.getOrDefault(site.get("id"), Set.of());
      Set<String> offCam = new HashSet<>();
      for (Object n : list(sim.get("offline_cameras"))) if (!fixed.contains(Js.string(n))) offCam.add(Js.string(n));
      Set<String> offSw = new HashSet<>();
      for (Object n : list(sim.get("offline_switches"))) offSw.add(Js.string(n));
      Map<String, Object> switches = new LinkedHashMap<>();
      for (Object s : sws) switches.put(Js.string(Js.get(s, "switch_stk")), offSw.contains(Js.string(Js.get(s, "switch_stk"))) ? "off" : "on");
      Map<String, Object> cameras = new LinkedHashMap<>();
      for (Object c : cams) {
        String name = Js.string(Js.get(c, "camera_name"));
        cameras.put(name, !Js.truthy(Js.get(c, "ip")) ? "unk" : offCam.contains(name) || "off".equals(switches.get(Js.string(Js.get(c, "switch_stk")))) ? "off" : "on");
      }
      Map<String, Object> nvrs = new LinkedHashMap<>();
      for (Object n : nvrList) nvrs.put(Js.string(Js.get(n, "nvr_code")), "on");
      Set<String> offIp = new HashSet<>();
      for (Object n : list(sim.get("offline_ips"))) offIp.add(Js.string(n));
      Map<String, Object> assets = new LinkedHashMap<>();
      for (String ip : assetIps) assets.put(ip, offIp.contains(ip) ? "off" : "on");
      return Json.o("mode", "simulated", "cameras", cameras, "switches", switches, "nvrs", nvrs, "assets", assets);
    }
    Set<String> ips = new LinkedHashSet<>();
    for (List<Object> l : List.of(cams, sws, nvrList)) for (Object d : l) if (Js.truthy(Js.get(d, "ip"))) ips.add(Js.string(Js.get(d, "ip")));
    ips.addAll(assetIps);
    Map<String, Object> results = Js.map(call(site, "/api/ping", Json.o("ips", new ArrayList<>(ips))).get("results"));
    final Map<String, Object> res = results == null ? Map.of() : results;
    java.util.function.Function<Object, String> st = ip -> Js.truthy(ip) && res.containsKey(Js.string(ip)) ? (Js.truthy(res.get(Js.string(ip))) ? "on" : "off") : "unk";
    Map<String, Object> cameras = new LinkedHashMap<>(), switches = new LinkedHashMap<>(), nvrs = new LinkedHashMap<>(), assets = new LinkedHashMap<>();
    for (Object c : cams) cameras.put(Js.string(Js.get(c, "camera_name")), st.apply(Js.get(c, "ip")));
    for (Object s : sws) switches.put(Js.string(Js.get(s, "switch_stk")), st.apply(Js.get(s, "ip")));
    for (Object n : nvrList) nvrs.put(Js.string(Js.get(n, "nvr_code")), st.apply(Js.get(n, "ip")));
    for (String ip : assetIps) assets.put(ip, st.apply(ip));
    return Json.o("mode", "gateway", "cameras", cameras, "switches", switches, "nvrs", nvrs, "assets", assets);
  }
  static List<Object> list(Object v) { List<Object> l = Js.list(v); return l == null ? List.of() : l; }
  static double clampUnit(Object v) { double n = Js.num(v); if (!Js.truthy(n)) n = 0; return Math.max(-1, Math.min(1, n)); }

  /** คำสั่งกล้อง: sync-time | reboot | ptz | preset */
  public static Map<String, Object> cameraCommand(Row site, Map<String, Object> cam, String action, Map<String, Object> params) {
    if (isSimulated(site)) {
      if (action.equals("reboot")) simRebooted.computeIfAbsent(site.get("id"), k -> ConcurrentHashMap.newKeySet()).add(Js.string(cam.get("camera_name")));
      return Json.o("ok", true, "simulated", true);
    }
    String ip = URLEncoder.encode(Js.string(cam.get("ip")), StandardCharsets.UTF_8);
    switch (action) {
      case "sync-time": return call(site, "/api/cameras/" + ip + "/sync-time", null);
      case "reboot": return call(site, "/api/cameras/" + ip + "/reboot", null);
      case "ptz": return call(site, "/api/cameras/" + ip + "/ptz", Json.o("pan", clampUnit(params.get("pan")), "tilt", clampUnit(params.get("tilt")), "zoom", clampUnit(params.get("zoom")), "durationMs", 500));
      case "preset": {
        double n = Js.trunc(Js.num(params.get("preset")));
        if (!(n >= 1 && n <= 255)) throw new HttpError(400, "preset ต้องเป็น 1–255");
        return call(site, "/api/cameras/" + ip + "/preset/" + (long) n, null);
      }
      default: throw new HttpError(400, "คำสั่งไม่รู้จัก");
    }
  }
  public static void resetSimulation(Object siteId) { simRebooted.remove(siteId); }
}
