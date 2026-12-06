// Who may read and change each table. Every request from the website and the
// app goes through these rules; there is no way to reach the database directly.
//
// ctx = { user, isAdmin, device, db }
//   user    the signed-in profile row, or null
//   isAdmin super admin (SUPER_ADMIN_EMAIL) or account_type = 'admin'
//   device  random id this phone/browser keeps (X-Khatam-Device header)

export const RECITATION_NAMES = [
  "Bismillah", "Alhamdulillah", "Subhanallah", "Astaghfirullah",
  "Durood Sharif", "Surah Fatiha", "Surah Ikhlas", "Surah Yasin",
  "Ayat al-Kursi", "La ilaha illallah", "Allahu Akbar", "Surah Mulk", "Kalima"
];

const NOTE_COLOURS = ["yellow", "green", "pink", "blue"];

export class Denied extends Error { constructor(msg) { super(msg || "Not allowed"); this.status = 403; } }
export class Invalid extends Error { constructor(msg) { super(msg); this.status = 400; } }

const str = (v, max) => {
  if (v === undefined || v === null) return null;
  v = String(v).trim();
  if (!v) return null;
  if (max && v.length > max) throw new Invalid("Text is too long (max " + max + " characters)");
  return v;
};
const need = (v, label) => { if (v === null || v === undefined || v === "") throw new Invalid(label + " is required"); return v; };

// Is this user allowed to manage the memorial (creator, family head/admin, or super admin)?
export async function canManageMemorial(ctx, memorialId) {
  if (ctx.isAdmin) return true;
  if (!ctx.user || !memorialId) return false;
  const m = await ctx.db.prepare("SELECT created_by, family_head_user_id FROM memorials WHERE id = ?").bind(memorialId).first();
  if (!m) return false;
  if (m.created_by === ctx.user.id || m.family_head_user_id === ctx.user.id) return true;
  const a = await ctx.db.prepare("SELECT 1 FROM memorial_access WHERE memorial_id = ? AND user_id = ? AND access_level IN ('owner','family_head','family_admin')")
    .bind(memorialId, ctx.user.id).first();
  return !!a;
}

async function memorialExists(ctx, id) {
  if (!id) throw new Invalid("Memorial is required");
  const m = await ctx.db.prepare("SELECT id FROM memorials WHERE id = ?").bind(id).first();
  if (!m) throw new Invalid("Memorial not found");
}

async function memorialOfCampaign(ctx, campaignId) {
  const c = await ctx.db.prepare("SELECT memorial_id FROM khatam_campaigns WHERE id = ?").bind(campaignId).first();
  return c ? c.memorial_id : null;
}

// A reader record belongs to this device or signed-in user.
export function ownsParticipant(ctx, p) {
  if (!p) return false;
  if (ctx.user && p.user_id && p.user_id === ctx.user.id) return true;
  return !!(ctx.device && p.device_id && p.device_id === ctx.device);
}

const own = (ctx) => { if (!ctx.user) throw new Denied("Please sign in"); return ctx.user.id; };
const adminOnly = (ctx) => { if (!ctx.isAdmin) throw new Denied("Admins only"); };
const ownRowsWhere = (col) => (ctx) => {
  if (ctx.isAdmin) return null;
  if (!ctx.user) return { where: "0", params: [] };
  return { where: col + " = ?", params: [ctx.user.id] };
};

