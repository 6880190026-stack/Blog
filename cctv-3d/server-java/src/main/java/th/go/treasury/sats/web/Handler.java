package th.go.treasury.sats.web;

/** ตัวจัดการเส้นทาง/middleware แบบ Express: ทำงานต่อไปจนกว่าจะส่งคำตอบ (res.sent) หรือโยนข้อผิดพลาด */
@FunctionalInterface
public interface Handler { void handle(Req req, Res res) throws Exception; }
