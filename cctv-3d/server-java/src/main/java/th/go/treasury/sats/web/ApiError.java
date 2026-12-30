package th.go.treasury.sats.web;

/** ApiError ของ API v1 — ตอบ {"error": {code, message, details}, "meta": {requestId}} */
public class ApiError extends RuntimeException {
  public final int status;
  public final String code;
  public final Object details;
  public ApiError(int status, String code, String message) { this(status, code, message, null); }
  public ApiError(int status, String code, String message, Object details) { super(message); this.status = status; this.code = code; this.details = details; }
  public static ApiError bad(String code, String message, Object details) { return new ApiError(422, code, message, details); }
  public static ApiError bad(String code, String message) { return new ApiError(422, code, message, null); }
  public static ApiError notFound(String what) { return new ApiError(404, "NOT_FOUND", "ไม่พบ" + what); }
  public static ApiError notFound() { return notFound("รายการ"); }
  public static ApiError conflict(String code, String message, Object details) { return new ApiError(409, code, message, details); }
  public static ApiError conflict(String code, String message) { return new ApiError(409, code, message, null); }
}
