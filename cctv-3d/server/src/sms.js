// ส่ง SMS (ใช้กับ OTP ของพอร์ทัลผู้ใช้เครื่อง) · ตั้งค่าด้วยตัวแปรสภาพแวดล้อม ไม่ตั้ง = ปิดพอร์ทัล
//   SMS_PROVIDER=thaibulksms  SMS_API_KEY / SMS_API_SECRET (เก็บใน Secret Manager) · SMS_SENDER ชื่อผู้ส่งที่ลงทะเบียนไว้
//   SMS_PROVIDER=webhook      SMS_WEBHOOK_URL (https) · SMS_WEBHOOK_TOKEN (ถ้ามี) → POST {"to":"0812345678","message":"..."}
//   SMS_PROVIDER=console      ใช้ทดสอบเท่านั้น (ไม่ส่งจริง เก็บข้อความล่าสุดไว้ในหน่วยความจำ) ห้ามใช้บนระบบจริง
export const smsOutbox = [];
export const smsProvider = () => {
  const p = process.env.SMS_PROVIDER || '';
  if (p === 'thaibulksms' && process.env.SMS_API_KEY && process.env.SMS_API_SECRET) return p;
  if (p === 'webhook' && /^https:\/\//.test(process.env.SMS_WEBHOOK_URL || '')) return p;
  if (p === 'console' && process.env.NODE_ENV !== 'production') return p;
  return null;
};

export async function sendSms(to, message) {
  const p = smsProvider();
  if (!p) throw new Error('ยังไม่ได้ตั้งค่าบริการ SMS');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    if (p === 'console') { smsOutbox.push({ to, message, at: new Date() }); if (process.env.SMS_CONSOLE_LOG === '1') console.log(`[SMS ทดสอบ] ${to}: ${message}`); if (smsOutbox.length > 50) smsOutbox.shift(); return; }
    let res;
    if (p === 'thaibulksms') {
      const auth = Buffer.from(`${process.env.SMS_API_KEY}:${process.env.SMS_API_SECRET}`).toString('base64');
      res = await fetch('https://api-v2.thaibulksms.com/sms', {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ msisdn: to, message, sender: process.env.SMS_SENDER || '' }),
      });
    } else {
      res = await fetch(process.env.SMS_WEBHOOK_URL, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', ...(process.env.SMS_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` } : {}) },
        body: JSON.stringify({ to, message }),
      });
    }
    if (!res.ok) throw new Error(`ผู้ให้บริการ SMS ตอบกลับ HTTP ${res.status}`);
  } finally { clearTimeout(timer); }
}
