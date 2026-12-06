// Khatam data client. Replaces the Supabase library: every read and write now
// goes to Khatam's own Cloudflare server (/api), which checks who is asking and
// what they're allowed to do. It understands the same commands the pages
// already used (client.from("table").select()...), so pages barely change.
(function () {
  var cfg = window.APP_CONFIG || {};
  var API = (cfg.apiBase || "").replace(/\/$/, "");
  var LS_SESSION = "khatam_session", LS_DEVICE = "khatam_device";

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }

  // A random id for this phone/browser, so each person's counts stay their own
  function deviceId() {
    var d = lsGet(LS_DEVICE);
    if (!d || !/^[A-Za-z0-9_-]{16,64}$/.test(d)) {
      var a = new Uint8Array(18); (window.crypto || window.msCrypto).getRandomValues(a);
      d = btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      lsSet(LS_DEVICE, d);
    }
    return d;
  }
  function getSession() {
    try {
      var s = JSON.parse(lsGet(LS_SESSION) || "null");
      if (s && s.access_token && (!s.expires_at || s.expires_at * 1000 > Date.now())) return s;
    } catch (e) {}
    return null;
  }
  var listeners = [];
  function setSession(s, event) {
    lsSet(LS_SESSION, s ? JSON.stringify(s) : null);
    listeners.forEach(function (cb) { try { cb(event, s); } catch (e) {} });
  }

  function request(path, body, opts) {
    opts = opts || {};
    var headers = { "X-Khatam-Device": deviceId() };
    var s = getSession();
    if (s) headers["Authorization"] = "Bearer " + s.access_token;
    var init = { method: "POST", headers: headers };
    if (opts.raw) { init.body = body; headers["Content-Type"] = opts.contentType || "application/octet-stream"; }
    else { init.body = JSON.stringify(body || {}); headers["Content-Type"] = "application/json"; }
    return fetch(API + path, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) return { data: null, error: { message: (j.error && j.error.message) || "Request failed (" + r.status + ")", status: r.status } };
        return { data: j.data !== undefined ? j.data : j, count: j.count !== undefined ? j.count : null, error: null, raw: j };
      });
    }).catch(function () {
      return { data: null, error: { message: navigator.onLine === false ? "You're offline. Please reconnect and try again." : "Couldn't reach Khatam. Please try again." } };
    });
  }

  // ── table queries ─────────────────────────────────────────
  function Query(table) {
    this.q = { table: table, action: "select", columns: "*", filters: [], order: [] };
    this._single = null;
  }
  var Q = Query.prototype;
  Q.select = function (cols, o) {
    if (this.q.action === "select") { this.q.columns = cols || "*"; if (o && o.count) this.q.count = o.count; if (o && o.head) this.q.head = true; }
    else this.q.returning = cols || "*";
    return this;
  };
  Q.insert = function (v) { this.q.action = "insert"; this.q.values = v; return this; };
  Q.upsert = function (v, o) { this.q.action = "upsert"; this.q.values = v; this.q.onConflict = o && o.onConflict; return this; };
  Q.update = function (v) { this.q.action = "update"; this.q.values = v; return this; };
  Q["delete"] = function () { this.q.action = "delete"; return this; };
  ["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is"].forEach(function (op) {
    Q[op] = function (col, val) { this.q.filters.push([op, col, val]); return this; };
  });
  Q["in"] = function (col, arr) { this.q.filters.push(["in", col, arr || []]); return this; };
  Q.or = function (s) { this.q.or = s; return this; };
  Q.order = function (col, o) { this.q.order.push([col, !(o && o.ascending === false)]); return this; };
  Q.limit = function (n) { this.q.limit = n; return this; };
  Q.range = function (a, b) { this.q.offset = a; this.q.limit = b - a + 1; return this; };
  Q.single = function () { this._single = "single"; return this; };
  Q.maybeSingle = function () { this._single = "maybe"; return this; };
  Q.then = function (res, rej) {
    var single = this._single;
    return request("/api/db", this.q).then(function (r) {
      if (!r.error && single) {
        var rows = Array.isArray(r.data) ? r.data : (r.data ? [r.data] : []);
        if (!rows.length && single === "single") return { data: null, error: { message: "Not found" }, count: r.count };
        return { data: rows[0] || null, error: null, count: r.count };
      }
      return { data: r.data, error: r.error, count: r.count };
    }).then(res, rej);
  };
  Q["catch"] = function (rej) { return this.then(null, rej); };

  // ── live updates (WebSocket to the memorial's room) ───────
  function Channel(name) { this.name = name; this.handlers = []; this.ws = null; this.closed = false; this.tries = 0; }
  Channel.prototype.on = function (type, filter, cb) {
    filter = filter || {};
    var m = /memorial_id=eq\.([A-Za-z0-9-]+)/.exec(filter.filter || "");
    if (m) this.memorial = m[1];
    this.handlers.push({ table: filter.table || "*", cb: cb });
    return this;
  };
  Channel.prototype.subscribe = function (statusCb) {
    var self = this;
    if (!self.memorial || !window.WebSocket) { if (statusCb) statusCb("CHANNEL_ERROR"); return self; }
    var base = API || location.origin;
    var url = base.replace(/^http/, "ws") + "/api/live?memorial=" + encodeURIComponent(self.memorial);
    function connect() {
      if (self.closed) return;
      try { self.ws = new WebSocket(url); } catch (e) { return retry(); }
      self.ws.onopen = function () { self.tries = 0; if (statusCb) statusCb("SUBSCRIBED"); };
      self.ws.onmessage = function (ev) {
        if (ev.data === "pong") return;
        var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        self.handlers.forEach(function (h) { if (h.table === "*" || h.table === msg.table) { try { h.cb({ table: msg.table, new: { memorial_id: msg.memorial_id } }); } catch (e) {} } });
      };
      self.ws.onclose = function () { retry(); };
      self.ws.onerror = function () { try { self.ws.close(); } catch (e) {} };
    }
    function retry() { if (self.closed) return; self.tries++; setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, self.tries))); }
    self.ping = setInterval(function () { if (self.ws && self.ws.readyState === 1) self.ws.send("ping"); }, 30000);
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible" && self.ws && self.ws.readyState > 1) connect(); });
    connect();
    return self;
  };
  Channel.prototype.unsubscribe = function () { this.closed = true; clearInterval(this.ping); if (this.ws) try { this.ws.close(); } catch (e) {} };

  // ── photo uploads ─────────────────────────────────────────
  var uploaded = {};
  function bucket() {
    return {
      upload: function (path, file) {
        return request("/api/upload", file, { raw: true, contentType: file.type }).then(function (r) {
          if (r.error) return { data: null, error: r.error };
          uploaded[path] = r.data.path;
          return { data: { path: r.data.path, url: r.data.url }, error: null };
        });
      },
      getPublicUrl: function (path) {
        var key = uploaded[path] || path;
        return { data: { publicUrl: (API || location.origin) + "/api/img/" + key } };
      }
    };
  }

  var noPasswords = function () { return Promise.resolve({ data: {}, error: { message: "Khatam now signs in with a code sent to your email." } }); };

  var client = {
    from: function (t) { return new Query(t); },
    rpc: function (name, args) { return request("/api/rpc/" + name, args || {}); },
    channel: function (name) { return new Channel(name); },
    removeChannel: function (ch) { if (ch && ch.unsubscribe) ch.unsubscribe(); return Promise.resolve(); },
    storage: { from: function () { return bucket(); } },
    deviceId: deviceId,
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: getSession() }, error: null }); },
      getUser: function () {
        if (!getSession()) return Promise.resolve({ data: { user: null }, error: null });
        return request("/api/auth/user").then(function (r) {
          if (!r.error && !r.raw.user) setSession(null, "SIGNED_OUT");
          return { data: { user: r.raw ? r.raw.user : null, profile: r.raw ? r.raw.profile : null, isAdmin: !!(r.raw && r.raw.is_admin) }, error: r.error };
        });
      },
      // Step 1: email a 6-digit code (options.data creates the account on first sign-in)
      signInWithOtp: function (o) {
        return request("/api/auth/otp", { email: o.email, data: o.options && o.options.data }).then(function (r) {
          return { data: r.raw || {}, error: r.error };
        });
      },
      // Step 2: check the code and sign in
      verifyOtp: function (o) {
        return request("/api/auth/verify", { email: o.email, token: o.token }).then(function (r) {
          if (r.error) return { data: { session: null, user: null }, error: r.error };
          setSession(r.raw.session, "SIGNED_IN");
          return { data: { session: r.raw.session, user: r.raw.session.user }, error: null };
        });
      },
      signOut: function () {
        var p = getSession() ? request("/api/auth/logout") : Promise.resolve();
        return p.then(function () { setSession(null, "SIGNED_OUT"); return { error: null }; });
      },
      onAuthStateChange: function (cb) {
        listeners.push(cb);
        setTimeout(function () { cb("INITIAL_SESSION", getSession()); }, 0);
        return { data: { subscription: { unsubscribe: function () { listeners = listeners.filter(function (x) { return x !== cb; }); } } } };
      },
      signInWithPassword: noPasswords, signUp: noPasswords, resetPasswordForEmail: noPasswords, updateUser: noPasswords
    }
  };

  // Keep the old entry point so existing pages work unchanged
  window.supabase = { createClient: function () { return client; } };
  window.khatamDB = client;
})();
