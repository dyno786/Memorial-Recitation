// Khatam server on Cloudflare: serves the website and the /api the pages use.
import { DurableObject } from "cloudflare:workers";
import { TABLES, RECITATION_NAMES, Denied, Invalid, canManageMemorial, ownsParticipant } from "./tables.js";

const HOLD_MS = 60 * 1000;                 // Juz hold while the reader confirms
const SESSION_DAYS = 90;
const CODE_MINUTES = 10;
const IDENT = /^[a-z_][a-z0-9_]*$/;
const nowIso = () => new Date().toISOString();

// ── helpers ─────────────────────────────────────────────────────
function cors(req, env) {
  const origin = req.headers.get("Origin") || "";
  const allowed = ["capacitor://localhost", "ionic://localhost", "https://localhost", "http://localhost"]
    .concat((env.EXTRA_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean));
  const self = new URL(req.url).origin;
  const ok = origin && (origin === self || allowed.includes(origin));
  return ok ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Khatam-Device",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  } : {};
}
const json = (data, status, extra) => new Response(JSON.stringify(data), {
  status: status || 200,
  headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, extra || {})
});
const fail = (err) => {
  const status = err.status || 500;
  if (status === 500) console.error(err && err.stack || err);
  return json({ error: { message: status === 500 ? "Something went wrong. Please try again." : err.message } }, status);
};

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomToken(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes || 32));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function sixDigits() {
  const a = crypto.getRandomValues(new Uint32Array(1))[0];
  return String(a % 1000000).padStart(6, "0");
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function rateLimit(env, key, max, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    "INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) " +
    "ON CONFLICT(key) DO UPDATE SET count = CASE WHEN rate_limits.window_start <= ?2 - ?3 THEN 1 ELSE rate_limits.count + 1 END, " +
    "window_start = CASE WHEN rate_limits.window_start <= ?2 - ?3 THEN ?2 ELSE rate_limits.window_start END RETURNING count"
  ).bind(key, now, windowSec).first();
  if (row && row.count > max) { const e = new Error("Too many requests. Please wait a little and try again."); e.status = 429; throw e; }
}

// ── who is asking ───────────────────────────────────────────────
async function getContext(req, env) {
  const ctx = { db: env.DB, env, user: null, isAdmin: false, ip: req.headers.get("CF-Connecting-IP") || "local" };
  const dev = req.headers.get("X-Khatam-Device") || "";
  ctx.device = /^[A-Za-z0-9_-]{16,64}$/.test(dev) ? dev : null;
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (token && token.length > 20) {
    const s = await env.DB.prepare("SELECT p.* FROM sessions s JOIN profiles p ON p.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
      .bind(await sha256(token), Date.now()).first();
    if (s) {
      ctx.user = s; ctx.token = token;
      ctx.isAdmin = s.account_type === "admin" || (!!env.SUPER_ADMIN_EMAIL && s.email === String(env.SUPER_ADMIN_EMAIL).toLowerCase());
    }
  }
  return ctx;
}

function publicUser(p) {
  return p ? { id: p.id, email: p.email, user_metadata: { full_name: p.full_name || "" }, account_type: p.account_type } : null;
}

// ── sign in with an email code ──────────────────────────────────
async function sendEmail(env, to, subject, html, text) {
  if (env.EMAIL && env.EMAIL_FROM && env.EMAIL_PROVIDER === "cloudflare") {
    await env.EMAIL.send({ from: env.EMAIL_FROM, to, subject, html, text });
    return;
  }
  if (!env.RESEND_API_KEY) { const e = new Error("Email sending isn't set up yet. Please contact the Khatam team."); e.status = 503; throw e; }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM || "Khatam <onboarding@resend.dev>", to: [to], subject, html, text })
  });
  if (!r.ok) {
    console.error("Resend error", r.status, await r.text());
    const e = new Error("We couldn't send the email. Please check the address and try again."); e.status = 502; throw e;
  }
}

