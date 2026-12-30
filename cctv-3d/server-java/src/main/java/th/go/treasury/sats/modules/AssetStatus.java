package th.go.treasury.sats.modules;

import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Row;

/** Hybrid monitoring: ผล RE-PING ผ่าน Gateway จริง อัปเดต Operational Status ของอุปกรณ์ที่มี IP ตรงกัน (AUTOMATED) — applyAutomatedStatus ใน assets.js */
public final class AssetStatus {
  private AssetStatus() {}
  public static final Pattern IPV4 = Pattern.compile("^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}$");
  public static int applyAutomatedStatus(Map<String, String> ipStatus, Object userId) {
    List<Map.Entry<String, String>> entries = ipStatus.entrySet().stream()
        .filter(e -> IPV4.matcher(e.getKey()).find() && List.of("ONLINE", "OFFLINE").contains(e.getValue())).toList();
    if (entries.isEmpty()) return 0;
    return Db.tx(c -> {
      int n = 0;
      for (var en : entries) {
        String ip = en.getKey(), st = en.getValue();
        List<Row> rows = c.query("""
            SELECT e.equipment_id, e.operational_status FROM equipment e JOIN equipment_identifiers i USING (equipment_id)
            WHERE i.identifier_type='IP' AND i.identifier_value=$1 AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED') FOR UPDATE OF e""", ip).rows();
        for (Row e : rows) {
          if (st.equals(e.s("operational_status")) || "MAINTENANCE".equals(e.s("operational_status"))) {
            c.query("UPDATE equipment SET operational_at=now() WHERE equipment_id=$1 AND operational_status=$2", e.get("equipment_id"), st);
            continue;
          }
          c.query("""
              INSERT INTO equipment_status_history (equipment_id, status_domain, old_status, new_status, source, changed_by, change_reason)
              VALUES ($1,'OPERATIONAL',$2,$3,'AUTOMATED',$4,'RE-PING ผ่าน Gateway')""", e.get("equipment_id"), e.get("operational_status"), st, userId);
          c.query("UPDATE equipment SET operational_status=$2, operational_source='AUTOMATED', operational_at=now(), updated_at=now() WHERE equipment_id=$1",
              e.get("equipment_id"), st);
          n++;
        }
      }
      return n;
    });
  }
}
