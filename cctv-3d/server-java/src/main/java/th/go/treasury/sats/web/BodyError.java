package th.go.treasury.sats.web;

/** JSON ที่ส่งมาอ่านไม่ได้ (entity.parse.failed) หรือใหญ่เกิน (entity.too.large) */
public class BodyError extends RuntimeException {
  public final String type;
  public BodyError(String type) { super(type); this.type = type; }
}