async function authOtp(req, env, ctx) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw new Invalid("Please enter a valid email address");
  await rateLimit(env, "otp-ip:" + ctx.ip, 20, 3600);
  await rateLimit(env, "otp-email:" + email, 5, 3600);
  const existing = await env.DB.prepare("SELECT created_at FROM login_codes WHERE email = ?").bind(email).first();
  if (existing && Date.now() - existing.created_at < 45 * 1000) throw Object.assign(new Error("A code was just sent. Please wait a minute before asking again."), { status: 429 });

  let signup = null;
  if (body.data && typeof body.data === "object") {
    const d = body.data;
    signup = JSON.stringify({
      full_name: String(d.full_name || "").slice(0, 80), phone: String(d.phone || "").slice(0, 30), city: String(d.city || "").slice(0, 60),
      mosque_attended: String(d.mosque_attended || "").slice(0, 100), mosque_name: String(d.mosque_name || "").slice(0, 120),
      account_type: d.account_type === "mosque" ? "mosque" : "public", marketing_opt_in: !!d.marketing_opt_in, discounts_opt_in: !!d.discounts_opt_in
    });
  }
  const code = sixDigits(), salt = randomToken(12);
  await env.DB.prepare("INSERT INTO login_codes (email, code_hash, salt, expires_at, attempts, signup_data, created_at) VALUES (?, ?, ?, ?, 0, ?, ?) " +
    "ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, salt = excluded.salt, expires_at = excluded.expires_at, attempts = 0, " +
    "signup_data = COALESCE(excluded.signup_data, login_codes.signup_data), created_at = excluded.created_at")
    .bind(email, await sha256(salt + code), salt, Date.now() + CODE_MINUTES * 60 * 1000, signup, Date.now()).run();

  if (env.DEV_SHOW_CODES === "1") return json({ ok: true, dev_code: code });   // local testing only
  const html = `<div style="font-family:system-ui,sans-serif;max-width:440px;margin:auto;padding:24px;color:#1b2a24">
    <p style="color:#9a7b35;font-weight:600;margin:0 0 4px">Khatam</p>
    <h2 style="margin:0 0 16px">Your sign-in code</h2>
    <p style="font-size:34px;letter-spacing:8px;font-weight:700;margin:0 0 16px">${code}</p>
    <p>Enter this code in Khatam to sign in. It expires in ${CODE_MINUTES} minutes.</p>
    <p style="color:#6b7a73;font-size:13px">If you didn't ask for this, you can ignore this email.</p></div>`;
  await sendEmail(env, email, "Your Khatam code: " + code, html, "Your Khatam sign-in code is " + code + ". It expires in " + CODE_MINUTES + " minutes.");
  return json({ ok: true });
}

async function authVerify(req, env, ctx) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email || "").trim().toLowerCase();
  const code = String(body.token || body.code || "").replace(/\D/g, "");
  await rateLimit(env, "verify-ip:" + ctx.ip, 40, 3600);
  const row = await env.DB.prepare("SELECT * FROM login_codes WHERE email = ?").bind(email).first();
  const bad = () => { throw new Invalid("That code isn't right or has expired. Please request a new one."); };
  if (!row || row.expires_at < Date.now() || row.attempts >= 5) { if (row) await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run(); bad(); }
  if (!safeEqual(await sha256(row.salt + code), row.code_hash)) {
    await env.DB.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?").bind(email).run();
    bad();
  }
  await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();

  let user = await env.DB.prepare("SELECT * FROM profiles WHERE email = ?").bind(email).first();
  if (!user) {
    const d = row.signup_data ? JSON.parse(row.signup_data) : {};
    const id = crypto.randomUUID();
    const isMosque = d.account_type === "mosque";
    await env.DB.prepare("INSERT INTO profiles (id, email, full_name, phone, city, mosque_attended, mosque_name, account_type, mosque_status, marketing_opt_in, discounts_opt_in) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, email, d.full_name || email.split("@")[0], d.phone || null, d.city || null, d.mosque_attended || null, isMosque ? (d.mosque_name || null) : null,
        isMosque ? "mosque" : "public", isMosque ? "pending" : null, d.marketing_opt_in ? 1 : 0, d.discounts_opt_in ? 1 : 0).run();
    if (isMosque) {
      await env.DB.prepare("INSERT INTO mosque_applications (id, user_id, mosque_name, mosque_city, contact_name, contact_email, contact_phone, status) VALUES (?,?,?,?,?,?,?, 'pending')")
        .bind(crypto.randomUUID(), id, d.mosque_name || "Unnamed mosque", d.city || null, d.full_name || email, email, d.phone || null).run();
    }
    user = await env.DB.prepare("SELECT * FROM profiles WHERE id = ?").bind(id).first();
  }
  // Family head: memorials that named this email become theirs to manage
  await env.DB.prepare("UPDATE memorials SET family_head_user_id = ? WHERE lower(family_head_email) = ? AND family_head_user_id IS NULL").bind(user.id, email).run();
  await env.DB.prepare("INSERT OR IGNORE INTO memorial_access (id, memorial_id, user_id, access_level) SELECT lower(hex(randomblob(16))), id, ?, 'family_head' FROM memorials WHERE family_head_user_id = ?")
    .bind(user.id, user.id).run();

  const token = randomToken(32);
  const expires = Date.now() + SESSION_DAYS * 864e5;
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), user.id, Date.now(), expires).run();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
  return json({ session: { access_token: token, expires_at: Math.floor(expires / 1000), user: publicUser(user) } });
}

