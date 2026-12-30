package th.go.treasury.sats.web;

import java.util.LinkedHashMap;
import java.util.Map;

/** httpError(status, message, extra) ของ app.js — ตอบ {"error": message, ...extra} */
public class HttpError extends RuntimeException {
  public final int status;
  public final Map<String, Object> extra;
  public HttpError(int status, String message) { this(status, message, new LinkedHashMap<>()); }
  public HttpError(int status, String message, Map<String, Object> extra) { super(message); this.status = status; this.extra = extra; }
}
