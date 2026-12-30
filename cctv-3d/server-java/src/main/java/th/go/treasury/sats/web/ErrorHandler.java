package th.go.treasury.sats.web;

/** ตัวจัดการข้อผิดพลาดแบบ (err, req, res, next) ของ Express — คืน false = ส่งต่อให้ตัวถัดไป */
@FunctionalInterface
public interface ErrorHandler { boolean handle(Throwable err, Req req, Res res) throws Exception; }