// ── data gateway (replaces direct database access) ──────────────
function checkCol(t, c) { if (!IDENT.test(c) || !t.cols.includes(c)) throw new Invalid("Unknown column: " + c); return c; }

function buildWhere(t, filters, orStr, ctx, extra) {
  const parts = [], params = [];
  for (const f of filters || []) {
    const [op, col, val] = f;
    const c = checkCol(t, col);
    const v = (x) => (typeof x === "boolean" ? (x ? 1 : 0) : x);
    if (op === "eq") { if (val === null) parts.push(c + " IS NULL"); else { parts.push(c + " = ?"); params.push(v(val)); } }
    else if (op === "neq") { parts.push(c + " IS NOT ?"); params.push(v(val)); }
    else if (["gt", "gte", "lt", "lte"].includes(op)) { parts.push(c + ({ gt: " > ?", gte: " >= ?", lt: " < ?", lte: " <= ?" })[op]); params.push(v(val)); }
    else if (op === "like" || op === "ilike") { parts.push(c + " LIKE ?"); params.push(String(val)); }
    else if (op === "is") { parts.push(c + (val === null ? " IS NULL" : " IS ?")); if (val !== null) params.push(v(val)); }
    else if (op === "in") {
      const arr = Array.isArray(val) ? val.slice(0, 500) : [];
      if (!arr.length) parts.push("0"); else { parts.push(c + " IN (" + arr.map(() => "?").join(",") + ")"); params.push(...arr.map(v)); }
    } else throw new Invalid("Unsupported filter: " + op);
  }
  if (orStr) {
    const ors = [];
    for (const piece of String(orStr).split(",").slice(0, 10)) {
      const m = piece.match(/^([a-z_]+)\.(eq|ilike|like)\.(.*)$/);
      if (!m) throw new Invalid("Unsupported search");
      ors.push(checkCol(t, m[1]) + (m[2] === "eq" ? " = ?" : " LIKE ?")); params.push(m[3]);
    }
    if (ors.length) parts.push("(" + ors.join(" OR ") + ")");
  }
  if (extra) { parts.push("(" + extra.where + ")"); params.push(...extra.params); }
  return { sql: parts.length ? " WHERE " + parts.join(" AND ") : "", params };
}

async function shapeRows(name, t, rows, ctx) {
  for (const r of rows) {
    for (const k of t.bool || []) if (k in r) r[k] = !!r[k];
    for (const k of t.json || []) if (k in r && typeof r[k] === "string") { try { r[k] = JSON.parse(r[k]); } catch (e) {} }
    if (t.hide) for (const k of await t.hide(ctx, r)) delete r[k];
  }
  return rows;
}

function parseSelect(sel) {
  sel = String(sel || "*").replace(/\s+/g, "");
  const embeds = [];
  sel = sel.replace(/([a-z_]+)\(([^()]*)\)/g, (_, rel, cols) => { embeds.push({ rel, cols: cols ? cols.split(",") : ["*"] }); return ""; });
  const cols = sel.split(",").filter(Boolean);
  return { cols: cols.length ? cols : ["*"], embeds };
}

async function dbSelect(name, t, q, ctx) {
  const { cols, embeds } = parseSelect(q.columns);
  const extra = t.readWhere ? t.readWhere(ctx) : null;
  const where = buildWhere(t, q.filters, q.or, ctx, extra);
  let count = null;
  if (q.count) count = (await ctx.db.prepare("SELECT COUNT(*) AS n FROM " + name + where.sql).bind(...where.params).first()).n;
  if (q.head) return { data: null, count };

  // Always fetch whole rows so per-row privacy rules can run, then trim to the columns asked for
  let sql = "SELECT * FROM " + name + where.sql;
  const order = (q.order || []).slice(0, 3).map(([c, asc]) => checkCol(t, c) + (asc === false ? " DESC" : " ASC"));
  if (order.length) sql += " ORDER BY " + order.join(", ");
  const limit = Math.max(1, Math.min(parseInt(q.limit, 10) || 5000, 5000));
  sql += " LIMIT " + limit;
  if (q.offset) sql += " OFFSET " + Math.max(0, parseInt(q.offset, 10) || 0);
  let rows = (await ctx.db.prepare(sql).bind(...where.params).all()).results || [];
  rows = await shapeRows(name, t, rows, ctx);

  for (const e of embeds) {
    const rel = t.relations && t.relations[e.rel];
    if (!rel) throw new Invalid("Unknown relation: " + e.rel);
    const rt = TABLES[rel.table];
    const keys = [...new Set(rows.map((r) => r[rel.local]).filter(Boolean))];
    let related = [];
    if (keys.length) {
      const rextra = rt.readWhere ? rt.readWhere(ctx) : null;
      const w = buildWhere(rt, [["in", rel.foreign, keys]], null, ctx, rextra);
      related = await shapeRows(rel.table, rt, (await ctx.db.prepare("SELECT * FROM " + rel.table + w.sql).bind(...w.params).all()).results || [], ctx);
    }
    const byKey = new Map(related.map((r) => [r[rel.foreign], r]));
    for (const r of rows) {
      const hit = byKey.get(r[rel.local]);
      r[e.rel] = hit ? (e.cols[0] === "*" ? hit : Object.fromEntries(e.cols.filter((c) => c in hit).map((c) => [c, hit[c]]))) : null;
    }
  }
  if (cols[0] !== "*") {
    cols.forEach((c) => checkCol(t, c));
    const keep = new Set(cols.concat(embeds.map((e) => e.rel)));
    rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))));
  }
  return { data: rows, count };
}

