// Khatam app layer: registers the service worker and shows an
// "Install Khatam" prompt (Android/desktop button, iPhone instructions).
(function () {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  var isNativeShell = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  if (standalone || isNativeShell) {
    document.documentElement.classList.add("is-app");
    return;
  }

  var KEY = "khatam_install_dismissed";
  function dismissed() {
    try { var t = +localStorage.getItem(KEY); return t && Date.now() - t < 14 * 864e5; } catch (e) { return false; }
  }
  function dismiss() { try { localStorage.setItem(KEY, String(Date.now())); } catch (e) {} }

  var ua = navigator.userAgent;
  var isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var deferred = null;

  function banner(html, onInstall) {
    if (dismissed() || document.getElementById("khInstall")) return;
    var css = document.createElement("style");
    css.textContent =
      "#khInstall{position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:900;" +
      "max-width:460px;margin:0 auto;background:#10241d;border:1px solid rgba(202,168,92,.35);border-radius:18px;" +
      "padding:14px 14px 14px 16px;display:flex;gap:12px;align-items:center;color:#f5f5f0;font:14px/1.45 system-ui,sans-serif;" +
      "box-shadow:0 12px 40px rgba(0,0,0,.45)}" +
      "#khInstall img{width:44px;height:44px;border-radius:11px;flex-shrink:0}" +
      "#khInstall .t{flex:1}#khInstall b{color:#caa85c}" +
      "#khInstall button{border:none;border-radius:10px;padding:9px 14px;font-weight:700;cursor:pointer;font:inherit}" +
      "#khInstall .go{background:#caa85c;color:#111;font-weight:700}" +
      "#khInstall .x{background:none;color:#8fa89c;padding:6px 8px;font-size:18px}" +
      "@media(min-width:769px){#khInstall{bottom:20px}}";
    document.head.appendChild(css);
    var el = document.createElement("div");
    el.id = "khInstall";
    el.innerHTML = '<img src="icons/icon-192.png" alt="">' +
      '<div class="t">' + html + "</div>" +
      (onInstall ? '<button class="go">Install</button>' : "") +
      '<button class="x" aria-label="Close">✕</button>';
    document.body.appendChild(el);
    el.querySelector(".x").onclick = function () { dismiss(); el.remove(); };
    if (onInstall) el.querySelector(".go").onclick = function () { onInstall(); el.remove(); };
  }

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    setTimeout(function () {
      banner("<b>Install Khatam</b><br>Open it like an app, straight from your home screen.", function () {
        deferred.prompt();
        deferred.userChoice.finally(function () { deferred = null; });
      });
    }, 2500);
  });

  if (isIOS && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua)) {
    window.addEventListener("load", function () {
      setTimeout(function () {
        banner('<b>Add Khatam to your iPhone</b><br>Tap <b>Share</b> <span style="font-size:16px">⎋</span> then <b>Add to Home Screen</b>.');
      }, 3000);
    });
  }
})();
