// โหมดสว่าง / มืด และขนาดตัวอักษร: โหลดก่อนหน้าเว็บแสดงผลเพื่อไม่ให้หน้าจอกะพริบ
// จำค่าที่เลือกไว้ในเบราว์เซอร์นี้เท่านั้น (ไม่ได้เก็บที่เซิร์ฟเวอร์)
(function () {
  var root = document.documentElement;
  var KEY = 'eap.theme', FS = 'eap.fontsize';
  function read(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function write(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* โหมดส่วนตัว */ } }
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function systemTheme() { return media && media.matches ? 'light' : 'dark'; }
  function apply(theme, fs) {
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-fs', fs);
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
  function bar() {
    var el = document.createElement('span');
    el.className = 'themebar';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'การแสดงผล');
    el.innerHTML = '<button type="button" data-theme-set="light" title="โหมดสว่าง" aria-label="โหมดสว่าง">☀</button>'
      + '<button type="button" data-theme-set="dark" title="โหมดมืด" aria-label="โหมดมืด">☾</button>'
      + '<button type="button" data-fs-set="m" title="ตัวอักษรปกติ">ก</button>'
      + '<button type="button" data-fs-set="l" title="ตัวอักษรใหญ่">ก+</button>'
      + '<button type="button" data-fs-set="xl" title="ตัวอักษรใหญ่มาก">ก++</button>';
    return el;
  }
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.topbar .actions').forEach(function (a) { a.insertBefore(bar(), a.firstChild); });
    var card = document.querySelector('.login-card');
    if (card) card.insertBefore(bar(), card.firstChild);
    document.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('[data-theme-set],[data-fs-set]');
      if (!t) return;
      if (t.hasAttribute('data-theme-set')) window.appTheme.set(t.getAttribute('data-theme-set'));
      else window.appTheme.setFontSize(t.getAttribute('data-fs-set'));
    });
    apply(theme, fs);
  });
})();
