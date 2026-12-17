// โหมดสว่าง / มืด และขนาดตัวอักษร: โหลดก่อนหน้าเว็บแสดงผลเพื่อไม่ให้หน้าจอกะพริบ
// จำค่าที่เลือกไว้ในเบราว์เซอร์นี้เท่านั้น (ไม่ได้เก็บที่เซิร์ฟเวอร์)
(function () {
  var root = document.documentElement;
  var KEY = 'eap.theme', FS = 'eap.fontsize', IPK = 'eap.ip';
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function write(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* โหมดส่วนตัว */ } }
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function systemTheme() { return media && media.matches ? 'light' : 'dark'; }
  // IP address ซ่อนไว้เป็นค่าเริ่มต้น (กันการถ่ายภาพหน้าจอ/มองข้ามไหล่) กดปุ่ม IP เพื่อแสดงชั่วคราวในเบราว์เซอร์นี้
  var ipShown = read(IPK) === 'show';
  function applyIp() {
    root.setAttribute('data-ip', ipShown ? 'show' : 'hide');
    document.querySelectorAll('[data-ip-toggle]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(ipShown));
      b.title = ipShown ? 'กำลังแสดง IP address — กดเพื่อซ่อน' : 'IP address ถูกซ่อน — กดเพื่อแสดง';
    });
  }
  applyIp();
  function apply(theme, fs) {
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-fs', fs);
    applyIp();
    document.querySelectorAll('[data-theme-set]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-theme-set') === theme)); });
    document.querySelectorAll('[data-fs-set]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-fs-set') === fs)); });
    window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: theme, fs: fs } }));
  }
  var theme = read(KEY) || systemTheme();
  var fs = read(FS) || 'm';
  apply(theme, fs);
  if (media && media.addEventListener) media.addEventListener('change', function () { if (!read(KEY)) { theme = systemTheme(); apply(theme, fs); } });

  window.appTheme = {
    get: function () { return theme; },
    set: function (t) { theme = t; write(KEY, t); apply(theme, fs); },
    setFontSize: function (f) { fs = f; write(FS, f); apply(theme, fs); },
  };
  window.appIp = {
    hidden: function () { return !ipShown; },
    toggle: function () { ipShown = !ipShown; write(IPK, ipShown ? 'show' : 'hide'); applyIp(); window.dispatchEvent(new CustomEvent('ipchange')); },
  };
  // ปุ่ม "Aa" เปิดเมนูการแสดงผล (ธีม / ขนาดตัวอักษร) แทนปุ่มไอคอน 5 ปุ่มที่เดาความหมายยาก
  // ปุ่ม IP แยกไว้ เพราะเป็นสถานะที่ต้องเห็นตลอด (ซ่อน/แสดง IP address)
  function bar(withIp) {
    var el = document.createElement('span');
    el.className = 'themebar';
    el.innerHTML = '<button type="button" class="dispbtn" aria-haspopup="true" aria-expanded="false" title="ปรับการแสดงผล: โหมดสว่าง/มืด และขนาดตัวอักษร">Aa</button>'
      + '<div class="disppop" role="group" aria-label="การแสดงผล" hidden>'
      + '<div class="dp-h">การแสดงผล</div>'
      + '<div class="dp-row"><span class="dp-l">ธีม</span><button type="button" data-theme-set="light">☀ สว่าง</button><button type="button" data-theme-set="dark">☾ มืด</button></div>'
      + '<div class="dp-row"><span class="dp-l">ตัวอักษร</span><button type="button" data-fs-set="m">ปกติ</button><button type="button" data-fs-set="l">ใหญ่</button><button type="button" data-fs-set="xl">ใหญ่มาก</button></div>'
      + '<div class="dp-n">จำค่าไว้ในเบราว์เซอร์นี้</div></div>'
      + (withIp ? '<button type="button" data-ip-toggle class="iptoggle" aria-label="แสดง/ซ่อน IP address">IP</button>' : '');
    return el;
  }
  function closePops(except) {
    document.querySelectorAll('.disppop').forEach(function (p) {
      if (p === except) return;
      p.hidden = true;
      var b = p.parentNode.querySelector('.dispbtn');
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.topbar .actions').forEach(function (a) { a.insertBefore(bar(true), a.firstChild); });
    var card = document.querySelector('.login-card');
    if (card) card.insertBefore(bar(false), card.firstChild);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePops(); });
    document.addEventListener('click', function (e) {
      var d = e.target.closest && e.target.closest('.dispbtn');
      if (d) {
        var pop = d.parentNode.querySelector('.disppop');
        var open = pop.hidden;
        closePops(pop);
        pop.hidden = !open;
        d.setAttribute('aria-expanded', String(open));
        return;
      }
      if (!(e.target.closest && e.target.closest('.disppop'))) closePops();
      if (e.target.closest && e.target.closest('[data-ip-toggle]')) { window.appIp.toggle(); return; }
      var t = e.target.closest && e.target.closest('[data-theme-set],[data-fs-set]');
      if (!t) return;
      if (t.hasAttribute('data-theme-set')) window.appTheme.set(t.getAttribute('data-theme-set'));
      else window.appTheme.setFontSize(t.getAttribute('data-fs-set'));
    });
    apply(theme, fs);
  });
})();
