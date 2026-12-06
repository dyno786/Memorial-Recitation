// Public website address used for share links, QR codes and emails.
// On the website it is whichever address the page was opened from
// (Cloudflare, GitHub Pages, or a custom domain later), so nothing here
// needs changing when the domain changes. Inside the iPhone app the page has
// no web address, so it falls back to PUBLIC_SITE.
var PUBLIC_SITE = "https://dyno786.github.io/Memorial-Recitation/";
var onWeb = /^https?:$/.test(location.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);

window.APP_CONFIG = {
  supabaseUrl: "https://qbddjirbspxxgtowogna.supabase.co",
  supabasePublishableKey: "sb_publishable_KrLi7d-CpmxSPZVl3ta9Dg_3QxIiA5h",
  siteUrl: onWeb ? location.origin + location.pathname.replace(/[^/]*$/, "") : PUBLIC_SITE,
  superAdminEmail: "mohammedadris198@gmail.com"
};