export const TABLES = {
  profiles: {
    cols: ["id", "email", "full_name", "phone", "city", "mosque_attended", "mosque_name", "account_type", "mosque_status", "marketing_opt_in", "discounts_opt_in", "created_at"],
    bool: ["marketing_opt_in", "discounts_opt_in"],
    readWhere: ownRowsWhere("id"),
    async insert(ctx, r) {
      const id = own(ctx);
      return { id, email: ctx.user.email, full_name: str(r.full_name, 80), phone: str(r.phone, 30), city: str(r.city, 60),
        mosque_attended: str(r.mosque_attended, 100), marketing_opt_in: r.marketing_opt_in ? 1 : 0 };
    },
    async canChange(ctx, row) { return ctx.isAdmin || (ctx.user && row.id === ctx.user.id); },
    updatable(ctx) {
      const base = ["full_name", "phone", "city", "mosque_attended", "marketing_opt_in", "discounts_opt_in"];
      return ctx.isAdmin ? base.concat(["account_type", "mosque_status", "mosque_name"]) : base;
    },
    upsertKeys: ["id"],
    deletable: false
  },

  memorials: {
    cols: ["id", "slug", "full_name", "age", "date_of_passing", "mosque_name", "uk_city", "pak_city", "tribute", "image_url", "family_head_email", "family_head_phone", "family_head_user_id", "created_by", "created_at"],
    // Family contact details are only shown to the people who manage the memorial
    async hide(ctx, row) {
      if (ctx.user && await canManageMemorial(ctx, row.id)) return [];
      return ["family_head_email", "family_head_phone", "family_head_user_id", "created_by"];
    },
    async insert(ctx, r) {
      const uid = own(ctx);
      const slug = need(str(r.slug, 120), "Slug");
      if (!/^[a-z0-9-]+$/.test(slug)) throw new Invalid("Slug may only use lowercase letters, numbers and dashes");
      return { slug, full_name: need(str(r.full_name, 120), "Name"), age: r.age == null || r.age === "" ? null : Math.max(0, Math.min(130, parseInt(r.age, 10) || 0)),
        date_of_passing: str(r.date_of_passing, 30), mosque_name: str(r.mosque_name, 120), uk_city: str(r.uk_city, 60), pak_city: str(r.pak_city, 60),
        tribute: str(r.tribute, 2000), image_url: str(r.image_url, 500), family_head_email: str(r.family_head_email, 120) ? String(r.family_head_email).trim().toLowerCase() : null,
        family_head_phone: str(r.family_head_phone, 30), created_by: uid };
    },
    async canChange(ctx, row) { return canManageMemorial(ctx, row.id); },
    updatable: () => ["full_name", "age", "date_of_passing", "mosque_name", "uk_city", "pak_city", "tribute", "image_url", "family_head_email", "family_head_phone"],
    deletable: true,
    memorialOf: (row) => row.id
  },

  khatam_campaigns: {
    cols: ["id", "memorial_id", "title", "deadline", "campaign_type", "created_at"],
    async insert(ctx, r) {
      if (!(await canManageMemorial(ctx, r.memorial_id))) throw new Denied("Only the memorial's organisers can add a Khatam");
      return { memorial_id: r.memorial_id, title: str(r.title, 120), deadline: str(r.deadline, 40), campaign_type: str(r.campaign_type, 40) };
    },
    async canChange(ctx, row) { return canManageMemorial(ctx, row.memorial_id); },
    updatable: () => ["title", "deadline", "campaign_type"],
    deletable: true,
    memorialOf: (row) => row.memorial_id
  },

  khatam_claims: {
    cols: ["id", "campaign_id", "juz_number", "participant_id", "status", "held_until", "claimed_at", "completed_at", "created_at"],
    // Expired holds are treated as free
    readWhere: () => ({ where: "NOT (status = 'held' AND held_until < ?)", params: [Date.now()] }),
    relations: { participants: { table: "participants", local: "participant_id", foreign: "id" } },
    insert() { throw new Denied("Use the Claim button to claim a Juz"); },
    async canChange(ctx, row) { return canManageMemorial(ctx, await memorialOfCampaign(ctx, row.campaign_id)); },
    updatable: () => ["status", "completed_at", "participant_id"],
    deletable: true,
    memorialOf: async (row, ctx) => memorialOfCampaign(ctx, row.campaign_id)
  },

  participants: {
    cols: ["id", "memorial_id", "name", "uk_city", "pak_city", "relation", "user_id", "device_id", "created_at"],
    hide: async () => ["user_id", "device_id"],
    async insert(ctx, r) {
      await memorialExists(ctx, r.memorial_id);
      if (!ctx.device && !ctx.user) throw new Invalid("Missing device");
      return { memorial_id: r.memorial_id, name: need(str(r.name, 60), "Name"), uk_city: str(r.uk_city, 60), pak_city: str(r.pak_city, 60),
        relation: str(r.relation, 40), user_id: ctx.user ? ctx.user.id : null, device_id: ctx.device || null };
    },
    async canChange(ctx, row) { return ownsParticipant(ctx, row) || canManageMemorial(ctx, row.memorial_id); },
    updatable: () => ["name", "uk_city", "pak_city", "relation"],
    deletable: true,
    memorialOf: (row) => row.memorial_id
  },

  quick_recitations: {
    cols: ["id", "memorial_id", "participant_id", "recitation_name", "recitation_count", "device_id", "created_at"],
    hide: async () => ["device_id"],
    async insert(ctx, r) {
      await memorialExists(ctx, r.memorial_id);
      const n = parseInt(r.recitation_count, 10);
      if (!(n >= 1 && n <= 100000)) throw new Invalid("Count must be between 1 and 100,000");
      const name = need(str(r.recitation_name, 40), "Recitation");
      if (r.participant_id) {
        const p = await ctx.db.prepare("SELECT * FROM participants WHERE id = ?").bind(r.participant_id).first();
        if (!p || p.memorial_id !== r.memorial_id) throw new Invalid("Reader not found for this memorial");
        if (!p.device_id && !p.user_id && ctx.device) {
          // Reader saved before devices were tracked: link them to this phone on first use
          await ctx.db.prepare("UPDATE participants SET device_id = ? WHERE id = ? AND device_id IS NULL").bind(ctx.device, p.id).run();
          p.device_id = ctx.device;
        }
        if (!ownsParticipant(ctx, p)) throw new Denied("You can only add counts for yourself");
      }
      return { memorial_id: r.memorial_id, participant_id: r.participant_id || null, recitation_name: name, recitation_count: n, device_id: ctx.device || null };
    },
    // Undo: your own counts from the last 15 minutes; organisers can correct any
    async canChange(ctx, row) {
      const recent = Date.now() - Date.parse(row.created_at) < 15 * 60 * 1000;
      if (recent && ctx.device && row.device_id === ctx.device) return true;
      return canManageMemorial(ctx, row.memorial_id);
    },
    updatable: () => ["recitation_count"],
    validateUpdate(vals, row) { if (vals.recitation_count != null && !(vals.recitation_count >= 0 && vals.recitation_count <= row.recitation_count)) throw new Invalid("Counts can only be reduced"); },
    deletable: true,
    memorialOf: (row) => row.memorial_id,
    rateLimit: { per: "device", max: 900, windowSec: 600 }
  },

  fatiha_requests: {
    cols: ["id", "memorial_id", "participant_name", "created_at"],
    async insert(ctx, r) { await memorialExists(ctx, r.memorial_id); return { memorial_id: r.memorial_id, participant_name: str(r.participant_name, 60) }; },
    async canChange(ctx, row) { return canManageMemorial(ctx, row.memorial_id); },
    updatable: () => [],
    deletable: true,
    memorialOf: (row) => row.memorial_id,
    rateLimit: { per: "ip", max: 6, windowSec: 600 }
  },

  memory_notes: {
    cols: ["id", "memorial_id", "author_name", "message", "colour", "user_id", "created_at"],
    hide: async () => ["user_id"],
    async insert(ctx, r) {
      const uid = own(ctx);
      await memorialExists(ctx, r.memorial_id);
      const colour = NOTE_COLOURS.includes(r.colour) ? r.colour : "yellow";
      return { memorial_id: r.memorial_id, author_name: need(str(r.author_name, 60), "Name"), message: need(str(r.message, 280), "Message"), colour, user_id: uid };
    },
    async canChange(ctx, row) { return (ctx.user && row.user_id === ctx.user.id) || canManageMemorial(ctx, row.memorial_id); },
    updatable: () => ["message", "colour"],
    deletable: true,
    memorialOf: (row) => row.memorial_id,
    rateLimit: { per: "ip", max: 20, windowSec: 600 }
  },

  mosque_applications: {
    cols: ["id", "user_id", "mosque_name", "mosque_address", "mosque_postcode", "mosque_city", "contact_name", "contact_email", "contact_phone", "status", "admin_notes", "applied_at", "reviewed_at"],
    readWhere: ownRowsWhere("user_id"),
    async insert(ctx, r) {
      const uid = own(ctx);
      return { user_id: uid, mosque_name: need(str(r.mosque_name, 120), "Mosque name"), mosque_address: str(r.mosque_address, 200), mosque_postcode: str(r.mosque_postcode, 12),
        mosque_city: str(r.mosque_city, 60), contact_name: need(str(r.contact_name, 80), "Contact name"), contact_email: ctx.user.email, contact_phone: str(r.contact_phone, 30), status: "pending" };
    },
    async canChange(ctx) { return ctx.isAdmin; },
    updatable: () => ["status", "admin_notes", "reviewed_at"],
    deletable: false
  },

  businesses: {
    cols: ["id", "business_name", "category", "description", "website", "contact_name", "contact_email", "contact_phone", "city", "logo_url", "status", "created_at", "approved_at"],
    readWhere: (ctx) => ctx.isAdmin ? null : { where: "status = 'approved'", params: [] },
    hide: async (ctx) => ctx.isAdmin ? [] : ["contact_name", "contact_email", "contact_phone"],
    async insert(ctx, r) {
      return { business_name: need(str(r.business_name, 120), "Business name"), category: need(str(r.category, 40), "Category"), description: str(r.description, 1000),
        website: str(r.website, 200), contact_name: need(str(r.contact_name, 80), "Contact name"), contact_email: need(str(r.contact_email, 120), "Contact email"),
        contact_phone: str(r.contact_phone, 30), city: str(r.city, 60), status: "pending" };
    },
    async canChange(ctx) { return ctx.isAdmin; },
    updatable: () => ["status", "approved_at", "business_name", "category", "description", "website", "city", "logo_url"],
    deletable: true,
    rateLimit: { per: "ip", max: 5, windowSec: 3600 }
  },

  rewards: {
    cols: ["id", "business_id", "title", "description", "milestone_type", "milestone_label", "discount_value", "codes_available", "codes_claimed", "valid_until", "is_active", "created_at"],
    bool: ["is_active"],
    readWhere: (ctx) => ctx.isAdmin ? null : { where: "is_active = 1", params: [] },
    relations: { businesses: { table: "businesses", local: "business_id", foreign: "id" } },
    async insert(ctx, r) {
      const b = await ctx.db.prepare("SELECT status, created_at FROM businesses WHERE id = ?").bind(r.business_id).first();
      if (!b) throw new Invalid("Business not found");
      if (!ctx.isAdmin && (b.status !== "pending" || Date.now() - Date.parse(b.created_at) > 3600 * 1000)) throw new Denied("Rewards are added when the business applies");
      return { business_id: r.business_id, title: need(str(r.title, 160), "Title"), description: str(r.description, 1000), milestone_type: need(str(r.milestone_type, 40), "Milestone"),
        milestone_label: str(r.milestone_label, 80), discount_value: str(r.discount_value, 40), codes_available: Math.max(0, Math.min(10000, parseInt(r.codes_available, 10) || 0)),
        codes_claimed: 0, valid_until: str(r.valid_until, 30), is_active: 0 };
    },
    async canChange(ctx) { return ctx.isAdmin; },
    updatable: () => ["is_active", "title", "description", "codes_available", "valid_until"],
    deletable: true,
    rateLimit: { per: "ip", max: 10, windowSec: 3600 }
  },

  reward_codes: {
    cols: ["id", "reward_id", "code", "is_claimed", "claimed_by", "claimed_at", "created_at"],
    bool: ["is_claimed"],
    readWhere: ownRowsWhere("claimed_by"),
    async insert(ctx, r) { adminOnly(ctx); return { reward_id: r.reward_id, code: need(str(r.code, 60), "Code"), is_claimed: 0 }; },
    async canChange(ctx) { return ctx.isAdmin; },
    updatable: () => ["code", "is_claimed"],
    deletable: true
  },

  user_milestones: {
    cols: ["id", "user_id", "milestone_type", "achieved_at", "reward_code_id"],
    readWhere: ownRowsWhere("user_id"),
    async insert(ctx, r) { return { user_id: own(ctx), milestone_type: need(str(r.milestone_type, 40), "Milestone") }; },
    async canChange(ctx, row) { return ctx.isAdmin || (ctx.user && row.user_id === ctx.user.id); },
    updatable: () => [],
    deletable: false
  },

  notification_preferences: {
    cols: ["id", "user_id", "memorial_id", "email_enabled", "whatsapp_enabled", "whatsapp_number", "frequency", "preferred_time", "include_recitations", "include_juz", "include_contributors", "include_notes", "include_deadline", "include_dua", "last_sent_at", "created_at"],
    bool: ["email_enabled", "whatsapp_enabled", "include_recitations", "include_juz", "include_contributors", "include_notes", "include_deadline", "include_dua"],
    readWhere: ownRowsWhere("user_id"),
    async insert(ctx, r) {
      const uid = own(ctx);
      const out = { user_id: uid, memorial_id: r.memorial_id || null, whatsapp_number: str(r.whatsapp_number, 30),
        frequency: ["daily", "weekly", "monthly", "instant", "as-they-come"].includes(r.frequency) ? r.frequency : "daily",
        preferred_time: /^\d{2}:\d{2}$/.test(r.preferred_time || "") ? r.preferred_time : "21:00" };
      for (const k of this.bool) if (k in r) out[k] = r[k] ? 1 : 0;
      return out;
    },
    async canChange(ctx, row) { return ctx.user && row.user_id === ctx.user.id; },
    updatable: () => ["email_enabled", "whatsapp_enabled", "whatsapp_number", "frequency", "preferred_time", "include_recitations", "include_juz", "include_contributors", "include_notes", "include_deadline", "include_dua"],
    upsertKeys: ["user_id", "memorial_id"],
    deletable: true
  },

  memorial_access: {
    cols: ["id", "memorial_id", "user_id", "access_level", "invited_by", "created_at"],
    readWhere: ownRowsWhere("user_id"),
    async insert(ctx, r) {
      if (!(await canManageMemorial(ctx, r.memorial_id))) throw new Denied("Only organisers can share access");
      const level = ["viewer", "family_admin"].includes(r.access_level) ? r.access_level : "viewer";
      return { memorial_id: r.memorial_id, user_id: need(r.user_id, "User"), access_level: level, invited_by: ctx.user ? ctx.user.id : null };
    },
    async canChange(ctx, row) { return canManageMemorial(ctx, row.memorial_id); },
    updatable: () => ["access_level"],
    deletable: true
  },

  memorial_shares: {
    cols: ["id", "from_memorial_id", "to_user_id", "from_user_id", "shared_at", "reciprocal_done"],
    bool: ["reciprocal_done"],
    readWhere: (ctx) => ctx.isAdmin ? null : ctx.user ? { where: "(to_user_id = ? OR from_user_id = ?)", params: [ctx.user.id, ctx.user.id] } : { where: "0", params: [] },
    async insert(ctx, r) { const uid = own(ctx); await memorialExists(ctx, r.from_memorial_id); return { from_memorial_id: r.from_memorial_id, to_user_id: uid, from_user_id: uid }; },
    async canChange(ctx, row) { return ctx.user && (row.to_user_id === ctx.user.id || row.from_user_id === ctx.user.id); },
    updatable: () => ["reciprocal_done"],
    upsertKeys: ["from_memorial_id", "to_user_id"],
    deletable: true
  },

  reading_sessions: {
    cols: ["id", "user_id", "session_date", "memorial_ids", "recitations", "whatsapp_sent", "created_at"],
    bool: ["whatsapp_sent"],
    json: ["memorial_ids", "recitations"],
    readWhere: ownRowsWhere("user_id"),
    async insert(ctx, r) {
      const uid = own(ctx);
      return { user_id: uid, session_date: str(r.session_date, 10), memorial_ids: JSON.stringify(Array.isArray(r.memorial_ids) ? r.memorial_ids.slice(0, 100) : []),
        recitations: JSON.stringify(r.recitations && typeof r.recitations === "object" ? r.recitations : {}) };
    },
    async canChange(ctx, row) { return ctx.user && row.user_id === ctx.user.id; },
    updatable: () => ["whatsapp_sent"],
    deletable: true
  }
};