async function notifyLive(env, ctxExec, memorialId, table) {
  if (!memorialId || !env.LIVE) return;
  try {
    const stub = env.LIVE.get(env.LIVE.idFromName(memorialId));
    ctxExec.waitUntil(stub.broadcast(JSON.stringify({ table, memorial_id: memorialId, at: Date.now() })).catch(() => {}));
  } catch (e) {}
}

async function memorialFor(t, row, ctx) { return t.memorialOf ? await t.memorialOf(row, ctx) : null; }

async function dbInsert(name, t, q, ctx, env, exec, upsert) {
  const list = Array.isArray(q.values) ? q.values : [q.values];
  if (!list.length || list.length > 200) throw new Invalid("Nothing to save");
  if (t.rateLimit) {
    const who = t.rateLimit.per === "device" ? (ctx.device || ctx.ip) : ctx.ip;
    await rateLimit(env, "w:" + name + ":" + who, t.rateLimit.max, t.rateLimit.windowSec);
  }
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") throw new Invalid("Bad data");
    const row = await t.insert(ctx, raw);
    row.id = row.id || crypto.randomUUID();
    const keys = Object.keys(row).filter((k) => row[k] !== undefined);
    keys.forEach((k) => checkCol(t, k));
    let sql = "INSERT INTO " + name + " (" + keys.join(",") + ") VALUES (" + keys.map(() => "?").join(",") + ")";
    if (upsert) {
      if (!t.upsertKeys) throw new Denied("Not supported");
      const upd = t.updatable(ctx).filter((k) => keys.includes(k));
      sql += " ON CONFLICT(" + t.upsertKeys.join(",") + ") DO " + (upd.length ? "UPDATE SET " + upd.map((k) => k + " = excluded." + k).join(", ") : "NOTHING");
    }
    sql += " RETURNING *";
    let saved;
    try { saved = await ctx.db.prepare(sql).bind(...keys.map((k) => row[k])).first(); }
    catch (e) {
      if (/UNIQUE/i.test(String(e.message))) throw new Invalid(name === "memorials" ? "A memorial with that web address already exists" : "This already exists");
      throw e;
    }
    if (saved) out.push(saved);
  }
  const shaped = await shapeRows(name, t, out, ctx);
  for (const r of out) notifyLive(env, exec, await memorialFor(t, r, ctx), name);
  return { data: shaped };
}

async function matchingRows(name, t, q, ctx) {
  if (!(q.filters && q.filters.length)) throw new Invalid("Say which rows to change");
  const where = buildWhere(t, q.filters, null, ctx, null);
  return (await ctx.db.prepare("SELECT * FROM " + name + where.sql + " LIMIT 1000").bind(...where.params).all()).results || [];
}

async function dbUpdate(name, t, q, ctx, env, exec) {
  const vals = q.values || {};
  const allowed = t.updatable(ctx);
  const keys = Object.keys(vals).filter((k) => allowed.includes(k));
  if (!keys.length) throw new Denied("Those details can't be changed here");
  const set = {};
  for (const k of keys) set[k] = typeof vals[k] === "boolean" ? (vals[k] ? 1 : 0) : (vals[k] && typeof vals[k] === "object" ? JSON.stringify(vals[k]) : vals[k]);
  const rows = await matchingRows(name, t, q, ctx);
  const changed = [];
  for (const r of rows) {
    if (!(await t.canChange(ctx, r))) continue;
    if (t.validateUpdate) t.validateUpdate(set, r);
    const s = await ctx.db.prepare("UPDATE " + name + " SET " + keys.map((k) => k + " = ?").join(", ") + " WHERE id = ? RETURNING *")
      .bind(...keys.map((k) => set[k]), r.id).first();
    if (s) changed.push(s);
  }
  if (rows.length && !changed.length) throw new Denied("You don't have permission to change this");
  for (const r of changed) notifyLive(env, exec, await memorialFor(t, r, ctx), name);
  return { data: await shapeRows(name, t, changed, ctx) };
}

