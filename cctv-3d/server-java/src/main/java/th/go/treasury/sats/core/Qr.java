package th.go.treasury.sats.core;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import com.google.zxing.qrcode.encoder.Encoder;
import com.google.zxing.qrcode.encoder.QRCode;
import java.util.Map;

/** QR code เป็น SVG (แทน QRCode.toString(url, {type:'svg', margin:1, errorCorrectionLevel:'M'})) */
public final class Qr {
  private Qr() {}
  public static String svg(String text) {
    try {
      QRCode qr = Encoder.encode(text, ErrorCorrectionLevel.M, Map.of(EncodeHintType.CHARACTER_SET, "UTF-8"));
      var m = qr.getMatrix();
      int n = m.getWidth(), margin = 1, size = n + margin * 2;
      StringBuilder d = new StringBuilder();
      for (int y = 0; y < n; y++) {
        int x = 0;
        while (x < n) {
          if (m.get(x, y) == 1) {
            int start = x;
            while (x < n && m.get(x, y) == 1) x++;
            d.append('M').append(start + margin).append(' ').append(y + margin).append('h').append(x - start).append("v1h-").append(x - start).append('z');
          } else x++;
        }
      }
      return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 " + size + " " + size + "\" shape-rendering=\"crispEdges\">"
          + "<path fill=\"#ffffff\" d=\"M0 0h" + size + "v" + size + "H0z\"/><path stroke=\"none\" fill=\"#000000\" d=\"" + d + "\"/></svg>\n";
    } catch (Exception e) { throw new RuntimeException(e); }
  }
  static { QRCodeWriter.class.getName(); BarcodeFormat.QR_CODE.name(); }
}
