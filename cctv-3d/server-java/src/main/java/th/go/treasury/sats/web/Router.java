package th.go.treasury.sats.web;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * ตัวจัดเส้นทางแบบ Express Router — ทำให้แปลงโค้ด Node ได้ทีละบรรทัด
 *   r.use(mw)                  middleware ทุกคำขอที่ผ่าน router นี้ (เรียงตามลำดับที่ลงทะเบียน)
 *   r.use("/prefix", mw|sub)   เฉพาะ path ที่ขึ้นต้นด้วย prefix (sub router เห็น path ที่ตัด prefix ออกแล้ว)
 *   r.get("/sites/:id", h...)  เส้นทาง + ตัวแปรใน path (req.params)
 *   r.error(handler)           ตัวจัดการข้อผิดพลาด (ทำงานกับข้อผิดพลาดที่เกิดก่อนหน้าในลำดับ)
 * ตัวจัดการแต่ละตัวทำงานต่อกันจนกว่าจะส่งคำตอบ (เทียบ next()) หรือโยนข้อผิดพลาด (เทียบ next(err))
 */
public class Router {
  private record Layer(String method, String path, Pattern regex, List<String> keys, boolean prefix, Handler[] handlers, ErrorHandler err, Router sub) {}
  private final List<Layer> layers = new ArrayList<>();

  public Router use(Handler... h) { return use("", h); }
  public Router use(String prefix, Handler... h) { layers.add(new Layer(null, norm(prefix), null, List.of(), true, h, null, null)); return this; }
  public Router use(String prefix, Router sub) { layers.add(new Layer(null, norm(prefix), null, List.of(), true, null, null, sub)); return this; }
  public Router error(ErrorHandler e) { layers.add(new Layer(null, "", null, List.of(), true, null, e, null)); return this; }
  public Router get(String path, Handler... h) { return route("GET", path, h); }
  public Router post(String path, Handler... h) { return route("POST", path, h); }
  public Router put(String path, Handler... h) { return route("PUT", path, h); }
  public Router patch(String path, Handler... h) { return route("PATCH", path, h); }
  public Router delete(String path, Handler... h) { return route("DELETE", path, h); }

  private Router route(String method, String path, Handler[] h) {
    List<String> keys = new ArrayList<>();
    StringBuilder re = new StringBuilder("^");
    Matcher m = Pattern.compile(":([A-Za-z_][A-Za-z0-9_]*)").matcher(path);
    int last = 0;
    while (m.find()) {
      re.append(Pattern.quote(path.substring(last, m.start()))).append("([^/]+)");
      keys.add(m.group(1));
      last = m.end();
    }
    re.append(Pattern.quote(path.substring(last)));
    if (path.endsWith("/")) re.append("?"); // "/" ของ router ย่อย = ว่างหรือ "/"
    else re.append("/?");
    re.append("$");
    layers.add(new Layer(method, path, Pattern.compile(re.toString(), Pattern.CASE_INSENSITIVE), keys, false, h, null, null));
    return this;
  }
  private static String norm(String p) { return p == null || p.equals("/") ? "" : p.replaceAll("/+$", ""); }

  /** สถานะการส่งต่อ: ข้อผิดพลาดที่ยังไม่มีใครจัดการ */
  public static final class State { public Throwable err; }

  /** จัดการคำขอ path (หลังตัด prefix ของ router แม่ออกแล้ว) */
  public void dispatch(Req req, Res res, String path, State st) {
    for (Layer L : layers) {
      if (res.sent()) return;
      if (L.err != null) {
        if (st.err == null) continue;
        try { if (L.err.handle(st.err, req, res)) st.err = null; } catch (Throwable e) { st.err = e; }
        continue;
      }
      if (st.err != null) continue;
      if (L.prefix) {
        if (!prefixMatch(L.path, path)) continue;
        if (L.sub != null) {
          String rest = path.substring(L.path.length());
          L.sub.dispatch(req, res, rest.isEmpty() ? "/" : rest, st);
          continue;
        }
        runAll(L.handlers, req, res, st);
        continue;
      }
      String method = req.method.equals("HEAD") ? "GET" : req.method;
      if (!L.method.equals(method)) continue;
      Matcher m = L.regex.matcher(path);
      if (!m.matches()) continue;
      Map<String, String> params = new HashMap<>(req.params);
      for (int i = 0; i < L.keys.size(); i++) params.put(L.keys.get(i), Req.dec(m.group(i + 1)));
      Map<String, String> saved = req.params;
      req.params = params;
      runAll(L.handlers, req, res, st);
      if (!res.sent() && st.err == null) req.params = saved;
    }
  }
  private static boolean prefixMatch(String prefix, String path) {
    if (prefix.isEmpty()) return true;
    if (path.length() < prefix.length()) return false;
    if (!path.regionMatches(true, 0, prefix, 0, prefix.length())) return false;
    return path.length() == prefix.length() || path.charAt(prefix.length()) == '/';
  }
  private static void runAll(Handler[] hs, Req req, Res res, State st) {
    for (Handler h : hs) {
      if (res.sent()) return;
      try { h.handle(req, res); } catch (Throwable e) { st.err = e; return; }
    }
  }
}