async function dbDelete(name, t, q, ctx, env, exec) {
  if (!t.deletable) throw new Denied("Not allowed");
  const rows = await matchingRows(name, t, q, ctx);
  let n = 0;
  for (const r of rows) {
    if (!(await t.canChange(ctx, r))) continue;
    const mid = await memorialFor(t, r, ctx);
    await ctx.db.prepare("DELETE FROM " + name + " WHERE id = ?").bind(r.id).run();
    n++;
    if (name !== "memorials") notifyLive(env, exec, mid, name);
  }
  if (rows.length && !n) throw new Denied("You don't have permission to delete this");
  return { data: null, count: n };
}

async function handleDb(req, env, ctx, exec) {
  const q = await req.json().catch(() => null);
  if (!q || !TABLES[q.table]) throw new Invalid("Unknown table");
  const t = TABLES[q.table];
  if (q.action === "select") return dbSelect(q.table, t, q, ctx);
  if (q.action === "insert") return dbInsert(q.table, t, q, ctx, env, exec, false);
  if (q.action === "upsert") return dbInsert(q.table, t, q, ctx, env, exec, true);
  if (q.action === "update") return dbUpdate(q.table, t, q, ctx, env, exec);
  if (q.action === "delete") return dbDelete(q.table, t, q, ctx, env, exec);
  throw new Invalid("Unknown action");
}

// ── special actions ─────────────────────────────────────────────
async function myParticipant(ctx, participantId) {
  const p = await ctx.db.prepare("SELECT * FROM participants WHERE id = ?").bind(participantId || "").first();
  if (!p || !ownsParticipant(ctx, p)) throw new Denied("Please save your details on this memorial first");
  return p;
}
async function campaignMemorial(ctx, campaignId) {
  const c = await ctx.db.prepare("SELECT * FROM khatam_campaigns WHERE id = ?").bind(campaignId || "").first();
  if (!c) throw new Invalid("Khatam not found");
  return c;
}
async function claimWithName(ctx, id) {
  const c = await ctx.db.prepare("SELECT k.*, p.name AS participant_name FROM khatam_claims k LEFT JOIN participants p ON p.id = k.participant_id WHERE k.id = ?").bind(id).first();
  return c;
}

