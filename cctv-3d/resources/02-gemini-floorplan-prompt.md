# E2 · Prompt ให้ Gemini อ่านผังอาคาร

ใช้คู่กับ `floorplan-detection.schema.json` ส่งภาพผังทีละชั้น 1 ภาพต่อ 1 คำขอ

## Prompt

```text
คุณคือผู้ช่วยอ่านผังอาคารสำหรับระบบกล้อง CCTV
ภาพที่แนบคือผังของอาคาร 1 ชั้น ให้หาสิ่งต่อไปนี้ แล้วตอบเป็น JSON ตาม schema เท่านั้น

1. สัญลักษณ์กล้อง CCTV ทุกตัว (kind = "camera")
   - label = ข้อความที่กำกับอยู่ใกล้สัญลักษณ์
   - point_no = เลขจุดของกล้อง ถ้าไม่มีเลขให้ใส่ 0
   - direction_hint_deg = ทิศที่สัญลักษณ์ชี้ (0 = ขวาของภาพ, 90 = บนของภาพ, ทวนเข็มนาฬิกา) ดูไม่ออกให้ใส่ -1
2. ตู้ Rack / Subnode / ตู้ Network (kind = "rack") label = ชื่อตู้
3. ชื่อห้องทุกห้อง (kind = "room") label = ชื่อห้อง

กติกา
- box_2d เป็น [ymin, xmin, ymax, xmax] สเกล 0–1000 ของภาพทั้งภาพ
- ห้ามนับกรอบชื่อแบบ (title block), ตารางสัญลักษณ์ (legend) และเส้นบอกระยะ เป็นอุปกรณ์
- ถ้าผังไม่มีสัญลักษณ์กล้องหรือตู้เลย ให้ has_device_symbols = false และส่งเฉพาะห้อง
- ห้ามเดาตำแหน่งอุปกรณ์ที่มองไม่เห็นในภาพ
```

## ตัวอย่างการเรียกจากฝั่ง server ของแอป (Node.js, `@google/genai`)

```js
import { GoogleGenAI } from "@google/genai";
import fs from "node:fs";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }); // คีย์อยู่ฝั่ง server เท่านั้น
const GEMINI_MODEL = process.env.GEMINI_MODEL; // เลือกรุ่นที่รองรับภาพจาก AI Studio
const schema = JSON.parse(fs.readFileSync("floorplan-detection.schema.json", "utf8"));
delete schema.description;

export async function readFloorPlan(pngBuffer, prompt) {
  const res = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [
      { inlineData: { mimeType: "image/png", data: pngBuffer.toString("base64") } },
      { text: prompt },
    ],
    config: { responseMimeType: "application/json", responseSchema: schema },
  });
  return JSON.parse(res.text);
}
```

## จาก `box_2d` เป็นพิกัดบนผัง

```text
x_m = ((xmin + xmax) / 2 / 1000) × width_m
y_m = ((ymin + ymax) / 2 / 1000) × depth_m
```

`width_m` และ `depth_m` มาจากชีต `Floors` ของแบบฟอร์ม Excel
แอปต้นแบบใน `app/` ทำการแปลงนี้ให้เมื่อกด **นำเข้าผลอ่านผัง (JSON)** แล้วจับคู่กับทะเบียนด้วย `point_no`
จุดที่ไม่มีในทะเบียนจะขึ้นเป็นกล้อง "ยังไม่ลงทะเบียน" ให้คนตรวจทาน (E3)

ตัวอย่างผลลัพธ์: `sample-detection-F1.json`

## ข้อจำกัดที่ต้องรู้

- ถ้าผังเป็นผังสถาปัตย์เปล่า (ไม่มีสัญลักษณ์กล้อง) Gemini หาได้แค่ห้อง ต้องวางจุดกล้องด้วยมือใน E3
- ความแม่นของกรอบขึ้นกับความละเอียดภาพ ควร export ผังอย่างน้อย 2000 px ด้านยาว
- ผลจาก Gemini ต้องผ่านคนตรวจทานก่อนบันทึกทุกครั้ง
