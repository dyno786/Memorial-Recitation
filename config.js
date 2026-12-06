// Where the website lives and where its server (/api) is.
// On Cloudflare (or a custom domain later) everything is same-origin, so
// nothing here needs changing when the domain changes. The iPhone app and the
// old GitHub Pages copy have no server of their own, so they use API_ORIGIN.
var API_ORIGIN = "https://khatam.cchairnbeauty.workers.dev";
var onWeb = /^https?:$/.test(location.protocol);
var hasOwnApi = onWeb && !/github\.io$/.test(location.hostname);

window.APP_CONFIG = {
  apiBase: hasOwnApi ? "" : API_ORIGIN,
  siteUrl: onWeb ? location.origin + location.pathname.replace(/[^/]*$/, "") : API_ORIGIN + "/",
  superAdminEmail: "mohammedadris198@gmail.com"
};