const RPC = {
  // Join a memorial as a reader. Each phone (or signed-in account) is its own
  // reader, so two people called "Ahmed" are never merged.
  async participant_join(a, ctx) {
    const mid = a.memorial_id;
    const m = await ctx.db.prepare("SELECT id FROM memorials WHERE id = ?").bind(mid || "").first();
    if (!m) throw new Invalid("Memorial not found");
    const name = String(a.name || "").trim().slice(0, 60);
    if (!name) throw new Invalid("Please enter your name");
    if (!ctx.device && !ctx.user) throw new Invalid("Missing device");
    let p = null;
    if (ctx.user) p = await ctx.db.prepare("SELECT * FROM participants WHERE memorial_id = ? AND user_id = ? ORDER BY created_at LIMIT 1").bind(mid, ctx.user.id).first();
    if (!p && ctx.device) p = await ctx.db.prepare("SELECT * FROM participants WHERE memorial_id = ? AND device_id = ? ORDER BY created_at LIMIT 1").bind(mid, ctx.device).first();
    const f = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
    if (p) {
      p = await ctx.db.prepare("UPDATE participants SET name = ?, uk_city = COALESCE(?, uk_city), pak_city = COALESCE(?, pak_city), relation = COALESCE(?, relation), " +
        "user_id = COALESCE(user_id, ?), device_id = COALESCE(device_id, ?) WHERE id = ? RETURNING *")
        .bind(name, f(a.uk_city, 60), f(a.pak_city, 60), f(a.relation, 40), ctx.user ? ctx.user.id : null, ctx.device, p.id).first();
    } else {
      p = await ctx.db.prepare("INSERT INTO participants (id, memorial_id, name, uk_city, pak_city, relation, user_id, device_id) VALUES (?,?,?,?,?,?,?,?) RETURNING *")
        .bind(crypto.randomUUID(), mid, name, f(a.uk_city, 60), f(a.pak_city, 60), f(a.relation, 40), ctx.user ? ctx.user.id : null, ctx.device).first();
    }
    delete p.device_id; delete p.user_id;
    return { data: p, memorial_id: mid, table: "participants" };
  },

  // Find this phone's (or account's) reader on a memorial, without creating one
  async participant_me(a, ctx) {
    let p = null;
    if (ctx.user) p = await ctx.db.prepare("SELECT * FROM participants WHERE memorial_id = ? AND user_id = ? ORDER BY created_at LIMIT 1").bind(a.memorial_id || "", ctx.user.id).first();
    if (!p && ctx.device) p = await ctx.db.prepare("SELECT * FROM participants WHERE memorial_id = ? AND device_id = ? ORDER BY created_at LIMIT 1").bind(a.memorial_id || "", ctx.device).first();
    if (p) { delete p.device_id; delete p.user_id; }
    return { data: p || null };
  },

  // Tap "Claim": hold the Juz for 60 seconds for this reader only.
  // The database's one-row-per-Juz rule makes this safe when two people tap at once.
  async juz_hold(a, ctx) {
    const p = await myParticipant(ctx, a.participant_id);
    const c = await campaignMemorial(ctx, a.campaign_id);
    if (c.memorial_id !== p.memorial_id) throw new Invalid("Reader and Khatam don't match");
    const juz = parseInt(a.juz_number, 10);
    if (!(juz >= 1 && juz <= 30)) throw new Invalid("Juz must be 1–30");
    await rateLimit(ctx.env, "hold:" + (ctx.device || ctx.ip), 30, 600);
    const now = Date.now();
    // Release any other Juz this reader is still holding in this Khatam
    await ctx.db.prepare("DELETE FROM khatam_claims WHERE campaign_id = ? AND participant_id = ? AND status = 'held' AND juz_number <> ?").bind(c.id, p.id, juz).run();
    await ctx.db.prepare(
      "INSERT INTO khatam_claims (id, campaign_id, juz_number, participant_id, status, held_until) VALUES (?, ?, ?, ?, 'held', ?) " +
      "ON CONFLICT(campaign_id, juz_number) DO UPDATE SET participant_id = excluded.participant_id, status = 'held', held_until = excluded.held_until, claimed_at = NULL " +
      "WHERE khatam_claims.status = 'held' AND (khatam_claims.held_until < ? OR khatam_claims.participant_id = excluded.participant_id)"
    ).bind(crypto.randomUUID(), c.id, juz, p.id, now + HOLD_MS, now).run();
    const row = await ctx.db.prepare("SELECT k.*, p.name AS participant_name FROM khatam_claims k LEFT JOIN participants p ON p.id = k.participant_id WHERE k.campaign_id = ? AND k.juz_number = ?")
      .bind(c.id, juz).first();
    const mine = row && row.participant_id === p.id && row.status === "held";
    return { data: { ok: mine, claim: row, hold_ms: HOLD_MS, server_time: now }, memorial_id: c.memorial_id, table: "khatam_claims" };
  },

  async juz_confirm(a, ctx) {
    const p = await myParticipant(ctx, a.participant_id);
    const r = await ctx.db.prepare("UPDATE khatam_claims SET status = 'claimed', held_until = NULL, claimed_at = ? WHERE id = ? AND participant_id = ? AND status = 'held' AND held_until >= ? RETURNING *")
      .bind(nowIso(), a.claim_id || "", p.id, Date.now()).first();
    if (!r) throw new Invalid("Your hold ran out. Please tap Claim again.");
    return { data: await claimWithName(ctx, r.id), memorial_id: p.memorial_id, table: "khatam_claims" };
  },

  async juz_release(a, ctx) {
    const p = await myParticipant(ctx, a.participant_id);
    await ctx.db.prepare("DELETE FROM khatam_claims WHERE id = ? AND participant_id = ? AND status = 'held'").bind(a.claim_id || "", p.id).run();
    return { data: { ok: true }, memorial_id: p.memorial_id, table: "khatam_claims" };
  },

  async juz_complete(a, ctx) {
    const claim = await ctx.db.prepare("SELECT * FROM khatam_claims WHERE id = ?").bind(a.claim_id || "").first();
    if (!claim) throw new Invalid("Juz not found");
    const c = await campaignMemorial(ctx, claim.campaign_id);
    let allowed = await canManageMemorial(ctx, c.memorial_id);
    if (!allowed && a.participant_id && a.participant_id === claim.participant_id) { await myParticipant(ctx, a.participant_id); allowed = true; }
    if (!allowed) throw new Denied("Only the reader who claimed this Juz can mark it done");
    const r = await ctx.db.prepare("UPDATE khatam_claims SET status = 'completed', completed_at = ?, held_until = NULL WHERE id = ? AND status IN ('claimed','completed') RETURNING *")
      .bind(nowIso(), claim.id).first();
    if (!r) throw new Invalid("Confirm your claim first");
    return { data: await claimWithName(ctx, r.id), memorial_id: c.memorial_id, table: "khatam_claims" };
  },

  // Give one unused reward code to the signed-in user (only one per reward each)
  async claim_reward(a, ctx) {
    if (!ctx.user) throw new Denied("Please sign in");
    const reward = await ctx.db.prepare("SELECT * FROM rewards WHERE id = ? AND is_active = 1").bind(a.reward_id || "").first();
    if (!reward) throw new Invalid("This reward is no longer available");
    const mine = await ctx.db.prepare("SELECT * FROM reward_codes WHERE reward_id = ? AND claimed_by = ?").bind(reward.id, ctx.user.id).first();
    if (mine) return { data: Object.assign(mine, { is_claimed: true }) };
    const code = await ctx.db.prepare("UPDATE reward_codes SET is_claimed = 1, claimed_by = ?, claimed_at = ? WHERE id = (SELECT id FROM reward_codes WHERE reward_id = ? AND is_claimed = 0 LIMIT 1) AND is_claimed = 0 RETURNING *")
      .bind(ctx.user.id, nowIso(), reward.id).first();
    if (!code) throw new Invalid("All codes for this reward have been claimed");
    await ctx.db.prepare("UPDATE rewards SET codes_claimed = codes_claimed + 1 WHERE id = ?").bind(reward.id).run();
    return { data: Object.assign(code, { is_claimed: true }) };
  },

  // Apple and UK GDPR: let people erase their own account
  async delete_my_account(a, ctx) {
    if (!ctx.user) throw new Denied("Please sign in");
    const id = ctx.user.id;
    await ctx.db.batch([
      ctx.db.prepare("UPDATE memorials SET created_by = NULL WHERE created_by = ?").bind(id),
      ctx.db.prepare("UPDATE memorials SET family_head_user_id = NULL WHERE family_head_user_id = ?").bind(id),
      ctx.db.prepare("UPDATE participants SET user_id = NULL WHERE user_id = ?").bind(id),
      ctx.db.prepare("UPDATE memory_notes SET user_id = NULL WHERE user_id = ?").bind(id),
      ctx.db.prepare("UPDATE reward_codes SET claimed_by = NULL WHERE claimed_by = ?").bind(id),
      ctx.db.prepare("UPDATE memorial_access SET invited_by = NULL WHERE invited_by = ?").bind(id),
      ctx.db.prepare("DELETE FROM profiles WHERE id = ?").bind(id)
    ]);
    return { data: { ok: true } };
  },

  // One-time copy of the public data from the old Supabase project (admins only)
  async import_supabase(a, ctx) {
    if (!ctx.isAdmin) throw new Denied("Admins only");
    const env = ctx.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_KEY) throw new Invalid("Old database details are missing");
    const plan = [
      ["memorials", "created_at"], ["khatam_campaigns", "created_at"], ["participants", "created_at"],
      ["khatam_claims", "juz_number"], ["quick_recitations", "created_at"], ["fatiha_requests", "created_at"], ["memory_notes", "created_at"]
    ];
    const report = {};
    const idSet = async (tb) => new Set(((await ctx.db.prepare("SELECT id FROM " + tb).all()).results || []).map((r) => r.id));
    for (const [table, orderCol] of plan) {
      const t = TABLES[table];
      // Old rows can point at things that were deleted: skip or unlink them so the copy never fails
      const mems = table === "memorials" ? null : await idSet("memorials");
      const camps = table === "khatam_claims" ? await idSet("khatam_campaigns") : null;
      const parts = ["khatam_claims", "quick_recitations"].includes(table) ? await idSet("participants") : null;
      let skipped = 0;
      let offset = 0, total = 0;
      for (let page = 0; page < 20; page++) {
        const r = await fetch(env.SUPABASE_URL + "/rest/v1/" + table + "?select=*&order=" + orderCol + ".asc&limit=1000&offset=" + offset,
          { headers: { apikey: env.SUPABASE_KEY, Authorization: "Bearer " + env.SUPABASE_KEY } });
        if (!r.ok) { report[table] = "could not read (" + r.status + ")"; break; }
        const fetched = await r.json();
        if (!fetched.length) break;
        const rows = fetched.filter((row) => {
          if (mems && "memorial_id" in row && !mems.has(row.memorial_id)) { skipped++; return false; }
          if (camps && !camps.has(row.campaign_id)) { skipped++; return false; }
          if (parts && row.participant_id && !parts.has(row.participant_id)) row.participant_id = null;
          if (table === "memorials" && !row.slug) { skipped++; return false; }
          return true;
        });
        const stmts = rows.map((row) => {
          const keys = Object.keys(row).filter((k) => t.cols.includes(k));
          if (table === "khatam_claims") { if (!keys.includes("status")) keys.push("status"); row.status = row.status === "completed" ? "completed" : "claimed"; }
          return ctx.db.prepare("INSERT OR IGNORE INTO " + table + " (" + keys.join(",") + ") VALUES (" + keys.map(() => "?").join(",") + ")")
            .bind(...keys.map((k) => (row[k] === undefined ? null : typeof row[k] === "boolean" ? (row[k] ? 1 : 0) : row[k] && typeof row[k] === "object" ? JSON.stringify(row[k]) : row[k])));
        });
        for (let i = 0; i < stmts.length; i += 100) await ctx.db.batch(stmts.slice(i, i + 100));
        total += rows.length; offset += fetched.length;
        if (fetched.length < 1000) break;
      }
      if (!report[table]) report[table] = skipped ? total + " (skipped " + skipped + " broken)" : total;
    }
    return { data: report };
  }
};

async function handleRpc(name, req, env, ctx, exec) {
  const fn = Object.prototype.hasOwnProperty.call(RPC, name) ? RPC[name] : null;
  if (!fn) throw new Invalid("Unknown action");
  const args = await req.json().catch(() => ({}));
  const out = await fn(args || {}, ctx);
  if (out.memorial_id) notifyLive(env, exec, out.memorial_id, out.table);
  return { data: out.data };
}

// ── memorial photos (Workers KV) ────────────────────────────────
async function upload(req, env, ctx) {
  if (!ctx.user) throw new Denied("Please sign in");
  await rateLimit(env, "upload:" + ctx.user.id, 30, 3600);
  const type = (req.headers.get("Content-Type") || "").split(";")[0];
  if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) throw new Invalid("Please choose a JPG, PNG or WebP image");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > 3 * 1024 * 1024) throw new Invalid("Image is too large (max 3MB)");
  const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[type];
  const key = "memorials/" + crypto.randomUUID() + "." + ext;
  await env.IMAGES.put(key, buf, { metadata: { type, by: ctx.user.id } });
  return { data: { path: key, url: new URL(req.url).origin + "/api/img/" + key } };
}
async function serveImage(key, env) {
  const obj = await env.IMAGES.getWithMetadata(key, { type: "arrayBuffer" });
  if (!obj.value) return new Response("Not found", { status: 404 });
  return new Response(obj.value, { headers: { "Content-Type": (obj.metadata && obj.metadata.type) || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
}

// ── live updates: one room per memorial ─────────────────────────
export class LiveRoom extends DurableObject {
  async fetch(req) {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    if (this.ctx.getWebSockets().length > 2000) return new Response("Busy", { status: 503 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async broadcast(msg) {
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(msg); } catch (e) {} }
  }
  webSocketMessage(ws, msg) { if (msg === "ping") ws.send("pong"); }
  webSocketClose(ws, code) { try { ws.close(code, "bye"); } catch (e) {} }
}

// ── router ──────────────────────────────────────────────────────
export default {
  async fetch(req, env, exec) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    const ch = cors(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: ch });
    const done = (r) => { for (const [k, v] of Object.entries(ch)) r.headers.set(k, v); return r; };
    try {
      const p = url.pathname;
      if (p.startsWith("/api/img/") && req.method === "GET") return done(await serveImage(decodeURIComponent(p.slice(9)), env));
      if (p === "/api/live") {
        const m = url.searchParams.get("memorial") || "";
        if (!/^[A-Za-z0-9-]{8,64}$/.test(m)) return done(json({ error: { message: "Bad memorial" } }, 400));
        return env.LIVE.get(env.LIVE.idFromName(m)).fetch(req);
      }
      if (p === "/api/health") return done(json({ ok: true, app: "khatam" }));
      if (req.method !== "POST") return done(json({ error: { message: "Not found" } }, 404));

      const ctx = await getContext(req, env);
      if (p === "/api/auth/otp") return done(await authOtp(req, env, ctx));
      if (p === "/api/auth/verify") return done(await authVerify(req, env, ctx));
      if (p === "/api/auth/user") return done(json({ user: publicUser(ctx.user), profile: ctx.user, is_admin: ctx.isAdmin }));
      if (p === "/api/auth/logout") {
        if (ctx.token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(ctx.token)).run();
        return done(json({ ok: true }));
      }
      if (p === "/api/db") return done(json(await handleDb(req, env, ctx, exec)));
      if (p.startsWith("/api/rpc/")) return done(json(await handleRpc(p.slice(9), req, env, ctx, exec)));
      if (p === "/api/upload") return done(json(await upload(req, env, ctx)));
      return done(json({ error: { message: "Not found" } }, 404));
    } catch (err) {
      return done(fail(err));
    }
  }
};

export { RECITATION_NAMES };
