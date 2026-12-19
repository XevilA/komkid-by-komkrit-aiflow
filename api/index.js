// server/index.ts
import express from "express";
import path8 from "node:path";
import fs8 from "node:fs";
import multer from "multer";

// server/db.ts
import { DatabaseSync } from "node:sqlite";

// server/slug.ts
var MAX_SLUG_CHARS = 80;
var SLUG_RE = /^[\p{L}\p{N}\p{M}]+(?:-[\p{L}\p{N}\p{M}]+)*$/u;
var RESERVED = /* @__PURE__ */ new Set(["new", "edit", "admin", "api", "uploads", "assets", "images", "null", "undefined"]);
function slugify(input, maxChars = MAX_SLUG_CHARS) {
  const cleaned = String(input || "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-").replace(/^-+|-+$/g, "");
  let out = Array.from(cleaned).slice(0, maxChars).join("");
  out = out.replace(/-+$/g, "");
  return out;
}
function validateSlug(slug) {
  const s = String(slug || "");
  if (!s) return "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38 slug";
  if ([...s].length > 100) return "slug \u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 100 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23";
  if (!SLUG_RE.test(s)) {
    return "slug \u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23 \u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E41\u0E25\u0E30\u0E40\u0E04\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E2B\u0E21\u0E32\u0E22 - (\u0E44\u0E21\u0E48\u0E21\u0E35\u0E0A\u0E48\u0E2D\u0E07\u0E27\u0E48\u0E32\u0E07 \u0E44\u0E21\u0E48\u0E02\u0E36\u0E49\u0E19\u0E15\u0E49\u0E19\u0E2B\u0E23\u0E37\u0E2D\u0E25\u0E07\u0E17\u0E49\u0E32\u0E22\u0E14\u0E49\u0E27\u0E22 -)";
  }
  if (RESERVED.has(s)) return `slug "${s}" \u0E40\u0E1B\u0E47\u0E19\u0E04\u0E33\u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E1A\u0E2A\u0E07\u0E27\u0E19\u0E44\u0E27\u0E49`;
  if (/^\d+$/.test(s)) return "slug \u0E15\u0E49\u0E2D\u0E07\u0E44\u0E21\u0E48\u0E40\u0E1B\u0E47\u0E19\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02\u0E25\u0E49\u0E27\u0E19 (\u0E2A\u0E07\u0E27\u0E19\u0E44\u0E27\u0E49\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E23\u0E2B\u0E31\u0E2A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21)";
  return null;
}
function uniqueSlug(base, isTaken) {
  let root = slugify(base) || "post";
  if (RESERVED.has(root) || /^\d+$/.test(root)) root = `post-${root}`;
  if (!isTaken(root)) return root;
  for (let n = 2; n < 1e4; n++) {
    const suffix = `-${n}`;
    const trimmed = Array.from(root).slice(0, MAX_SLUG_CHARS - suffix.length).join("").replace(/-+$/g, "");
    const candidate = `${trimmed}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
  return `${root}-${Date.now()}`;
}
function ensureSlugSchema(db2) {
  const cols = db2.prepare("PRAGMA table_info('posts')").all();
  if (!cols.some((c) => c.name === "slug")) {
    db2.exec("ALTER TABLE posts ADD COLUMN slug TEXT DEFAULT ''");
  }
  db2.exec(`
    CREATE TABLE IF NOT EXISTS post_slugs (
      slug TEXT PRIMARY KEY,
      post_id INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_post_slugs_post ON post_slugs(post_id);
  `);
}
function isSlugTaken(db2, slug, exceptPostId) {
  const row2 = db2.prepare("SELECT post_id FROM post_slugs WHERE slug = ?").get(slug);
  if (row2 && row2.post_id !== exceptPostId) return true;
  const cur = db2.prepare("SELECT id FROM posts WHERE slug = ?").get(slug);
  return Boolean(cur && cur.id !== exceptPostId);
}
function setPostSlug(db2, postId, slug) {
  db2.prepare("UPDATE posts SET slug = ? WHERE id = ?").run(slug, postId);
  db2.prepare(
    "INSERT OR REPLACE INTO post_slugs (slug, post_id, created_at) VALUES (?, ?, ?)"
  ).run(slug, postId, (/* @__PURE__ */ new Date()).toISOString());
}
function ensurePostSlug(db2, postId) {
  const row2 = db2.prepare("SELECT id, title, slug FROM posts WHERE id = ?").get(postId);
  if (!row2) return "";
  if (row2.slug) {
    db2.prepare("INSERT OR IGNORE INTO post_slugs (slug, post_id, created_at) VALUES (?, ?, ?)").run(
      row2.slug,
      postId,
      (/* @__PURE__ */ new Date()).toISOString()
    );
    return row2.slug;
  }
  const slug = uniqueSlug(row2.title, (c) => isSlugTaken(db2, c, postId));
  setPostSlug(db2, postId, slug);
  return slug;
}
function backfillPostSlugs(db2) {
  const rows = db2.prepare("SELECT id FROM posts WHERE slug IS NULL OR slug = '' ORDER BY id ASC").all();
  for (const r of rows) ensurePostSlug(db2, r.id);
  db2.exec(`
    INSERT OR IGNORE INTO post_slugs (slug, post_id, created_at)
    SELECT slug, id, datetime('now') FROM posts WHERE slug IS NOT NULL AND slug != ''
  `);
  return rows.length;
}
function findPostIdBySlug(db2, slug) {
  const cur = db2.prepare("SELECT id FROM posts WHERE slug = ?").get(slug);
  if (cur) return { postId: cur.id, canonical: true };
  const old = db2.prepare("SELECT post_id FROM post_slugs WHERE slug = ?").get(slug);
  return old ? { postId: old.post_id, canonical: false } : null;
}

// server/db.ts
import path2 from "node:path";
import fs2 from "node:fs";

// server/secretVault.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
var ENC_PREFIX = "enc:v1:";
var SEALED_VAULT_PREFIX = "kvault1.";
var SECRET_SETTING_KEYS = /* @__PURE__ */ new Set([
  "gemini_api_key",
  "claude_api_key",
  "deepseek_api_key",
  "openai_api_key",
  "vertex_access_token",
  "elevenlabs_api_key",
  "heygen_api_key",
  "resend_api_key",
  "local_api_key",
  "oauth_facebook_app_secret",
  "oauth_tiktok_client_secret",
  "oauth_youtube_client_secret"
]);
var NEVER_EXPORT_SETTING_KEYS = /* @__PURE__ */ new Set([
  "admin_password",
  "admin_auth_secret",
  "dynamic_model_discovery_v1"
]);
var IS_SERVERLESS_RUNTIME = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);
var cachedGeneratedMasterKey = null;
function getPersistentKeyFilePath() {
  const baseDir = IS_SERVERLESS_RUNTIME ? "/tmp/komkrit-data" : process.env.DATA_DIR || path.resolve(process.cwd(), "data");
  try {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
  } catch {
  }
  return path.join(baseDir, ".vault_master.key");
}
function getOrCreateLocalMasterKey() {
  if (cachedGeneratedMasterKey) return cachedGeneratedMasterKey;
  const keyFile = getPersistentKeyFilePath();
  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, "utf8").trim();
      if (existing.length >= 32) {
        cachedGeneratedMasterKey = existing;
        return existing;
      }
    }
    const fresh = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyFile, fresh, { encoding: "utf8", mode: 384 });
    try {
      fs.chmodSync(keyFile, 384);
    } catch {
    }
    cachedGeneratedMasterKey = fresh;
    return fresh;
  } catch {
    const ephemeral = crypto.randomBytes(32).toString("hex");
    cachedGeneratedMasterKey = ephemeral;
    return ephemeral;
  }
}
function getMasterSeedMaterial() {
  const envSeedParts = [
    process.env.VAULT_MASTER_KEY || process.env.KOMKRIT_VAULT_SECRET || "",
    process.env.BLOB_READ_WRITE_TOKEN || "",
    process.env.ADMIN_AUTH_SECRET || ""
  ].filter((v) => v.trim().length > 0);
  if (envSeedParts.length > 0) {
    return [...envSeedParts, "komkid-vault-v2"].join("|");
  }
  return `${getOrCreateLocalMasterKey()}|komkid-vault-v2`;
}
function deriveSubkey(purpose) {
  const ikm = Buffer.from(getMasterSeedMaterial(), "utf8");
  const salt = Buffer.from("komkid-by-komkrit-hkdf-salt-2026", "utf8");
  const info = Buffer.from(`komkid:${purpose}`, "utf8");
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, 32));
}
function deriveLegacySubkey(purpose) {
  const legacySeed = [
    process.env.VAULT_MASTER_KEY || "",
    process.env.BLOB_READ_WRITE_TOKEN || "",
    process.env.ADMIN_AUTH_SECRET || "",
    "komkid-by-komkrit-aes256gcm-vault-v1"
  ].join("|");
  const ikm = Buffer.from(legacySeed, "utf8");
  const salt = Buffer.from("komkid-by-komkrit-hkdf-salt-2026", "utf8");
  const info = Buffer.from(`komkid:${purpose}`, "utf8");
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, 32));
}
function isEncryptedSecret(val) {
  return typeof val === "string" && val.startsWith(ENC_PREFIX);
}
function encryptSecretValue(plain, fieldName) {
  const clean = (plain || "").trim();
  if (!clean) return "";
  if (isEncryptedSecret(clean)) return clean;
  const key = deriveSubkey("field-encryption-v1");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`field:${fieldName}`, "utf8"));
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}
function decryptSecretValue(stored, fieldName) {
  const raw = (stored || "").trim();
  if (!raw) return "";
  if (!raw.startsWith(ENC_PREFIX)) {
    return raw;
  }
  const body = raw.slice(ENC_PREFIX.length);
  const parts = body.split(":");
  if (parts.length !== 3) return "";
  const iv = Buffer.from(parts[0], "base64url");
  const tag = Buffer.from(parts[1], "base64url");
  const ciphertext = Buffer.from(parts[2], "base64url");
  const tryDecrypt = (key) => {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(`field:${fieldName}`, "utf8"));
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString("utf8");
    } catch {
      return null;
    }
  };
  return tryDecrypt(deriveSubkey("field-encryption-v1")) ?? tryDecrypt(deriveLegacySubkey("field-encryption-v1")) ?? "";
}
function sealSettingsVaultToken(settingsRows, updatedAt = Date.now()) {
  const filteredRows = {};
  for (const [k, v] of Object.entries(settingsRows)) {
    if (!k || NEVER_EXPORT_SETTING_KEYS.has(k)) continue;
    filteredRows[k] = v;
  }
  const payload = JSON.stringify({
    v: 1,
    iat: updatedAt,
    updatedAt,
    rows: filteredRows
  });
  const compressed = zlib.gzipSync(Buffer.from(payload, "utf8"));
  const key = deriveSubkey("stateless-sealed-vault-v1");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("komkid-sealed-vault-v1", "utf8"));
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEALED_VAULT_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function unsealSettingsVaultWithMeta(token) {
  const raw = (token || "").trim();
  if (!raw || !raw.startsWith(SEALED_VAULT_PREFIX)) return null;
  const parts = raw.slice(SEALED_VAULT_PREFIX.length).split(".");
  if (parts.length !== 3) return null;
  const iv = Buffer.from(parts[0], "base64url");
  const tag = Buffer.from(parts[1], "base64url");
  const ciphertext = Buffer.from(parts[2], "base64url");
  const tryUnseal = (key) => {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from("komkid-sealed-vault-v1", "utf8"));
      decipher.setAuthTag(tag);
      const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const jsonStr = zlib.gunzipSync(compressed).toString("utf8");
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed.rows === "object" && parsed.rows !== null) {
        const ts = Number(parsed.updatedAt || parsed.iat || 0);
        return {
          updatedAt: Number.isFinite(ts) ? ts : 0,
          rows: parsed.rows
        };
      }
      return null;
    } catch {
      return null;
    }
  };
  return tryUnseal(deriveSubkey("stateless-sealed-vault-v1")) ?? tryUnseal(deriveLegacySubkey("stateless-sealed-vault-v1"));
}
function maskSecretStrict(val) {
  const s = (val || "").trim();
  if (!s) return "";
  if (s.length <= 12) return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
  return `${s.slice(0, 4)}\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022${s.slice(-4)}`;
}
function redactSecrets(message, knownSecrets = []) {
  let out = String(message || "");
  for (const sec of knownSecrets) {
    const clean = (sec || "").trim();
    if (clean.length >= 8) {
      out = out.split(clean).join("[REDACTED_KEY]");
    }
  }
  out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "sk-\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022[REDACTED]");
  out = out.replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "AIza\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022[REDACTED]");
  out = out.replace(/\bre_[A-Za-z0-9_]{12,}\b/g, "re_\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022[REDACTED]");
  out = out.replace(/\bvercel_blob_rw_[A-Za-z0-9_]{10,}\b/g, "[REDACTED_BLOB_TOKEN]");
  out = out.replace(/\bkvault1\.[A-Za-z0-9_.-]+\b/g, "[REDACTED_VAULT]");
  out = out.replace(/\benc:v1:[A-Za-z0-9_:-]+\b/g, "[REDACTED_SECRET]");
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED_TOKEN]");
  out = out.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED_KEY]");
  return out;
}

// server/db.ts
var ENV_PATH = path2.resolve(process.cwd(), ".env");
if (fs2.existsSync(ENV_PATH) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(ENV_PATH);
  } catch {
  }
}
var IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);
var DATA_DIR = IS_SERVERLESS ? "/tmp/komkrit-data" : process.env.DATA_DIR || path2.resolve(process.cwd(), "data");
if (!fs2.existsSync(DATA_DIR)) {
  fs2.mkdirSync(DATA_DIR, { recursive: true });
}
var DB_PATH = path2.join(DATA_DIR, "komkrit.db");
var db = new DatabaseSync(DB_PATH);
function applyPragmas(database) {
  database.exec(`
    PRAGMA journal_mode = ${IS_SERVERLESS ? "DELETE" : "MEMORY"};
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 10000;
  `);
}
applyPragmas(db);
function exportDatabaseSnapshotBuffer() {
  const snapPath = path2.join(DATA_DIR, `snap-${Date.now()}-${Math.round(Math.random() * 1e5)}.db`);
  try {
    if (fs2.existsSync(snapPath)) fs2.unlinkSync(snapPath);
    const escaped = snapPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
    return fs2.readFileSync(snapPath);
  } finally {
    try {
      if (fs2.existsSync(snapPath)) fs2.unlinkSync(snapPath);
    } catch {
    }
  }
}
function reloadDatabaseFromSnapshotBuffer(sqliteBytes) {
  try {
    db.close();
  } catch {
  }
  fs2.writeFileSync(DB_PATH, sqliteBytes);
  db = new DatabaseSync(DB_PATH);
  applyPragmas(db);
  initDatabase();
}
function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      excerpt TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'education',
      content_type TEXT NOT NULL DEFAULT 'article',
      cover_image TEXT NOT NULL DEFAULT '/images/thumb-ai-edu.jpg',
      video_url TEXT DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      author TEXT NOT NULL DEFAULT '\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)',
      status TEXT NOT NULL DEFAULT 'published',
      is_featured INTEGER NOT NULL DEFAULT 0,
      views INTEGER NOT NULL DEFAULT 0,
      ai_workflow_id INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL DEFAULT '\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B',
      message TEXT NOT NULL,
      rating INTEGER NOT NULL DEFAULT 5,
      created_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS knowledge_base (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL,
      content TEXT NOT NULL,
      source_ref TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS business_pillars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pillar_index INTEGER NOT NULL,
      pillar_key TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      description TEXT NOT NULL,
      metric_label TEXT NOT NULL,
      metric_value TEXT NOT NULL,
      status_badge TEXT DEFAULT '',
      action_url TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS ai_workflows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic TEXT NOT NULL,
      input_source TEXT NOT NULL,
      category TEXT NOT NULL,
      target_audience TEXT NOT NULL,
      business_pillar TEXT NOT NULL,
      flow_mode TEXT NOT NULL DEFAULT 'full_8agent',
      engine_used TEXT NOT NULL DEFAULT 'Komkrit Multi-Agent Engine',
      status TEXT NOT NULL DEFAULT 'pending_approval',
      ceo_json TEXT NOT NULL DEFAULT '{}',
      research_json TEXT NOT NULL DEFAULT '{}',
      script_json TEXT NOT NULL DEFAULT '{}',
      design_json TEXT NOT NULL DEFAULT '{}',
      visual_json TEXT NOT NULL DEFAULT '{}',
      video_json TEXT NOT NULL DEFAULT '{}',
      audio_json TEXT NOT NULL DEFAULT '{}',
      qa_json TEXT NOT NULL DEFAULT '{}',
      analytics_json TEXT NOT NULL DEFAULT '{}',
      omnichannel_json TEXT NOT NULL DEFAULT '{}',
      approval_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT DEFAULT '',
      role TEXT DEFAULT '\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unread',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS channel_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_key TEXT NOT NULL UNIQUE,
      channel_name TEXT NOT NULL,
      handle_or_url TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      auto_publish INTEGER NOT NULL DEFAULT 1,
      access_token TEXT DEFAULT '',
      target_id TEXT DEFAULT '',
      webhook_url TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS publish_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workflow_id INTEGER DEFAULT NULL,
      post_id INTEGER DEFAULT NULL,
      channel_key TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      title TEXT NOT NULL,
      content_preview TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'live_api',
      status TEXT NOT NULL DEFAULT 'published',
      scheduled_at TEXT DEFAULT NULL,
      external_url TEXT DEFAULT '',
      response_note TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audience_surveys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      respondent_name TEXT NOT NULL,
      respondent_role TEXT NOT NULL,
      school_or_org TEXT DEFAULT '',
      preferred_channel TEXT DEFAULT 'Website / Blog',
      requested_topic TEXT NOT NULL,
      satisfaction_score INTEGER NOT NULL DEFAULT 5,
      feedback_detail TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      reasoning TEXT DEFAULT '',
      latency_ms INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_media_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      media_type TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt TEXT NOT NULL,
      file_url TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT DEFAULT '',
      duration_sec INTEGER DEFAULT 0,
      resolution TEXT DEFAULT '',
      interaction_id TEXT DEFAULT '',
      workflow_id INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS flow_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      concept TEXT NOT NULL,
      aspect_ratio TEXT NOT NULL DEFAULT '16:9',
      resolution TEXT NOT NULL DEFAULT '720p',
      video_engine TEXT NOT NULL DEFAULT '',
      scenes_json TEXT NOT NULL DEFAULT '[]',
      master_video_url TEXT DEFAULT '',
      voiceover_audio_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS site_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS special_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      badge_label TEXT NOT NULL DEFAULT '\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29',
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      highlights_json TEXT NOT NULL DEFAULT '[]',
      tags_json TEXT NOT NULL DEFAULT '[]',
      cta_label TEXT NOT NULL DEFAULT '\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14',
      cta_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_call_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT DEFAULT '',
      tier TEXT DEFAULT 'standard',
      ok INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER DEFAULT 0,
      error TEXT DEFAULT '',
      error_kind TEXT DEFAULT '',
      failed_over_from TEXT DEFAULT '',
      batch_id INTEGER,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cached_tokens INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS ai_cache (
      cache_key TEXT PRIMARY KEY,
      response_text TEXT NOT NULL,
      provider TEXT DEFAULT '',
      model TEXT DEFAULT '',
      hits INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      last_hit_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      mode TEXT NOT NULL DEFAULT 'economy',
      options_json TEXT NOT NULL DEFAULT '{}',
      kb_json TEXT NOT NULL DEFAULT '[]',
      total INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ai_batch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      idx INTEGER NOT NULL DEFAULT 0,
      topic TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      workflow_id INTEGER,
      error TEXT DEFAULT '',
      provider TEXT DEFAULT '',
      model TEXT DEFAULT '',
      tier TEXT DEFAULT '',
      cache_hit INTEGER NOT NULL DEFAULT 0,
      failed_over INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cached_tokens INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_call_log_created ON ai_call_log(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ai_batch_items_batch ON ai_batch_items(batch_id, status, idx);

    CREATE TABLE IF NOT EXISTS content_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT '',
      brief TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'drafting',
      post_id INTEGER,
      workflow_id INTEGER,
      draft_json TEXT NOT NULL DEFAULT '{}',
      media_json TEXT NOT NULL DEFAULT '{}',
      research_json TEXT NOT NULL DEFAULT '{}',
      qa_json TEXT NOT NULL DEFAULT '{}',
      channels_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      role TEXT NOT NULL,
      agent TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'message',
      content TEXT NOT NULL DEFAULT '',
      data_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_project_events_project ON project_events(project_id, id);

    CREATE INDEX IF NOT EXISTS idx_posts_status_created ON posts(status, is_featured DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_posts_category ON posts(category, content_type);
    CREATE INDEX IF NOT EXISTS idx_comments_post_id ON comments(post_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_knowledge_category ON knowledge_base(category, is_active);
    CREATE INDEX IF NOT EXISTS idx_contacts_status ON contacts(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publish_logs_status ON publish_logs(status, scheduled_at);
  `);
  try {
    const cols = db.prepare("PRAGMA table_info('posts')").all();
    if (!cols.some((c) => c.name === "audio_url")) {
      db.exec("ALTER TABLE posts ADD COLUMN audio_url TEXT DEFAULT ''");
    }
  } catch {
  }
  try {
    const mCols = db.prepare("PRAGMA table_info('ai_media_assets')").all();
    if (!mCols.some((c) => c.name === "review_status")) {
      db.exec("ALTER TABLE ai_media_assets ADD COLUMN review_status TEXT DEFAULT 'approved'");
    }
    if (!mCols.some((c) => c.name === "thai_summary")) {
      db.exec("ALTER TABLE ai_media_assets ADD COLUMN thai_summary TEXT DEFAULT ''");
    }
  } catch {
  }
  db.exec("DELETE FROM publish_logs WHERE mode = 'sandbox_ready' OR response_note LIKE '%\u0E08\u0E33\u0E25\u0E2D\u0E07%'");
  try {
    const migrated = db.prepare("SELECT value FROM settings WHERE key = 'dynamic_model_discovery_v1'").get();
    if (!migrated) {
      db.exec(`
        UPDATE settings SET value = ''
        WHERE key IN (
          'gemini_model', 'gemini_image_model', 'gemini_video_model',
          'claude_model', 'deepseek_model', 'openai_model',
          'vertex_veo_model', 'local_model'
        );
        INSERT OR REPLACE INTO settings (key, value) VALUES ('dynamic_model_discovery_v1', '1');
      `);
    }
  } catch {
  }
  seedIfEmpty();
  seedOmnichannelIfEmpty();
  seedSiteContentIfEmpty();
  try {
    const cols = db.prepare("PRAGMA table_info('channel_configs')").all();
    const add = (name, ddl) => {
      if (!cols.some((c) => c.name === name)) db.exec(`ALTER TABLE channel_configs ADD COLUMN ${ddl}`);
    };
    add("refresh_token", "refresh_token TEXT DEFAULT ''");
    add("token_expires_at", "token_expires_at TEXT DEFAULT ''");
    add("account_name", "account_name TEXT DEFAULT ''");
    add("connection_mode", "connection_mode TEXT DEFAULT ''");
    add("last_verified_at", "last_verified_at TEXT DEFAULT ''");
  } catch {
  }
  try {
    const cols = db.prepare("PRAGMA table_info('content_projects')").all();
    if (!cols.some((c) => c.name === "extra_json")) {
      db.exec("ALTER TABLE content_projects ADD COLUMN extra_json TEXT NOT NULL DEFAULT '{}'");
    }
  } catch {
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ai_learnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    created_at TEXT NOT NULL,
    summary TEXT NOT NULL,
    actions_json TEXT NOT NULL DEFAULT '[]'
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_pending (
    nonce TEXT PRIMARY KEY,
    channel_key TEXT NOT NULL,
    payload_enc TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`);
  ensureSlugSchema(db);
  backfillPostSlugs(db);
  upgradePlaintextSecretsToAes256Gcm();
}
var DEFAULT_SITE_CONFIG = {
  brandTitle: "\u0E04\u0E21\u0E04\u0E34\u0E14",
  brandSub: "by KOMKRIT",
  slogan: "\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C",
  heroSubtitle: "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u2022 \u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u2022 \u0E44\u0E2D\u0E40\u0E14\u0E35\u0E22 \u2022 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E04\u0E19\u0E41\u0E25\u0E30\u0E2A\u0E31\u0E07\u0E04\u0E21",
  heroQuote: "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E04\u0E37\u0E2D\u0E23\u0E32\u0E01\u0E10\u0E32\u0E19\u0E02\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E04\u0E19 \u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2D\u0E19\u0E32\u0E04\u0E15\u0E17\u0E35\u0E48\u0E14\u0E35\u0E01\u0E27\u0E48\u0E32",
  heroSignature: "Komkrit",
  heroImageUrl: "/images/hero-komkrit.jpg",
  authorName: "\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)",
  authorRole: "\u0E1C\u0E39\u0E49\u0E01\u0E48\u0E2D\u0E15\u0E31\u0E49\u0E07 \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT",
  authorBio: "\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E04\u0E19 \u0E2A\u0E31\u0E07\u0E04\u0E21 \u0E41\u0E25\u0E30\u0E2D\u0E19\u0E32\u0E04\u0E15\u0E17\u0E35\u0E48\u0E14\u0E35\u0E01\u0E27\u0E48\u0E32",
  authorQuote: "\u0E17\u0E38\u0E01\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E17\u0E35\u0E48\u0E41\u0E15\u0E01\u0E15\u0E48\u0E32\u0E07 \u0E04\u0E37\u0E2D\u0E08\u0E38\u0E14\u0E40\u0E23\u0E34\u0E48\u0E21\u0E15\u0E49\u0E19\u0E02\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E40\u0E1B\u0E25\u0E35\u0E48\u0E22\u0E19\u0E41\u0E1B\u0E25\u0E07 \u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E14\u0E35\u0E01\u0E27\u0E48\u0E32",
  authorImageUrl: "/images/author-komkrit.jpg",
  aboutVision: "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E04\u0E19\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E31\u0E07\u0E04\u0E21\u0E17\u0E35\u0E48\u0E14\u0E35\u0E44\u0E14\u0E49",
  aboutStory: "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT \u0E04\u0E37\u0E2D\u0E1E\u0E37\u0E49\u0E19\u0E17\u0E35\u0E48\u0E41\u0E2B\u0E48\u0E07\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14 \u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E41\u0E25\u0E30\u0E19\u0E27\u0E31\u0E15\u0E01\u0E23\u0E23\u0E21\u0E17\u0E35\u0E48\u0E21\u0E38\u0E48\u0E07\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E42\u0E22\u0E07\u0E42\u0E25\u0E01\u0E02\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E40\u0E17\u0E04\u0E42\u0E19\u0E42\u0E25\u0E22\u0E35 AI \u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E2D\u0E32\u0E0A\u0E35\u0E1E \u0E41\u0E25\u0E30\u0E04\u0E27\u0E32\u0E21\u0E23\u0E48\u0E27\u0E21\u0E21\u0E37\u0E2D\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E19\u0E32\u0E19\u0E32\u0E0A\u0E32\u0E15\u0E34\u0E40\u0E02\u0E49\u0E32\u0E14\u0E49\u0E27\u0E22\u0E01\u0E31\u0E19 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E42\u0E2D\u0E01\u0E32\u0E2A\u0E17\u0E35\u0E48\u0E08\u0E31\u0E1A\u0E15\u0E49\u0E2D\u0E07\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07\u0E43\u0E2B\u0E49\u0E01\u0E31\u0E1A\u0E1C\u0E39\u0E49\u0E40\u0E23\u0E35\u0E22\u0E19 \u0E04\u0E23\u0E39 \u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19 \u0E41\u0E25\u0E30\u0E2A\u0E31\u0E07\u0E04\u0E21\u0E44\u0E17\u0E22",
  featuredVideoUrl: "https://www.youtube.com/watch?v=VxQwQ9vQkkc",
  featuredVideoTitle: "\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C: \u0E21\u0E38\u0E21\u0E21\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48\u0E14\u0E49\u0E32\u0E19\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E40\u0E17\u0E04\u0E42\u0E19\u0E42\u0E25\u0E22\u0E35 \u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E2A\u0E31\u0E07\u0E04\u0E21\u0E44\u0E17\u0E22",
  featuredVideoDesc: "\u0E40\u0E08\u0E32\u0E30\u0E25\u0E36\u0E01\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E01\u0E32\u0E23\u0E19\u0E33\u0E40\u0E17\u0E04\u0E42\u0E19\u0E42\u0E25\u0E22\u0E35\u0E41\u0E25\u0E30 AI \u0E21\u0E32\u0E0A\u0E48\u0E27\u0E22\u0E22\u0E01\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E40\u0E23\u0E35\u0E22\u0E19\u0E23\u0E39\u0E49\u0E02\u0E2D\u0E07\u0E04\u0E23\u0E39 \u0E19\u0E31\u0E01\u0E40\u0E23\u0E35\u0E22\u0E19 \u0E41\u0E25\u0E30\u0E1C\u0E39\u0E49\u0E40\u0E23\u0E35\u0E22\u0E19\u0E17\u0E38\u0E01\u0E0A\u0E48\u0E27\u0E07\u0E27\u0E31\u0E22 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E42\u0E2D\u0E01\u0E32\u0E2A\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E17\u0E35\u0E48\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07",
  contactEmail: "contact@komkid.in.th",
  contactLocation: "\u0E08\u0E31\u0E07\u0E2B\u0E27\u0E31\u0E14\u0E20\u0E39\u0E40\u0E01\u0E47\u0E15 \u0E1B\u0E23\u0E30\u0E40\u0E17\u0E28\u0E44\u0E17\u0E22",
  socialX: "",
  socialYoutube: "https://www.youtube.com/watch?v=VxQwQ9vQkkc",
  socialFacebook: "",
  socialInstagram: "",
  socialLineOa: "",
  primaryDomain: "komkid.in.th",
  domains: [
    "komkid.in.th",
    "www.komkid.in.th",
    "api.komkid.in.th",
    "aiflow-wheat.vercel.app"
  ],
  seoTitle: "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT \u2014 \u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E41\u0E25\u0E30\u0E2A\u0E31\u0E07\u0E04\u0E21",
  seoDescription: "\u0E41\u0E1E\u0E25\u0E15\u0E1F\u0E2D\u0E23\u0E4C\u0E21\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E19\u0E27\u0E31\u0E15\u0E01\u0E23\u0E23\u0E21\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 AI \u0E41\u0E25\u0E30\u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E17\u0E31\u0E01\u0E29\u0E30\u0E41\u0E2B\u0E48\u0E07\u0E2D\u0E19\u0E32\u0E04\u0E15 \u0E42\u0E14\u0E22 \u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)"
};
function seedSiteContentIfEmpty() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const cfgRow = db.prepare("SELECT id FROM site_config WHERE id = 1").get();
  if (!cfgRow) {
    db.prepare("INSERT INTO site_config (id, config_json, updated_at) VALUES (1, ?, ?)").run(
      JSON.stringify(DEFAULT_SITE_CONFIG),
      now
    );
  }
  const projCount = db.prepare("SELECT COUNT(*) AS c FROM special_projects").get().c;
  if (projCount === 0) {
    db.prepare(
      `INSERT INTO special_projects (
        badge_label, title, subtitle, description, highlights_json, tags_json,
        cta_label, cta_url, status, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`
    ).run(
      "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29",
      "\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E20\u0E32\u0E29\u0E32\u0E41\u0E25\u0E30\u0E2D\u0E32\u0E0A\u0E35\u0E1E \u0E44\u0E17\u0E22-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32",
      "Thai-Myanmar Language and Vocational School",
      "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E04\u0E27\u0E32\u0E21\u0E23\u0E48\u0E27\u0E21\u0E21\u0E37\u0E2D\u0E14\u0E49\u0E32\u0E19\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E17\u0E31\u0E01\u0E29\u0E30\u0E20\u0E32\u0E29\u0E32\u0E41\u0E25\u0E30\u0E27\u0E34\u0E0A\u0E32\u0E0A\u0E35\u0E1E \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E22\u0E01\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E21\u0E32\u0E15\u0E23\u0E10\u0E32\u0E19\u0E01\u0E33\u0E25\u0E31\u0E07\u0E04\u0E19\u0E2D\u0E32\u0E40\u0E0B\u0E35\u0E22\u0E19 \u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E42\u0E22\u0E07\u0E42\u0E2D\u0E01\u0E32\u0E2A\u0E01\u0E32\u0E23\u0E40\u0E23\u0E35\u0E22\u0E19\u0E23\u0E39\u0E49\u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E22\u0E31\u0E48\u0E07\u0E22\u0E37\u0E19\u0E23\u0E30\u0E2B\u0E27\u0E48\u0E32\u0E07\u0E44\u0E17\u0E22\u0E41\u0E25\u0E30\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32",
      JSON.stringify([
        "\u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22-\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19\u0E41\u0E25\u0E30\u0E1A\u0E23\u0E34\u0E01\u0E32\u0E23\u0E21\u0E32\u0E15\u0E23\u0E10\u0E32\u0E19\u0E2A\u0E32\u0E01\u0E25",
        "\u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23\u0E27\u0E34\u0E0A\u0E32\u0E0A\u0E35\u0E1E\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E17\u0E32\u0E07\u0E17\u0E35\u0E48\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E42\u0E22\u0E07\u0E01\u0E31\u0E1A\u0E2A\u0E16\u0E32\u0E19\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E01\u0E32\u0E23\u0E08\u0E23\u0E34\u0E07",
        "\u0E40\u0E04\u0E23\u0E37\u0E2D\u0E02\u0E48\u0E32\u0E22\u0E04\u0E27\u0E32\u0E21\u0E23\u0E48\u0E27\u0E21\u0E21\u0E37\u0E2D\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E41\u0E25\u0E30\u0E20\u0E32\u0E04\u0E40\u0E2D\u0E01\u0E0A\u0E19\u0E44\u0E17\u0E22-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32"
      ]),
      JSON.stringify(["\u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23\u0E20\u0E32\u0E29\u0E32\u0E41\u0E25\u0E30\u0E2D\u0E32\u0E0A\u0E35\u0E1E", "\u0E04\u0E27\u0E32\u0E21\u0E23\u0E48\u0E27\u0E21\u0E21\u0E37\u0E2D\u0E44\u0E17\u0E22-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32"]),
      "\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14",
      "",
      now,
      now
    );
  }
}
function upgradePlaintextSecretsToAes256Gcm() {
  try {
    const rows = db.prepare("SELECT key, value FROM settings").all();
    const upd = db.prepare("UPDATE settings SET value = ? WHERE key = ?");
    for (const r of rows) {
      if (SECRET_SETTING_KEYS.has(r.key) && r.value && r.value.trim() && !isEncryptedSecret(r.value)) {
        upd.run(encryptSecretValue(r.value, r.key), r.key);
      }
    }
    const chRows = db.prepare("SELECT id, channel_key, access_token FROM channel_configs WHERE access_token != ''").all();
    const updCh = db.prepare("UPDATE channel_configs SET access_token = ? WHERE id = ?");
    for (const ch of chRows) {
      if (ch.access_token && ch.access_token.trim() && !isEncryptedSecret(ch.access_token)) {
        updCh.run(
          encryptSecretValue(ch.access_token, `channel:${ch.channel_key}`),
          ch.id
        );
      }
    }
  } catch {
  }
}
function seedOmnichannelIfEmpty() {
  const chCount = db.prepare("SELECT COUNT(*) as c FROM channel_configs").get().c;
  if (chCount === 0) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const ins = db.prepare(`
      INSERT INTO channel_configs (
        channel_key, channel_name, handle_or_url, enabled, auto_publish,
        access_token, target_id, webhook_url, updated_at
      ) VALUES (?, ?, '', 1, 0, '', '', '', ?)
    `);
    for (const [key, name] of [
      ["youtube", "YouTube"],
      ["facebook", "Facebook"],
      ["tiktok", "TikTok"],
      ["line_oa", "LINE OA"],
      ["x_twitter", "X (Twitter)"],
      ["instagram", "Instagram"],
      ["website_blog", "Website / Blog"],
      ["email_newsletter", "Email / Newsletter"]
    ]) {
      ins.run(key, name, now);
    }
  }
}
function seedIfEmpty() {
  const seededFlag = db.prepare("SELECT value FROM settings WHERE key = 'initial_seed_done'").get();
  if (seededFlag?.value === "1") return;
  const countRow = db.prepare("SELECT COUNT(*) as cnt FROM posts").get();
  if (countRow && countRow.cnt > 0) {
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('initial_seed_done', '1')"
    ).run();
    return;
  }
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('initial_seed_done', '1')"
  ).run();
  const setSetting = db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`);
  setSetting.run("ai_provider", "auto");
  setSetting.run("gemini_model", "");
  setSetting.run("gemini_api_key", process.env.GEMINI_API_KEY || "");
  setSetting.run("local_endpoint", "http://localhost:1234/v1");
  setSetting.run("local_model", "");
  setSetting.run("dynamic_model_discovery_v1", "1");
}

// server/aiEngine.ts
import crypto3 from "node:crypto";

// server/knowledge.ts
var STOP = new Set(
  [
    "\u0E17\u0E35\u0E48",
    "\u0E02\u0E2D\u0E07",
    "\u0E41\u0E25\u0E30",
    "\u0E43\u0E19",
    "\u0E01\u0E32\u0E23",
    "\u0E04\u0E27\u0E32\u0E21",
    "\u0E40\u0E1B\u0E47\u0E19",
    "\u0E44\u0E14\u0E49",
    "\u0E21\u0E35",
    "\u0E43\u0E2B\u0E49",
    "\u0E08\u0E30",
    "\u0E44\u0E1B",
    "\u0E21\u0E32",
    "\u0E01\u0E31\u0E1A",
    "\u0E41\u0E15\u0E48",
    "\u0E2B\u0E23\u0E37\u0E2D",
    "\u0E01\u0E47",
    "\u0E27\u0E48\u0E32",
    "\u0E19\u0E35\u0E49",
    "\u0E19\u0E31\u0E49\u0E19",
    "\u0E42\u0E14\u0E22",
    "\u0E0B\u0E36\u0E48\u0E07",
    "\u0E40\u0E1E\u0E37\u0E48\u0E2D",
    "\u0E08\u0E32\u0E01",
    "\u0E14\u0E49\u0E27\u0E22",
    "\u0E2D\u0E22\u0E48\u0E32\u0E07",
    "\u0E46",
    "the",
    "a",
    "an",
    "and",
    "or",
    "of",
    "to",
    "in",
    "for",
    "on",
    "with",
    "is",
    "are"
  ].map((s) => s.normalize("NFC"))
);
var segmenter = null;
function getSegmenter() {
  if (segmenter !== null) return segmenter;
  try {
    segmenter = new Intl.Segmenter("th", { granularity: "word" });
  } catch {
    segmenter = null;
  }
  return segmenter;
}
function tokenize(text) {
  const norm = String(text || "").normalize("NFC").toLowerCase();
  const seg = getSegmenter();
  const out = [];
  if (seg) {
    for (const part of seg.segment(norm)) {
      if (!part.isWordLike) continue;
      const w = part.segment.trim();
      if (w.length < 2 || STOP.has(w)) continue;
      out.push(w);
    }
  } else {
    for (const w of norm.split(/[^\p{L}\p{N}\p{M}]+/u)) {
      if (w.length >= 2 && !STOP.has(w)) out.push(w);
    }
  }
  return out;
}
function rankDocuments(docs, query, limit = 6) {
  const qTokens = Array.from(new Set(tokenize(query)));
  const N = Math.max(docs.length, 1);
  const prepared = docs.map((d) => ({
    item: d,
    title: tokenize(d.title),
    summary: tokenize(d.summary),
    body: tokenize(d.content)
  }));
  const df = /* @__PURE__ */ new Map();
  for (const q of qTokens) {
    let n = 0;
    for (const p of prepared) {
      if (p.title.includes(q) || p.summary.includes(q) || p.body.includes(q)) n += 1;
    }
    df.set(q, n);
  }
  const scored = prepared.map((p) => {
    let score = 0;
    for (const q of qTokens) {
      const idf = Math.log(1 + (N - (df.get(q) || 0) + 0.5) / ((df.get(q) || 0) + 0.5));
      const tf = (arr) => {
        let c = 0;
        for (const t of arr) if (t === q || q.length >= 3 && (t.includes(q) || q.includes(t) && t.length >= 3)) c += 1;
        return c;
      };
      const inTitle = tf(p.title);
      const inSummary = tf(p.summary);
      const inBody = tf(p.body);
      const weighted = inTitle * 4 + inSummary * 2 + Math.min(inBody, 5);
      if (weighted > 0) score += idf * (weighted / (weighted + 1.2));
    }
    return { item: p.item, score };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}
function selectKnowledge(docs, query, limit = 6) {
  const ranked = rankDocuments(docs, query, docs.length);
  const matches = ranked.filter((r) => r.score > 0).slice(0, limit).map((r) => r.item);
  const brand = docs.find((d) => d.category === "brand_guideline");
  const picked = [...matches];
  if (brand && !picked.includes(brand)) picked.unshift(brand);
  if (picked.length === 0) return docs.slice(0, Math.min(limit, 3));
  return picked.slice(0, limit);
}
function loadActiveKnowledge() {
  return db.prepare(
    "SELECT id, title, category, summary, content, source_ref FROM knowledge_base WHERE is_active = 1 ORDER BY id ASC"
  ).all();
}
function searchKnowledge(query, limit = 6) {
  return selectKnowledge(loadActiveKnowledge(), query, limit);
}

// server/text.ts
var EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}]/gu;
function stripEmoji(text) {
  return text.replace(EMOJI_RE, "").replace(/[ \t]{2,}/g, " ").replace(/ +([,.!?])/g, "$1");
}

// server/aiEngine.ts
import { GoogleGenAI as GoogleGenAI2 } from "@google/genai";

// server/mediaEngine.ts
import fs3 from "node:fs";
import path3 from "node:path";
import { execFile as execFile2, execFileSync } from "node:child_process";
import { promisify as promisify2 } from "node:util";
import { GoogleGenAI } from "@google/genai";

// server/cloudSync.ts
import crypto2 from "node:crypto";
var BLOB_API_BASE = "https://blob.vercel-storage.com";
var currentLoadedBlobPath = "";
var lastCheckAt = 0;
var blobWriteSuspended = false;
var blobSuspendedRetryAfter = 0;
var hasUnsyncedLocalMutations = false;
var lastPersistError = "";
function getBlobToken() {
  return (process.env.BLOB_READ_WRITE_TOKEN || "").trim();
}
function isCloudSyncEnabled() {
  return IS_SERVERLESS && Boolean(getBlobToken());
}
function deriveEncryptionKey(token) {
  return crypto2.createHash("sha256").update(`komkrit-sqlite-v1:${token}`).digest();
}
function encryptBuffer(plain, token) {
  const key = deriveEncryptionKey(token);
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}
function decryptBuffer(packed, token) {
  if (packed.length < 29) {
    throw new Error("Invalid encrypted DB snapshot");
  }
  const key = deriveEncryptionKey(token);
  const iv = packed.subarray(0, 12);
  const tag = packed.subarray(12, 28);
  const ciphertext = packed.subarray(28);
  const decipher = crypto2.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
var STATE_PATH = "state/komkrit-db.enc";
var CHECK_INTERVAL_MS = 45e3;
var loadedEtag = "";
var lastWriteOk = null;
function blobBaseUrl(token) {
  const m = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(token);
  return m ? `https://${m[1].toLowerCase()}.public.blob.vercel-storage.com` : "";
}
function stateUrl(token) {
  const base = blobBaseUrl(token);
  return base ? `${base}/${STATE_PATH}` : "";
}
async function syncDatabaseBeforeRequest(forceCheck = false) {
  if (!isCloudSyncEnabled()) return;
  if (hasUnsyncedLocalMutations && blobWriteSuspended) return;
  const token = getBlobToken();
  const url = stateUrl(token);
  if (!url) return;
  const now = Date.now();
  if (!forceCheck && currentLoadedBlobPath && now - lastCheckAt < CHECK_INTERVAL_MS) return;
  lastCheckAt = now;
  const headers = {};
  if (loadedEtag) headers["If-None-Match"] = loadedEtag;
  let dl;
  try {
    dl = await fetch(`${url}?v=${now}`, { cache: "no-store", headers, signal: AbortSignal.timeout(1e4) });
  } catch {
    return;
  }
  if (dl.status === 304) return;
  if (dl.status === 404) {
    if (!currentLoadedBlobPath && !blobWriteSuspended) await persistDatabaseToCloud();
    return;
  }
  if (!dl.ok) return;
  const etag = dl.headers.get("etag") || "";
  const encryptedBytes = Buffer.from(await dl.arrayBuffer());
  if (etag && etag === loadedEtag) return;
  const sqliteBytes = decryptBuffer(encryptedBytes, token);
  let memVaultTs = 0;
  let memSettingsRows = [];
  try {
    const tsRow = db.prepare("SELECT value FROM settings WHERE key = '_vault_updated_at'").get();
    memVaultTs = Number(tsRow?.value || "0") || 0;
    if (memVaultTs > 0) {
      memSettingsRows = db.prepare("SELECT key, value FROM settings").all();
    }
  } catch {
  }
  reloadDatabaseFromSnapshotBuffer(sqliteBytes);
  if (memVaultTs > 0 && memSettingsRows.length > 0) {
    try {
      const snapTsRow = db.prepare("SELECT value FROM settings WHERE key = '_vault_updated_at'").get();
      const snapVaultTs = Number(snapTsRow?.value || "0") || 0;
      if (memVaultTs > snapVaultTs) {
        const setStmt = db.prepare(
          "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)"
        );
        for (const r of memSettingsRows) {
          setStmt.run(r.key, r.value);
        }
      }
    } catch {
    }
  }
  loadedEtag = etag;
  currentLoadedBlobPath = STATE_PATH;
  hasUnsyncedLocalMutations = false;
}
async function persistDatabaseToCloud() {
  if (!isCloudSyncEnabled()) return true;
  const now = Date.now();
  hasUnsyncedLocalMutations = true;
  if (blobWriteSuspended && now < blobSuspendedRetryAfter) {
    return false;
  }
  const token = getBlobToken();
  const sqliteBytes = exportDatabaseSnapshotBuffer();
  const encryptedBytes = encryptBuffer(sqliteBytes, token);
  let putRes;
  try {
    putRes = await fetch(`${BLOB_API_BASE}/${STATE_PATH}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "x-api-version": "7",
        "x-content-type": "application/octet-stream",
        "x-add-random-suffix": "0",
        "x-allow-overwrite": "1",
        "x-cache-control-max-age": "60"
      },
      body: new Uint8Array(encryptedBytes),
      signal: AbortSignal.timeout(2e4)
    });
  } catch (err) {
    lastPersistError = err.message;
    lastWriteOk = false;
    return false;
  }
  if (putRes.ok) {
    blobWriteSuspended = false;
    blobSuspendedRetryAfter = 0;
    hasUnsyncedLocalMutations = false;
    currentLoadedBlobPath = STATE_PATH;
    loadedEtag = "";
    lastCheckAt = Date.now();
    lastWriteOk = true;
    lastPersistError = "";
    probeCache = null;
    return true;
  }
  blobWriteSuspended = true;
  blobSuspendedRetryAfter = Date.now() + 5 * 60 * 1e3;
  lastWriteOk = false;
  try {
    const body = await putRes.json();
    lastPersistError = String(body?.error?.code || body?.error?.message || `HTTP ${putRes.status}`);
  } catch {
    lastPersistError = `HTTP ${putRes.status}`;
  }
  probeCache = null;
  return false;
}
var probeCache = null;
function describeStoreError(code) {
  return code === "store_suspended" ? "\u0E17\u0E35\u0E48\u0E40\u0E01\u0E47\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25 Vercel Blob \u0E16\u0E39\u0E01\u0E23\u0E30\u0E07\u0E31\u0E1A \u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E19 Vercel \u0E08\u0E30\u0E2B\u0E32\u0E22\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E23\u0E30\u0E1A\u0E1A\u0E23\u0E35\u0E2A\u0E15\u0E32\u0E23\u0E4C\u0E15" : `\u0E17\u0E35\u0E48\u0E40\u0E01\u0E47\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25 Vercel Blob \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E01\u0E32\u0E23\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01 (${code})`;
}
async function getStorageStatus() {
  if (!isCloudSyncEnabled()) {
    return IS_SERVERLESS ? { persistent: false, runtime: "vercel-blob", reason: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 BLOB_READ_WRITE_TOKEN \u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E08\u0E30\u0E2B\u0E32\u0E22\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E23\u0E30\u0E1A\u0E1A\u0E23\u0E35\u0E2A\u0E15\u0E32\u0E23\u0E4C\u0E15" } : { persistent: true, runtime: "disk", reason: "" };
  }
  if (lastWriteOk === false) {
    return { persistent: false, runtime: "vercel-blob", reason: describeStoreError(lastPersistError) };
  }
  const now = Date.now();
  if (probeCache && now - probeCache.at < 6e4) return probeCache.value;
  let value = { persistent: true, runtime: "vercel-blob", reason: "" };
  if (lastWriteOk === null) {
    try {
      const url = stateUrl(getBlobToken());
      const res = await fetch(`${url}?v=${now}`, {
        method: "HEAD",
        cache: "no-store",
        signal: AbortSignal.timeout(8e3)
      });
      if (res.status !== 404 && !res.ok) {
        value = {
          persistent: false,
          runtime: "vercel-blob",
          reason: describeStoreError(String(res.status))
        };
      }
    } catch (err) {
      value = { persistent: false, runtime: "vercel-blob", reason: `\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E17\u0E35\u0E48\u0E40\u0E01\u0E47\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}` };
    }
  }
  probeCache = { at: now, value };
  return value;
}
async function uploadMediaToCloudBlob(buffer, filename, mimeType) {
  const token = getBlobToken();
  if (!IS_SERVERLESS || !token) return null;
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "-");
  const pathname = `media/${Date.now()}-${safeName}`;
  const res = await fetch(`${BLOB_API_BASE}/${pathname}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "x-api-version": "7",
      "x-content-type": mimeType || "application/octet-stream",
      "x-add-random-suffix": "0"
    },
    body: new Uint8Array(buffer)
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.url || null;
}
async function deleteMediaFromCloudBlob(blobUrl) {
  const token = getBlobToken();
  if (!token || !blobUrl || !blobUrl.includes("blob.vercel-storage.com")) return;
  try {
    await fetch(`${BLOB_API_BASE}/delete`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "x-api-version": "7",
        "content-type": "application/json"
      },
      body: JSON.stringify({ urls: [blobUrl] })
    });
  } catch {
  }
}

// server/modelRegistry.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile);
var CACHE_TTL_MS = 3 * 60 * 1e3;
var catalogCache = /* @__PURE__ */ new Map();
function invalidateModelCatalogCache(provider) {
  if (!provider) {
    catalogCache.clear();
    return;
  }
  for (const key of catalogCache.keys()) {
    if (key.startsWith(`${provider}:`)) {
      catalogCache.delete(key);
    }
  }
}
function fingerprintSecret(secret) {
  if (!secret) return "none";
  let hash = 2166136261;
  for (let i = 0; i < secret.length; i++) {
    hash ^= secret.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
function sanitizeSecretInError(raw, secret) {
  let msg = String(raw || "\u0E44\u0E21\u0E48\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E14\u0E36\u0E07\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E21\u0E40\u0E14\u0E25\u0E08\u0E32\u0E01 API \u0E44\u0E14\u0E49");
  if (secret && secret.trim().length > 6) {
    msg = msg.split(secret.trim()).join("***");
  }
  return msg;
}
function emptyCatalog(provider, connected = false, error) {
  return {
    provider,
    connected,
    fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
    ...error ? { error } : {},
    textModels: [],
    imageModels: [],
    videoModels: [],
    ttsModels: [],
    voices: []
  };
}
function scoreModelRecency(id) {
  const lower = id.toLowerCase();
  const verMatch = lower.match(/(?:^|[-_])(\d+(?:\.\d+)?)(?:[-_]|$)/) || lower.match(/(\d+(?:\.\d+)?)/);
  const majorMinor = verMatch ? parseFloat(verMatch[1]) : 0;
  let dateScore = 0;
  const isoDate = lower.match(/(20\d{2})-(\d{2})-(\d{2})/);
  const compactDate = lower.match(/(20\d{2})(\d{2})(\d{2})/);
  if (isoDate) {
    dateScore = parseInt(`${isoDate[1]}${isoDate[2]}${isoDate[3]}`, 10) / 1e9;
  } else if (compactDate) {
    dateScore = parseInt(`${compactDate[1]}${compactDate[2]}${compactDate[3]}`, 10) / 1e9;
  }
  let tierAdjust = 0;
  if (/-flash\b/.test(lower) && !/lite|8b/.test(lower)) tierAdjust += 0.04;
  if (/-pro\b/.test(lower)) tierAdjust += 0.03;
  if (/latest/.test(lower)) tierAdjust += 0.02;
  if (/lite|mini|nano|8b/.test(lower)) tierAdjust -= 0.02;
  if (/exp|tuning|legacy|001$/.test(lower)) tierAdjust -= 0.03;
  return majorMinor * 10 + tierAdjust + dateScore;
}
async function fetchGeminiLiveCatalog(apiKeyOverride, forceRefresh = false) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  if (!apiKey) {
    return emptyCatalog("gemini", false);
  }
  const cacheKey = `gemini:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const allRawModels = [];
    let pageToken = "";
    for (let page = 0; page < 4; page++) {
      const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
      url.searchParams.set("pageSize", "200");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const resp = await fetch(url.toString(), {
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(1e4)
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(
          data?.error?.message || `Google Gemini Models API HTTP ${resp.status}`
        );
      }
      if (Array.isArray(data?.models)) {
        allRawModels.push(...data.models);
      }
      if (data?.nextPageToken) {
        pageToken = String(data.nextPageToken);
      } else {
        break;
      }
    }
    const textModels = [];
    const imageModels = [];
    const videoModels = [];
    const ttsModels = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of allRawModels) {
      const rawName = String(raw?.name || "");
      const id = rawName.replace(/^models\//, "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const methods = Array.isArray(raw?.supportedGenerationMethods) ? raw.supportedGenerationMethods.map(String) : [];
      const displayName = String(raw?.displayName || "").trim();
      const label = displayName && displayName.toLowerCase() !== id.toLowerCase() ? `${displayName} (${id})` : id;
      if (/^(embedding|text-embedding|gemini-embedding|aqa|chat-bison|text-bison|codechat-bison|learnlm|gemma-)/i.test(
        id
      )) {
        continue;
      }
      if (methods.length > 0 && methods.every((m) => m === "embedContent" || m === "countTokens" || m === "embedText")) {
        continue;
      }
      const item = {
        id,
        label,
        supportedMethods: methods
      };
      const isVideo = methods.includes("predictLongRunning") || /(^veo|-video|omni)/i.test(id);
      const isTts = /(tts|speech)/i.test(id);
      const isImage = !isVideo && !isTts && (/(^imagen|-image|banana)/i.test(id) || methods.includes("predict") && !/embed|veo|video|tts|audio/i.test(id));
      if (isVideo) {
        videoModels.push(item);
      } else if (isImage) {
        imageModels.push(item);
      } else if (isTts) {
        ttsModels.push(item);
      } else if ((methods.includes("generateContent") || methods.includes("createInteraction")) && !/(native-audio|live-|robotics|computer-use)/i.test(id)) {
        textModels.push(item);
      }
    }
    const byNewest = (a, b) => scoreModelRecency(b.id) - scoreModelRecency(a.id);
    textModels.sort(byNewest);
    imageModels.sort(byNewest);
    videoModels.sort(byNewest);
    ttsModels.sort(byNewest);
    const catalog = {
      provider: "gemini",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels,
      imageModels,
      videoModels,
      ttsModels
    };
    catalogCache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      catalog
    });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "gemini",
      true,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function getGeminiModelMethods(apiKey, modelId) {
  const cat2 = await fetchGeminiLiveCatalog(apiKey, false);
  const all = [
    ...cat2.textModels,
    ...cat2.imageModels,
    ...cat2.videoModels,
    ...cat2.ttsModels
  ];
  const found = all.find((m) => m.id === modelId);
  return found?.supportedMethods || [];
}
async function fetchClaudeLiveCatalog(apiKeyOverride, forceRefresh = false) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("claude_api_key", "ANTHROPIC_API_KEY");
  if (!apiKey) {
    return emptyCatalog("claude", false);
  }
  const cacheKey = `claude:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const resp = await fetch("https://api.anthropic.com/v1/models?limit=100", {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      signal: AbortSignal.timeout(1e4)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(
        data?.error?.message || `Anthropic Models API HTTP ${resp.status}`
      );
    }
    const list = Array.isArray(data?.data) ? data.data : [];
    const claudeFamilyRank = (id) => {
      const lower = id.toLowerCase();
      if (/sonnet/.test(lower)) return 3;
      if (/opus/.test(lower)) return 2;
      if (/haiku/.test(lower)) return 1;
      return 0;
    };
    list.sort((a, b) => {
      const ra = claudeFamilyRank(String(a?.id || ""));
      const rb = claudeFamilyRank(String(b?.id || ""));
      if (ra !== rb) return rb - ra;
      const ta = Date.parse(String(a?.created_at || "")) || 0;
      const tb = Date.parse(String(b?.created_at || "")) || 0;
      return tb - ta;
    });
    const textModels = list.filter((m) => m?.id).map((m) => {
      const id = String(m.id).trim();
      const name = String(m.display_name || "").trim();
      return {
        id,
        label: name && name.toLowerCase() !== id.toLowerCase() ? `${name} (${id})` : id,
        createdAt: m.created_at
      };
    });
    const catalog = {
      provider: "claude",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels,
      imageModels: [],
      videoModels: [],
      ttsModels: []
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "claude",
      true,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function fetchDeepSeekLiveCatalog(apiKeyOverride, forceRefresh = false) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("deepseek_api_key", "DEEPSEEK_API_KEY");
  if (!apiKey) {
    return emptyCatalog("deepseek", false);
  }
  const cacheKey = `deepseek:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const resp = await fetch("https://api.deepseek.com/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(1e4)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(
        data?.error?.message || `DeepSeek Models API HTTP ${resp.status}`
      );
    }
    const list = Array.isArray(data?.data) ? data.data : [];
    list.sort((a, b) => (Number(b?.created) || 0) - (Number(a?.created) || 0));
    const textModels = list.filter((m) => m?.id).map((m) => ({
      id: String(m.id).trim(),
      label: String(m.id).trim(),
      createdAt: m.created
    }));
    const catalog = {
      provider: "deepseek",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels,
      imageModels: [],
      videoModels: [],
      ttsModels: []
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "deepseek",
      true,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function fetchOpenAiLiveCatalog(apiKeyOverride, forceRefresh = false) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("openai_api_key", "OPENAI_API_KEY");
  if (!apiKey) {
    return emptyCatalog("openai", false);
  }
  const cacheKey = `openai:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const resp = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(1e4)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(
        data?.error?.message || `OpenAI Models API HTTP ${resp.status}`
      );
    }
    const list = Array.isArray(data?.data) ? data.data : [];
    list.sort((a, b) => (Number(b?.created) || 0) - (Number(a?.created) || 0));
    const textModels = [];
    const imageModels = [];
    const ttsModels = [];
    const seen = /* @__PURE__ */ new Set();
    for (const m of list) {
      const id = String(m?.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (id.startsWith("ft:")) continue;
      const option = {
        id,
        label: id,
        createdAt: m.created
      };
      if (/(image|dall-e)/i.test(id)) {
        imageModels.push(option);
      } else if (/(^tts-|tts$|-tts)/i.test(id)) {
        ttsModels.push(option);
      } else if (/^(gpt-|o[1-9]|chatgpt-)/i.test(id) && !/(realtime|audio|transcribe|diarize|whisper|embedding|moderation|instruct|babbage|davinci|codex|computer-use|search|deep-research|healthcare|^gpt-live)/i.test(
        id
      )) {
        textModels.push(option);
      }
    }
    textModels.sort((a, b) => {
      const aPro = /-pro(\b|-)/i.test(a.id) ? 1 : 0;
      const bPro = /-pro(\b|-)/i.test(b.id) ? 1 : 0;
      if (aPro !== bPro) return aPro - bPro;
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
    const catalog = {
      provider: "openai",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels,
      imageModels,
      videoModels: [],
      ttsModels
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "openai",
      true,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function resolveVertexTokenForDiscovery(overrideToken) {
  if (overrideToken?.trim()) return overrideToken.trim();
  const configured = getSettingValue("vertex_access_token", "GOOGLE_OAUTH_ACCESS_TOKEN");
  if (configured) return configured;
  if (!IS_SERVERLESS) {
    try {
      const { stdout } = await execFileAsync(
        "gcloud",
        ["auth", "application-default", "print-access-token"],
        { timeout: 3500 }
      );
      if (stdout && stdout.trim().length > 20) return stdout.trim();
    } catch {
    }
  }
  return "";
}
async function fetchVertexVeoLiveCatalog(params, forceRefresh = false) {
  const projectId = params?.projectId?.trim() || getSettingValue("vertex_project_id", "GOOGLE_CLOUD_PROJECT");
  const location = params?.location?.trim() || getSettingValue("vertex_location", "GOOGLE_CLOUD_LOCATION") || "us-central1";
  const accessToken = projectId ? await resolveVertexTokenForDiscovery(params?.accessToken) : "";
  if (!projectId || !accessToken) {
    const geminiCat = await fetchGeminiLiveCatalog(void 0, forceRefresh);
    if (geminiCat.connected && geminiCat.videoModels.length > 0) {
      return {
        provider: "vertex_veo",
        connected: true,
        fetchedAt: geminiCat.fetchedAt,
        textModels: [],
        imageModels: [],
        videoModels: geminiCat.videoModels,
        ttsModels: []
      };
    }
    return emptyCatalog("vertex_veo", false);
  }
  const cacheKey = `vertex_veo:${projectId}:${location}:${fingerprintSecret(accessToken)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const url = `https://${location}-aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=100`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(1e4)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(
        data?.error?.message || `Vertex AI Publisher Models HTTP ${resp.status}`
      );
    }
    const rawModels = Array.isArray(data?.publisherModels) ? data.publisherModels : [];
    const videoModels = [];
    const seen = /* @__PURE__ */ new Set();
    for (const m of rawModels) {
      const rawName = String(m?.name || "");
      const id = rawName.replace(/^publishers\/google\/models\//, "").trim();
      if (!id || seen.has(id)) continue;
      if (/(^veo|video)/i.test(id)) {
        seen.add(id);
        videoModels.push({
          id,
          label: id
        });
      }
    }
    const geminiCat = await fetchGeminiLiveCatalog(void 0, false);
    for (const vm of geminiCat.videoModels) {
      if (!seen.has(vm.id)) {
        seen.add(vm.id);
        videoModels.push(vm);
      }
    }
    videoModels.sort((a, b) => scoreModelRecency(b.id) - scoreModelRecency(a.id));
    const catalog = {
      provider: "vertex_veo",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels: [],
      imageModels: [],
      videoModels,
      ttsModels: []
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "vertex_veo",
      true,
      sanitizeSecretInError(err.message, accessToken)
    );
  }
}
async function fetchElevenLabsLiveCatalog(apiKeyOverride, forceRefresh = false) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY");
  if (!apiKey) {
    return emptyCatalog("elevenlabs", false);
  }
  const cacheKey = `elevenlabs:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const [modelsResp, voicesResp] = await Promise.all([
      fetch("https://api.elevenlabs.io/v1/models", {
        headers: { "xi-api-key": apiKey },
        signal: AbortSignal.timeout(1e4)
      }),
      fetch("https://api.elevenlabs.io/v1/voices", {
        headers: { "xi-api-key": apiKey },
        signal: AbortSignal.timeout(1e4)
      })
    ]);
    if (!modelsResp.ok) {
      throw new Error(`ElevenLabs Models API HTTP ${modelsResp.status}`);
    }
    const rawModels = await modelsResp.json();
    const ttsList = (Array.isArray(rawModels) ? rawModels : []).filter(
      (m) => m?.model_id && m?.can_do_text_to_speech !== false
    );
    ttsList.sort((a, b) => {
      const aTh = Array.isArray(a?.languages) && a.languages.some((l) => l?.language_id === "th") ? 1 : 0;
      const bTh = Array.isArray(b?.languages) && b.languages.some((l) => l?.language_id === "th") ? 1 : 0;
      if (bTh !== aTh) return bTh - aTh;
      return scoreModelRecency(String(b.model_id)) - scoreModelRecency(String(a.model_id));
    });
    const ttsModels = ttsList.map((m) => ({
      id: String(m.model_id).trim(),
      label: m.name ? `${m.name} (${m.model_id})` : String(m.model_id)
    }));
    let voices = [];
    if (voicesResp.ok) {
      const vData = await voicesResp.json();
      const rawVoices = Array.isArray(vData?.voices) ? vData.voices : [];
      voices = rawVoices.filter((v) => v?.voice_id).map((v) => ({
        id: String(v.voice_id).trim(),
        label: v.name ? `${v.name}${v.category ? ` \u2022 ${v.category}` : ""}` : String(v.voice_id)
      }));
    }
    const catalog = {
      provider: "elevenlabs",
      connected: true,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels: [],
      imageModels: [],
      videoModels: [],
      ttsModels,
      voices
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "elevenlabs",
      true,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function fetchOpenAiCompatibleLiveCatalog(params, forceRefresh = false, explicitProbe = false) {
  const endpoint = (params?.endpoint?.trim() || getSettingValue("local_endpoint")).replace(/\/$/, "");
  const apiKey = params?.apiKey?.trim() || getSettingValue("local_api_key");
  if (!endpoint) {
    return emptyCatalog("openai_compatible", false);
  }
  if (IS_SERVERLESS && !explicitProbe && /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(endpoint)) {
    return emptyCatalog("openai_compatible", false);
  }
  const cacheKey = `openai_compatible:${endpoint}:${fingerprintSecret(apiKey)}`;
  if (!forceRefresh) {
    const hit = catalogCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.catalog;
  }
  try {
    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const resp = await fetch(`${endpoint}/models`, {
      headers,
      signal: AbortSignal.timeout(3500)
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const rawList = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const textModels = rawList.map((m) => String(m?.id || m?.name || "").trim()).filter(Boolean).map((id) => ({ id, label: id }));
    const catalog = {
      provider: "openai_compatible",
      connected: textModels.length > 0,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      textModels,
      imageModels: [],
      videoModels: [],
      ttsModels: []
    };
    catalogCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, catalog });
    return catalog;
  } catch (err) {
    return emptyCatalog(
      "openai_compatible",
      false,
      sanitizeSecretInError(err.message, apiKey)
    );
  }
}
async function fetchAllConfiguredLiveModels(forceRefresh = false) {
  const [
    gemini,
    claude,
    deepseek,
    openai,
    vertexVeo,
    elevenlabs,
    openaiCompatible
  ] = await Promise.all([
    fetchGeminiLiveCatalog(void 0, forceRefresh),
    fetchClaudeLiveCatalog(void 0, forceRefresh),
    fetchDeepSeekLiveCatalog(void 0, forceRefresh),
    fetchOpenAiLiveCatalog(void 0, forceRefresh),
    fetchVertexVeoLiveCatalog(void 0, forceRefresh),
    fetchElevenLabsLiveCatalog(void 0, forceRefresh),
    fetchOpenAiCompatibleLiveCatalog(void 0, forceRefresh, false)
  ]);
  return {
    fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
    providers: {
      gemini,
      claude,
      deepseek,
      openai,
      vertex_veo: vertexVeo,
      elevenlabs,
      openai_compatible: openaiCompatible
    }
  };
}
async function fetchSingleProviderLiveCatalog(params) {
  const force = params.forceRefresh ?? true;
  switch (params.provider) {
    case "gemini":
      return fetchGeminiLiveCatalog(params.apiKey, force);
    case "claude":
      return fetchClaudeLiveCatalog(params.apiKey, force);
    case "deepseek":
      return fetchDeepSeekLiveCatalog(params.apiKey, force);
    case "openai":
      return fetchOpenAiLiveCatalog(params.apiKey, force);
    case "vertex_veo":
      return fetchVertexVeoLiveCatalog(
        {
          projectId: params.projectId,
          location: params.location,
          accessToken: params.apiKey
        },
        force
      );
    case "elevenlabs":
      return fetchElevenLabsLiveCatalog(params.apiKey, force);
    case "openai_compatible":
      return fetchOpenAiCompatibleLiveCatalog(
        { endpoint: params.endpoint, apiKey: params.apiKey },
        force,
        true
      );
  }
}
async function resolveLatestModel(params) {
  const candidate = (params.requestedModel || "").trim();
  const normalizedCandidate = candidate === "auto" || candidate === "auto_latest" ? "" : candidate;
  const catalog = await fetchSingleProviderLiveCatalog({
    provider: params.provider,
    apiKey: params.apiKeyOverride,
    forceRefresh: false
  });
  const bucket = params.capability === "image" ? catalog.imageModels : params.capability === "video" ? catalog.videoModels : params.capability === "tts" ? catalog.ttsModels : catalog.textModels;
  if (normalizedCandidate && bucket.some((m) => m.id === normalizedCandidate)) {
    return normalizedCandidate;
  }
  if (bucket.length > 0) {
    return bucket[0].id;
  }
  if (normalizedCandidate) {
    return normalizedCandidate;
  }
  const detail = catalog.error ? ` (${catalog.error})` : "";
  throw new Error(
    `\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E21\u0E40\u0E14\u0E25\u0E1B\u0E23\u0E30\u0E40\u0E20\u0E17 ${params.capability} \u0E08\u0E32\u0E01 API \u0E02\u0E2D\u0E07\u0E04\u0E48\u0E32\u0E22 ${params.provider} \u0E42\u0E14\u0E22\u0E15\u0E23\u0E07${detail} \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E27\u0E48\u0E32 API Key \u0E21\u0E35\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E42\u0E21\u0E40\u0E14\u0E25\u0E1B\u0E23\u0E30\u0E40\u0E20\u0E17\u0E19\u0E35\u0E49`
  );
}
function pickEconomyModelId(ids) {
  const exclude = /(^|[-_/.])o\d|pro\b|opus|sonnet|ultra|reasoner|think|preview|exp\b|experimental|image|imagen|veo|tts|audio|live|vision|embed|search|realtime|transcribe|codex|moderation|dall|whisper|computer|robotics|gemma|learnlm/i;
  const balanced = /flash|mini|haiku|chat/i;
  const light = /lite|nano|small|turbo/i;
  let best = null;
  for (const id of ids) {
    const lower = id.toLowerCase();
    if (exclude.test(lower)) continue;
    let rank = 0;
    if (light.test(lower)) rank = 1;
    if (balanced.test(lower)) rank = 2;
    if (rank === 0) continue;
    if (/lite|nano/.test(lower)) rank = 1;
    const score = scoreModelRecency(id);
    if (!best || rank > best.rank || rank === best.rank && score > best.score) {
      best = { id, rank, score };
    }
  }
  return best ? best.id : null;
}
async function resolveEconomyTextModel(params) {
  try {
    const catalog = await fetchSingleProviderLiveCatalog({
      provider: params.provider,
      apiKey: params.apiKeyOverride,
      forceRefresh: false
    });
    return pickEconomyModelId(catalog.textModels.map((m) => m.id));
  } catch {
    return null;
  }
}
async function resolveLatestElevenLabsVoice(requestedVoiceId, apiKeyOverride) {
  const candidate = (requestedVoiceId || "").trim();
  const catalog = await fetchElevenLabsLiveCatalog(apiKeyOverride, false);
  const voices = catalog.voices || [];
  if (candidate && voices.some((v) => v.id === candidate)) {
    return candidate;
  }
  if (voices.length > 0) {
    return voices[0].id;
  }
  if (candidate) {
    return candidate;
  }
  throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C (Voices) \u0E08\u0E32\u0E01 ElevenLabs API");
}

// server/aiRouter.ts
var SEC = 1e3;
function classifyError(rawMessage) {
  const m = String(rawMessage || "");
  if (/ยังไม่ได้ใส่|ยังไม่ได้ตั้งค่า|no api key|api key (is )?(missing|not set)/i.test(m)) {
    return "config";
  }
  if (/insufficient[_ ]quota|billing|credit balance|out of credit|payment required|\b402\b|exceeded your current quota|account.*(suspended|disabled|deactivated)/i.test(
    m
  )) {
    return "billing";
  }
  if (/\b401\b|\b403\b|unauthori[sz]ed|invalid[^a-z]*(x-?api-?)?key|incorrect api key|api key not valid|authentication|permission[_ ]denied|forbidden/i.test(
    m
  )) {
    return "auth";
  }
  if (/\b429\b|rate[ _-]?limit|too many requests|resource[_ ]exhausted|quota/i.test(m)) {
    return "rate";
  }
  if (/\b5\d\d\b|overload|unavailable|timed? ?out|timeout|etimedout|econn|enotfound|eai_again|fetch failed|network|socket|temporar|capacity|busy|bad gateway|gateway|error occurred while processing|had an error|internal (server )?error|please (try|retry)|you can retry|request id/i.test(
    m
  )) {
    return "transient";
  }
  if (/ไม่ใช่รูปแบบ json|ตอบกลับเป็นค่าว่าง|ไม่ได้ส่งข้อความ|ปฏิเสธคำขอ|validation|ผลลัพธ์ไม่ครบ/i.test(m)) {
    return "output";
  }
  return "other";
}
var health = /* @__PURE__ */ new Map();
function ensure(provider) {
  let h = health.get(provider);
  if (!h) {
    h = {
      provider,
      consecutiveFailures: 0,
      openUntil: 0,
      lastError: "",
      lastKind: "",
      lastErrorAt: 0,
      lastOkAt: 0,
      totalCalls: 0,
      totalFailures: 0
    };
    health.set(provider, h);
  }
  return h;
}
function getHealthSnapshot() {
  return Array.from(health.values()).map((h) => ({ ...h }));
}
function resetHealth(provider) {
  if (provider) health.delete(provider);
  else health.clear();
}
function isCoolingDown(provider, now = Date.now()) {
  return ensure(provider).openUntil > now;
}
function recordSuccess(provider, now = Date.now()) {
  const h = ensure(provider);
  h.totalCalls += 1;
  h.consecutiveFailures = 0;
  h.openUntil = 0;
  h.lastOkAt = now;
}
function recordFailure(provider, kind, message, now = Date.now()) {
  if (kind === "config") return;
  const h = ensure(provider);
  h.totalCalls += 1;
  h.totalFailures += 1;
  h.lastError = String(message || "").slice(0, 300);
  h.lastKind = kind;
  h.lastErrorAt = now;
  if (kind === "output") {
    return;
  }
  h.consecutiveFailures += 1;
  const n = h.consecutiveFailures;
  let cooldownMs = 0;
  if (kind === "billing") cooldownMs = 30 * 60 * SEC;
  else if (kind === "auth") cooldownMs = 15 * 60 * SEC;
  else if (kind === "rate") cooldownMs = Math.min(10 * 60 * SEC, 60 * SEC * 2 ** (n - 1));
  else if (kind === "transient" && n >= 2) {
    cooldownMs = Math.min(5 * 60 * SEC, 30 * SEC * 2 ** (n - 2));
  } else if (kind === "other" && n >= 3) {
    cooldownMs = Math.min(5 * 60 * SEC, 30 * SEC * 2 ** (n - 3));
  }
  if (cooldownMs > 0) h.openUntil = Math.max(h.openUntil, now + cooldownMs);
}
var AllProvidersFailedError = class extends Error {
  attempts;
  constructor(message, attempts) {
    super(message);
    this.name = "AllProvidersFailedError";
    this.attempts = attempts;
  }
};
function withTimeout(p, ms, label) {
  if (!Number.isFinite(ms) || ms <= 0) return p;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timeout \u0E2B\u0E25\u0E31\u0E07\u0E23\u0E2D ${Math.round(ms / 1e3)} \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}
async function runWithFailover(opts) {
  const now = opts.now || Date.now;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const startedAt = now();
  const ready = [];
  const cooling = [];
  for (const a of opts.attempts) {
    (isCoolingDown(a.provider, now()) ? cooling : ready).push(a);
  }
  cooling.sort((a, b) => ensure(a.provider).openUntil - ensure(b.provider).openUntil);
  const ordered = [...ready, ...cooling];
  const logs = [];
  const soleCandidate = new Set(ordered.map((a) => a.provider)).size === 1;
  for (const spec of ordered) {
    const remaining = opts.totalBudgetMs !== void 0 ? opts.totalBudgetMs - (now() - startedAt) : Infinity;
    if (remaining < 3e3 && logs.length > 0) {
      logs.push({
        provider: spec.provider,
        tier: spec.tier,
        ok: false,
        error: "\u0E2B\u0E21\u0E14\u0E40\u0E27\u0E25\u0E32\u0E23\u0E27\u0E21\u0E02\u0E2D\u0E07\u0E04\u0E33\u0E02\u0E2D \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E25\u0E2D\u0E07\u0E04\u0E48\u0E32\u0E22\u0E19\u0E35\u0E49",
        kind: "transient",
        latencyMs: 0
      });
      break;
    }
    const perAttempt = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : Infinity;
    const timeoutMs = Math.min(perAttempt, remaining);
    const wasCooling = cooling.includes(spec);
    const tries = soleCandidate ? 3 : 1;
    for (let t = 0; t < tries; t++) {
      const t0 = now();
      try {
        const result = await withTimeout(
          opts.call(spec),
          Number.isFinite(timeoutMs) ? timeoutMs : 0,
          `${spec.provider}`
        );
        if (opts.validate) opts.validate(result, spec);
        recordSuccess(spec.provider, now());
        logs.push({
          provider: spec.provider,
          tier: spec.tier,
          ok: true,
          latencyMs: now() - t0,
          skippedCooldown: wasCooling
        });
        return { result, spec, attempts: logs };
      } catch (err) {
        const msg = String(err?.message || err);
        const kind = classifyError(msg);
        recordFailure(spec.provider, kind, msg, now());
        logs.push({
          provider: spec.provider,
          tier: spec.tier,
          ok: false,
          error: msg.slice(0, 300),
          kind,
          latencyMs: now() - t0,
          skippedCooldown: wasCooling
        });
        if (t + 1 < tries && (kind === "transient" || kind === "rate")) {
          await sleep(800 * (t + 1));
          continue;
        }
        break;
      }
    }
  }
  const summary = logs.filter((l) => !l.ok).map((l) => `${l.provider}${l.tier === "economy" ? "(economy)" : ""}: ${l.error}`).join(" | ");
  throw new AllProvidersFailedError(
    logs.length === 0 ? "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35 AI \u0E04\u0E48\u0E32\u0E22\u0E43\u0E14\u0E17\u0E35\u0E48\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Key \u0E44\u0E27\u0E49 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E04\u0E35\u0E22\u0E4C\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 1 \u0E04\u0E48\u0E32\u0E22\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32" : `AI \u0E17\u0E38\u0E01\u0E04\u0E48\u0E32\u0E22\u0E17\u0E35\u0E48\u0E25\u0E2D\u0E07\u0E25\u0E49\u0E21\u0E40\u0E2B\u0E25\u0E27 \u2192 ${summary}`,
    logs
  );
}

// server/mediaEngine.ts
var execFileAsync2 = promisify2(execFile2);
var cachedLocalFfmpeg = null;
function isLocalFfmpegAvailable() {
  if (IS_SERVERLESS || process.env.DISABLE_LOCAL_FFMPEG_VIDEO === "1") return false;
  if (cachedLocalFfmpeg !== null) return cachedLocalFfmpeg;
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 3e3 });
    cachedLocalFfmpeg = true;
  } catch {
    cachedLocalFfmpeg = false;
  }
  return cachedLocalFfmpeg;
}
var UPLOADS_ROOT = IS_SERVERLESS ? "/tmp/komkrit-uploads" : process.env.UPLOADS_DIR ? path3.resolve(process.env.UPLOADS_DIR) : path3.resolve(process.cwd(), "uploads");
var IMAGES_DIR = path3.join(UPLOADS_ROOT, "images");
var VIDEOS_DIR = path3.join(UPLOADS_ROOT, "videos");
var AUDIO_DIR = path3.join(UPLOADS_ROOT, "audio");
for (const dir of [UPLOADS_ROOT, IMAGES_DIR, VIDEOS_DIR, AUDIO_DIR]) {
  if (!fs3.existsSync(dir)) {
    fs3.mkdirSync(dir, { recursive: true });
  }
}
function getSettingValue(key, envFallback) {
  const row2 = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (row2 && row2.value && row2.value.trim()) {
    const raw = row2.value.trim();
    const val = SECRET_SETTING_KEYS.has(key) ? decryptSecretValue(raw, key) : raw;
    if (val) return val;
  }
  if (envFallback && process.env[envFallback]?.trim()) {
    return process.env[envFallback].trim();
  }
  return "";
}
async function resolveLocalAssetPath(urlOrPath) {
  if (!urlOrPath) return null;
  const clean = urlOrPath.trim();
  if (!clean) return null;
  if (clean.startsWith("data:")) {
    const match = clean.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      const mime = match[1];
      const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
      const tmpPath = path3.join(IMAGES_DIR, `inline-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`);
      fs3.writeFileSync(tmpPath, Buffer.from(match[2], "base64"));
      return tmpPath;
    }
  }
  if (clean.startsWith("https://") || clean.startsWith("http://")) {
    try {
      const parsed = new URL(clean);
      const base = path3.basename(parsed.pathname) || `remote-${Date.now()}.bin`;
      const targetDir = base.endsWith(".mp4") || base.endsWith(".mov") ? VIDEOS_DIR : base.endsWith(".mp3") || base.endsWith(".wav") ? AUDIO_DIR : IMAGES_DIR;
      const cachedPath = path3.join(targetDir, base);
      if (fs3.existsSync(cachedPath)) return cachedPath;
      const dl = await fetch(clean);
      if (dl.ok) {
        fs3.writeFileSync(cachedPath, Buffer.from(await dl.arrayBuffer()));
        return cachedPath;
      }
    } catch {
      return null;
    }
  }
  if (clean.startsWith("/uploads/")) {
    const abs = path3.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ""));
    if (fs3.existsSync(abs)) return abs;
  }
  if (clean.startsWith("/images/")) {
    const pubAbs = path3.resolve(process.cwd(), "public", clean.replace(/^\//, ""));
    if (fs3.existsSync(pubAbs)) return pubAbs;
    const distAbs = path3.resolve(process.cwd(), "dist", clean.replace(/^\//, ""));
    if (fs3.existsSync(distAbs)) return distAbs;
  }
  if (fs3.existsSync(clean)) {
    return clean;
  }
  return null;
}
function guessMimeType(filePath, fallback) {
  const ext = path3.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".wav") return "audio/wav";
  if (ext === ".mp3") return "audio/mpeg";
  return fallback;
}
function normalizeGeminiFileUri(uri) {
  if (!uri) return "";
  const match = uri.match(/files\/([a-zA-Z0-9_-]+)/);
  if (match) {
    return `https://generativelanguage.googleapis.com/files/${match[1]}`;
  }
  return uri.split("?")[0];
}
async function uploadLocalFileToGemini(ai, localPath, defaultMime) {
  const mimeType = guessMimeType(localPath, defaultMime);
  let uploaded = await ai.files.upload({
    file: localPath,
    config: { mimeType }
  });
  let attempts = 0;
  while (uploaded.state === "PROCESSING" && attempts < 45) {
    await new Promise((r) => setTimeout(r, 2e3));
    if (uploaded.name) {
      uploaded = await ai.files.get({ name: uploaded.name });
    }
    attempts++;
  }
  if (uploaded.state === "FAILED") {
    throw new Error(`\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E44\u0E1B\u0E22\u0E31\u0E07 Gemini Files API \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (${path3.basename(localPath)})`);
  }
  const uri = normalizeGeminiFileUri(uploaded.uri);
  if (!uri) {
    throw new Error("\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A File URI \u0E08\u0E32\u0E01 Gemini Files API");
  }
  return { uri, mimeType: uploaded.mimeType || mimeType };
}
async function recordMediaAsset(params) {
  let finalFileUrl = params.fileUrl;
  if (IS_SERVERLESS && finalFileUrl.startsWith("/uploads/")) {
    const abs = path3.join(UPLOADS_ROOT, finalFileUrl.replace(/^\/uploads\//, ""));
    if (fs3.existsSync(abs)) {
      const buf = fs3.readFileSync(abs);
      const cloudUrl = await uploadMediaToCloudBlob(buf, path3.basename(abs), params.mimeType);
      if (cloudUrl) {
        finalFileUrl = cloudUrl;
      } else if (params.mediaType === "image" && buf.length <= 4 * 1024 * 1024) {
        finalFileUrl = `data:${params.mimeType};base64,${buf.toString("base64")}`;
      }
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const reviewStatus = params.reviewStatus || "pending_review";
  const thaiSummary = params.thaiSummary || "";
  const res = db.prepare(
    `INSERT INTO ai_media_assets (
        media_type, provider, model, prompt, file_url, mime_type,
        aspect_ratio, duration_sec, resolution, interaction_id, workflow_id,
        review_status, thai_summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.mediaType,
    params.provider,
    params.model,
    params.prompt,
    finalFileUrl,
    params.mimeType,
    params.aspectRatio || "",
    params.durationSec || 0,
    params.resolution || "",
    params.interactionId || "",
    params.workflowId ?? null,
    reviewStatus,
    thaiSummary,
    now
  );
  return {
    id: Number(res.lastInsertRowid),
    ...params,
    fileUrl: finalFileUrl,
    reviewStatus,
    thaiSummary,
    createdAt: now
  };
}
async function generateRealImageOnce(params) {
  const prompt = params.prompt?.trim();
  if (!prompt) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38 Prompt \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E");
  }
  const geminiKey = getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  const openaiKey = getSettingValue("openai_api_key", "OPENAI_API_KEY");
  const chosenProvider = params.provider || (geminiKey ? "gemini" : openaiKey ? "openai" : "gemini");
  if (chosenProvider === "gemini") {
    if (!geminiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Google Gemini API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
      );
    }
    const model2 = await resolveLatestModel({
      provider: "gemini",
      capability: "image",
      requestedModel: params.model || getSettingValue("gemini_image_model"),
      apiKeyOverride: geminiKey
    });
    const methods = await getGeminiModelMethods(geminiKey, model2);
    const aspectRatio = params.aspectRatio || "16:9";
    const ai = new GoogleGenAI({ apiKey: geminiKey });
    let imgBuffer2 = null;
    let ext = "png";
    let mimeType = "image/png";
    let interactionId = "";
    if (methods.includes("predict") || /^imagen/i.test(model2)) {
      const imResp = await ai.models.generateImages({
        model: model2,
        prompt,
        config: {
          numberOfImages: 1,
          aspectRatio,
          outputMimeType: "image/png"
        }
      });
      const b64 = imResp?.generatedImages?.[0]?.image?.imageBytes;
      if (b64) {
        imgBuffer2 = Buffer.from(b64, "base64");
      }
    } else if (methods.includes("generateContent")) {
      let genResp;
      try {
        genResp = await ai.models.generateContent({
          model: model2,
          contents: `${prompt} (Aspect ratio: ${aspectRatio})`,
          config: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: { aspectRatio }
          }
        });
      } catch {
        genResp = await ai.models.generateContent({
          model: model2,
          contents: `${prompt} (Aspect ratio: ${aspectRatio})`,
          config: {
            responseModalities: ["TEXT", "IMAGE"]
          }
        });
      }
      const parts = genResp?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p?.inlineData?.data);
      if (imgPart?.inlineData?.data) {
        mimeType = imgPart.inlineData.mimeType || "image/png";
        if (mimeType.includes("jpeg") || mimeType.includes("jpg")) ext = "jpg";
        else if (mimeType.includes("webp")) ext = "webp";
        imgBuffer2 = Buffer.from(imgPart.inlineData.data, "base64");
      }
    } else {
      const interaction = await ai.interactions.create({
        model: model2,
        input: prompt,
        response_format: {
          type: "image",
          aspect_ratio: aspectRatio,
          image_size: params.imageSize || "1K",
          mime_type: "image/png"
        }
      });
      interactionId = interaction.id || "";
      const outImg = interaction.output_image;
      mimeType = outImg?.mime_type || "image/png";
      if (mimeType.includes("jpeg") || mimeType.includes("jpg")) {
        ext = "jpg";
      }
      if (outImg?.data) {
        imgBuffer2 = Buffer.from(outImg.data, "base64");
      } else if (outImg?.uri) {
        const r = await fetch(outImg.uri, {
          headers: { "x-goog-api-key": geminiKey }
        });
        if (!r.ok) {
          throw new Error(`\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E08\u0E32\u0E01 Gemini URI \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${r.status})`);
        }
        imgBuffer2 = Buffer.from(await r.arrayBuffer());
      }
    }
    if (!imgBuffer2 || imgBuffer2.length === 0) {
      throw new Error(
        `\u0E42\u0E21\u0E40\u0E14\u0E25 ${model2} \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C API Key \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E42\u0E21\u0E40\u0E14\u0E25\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E2D\u0E37\u0E48\u0E19\u0E08\u0E32\u0E01\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14`
      );
    }
    const filename2 = `gemini-img-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`;
    const absPath = path3.join(IMAGES_DIR, filename2);
    fs3.writeFileSync(absPath, imgBuffer2);
    const fileUrl2 = `/uploads/images/${filename2}`;
    return await recordMediaAsset({
      mediaType: "image",
      provider: "gemini",
      model: model2,
      prompt,
      fileUrl: fileUrl2,
      mimeType,
      aspectRatio,
      interactionId,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus
    });
  }
  if (!openaiKey) {
    throw new Error(
      '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 OpenAI API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
    );
  }
  const model = await resolveLatestModel({
    provider: "openai",
    capability: "image",
    requestedModel: params.model || getSettingValue("openai_image_model"),
    apiKeyOverride: openaiKey
  });
  const isLegacyDalle = /^dall-e/i.test(model);
  const legacySize = params.aspectRatio === "9:16" ? "1024x1792" : params.aspectRatio === "1:1" ? "1024x1024" : "1792x1024";
  const modernSize = params.aspectRatio === "9:16" ? "1024x1536" : params.aspectRatio === "1:1" ? "1024x1024" : "1536x1024";
  const bodyPayload = {
    model,
    prompt,
    n: 1,
    size: isLegacyDalle ? legacySize : modernSize
  };
  if (isLegacyDalle) {
    bodyPayload.response_format = "b64_json";
  }
  let data = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openaiKey}`
      },
      body: JSON.stringify(bodyPayload)
    });
    data = await resp.json();
    if (resp.ok) break;
    const errMsg = String(data?.error?.message || "");
    if (/response_format/i.test(errMsg) && "response_format" in bodyPayload) {
      delete bodyPayload.response_format;
      continue;
    }
    if (/size/i.test(errMsg) && bodyPayload.size !== "1024x1024") {
      bodyPayload.size = "1024x1024";
      continue;
    }
    throw new Error(errMsg || `OpenAI Images API Error (HTTP ${resp.status})`);
  }
  const item = data?.data?.[0];
  let imgBuffer;
  if (item?.b64_json) {
    imgBuffer = Buffer.from(item.b64_json, "base64");
  } else if (item?.url) {
    const imgResp = await fetch(item.url);
    imgBuffer = Buffer.from(await imgResp.arrayBuffer());
  } else {
    throw new Error("\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E08\u0E32\u0E01 OpenAI Images API");
  }
  const filename = `openai-img-${Date.now()}-${Math.round(Math.random() * 1e4)}.png`;
  fs3.writeFileSync(path3.join(IMAGES_DIR, filename), imgBuffer);
  const fileUrl = `/uploads/images/${filename}`;
  return await recordMediaAsset({
    mediaType: "image",
    provider: "openai",
    model,
    prompt,
    fileUrl,
    mimeType: "image/png",
    aspectRatio: params.aspectRatio || "16:9",
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus
  });
}
async function fetchHeyGenLiveCatalog(apiKeyOverride) {
  const apiKey = apiKeyOverride?.trim() || getSettingValue("heygen_api_key", "HEYGEN_API_KEY");
  if (!apiKey) {
    return { connected: false, avatars: [], voices: [] };
  }
  const headers = { "X-Api-Key": apiKey, Accept: "application/json" };
  try {
    const [privAvResp, pubAvResp, privVoResp, pubVoResp, meResp] = await Promise.all([
      fetch("https://api.heygen.com/v3/avatars/looks?ownership=private&limit=50", {
        headers,
        signal: AbortSignal.timeout(15e3)
      }),
      fetch("https://api.heygen.com/v3/avatars/looks?ownership=public&limit=30", {
        headers,
        signal: AbortSignal.timeout(15e3)
      }).catch(() => null),
      fetch("https://api.heygen.com/v3/voices?type=private&limit=50", {
        headers,
        signal: AbortSignal.timeout(15e3)
      }),
      fetch("https://api.heygen.com/v3/voices?limit=80", {
        headers,
        signal: AbortSignal.timeout(15e3)
      }).catch(() => null),
      fetch("https://api.heygen.com/v3/users/me", {
        headers,
        signal: AbortSignal.timeout(1e4)
      }).catch(() => null)
    ]);
    const privAvJson = await privAvResp.json().catch(() => ({}));
    if (!privAvResp.ok) {
      return {
        connected: false,
        avatars: [],
        voices: [],
        error: String(
          privAvJson?.error?.message || privAvJson?.message || `HeyGen API v3 HTTP ${privAvResp.status}`
        )
      };
    }
    const pubAvJson = pubAvResp && pubAvResp.ok ? await pubAvResp.json().catch(() => ({})) : {};
    const privVoJson = privVoResp.ok ? await privVoResp.json().catch(() => ({})) : {};
    const pubVoJson = pubVoResp && pubVoResp.ok ? await pubVoResp.json().catch(() => ({})) : {};
    const meJson = meResp && meResp.ok ? await meResp.json().catch(() => ({})) : {};
    const avatars = [];
    const seenAv = /* @__PURE__ */ new Set();
    const pushLooks = (list, ownership) => {
      for (const lk of list) {
        const id = String(lk?.id || lk?.look_id || lk?.avatar_id || "").trim();
        if (!id || seenAv.has(id)) continue;
        seenAv.add(id);
        const rawType = String(lk?.avatar_type || "avatar");
        const orient = lk?.preferred_orientation ? String(lk.preferred_orientation) : "";
        const badge = ownership === "private" ? `[\u0E2A\u0E48\u0E27\u0E19\u0E15\u0E31\u0E27${orient ? ` \u2022 ${orient === "landscape" ? "16:9" : "9:16"}` : ""}] ` : "";
        avatars.push({
          id,
          name: `${badge}${String(lk?.name || id)}`,
          type: rawType === "digital_twin" || rawType === "photo_avatar" ? rawType : "avatar",
          ownership,
          orientation: orient || void 0,
          defaultVoiceId: lk?.default_voice_id ? String(lk.default_voice_id) : void 0,
          previewImageUrl: lk?.preview_image_url || void 0,
          gender: lk?.gender || void 0
        });
      }
    };
    pushLooks(Array.isArray(privAvJson?.data) ? privAvJson.data : [], "private");
    pushLooks(Array.isArray(pubAvJson?.data) ? pubAvJson.data : [], "public");
    const voices = [];
    const seenVo = /* @__PURE__ */ new Set();
    const pushVoices = (list, ownership) => {
      for (const v of list) {
        const id = String(v?.voice_id || v?.id || "").trim();
        if (!id || seenVo.has(id)) continue;
        seenVo.add(id);
        const lang = String(v?.language || "Unknown");
        voices.push({
          id,
          name: ownership === "private" ? `[\u0E2A\u0E48\u0E27\u0E19\u0E15\u0E31\u0E27] ${String(v?.name || id)}` : String(v?.name || id),
          language: lang,
          ownership,
          gender: v?.gender || void 0
        });
      }
    };
    pushVoices(Array.isArray(privVoJson?.data) ? privVoJson.data : [], "private");
    pushVoices(Array.isArray(pubVoJson?.data) ? pubVoJson.data : [], "public");
    voices.sort((a, b) => {
      const ownDiff = (b.ownership === "private" ? 1 : 0) - (a.ownership === "private" ? 1 : 0);
      if (ownDiff !== 0) return ownDiff;
      const rank = (lang) => /thai|^th\b/i.test(lang) ? 2 : /multi/i.test(lang) ? 1 : 0;
      return rank(b.language) - rank(a.language);
    });
    const balanceRaw = meJson?.data?.wallet?.remaining_balance;
    const balanceUsd = typeof balanceRaw === "number" ? balanceRaw : null;
    const accountName = [meJson?.data?.first_name, meJson?.data?.last_name].filter(Boolean).join(" ").trim() || void 0;
    return { connected: true, avatars, voices, balanceUsd, accountName };
  } catch (err) {
    return {
      connected: false,
      avatars: [],
      voices: [],
      error: err.message || "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D HeyGen API v3 \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08"
    };
  }
}
async function uploadAudioToHeyGen(localPath, apiKey) {
  try {
    const bytes = fs3.readFileSync(localPath);
    const ext = path3.extname(localPath).toLowerCase();
    const contentType = ext === ".wav" ? "audio/wav" : "audio/mpeg";
    const resp = await fetch("https://upload.heygen.com/v1/asset", {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": contentType
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(45e3)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) return null;
    return data?.data?.id ? String(data.data.id) : null;
  } catch {
    return null;
  }
}
async function generateHeyGenAvatarVideo(params) {
  const apiKey = getSettingValue("heygen_api_key", "HEYGEN_API_KEY");
  if (!apiKey) {
    throw new Error(
      '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 HeyGen API Key \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E23\u0E30\u0E1A\u0E1A \u25B8 \u0E01\u0E32\u0E23\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D API \u0E41\u0E25\u0E30\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19"'
    );
  }
  const cleanScript = (params.script || "").trim();
  if (!cleanScript && !params.audioFileUrl) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E1A\u0E17\u0E1E\u0E39\u0E14\u0E2B\u0E23\u0E37\u0E2D\u0E44\u0E1F\u0E25\u0E4C\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E43\u0E2B\u0E49 Avatar \u0E1E\u0E39\u0E14");
  }
  const aspectRatio = params.aspectRatio || "16:9";
  let avatarId = (params.avatarId || getSettingValue("heygen_avatar_id", "HEYGEN_AVATAR_ID") || "").trim();
  let voiceId = (params.voiceId || getSettingValue("heygen_voice_id", "HEYGEN_VOICE_ID") || "").trim();
  if (avatarId.startsWith("talking_photo:")) {
    avatarId = avatarId.slice("talking_photo:".length);
  }
  if (!avatarId || !voiceId && !params.audioFileUrl) {
    const cat2 = await fetchHeyGenLiveCatalog(apiKey);
    if (!cat2.connected) {
      throw new Error(cat2.error || "\u0E44\u0E21\u0E48\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E14\u0E36\u0E07\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D Avatar \u0E08\u0E32\u0E01 HeyGen API v3 \u0E44\u0E14\u0E49");
    }
    if (!avatarId) {
      if (cat2.avatars.length === 0) {
        throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A Avatar \u0E43\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35 HeyGen \u0E02\u0E2D\u0E07\u0E04\u0E38\u0E13 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E2A\u0E23\u0E49\u0E32\u0E07 Avatar \u0E43\u0E19 HeyGen \u0E01\u0E48\u0E2D\u0E19");
      }
      const wantOrient = aspectRatio === "9:16" ? "portrait" : "landscape";
      const preferred = cat2.avatars.find((a) => a.ownership === "private" && a.orientation === wantOrient) || cat2.avatars.find((a) => a.ownership === "private") || cat2.avatars[0];
      avatarId = preferred.id;
      if (!voiceId && preferred.defaultVoiceId) {
        voiceId = preferred.defaultVoiceId;
      }
    }
    if (!voiceId && !params.audioFileUrl) {
      const matchedLook = cat2.avatars.find((a) => a.id === avatarId);
      if (matchedLook?.defaultVoiceId) {
        voiceId = matchedLook.defaultVoiceId;
      } else if (cat2.voices.length > 0) {
        voiceId = cat2.voices[0].id;
      } else {
        throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E43\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35 HeyGen \u0E02\u0E2D\u0E07\u0E04\u0E38\u0E13");
      }
    }
  }
  let uploadedAssetId = null;
  let audioPublicUrl = "";
  if (params.audioFileUrl) {
    const localAudio = await resolveLocalAssetPath(params.audioFileUrl);
    if (localAudio && fs3.existsSync(localAudio)) {
      uploadedAssetId = await uploadAudioToHeyGen(localAudio, apiKey);
    } else if (/^https:\/\//i.test(params.audioFileUrl)) {
      audioPublicUrl = params.audioFileUrl;
    }
  }
  const payload = {
    type: "avatar",
    avatar_id: avatarId,
    title: (params.thaiSummary || cleanScript.slice(0, 60) || "Komkid Avatar Video").slice(0, 100),
    aspect_ratio: aspectRatio,
    output_format: "mp4"
  };
  if (uploadedAssetId) {
    payload.audio_asset_id = uploadedAssetId;
  } else if (audioPublicUrl) {
    payload.audio_url = audioPublicUrl;
  } else {
    payload.script = cleanScript.slice(0, 4800);
    payload.voice_id = voiceId;
  }
  if (params.caption) {
    payload.caption = { file_format: "srt", style: "default" };
  }
  const submitV3 = async (targetAvatarId) => {
    const resp = await fetch("https://api.heygen.com/v3/videos", {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ ...payload, avatar_id: targetAvatarId }),
      signal: AbortSignal.timeout(3e4)
    });
    const json = await resp.json().catch(() => ({}));
    return { resp, json };
  };
  let { resp: createResp, json: createJson } = await submitV3(avatarId);
  if (!createResp.ok) {
    const looksResp = await fetch(
      `https://api.heygen.com/v3/avatars/looks?group_id=${encodeURIComponent(avatarId)}`,
      { headers: { "X-Api-Key": apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(1e4) }
    ).catch(() => null);
    if (looksResp && looksResp.ok) {
      const looksJson = await looksResp.json().catch(() => ({}));
      const looks = Array.isArray(looksJson?.data) ? looksJson.data : [];
      const wantOrient = aspectRatio === "9:16" ? "portrait" : "landscape";
      const resolvedLook = looks.find((l) => l?.id && l.id !== avatarId && l.preferred_orientation === wantOrient) || looks.find((l) => l?.id && l.id !== avatarId);
      if (resolvedLook?.id) {
        avatarId = String(resolvedLook.id);
        ({ resp: createResp, json: createJson } = await submitV3(avatarId));
      }
    }
  }
  const videoId = createJson?.data?.id || createJson?.data?.video_id || createJson?.id;
  if (!createResp.ok || !videoId) {
    throw new Error(
      `HeyGen v3 Generate Error (HTTP ${createResp.status}): ${String(
        createJson?.error?.message || createJson?.message || JSON.stringify(createJson).slice(0, 220)
      )}`
    );
  }
  const maxPolls = IS_SERVERLESS ? 8 : 180;
  let finalVideoUrl = "";
  for (let i = 0; i < maxPolls; i++) {
    await new Promise((r) => setTimeout(r, 5e3));
    const stResp = await fetch(
      `https://api.heygen.com/v3/videos/${encodeURIComponent(String(videoId))}`,
      {
        headers: { "X-Api-Key": apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(15e3)
      }
    );
    const stJson = await stResp.json().catch(() => ({}));
    const status = String(stJson?.data?.status || "");
    if (status === "completed") {
      const urlCandidate = params.caption ? stJson?.data?.captioned_video_url || stJson?.data?.video_url : stJson?.data?.video_url;
      if (urlCandidate) {
        finalVideoUrl = String(urlCandidate);
        break;
      }
    }
    if (status === "failed") {
      throw new Error(
        `HeyGen \u0E40\u0E23\u0E19\u0E40\u0E14\u0E2D\u0E23\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${String(
          stJson?.data?.failure_message || stJson?.data?.failure_code || stJson?.data?.error?.message || stJson?.data?.error || "unknown error"
        )}`
      );
    }
  }
  if (!finalVideoUrl) {
    throw new Error(
      `HeyGen \u0E01\u0E33\u0E25\u0E31\u0E07\u0E40\u0E23\u0E19\u0E40\u0E14\u0E2D\u0E23\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E19\u0E32\u0E19\u0E40\u0E01\u0E34\u0E19\u0E40\u0E27\u0E25\u0E32\u0E17\u0E35\u0E48\u0E01\u0E33\u0E2B\u0E19\u0E14 (Video ID: ${videoId}) \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E43\u0E19 HeyGen Dashboard \u0E2B\u0E23\u0E37\u0E2D\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07`
    );
  }
  const dlResp = await fetch(finalVideoUrl, { signal: AbortSignal.timeout(18e4) });
  if (!dlResp.ok) {
    throw new Error(`\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E32\u0E01 HeyGen \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${dlResp.status})`);
  }
  const mp4Bytes = Buffer.from(await dlResp.arrayBuffer());
  const filename = `heygen-avatar-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  fs3.writeFileSync(path3.join(VIDEOS_DIR, filename), mp4Bytes);
  return await recordMediaAsset({
    mediaType: "video",
    provider: "heygen",
    model: `heygen:${avatarId}`,
    prompt: (cleanScript || params.thaiSummary || "HeyGen Avatar Video").slice(0, 600),
    fileUrl: `/uploads/videos/${filename}`,
    mimeType: "video/mp4",
    aspectRatio,
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus
  });
}
async function getVertexAccessToken() {
  const configuredToken = getSettingValue("vertex_access_token", "GOOGLE_OAUTH_ACCESS_TOKEN");
  if (configuredToken) return configuredToken;
  try {
    const metaRes = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(1500)
      }
    );
    if (metaRes.ok) {
      const metaJson = await metaRes.json();
      if (metaJson?.access_token) return String(metaJson.access_token);
    }
  } catch {
  }
  try {
    const { stdout } = await execFileAsync2("gcloud", ["auth", "application-default", "print-access-token"], {
      timeout: 6e3
    });
    if (stdout && stdout.trim().length > 20) return stdout.trim();
  } catch {
  }
  try {
    const { stdout } = await execFileAsync2("gcloud", ["auth", "print-access-token"], {
      timeout: 6e3
    });
    if (stdout && stdout.trim().length > 20) return stdout.trim();
  } catch {
  }
  return "";
}
async function generateRealVideo(params) {
  const prompt = params.prompt?.trim();
  if (!prompt) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38 Prompt \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07");
  }
  const projectId = getSettingValue("vertex_project_id", "GOOGLE_CLOUD_PROJECT");
  const location = getSettingValue("vertex_location", "GOOGLE_CLOUD_LOCATION") || "us-central1";
  const accessToken = projectId ? await getVertexAccessToken() : "";
  const geminiKey = getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  const openaiKey = getSettingValue("openai_api_key", "OPENAI_API_KEY");
  const heygenKey = getSettingValue("heygen_api_key", "HEYGEN_API_KEY");
  const aspectRatio = params.aspectRatio || "16:9";
  const durationSec = Math.min(10, Math.max(3, Math.round(Number(params.durationSec) || 6)));
  if (params.engine === "heygen" || params.engine?.startsWith("heygen:") || !params.engine && Boolean(heygenKey)) {
    const explicitAvatar = params.engine?.startsWith("heygen:") ? params.engine.slice("heygen:".length) : void 0;
    return await generateHeyGenAvatarVideo({
      script: prompt,
      aspectRatio,
      avatarId: explicitAvatar,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus || "approved"
    });
  }
  const wantOpenAiMotion = params.engine === "openai-ffmpeg-motion" || !geminiKey && (!projectId || !accessToken) && Boolean(openaiKey);
  if (wantOpenAiMotion) {
    if (!openaiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 OpenAI API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E23\u0E30\u0E1A\u0E1A"'
      );
    }
    if (!isLocalFfmpegAvailable()) {
      throw new Error(
        "\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19\u0E44\u0E21\u0E48\u0E21\u0E35 FFmpeg \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E40\u0E23\u0E19\u0E40\u0E14\u0E2D\u0E23\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D MP4 (\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E1A\u0E19\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C VPS / Coolify)"
      );
    }
    let sourceImgPath = await resolveLocalAssetPath(params.firstFrameUrl);
    let imageModelUsed = "existing-frame";
    if (!sourceImgPath || !fs3.existsSync(sourceImgPath)) {
      const imgAsset = await generateRealImage({
        provider: "openai",
        prompt,
        aspectRatio,
        workflowId: params.workflowId ?? null,
        thaiSummary: params.thaiSummary,
        reviewStatus: params.reviewStatus || "approved"
      });
      sourceImgPath = await resolveLocalAssetPath(imgAsset.fileUrl);
      imageModelUsed = imgAsset.model || "openai-image";
    }
    if (!sourceImgPath || !fs3.existsSync(sourceImgPath)) {
      throw new Error("\u0E44\u0E21\u0E48\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E40\u0E15\u0E23\u0E35\u0E22\u0E21\u0E20\u0E32\u0E1E\u0E15\u0E31\u0E49\u0E07\u0E15\u0E49\u0E19\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E40\u0E23\u0E19\u0E40\u0E14\u0E2D\u0E23\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E14\u0E49");
    }
    const isPortrait = aspectRatio === "9:16";
    const outW = isPortrait ? 720 : 1280;
    const outH = isPortrait ? 1280 : 720;
    const fps = 25;
    const totalFrames = durationSec * fps;
    const filename2 = `openai-motion-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
    const outAbsPath2 = path3.join(VIDEOS_DIR, filename2);
    const zoompanFilter = `scale=${outW * 2}:${outH * 2}:force_original_aspect_ratio=increase,crop=${outW * 2}:${outH * 2},zoompan=z='min(zoom+0.0007,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${outW}x${outH}:fps=${fps},format=yuv420p`;
    await execFileAsync2(
      "ffmpeg",
      [
        "-y",
        "-loop",
        "1",
        "-i",
        sourceImgPath,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=44100",
        "-t",
        String(durationSec),
        "-vf",
        zoompanFilter,
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "22",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-shortest",
        outAbsPath2
      ],
      { timeout: 12e4 }
    );
    return await recordMediaAsset({
      mediaType: "video",
      provider: "openai-ffmpeg-motion",
      model: `${imageModelUsed}+ffmpeg`,
      prompt,
      fileUrl: `/uploads/videos/${filename2}`,
      mimeType: "video/mp4",
      aspectRatio,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus
    });
  }
  if (!geminiKey && (!projectId || !accessToken)) {
    throw new Error(
      '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E44\u0E1B\u0E17\u0E35\u0E48\u0E1B\u0E38\u0E48\u0E21 "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E04\u0E35\u0E22\u0E4C AI" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2A\u0E48 GEMINI_API_KEY \u0E2B\u0E23\u0E37\u0E2D OPENAI_API_KEY \u0E04\u0E23\u0E31\u0E1A'
    );
  }
  const requestedEngine = params.engine?.trim() || getSettingValue("gemini_video_model") || getSettingValue("vertex_veo_model");
  let engine = "";
  try {
    engine = geminiKey ? await resolveLatestModel({
      provider: "gemini",
      capability: "video",
      requestedModel: requestedEngine,
      apiKeyOverride: geminiKey
    }) : await resolveLatestModel({
      provider: "vertex_veo",
      capability: "video",
      requestedModel: requestedEngine,
      apiKeyOverride: accessToken
    });
  } catch (veoLookupErr) {
    if (openaiKey && isLocalFfmpegAvailable()) {
      return await generateRealVideo({ ...params, engine: "openai-ffmpeg-motion" });
    }
    throw veoLookupErr;
  }
  const geminiMethods = geminiKey ? await getGeminiModelMethods(geminiKey, engine) : [];
  const isLongRunningVeo = geminiMethods.includes("predictLongRunning") || /^veo/i.test(engine);
  const resolution = params.resolution || "720p";
  if (isLongRunningVeo) {
    const geminiKeyForVeo = geminiKey;
    if ((!projectId || !accessToken) && geminiKeyForVeo) {
      const ai2 = new GoogleGenAI({
        apiKey: geminiKeyForVeo,
        httpOptions: { timeout: 6e5 }
      });
      const firstAbs3 = await resolveLocalAssetPath(params.firstFrameUrl);
      const lastAbs3 = await resolveLocalAssetPath(params.lastFrameUrl);
      const sourcePayload = { prompt };
      if (firstAbs3) {
        sourcePayload.image = {
          imageBytes: fs3.readFileSync(firstAbs3).toString("base64"),
          mimeType: guessMimeType(firstAbs3, "image/png")
        };
      }
      const configPayload = {
        numberOfVideos: 1,
        aspectRatio
      };
      if (lastAbs3) {
        configPayload.lastFrame = {
          imageBytes: fs3.readFileSync(lastAbs3).toString("base64"),
          mimeType: guessMimeType(lastAbs3, "image/png")
        };
      }
      let operation = await ai2.models.generateVideos({
        model: engine,
        source: sourcePayload,
        config: configPayload
      });
      const pollIntervalMs = IS_SERVERLESS ? 4e3 : 6e3;
      const maxPolls = IS_SERVERLESS ? 13 : 90;
      let polls = 0;
      while (!operation.done && polls < maxPolls) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        operation = await ai2.operations.getVideosOperation({ operation });
        polls++;
      }
      if (!operation.done) {
        throw new Error("Google Veo \u0E01\u0E33\u0E25\u0E31\u0E07\u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E40\u0E01\u0E34\u0E19\u0E40\u0E27\u0E25\u0E32\u0E17\u0E35\u0E48\u0E01\u0E33\u0E2B\u0E19\u0E14 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E25\u0E2D\u0E07\u0E04\u0E27\u0E32\u0E21\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14 720p \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E42\u0E21\u0E40\u0E14\u0E25\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E41\u0E1A\u0E1A Fast \u0E08\u0E32\u0E01\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14");
      }
      if (operation.error) {
        throw new Error(operation.error.message || JSON.stringify(operation.error));
      }
      const genVid = operation.response?.generatedVideos?.[0]?.video;
      if (!genVid) {
        throw new Error("Google Veo \u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E41\u0E15\u0E48\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E43\u0E19\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C");
      }
      const filename3 = `veo-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
      const outAbsPath3 = path3.join(VIDEOS_DIR, filename3);
      if (genVid.videoBytes) {
        fs3.writeFileSync(outAbsPath3, Buffer.from(genVid.videoBytes, "base64"));
      } else if (genVid.uri) {
        const dl = await fetch(genVid.uri, {
          headers: { "x-goog-api-key": geminiKeyForVeo }
        });
        if (!dl.ok) {
          throw new Error(`\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Veo \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${dl.status})`);
        }
        fs3.writeFileSync(outAbsPath3, Buffer.from(await dl.arrayBuffer()));
      } else {
        throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E32\u0E01 Google Veo API");
      }
      return recordMediaAsset({
        mediaType: "video",
        provider: "google-veo-gemini-api",
        model: engine,
        prompt,
        fileUrl: `/uploads/videos/${filename3}`,
        mimeType: "video/mp4",
        aspectRatio,
        durationSec,
        resolution,
        interactionId: operation.name || "",
        workflowId: params.workflowId ?? null,
        thaiSummary: params.thaiSummary,
        reviewStatus: params.reviewStatus
      });
    }
    if (!projectId || !accessToken) {
      throw new Error(
        `\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Google Veo ("${engine}") \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E44\u0E1B\u0E17\u0E35\u0E48\u0E1B\u0E38\u0E48\u0E21 "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E04\u0E35\u0E22\u0E4C AI" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2A\u0E48 GEMINI_API_KEY (\u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E17\u0E31\u0E19\u0E17\u0E35) \u0E2B\u0E23\u0E37\u0E2D\u0E43\u0E2A\u0E48 GCP Project ID + Vertex Token \u0E04\u0E23\u0E31\u0E1A`
      );
    }
    const instance = { prompt };
    const firstAbs2 = await resolveLocalAssetPath(params.firstFrameUrl);
    if (firstAbs2) {
      instance.image = {
        bytesBase64Encoded: fs3.readFileSync(firstAbs2).toString("base64"),
        mimeType: guessMimeType(firstAbs2, "image/png")
      };
    }
    const lastAbs2 = await resolveLocalAssetPath(params.lastFrameUrl);
    if (lastAbs2) {
      instance.lastFrame = {
        bytesBase64Encoded: fs3.readFileSync(lastAbs2).toString("base64"),
        mimeType: guessMimeType(lastAbs2, "image/png")
      };
    }
    const endpointBase = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${engine}`;
    const startResp = await fetch(`${endpointBase}:predictLongRunning`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({
        instances: [instance],
        parameters: {
          aspectRatio,
          sampleCount: 1,
          durationSeconds: durationSec >= 7 ? 8 : durationSec >= 5 ? 6 : 4,
          resolution: resolution === "1080p" ? "1080p" : "720p",
          generateAudio: true
        }
      })
    });
    const startJson = await startResp.json();
    if (!startResp.ok) {
      throw new Error(
        startJson?.error?.message || `Google Veo Vertex AI Error (HTTP ${startResp.status})`
      );
    }
    const operationName = startJson?.name;
    if (!operationName) {
      throw new Error("\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A Operation Name \u0E08\u0E32\u0E01 Google Veo predictLongRunning");
    }
    let opDone = false;
    let opResult = null;
    for (let poll = 0; poll < 75; poll++) {
      await new Promise((r) => setTimeout(r, 8e3));
      const pollResp = await fetch(`${endpointBase}:fetchPredictOperation`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({ operationName })
      });
      const pollJson = await pollResp.json();
      if (!pollResp.ok) {
        throw new Error(
          pollJson?.error?.message || `Veo Polling Error (HTTP ${pollResp.status})`
        );
      }
      if (pollJson.done) {
        opDone = true;
        opResult = pollJson;
        break;
      }
    }
    if (!opDone || !opResult) {
      throw new Error("Google Veo \u0E43\u0E0A\u0E49\u0E40\u0E27\u0E25\u0E32\u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E40\u0E01\u0E34\u0E19\u0E01\u0E33\u0E2B\u0E19\u0E14 (Timeout)");
    }
    if (opResult.error) {
      throw new Error(opResult.error.message || JSON.stringify(opResult.error));
    }
    const vidObj = opResult?.response?.videos?.[0] || opResult?.response?.generatedVideos?.[0]?.video;
    if (!vidObj) {
      throw new Error("Google Veo \u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E41\u0E15\u0E48\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E43\u0E19\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C");
    }
    const filename2 = `veo-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
    const outAbsPath2 = path3.join(VIDEOS_DIR, filename2);
    if (vidObj.bytesBase64Encoded) {
      fs3.writeFileSync(outAbsPath2, Buffer.from(vidObj.bytesBase64Encoded, "base64"));
    } else if (vidObj.gcsUri || vidObj.uri) {
      const rawUri = vidObj.gcsUri || vidObj.uri;
      const httpUrl = rawUri.startsWith("gs://") ? `https://storage.googleapis.com/${rawUri.slice(5)}` : rawUri;
      const dl = await fetch(httpUrl, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!dl.ok) {
        throw new Error(`\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Veo \u0E08\u0E32\u0E01 ${rawUri} \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${dl.status})`);
      }
      fs3.writeFileSync(outAbsPath2, Buffer.from(await dl.arrayBuffer()));
    } else {
      throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A bytesBase64Encoded \u0E2B\u0E23\u0E37\u0E2D URI \u0E43\u0E19\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E08\u0E32\u0E01 Google Veo");
    }
    return recordMediaAsset({
      mediaType: "video",
      provider: "google-veo-vertex",
      model: engine,
      prompt,
      fileUrl: `/uploads/videos/${filename2}`,
      mimeType: "video/mp4",
      aspectRatio,
      durationSec,
      resolution,
      interactionId: operationName,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus
    });
  }
  if (!geminiKey) {
    throw new Error(
      '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Google Gemini API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
    );
  }
  if (params.lastFrameUrl && !params.firstFrameUrl) {
    throw new Error("\u0E01\u0E32\u0E23\u0E01\u0E33\u0E2B\u0E19\u0E14 Last Frame Transition \u0E15\u0E49\u0E2D\u0E07\u0E23\u0E30\u0E1A\u0E38 First Frame (\u0E20\u0E32\u0E1E\u0E40\u0E23\u0E34\u0E48\u0E21\u0E15\u0E49\u0E19) \u0E04\u0E39\u0E48\u0E01\u0E31\u0E19\u0E40\u0E2A\u0E21\u0E2D");
  }
  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: { timeout: 6e5 }
  });
  const inputParts = [];
  const firstAbs = await resolveLocalAssetPath(params.firstFrameUrl);
  let firstUploaded = null;
  if (firstAbs) {
    firstUploaded = await uploadLocalFileToGemini(ai, firstAbs, "image/png");
    inputParts.push({
      type: "image",
      uri: firstUploaded.uri,
      mime_type: firstUploaded.mimeType
    });
  }
  const lastAbs = await resolveLocalAssetPath(params.lastFrameUrl);
  if (lastAbs && firstUploaded) {
    if (lastAbs === firstAbs) {
      inputParts.push({
        type: "image",
        uri: firstUploaded.uri,
        mime_type: firstUploaded.mimeType
      });
    } else {
      const lastUploaded = await uploadLocalFileToGemini(ai, lastAbs, "image/png");
      inputParts.push({
        type: "image",
        uri: lastUploaded.uri,
        mime_type: lastUploaded.mimeType
      });
    }
  }
  const refUrls = Array.isArray(params.referenceImageUrls) ? params.referenceImageUrls.filter(Boolean) : [];
  const uploadedRefCount = [];
  for (const rUrl of refUrls) {
    const refAbs = await resolveLocalAssetPath(rUrl);
    if (refAbs) {
      const up = await uploadLocalFileToGemini(ai, refAbs, "image/png");
      inputParts.push({
        type: "image",
        uri: up.uri,
        mime_type: up.mimeType
      });
      uploadedRefCount.push(1);
    }
  }
  const extendAbs = await resolveLocalAssetPath(params.extendVideoUrl);
  let tempStrippedVideo = null;
  try {
    if (extendAbs) {
      let targetVideoPath = extendAbs;
      if (params.stripAudio) {
        tempStrippedVideo = path3.join(
          VIDEOS_DIR,
          `temp-stripped-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`
        );
        await execFileAsync2("ffmpeg", [
          "-y",
          "-i",
          extendAbs,
          "-c:v",
          "copy",
          "-an",
          tempStrippedVideo
        ]);
        targetVideoPath = tempStrippedVideo;
      }
      const extUp = await uploadLocalFileToGemini(ai, targetVideoPath, "video/mp4");
      inputParts.push({
        type: "video",
        uri: extUp.uri,
        mime_type: extUp.mimeType
      });
    }
  } finally {
    if (tempStrippedVideo && fs3.existsSync(tempStrippedVideo)) {
      try {
        fs3.unlinkSync(tempStrippedVideo);
      } catch {
      }
    }
  }
  let formattedPrompt = prompt;
  if (!prompt.includes("[# Sources") && !prompt.includes("[# References")) {
    if (extendAbs) {
      const sourcesTag = "[# Sources <VIDEO_0>@Video1]";
      if (uploadedRefCount.length > 0) {
        const startImgIdx = (lastAbs ? 2 : firstAbs ? 1 : 0) + 1;
        const refs = uploadedRefCount.map((_, idx) => `<IMAGE_REF_${idx}>@Image${startImgIdx + idx}`).join(" ");
        formattedPrompt = `${sourcesTag} [# References ${refs}] ${prompt}`;
      } else {
        formattedPrompt = `${sourcesTag} ${prompt}`;
      }
    } else if (firstAbs && lastAbs) {
      if (!prompt.includes("<FIRST_FRAME>") && !prompt.includes("<LAST_FRAME>")) {
        formattedPrompt = `<FIRST_FRAME> <LAST_FRAME> ${prompt}`;
      }
    } else if (firstAbs) {
      if (!prompt.includes("<FIRST_FRAME>")) {
        formattedPrompt = `<FIRST_FRAME> ${prompt}`;
      }
    }
  }
  inputParts.push({
    type: "text",
    text: formattedPrompt
  });
  const videoResponseFormat = {
    type: "video",
    delivery: "uri",
    duration: `${durationSec}s`,
    resolution
  };
  if (!extendAbs) {
    videoResponseFormat.aspect_ratio = aspectRatio;
  }
  const createPayload = {
    model: engine,
    input: inputParts,
    response_format: videoResponseFormat
  };
  if (params.previousInteractionId) {
    createPayload.previous_interaction_id = params.previousInteractionId;
  }
  const interaction = await ai.interactions.create(createPayload);
  const outVid = interaction.output_video;
  if (!outVid || !outVid.uri && !outVid.data) {
    throw new Error(
      "\u0E42\u0E21\u0E40\u0E14\u0E25\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C\u0E42\u0E04\u0E27\u0E15\u0E49\u0E32\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E02\u0E2D\u0E07 GEMINI_API_KEY \u0E2B\u0E23\u0E37\u0E2D\u0E1B\u0E23\u0E31\u0E1A Prompt"
    );
  }
  const filename = `omni-flow-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  const outAbsPath = path3.join(VIDEOS_DIR, filename);
  if (outVid.data) {
    fs3.writeFileSync(outAbsPath, Buffer.from(outVid.data, "base64"));
  } else if (outVid.uri) {
    try {
      await ai.files.download({
        file: outVid.uri,
        downloadPath: outAbsPath
      });
    } catch {
      const dlResp = await fetch(outVid.uri, {
        headers: { "x-goog-api-key": geminiKey }
      });
      if (!dlResp.ok) {
        throw new Error(`\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E32\u0E01 Gemini API \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${dlResp.status})`);
      }
      fs3.writeFileSync(outAbsPath, Buffer.from(await dlResp.arrayBuffer()));
    }
  }
  return recordMediaAsset({
    mediaType: "video",
    provider: "google-gemini-video",
    model: engine,
    prompt,
    fileUrl: `/uploads/videos/${filename}`,
    mimeType: "video/mp4",
    aspectRatio,
    durationSec,
    resolution,
    interactionId: interaction.id || "",
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus
  });
}
async function stitchFlowScenesWithFfmpeg(params) {
  const resolvedList = await Promise.all(
    params.sceneVideoUrls.map((u) => resolveLocalAssetPath(u))
  );
  const localPaths = resolvedList.filter((p) => Boolean(p && fs3.existsSync(p)));
  if (localPaths.length === 0) {
    throw new Error("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E25\u0E34\u0E1B\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E09\u0E32\u0E01\u0E17\u0E35\u0E48\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E19\u0E33\u0E21\u0E32\u0E15\u0E31\u0E14\u0E15\u0E48\u0E2D\u0E23\u0E27\u0E21 (Assemble Film)");
  }
  try {
    await execFileAsync2("ffmpeg", ["-version"], { timeout: 4e3 });
  } catch {
    throw new Error(
      "\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C Serverless \u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19\u0E44\u0E21\u0E48\u0E21\u0E35\u0E42\u0E1B\u0E23\u0E41\u0E01\u0E23\u0E21 FFmpeg \u0E15\u0E34\u0E14\u0E15\u0E31\u0E49\u0E07\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E23\u0E27\u0E21\u0E2B\u0E25\u0E32\u0E22\u0E09\u0E32\u0E01 (\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E14\u0E32\u0E27\u0E19\u0E4C\u0E42\u0E2B\u0E25\u0E14\u0E2B\u0E23\u0E37\u0E2D\u0E43\u0E0A\u0E49\u0E04\u0E25\u0E34\u0E1B\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E41\u0E15\u0E48\u0E25\u0E30\u0E09\u0E32\u0E01\u0E08\u0E32\u0E01\u0E04\u0E25\u0E31\u0E07\u0E2A\u0E37\u0E48\u0E2D\u0E44\u0E14\u0E49\u0E17\u0E31\u0E19\u0E17\u0E35\u0E04\u0E23\u0E31\u0E1A)"
    );
  }
  const isPortrait = params.aspectRatio === "9:16";
  const targetW = isPortrait ? 720 : 1280;
  const targetH = isPortrait ? 1280 : 720;
  const normalizedFiles = [];
  const concatListPath = path3.join(VIDEOS_DIR, `concat-list-${Date.now()}.txt`);
  const stitchedRawPath = path3.join(VIDEOS_DIR, `flow-stitched-${Date.now()}.mp4`);
  const finalFilename = `flow-master-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  const finalOutPath = path3.join(VIDEOS_DIR, finalFilename);
  try {
    for (let i = 0; i < localPaths.length; i++) {
      const src = localPaths[i];
      const normPath = path3.join(VIDEOS_DIR, `temp-norm-${Date.now()}-${i}.mp4`);
      let hasAudio = false;
      try {
        const { stdout } = await execFileAsync2("ffprobe", [
          "-v",
          "error",
          "-select_streams",
          "a",
          "-show_entries",
          "stream=codec_type",
          "-of",
          "csv=p=0",
          src
        ]);
        hasAudio = stdout.trim().length > 0;
      } catch {
        hasAudio = false;
      }
      const vf = `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;
      if (hasAudio) {
        await execFileAsync2("ffmpeg", [
          "-y",
          "-i",
          src,
          "-vf",
          vf,
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "21",
          "-c:a",
          "aac",
          "-ar",
          "44100",
          "-ac",
          "2",
          normPath
        ]);
      } else {
        await execFileAsync2("ffmpeg", [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "anullsrc=channel_layout=stereo:sample_rate=44100",
          "-i",
          src,
          "-shortest",
          "-vf",
          vf,
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "21",
          "-c:a",
          "aac",
          "-map",
          "1:v:0",
          "-map",
          "0:a:0",
          normPath
        ]);
      }
      normalizedFiles.push(normPath);
    }
    const listBody = normalizedFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
    fs3.writeFileSync(concatListPath, listBody, "utf-8");
    const voiceoverAbs = await resolveLocalAssetPath(params.voiceoverAudioUrl);
    if (voiceoverAbs && fs3.existsSync(voiceoverAbs)) {
      await execFileAsync2("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-c",
        "copy",
        stitchedRawPath
      ]);
      await execFileAsync2("ffmpeg", [
        "-y",
        "-i",
        stitchedRawPath,
        "-i",
        voiceoverAbs,
        "-filter_complex",
        "[0:a]volume=0.25[bg];[1:a]volume=1.0[vo];[bg][vo]amix=inputs=2:duration=longest:dropout_transition=2[aout]",
        "-map",
        "0:v:0",
        "-map",
        "[aout]",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        "-shortest",
        finalOutPath
      ]);
    } else {
      await execFileAsync2("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        finalOutPath
      ]);
    }
    const masterAsset = await recordMediaAsset({
      mediaType: "video",
      provider: "google-flow-ffmpeg",
      model: "flow-master-timeline",
      prompt: params.projectTitle || `Google Flow Master Film (${localPaths.length} scenes)`,
      fileUrl: `/uploads/videos/${finalFilename}`,
      mimeType: "video/mp4",
      aspectRatio: params.aspectRatio || "16:9"
    });
    return {
      masterVideoUrl: masterAsset.fileUrl,
      clipCount: localPaths.length
    };
  } finally {
    for (const f of [...normalizedFiles, concatListPath, stitchedRawPath]) {
      if (fs3.existsSync(f)) {
        try {
          fs3.unlinkSync(f);
        } catch {
        }
      }
    }
  }
}
function wrapPcm16InWavHeader(pcmData, sampleRate = 24e3, numChannels = 1) {
  if (pcmData.length >= 4 && pcmData.subarray(0, 4).toString("ascii") === "RIFF") {
    return pcmData;
  }
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * bitsPerSample / 8;
  const blockAlign = numChannels * bitsPerSample / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}
async function generateRealAudioOnce(params) {
  const rawText = params.text?.trim();
  if (!rawText) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E1A\u0E17\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E08\u0E23\u0E34\u0E07");
  }
  const cleanTranscript = rawText.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const geminiKey = getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  const openaiKey = getSettingValue("openai_api_key", "OPENAI_API_KEY");
  const elevenKey = getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY");
  const chosenProvider = params.provider || (geminiKey ? "gemini" : elevenKey ? "elevenlabs" : openaiKey ? "openai" : "gemini");
  if (chosenProvider === "gemini") {
    if (!geminiKey) {
      throw new Error(
        "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Google Gemini API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys"
      );
    }
    const ttsModel2 = await resolveLatestModel({
      provider: "gemini",
      capability: "tts",
      requestedModel: params.model || getSettingValue("gemini_tts_model"),
      apiKeyOverride: geminiKey
    });
    const methods = await getGeminiModelMethods(geminiKey, ttsModel2);
    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const voiceName = params.voice || "Kore";
    const deliveryStyle = params.style || "warm, articulate, inspiring Thai educator and executive speaker";
    let audioBuffer2 = null;
    let interactionId = "";
    if (methods.includes("generateContent")) {
      const ttsResp = await ai.models.generateContent({
        model: ttsModel2,
        contents: [{ parts: [{ text: cleanTranscript }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          }
        }
      });
      const inline = ttsResp?.candidates?.[0]?.content?.parts?.find(
        (p) => p?.inlineData?.data
      )?.inlineData;
      if (inline?.data) {
        const rawBuf = Buffer.from(inline.data, "base64");
        const rateMatch = String(inline.mimeType || "").match(/rate=(\d+)/i);
        const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24e3;
        audioBuffer2 = wrapPcm16InWavHeader(rawBuf, sampleRate, 1);
      }
    } else {
      const interaction = await ai.interactions.create({
        model: ttsModel2,
        input: [
          {
            type: "user_input",
            content: [
              {
                type: "text",
                text: cleanTranscript,
                annotations: [
                  {
                    type: "speech_metadata",
                    speaker: "Komkrit",
                    style: deliveryStyle
                  }
                ]
              }
            ]
          }
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: {
            speakers: [{ speaker: "Komkrit", voice: voiceName }]
          }
        }
      });
      interactionId = interaction.id || "";
      const outAudio = interaction.output_audio;
      if (outAudio?.data) {
        audioBuffer2 = wrapPcm16InWavHeader(Buffer.from(outAudio.data, "base64"), 24e3, 1);
      }
    }
    if (!audioBuffer2 || audioBuffer2.length === 0) {
      throw new Error(`Google Gemini TTS (${ttsModel2}) \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32`);
    }
    const filename2 = `tts-gemini-${Date.now()}-${Math.round(Math.random() * 1e4)}.wav`;
    fs3.writeFileSync(path3.join(AUDIO_DIR, filename2), audioBuffer2);
    const fileUrl2 = `/uploads/audio/${filename2}`;
    return recordMediaAsset({
      mediaType: "audio",
      provider: "gemini",
      model: `${ttsModel2} (${voiceName})`,
      prompt: cleanTranscript.slice(0, 300),
      fileUrl: fileUrl2,
      mimeType: "audio/wav",
      interactionId,
      workflowId: params.workflowId ?? null
    });
  }
  if (chosenProvider === "elevenlabs") {
    if (!elevenKey) {
      throw new Error(
        "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 ElevenLabs API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys"
      );
    }
    const ttsModel2 = await resolveLatestModel({
      provider: "elevenlabs",
      capability: "tts",
      requestedModel: params.model || getSettingValue("elevenlabs_model"),
      apiKeyOverride: elevenKey
    });
    const voiceId = await resolveLatestElevenLabsVoice(
      params.voice || getSettingValue("elevenlabs_voice_id"),
      elevenKey
    );
    const resp2 = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "xi-api-key": elevenKey
      },
      body: JSON.stringify({
        text: cleanTranscript,
        model_id: ttsModel2
      })
    });
    if (!resp2.ok) {
      const errTxt = await resp2.text();
      throw new Error(`ElevenLabs TTS API Error (HTTP ${resp2.status}): ${errTxt.slice(0, 200)}`);
    }
    const audioBuffer2 = Buffer.from(await resp2.arrayBuffer());
    const filename2 = `tts-eleven-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp3`;
    fs3.writeFileSync(path3.join(AUDIO_DIR, filename2), audioBuffer2);
    const fileUrl2 = `/uploads/audio/${filename2}`;
    return recordMediaAsset({
      mediaType: "audio",
      provider: "elevenlabs",
      model: `${ttsModel2} (${voiceId})`,
      prompt: cleanTranscript.slice(0, 300),
      fileUrl: fileUrl2,
      mimeType: "audio/mpeg",
      workflowId: params.workflowId ?? null
    });
  }
  if (!openaiKey) {
    throw new Error(
      "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 OpenAI API Key \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys"
    );
  }
  const ttsModel = await resolveLatestModel({
    provider: "openai",
    capability: "tts",
    requestedModel: params.model || getSettingValue("openai_tts_model"),
    apiKeyOverride: openaiKey
  });
  const voice = params.voice || "alloy";
  const resp = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${openaiKey}`
    },
    body: JSON.stringify({
      model: ttsModel,
      voice,
      input: cleanTranscript,
      response_format: "mp3"
    })
  });
  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`OpenAI TTS API Error (HTTP ${resp.status}): ${errTxt.slice(0, 200)}`);
  }
  const audioBuffer = Buffer.from(await resp.arrayBuffer());
  const filename = `tts-openai-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp3`;
  fs3.writeFileSync(path3.join(AUDIO_DIR, filename), audioBuffer);
  const fileUrl = `/uploads/audio/${filename}`;
  return recordMediaAsset({
    mediaType: "audio",
    provider: "openai",
    model: `${ttsModel} (${voice})`,
    prompt: cleanTranscript.slice(0, 300),
    fileUrl,
    mimeType: "audio/mpeg",
    workflowId: params.workflowId ?? null
  });
}
async function withMediaFailover(kind, requested, defaultOrder, hasKey, run) {
  const failoverOn = getSettingValue("ai_failover_enabled") !== "0";
  const candidates = [...requested ? [requested] : [], ...defaultOrder].filter((p, i, a) => a.indexOf(p) === i).filter((p) => hasKey[p]);
  if (candidates.length === 0 || !failoverOn) {
    return run(requested || defaultOrder[0], true);
  }
  const out = await runWithFailover({
    attempts: candidates.map((p) => ({ provider: `${kind}:${p}`, tier: "standard" })),
    call: (a) => {
      const p = a.provider.slice(kind.length + 1);
      return run(p, p === requested);
    },
    timeoutMs: IS_SERVERLESS ? 5e4 : 18e4
  });
  return out.result;
}
async function generateRealImage(params) {
  const hasKey = {
    gemini: Boolean(
      getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY")
    ),
    openai: Boolean(getSettingValue("openai_api_key", "OPENAI_API_KEY"))
  };
  return withMediaFailover(
    "image",
    params.provider,
    ["gemini", "openai"],
    hasKey,
    (p, isReq) => generateRealImageOnce({
      ...params,
      provider: p,
      // a model id belongs to the provider it was picked for
      model: isReq ? params.model : void 0
    })
  );
}
async function generateRealAudio(params) {
  const hasKey = {
    gemini: Boolean(
      getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY")
    ),
    elevenlabs: Boolean(getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY")),
    openai: Boolean(getSettingValue("openai_api_key", "OPENAI_API_KEY"))
  };
  return withMediaFailover(
    "audio",
    params.provider,
    ["gemini", "elevenlabs", "openai"],
    hasKey,
    (p, isReq) => generateRealAudioOnce({
      ...params,
      provider: p,
      // voice names and model ids are provider-specific
      model: isReq ? params.model : void 0,
      voice: isReq ? params.voice : void 0
    })
  );
}

// server/aiEngine.ts
function getProviderConfigs() {
  const geminiKey = getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  const claudeKey = getSettingValue("claude_api_key", "ANTHROPIC_API_KEY");
  const deepseekKey = getSettingValue("deepseek_api_key", "DEEPSEEK_API_KEY");
  const openaiKey = getSettingValue("openai_api_key", "OPENAI_API_KEY");
  const elevenlabsKey = getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY");
  const heygenKey = getSettingValue("heygen_api_key", "HEYGEN_API_KEY");
  const resendKey = getSettingValue("resend_api_key", "RESEND_API_KEY");
  return {
    defaultProvider: getSettingValue("ai_provider") || "auto",
    gemini: {
      apiKey: geminiKey,
      model: getSettingValue("gemini_model"),
      imageModel: getSettingValue("gemini_image_model"),
      videoModel: getSettingValue("gemini_video_model"),
      ttsModel: getSettingValue("gemini_tts_model")
    },
    claude: {
      apiKey: claudeKey,
      model: getSettingValue("claude_model")
    },
    deepseek: {
      apiKey: deepseekKey,
      model: getSettingValue("deepseek_model")
    },
    openai: {
      apiKey: openaiKey,
      model: getSettingValue("openai_model")
    },
    localOpenAi: {
      endpoint: getSettingValue("local_endpoint") || "http://localhost:1234/v1",
      model: getSettingValue("local_model"),
      apiKey: getSettingValue("local_api_key") || ""
    },
    vertexVeo: {
      projectId: getSettingValue("vertex_project_id", "GOOGLE_CLOUD_PROJECT"),
      location: getSettingValue("vertex_location", "GOOGLE_CLOUD_LOCATION") || "us-central1",
      accessToken: getSettingValue("vertex_access_token", "GOOGLE_OAUTH_ACCESS_TOKEN"),
      veoModel: getSettingValue("vertex_veo_model")
    },
    elevenlabs: {
      apiKey: elevenlabsKey,
      model: getSettingValue("elevenlabs_model"),
      voiceId: getSettingValue("elevenlabs_voice_id")
    },
    heygen: {
      apiKey: heygenKey,
      avatarId: getSettingValue("heygen_avatar_id", "HEYGEN_AVATAR_ID"),
      voiceId: getSettingValue("heygen_voice_id", "HEYGEN_VOICE_ID")
    },
    resend: {
      apiKey: resendKey,
      fromEmail: getSettingValue("resend_from_email") || "onboarding@resend.dev"
    }
  };
}
function resolveActiveProvider(requested) {
  const cfg = getProviderConfigs();
  const target = requested || cfg.defaultProvider || "auto";
  if (target !== "auto") {
    return target;
  }
  if (cfg.defaultProvider === "gemini" && cfg.gemini.apiKey) return "gemini";
  if (cfg.defaultProvider === "openai" && cfg.openai.apiKey) return "openai";
  if (cfg.defaultProvider === "claude" && cfg.claude.apiKey) return "claude";
  if (cfg.defaultProvider === "deepseek" && cfg.deepseek.apiKey) return "deepseek";
  if (cfg.gemini.apiKey) return "gemini";
  if (cfg.openai.apiKey) return "openai";
  if (cfg.claude.apiKey) return "claude";
  if (cfg.deepseek.apiKey) return "deepseek";
  throw new Error(
    '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Key \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A AI (\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A Google Gemini, OpenAI ChatGPT, Anthropic Claude \u0E41\u0E25\u0E30 DeepSeek) \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E44\u0E1B\u0E17\u0E35\u0E48\u0E40\u0E21\u0E19\u0E39 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C AI" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E04\u0E35\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07\u0E01\u0E48\u0E2D\u0E19\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E04\u0E23\u0E31\u0E1A'
  );
}
function getActiveKnowledgeContext(topic) {
  return searchKnowledge(topic, 6);
}
function sanitizeApiError(rawMsg, secret) {
  let msg = String(rawMsg || "\u0E40\u0E01\u0E34\u0E14\u0E02\u0E49\u0E2D\u0E1C\u0E34\u0E14\u0E1E\u0E25\u0E32\u0E14\u0E43\u0E19\u0E01\u0E32\u0E23\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D API");
  if (secret && secret.trim().length > 6) {
    msg = msg.split(secret.trim()).join("***");
  }
  return msg;
}
async function callProviderOnce(params) {
  const cfg = getProviderConfigs();
  const provider = params.provider && params.provider !== "auto" ? params.provider : resolveActiveProvider(params.provider);
  const startedAt = Date.now();
  if (provider === "gemini") {
    const apiKey = params.apiKeyOverride?.trim() || cfg.gemini.apiKey;
    if (!apiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 Google Gemini API Key \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E44\u0E1B\u0E17\u0E35\u0E48\u0E1B\u0E38\u0E48\u0E21 "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E04\u0E35\u0E22\u0E4C AI" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E27\u0E32\u0E07\u0E04\u0E35\u0E22\u0E4C\u0E41\u0E25\u0E30\u0E01\u0E14\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E01\u0E48\u0E2D\u0E19\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E04\u0E23\u0E31\u0E1A'
      );
    }
    try {
      const model = await pickTextModel("gemini", params, cfg.gemini.model, apiKey);
      const methods = await getGeminiModelMethods(apiKey, model);
      const supportsGenerateContent = methods.length === 0 || methods.includes("generateContent");
      const ai = new GoogleGenAI2({ apiKey });
      if (!supportsGenerateContent) {
        const inputPayload = params.messages.length === 1 && params.messages[0].role === "user" ? params.messages[0].content : params.messages.map((m) => ({
          type: m.role === "assistant" ? "model_output" : "user_input",
          content: [{ type: "text", text: m.content }]
        }));
        const createReq = {
          model,
          input: inputPayload
        };
        if (params.systemInstruction) {
          createReq.system_instruction = params.systemInstruction;
        }
        if (params.jsonMode) {
          createReq.response_format = {
            type: "text",
            mime_type: "application/json"
          };
        }
        const interaction = await ai.interactions.create(createReq);
        const text3 = (interaction.output_text || "").trim();
        if (!text3) {
          throw new Error(`Google Gemini (${model}) \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E04\u0E48\u0E32\u0E27\u0E48\u0E32\u0E07`);
        }
        return {
          text: text3,
          provider: "gemini",
          model,
          engineLabel: `Google Gemini (${model})`,
          latencyMs: Date.now() - startedAt
        };
      }
      let genResp;
      try {
        genResp = await ai.models.generateContent({
          model,
          contents: params.messages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [{ text: m.content }]
          })),
          config: {
            ...params.systemInstruction ? { systemInstruction: params.systemInstruction } : {},
            ...typeof params.temperature === "number" ? { temperature: params.temperature } : {},
            ...params.jsonMode ? { responseMimeType: "application/json" } : {}
          }
        });
      } catch (firstErr) {
        const errMsg = String(firstErr?.message || "");
        if (/temperature|responseMimeType|JSON|Developer instruction|systemInstruction/i.test(errMsg)) {
          const fallbackMessages = params.messages.map((m, idx) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [
              {
                text: idx === 0 && m.role === "user" && params.systemInstruction ? `${params.systemInstruction}

${m.content}` : m.content
              }
            ]
          }));
          genResp = await ai.models.generateContent({
            model,
            contents: fallbackMessages
          });
        } else {
          throw firstErr;
        }
      }
      const text2 = (genResp.text || "").trim();
      if (!text2) {
        throw new Error(`Google Gemini (${model}) \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E04\u0E48\u0E32\u0E27\u0E48\u0E32\u0E07`);
      }
      const gu = genResp.usageMetadata || {};
      return {
        text: text2,
        provider: "gemini",
        model,
        engineLabel: `Google Gemini (${model})`,
        latencyMs: Date.now() - startedAt,
        usage: {
          inputTokens: Number(gu.promptTokenCount || 0),
          outputTokens: Number(gu.candidatesTokenCount || 0),
          cachedTokens: Number(gu.cachedContentTokenCount || 0)
        }
      };
    } catch (err) {
      throw new Error(sanitizeApiError(err.message, apiKey));
    }
  }
  if (provider === "claude") {
    const apiKey = params.apiKeyOverride?.trim() || cfg.claude.apiKey;
    if (!apiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 Anthropic Claude API Key \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
      );
    }
    const model = await pickTextModel("claude", params, cfg.claude.model, apiKey);
    const body = {
      model,
      max_tokens: 16e3,
      messages: params.messages.map((m) => ({
        role: m.role,
        content: m.content
      }))
    };
    if (params.systemInstruction) {
      body.system = params.cacheSystem ? [
        {
          type: "text",
          text: params.systemInstruction,
          cache_control: { type: "ephemeral" }
        }
      ] : params.systemInstruction;
    }
    if (typeof params.temperature === "number") {
      body.temperature = params.temperature;
    }
    let data2 = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify(body)
      });
      data2 = await resp.json();
      if (resp.ok) break;
      const errMsg = String(data2?.error?.message || "");
      if (/temperature/i.test(errMsg) && "temperature" in body) {
        delete body.temperature;
        continue;
      }
      if (/max_tokens/i.test(errMsg) && body.max_tokens > 4096) {
        body.max_tokens = body.max_tokens > 8192 ? 8192 : 4096;
        continue;
      }
      throw new Error(errMsg || `Anthropic Claude API Error (HTTP ${resp.status})`);
    }
    const blocks = Array.isArray(data2?.content) ? data2.content : [];
    const text2 = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    const thinking = blocks.filter((b) => b.type === "thinking").map((b) => b.thinking).join("\n").trim();
    if (!text2) {
      throw new Error(`Anthropic Claude (${model}) \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A`);
    }
    return {
      text: text2,
      reasoning: thinking || void 0,
      provider: "claude",
      model,
      engineLabel: `Anthropic Claude (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: Number(data2?.usage?.input_tokens || 0) + Number(data2?.usage?.cache_read_input_tokens || 0) + Number(data2?.usage?.cache_creation_input_tokens || 0),
        outputTokens: Number(data2?.usage?.output_tokens || 0),
        cachedTokens: Number(data2?.usage?.cache_read_input_tokens || 0)
      }
    };
  }
  if (provider === "deepseek") {
    const apiKey = params.apiKeyOverride?.trim() || cfg.deepseek.apiKey;
    if (!apiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 DeepSeek API Key \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
      );
    }
    const model = await pickTextModel("deepseek", params, cfg.deepseek.model, apiKey);
    const isReasoner = /reasoner/i.test(model);
    const apiMessages2 = [];
    if (params.systemInstruction) {
      apiMessages2.push({ role: "system", content: params.systemInstruction });
    }
    for (const m of params.messages) {
      apiMessages2.push({ role: m.role, content: m.content });
    }
    const body = {
      model,
      messages: apiMessages2,
      max_tokens: 8192
    };
    if (!isReasoner && typeof params.temperature === "number") {
      body.temperature = params.temperature;
    }
    if (params.jsonMode && !isReasoner) {
      body.response_format = { type: "json_object" };
    }
    let data2 = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const resp = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(body)
      });
      data2 = await resp.json();
      if (resp.ok) break;
      const errMsg = String(data2?.error?.message || "");
      if (/temperature/i.test(errMsg) && "temperature" in body) {
        delete body.temperature;
        continue;
      }
      if (/response_format/i.test(errMsg) && "response_format" in body) {
        delete body.response_format;
        continue;
      }
      if (/max_tokens/i.test(errMsg) && body.max_tokens > 4096) {
        body.max_tokens = body.max_tokens > 8192 ? 8192 : 4096;
        continue;
      }
      throw new Error(errMsg || `DeepSeek API Error (HTTP ${resp.status})`);
    }
    const msg = data2?.choices?.[0]?.message;
    const text2 = (msg?.content || "").trim();
    const reasoning = (msg?.reasoning_content || "").trim();
    if (!text2) {
      throw new Error(`DeepSeek (${model}) \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A`);
    }
    return {
      text: text2,
      reasoning: reasoning || void 0,
      provider: "deepseek",
      model,
      engineLabel: `DeepSeek (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: Number(data2?.usage?.prompt_tokens || 0),
        outputTokens: Number(data2?.usage?.completion_tokens || 0),
        cachedTokens: Number(data2?.usage?.prompt_cache_hit_tokens || 0)
      }
    };
  }
  if (provider === "openai") {
    const apiKey = params.apiKeyOverride?.trim() || cfg.openai.apiKey;
    if (!apiKey) {
      throw new Error(
        '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 OpenAI (ChatGPT) API Key \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32 "\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Keys & Providers"'
      );
    }
    const model = await pickTextModel("openai", params, cfg.openai.model, apiKey);
    const isReasoningSeries = /^o\d/i.test(model);
    const apiMessages2 = [];
    if (params.systemInstruction) {
      const sysContent = params.jsonMode && !/json/i.test(params.systemInstruction) ? `${params.systemInstruction}
Return valid JSON.` : params.systemInstruction;
      apiMessages2.push({
        role: isReasoningSeries ? "developer" : "system",
        content: sysContent
      });
    } else if (params.jsonMode) {
      apiMessages2.push({
        role: isReasoningSeries ? "developer" : "system",
        content: "Respond strictly with valid JSON."
      });
    }
    for (const m of params.messages) {
      apiMessages2.push({ role: m.role, content: m.content });
    }
    const body = {
      model,
      messages: apiMessages2
    };
    if (params.jsonMode && !isReasoningSeries) {
      body.response_format = { type: "json_object" };
    }
    let data2 = null;
    let usedResponsesApi = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(body)
      });
      data2 = await resp.json();
      if (resp.ok) break;
      const errMsg = String(data2?.error?.message || "");
      if (/v1\/responses|not a chat model|not supported in the v1\/chat\/completions/i.test(errMsg)) {
        const respBody = {
          model,
          input: params.messages.map((m) => ({
            role: m.role,
            content: m.content
          }))
        };
        if (params.systemInstruction) {
          respBody.instructions = params.jsonMode && !/json/i.test(params.systemInstruction) ? `${params.systemInstruction}
Return valid JSON.` : params.systemInstruction;
        }
        const r2 = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify(respBody)
        });
        const d2 = await r2.json();
        if (!r2.ok) {
          throw new Error(
            d2?.error?.message || `OpenAI Responses API Error (HTTP ${r2.status})`
          );
        }
        data2 = d2;
        usedResponsesApi = true;
        break;
      }
      if (/temperature/i.test(errMsg) && "temperature" in body) {
        delete body.temperature;
        continue;
      }
      if (/response_format/i.test(errMsg) && "response_format" in body) {
        delete body.response_format;
        continue;
      }
      if (/role.*system|developer/i.test(errMsg) && Array.isArray(body.messages)) {
        const hasSys = body.messages.some((m) => m.role === "system");
        if (hasSys) {
          body.messages = body.messages.map(
            (m) => m.role === "system" ? { ...m, role: "developer" } : m
          );
          continue;
        }
      }
      throw new Error(
        errMsg || `OpenAI ChatGPT API Error (HTTP ${resp.status})`
      );
    }
    let text2 = "";
    if (usedResponsesApi) {
      if (typeof data2?.output_text === "string" && data2.output_text.trim()) {
        text2 = data2.output_text.trim();
      } else if (Array.isArray(data2?.output)) {
        const parts = [];
        for (const item of data2.output) {
          if (Array.isArray(item?.content)) {
            for (const c of item.content) {
              if (typeof c?.text === "string") parts.push(c.text);
            }
          }
        }
        text2 = parts.join("\n").trim();
      }
    } else {
      const rawContent = data2?.choices?.[0]?.message?.content;
      if (typeof rawContent === "string") {
        text2 = rawContent.trim();
      } else if (Array.isArray(rawContent)) {
        text2 = rawContent.map((p) => typeof p?.text === "string" ? p.text : "").join("\n").trim();
      }
    }
    if (!text2) {
      const refusal = data2?.choices?.[0]?.message?.refusal;
      throw new Error(
        refusal ? `OpenAI (${model}) \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E04\u0E33\u0E02\u0E2D: ${refusal}` : `OpenAI ChatGPT (${model}) \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A`
      );
    }
    return {
      text: text2,
      provider: "openai",
      model,
      engineLabel: `OpenAI ChatGPT (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: Number(data2?.usage?.prompt_tokens ?? data2?.usage?.input_tokens ?? 0),
        outputTokens: Number(data2?.usage?.completion_tokens ?? data2?.usage?.output_tokens ?? 0),
        cachedTokens: Number(
          data2?.usage?.prompt_tokens_details?.cached_tokens ?? data2?.usage?.input_tokens_details?.cached_tokens ?? 0
        )
      }
    };
  }
  const endpoint = cfg.localOpenAi.endpoint.replace(/\/$/, "");
  const localKey = params.apiKeyOverride?.trim() || cfg.localOpenAi.apiKey;
  const localModel = await pickTextModel("openai_compatible", params, cfg.localOpenAi.model, localKey);
  const headers = { "Content-Type": "application/json" };
  if (localKey) {
    headers.Authorization = `Bearer ${localKey}`;
  }
  const apiMessages = [];
  if (params.systemInstruction) {
    apiMessages.push({ role: "system", content: params.systemInstruction });
  }
  for (const m of params.messages) {
    apiMessages.push({ role: m.role, content: m.content });
  }
  const compatBody = {
    model: localModel,
    messages: apiMessages
  };
  if (typeof params.temperature === "number") {
    compatBody.temperature = params.temperature;
  }
  let data = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(compatBody)
    });
    if (resp.ok) {
      data = await resp.json();
      break;
    }
    const errText = await resp.text();
    if (/temperature/i.test(errText) && "temperature" in compatBody) {
      delete compatBody.temperature;
      continue;
    }
    throw new Error(
      `OpenAI-Compatible Server (${endpoint}) \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A HTTP ${resp.status}: ${errText.slice(0, 200)}`
    );
  }
  const text = (data?.choices?.[0]?.message?.content || "").trim();
  if (!text) {
    throw new Error(`OpenAI-Compatible Server (${localModel}) \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A`);
  }
  return {
    text,
    provider: "openai_compatible",
    model: localModel,
    engineLabel: `OpenAI-Compatible (${localModel})`,
    latencyMs: Date.now() - startedAt,
    usage: {
      inputTokens: Number(data?.usage?.prompt_tokens || 0),
      outputTokens: Number(data?.usage?.completion_tokens || 0),
      cachedTokens: Number(data?.usage?.prompt_tokens_details?.cached_tokens || 0)
    }
  };
}
async function pickTextModel(provider, params, configuredModel, apiKey) {
  const explicit = (params.model || "").trim();
  if (!explicit && params.tier === "economy") {
    const eco = await resolveEconomyTextModel({ provider, apiKeyOverride: apiKey });
    if (eco) return eco;
  }
  return resolveLatestModel({
    provider,
    capability: "text",
    requestedModel: explicit || configuredModel,
    apiKeyOverride: apiKey
  });
}
var STANDARD_ORDER = ["gemini", "openai", "claude", "deepseek"];
var ECONOMY_ORDER = ["deepseek", "gemini", "openai", "claude"];
var ALL_PROVIDERS = [
  "gemini",
  "openai",
  "claude",
  "deepseek",
  "openai_compatible"
];
var CACHE_TTL_MS2 = 30 * 24 * 3600 * 1e3;
function configuredProviderSet() {
  const cfg = getProviderConfigs();
  const set = /* @__PURE__ */ new Set();
  if (cfg.gemini.apiKey) set.add("gemini");
  if (cfg.openai.apiKey) set.add("openai");
  if (cfg.claude.apiKey) set.add("claude");
  if (cfg.deepseek.apiKey) set.add("deepseek");
  const localEndpoint = getSettingValue("local_endpoint").trim();
  const customEndpoint = Boolean(localEndpoint) && localEndpoint !== "http://localhost:1234/v1";
  if (customEndpoint || getSettingValue("local_model").trim() || getSettingValue("local_api_key").trim()) {
    set.add("openai_compatible");
  }
  return set;
}
function readProviderOrder(settingKey, fallback) {
  const raw = getSettingValue(settingKey).trim();
  let list = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed.map(String);
    } catch {
      list = raw.split(",").map((x) => x.trim());
    }
  }
  const valid = list.filter(
    (x) => ALL_PROVIDERS.includes(x)
  );
  const merged = [...valid, ...fallback].filter((p, i, a) => a.indexOf(p) === i);
  return merged;
}
function buildAttempts(params) {
  const cfg = getProviderConfigs();
  const configured = configuredProviderSet();
  const economy = params.tier === "economy";
  const requested = params.provider && params.provider !== "auto" ? params.provider : cfg.defaultProvider && cfg.defaultProvider !== "auto" ? cfg.defaultProvider : null;
  const baseOrder = readProviderOrder(
    economy ? "ai_economy_order" : "ai_fallback_order",
    economy ? ECONOMY_ORDER : STANDARD_ORDER
  );
  const full = [...baseOrder, "openai_compatible"].filter(
    (p, i, a) => a.indexOf(p) === i
  );
  const ordered = [...requested ? [requested] : [], ...full].filter((p, i, a) => a.indexOf(p) === i).filter((p) => configured.has(p));
  if (ordered.length === 0) {
    resolveActiveProvider(params.provider);
    throw new Error("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Key \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A AI \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32");
  }
  const standard = ordered.map((provider) => ({ provider, tier: "standard" }));
  const cheap = ordered.map((provider) => ({ provider, tier: "economy" }));
  if (params.model) return standard;
  if (economy) return [...cheap, ...standard];
  return [...standard, ...cheap];
}
function cacheKeyFor(params) {
  return crypto3.createHash("sha256").update(
    JSON.stringify([
      params.systemInstruction || "",
      params.messages,
      params.temperature ?? null,
      Boolean(params.jsonMode),
      params.tier === "economy" ? "e" : "s"
    ])
  ).digest("hex");
}
function readLlmCache(key) {
  try {
    const row2 = db.prepare("SELECT response_text, provider, model, created_at FROM ai_cache WHERE cache_key = ?").get(key);
    if (!row2) return null;
    if (Date.now() - new Date(row2.created_at).getTime() > CACHE_TTL_MS2) {
      db.prepare("DELETE FROM ai_cache WHERE cache_key = ?").run(key);
      return null;
    }
    db.prepare("UPDATE ai_cache SET hits = hits + 1, last_hit_at = ? WHERE cache_key = ?").run(
      (/* @__PURE__ */ new Date()).toISOString(),
      key
    );
    return {
      text: row2.response_text,
      provider: row2.provider || "gemini",
      model: row2.model,
      engineLabel: `\u0E41\u0E04\u0E0A\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E40\u0E14\u0E34\u0E21 (${row2.provider} ${row2.model}) \u2022 \u0E44\u0E21\u0E48\u0E40\u0E2A\u0E35\u0E22\u0E04\u0E48\u0E32 API`,
      latencyMs: 0,
      cacheHit: true,
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }
    };
  } catch {
    return null;
  }
}
function writeLlmCache(key, r) {
  try {
    db.prepare(
      `INSERT OR REPLACE INTO ai_cache (cache_key, response_text, provider, model, hits, created_at)
       VALUES (?, ?, ?, ?, 0, ?)`
    ).run(key, r.text, r.provider, r.model, (/* @__PURE__ */ new Date()).toISOString());
  } catch {
  }
}
function logAiAttempts(attempts, result, batchId) {
  try {
    const ins = db.prepare(
      `INSERT INTO ai_call_log (
        created_at, provider, model, tier, ok, latency_ms, error, error_kind,
        failed_over_from, batch_id, input_tokens, output_tokens, cached_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let firstFailed = "";
    for (const a of attempts) {
      ins.run(
        now,
        a.provider,
        a.ok && result ? result.model : "",
        a.tier,
        a.ok ? 1 : 0,
        a.latencyMs,
        a.error || "",
        a.kind || "",
        a.ok ? firstFailed : "",
        batchId ?? null,
        a.ok && result?.usage ? result.usage.inputTokens : 0,
        a.ok && result?.usage ? result.usage.outputTokens : 0,
        a.ok && result?.usage ? result.usage.cachedTokens : 0
      );
      if (!a.ok && !firstFailed) firstFailed = a.provider;
    }
    if (Math.random() < 0.02) {
      db.prepare("DELETE FROM ai_call_log WHERE created_at < datetime('now','-30 day')").run();
    }
  } catch {
  }
}
var ATTEMPT_TIMEOUT_MS = Number(process.env.AI_ATTEMPT_TIMEOUT_MS) || (IS_SERVERLESS ? 45e3 : 15e4);
async function callRealLlm(params) {
  const hasOverride = Boolean(params.apiKeyOverride?.trim());
  const useFailover = params.failover !== false && !hasOverride && getSettingValue("ai_failover_enabled") !== "0";
  const validateText = (text) => {
    if (params.jsonMode) extractStrictJson(text);
    params.validate?.(text);
  };
  const useCache = Boolean(params.cache) && !hasOverride;
  const key = useCache ? cacheKeyFor(params) : "";
  if (useCache) {
    const hit = readLlmCache(key);
    if (hit) return hit;
  }
  if (!useFailover) {
    const r = await callProviderOnce(params);
    r.text = stripEmoji(r.text);
    validateText(r.text);
    if (useCache) writeLlmCache(key, r);
    return r;
  }
  const attempts = buildAttempts(params);
  const requested = params.provider && params.provider !== "auto" ? params.provider : null;
  try {
    const out = await runWithFailover({
      attempts,
      call: async (spec) => {
        const r = await callProviderOnce({
          ...params,
          provider: spec.provider,
          tier: spec.tier,
          // an explicit model id belongs to the provider it was chosen for
          model: spec.provider === requested ? params.model : void 0
        });
        r.text = stripEmoji(r.text);
        return r;
      },
      validate: (r) => validateText(r.text),
      timeoutMs: ATTEMPT_TIMEOUT_MS,
      totalBudgetMs: IS_SERVERLESS ? 55e3 : void 0
    });
    const failed = Array.from(
      new Set(out.attempts.filter((a) => !a.ok).map((a) => a.provider))
    );
    const result = {
      ...out.result,
      tier: out.spec.tier,
      attempts: out.attempts,
      failedOverFrom: failed.length ? failed : void 0,
      engineLabel: failed.length ? `${out.result.engineLabel} \u2022 \u0E2A\u0E25\u0E31\u0E1A\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E08\u0E32\u0E01 ${failed.join(", ")}` : out.result.engineLabel
    };
    logAiAttempts(out.attempts, result, params.batchId);
    if (useCache) writeLlmCache(key, result);
    return result;
  } catch (err) {
    if (err instanceof AllProvidersFailedError) {
      logAiAttempts(err.attempts, null, params.batchId);
    }
    throw err;
  }
}
function sanitizeJsonControlChars(src) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "	") {
        out += "\\t";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}
function extractStrictJson(rawText) {
  const fencedMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cleaned = (fencedMatch ? fencedMatch[1] : rawText).replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim();
  const tryParse = (candidate) => {
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch {
      try {
        return { ok: true, value: JSON.parse(sanitizeJsonControlChars(candidate)) };
      } catch {
        return { ok: false };
      }
    }
  };
  const direct = tryParse(cleaned);
  if (direct.ok) return direct.value;
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = tryParse(cleaned.slice(firstBrace, lastBrace + 1));
    if (sliced.ok) return sliced.value;
  }
  throw new Error("\u0E42\u0E21\u0E40\u0E14\u0E25 AI \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A JSON \u0E17\u0E35\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E25\u0E2D\u0E07\u0E2A\u0E31\u0E48\u0E07\u0E07\u0E32\u0E19\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07");
}
async function testProviderConnection(params) {
  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    apiKeyOverride: params.apiKey,
    failover: false,
    systemInstruction: "You are an API connectivity verifier. Reply concisely in Thai.",
    messages: [
      {
        role: "user",
        content: "\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E01\u0E32\u0E23\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E23\u0E30\u0E1A\u0E1A \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT \u0E2A\u0E31\u0E49\u0E19\u0E46 1 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04"
      }
    ]
  });
  return {
    ok: true,
    provider: res.provider,
    model: res.model,
    engineLabel: res.engineLabel,
    latencyMs: res.latencyMs,
    sampleReply: res.text
  };
}
async function chatWithRealModel(params) {
  const userMsg = params.message?.trim();
  if (!userMsg) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E19\u0E17\u0E19\u0E32");
  }
  const historyRows = db.prepare(
    "SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id ASC LIMIT 24"
  ).all(params.sessionId);
  let systemInstruction = '\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D\u0E1C\u0E39\u0E49\u0E0A\u0E48\u0E27\u0E22 AI \u0E2D\u0E31\u0E08\u0E09\u0E23\u0E34\u0E22\u0E30\u0E1B\u0E23\u0E30\u0E08\u0E33\u0E2A\u0E15\u0E39\u0E14\u0E34\u0E42\u0E2D "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" (\u0E2A\u0E42\u0E25\u0E41\u0E01\u0E19: \u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E31\u0E07\u0E04\u0E21 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2D\u0E19\u0E32\u0E04\u0E15\u0E17\u0E35\u0E48\u0E14\u0E35\u0E01\u0E27\u0E48\u0E32) \u0E0A\u0E48\u0E27\u0E22\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C \u0E27\u0E34\u0E08\u0E31\u0E22 \u0E23\u0E48\u0E32\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E41\u0E25\u0E30\u0E27\u0E32\u0E07\u0E01\u0E25\u0E22\u0E38\u0E17\u0E18\u0E4C\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E40\u0E09\u0E35\u0E22\u0E1A\u0E04\u0E21 \u0E41\u0E21\u0E48\u0E19\u0E22\u0E33 \u0E41\u0E25\u0E30\u0E19\u0E33\u0E44\u0E1B\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07';
  if (params.useKnowledgeBase !== false) {
    const kb = getActiveKnowledgeContext(userMsg);
    if (kb.length > 0) {
      const kbStr = kb.map((k, idx) => `[KB-${idx + 1}] ${k.title}: ${k.summary} \u2014 ${k.content}`).join("\n");
      systemInstruction += `

\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E02\u0E2D\u0E07\u0E2D\u0E07\u0E04\u0E4C\u0E01\u0E23 (Knowledge Base):
${kbStr}`;
    }
  }
  const messages = [
    ...historyRows.map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: userMsg }
  ];
  const llmRes = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages,
    temperature: 0.65
  });
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const ins = db.prepare(
    `INSERT INTO ai_chat_messages (
      session_id, provider, model, role, content, reasoning, latency_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  ins.run(params.sessionId, llmRes.provider, llmRes.model, "user", userMsg, "", 0, now);
  const assistantRow = ins.run(
    params.sessionId,
    llmRes.provider,
    llmRes.model,
    "assistant",
    llmRes.text,
    llmRes.reasoning || "",
    llmRes.latencyMs,
    now
  );
  return {
    id: Number(assistantRow.lastInsertRowid),
    sessionId: params.sessionId,
    provider: llmRes.provider,
    model: llmRes.model,
    engineLabel: llmRes.engineLabel,
    reply: llmRes.text,
    reasoning: llmRes.reasoning || "",
    latencyMs: llmRes.latencyMs,
    createdAt: now
  };
}
async function generateFlowStoryboardWithLlm(params) {
  const count = Math.min(5, Math.max(2, Number(params.sceneCount) || 3));
  const kb = getActiveKnowledgeContext(`${params.title} ${params.concept}`);
  const kbText = kb.map((k) => `- ${k.title}: ${k.summary}`).join("\n");
  const systemInstruction = `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D AI Film Director \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E23\u0E30\u0E1A\u0E1A Google Flow & Google Veo Filmmaking Studio \u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"
\u0E08\u0E07\u0E2D\u0E2D\u0E01\u0E41\u0E1A\u0E1A Storyboard \u0E20\u0E32\u0E1E\u0E22\u0E19\u0E15\u0E23\u0E4C\u0E2A\u0E31\u0E49\u0E19\u0E08\u0E33\u0E19\u0E27\u0E19 ${count} \u0E09\u0E32\u0E01 (Scenes) \u0E17\u0E35\u0E48\u0E21\u0E35\u0E04\u0E27\u0E32\u0E21\u0E15\u0E48\u0E2D\u0E40\u0E19\u0E37\u0E48\u0E2D\u0E07\u0E01\u0E31\u0E19\u0E17\u0E31\u0E49\u0E07\u0E15\u0E31\u0E27\u0E25\u0E30\u0E04\u0E23 \u0E41\u0E2A\u0E07 \u0E2A\u0E35 \u0E41\u0E25\u0E30\u0E21\u0E38\u0E21\u0E01\u0E25\u0E49\u0E2D\u0E07
\u0E42\u0E14\u0E22\u0E41\u0E15\u0E48\u0E25\u0E30\u0E09\u0E32\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35:
- firstFramePrompt (\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29 \u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E20\u0E32\u0E1E\u0E16\u0E48\u0E32\u0E22\u0E20\u0E32\u0E1E\u0E22\u0E19\u0E15\u0E23\u0E4C \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E Keyframe \u0E15\u0E49\u0E19\u0E09\u0E32\u0E01\u0E14\u0E49\u0E27\u0E22\u0E42\u0E21\u0E40\u0E14\u0E25 Google Gemini Image \u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14)
- lastFramePrompt (\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29 \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E20\u0E32\u0E1E\u0E17\u0E49\u0E32\u0E22\u0E09\u0E32\u0E01\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E01\u0E34\u0E14 Smooth Transition \u0E2B\u0E32\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23)
- videoMotionPrompt (\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29 \u0E23\u0E30\u0E1A\u0E38\u0E01\u0E32\u0E23\u0E40\u0E04\u0E25\u0E37\u0E48\u0E2D\u0E19\u0E01\u0E25\u0E49\u0E2D\u0E07 \u0E01\u0E32\u0E23\u0E02\u0E22\u0E31\u0E1A\u0E02\u0E2D\u0E07\u0E15\u0E31\u0E27\u0E41\u0E1A\u0E1A \u0E41\u0E2A\u0E07 \u0E41\u0E25\u0E30\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E01\u0E32\u0E28 \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E48\u0E07\u0E40\u0E02\u0E49\u0E32 Google Veo / Google Flow Video)
- narrationThai (\u0E1A\u0E17\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E42\u0E21\u0E40\u0E14\u0E25 Google Gemini TTS \u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14 \u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A\u0E1E\u0E2D\u0E14\u0E35\u0E01\u0E31\u0E1A\u0E40\u0E27\u0E25\u0E32\u0E09\u0E32\u0E01)
\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E2B\u0E49\u0E32\u0E21\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E37\u0E48\u0E19\u0E19\u0E2D\u0E01 JSON`;
  const userPrompt = `\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: ${params.title}
\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14 / \u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E2B\u0E25\u0E31\u0E01: ${params.concept}
\u0E2A\u0E31\u0E14\u0E2A\u0E48\u0E27\u0E19\u0E20\u0E32\u0E1E: ${params.aspectRatio || "16:9"}
\u0E08\u0E33\u0E19\u0E27\u0E19\u0E09\u0E32\u0E01: ${count} \u0E09\u0E32\u0E01
\u0E1A\u0E23\u0E34\u0E1A\u0E17\u0E41\u0E1A\u0E23\u0E19\u0E14\u0E4C \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT:
${kbText}

\u0E15\u0E2D\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E19\u0E35\u0E49\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19:
{
  "scenes": [
    {
      "id": "scene-1",
      "sceneNumber": 1,
      "title": "\u0E0A\u0E37\u0E48\u0E2D\u0E09\u0E32\u0E01\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22",
      "durationSec": 6,
      "firstFramePrompt": "Detailed cinematic English image prompt for start frame...",
      "lastFramePrompt": "Detailed cinematic English image prompt for end frame...",
      "videoMotionPrompt": "Detailed English Veo/Flow camera & motion prompt with ambient sound...",
      "narrationThai": "\u0E1A\u0E17\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E02\u0E2D\u0E07\u0E09\u0E32\u0E01\u0E19\u0E35\u0E49"
    }
  ]
}`;
  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: "user", content: userPrompt }],
    temperature: 0.65,
    jsonMode: true
  });
  const parsed = extractStrictJson(res.text);
  const rawScenes = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
  if (rawScenes.length === 0) {
    throw new Error("AI Director \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E09\u0E32\u0E01\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07");
  }
  const scenes = rawScenes.map((s, idx) => ({
    id: `scene-${idx + 1}-${Date.now()}`,
    sceneNumber: idx + 1,
    title: String(s.title || `\u0E09\u0E32\u0E01\u0E17\u0E35\u0E48 ${idx + 1}`),
    durationSec: Math.min(10, Math.max(4, Number(s.durationSec) || 6)),
    firstFramePrompt: String(s.firstFramePrompt || ""),
    lastFramePrompt: String(s.lastFramePrompt || ""),
    videoMotionPrompt: String(s.videoMotionPrompt || ""),
    narrationThai: String(s.narrationThai || ""),
    firstFrameUrl: "",
    lastFrameUrl: "",
    videoClipUrl: "",
    interactionId: ""
  }));
  return {
    engineLabel: res.engineLabel,
    scenes
  };
}
function validateWorkflowText(text) {
  const parsed = extractStrictJson(text);
  const article = parsed?.scriptOutput?.fullArticleMarkdown;
  if (!parsed || typeof parsed.ceoOutput !== "object" || typeof article !== "string" || article.trim().length < 200) {
    throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E02\u0E32\u0E14 ceoOutput \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E31\u0E49\u0E19\u0E1C\u0E34\u0E14\u0E1B\u0E01\u0E15\u0E34");
  }
}
async function executeMultiAgentWorkflow(input) {
  const kbItems = input.kbItems && input.kbItems.length ? input.kbItems : getActiveKnowledgeContext(input.topic);
  const kbContextString = kbItems.map(
    (k, i) => `[KB-${i + 1}] ${k.title}: ${k.summary} \u2014 ${k.content} (\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07: ${k.source_ref})`
  ).join("\n");
  const categoryNames = {
    education: "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
    innovation: "\u0E19\u0E27\u0E31\u0E15\u0E01\u0E23\u0E23\u0E21",
    society: "\u0E2A\u0E31\u0E07\u0E04\u0E21",
    international: "\u0E15\u0E48\u0E32\u0E07\u0E1B\u0E23\u0E30\u0E40\u0E17\u0E28",
    career: "\u0E2D\u0E32\u0E0A\u0E35\u0E1E & \u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32",
    "ai-tech": "AI & \u0E40\u0E17\u0E04\u0E42\u0E19\u0E42\u0E25\u0E22\u0E35",
    special: "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1E\u0E34\u0E40\u0E28\u0E29"
  };
  const catLabel = categoryNames[input.category] || "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32";
  const systemPrompt = `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D\u0E23\u0E30\u0E1A\u0E1A Multi-Agent AI Content Creation Ecosystem \u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" (\u0E2A\u0E42\u0E25\u0E41\u0E01\u0E19: "\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E31\u0E07\u0E04\u0E21 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2D\u0E19\u0E32\u0E04\u0E15\u0E17\u0E35\u0E48\u0E14\u0E35\u0E01\u0E27\u0E48\u0E32")
\u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19\u0E08\u0E23\u0E34\u0E07\u0E02\u0E2D\u0E07\u0E17\u0E35\u0E21 AI Agents \u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14 (CEO Agent, 01 Research Agent, 02 Idea & Script Agent, 03 Content Design Agent, 04 Visual Creator Agent, 05 Video Production Agent \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A Google Veo & Flow, 06 Audio Production Agent \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A AI Speech TTS, 07 QA Agent 4 \u0E21\u0E34\u0E15\u0E34 \u0E41\u0E25\u0E30 08 Analytics & Omnichannel 8 \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07)
\u0E42\u0E14\u0E22\u0E22\u0E36\u0E14\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E32\u0E01\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 (Knowledge Base) \u0E14\u0E49\u0E32\u0E19\u0E25\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E40\u0E04\u0E23\u0E48\u0E07\u0E04\u0E23\u0E31\u0E14 \u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (fullArticleMarkdown) \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E02\u0E35\u0E22\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14 \u0E25\u0E36\u0E01\u0E0B\u0E36\u0E49\u0E07 \u0E43\u0E0A\u0E49 Markdown \u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D ## \u0E41\u0E25\u0E30 ### \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E02\u0E49\u0E2D\u0E40\u0E2A\u0E19\u0E2D\u0E40\u0E0A\u0E34\u0E07\u0E1B\u0E0F\u0E34\u0E1A\u0E31\u0E15\u0E34\u0E08\u0E23\u0E34\u0E07
\u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON Object \u0E17\u0E35\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E15\u0E32\u0E21\u0E42\u0E04\u0E23\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E38\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E2B\u0E49\u0E32\u0E21\u0E04\u0E23\u0E2D\u0E1A\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E18\u0E34\u0E1A\u0E32\u0E22\u0E2D\u0E37\u0E48\u0E19`;
  const schemaBlock = `\u0E08\u0E07\u0E2A\u0E48\u0E07\u0E04\u0E37\u0E19 JSON Object \u0E17\u0E35\u0E48\u0E21\u0E35\u0E42\u0E04\u0E23\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E41\u0E25\u0E30\u0E0A\u0E19\u0E34\u0E14\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E04\u0E23\u0E1A\u0E17\u0E38\u0E01\u0E1F\u0E34\u0E25\u0E14\u0E4C\u0E14\u0E31\u0E07\u0E19\u0E35\u0E49:
{
  "ceoOutput": {
    "goal": "string",
    "strategy": "string",
    "keyMessage": "string",
    "kpiTargets": ["string"],
    "agentAssignments": [{ "agent": "string", "mission": "string" }]
  },
  "researchOutput": {
    "deepInsights": ["string"],
    "keyFacts": ["string"],
    "trendAnalysis": "string",
    "references": ["string"],
    "kbSourcesUsed": ["string"]
  },
  "scriptOutput": {
    "titleSuggestions": ["string", "string", "string"],
    "selectedTitle": "string",
    "subtitle": "string",
    "excerpt": "string",
    "learningObjectives": ["string"],
    "fullArticleMarkdown": "Markdown \u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 4-6 \u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E48\u0E2D\u0E22",
    "videoScript": "\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27 60 \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35 \u0E41\u0E1A\u0E48\u0E07\u0E0A\u0E48\u0E27\u0E07\u0E40\u0E27\u0E25\u0E32\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19",
    "socialHook": "string"
  },
  "designOutput": {
    "contentStructure": ["string"],
    "brandTone": "string",
    "mindMapNodes": {
      "center": "string",
      "branches": [{ "title": "string", "items": ["string", "string"] }]
    },
    "slideDeckOutline": [{ "slide": 1, "title": "string", "bullet": "string" }],
    "instructionalDesign": "string"
  },
  "visualOutput": {
    "imagePrompts": [
      { "platform": "Google Gemini Image (Auto-Latest)", "prompt": "Detailed English visual prompt..." },
      { "platform": "OpenAI Image (Auto-Latest)", "prompt": "Detailed English infographic/editorial prompt..." }
    ],
    "infographicHeadline": "string",
    "infographicSubpoints": ["string", "string", "string", "string"],
    "generatedSvgDataUrl": "",
    "recommendedTools": ["Google Gemini Image (Auto-Latest)", "OpenAI Image (Auto-Latest)"]
  },
  "videoOutput": {
    "duration": "string",
    "avatarStyle": "string",
    "scenes": [
      { "time": "00:00 - 00:10", "visual": "English/Thai Veo scene prompt", "dialogue": "string", "subtitle": "string", "bRoll": "string" }
    ],
    "recommendedTools": ["Google Flow", "Google Veo (Auto-Latest)", "Google Gemini Video (Auto-Latest)"]
  },
  "audioOutput": {
    "voiceTone": "string",
    "narrationScriptWithCues": "\u0E1A\u0E17\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E1C\u0E25\u0E34\u0E15\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E14\u0E49\u0E27\u0E22 AI Speech TTS",
    "bgmStyle": "string",
    "soundEffects": ["string"],
    "recommendedTools": ["Google Gemini TTS (Auto-Latest)", "ElevenLabs (Auto-Latest)", "OpenAI TTS (Auto-Latest)"]
  },
  "qaOutput": {
    "factCheckScore": 95,
    "factCheckNote": "string",
    "languageScore": 96,
    "languageNote": "string",
    "brandScore": 97,
    "brandNote": "string",
    "riskScore": 98,
    "riskNote": "string",
    "overallScore": 96,
    "verdict": "\u0E1C\u0E48\u0E32\u0E19",
    "improvements": ["string"]
  },
  "analyticsOutput": {
    "predictedReach": "string",
    "predictedEngagement": "string",
    "targetLearnerFit": "string",
    "abHeadlines": ["string", "string"],
    "optimizationTips": ["string"]
  },
  "omnichannelOutput": {
    "youtube": { "title": "string", "description": "string", "tags": ["string"] },
    "facebook": { "post": "string", "engagementQuestion": "string" },
    "tiktok": { "hook": "string", "caption": "string", "hashtags": ["string"] },
    "lineOa": { "headline": "string", "broadcastMessage": "string" },
    "xTwitter": { "thread": ["string", "string"] },
    "instagram": { "carouselSlides": ["string"], "caption": "string" },
    "websiteBlog": { "slug": "string", "seoMeta": "string" },
    "emailNewsletter": { "subject": "string", "previewText": "string", "bodyIntro": "string" },
    "publishedChannels": []
  }
}`;
  const fullSystemPrompt = `${systemPrompt}

\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 (Knowledge Base):
${kbContextString}

${schemaBlock}`;
  const userPrompt = `\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E42\u0E08\u0E17\u0E22\u0E4C (Topic): ${input.topic}
\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E17\u0E35\u0E48\u0E21\u0E32\u0E44\u0E2D\u0E40\u0E14\u0E35\u0E22 (Input Source): ${input.inputSource}
\u0E2B\u0E21\u0E27\u0E14\u0E2B\u0E21\u0E39\u0E48: ${catLabel}
\u0E01\u0E25\u0E38\u0E48\u0E21\u0E1C\u0E39\u0E49\u0E40\u0E23\u0E35\u0E22\u0E19/\u0E40\u0E1B\u0E49\u0E32\u0E2B\u0E21\u0E32\u0E22: ${input.targetAudience}
\u0E40\u0E2A\u0E32\u0E2B\u0E25\u0E31\u0E01\u0E18\u0E38\u0E23\u0E01\u0E34\u0E08 (KOMKID 5-Pillar): ${input.businessPillar}
\u0E42\u0E2B\u0E21\u0E14\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19: ${input.flowMode}
${input.revisionNote ? `\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E41\u0E01\u0E49\u0E44\u0E02\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E40\u0E15\u0E34\u0E21\u0E08\u0E32\u0E01\u0E1C\u0E39\u0E49\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23 (Human Approval Revision Note): ${input.revisionNote}` : ""}`;
  const llmResult = await callRealLlm({
    provider: input.provider,
    model: input.model,
    systemInstruction: fullSystemPrompt,
    messages: [{ role: "user", content: userPrompt }],
    temperature: 0.6,
    jsonMode: true,
    tier: input.tier,
    cache: input.cache,
    cacheSystem: true,
    batchId: input.batchId,
    validate: validateWorkflowText
  });
  const parsed = extractStrictJson(llmResult.text);
  let generatedImageUrl = "";
  if (input.autoGenerateCoverImage) {
    const firstPrompt = parsed?.visualOutput?.imagePrompts?.[0]?.prompt || `Editorial educational photography for "${input.topic}", modern Thai learning environment, deep navy blue and warm golden lighting, high resolution`;
    const imgAsset = await generateRealImage({
      prompt: firstPrompt,
      aspectRatio: "16:9"
    });
    generatedImageUrl = imgAsset.fileUrl;
  }
  const visualOut = {
    imagePrompts: Array.isArray(parsed.visualOutput?.imagePrompts) ? parsed.visualOutput.imagePrompts : [],
    infographicHeadline: parsed.visualOutput?.infographicHeadline || input.topic,
    infographicSubpoints: Array.isArray(parsed.visualOutput?.infographicSubpoints) ? parsed.visualOutput.infographicSubpoints : [],
    generatedSvgDataUrl: generatedImageUrl,
    generatedRealImageUrl: generatedImageUrl,
    recommendedTools: parsed.visualOutput?.recommendedTools || [
      "Google Gemini Image (Auto-Latest)",
      "OpenAI Image (Auto-Latest)"
    ]
  };
  return {
    meta: {
      provider: llmResult.provider,
      model: llmResult.model,
      tier: llmResult.tier || input.tier || "standard",
      cacheHit: Boolean(llmResult.cacheHit),
      failedOver: Boolean(llmResult.failedOverFrom?.length),
      usage: llmResult.usage || { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }
    },
    engineUsed: `${llmResult.engineLabel} \u2022 ${llmResult.latencyMs}ms`,
    ceoOutput: parsed.ceoOutput || {},
    researchOutput: parsed.researchOutput || {},
    scriptOutput: parsed.scriptOutput || {},
    designOutput: parsed.designOutput || {},
    visualOutput: visualOut,
    videoOutput: parsed.videoOutput || {},
    audioOutput: parsed.audioOutput || {},
    qaOutput: parsed.qaOutput || {},
    analyticsOutput: parsed.analyticsOutput || {},
    omnichannelOutput: {
      ...parsed.omnichannelOutput || {},
      publishedChannels: []
    }
  };
}
async function assistPostContent(params) {
  const categoryNames = {
    education: "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
    innovation: "\u0E19\u0E27\u0E31\u0E15\u0E01\u0E23\u0E23\u0E21",
    society: "\u0E2A\u0E31\u0E07\u0E04\u0E21",
    international: "\u0E15\u0E48\u0E32\u0E07\u0E1B\u0E23\u0E30\u0E40\u0E17\u0E28",
    career: "\u0E2D\u0E32\u0E0A\u0E35\u0E1E & \u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32",
    "ai-tech": "AI & \u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
    special: "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1E\u0E34\u0E40\u0E28\u0E29"
  };
  const catLabel = categoryNames[params.category] || "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32";
  if (params.mode === "generate_real_image") {
    const prompt = `Editorial high-resolution cover photography illustrating "${params.title || "Modern Thai Education & AI Innovation"}" in category ${catLabel}, warm inspiring atmosphere, deep navy blue and golden amber visual accents, clean composition, 16:9`;
    const asset = await generateRealImage({
      prompt,
      aspectRatio: "16:9"
    });
    return {
      coverImage: asset.fileUrl,
      engineUsed: `${asset.provider} (${asset.model})`
    };
  }
  if (params.mode === "polish" && params.currentContent?.trim()) {
    const res = await callRealLlm({
      provider: params.provider,
      model: params.model,
      systemInstruction: '\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D\u0E1A\u0E23\u0E23\u0E13\u0E32\u0E18\u0E34\u0E01\u0E32\u0E23\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23\u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" \u0E08\u0E07\u0E40\u0E01\u0E25\u0E32\u0E41\u0E25\u0E30\u0E22\u0E01\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E43\u0E2B\u0E49\u0E2A\u0E25\u0E30\u0E2A\u0E25\u0E27\u0E22 \u0E25\u0E36\u0E01\u0E0B\u0E36\u0E49\u0E07 \u0E19\u0E48\u0E32\u0E2D\u0E48\u0E32\u0E19 \u0E21\u0E35\u0E42\u0E04\u0E23\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07 Markdown \u0E17\u0E35\u0E48\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E15\u0E2D\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19: {"subtitle":"...","excerpt":"...","content":"...","tags":["..."]}',
      messages: [
        {
          role: "user",
          content: `\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D: ${params.title}
\u0E2B\u0E21\u0E27\u0E14\u0E2B\u0E21\u0E39\u0E48: ${catLabel}
\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E40\u0E14\u0E34\u0E21:
${params.currentContent}`
        }
      ],
      temperature: 0.5,
      jsonMode: true
    });
    const parsed = extractStrictJson(res.text);
    return {
      subtitle: parsed.subtitle || "",
      excerpt: parsed.excerpt || "",
      content: parsed.content || params.currentContent,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [catLabel, "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"],
      engineUsed: res.engineLabel
    };
  }
  const wf = await executeMultiAgentWorkflow({
    topic: params.title || "\u0E41\u0E19\u0E27\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E22\u0E38\u0E04\u0E43\u0E2B\u0E21\u0E48",
    inputSource: "\u0E44\u0E2D\u0E40\u0E14\u0E35\u0E22\u0E08\u0E32\u0E01 Komkrit",
    category: params.category || "education",
    targetAudience: "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B\u0E41\u0E25\u0E30\u0E1A\u0E38\u0E04\u0E25\u0E32\u0E01\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
    businessPillar: "1. VIEWS | \u0E22\u0E2D\u0E14\u0E27\u0E34\u0E27",
    flowMode: "core_3agent",
    provider: params.provider,
    model: params.model
  });
  return {
    subtitle: wf.scriptOutput.subtitle || "",
    excerpt: wf.scriptOutput.excerpt || "",
    content: wf.scriptOutput.fullArticleMarkdown || "",
    tags: [catLabel, "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT", "\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C"],
    engineUsed: wf.engineUsed
  };
}
async function evaluateAndBuildMediaPrompt(params) {
  let conversationContext = "";
  if (params.sessionId) {
    const rows = db.prepare(
      "SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 14"
    ).all(params.sessionId);
    if (rows.length > 0) {
      conversationContext = rows.reverse().map((r) => `${r.role === "user" ? "\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25" : "AI"}: ${r.content}`).join("\n");
    }
  }
  const idea = (params.ideaText || "").trim();
  if (!conversationContext && !idea) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E1A\u0E2D\u0E01\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E2A\u0E23\u0E49\u0E32\u0E07 \u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E38\u0E22\u0E01\u0E31\u0E1A AI \u0E01\u0E48\u0E2D\u0E19\u0E43\u0E2B\u0E49\u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19 Prompt \u0E04\u0E23\u0E31\u0E1A");
  }
  const isVideo = params.target === "video";
  const defaultAspect = params.aspectRatio || "16:9";
  const systemInstruction = isVideo ? `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Creative Video Director & Prompt Engineer \u0E1B\u0E23\u0E30\u0E08\u0E33\u0E2A\u0E15\u0E39\u0E14\u0E34\u0E42\u0E2D "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"
\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E02\u0E2D\u0E07\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D:
1) \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E04\u0E27\u0E32\u0E21\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E02\u0E2D\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E08\u0E32\u0E01\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E2B\u0E23\u0E37\u0E2D\u0E44\u0E2D\u0E40\u0E14\u0E35\u0E22\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49\u0E21\u0E32 \u0E2D\u0E18\u0E34\u0E1A\u0E32\u0E22\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E17\u0E35\u0E48\u0E2D\u0E48\u0E32\u0E19\u0E40\u0E02\u0E49\u0E32\u0E43\u0E08\u0E07\u0E48\u0E32\u0E22 \u0E2A\u0E38\u0E20\u0E32\u0E1E \u0E40\u0E2B\u0E21\u0E32\u0E30\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E1C\u0E39\u0E49\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23/\u0E1C\u0E39\u0E49\u0E43\u0E2B\u0E0D\u0E48 (assessmentThai) \u0E27\u0E48\u0E32\u0E04\u0E25\u0E34\u0E1B\u0E19\u0E35\u0E49\u0E04\u0E27\u0E23\u0E40\u0E25\u0E48\u0E32\u0E20\u0E32\u0E1E\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E44\u0E23\u0E43\u0E2B\u0E49\u0E14\u0E36\u0E07\u0E14\u0E39\u0E14\u0E41\u0E25\u0E30\u0E14\u0E39\u0E40\u0E1B\u0E47\u0E19\u0E21\u0E37\u0E2D\u0E2D\u0E32\u0E0A\u0E35\u0E1E
2) \u0E2A\u0E23\u0E38\u0E1B\u0E20\u0E32\u0E1E\u0E09\u0E32\u0E01\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E17\u0E35\u0E48\u0E08\u0E30\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E31\u0E49\u0E19\u0E46 \u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 (visualSummaryThai)
3) \u0E40\u0E02\u0E35\u0E22\u0E19 Full Video Prompt \u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E20\u0E32\u0E1E\u0E22\u0E19\u0E15\u0E23\u0E4C (fullPrompt) \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E48\u0E07\u0E43\u0E2B\u0E49 Google Veo / Gemini Video Agent \u0E42\u0E14\u0E22\u0E23\u0E30\u0E1A\u0E38\u0E04\u0E23\u0E1A\u0E16\u0E49\u0E27\u0E19: Subject, Action, Setting, Camera Movement (smooth dolly / tracking / cinematic pan), Lighting & Color Palette (warm inspiring light, deep navy & amber accents where appropriate), Ambient Sound & Pacing
4) \u0E41\u0E19\u0E30\u0E19\u0E33\u0E2A\u0E31\u0E14\u0E2A\u0E48\u0E27\u0E19\u0E20\u0E32\u0E1E (recommendedAspectRatio: "16:9" \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E40\u0E27\u0E47\u0E1A/YouTube \u0E2B\u0E23\u0E37\u0E2D "9:16" \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E04\u0E25\u0E34\u0E1B\u0E2A\u0E31\u0E49\u0E19\u0E21\u0E37\u0E2D\u0E16\u0E37\u0E2D) \u0E41\u0E25\u0E30\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E02\u0E48\u0E32\u0E27\u0E17\u0E35\u0E48\u0E40\u0E02\u0E49\u0E32\u0E01\u0E31\u0E1A\u0E04\u0E25\u0E34\u0E1B\u0E19\u0E35\u0E49 (suggestedPostTitle)
\u0E15\u0E2D\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19\u0E15\u0E32\u0E21\u0E42\u0E04\u0E23\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E19\u0E35\u0E49:
{
  "assessmentThai": "...",
  "visualSummaryThai": "...",
  "fullPrompt": "...",
  "recommendedAspectRatio": "${defaultAspect}",
  "suggestedPostTitle": "..."
}` : `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Art Director & AI Image Prompt Engineer \u0E1B\u0E23\u0E30\u0E08\u0E33\u0E2A\u0E15\u0E39\u0E14\u0E34\u0E42\u0E2D "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"
\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E02\u0E2D\u0E07\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D:
1) \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E04\u0E27\u0E32\u0E21\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E02\u0E2D\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E08\u0E32\u0E01\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E2B\u0E23\u0E37\u0E2D\u0E44\u0E2D\u0E40\u0E14\u0E35\u0E22\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49\u0E21\u0E32 \u0E2D\u0E18\u0E34\u0E1A\u0E32\u0E22\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E17\u0E35\u0E48\u0E2D\u0E48\u0E32\u0E19\u0E40\u0E02\u0E49\u0E32\u0E43\u0E08\u0E07\u0E48\u0E32\u0E22 \u0E2A\u0E38\u0E20\u0E32\u0E1E \u0E40\u0E2B\u0E21\u0E32\u0E30\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E1C\u0E39\u0E49\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23/\u0E1C\u0E39\u0E49\u0E43\u0E2B\u0E0D\u0E48 (assessmentThai) \u0E27\u0E48\u0E32\u0E20\u0E32\u0E1E\u0E19\u0E35\u0E49\u0E04\u0E27\u0E23\u0E08\u0E31\u0E14\u0E2D\u0E07\u0E04\u0E4C\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A \u0E42\u0E17\u0E19\u0E41\u0E2A\u0E07 \u0E41\u0E25\u0E30\u0E2D\u0E32\u0E23\u0E21\u0E13\u0E4C\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E44\u0E23\u0E43\u0E2B\u0E49\u0E19\u0E48\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E16\u0E37\u0E2D\u0E41\u0E25\u0E30\u0E14\u0E36\u0E07\u0E14\u0E39\u0E14\u0E2A\u0E32\u0E22\u0E15\u0E32
2) \u0E2A\u0E23\u0E38\u0E1B\u0E20\u0E32\u0E1E\u0E17\u0E35\u0E48\u0E08\u0E30\u0E44\u0E14\u0E49\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E31\u0E49\u0E19\u0E46 \u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 (visualSummaryThai)
3) \u0E40\u0E02\u0E35\u0E22\u0E19 Full Image Prompt \u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E21\u0E37\u0E2D\u0E2D\u0E32\u0E0A\u0E35\u0E1E (fullPrompt) \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E48\u0E07\u0E43\u0E2B\u0E49 AI Image Agent (Google Gemini Image / OpenAI Image \u0E23\u0E38\u0E48\u0E19\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14) \u0E42\u0E14\u0E22\u0E23\u0E30\u0E1A\u0E38\u0E04\u0E23\u0E1A\u0E16\u0E49\u0E27\u0E19: Main Subject, Environment, Composition, Lighting, Color Harmony, Camera Lens / Editorial Photography Style, High Detail, No gibberish text
4) \u0E41\u0E19\u0E30\u0E19\u0E33\u0E2A\u0E31\u0E14\u0E2A\u0E48\u0E27\u0E19\u0E20\u0E32\u0E1E (recommendedAspectRatio: "16:9", "1:1" \u0E2B\u0E23\u0E37\u0E2D "9:16") \u0E41\u0E25\u0E30\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E02\u0E48\u0E32\u0E27\u0E17\u0E35\u0E48\u0E40\u0E02\u0E49\u0E32\u0E01\u0E31\u0E1A\u0E20\u0E32\u0E1E\u0E19\u0E35\u0E49 (suggestedPostTitle)
\u0E15\u0E2D\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19\u0E15\u0E32\u0E21\u0E42\u0E04\u0E23\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E19\u0E35\u0E49:
{
  "assessmentThai": "...",
  "visualSummaryThai": "...",
  "fullPrompt": "...",
  "recommendedAspectRatio": "${defaultAspect}",
  "suggestedPostTitle": "..."
}`;
  const userPayload = [
    conversationContext ? `\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14\u0E43\u0E19\u0E2B\u0E49\u0E2D\u0E07\u0E41\u0E0A\u0E17:
${conversationContext}` : "",
    idea ? `\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07/\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E40\u0E15\u0E34\u0E21\u0E08\u0E32\u0E01\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25:
${idea}` : "",
    `\u0E2A\u0E31\u0E14\u0E2A\u0E48\u0E27\u0E19\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E40\u0E1A\u0E37\u0E49\u0E2D\u0E07\u0E15\u0E49\u0E19: ${defaultAspect}`
  ].filter(Boolean).join("\n\n");
  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: "user", content: userPayload }],
    temperature: 0.55,
    jsonMode: true
  });
  const parsed = extractStrictJson(res.text);
  const recAspect = ["16:9", "9:16", "1:1"].includes(parsed.recommendedAspectRatio) ? parsed.recommendedAspectRatio : defaultAspect;
  return {
    target: params.target,
    assessmentThai: String(parsed.assessmentThai || "").trim() || "AI \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E41\u0E25\u0E30\u0E2D\u0E2D\u0E01\u0E41\u0E1A\u0E1A\u0E2D\u0E07\u0E04\u0E4C\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E20\u0E32\u0E1E\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E21\u0E37\u0E2D\u0E2D\u0E32\u0E0A\u0E35\u0E1E\u0E43\u0E2B\u0E49\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22\u0E41\u0E25\u0E49\u0E27",
    visualSummaryThai: String(parsed.visualSummaryThai || "").trim() || (isVideo ? "\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E\u0E2A\u0E39\u0E07\u0E16\u0E48\u0E32\u0E22\u0E17\u0E2D\u0E14\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E15\u0E32\u0E21\u0E17\u0E35\u0E48\u0E2A\u0E19\u0E17\u0E19\u0E32" : "\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E02\u0E48\u0E32\u0E27\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E\u0E2A\u0E39\u0E07\u0E15\u0E32\u0E21\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E17\u0E35\u0E48\u0E2A\u0E19\u0E17\u0E19\u0E32"),
    fullPrompt: String(parsed.fullPrompt || "").trim(),
    recommendedAspectRatio: recAspect,
    suggestedPostTitle: String(parsed.suggestedPostTitle || "").trim(),
    engineUsed: res.engineLabel
  };
}
async function draftContentFromChat(params) {
  let conversationContext = "";
  if (params.sessionId) {
    const rows = db.prepare(
      "SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 18"
    ).all(params.sessionId);
    if (rows.length > 0) {
      conversationContext = rows.reverse().map((r) => `${r.role === "user" ? "\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25" : "AI"}: ${r.content}`).join("\n");
    }
  }
  const idea = (params.ideaText || "").trim();
  if (!conversationContext && !idea) {
    throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E02\u0E48\u0E32\u0E27/\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23 \u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E38\u0E22\u0E01\u0E31\u0E1A AI \u0E01\u0E48\u0E2D\u0E19\u0E2A\u0E31\u0E48\u0E07\u0E40\u0E02\u0E35\u0E22\u0E19\u0E02\u0E48\u0E32\u0E27\u0E04\u0E23\u0E31\u0E1A");
  }
  const kb = getActiveKnowledgeContext(idea || conversationContext.slice(-500));
  const kbStr = kb.length > 0 ? kb.map((k, i) => `[KB-${i + 1}] ${k.title}: ${k.summary}`).join("\n") : "";
  const formatDesc = params.contentFormat === "social_post" ? "\u0E04\u0E2D\u0E19\u0E40\u0E17\u0E19\u0E15\u0E4C\u0E2A\u0E31\u0E49\u0E19\u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A \u0E19\u0E48\u0E32\u0E41\u0E0A\u0E23\u0E4C \u0E2D\u0E48\u0E32\u0E19\u0E08\u0E1A\u0E44\u0E27 \u0E40\u0E2B\u0E21\u0E32\u0E30\u0E17\u0E31\u0E49\u0E07\u0E25\u0E07\u0E2B\u0E19\u0E49\u0E32\u0E40\u0E27\u0E47\u0E1A\u0E41\u0E25\u0E30\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E42\u0E0B\u0E40\u0E0A\u0E35\u0E22\u0E25" : params.contentFormat === "article" ? "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E43\u0E2B\u0E49\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E25\u0E36\u0E01\u0E0B\u0E36\u0E49\u0E07 \u0E2D\u0E48\u0E32\u0E19\u0E40\u0E02\u0E49\u0E32\u0E43\u0E08\u0E07\u0E48\u0E32\u0E22 \u0E21\u0E35\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E48\u0E2D\u0E22\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19\u0E43\u0E19\u0E2A\u0E44\u0E15\u0E25\u0E4C \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" : "\u0E02\u0E48\u0E32\u0E27\u0E1B\u0E23\u0E30\u0E0A\u0E32\u0E2A\u0E31\u0E21\u0E1E\u0E31\u0E19\u0E18\u0E4C / \u0E02\u0E48\u0E32\u0E27\u0E2A\u0E32\u0E23\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E17\u0E35\u0E48\u0E19\u0E48\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E16\u0E37\u0E2D \u0E2D\u0E48\u0E32\u0E19\u0E07\u0E48\u0E32\u0E22 \u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E02\u0E36\u0E49\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C";
  const systemInstruction = `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D\u0E1A\u0E23\u0E23\u0E13\u0E32\u0E18\u0E34\u0E01\u0E32\u0E23\u0E02\u0E48\u0E32\u0E27\u0E41\u0E25\u0E30\u0E19\u0E31\u0E01\u0E40\u0E02\u0E35\u0E22\u0E19\u0E04\u0E2D\u0E19\u0E40\u0E17\u0E19\u0E15\u0E4C\u0E21\u0E37\u0E2D\u0E2D\u0E32\u0E0A\u0E35\u0E1E\u0E1B\u0E23\u0E30\u0E08\u0E33\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" (\u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C)
\u0E08\u0E07\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E40\u0E23\u0E35\u0E22\u0E07\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E\u0E2A\u0E39\u0E07\u0E15\u0E32\u0E21\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A "${formatDesc}" \u0E08\u0E32\u0E01\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E2B\u0E23\u0E37\u0E2D\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E17\u0E35\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A
${kbStr ? `
\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E02\u0E2D\u0E07\u0E2D\u0E07\u0E04\u0E4C\u0E01\u0E23:
${kbStr}
` : ""}
\u0E01\u0E0E\u0E2A\u0E33\u0E04\u0E31\u0E0D:
- \u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E25\u0E30\u0E2A\u0E25\u0E27\u0E22 \u0E2D\u0E48\u0E32\u0E19\u0E07\u0E48\u0E32\u0E22 \u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E49\u0E28\u0E31\u0E1E\u0E17\u0E4C\u0E40\u0E17\u0E04\u0E19\u0E34\u0E04\u0E40\u0E01\u0E34\u0E19\u0E08\u0E33\u0E40\u0E1B\u0E47\u0E19
- category \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E25\u0E37\u0E2D\u0E01 1 \u0E04\u0E48\u0E32\u0E17\u0E35\u0E48\u0E15\u0E23\u0E07\u0E17\u0E35\u0E48\u0E2A\u0E38\u0E14\u0E08\u0E32\u0E01: "education", "innovation", "society", "international", "career", "ai-tech", "special"
- contentType \u0E40\u0E25\u0E37\u0E2D\u0E01 "news" (\u0E16\u0E49\u0E32\u0E40\u0E1B\u0E47\u0E19\u0E02\u0E48\u0E32\u0E27\u0E2A\u0E32\u0E23/\u0E1B\u0E23\u0E30\u0E0A\u0E32\u0E2A\u0E31\u0E21\u0E1E\u0E31\u0E19\u0E18\u0E4C) \u0E2B\u0E23\u0E37\u0E2D "article" (\u0E16\u0E49\u0E32\u0E40\u0E1B\u0E47\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49/\u0E04\u0E2D\u0E19\u0E40\u0E17\u0E19\u0E15\u0E4C)
- suggestedImagePrompt \u0E40\u0E02\u0E35\u0E22\u0E19\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E43\u0E0A\u0E49\u0E2A\u0E31\u0E48\u0E07 AI \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E\u0E1B\u0E01\u0E02\u0E48\u0E32\u0E27\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E19\u0E35\u0E49\u0E43\u0E19\u0E2A\u0E31\u0E14\u0E2A\u0E48\u0E27\u0E19 16:9
\u0E15\u0E2D\u0E1A\u0E40\u0E1B\u0E47\u0E19 JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19:
{
  "title": "\u0E1E\u0E32\u0E14\u0E2B\u0E31\u0E27\u0E02\u0E48\u0E32\u0E27/\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E04\u0E21\u0E0A\u0E31\u0E14",
  "subtitle": "\u0E04\u0E33\u0E42\u0E1B\u0E23\u0E22\u0E02\u0E22\u0E32\u0E22\u0E04\u0E27\u0E32\u0E21\u0E19\u0E48\u0E32\u0E2A\u0E19\u0E43\u0E08",
  "excerpt": "\u0E2A\u0E23\u0E38\u0E1B\u0E43\u0E08\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E33\u0E04\u0E31\u0E0D 2-3 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04",
  "category": "education",
  "contentType": "news",
  "content": "\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E02\u0E48\u0E32\u0E27\u0E2B\u0E23\u0E37\u0E2D\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21 \u0E41\u0E1A\u0E48\u0E07\u0E22\u0E48\u0E2D\u0E2B\u0E19\u0E49\u0E32\u0E41\u0E25\u0E30\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E48\u0E2D\u0E22\u0E43\u0E2B\u0E49\u0E2D\u0E48\u0E32\u0E19\u0E2A\u0E1A\u0E32\u0E22\u0E15\u0E32",
  "tags": ["\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT", "..."],
  "suggestedImagePrompt": "Editorial 16:9 cover photography..."
}`;
  const userPayload = [
    conversationContext ? `\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E43\u0E19\u0E2B\u0E49\u0E2D\u0E07\u0E41\u0E0A\u0E17:
${conversationContext}` : "",
    idea ? `\u0E42\u0E08\u0E17\u0E22\u0E4C/\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E40\u0E15\u0E34\u0E21:
${idea}` : "",
    params.category ? `\u0E2B\u0E21\u0E27\u0E14\u0E2B\u0E21\u0E39\u0E48\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23: ${params.category}` : ""
  ].filter(Boolean).join("\n\n");
  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: "user", content: userPayload }],
    temperature: 0.6,
    jsonMode: true
  });
  const parsed = extractStrictJson(res.text);
  const validCategories = [
    "education",
    "innovation",
    "society",
    "international",
    "career",
    "ai-tech",
    "special"
  ];
  const category = validCategories.includes(parsed.category) ? parsed.category : params.category || "education";
  return {
    title: String(parsed.title || "\u0E02\u0E48\u0E32\u0E27\u0E43\u0E2B\u0E21\u0E48\u0E08\u0E32\u0E01 \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT").trim(),
    subtitle: String(parsed.subtitle || "").trim(),
    excerpt: String(parsed.excerpt || "").trim(),
    category,
    contentType: parsed.contentType === "article" ? "article" : "news",
    content: String(parsed.content || "").trim(),
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : ["\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"],
    suggestedImagePrompt: String(parsed.suggestedImagePrompt || "").trim(),
    engineUsed: res.engineLabel
  };
}

// server/workflowStore.ts
function createWorkflowRecord(input, result) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const initialApproval = {
    isAccurate: true,
    isAppropriate: true,
    isOnBrand: true,
    isReady: false,
    reviewerNote: "",
    publishedPostId: null
  };
  const insertRes = db.prepare(
    `INSERT INTO ai_workflows (
        topic, input_source, category, target_audience, business_pillar,
        flow_mode, engine_used, status,
        ceo_json, research_json, script_json, design_json, visual_json,
        video_json, audio_json, qa_json, analytics_json, omnichannel_json, approval_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.topic,
    input.inputSource,
    input.category,
    input.targetAudience,
    input.businessPillar,
    input.flowMode,
    result.engineUsed,
    JSON.stringify(result.ceoOutput),
    JSON.stringify(result.researchOutput),
    JSON.stringify(result.scriptOutput),
    JSON.stringify(result.designOutput),
    JSON.stringify(result.visualOutput),
    JSON.stringify(result.videoOutput),
    JSON.stringify(result.audioOutput),
    JSON.stringify(result.qaOutput),
    JSON.stringify(result.analyticsOutput),
    JSON.stringify(result.omnichannelOutput),
    JSON.stringify(initialApproval),
    now,
    now
  );
  return Number(insertRes.lastInsertRowid);
}

// server/batchRunner.ts
var MAX_BATCH_ITEMS = 50;
var MAX_TOPIC_LEN = 300;
var STOP_AFTER_CONSECUTIVE_FAILURES = 3;
var STUCK_RUNNING_MS = 10 * 60 * 1e3;
var running = /* @__PURE__ */ new Set();
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function normalizeTopics(raw) {
  const list = Array.isArray(raw) ? raw.map((x) => String(x ?? "")) : String(raw ?? "").split(/\r?\n/);
  const seen = /* @__PURE__ */ new Set();
  const topics = [];
  let duplicates = 0;
  for (const t of list) {
    const clean = t.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    topics.push(clean);
  }
  return { topics, duplicates };
}
function createBatch(input) {
  const { topics, duplicates } = normalizeTopics(input.topics);
  if (topics.length === 0) throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 1 \u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D (\u0E2B\u0E19\u0E36\u0E48\u0E07\u0E1A\u0E23\u0E23\u0E17\u0E31\u0E14\u0E15\u0E48\u0E2D\u0E2B\u0E19\u0E36\u0E48\u0E07\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D)");
  if (topics.length > MAX_BATCH_ITEMS) {
    throw new Error(`\u0E23\u0E31\u0E19\u0E44\u0E14\u0E49\u0E2A\u0E39\u0E07\u0E2A\u0E38\u0E14 ${MAX_BATCH_ITEMS} \u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E15\u0E48\u0E2D\u0E2B\u0E19\u0E36\u0E48\u0E07 Batch (\u0E15\u0E2D\u0E19\u0E19\u0E35\u0E49 ${topics.length})`);
  }
  const tooLong = topics.find((t) => t.length > MAX_TOPIC_LEN);
  if (tooLong) throw new Error(`\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 ${MAX_TOPIC_LEN} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23: "${tooLong.slice(0, 40)}\u2026"`);
  const o = input.options || {};
  const options = {
    mode: o.mode === "standard" ? "standard" : "economy",
    concurrency: Math.max(1, Math.min(5, Math.floor(Number(o.concurrency) || 3))),
    category: String(o.category || "ai-tech"),
    inputSource: String(o.inputSource || "\u0E41\u0E19\u0E27\u0E42\u0E19\u0E49\u0E21\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 (Trend & Research)"),
    targetAudience: String(o.targetAudience || "\u0E04\u0E23\u0E39 / \u0E1A\u0E38\u0E04\u0E25\u0E32\u0E01\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32"),
    businessPillar: String(o.businessPillar || "1. VIEWS | \u0E22\u0E2D\u0E14\u0E27\u0E34\u0E27"),
    flowMode: o.flowMode === "core_3agent" ? "core_3agent" : "full_8agent",
    provider: o.provider,
    autoGenerateCoverImage: Boolean(o.autoGenerateCoverImage)
  };
  const kb = getActiveKnowledgeContext(topics.join(" "));
  const kbSlim = kb.map((k) => ({
    title: k.title,
    summary: k.summary,
    content: k.content,
    source_ref: k.source_ref
  }));
  const now = nowIso();
  const res = db.prepare(
    `INSERT INTO ai_batches (name, status, mode, options_json, kb_json, total, created_at, updated_at)
       VALUES (?, 'queued', ?, ?, ?, ?, ?, ?)`
  ).run(
    String(input.name || "").trim().slice(0, 120) || `Batch ${now.slice(0, 16).replace("T", " ")}`,
    options.mode,
    JSON.stringify(options),
    JSON.stringify(kbSlim),
    topics.length,
    now,
    now
  );
  const id = Number(res.lastInsertRowid);
  const ins = db.prepare(
    `INSERT INTO ai_batch_items (batch_id, idx, topic, status, updated_at) VALUES (?, ?, ?, 'pending', ?)`
  );
  topics.forEach((t, i) => ins.run(id, i, t, now));
  return { id, duplicates };
}
function batchRow(id) {
  return db.prepare("SELECT * FROM ai_batches WHERE id = ?").get(id);
}
function summarizeBatch(id) {
  const b = batchRow(id);
  if (!b) return null;
  const items = db.prepare("SELECT * FROM ai_batch_items WHERE batch_id = ? ORDER BY idx ASC").all(id);
  const count = (s) => items.filter((i) => i.status === s).length;
  const sum = (k) => items.reduce((a, i) => a + Number(i[k] || 0), 0);
  const done = count("done");
  const cacheHits = items.filter((i) => i.status === "done" && i.cache_hit).length;
  const inputTokens = sum("input_tokens");
  const cachedTokens = sum("cached_tokens");
  const byProvider = {};
  for (const i of items) {
    if (i.status === "done" && !i.cache_hit && i.provider) {
      byProvider[i.provider] = (byProvider[i.provider] || 0) + 1;
    }
  }
  return {
    id: b.id,
    name: b.name,
    status: b.status,
    mode: b.mode,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
    finishedAt: b.finished_at || null,
    total: items.length,
    done,
    failed: count("failed"),
    pending: count("pending"),
    running: count("running"),
    cancelled: count("cancelled"),
    stats: {
      cacheHits,
      failedOver: items.filter((i) => i.failed_over).length,
      escalatedToStandard: b.mode === "economy" ? items.filter((i) => i.status === "done" && i.tier === "standard").length : 0,
      inputTokens,
      outputTokens: sum("output_tokens"),
      cachedInputTokens: cachedTokens,
      cachedInputPercent: inputTokens > 0 ? Math.round(cachedTokens / inputTokens * 100) : 0,
      byProvider
    },
    items: items.map((i) => ({
      id: i.id,
      idx: i.idx,
      topic: i.topic,
      status: i.status,
      attempts: i.attempts,
      workflowId: i.workflow_id || null,
      error: i.error || "",
      provider: i.provider || "",
      model: i.model || "",
      tier: i.tier || "",
      cacheHit: Boolean(i.cache_hit),
      failedOver: Boolean(i.failed_over)
    }))
  };
}
function listBatches(limit = 20) {
  const rows = db.prepare("SELECT id FROM ai_batches ORDER BY id DESC LIMIT ?").all(limit);
  return rows.map((r) => summarizeBatch(r.id)).filter(Boolean).map((b) => ({ ...b, items: void 0 }));
}
function refreshBatchStatus(id) {
  const b = batchRow(id);
  if (!b || b.status === "cancelled") return;
  const c = db.prepare(
    `SELECT
        SUM(status='pending') AS pending, SUM(status='running') AS running,
        SUM(status='failed') AS failed, SUM(status='done') AS done
       FROM ai_batch_items WHERE batch_id = ?`
  ).get(id);
  let status = b.status;
  let finished = null;
  if (!c.pending && !c.running) {
    status = c.failed ? "completed_with_errors" : "completed";
    finished = nowIso();
  } else if (b.status === "paused") {
    status = "paused";
  } else {
    status = "running";
  }
  db.prepare("UPDATE ai_batches SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?").run(
    status,
    nowIso(),
    finished,
    id
  );
}
function recoverStuckItems(id) {
  const cutoff = new Date(Date.now() - STUCK_RUNNING_MS).toISOString();
  db.prepare(
    `UPDATE ai_batch_items SET status = 'pending', updated_at = ?
     WHERE batch_id = ? AND status = 'running' AND updated_at < ?`
  ).run(nowIso(), id, cutoff);
}
async function runOneItem(batchId, item, options, kb) {
  db.prepare(
    `UPDATE ai_batch_items SET status = 'running', attempts = attempts + 1, error = '', updated_at = ? WHERE id = ?`
  ).run(nowIso(), item.id);
  try {
    const result = await executeMultiAgentWorkflow({
      topic: item.topic,
      inputSource: options.inputSource,
      category: options.category,
      targetAudience: options.targetAudience,
      businessPillar: options.businessPillar,
      flowMode: options.flowMode,
      provider: options.provider,
      autoGenerateCoverImage: options.autoGenerateCoverImage,
      tier: options.mode === "economy" ? "economy" : "standard",
      cache: true,
      batchId,
      kbItems: kb
    });
    const workflowId = createWorkflowRecord(
      {
        topic: item.topic,
        inputSource: options.inputSource,
        category: options.category,
        targetAudience: options.targetAudience,
        businessPillar: options.businessPillar,
        flowMode: options.flowMode
      },
      result
    );
    const m = result.meta;
    db.prepare(
      `UPDATE ai_batch_items SET status = 'done', workflow_id = ?, provider = ?, model = ?, tier = ?,
        cache_hit = ?, failed_over = ?, input_tokens = ?, output_tokens = ?, cached_tokens = ?,
        error = '', updated_at = ? WHERE id = ?`
    ).run(
      workflowId,
      m.provider,
      m.model,
      m.tier,
      m.cacheHit ? 1 : 0,
      m.failedOver ? 1 : 0,
      m.usage.inputTokens,
      m.usage.outputTokens,
      m.usage.cachedTokens,
      nowIso(),
      item.id
    );
    return true;
  } catch (err) {
    db.prepare(
      `UPDATE ai_batch_items SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`
    ).run(String(err.message || err).slice(0, 600), nowIso(), item.id);
    return false;
  }
}
async function processBatch(id, opts = {}) {
  if (running.has(id)) return summarizeBatch(id);
  const b = batchRow(id);
  if (!b) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A Batch \u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23");
  if (b.status === "cancelled") return summarizeBatch(id);
  running.add(id);
  try {
    recoverStuckItems(id);
    const options = JSON.parse(b.options_json);
    const kb = JSON.parse(b.kb_json || "[]");
    const deadline = Date.now() + (opts.budgetMs ?? Infinity);
    db.prepare("UPDATE ai_batches SET status = 'running', updated_at = ? WHERE id = ?").run(nowIso(), id);
    let consecutiveFailures = 0;
    let stop = false;
    let taken = 0;
    const takeNext = () => {
      if (stop || taken > 0 && Date.now() >= deadline) return null;
      const cur = batchRow(id);
      if (!cur || cur.status === "cancelled") return null;
      const next = db.prepare(
        `SELECT * FROM ai_batch_items WHERE batch_id = ? AND status = 'pending' ORDER BY idx ASC LIMIT 1`
      ).get(id);
      if (!next) return null;
      db.prepare("UPDATE ai_batch_items SET status = 'running', updated_at = ? WHERE id = ?").run(
        nowIso(),
        next.id
      );
      taken += 1;
      return next;
    };
    const work = async (item) => {
      const ok = await runOneItem(id, item, options, kb);
      if (ok) consecutiveFailures = 0;
      else {
        consecutiveFailures += 1;
        if (consecutiveFailures >= STOP_AFTER_CONSECUTIVE_FAILURES) {
          stop = true;
          db.prepare("UPDATE ai_batches SET status = 'paused', updated_at = ? WHERE id = ?").run(
            nowIso(),
            id
          );
        }
      }
    };
    const doneSoFar = db.prepare("SELECT COUNT(*) c FROM ai_batch_items WHERE batch_id = ? AND status = 'done'").get(id).c;
    const pendingCount = db.prepare("SELECT COUNT(*) c FROM ai_batch_items WHERE batch_id = ? AND status = 'pending'").get(id).c;
    if (doneSoFar === 0 && pendingCount >= 3 && options.concurrency > 1) {
      const first = takeNext();
      if (first) await work(first);
    }
    const workers = Array.from({ length: options.concurrency }, async () => {
      for (; ; ) {
        const item = takeNext();
        if (!item) return;
        await work(item);
      }
    });
    await Promise.all(workers);
    refreshBatchStatus(id);
  } finally {
    running.delete(id);
  }
  return summarizeBatch(id);
}
function cancelBatch(id) {
  const b = batchRow(id);
  if (!b) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A Batch \u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23");
  db.prepare("UPDATE ai_batch_items SET status = 'cancelled', updated_at = ? WHERE batch_id = ? AND status = 'pending'").run(
    nowIso(),
    id
  );
  db.prepare("UPDATE ai_batches SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE id = ?").run(
    nowIso(),
    nowIso(),
    id
  );
  return summarizeBatch(id);
}
function retryFailed(id) {
  const b = batchRow(id);
  if (!b) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A Batch \u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23");
  db.prepare("UPDATE ai_batch_items SET status = 'pending', error = '', updated_at = ? WHERE batch_id = ? AND status = 'failed'").run(
    nowIso(),
    id
  );
  db.prepare("UPDATE ai_batches SET status = 'queued', finished_at = NULL, updated_at = ? WHERE id = ?").run(
    nowIso(),
    id
  );
  return summarizeBatch(id);
}
function startBackground(id) {
  if (IS_SERVERLESS) return;
  void processBatch(id).catch((e) => console.error("Batch runner error:", e.message));
}
function resumeBatchesOnBoot() {
  if (IS_SERVERLESS) return;
  const rows = db.prepare("SELECT id FROM ai_batches WHERE status IN ('queued','running')").all();
  for (const r of rows) {
    db.prepare(
      "UPDATE ai_batch_items SET status = 'pending', updated_at = ? WHERE batch_id = ? AND status = 'running'"
    ).run(nowIso(), r.id);
    startBackground(r.id);
  }
}

// server/postsRepo.ts
function deletePostRows(id) {
  const comments = Number(db.prepare("DELETE FROM comments WHERE post_id = ?").run(id).changes);
  db.prepare("DELETE FROM post_slugs WHERE post_id = ?").run(id);
  db.prepare("DELETE FROM posts WHERE id = ?").run(id);
  const linked = db.prepare("SELECT id, approval_json FROM ai_workflows WHERE approval_json LIKE ?").all(`%"publishedPostId":${id}%`);
  for (const wf of linked) {
    try {
      const a = JSON.parse(wf.approval_json || "{}");
      if (a.publishedPostId === id) {
        a.publishedPostId = null;
        db.prepare(
          "UPDATE ai_workflows SET approval_json = ?, status = 'pending_approval', updated_at = ? WHERE id = ?"
        ).run(JSON.stringify(a), (/* @__PURE__ */ new Date()).toISOString(), wf.id);
      }
    } catch {
    }
  }
  db.prepare("UPDATE content_projects SET post_id = NULL, status = 'drafting', updated_at = ? WHERE post_id = ?").run(
    (/* @__PURE__ */ new Date()).toISOString(),
    id
  );
  return { removedComments: comments };
}
function deletePostCascade(id) {
  const existing = db.prepare("SELECT id, title FROM posts WHERE id = ?").get(id);
  if (!existing) return null;
  db.exec("BEGIN");
  try {
    const out = deletePostRows(id);
    db.exec("COMMIT");
    return { title: existing.title, removedComments: out.removedComments };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// server/workspaces.ts
import crypto4 from "node:crypto";
var CATEGORY_IDS = [
  "education",
  "innovation",
  "society",
  "international",
  "career",
  "ai-tech",
  "special"
];
var EMPTY_DRAFT = {
  title: "",
  subtitle: "",
  excerpt: "",
  content: "",
  category: "education",
  contentType: "article",
  tags: [],
  slug: ""
};
function parse(raw, fallback) {
  try {
    const v = JSON.parse(String(raw || ""));
    return v && typeof v === "object" ? { ...fallback, ...v } : fallback;
  } catch {
    return fallback;
  }
}
function mapProject(r) {
  const media = parse(r.media_json, { inline: [] });
  if (!Array.isArray(media.inline)) media.inline = [];
  let extra = {};
  try {
    extra = JSON.parse(r.extra_json || "{}");
  } catch {
    extra = {};
  }
  return {
    id: r.id,
    title: r.title || "",
    brief: r.brief || "",
    status: r.status,
    postId: r.post_id ?? null,
    workflowId: r.workflow_id ?? null,
    draft: parse(r.draft_json, { ...EMPTY_DRAFT }),
    media,
    research: parse(r.research_json, {}),
    qa: parse(r.qa_json, {}),
    channels: parse(r.channels_json, {}),
    factCheck: extra.factCheck && typeof extra.factCheck === "object" ? extra.factCheck : {},
    videoPlan: { clips: Array.isArray(extra.videoPlan?.clips) ? extra.videoPlan.clips : [], updatedAt: extra.videoPlan?.updatedAt },
    learning: extra.learning && typeof extra.learning === "object" ? extra.learning : {},
    approvals: extra.approvals && typeof extra.approvals === "object" ? extra.approvals : {},
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
function getProject(id) {
  const r = db.prepare("SELECT * FROM content_projects WHERE id = ?").get(id);
  return r ? mapProject(r) : null;
}
function listProjects(limit = 50) {
  const rows = db.prepare("SELECT * FROM content_projects WHERE status != ? ORDER BY updated_at DESC, id DESC LIMIT ?").all("archived", limit);
  return rows.map((r) => {
    const p = mapProject(r);
    const { research: _r, qa: _q, channels: _c, media, ...rest } = p;
    return {
      ...rest,
      hasCover: Boolean(media.cover?.url),
      hasVideo: Boolean(media.video?.url),
      hasAudio: Boolean(media.audio?.url),
      wordCount: p.draft.content.replace(/\s+/g, "").length
    };
  });
}
function saveProject(p) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE content_projects SET
       title = ?, brief = ?, status = ?, post_id = ?, workflow_id = ?,
       draft_json = ?, media_json = ?, research_json = ?, qa_json = ?, channels_json = ?, extra_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    p.title,
    p.brief,
    p.status,
    p.postId,
    p.workflowId,
    JSON.stringify(p.draft),
    JSON.stringify(p.media),
    JSON.stringify(p.research),
    JSON.stringify(p.qa),
    JSON.stringify(p.channels),
    JSON.stringify({ factCheck: p.factCheck, videoPlan: p.videoPlan, learning: p.learning, approvals: p.approvals }),
    now,
    p.id
  );
  return { ...p, updatedAt: now };
}
function createProject(input) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const res = db.prepare(
    `INSERT INTO content_projects (title, brief, status, created_at, updated_at) VALUES (?, ?, 'drafting', ?, ?)`
  ).run(String(input.title || "").trim().slice(0, 200), String(input.brief || "").trim().slice(0, 4e3), now, now);
  return getProject(Number(res.lastInsertRowid));
}
function deleteProject(id) {
  db.prepare("DELETE FROM project_events WHERE project_id = ?").run(id);
  return db.prepare("DELETE FROM content_projects WHERE id = ?").run(id).changes > 0;
}
function appendEvent(projectId, e) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const res = db.prepare(
    `INSERT INTO project_events (project_id, created_at, role, agent, kind, content, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(projectId, now, e.role, e.agent || "", e.kind, e.content.slice(0, 8e3), JSON.stringify(e.data ?? {}));
  return {
    id: Number(res.lastInsertRowid),
    projectId,
    createdAt: now,
    role: e.role,
    agent: e.agent || "",
    kind: e.kind,
    content: e.content,
    data: e.data ?? {}
  };
}
function getEvents(projectId, afterId = 0, limit = 200) {
  const rows = db.prepare("SELECT * FROM project_events WHERE project_id = ? AND id > ? ORDER BY id ASC LIMIT ?").all(projectId, afterId, limit);
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    createdAt: r.created_at,
    role: r.role,
    agent: r.agent,
    kind: r.kind,
    content: r.content,
    data: (() => {
      try {
        return JSON.parse(r.data_json || "{}");
      } catch {
        return {};
      }
    })()
  }));
}
function contentHash(p) {
  return crypto4.createHash("sha1").update(
    JSON.stringify([
      p.draft.title,
      p.draft.subtitle,
      p.draft.excerpt,
      p.draft.content,
      p.media.cover?.url || "",
      p.media.video?.url || "",
      p.media.audio?.url || ""
    ])
  ).digest("hex").slice(0, 16);
}
function createProjectFromPost(postId) {
  const row2 = db.prepare("SELECT * FROM posts WHERE id = ?").get(postId);
  if (!row2) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E19\u0E33\u0E21\u0E32\u0E41\u0E01\u0E49\u0E44\u0E02");
  const existing = db.prepare("SELECT id FROM content_projects WHERE post_id = ? AND status != 'archived' ORDER BY id DESC LIMIT 1").get(postId);
  if (existing) return getProject(existing.id);
  let tags = [];
  try {
    tags = JSON.parse(row2.tags_json || "[]");
  } catch {
    tags = [];
  }
  const p = createProject({ title: row2.title, brief: `\u0E41\u0E01\u0E49\u0E44\u0E02\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48: ${row2.title}` });
  p.postId = postId;
  p.status = row2.status === "published" ? "published" : "drafting";
  p.draft = {
    title: row2.title,
    subtitle: row2.subtitle || "",
    excerpt: row2.excerpt || "",
    content: row2.content || "",
    category: CATEGORY_IDS.includes(row2.category) ? row2.category : "education",
    contentType: ["news", "article", "video", "course"].includes(row2.content_type) ? row2.content_type : "article",
    tags,
    slug: row2.slug || ""
  };
  p.media = {
    cover: row2.cover_image ? { url: row2.cover_image } : void 0,
    video: row2.video_url ? { url: row2.video_url } : void 0,
    audio: row2.audio_url ? { url: row2.audio_url } : void 0,
    inline: []
  };
  return saveProject(p);
}
function createProjectFromWorkflow(workflowId) {
  const row2 = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(workflowId);
  if (!row2) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E19\u0E33\u0E40\u0E02\u0E49\u0E32");
  const existing = db.prepare("SELECT id FROM content_projects WHERE workflow_id = ? AND status != 'archived' ORDER BY id DESC LIMIT 1").get(workflowId);
  if (existing) return getProject(existing.id);
  const j = (v) => {
    try {
      return JSON.parse(String(v || "{}"));
    } catch {
      return {};
    }
  };
  const script = j(row2.script_json);
  const visual = j(row2.visual_json);
  const video = j(row2.video_json);
  const audio = j(row2.audio_json);
  const research = j(row2.research_json);
  const p = createProject({ title: script.selectedTitle || row2.topic, brief: row2.topic });
  p.workflowId = workflowId;
  p.draft = {
    title: String(script.selectedTitle || row2.topic),
    subtitle: String(script.subtitle || ""),
    excerpt: String(script.excerpt || ""),
    content: String(script.fullArticleMarkdown || ""),
    category: CATEGORY_IDS.includes(row2.category) ? row2.category : "education",
    contentType: "article",
    tags: ["\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT"],
    slug: "",
    suggestedImagePrompt: visual?.imagePrompts?.[0]?.prompt || ""
  };
  const cover = visual?.generatedRealImageUrl || "";
  p.media = {
    cover: cover ? { url: cover } : void 0,
    video: video?.generatedVideoUrl ? { url: String(video.generatedVideoUrl) } : void 0,
    audio: audio?.generatedAudioUrl ? { url: String(audio.generatedAudioUrl) } : void 0,
    inline: []
  };
  p.research = {
    summary: String(research.trendAnalysis || ""),
    facts: Array.isArray(research.keyFacts) ? research.keyFacts.map(String) : [],
    angles: Array.isArray(research.deepInsights) ? research.deepInsights.map(String) : [],
    knowledgeUsed: Array.isArray(research.kbSourcesUsed) ? research.kbSourcesUsed.map(String) : [],
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  return saveProject(p);
}
function articleHash(p) {
  return crypto4.createHash("sha1").update(JSON.stringify([p.draft.title, p.draft.subtitle, p.draft.content])).digest("hex").slice(0, 16);
}
function articleApproved(p) {
  return Boolean(p.approvals.article && p.approvals.article.hash === articleHash(p) && p.draft.content);
}
function computeFlow(p) {
  const hasDraft = Boolean(p.draft.title && p.draft.content);
  const fcFresh = Boolean(p.factCheck.verdict && p.factCheck.contentHash === articleHash(p));
  const approved = articleApproved(p);
  const produced = Boolean(p.media.video || p.media.audio);
  const published = p.status === "published";
  const defs = [
    { id: "owner", label: "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2A\u0E31\u0E48\u0E07\u0E07\u0E32\u0E19", done: Boolean(p.brief || hasDraft), detail: p.brief ? p.brief.slice(0, 60) : "" },
    { id: "ceo", label: "CEO \u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19\u0E41\u0E25\u0E30\u0E41\u0E08\u0E01\u0E07\u0E32\u0E19", done: Boolean(p.brief || hasDraft), detail: "" },
    { id: "research", label: "Deep Research", done: Boolean(p.research.summary), detail: p.research.sources?.length ? `\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07 ${p.research.sources.length}` : "" },
    { id: "writer", label: "Content Writer", done: hasDraft, detail: hasDraft ? `${p.draft.content.replace(/\s+/g, "").length.toLocaleString()} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23` : "" },
    { id: "factcheck", label: "Fact-check", done: fcFresh, detail: fcFresh ? p.factCheck.verdict === "pass" ? "\u0E1C\u0E48\u0E32\u0E19" : p.factCheck.verdict === "revise" ? "\u0E04\u0E27\u0E23\u0E41\u0E01\u0E49" : "\u0E44\u0E21\u0E48\u0E04\u0E27\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48" : "" },
    { id: "approve_article", label: "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21", done: approved, detail: approved ? "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E41\u0E25\u0E49\u0E27" : "\u0E23\u0E2D\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34" },
    { id: "video_script", label: "Video Script (2-3 \u0E04\u0E25\u0E34\u0E1B)", done: p.videoPlan.clips.length > 0, detail: p.videoPlan.clips.length ? `${p.videoPlan.clips.length} \u0E04\u0E25\u0E34\u0E1B` : "", optional: true },
    { id: "production", label: "Avatar Production (\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22)", done: produced, detail: [p.media.video && "\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D", p.media.audio && "\u0E40\u0E2A\u0E35\u0E22\u0E07", p.media.subtitles && "\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22"].filter(Boolean).join(" "), optional: true },
    { id: "approve_release", label: "\u0E15\u0E23\u0E27\u0E08\u0E41\u0E25\u0E30\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E01\u0E48\u0E2D\u0E19\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48", done: published || Boolean(p.approvals.release), detail: "" },
    { id: "publish", label: "Publishing", done: published, detail: published && p.draft.slug ? `/articles/${p.draft.slug}` : "" },
    { id: "analytics", label: "Analytics & Learning", done: Boolean(p.learning.summary), detail: p.learning.at ? "\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E41\u0E25\u0E49\u0E27" : "" }
  ];
  let currentSet = false;
  return defs.map((d, i) => {
    let status;
    if (d.done) status = "done";
    else if (!currentSet && !d.optional) {
      status = "current";
      currentSet = true;
    } else status = d.optional ? "optional" : "todo";
    return { n: i + 1, id: d.id, label: d.label, status, detail: d.detail };
  });
}
function recentLearnings(limit = 5) {
  const rows = db.prepare("SELECT summary, actions_json, created_at FROM ai_learnings ORDER BY id DESC LIMIT ?").all(limit);
  return rows.map((r) => {
    let actions = [];
    try {
      actions = JSON.parse(r.actions_json || "[]");
    } catch {
      actions = [];
    }
    return { summary: r.summary, actions, createdAt: r.created_at };
  });
}
function saveLearning(projectId, summary, actions) {
  db.prepare("INSERT INTO ai_learnings (project_id, created_at, summary, actions_json) VALUES (?, ?, ?, ?)").run(
    projectId,
    (/* @__PURE__ */ new Date()).toISOString(),
    summary,
    JSON.stringify(actions)
  );
}

// server/agentTools.ts
import fs5 from "node:fs";
import path5 from "node:path";
import { GoogleGenAI as GoogleGenAI3 } from "@google/genai";

// server/publishEngine.ts
import fs4 from "node:fs";
import path4 from "node:path";

// server/channelConnect.ts
import crypto5 from "node:crypto";
var FB_VERSION = "v21.0";
var OAUTH_CHANNELS = ["facebook", "tiktok", "youtube"];
var fail = (error) => ({ ok: false, accountName: "", detail: "", error });
async function jsonFetch(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15e3) });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}
async function verifyLine(token) {
  try {
    const { status, data } = await jsonFetch("https://api.line.me/v2/bot/info", {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (status === 200 && (data?.displayName || data?.userId)) {
      return {
        ok: true,
        accountName: String(data.displayName || data.basicId || data.userId),
        detail: data.basicId ? `LINE ID ${data.basicId}` : "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D LINE Official Account \u0E41\u0E25\u0E49\u0E27"
      };
    }
    if (status === 401 || status === 403) {
      return fail("LINE \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19\u0E19\u0E35\u0E49 \u0E2D\u0E32\u0E08\u0E04\u0E31\u0E14\u0E25\u0E2D\u0E01\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A \u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38 \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E1B\u0E47\u0E19\u0E02\u0E2D\u0E07 Channel \u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48 Messaging API \u0E01\u0E23\u0E38\u0E13\u0E32\u0E2D\u0E2D\u0E01\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19\u0E43\u0E2B\u0E21\u0E48\u0E41\u0E25\u0E49\u0E27\u0E25\u0E2D\u0E07\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07");
    }
    return fail(`LINE \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E1C\u0E34\u0E14\u0E1B\u0E01\u0E15\u0E34 (HTTP ${status}): ${String(data?.message || "").slice(0, 120)}`);
  } catch (err) {
    return fail(`\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D LINE \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}`);
  }
}
async function verifyFacebookPage(pageId, pageToken) {
  try {
    const { status, data } = await jsonFetch(
      `https://graph.facebook.com/${FB_VERSION}/${encodeURIComponent(pageId)}?fields=name,link,fan_count&access_token=${encodeURIComponent(pageToken)}`
    );
    if (status === 200 && data?.name) {
      return {
        ok: true,
        accountName: String(data.name),
        detail: data.fan_count !== void 0 ? `\u0E1C\u0E39\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21 ${Number(data.fan_count).toLocaleString("th-TH")} \u0E04\u0E19` : "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E40\u0E1E\u0E08\u0E41\u0E25\u0E49\u0E27"
      };
    }
    const msg = String(data?.error?.message || "");
    if (data?.error?.code === 190) return fail("\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19 Facebook \u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38\u0E2B\u0E23\u0E37\u0E2D\u0E16\u0E39\u0E01\u0E22\u0E01\u0E40\u0E25\u0E34\u0E01 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48");
    return fail(`Facebook \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E01\u0E32\u0E23\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E40\u0E1E\u0E08\u0E19\u0E35\u0E49 (HTTP ${status})${msg ? `: ${msg.slice(0, 140)}` : ""}`);
  } catch (err) {
    return fail(`\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D Facebook \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}`);
  }
}
async function verifyTikTok(accessToken) {
  try {
    const { status, data } = await jsonFetch(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url",
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const user = data?.data?.user;
    if (status === 200 && user?.display_name) {
      return { ok: true, accountName: String(user.display_name), detail: "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E1A\u0E31\u0E0D\u0E0A\u0E35 TikTok \u0E41\u0E25\u0E49\u0E27" };
    }
    const msg = String(data?.error?.message || "");
    if (status === 401 || data?.error?.code === "access_token_invalid") {
      return fail("\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19 TikTok \u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38\u0E2B\u0E23\u0E37\u0E2D\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48");
    }
    return fail(`TikTok \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E1C\u0E34\u0E14\u0E1B\u0E01\u0E15\u0E34 (HTTP ${status})${msg ? `: ${msg.slice(0, 140)}` : ""}`);
  } catch (err) {
    return fail(`\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D TikTok \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}`);
  }
}
async function verifyInstagramAccount(igId, token) {
  try {
    const { status, data } = await jsonFetch(
      `https://graph.facebook.com/${FB_VERSION}/${encodeURIComponent(igId)}?fields=id,username,name,followers_count&access_token=${encodeURIComponent(token)}`
    );
    if (status === 200 && (data?.username || data?.name || data?.id)) {
      const uname = data.username ? `@${data.username}` : String(data.name || data.id);
      return {
        ok: true,
        accountName: uname,
        detail: data.followers_count !== void 0 ? `\u0E1C\u0E39\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21 ${Number(data.followers_count).toLocaleString("th-TH")} \u0E04\u0E19` : "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E1A\u0E31\u0E0D\u0E0A\u0E35 Instagram Business \u0E41\u0E25\u0E49\u0E27"
      };
    }
    const msg = String(data?.error?.message || "");
    if (data?.error?.code === 190) return fail("\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19 Instagram/Meta \u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38\u0E2B\u0E23\u0E37\u0E2D\u0E16\u0E39\u0E01\u0E22\u0E01\u0E40\u0E25\u0E34\u0E01 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48");
    return fail(`Instagram \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E01\u0E32\u0E23\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E19\u0E35\u0E49 (HTTP ${status})${msg ? `: ${msg.slice(0, 140)}` : ""}`);
  } catch (err) {
    return fail(`\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D Instagram \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}`);
  }
}
async function verifyYouTube(accessToken) {
  try {
    const { status, data } = await jsonFetch(
      "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const item = Array.isArray(data?.items) ? data.items[0] : null;
    if (status === 200 && item?.id) {
      const title = String(item.snippet?.title || item.id);
      const subs = item.statistics?.subscriberCount;
      return {
        ok: true,
        channelId: String(item.id),
        accountName: title,
        detail: subs !== void 0 ? `\u0E1C\u0E39\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21 ${Number(subs).toLocaleString("th-TH")} \u0E04\u0E19` : "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E0A\u0E48\u0E2D\u0E07 YouTube \u0E41\u0E25\u0E49\u0E27"
      };
    }
    if (status === 200 && (!Array.isArray(data?.items) || data.items.length === 0)) {
      return fail(
        "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E0A\u0E48\u0E2D\u0E07 YouTube \u0E43\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E17\u0E35\u0E48\u0E40\u0E25\u0E37\u0E2D\u0E01 (\u0E2B\u0E32\u0E01\u0E0A\u0E48\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19 Brand Account \u0E43\u0E2B\u0E49\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E0A\u0E37\u0E48\u0E2D\u0E0A\u0E48\u0E2D\u0E07 YouTube \u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E48\u0E32\u0E07 Google \u0E41\u0E17\u0E19\u0E2D\u0E35\u0E40\u0E21\u0E25 \u0E2B\u0E23\u0E37\u0E2D\u0E01\u0E14\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E35\u0E48 youtube.com/create_channel \u0E01\u0E48\u0E2D\u0E19\u0E41\u0E25\u0E49\u0E27\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48)"
      );
    }
    if (status === 401 || status === 403) {
      return fail("\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19 YouTube \u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38\u0E2B\u0E23\u0E37\u0E2D\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E40\u0E1B\u0E34\u0E14\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C YouTube Data API v3 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48");
    }
    const msg = String(data?.error?.message || "");
    return fail(`YouTube \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E1C\u0E34\u0E14\u0E1B\u0E01\u0E15\u0E34 (HTTP ${status})${msg ? `: ${msg.slice(0, 140)}` : ""}`);
  } catch (err) {
    return fail(`\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D YouTube \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}`);
  }
}
function row(key) {
  return db.prepare("SELECT * FROM channel_configs WHERE channel_key = ?").get(key);
}
function saveConnection(key, v) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE channel_configs SET
       access_token = ?, refresh_token = ?, token_expires_at = ?, target_id = ?, account_name = ?,
       connection_mode = ?, last_verified_at = ?, enabled = 1,
       handle_or_url = CASE WHEN ? != '' THEN ? ELSE handle_or_url END, updated_at = ?
     WHERE channel_key = ?`
  ).run(
    encryptSecretValue(v.accessToken, `channel:${key}`),
    v.refreshToken ? encryptSecretValue(v.refreshToken, `channel:${key}:refresh`) : "",
    v.expiresAt || "",
    v.targetId ?? row(key)?.target_id ?? "",
    v.accountName,
    v.mode,
    now,
    v.handle || "",
    v.handle || "",
    now,
    key
  );
}
function disconnect(key) {
  db.prepare(
    `UPDATE channel_configs SET access_token = '', refresh_token = '', token_expires_at = '', target_id = '',
       account_name = '', connection_mode = '', last_verified_at = '', updated_at = ? WHERE channel_key = ?`
  ).run((/* @__PURE__ */ new Date()).toISOString(), key);
}
function connectionStatus(key) {
  const r = row(key);
  const token = r ? decryptSecretValue(r.access_token, `channel:${key}`) : "";
  const needsTarget = key === "facebook" || key === "instagram";
  return {
    key,
    connected: Boolean(token) && (!needsTarget || Boolean(r?.target_id)),
    accountName: r?.account_name || "",
    mode: r?.connection_mode || "",
    lastVerifiedAt: r?.last_verified_at || ""
  };
}
async function reverify(key) {
  const r = row(key);
  if (!r) return fail("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49");
  const token = await getUsableToken(key);
  if (!token) return fail("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49");
  const v = key === "line_oa" ? await verifyLine(token) : key === "facebook" ? await verifyFacebookPage(String(r.target_id || ""), token) : key === "instagram" ? await verifyInstagramAccount(String(r.target_id || ""), token) : key === "youtube" ? await verifyYouTube(token) : key === "tiktok" ? await verifyTikTok(token) : fail("\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34");
  if (v.ok) {
    db.prepare("UPDATE channel_configs SET last_verified_at = ?, account_name = ? WHERE channel_key = ?").run(
      (/* @__PURE__ */ new Date()).toISOString(),
      v.accountName,
      key
    );
  }
  return v;
}
function getAppCredentials(ch) {
  if (ch === "facebook") {
    return {
      id: getSettingValue("oauth_facebook_app_id", "FACEBOOK_APP_ID"),
      secret: getSettingValue("oauth_facebook_app_secret", "FACEBOOK_APP_SECRET")
    };
  }
  if (ch === "youtube") {
    return {
      id: getSettingValue("oauth_youtube_client_id", "YOUTUBE_CLIENT_ID"),
      secret: getSettingValue("oauth_youtube_client_secret", "YOUTUBE_CLIENT_SECRET")
    };
  }
  return {
    id: getSettingValue("oauth_tiktok_client_key", "TIKTOK_CLIENT_KEY"),
    secret: getSettingValue("oauth_tiktok_client_secret", "TIKTOK_CLIENT_SECRET")
  };
}
function saveAppCredentials(ch, id, secret) {
  const set = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
  const idKey = ch === "facebook" ? "oauth_facebook_app_id" : ch === "youtube" ? "oauth_youtube_client_id" : "oauth_tiktok_client_key";
  const secKey = ch === "facebook" ? "oauth_facebook_app_secret" : ch === "youtube" ? "oauth_youtube_client_secret" : "oauth_tiktok_client_secret";
  if (id.trim()) set.run(idKey, id.trim());
  if (secret.trim() && secret.trim() !== "__KEEP__") set.run(secKey, encryptSecretValue(secret.trim(), secKey));
}
function stateSecret() {
  return crypto5.createHash("sha256").update(`oauth-state:${process.env.ADMIN_AUTH_SECRET || process.env.VAULT_MASTER_KEY || process.env.BLOB_READ_WRITE_TOKEN || getSettingValue("admin_auth_secret", "ADMIN_AUTH_SECRET") || "local"}`).digest();
}
function signState(payload) {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Date.now() + 10 * 60 * 1e3, n: crypto5.randomBytes(8).toString("hex") })
  ).toString("base64url");
  const sig = crypto5.createHmac("sha256", stateSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}
function readState(state) {
  const [body, sig] = String(state || "").split(".");
  if (!body || !sig) return null;
  const expect = crypto5.createHmac("sha256", stateSecret()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto5.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!p.exp || Date.now() > p.exp || !OAUTH_CHANNELS.includes(p.ch)) return null;
    return { ch: p.ch, origin: String(p.origin) };
  } catch {
    return null;
  }
}
function redirectUri(origin) {
  return `${origin.replace(/\/$/, "")}/api/channels/oauth/callback`;
}
function authorizeUrl(ch, origin) {
  const { id, secret } = getAppCredentials(ch);
  if (!id || !secret) return { error: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E01\u0E23\u0E2D\u0E01 App ID \u0E41\u0E25\u0E30 App Secret \u0E02\u0E2D\u0E07\u0E41\u0E2D\u0E1B\u0E17\u0E35\u0E48\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E44\u0E27\u0E49" };
  const state = signState({ ch, origin });
  if (ch === "facebook") {
    const u2 = new URL(`https://www.facebook.com/${FB_VERSION}/dialog/oauth`);
    u2.searchParams.set("client_id", id);
    u2.searchParams.set("redirect_uri", redirectUri(origin));
    u2.searchParams.set("state", state);
    u2.searchParams.set(
      "scope",
      "pages_show_list,pages_manage_posts,pages_read_engagement,instagram_basic,instagram_content_publish"
    );
    u2.searchParams.set("response_type", "code");
    return { url: u2.toString() };
  }
  if (ch === "youtube") {
    const u2 = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u2.searchParams.set("client_id", id);
    u2.searchParams.set("redirect_uri", redirectUri(origin));
    u2.searchParams.set("state", state);
    u2.searchParams.set(
      "scope",
      "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly"
    );
    u2.searchParams.set("response_type", "code");
    u2.searchParams.set("access_type", "offline");
    u2.searchParams.set("prompt", "consent");
    u2.searchParams.set("include_granted_scopes", "true");
    return { url: u2.toString() };
  }
  const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
  u.searchParams.set("client_key", id);
  u.searchParams.set("redirect_uri", redirectUri(origin));
  u.searchParams.set("state", state);
  u.searchParams.set("scope", "user.info.basic,video.publish");
  u.searchParams.set("response_type", "code");
  return { url: u.toString() };
}
function putPending(channel, payload) {
  const nonce = crypto5.randomBytes(16).toString("hex");
  db.prepare("DELETE FROM oauth_pending WHERE expires_at < ?").run((/* @__PURE__ */ new Date()).toISOString());
  db.prepare("INSERT INTO oauth_pending (nonce, channel_key, payload_enc, expires_at) VALUES (?, ?, ?, ?)").run(
    nonce,
    channel,
    encryptSecretValue(JSON.stringify(payload), `oauth_pending:${nonce}`),
    new Date(Date.now() + 10 * 60 * 1e3).toISOString()
  );
  return nonce;
}
function takePending(nonce, channel) {
  const r = db.prepare("SELECT * FROM oauth_pending WHERE nonce = ? AND channel_key = ?").get(nonce, channel);
  if (!r || r.expires_at < (/* @__PURE__ */ new Date()).toISOString()) return null;
  try {
    return JSON.parse(decryptSecretValue(r.payload_enc, `oauth_pending:${nonce}`));
  } catch {
    return null;
  }
}
function dropPending(nonce) {
  db.prepare("DELETE FROM oauth_pending WHERE nonce = ?").run(nonce);
}
async function handleCallback(code, st) {
  const { id, secret } = getAppCredentials(st.ch);
  const redirect = redirectUri(st.origin);
  try {
    if (st.ch === "facebook") {
      const short = await jsonFetch(
        `https://graph.facebook.com/${FB_VERSION}/oauth/access_token?client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}&client_secret=${encodeURIComponent(secret)}&code=${encodeURIComponent(code)}`
      );
      if (!short.data?.access_token) {
        return { ok: false, channel: "facebook", error: `Facebook \u0E44\u0E21\u0E48\u0E22\u0E2D\u0E21\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15: ${String(short.data?.error?.message || "").slice(0, 160)}` };
      }
      const long = await jsonFetch(
        `https://graph.facebook.com/${FB_VERSION}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(id)}&client_secret=${encodeURIComponent(secret)}&fb_exchange_token=${encodeURIComponent(short.data.access_token)}`
      );
      const userToken = long.data?.access_token || short.data.access_token;
      const pages = await jsonFetch(
        `https://graph.facebook.com/${FB_VERSION}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=50&access_token=${encodeURIComponent(userToken)}`
      );
      const list = (Array.isArray(pages.data?.data) ? pages.data.data : []).filter((p) => p?.id && p?.access_token).map((p) => ({
        id: String(p.id),
        name: String(p.name || p.id),
        token: String(p.access_token),
        igId: p?.instagram_business_account?.id ? String(p.instagram_business_account.id) : void 0,
        igUsername: p?.instagram_business_account?.username ? String(p.instagram_business_account.username) : p?.instagram_business_account?.name ? String(p.instagram_business_account.name) : void 0
      }));
      if (list.length === 0) {
        return {
          ok: false,
          channel: "facebook",
          error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E40\u0E1E\u0E08 Facebook \u0E17\u0E35\u0E48\u0E04\u0E38\u0E13\u0E40\u0E1B\u0E47\u0E19\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25 \u0E2B\u0E23\u0E37\u0E2D\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15\u0E43\u0E2B\u0E49\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E40\u0E1E\u0E08 \u0E25\u0E2D\u0E07\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48\u0E41\u0E25\u0E49\u0E27\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E40\u0E1E\u0E08\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E48\u0E32\u0E07\u0E17\u0E35\u0E48 Facebook \u0E41\u0E2A\u0E14\u0E07"
        };
      }
      if (list.length === 1) {
        const v2 = await verifyFacebookPage(list[0].id, list[0].token);
        if (!v2.ok) return { ok: false, channel: "facebook", error: v2.error || "\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E40\u0E1E\u0E08\u0E44\u0E21\u0E48\u0E1C\u0E48\u0E32\u0E19" };
        saveConnection("facebook", { accessToken: list[0].token, targetId: list[0].id, accountName: v2.accountName, mode: "oauth" });
        if (list[0].igId) {
          saveConnection("instagram", {
            accessToken: list[0].token,
            targetId: list[0].igId,
            accountName: list[0].igUsername ? `@${list[0].igUsername.replace(/^@/, "")}` : v2.accountName,
            mode: "oauth",
            handle: list[0].igUsername ? `https://instagram.com/${list[0].igUsername.replace(/^@/, "")}` : ""
          });
        }
        return { ok: true, channel: "facebook", next: "done" };
      }
      return { ok: true, channel: "facebook", next: "choose-page", nonce: putPending("facebook", list) };
    }
    if (st.ch === "youtube") {
      const body2 = new URLSearchParams({
        client_id: id,
        client_secret: secret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirect
      });
      const tok2 = await jsonFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body2
      });
      if (!tok2.data?.access_token) {
        return {
          ok: false,
          channel: "youtube",
          error: `Google \u0E44\u0E21\u0E48\u0E22\u0E2D\u0E21\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15 YouTube: ${String(tok2.data?.error_description || tok2.data?.error || "").slice(0, 160)}`
        };
      }
      const v2 = await verifyYouTube(tok2.data.access_token);
      if (!v2.ok) return { ok: false, channel: "youtube", error: v2.error || "\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E0A\u0E48\u0E2D\u0E07 YouTube \u0E44\u0E21\u0E48\u0E1C\u0E48\u0E32\u0E19" };
      saveConnection("youtube", {
        accessToken: tok2.data.access_token,
        refreshToken: tok2.data.refresh_token,
        expiresAt: new Date(Date.now() + Number(tok2.data.expires_in || 3600) * 1e3).toISOString(),
        targetId: v2.channelId || "",
        accountName: v2.accountName,
        mode: "oauth",
        handle: v2.channelId ? `https://www.youtube.com/channel/${v2.channelId}` : ""
      });
      return { ok: true, channel: "youtube", next: "done" };
    }
    const body = new URLSearchParams({
      client_key: id,
      client_secret: secret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirect
    });
    const tok = await jsonFetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    if (!tok.data?.access_token) {
      return { ok: false, channel: "tiktok", error: `TikTok \u0E44\u0E21\u0E48\u0E22\u0E2D\u0E21\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15: ${String(tok.data?.error_description || tok.data?.error || "").slice(0, 160)}` };
    }
    const v = await verifyTikTok(tok.data.access_token);
    if (!v.ok) return { ok: false, channel: "tiktok", error: v.error || "\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E44\u0E21\u0E48\u0E1C\u0E48\u0E32\u0E19" };
    saveConnection("tiktok", {
      accessToken: tok.data.access_token,
      refreshToken: tok.data.refresh_token,
      expiresAt: new Date(Date.now() + Number(tok.data.expires_in || 86400) * 1e3).toISOString(),
      targetId: String(tok.data.open_id || ""),
      accountName: v.accountName,
      mode: "oauth"
    });
    return { ok: true, channel: "tiktok", next: "done" };
  } catch (err) {
    return { ok: false, channel: st.ch, error: `\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${err.message}` };
  }
}
async function chooseFacebookPage(nonce, pageId) {
  const pages = takePending(nonce, "facebook");
  const page = pages?.find((p) => p.id === pageId);
  if (!page) return fail("\u0E2B\u0E21\u0E14\u0E40\u0E27\u0E25\u0E32\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E40\u0E1E\u0E08 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E14\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E14\u0E49\u0E27\u0E22 Facebook \u0E43\u0E2B\u0E21\u0E48\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07");
  const v = await verifyFacebookPage(page.id, page.token);
  if (!v.ok) return v;
  saveConnection("facebook", { accessToken: page.token, targetId: page.id, accountName: v.accountName, mode: "oauth" });
  let igAccountName;
  if (page.igId) {
    igAccountName = page.igUsername ? `@${page.igUsername.replace(/^@/, "")}` : v.accountName;
    saveConnection("instagram", {
      accessToken: page.token,
      targetId: page.igId,
      accountName: igAccountName,
      mode: "oauth",
      handle: page.igUsername ? `https://instagram.com/${page.igUsername.replace(/^@/, "")}` : ""
    });
  }
  dropPending(nonce);
  return { ...v, igAccountName };
}
function pendingPageNames(nonce) {
  const pages = takePending(nonce, "facebook");
  return pages ? pages.map((p) => ({ id: p.id, name: p.name })) : null;
}
async function getUsableToken(key) {
  const r = row(key);
  if (!r) return "";
  const token = decryptSecretValue(r.access_token, `channel:${key}`);
  if (key !== "tiktok" && key !== "youtube" || !r.token_expires_at || !r.refresh_token) return token;
  if (new Date(r.token_expires_at).getTime() - Date.now() > 10 * 60 * 1e3) return token;
  const refresh = decryptSecretValue(r.refresh_token, `channel:${key}:refresh`);
  const { id, secret } = getAppCredentials(key);
  if (!refresh || !id || !secret) return token;
  try {
    if (key === "youtube") {
      const res2 = await jsonFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: id,
          client_secret: secret,
          grant_type: "refresh_token",
          refresh_token: refresh
        })
      });
      if (res2.data?.access_token) {
        saveConnection("youtube", {
          accessToken: res2.data.access_token,
          refreshToken: res2.data.refresh_token || refresh,
          expiresAt: new Date(Date.now() + Number(res2.data.expires_in || 3600) * 1e3).toISOString(),
          targetId: String(r.target_id || ""),
          accountName: String(r.account_name || ""),
          mode: "oauth"
        });
        return res2.data.access_token;
      }
      return token;
    }
    const res = await jsonFetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_key: id, client_secret: secret, grant_type: "refresh_token", refresh_token: refresh })
    });
    if (res.data?.access_token) {
      saveConnection("tiktok", {
        accessToken: res.data.access_token,
        refreshToken: res.data.refresh_token || refresh,
        expiresAt: new Date(Date.now() + Number(res.data.expires_in || 86400) * 1e3).toISOString(),
        targetId: String(r.target_id || ""),
        accountName: String(r.account_name || ""),
        mode: "oauth"
      });
      return res.data.access_token;
    }
  } catch {
  }
  return token;
}

// server/publishEngine.ts
async function resolveVideoBytes(videoUrl) {
  if (!videoUrl) return null;
  const clean = videoUrl.trim();
  if (!clean) return null;
  if (clean.startsWith("/uploads/")) {
    const abs = path4.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ""));
    if (fs4.existsSync(abs)) return fs4.readFileSync(abs);
  }
  if (/^https?:\/\//i.test(clean)) {
    try {
      const resp = await fetch(clean);
      if (resp.ok) {
        return Buffer.from(await resp.arrayBuffer());
      }
    } catch {
      return null;
    }
  }
  return null;
}
function resolvePublicSiteBase() {
  let base = (process.env.PUBLIC_SITE_URL || "").trim().replace(/\/$/, "");
  if (!base) {
    try {
      const row2 = db.prepare("SELECT config_json FROM site_config WHERE id = 1").get();
      const cfg = row2?.config_json ? JSON.parse(row2.config_json) : {};
      const dom = String(cfg?.primaryDomain || "").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
      if (dom && !/^localhost|^127\./i.test(dom)) {
        base = `https://${dom}`;
      }
    } catch {
    }
  }
  return base || "https://komkid.in.th";
}
function resolvePublicMediaUrl(url) {
  const clean = (url || "").trim();
  if (!clean) return "";
  if (/^https:\/\//i.test(clean)) return clean;
  if (!clean.startsWith("/")) return "";
  const base = resolvePublicSiteBase();
  return base ? `${base}${clean}` : "";
}
function resolveLocalFilePath(url) {
  const clean = (url || "").trim();
  if (!clean) return null;
  if (clean.startsWith("/uploads/")) {
    const abs = path4.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ""));
    if (fs4.existsSync(abs)) return abs;
  }
  if (clean.startsWith("/images/")) {
    const pubAbs = path4.resolve(process.cwd(), "public", clean.replace(/^\//, ""));
    if (fs4.existsSync(pubAbs)) return pubAbs;
  }
  return null;
}
async function dispatchSingleChannelReal(input) {
  const cfg = db.prepare("SELECT * FROM channel_configs WHERE channel_key = ?").get(input.channelKey);
  const chName = cfg ? String(cfg.channel_name) : input.channelKey;
  const token = input.channelKey === "tiktok" || input.channelKey === "youtube" ? await getUsableToken(input.channelKey) : decryptSecretValue(cfg?.access_token, `channel:${input.channelKey}`);
  const targetId = String(cfg?.target_id || "").trim();
  const webhookUrl = String(cfg?.webhook_url || "").trim();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (input.channelKey === "website_blog") {
    let targetPostId = input.postId;
    if (!targetPostId) {
      const contentType = input.videoUrl ? "video" : "article";
      const pRes = db.prepare(
        `INSERT INTO posts (
            title, subtitle, excerpt, content, category, content_type, cover_image,
            video_url, audio_url, tags_json, author, status, is_featured, views, ai_workflow_id, created_at, updated_at
          ) VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, '["\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT","Omnichannel"]', '\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)', 'published', 0, 1, ?, ?, ?)`
      ).run(
        input.title.trim(),
        input.content.replace(/[#>*_`]/g, "").slice(0, 180),
        input.content,
        input.category || "education",
        contentType,
        input.coverImage || "/images/thumb-ai-edu.jpg",
        input.videoUrl || "",
        input.audioUrl || "",
        input.workflowId,
        now,
        now
      );
      targetPostId = Number(pRes.lastInsertRowid);
    }
    return {
      channelKey: "website_blog",
      channelName: chName,
      mode: "internal_live",
      status: "published",
      externalUrl: `/articles/${encodeURIComponent(ensurePostSlug(db, targetPostId) || String(targetPostId))}`,
      responseNote: `\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E02\u0E36\u0E49\u0E19\u0E10\u0E32\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E2B\u0E25\u0E31\u0E01\u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Post #${targetPostId})`,
      createdPostId: targetPostId
    };
  }
  if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
    const whResp = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...token ? { Authorization: `Bearer ${token}` } : {}
      },
      body: JSON.stringify({
        channelKey: input.channelKey,
        channelName: chName,
        title: input.title,
        content: input.content,
        category: input.category,
        coverImage: input.coverImage,
        videoUrl: input.videoUrl,
        audioUrl: input.audioUrl || "",
        timestamp: now
      })
    });
    if (!whResp.ok) {
      const errBody = await whResp.text();
      return {
        channelKey: input.channelKey,
        channelName: chName,
        mode: "webhook",
        status: "failed",
        externalUrl: "",
        responseNote: `Webhook \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A\u0E02\u0E49\u0E2D\u0E1C\u0E34\u0E14\u0E1E\u0E25\u0E32\u0E14 HTTP ${whResp.status}: ${errBody.slice(0, 160)}`
      };
    }
    return {
      channelKey: input.channelKey,
      channelName: chName,
      mode: "webhook",
      status: "published",
      externalUrl: cfg?.handle_or_url || "",
      responseNote: `\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E23\u0E34\u0E07\u0E1C\u0E48\u0E32\u0E19 Webhook \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (HTTP ${whResp.status})`
    };
  }
  if (input.channelKey === "email_newsletter") {
    const resendKey = token || getSettingValue("resend_api_key", "RESEND_API_KEY");
    const fromEmail = targetId || getSettingValue("resend_from_email", "RESEND_FROM_EMAIL") || "onboarding@resend.dev";
    if (!resendKey) {
      return {
        channelKey: "email_newsletter",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Resend API Key (\u0E2B\u0E23\u0E37\u0E2D Webhook URL) \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E48\u0E07\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E08\u0E23\u0E34\u0E07 \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E14\u0E44\u0E2D\u0E04\u0E2D\u0E19\u0E1F\u0E31\u0E19\u0E40\u0E1F\u0E37\u0E2D\u0E07\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 Email / Newsletter \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2A\u0E48 API Key"
      };
    }
    const subs = db.prepare("SELECT email, name FROM subscribers ORDER BY id ASC").all();
    if (subs.length === 0) {
      return {
        channelKey: "email_newsletter",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E44\u0E21\u0E48\u0E21\u0E35\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E2A\u0E21\u0E32\u0E0A\u0E34\u0E01\u0E43\u0E19\u0E15\u0E32\u0E23\u0E32\u0E07 Subscribers \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E08\u0E31\u0E14\u0E2A\u0E48\u0E07"
      };
    }
    const htmlBody = `
      <div style="font-family: 'Sarabun', sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
        <div style="background: #0d2546; color: #ffffff; padding: 24px;">
          <div style="color: #fbbf24; font-weight: bold; font-size: 13px;">\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT \u2022 \u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C</div>
          <h1 style="margin: 8px 0 0; font-size: 22px;">${input.title}</h1>
        </div>
        <div style="padding: 24px; color: #1e293b; line-height: 1.7; white-space: pre-line;">${input.content}</div>
        <div style="background: #f8fafc; padding: 16px 24px; font-size: 12px; color: #64748b;">
          \u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E04\u0E19\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E31\u0E07\u0E04\u0E21\u0E17\u0E35\u0E48\u0E14\u0E35\u0E44\u0E14\u0E49 \u2022 \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT
        </div>
      </div>
    `;
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resendKey}`
      },
      body: JSON.stringify({
        from: fromEmail,
        to: subs.map((s) => s.email),
        subject: `[\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT] ${input.title}`,
        html: htmlBody
      })
    });
    const data = await resp.json();
    if (!resp.ok) {
      return {
        channelKey: "email_newsletter",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `Resend Email API Error (HTTP ${resp.status}): ${data?.message || JSON.stringify(data).slice(0, 160)}`
      };
    }
    return {
      channelKey: "email_newsletter",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: "",
      responseNote: `\u0E2A\u0E48\u0E07\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E08\u0E23\u0E34\u0E07\u0E1C\u0E48\u0E32\u0E19 Resend API \u0E16\u0E36\u0E07\u0E2A\u0E21\u0E32\u0E0A\u0E34\u0E01 ${subs.length} \u0E04\u0E19\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Email ID: ${data?.id || "OK"})`
    };
  }
  if (input.channelKey === "line_oa") {
    if (!token) {
      return {
        channelKey: "line_oa",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 LINE Channel Access Token (\u0E2B\u0E23\u0E37\u0E2D Webhook URL) \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07\u0E01\u0E48\u0E2D\u0E19\u0E22\u0E34\u0E07 Broadcast"
      };
    }
    const messages = [
      {
        type: "text",
        text: `${input.title}

${input.content.slice(0, 4500)}`
      }
    ];
    const publicCover = resolvePublicMediaUrl(input.coverImage);
    if (publicCover) {
      messages.push({
        type: "image",
        originalContentUrl: publicCover,
        previewImageUrl: publicCover
      });
    }
    const lineResp = await fetch("https://api.line.me/v2/bot/message/broadcast", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ messages })
    });
    if (!lineResp.ok) {
      const errTxt = await lineResp.text();
      return {
        channelKey: "line_oa",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `LINE Messaging API \u0E1B\u0E0F\u0E34\u0E40\u0E2A\u0E18\u0E04\u0E33\u0E02\u0E2D (HTTP ${lineResp.status}): ${errTxt.slice(0, 160)}`
      };
    }
    return {
      channelKey: "line_oa",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: "",
      responseNote: "\u0E2A\u0E48\u0E07 Broadcast \u0E08\u0E23\u0E34\u0E07\u0E1C\u0E48\u0E32\u0E19 LINE Messaging API \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08!"
    };
  }
  if (input.channelKey === "facebook") {
    if (!token || !targetId) {
      return {
        channelKey: "facebook",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Facebook Page ID \u0E41\u0E25\u0E30 Page Access Token (\u0E2B\u0E23\u0E37\u0E2D Webhook URL) \u2014 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E08\u0E23\u0E34\u0E07\u0E01\u0E48\u0E2D\u0E19\u0E42\u0E1E\u0E2A\u0E15\u0E4C"
      };
    }
    const fullMessage = `${input.title}

${input.content}`;
    const resolvedVideo = resolvePublicMediaUrl(input.videoUrl);
    const resolvedPhoto = resolvePublicMediaUrl(input.coverImage);
    const localVideoPath = resolveLocalFilePath(input.videoUrl);
    const localPhotoPath = resolveLocalFilePath(input.coverImage);
    const hasVideo = Boolean(resolvedVideo || localVideoPath);
    const hasPhoto = Boolean(resolvedPhoto || localPhotoPath);
    let fbResp;
    let fbData = {};
    let mediaKindLabel = "\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21";
    if (hasVideo) {
      mediaKindLabel = "\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D";
      if (localVideoPath) {
        const bytes = fs4.readFileSync(localVideoPath);
        const fd = new FormData();
        fd.append("source", new Blob([bytes], { type: "video/mp4" }), path4.basename(localVideoPath));
        fd.append("title", input.title.slice(0, 250));
        fd.append("description", fullMessage);
        fd.append("access_token", token);
        fbResp = await fetch(`https://graph-video.facebook.com/v21.0/${targetId}/videos`, {
          method: "POST",
          body: fd
        });
      } else {
        fbResp = await fetch(`https://graph-video.facebook.com/v21.0/${targetId}/videos`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file_url: resolvedVideo,
            title: input.title,
            description: fullMessage,
            access_token: token
          })
        });
      }
      fbData = await fbResp.json().catch(() => ({}));
    } else if (hasPhoto) {
      mediaKindLabel = "\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E";
      if (localPhotoPath) {
        const bytes = fs4.readFileSync(localPhotoPath);
        const ext = path4.extname(localPhotoPath).toLowerCase();
        const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
        const fd = new FormData();
        fd.append("source", new Blob([bytes], { type: mime }), path4.basename(localPhotoPath));
        fd.append("caption", fullMessage);
        fd.append("access_token", token);
        fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/photos`, {
          method: "POST",
          body: fd
        });
      } else {
        fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/photos`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: resolvedPhoto,
            caption: fullMessage,
            access_token: token
          })
        });
      }
      fbData = await fbResp.json().catch(() => ({}));
    } else {
      fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/feed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: fullMessage,
          access_token: token
        })
      });
      fbData = await fbResp.json().catch(() => ({}));
    }
    if (!fbResp.ok) {
      return {
        channelKey: "facebook",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `Facebook Graph API Error (HTTP ${fbResp.status}): ${fbData?.error?.message || "\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A Page Access Token"}`
      };
    }
    const postIdOut = fbData?.post_id || fbData?.id;
    return {
      channelKey: "facebook",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: postIdOut ? `https://facebook.com/${postIdOut}` : "",
      responseNote: `\u0E42\u0E1E\u0E2A\u0E15\u0E4C${mediaKindLabel}\u0E02\u0E36\u0E49\u0E19 Facebook Page \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Post ID: ${postIdOut})`
    };
  }
  if (input.channelKey === "instagram") {
    if (!token || !targetId) {
      return {
        channelKey: "instagram",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 Instagram Business Account ID \u0E41\u0E25\u0E30 Graph Access Token (\u0E2B\u0E23\u0E37\u0E2D Webhook URL)"
      };
    }
    const publicImage = resolvePublicMediaUrl(input.coverImage);
    const publicVideo = resolvePublicMediaUrl(input.videoUrl);
    if (!publicImage && !publicVideo) {
      return {
        channelKey: "instagram",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: "Instagram Graph API \u0E01\u0E33\u0E2B\u0E19\u0E14\u0E43\u0E2B\u0E49\u0E15\u0E49\u0E2D\u0E07\u0E41\u0E19\u0E1A Public HTTPS Image/Video URL (\u0E15\u0E31\u0E49\u0E07 Primary Domain \u0E40\u0E0A\u0E48\u0E19 komkid.in.th \u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E48\u0E07\u0E1C\u0E48\u0E32\u0E19 Webhook)"
      };
    }
    const containerPayload = {
      caption: `${input.title}

${input.content}`.slice(0, 2150),
      access_token: token
    };
    if (publicVideo) {
      containerPayload.media_type = "REELS";
      containerPayload.video_url = publicVideo;
    } else {
      containerPayload.image_url = publicImage;
    }
    const step1 = await fetch(`https://graph.facebook.com/v21.0/${targetId}/media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(containerPayload)
    });
    const s1Json = await step1.json();
    if (!step1.ok || !s1Json?.id) {
      return {
        channelKey: "instagram",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `Instagram Media Container Error: ${s1Json?.error?.message || `HTTP ${step1.status}`}`
      };
    }
    if (publicVideo) {
      for (let i = 0; i < 16; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        try {
          const stResp = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(s1Json.id)}?fields=status_code&access_token=${encodeURIComponent(token)}`
          );
          const stJson = await stResp.json();
          if (stJson?.status_code === "FINISHED") break;
          if (stJson?.status_code === "ERROR") {
            return {
              channelKey: "instagram",
              channelName: chName,
              mode: "live_api",
              status: "failed",
              externalUrl: "",
              responseNote: "Instagram \u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Reels \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E04\u0E27\u0E32\u0E21\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14/\u0E2D\u0E31\u0E15\u0E23\u0E32\u0E2A\u0E48\u0E27\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D)"
            };
          }
        } catch {
          break;
        }
      }
    }
    const step2 = await fetch(`https://graph.facebook.com/v21.0/${targetId}/media_publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        creation_id: s1Json.id,
        access_token: token
      })
    });
    const s2Json = await step2.json();
    if (!step2.ok) {
      return {
        channelKey: "instagram",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `Instagram Publish Error: ${s2Json?.error?.message || `HTTP ${step2.status}`}`
      };
    }
    return {
      channelKey: "instagram",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: cfg?.handle_or_url || "https://instagram.com",
      responseNote: `\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E02\u0E36\u0E49\u0E19 Instagram \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Media ID: ${s2Json?.id})`
    };
  }
  if (input.channelKey === "x_twitter") {
    const intentUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(
      `${input.title}

${input.content.slice(0, 190)} #\u0E04\u0E21\u0E04\u0E34\u0E14byKOMKRIT`
    )}`;
    if (!token) {
      return {
        channelKey: "x_twitter",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: intentUrl,
        responseNote: '\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 X API v2 OAuth2 User Access Token \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 (\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E04\u0E25\u0E34\u0E01\u0E1B\u0E38\u0E48\u0E21 "\u0E40\u0E1B\u0E34\u0E14\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E1A\u0E19 X.com" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E17\u0E27\u0E35\u0E15\u0E14\u0E49\u0E27\u0E22\u0E15\u0E19\u0E40\u0E2D\u0E07\u0E44\u0E14\u0E49)'
      };
    }
    const tweetText = `${input.title}

${input.content}`.slice(0, 275);
    const xResp = await fetch("https://api.twitter.com/2/tweets", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ text: tweetText })
    });
    const xData = await xResp.json();
    if (!xResp.ok) {
      return {
        channelKey: "x_twitter",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: intentUrl,
        responseNote: `X API v2 Error (HTTP ${xResp.status}): ${xData?.detail || xData?.title || JSON.stringify(xData).slice(0, 150)}`
      };
    }
    const tweetId = xData?.data?.id;
    return {
      channelKey: "x_twitter",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: tweetId ? `https://x.com/i/web/status/${tweetId}` : intentUrl,
      responseNote: `\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E02\u0E36\u0E49\u0E19 X (Twitter) \u0E08\u0E23\u0E34\u0E07\u0E1C\u0E48\u0E32\u0E19 API v2 \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Tweet ID: ${tweetId})`
    };
  }
  if (input.channelKey === "youtube") {
    if (!token) {
      return {
        channelKey: "youtube",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 Google OAuth2 Access Token (scope: youtube.upload) \u0E2B\u0E23\u0E37\u0E2D Webhook URL \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E02\u0E36\u0E49\u0E19 YouTube \u0E08\u0E23\u0E34\u0E07"
      };
    }
    const videoBytes = await resolveVideoBytes(input.videoUrl);
    if (!videoBytes || videoBytes.length === 0) {
      return {
        channelKey: "youtube",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E01\u0E32\u0E23\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E02\u0E36\u0E49\u0E19 YouTube Data API v3 \u0E15\u0E49\u0E2D\u0E07\u0E41\u0E19\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D .mp4 \u0E08\u0E23\u0E34\u0E07 (\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07\u0E08\u0E32\u0E01 Google Flow / Veo Studio \u0E41\u0E25\u0E49\u0E27\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E41\u0E19\u0E1A\u0E44\u0E14\u0E49\u0E17\u0E31\u0E19\u0E17\u0E35)"
      };
    }
    const initResp = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(videoBytes.length),
          "X-Upload-Content-Type": "video/mp4"
        },
        body: JSON.stringify({
          snippet: {
            title: input.title.slice(0, 95),
            description: input.content.slice(0, 4800),
            tags: ["\u0E04\u0E21\u0E04\u0E34\u0E14byKOMKRIT", "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32", "AI"],
            categoryId: "27"
            // Education
          },
          status: {
            privacyStatus: "public"
          }
        })
      }
    );
    if (!initResp.ok) {
      const errTxt = await initResp.text();
      return {
        channelKey: "youtube",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `YouTube Upload Init Error (HTTP ${initResp.status}): ${errTxt.slice(0, 160)}`
      };
    }
    const uploadUrl = initResp.headers.get("location");
    if (!uploadUrl) {
      return {
        channelKey: "youtube",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A Resumable Upload URL \u0E08\u0E32\u0E01 YouTube Data API v3"
      };
    }
    const putResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(videoBytes.length)
      },
      body: new Uint8Array(videoBytes)
    });
    const ytJson = await putResp.json();
    if (!putResp.ok) {
      return {
        channelKey: "youtube",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `YouTube Video Upload Error (HTTP ${putResp.status}): ${ytJson?.error?.message || "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08"}`
      };
    }
    return {
      channelKey: "youtube",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: ytJson?.id ? `https://www.youtube.com/watch?v=${ytJson.id}` : "",
      responseNote: `\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D .mp4 \u0E02\u0E36\u0E49\u0E19 YouTube \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08! (Video ID: ${ytJson?.id})`
    };
  }
  if (input.channelKey === "tiktok") {
    if (!token) {
      return {
        channelKey: "tiktok",
        channelName: chName,
        mode: "unconfigured",
        status: "failed",
        externalUrl: "",
        responseNote: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E43\u0E2A\u0E48 TikTok Content Posting API v2 Access Token (\u0E2B\u0E23\u0E37\u0E2D Webhook URL) \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E08\u0E23\u0E34\u0E07"
      };
    }
    const videoBytes = await resolveVideoBytes(input.videoUrl);
    if (!videoBytes && !/^https:\/\//i.test(input.videoUrl)) {
      return {
        channelKey: "tiktok",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: "TikTok Content Posting API \u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35\u0E44\u0E1F\u0E25\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D .mp4 \u0E08\u0E23\u0E34\u0E07 (\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E08\u0E32\u0E01 Google Veo / Flow Studio \u0E01\u0E48\u0E2D\u0E19\u0E2A\u0E48\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48)"
      };
    }
    if (videoBytes && videoBytes.length > 0) {
      let privacyLevel = "PUBLIC_TO_EVERYONE";
      const initTikTokUpload = async (privacy) => {
        const resp = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8"
          },
          body: JSON.stringify({
            post_info: {
              title: `${input.title} #\u0E04\u0E21\u0E04\u0E34\u0E14byKOMKRIT`.slice(0, 140),
              privacy_level: privacy
            },
            source_info: {
              source: "FILE_UPLOAD",
              video_size: videoBytes.length,
              chunk_size: videoBytes.length,
              total_chunk_count: 1
            }
          })
        });
        return { resp, json: await resp.json() };
      };
      let { resp: initResp, json: initJson } = await initTikTokUpload(privacyLevel);
      if ((!initResp.ok || !initJson?.data?.upload_url) && /unaudited|private/i.test(JSON.stringify(initJson))) {
        privacyLevel = "SELF_ONLY";
        const retry = await initTikTokUpload("SELF_ONLY");
        initResp = retry.resp;
        initJson = retry.json;
      }
      if (!initResp.ok || !initJson?.data?.upload_url) {
        return {
          channelKey: "tiktok",
          channelName: chName,
          mode: "live_api",
          status: "failed",
          externalUrl: "",
          responseNote: /unaudited|private/i.test(JSON.stringify(initJson)) ? "TikTok \u0E44\u0E21\u0E48\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15\u0E43\u0E2B\u0E49\u0E41\u0E2D\u0E1B\u0E17\u0E35\u0E48\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E1C\u0E48\u0E32\u0E19\u0E01\u0E32\u0E23\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A (audit) \u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E41\u0E1A\u0E1A\u0E2A\u0E32\u0E18\u0E32\u0E23\u0E13\u0E30 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E2A\u0E48\u0E07\u0E41\u0E2D\u0E1B\u0E02\u0E2D\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E01\u0E31\u0E1A TikTok \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E1B\u0E25\u0E35\u0E48\u0E22\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E17\u0E35\u0E48\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E40\u0E1B\u0E47\u0E19\u0E1A\u0E31\u0E0D\u0E0A\u0E35\u0E2A\u0E48\u0E27\u0E19\u0E15\u0E31\u0E27\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E17\u0E14\u0E2A\u0E2D\u0E1A" : `TikTok API Init Error (HTTP ${initResp.status}): ${initJson?.error?.message || JSON.stringify(initJson).slice(0, 150)}`
        };
      }
      const putResp = await fetch(initJson.data.upload_url, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(videoBytes.length),
          "Content-Range": `bytes 0-${videoBytes.length - 1}/${videoBytes.length}`
        },
        body: new Uint8Array(videoBytes)
      });
      if (!putResp.ok) {
        return {
          channelKey: "tiktok",
          channelName: chName,
          mode: "live_api",
          status: "failed",
          externalUrl: "",
          responseNote: `TikTok Video Upload Error (HTTP ${putResp.status})`
        };
      }
      return {
        channelKey: "tiktok",
        channelName: chName,
        mode: "live_api",
        status: "published",
        externalUrl: cfg?.handle_or_url || "https://tiktok.com",
        responseNote: privacyLevel === "SELF_ONLY" ? `\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E02\u0E36\u0E49\u0E19 TikTok \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E42\u0E2B\u0E21\u0E14\u0E2A\u0E48\u0E27\u0E19\u0E15\u0E31\u0E27 SELF_ONLY \u0E23\u0E30\u0E2B\u0E27\u0E48\u0E32\u0E07\u0E23\u0E2D TikTok Audit \u2022 Publish ID: ${initJson.data.publish_id})` : `\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E02\u0E36\u0E49\u0E19 TikTok \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08! (Publish ID: ${initJson.data.publish_id})`
      };
    }
    const pullResp = await fetch(
      "https://open.tiktokapis.com/v2/post/publish/video/init/",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8"
        },
        body: JSON.stringify({
          post_info: {
            title: `${input.title} #\u0E04\u0E21\u0E04\u0E34\u0E14byKOMKRIT`.slice(0, 140),
            privacy_level: "PUBLIC_TO_EVERYONE"
          },
          source_info: {
            source: "PULL_FROM_URL",
            video_url: input.videoUrl
          }
        })
      }
    );
    const pullJson = await pullResp.json();
    if (!pullResp.ok) {
      return {
        channelKey: "tiktok",
        channelName: chName,
        mode: "live_api",
        status: "failed",
        externalUrl: "",
        responseNote: `TikTok API Error (HTTP ${pullResp.status}): ${pullJson?.error?.message || "\u0E2A\u0E48\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08"}`
      };
    }
    return {
      channelKey: "tiktok",
      channelName: chName,
      mode: "live_api",
      status: "published",
      externalUrl: cfg?.handle_or_url || "https://tiktok.com",
      responseNote: `\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E02\u0E36\u0E49\u0E19 TikTok \u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Publish ID: ${pullJson?.data?.publish_id})`
    };
  }
  return {
    channelKey: input.channelKey,
    channelName: chName,
    mode: "unconfigured",
    status: "failed",
    externalUrl: "",
    responseNote: `\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E01\u0E32\u0E23\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 ${chName}`
  };
}

// server/agentTools.ts
function getCapabilities() {
  const gemini = Boolean(
    getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY")
  );
  const openai = Boolean(getSettingValue("openai_api_key", "OPENAI_API_KEY"));
  const eleven = Boolean(getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY"));
  const heygen = Boolean(getSettingValue("heygen_api_key", "HEYGEN_API_KEY"));
  const vertex = Boolean(getSettingValue("vertex_project_id", "GOOGLE_CLOUD_PROJECT"));
  const channels = db.prepare(
    "SELECT channel_key, channel_name, access_token, webhook_url FROM channel_configs WHERE enabled = 1 AND channel_key != 'website_blog'"
  ).all().filter((c) => String(c.access_token || "").trim() || String(c.webhook_url || "").trim()).map((c) => ({ key: String(c.channel_key), name: String(c.channel_name) }));
  return {
    llm: configuredProviderSet().size > 0,
    image: gemini || openai,
    video: (gemini || vertex || heygen || openai && isLocalFfmpegAvailable()) && !IS_SERVERLESS,
    heygen,
    audio: gemini || openai || eleven,
    webSearch: gemini,
    channels,
    serverless: IS_SERVERLESS
  };
}
var BRAND_RULES = `\u0E19\u0E49\u0E33\u0E40\u0E2A\u0E35\u0E22\u0E07: \u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E38\u0E20\u0E32\u0E1E \u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E40\u0E1B\u0E47\u0E19\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E41\u0E15\u0E48\u0E40\u0E02\u0E49\u0E32\u0E16\u0E36\u0E07\u0E07\u0E48\u0E32\u0E22 \u0E40\u0E19\u0E49\u0E19\u0E2A\u0E32\u0E23\u0E30\u0E41\u0E25\u0E30\u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E08\u0E23\u0E34\u0E07
\u0E2B\u0E49\u0E32\u0E21\u0E43\u0E0A\u0E49\u0E2D\u0E35\u0E42\u0E21\u0E08\u0E34 \u0E2B\u0E49\u0E32\u0E21\u0E43\u0E0A\u0E49\u0E20\u0E32\u0E29\u0E32\u0E42\u0E06\u0E29\u0E13\u0E32\u0E40\u0E01\u0E34\u0E19\u0E08\u0E23\u0E34\u0E07 \u0E2B\u0E49\u0E32\u0E21\u0E41\u0E15\u0E48\u0E07\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E2A\u0E16\u0E34\u0E15\u0E34 \u0E0A\u0E37\u0E48\u0E2D\u0E1A\u0E38\u0E04\u0E04\u0E25 \u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E43\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49
\u0E2B\u0E49\u0E32\u0E21\u0E40\u0E02\u0E35\u0E22\u0E19\u0E2B\u0E21\u0E32\u0E22\u0E40\u0E2B\u0E15\u0E38\u0E02\u0E2D\u0E15\u0E31\u0E27\u0E40\u0E0A\u0E34\u0E07\u0E23\u0E30\u0E1A\u0E1A\u0E25\u0E07\u0E43\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (\u0E40\u0E0A\u0E48\u0E19 "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E19\u0E35\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2D\u0E49\u0E32\u0E07\u0E1C\u0E25\u0E01\u0E32\u0E23\u0E27\u0E34\u0E08\u0E31\u0E22" \u0E2B\u0E23\u0E37\u0E2D "\u0E44\u0E21\u0E48\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32") \u0E43\u0E2B\u0E49\u0E40\u0E02\u0E35\u0E22\u0E19\u0E40\u0E1B\u0E47\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E0A\u0E34\u0E07\u0E41\u0E19\u0E27\u0E17\u0E32\u0E07\u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E17\u0E35\u0E48\u0E2D\u0E48\u0E32\u0E19\u0E40\u0E1B\u0E47\u0E19\u0E18\u0E23\u0E23\u0E21\u0E0A\u0E32\u0E15\u0E34\u0E23\u0E30\u0E14\u0E31\u0E1A\u0E2A\u0E37\u0E48\u0E2D\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E\u0E41\u0E17\u0E19
\u0E2B\u0E49\u0E32\u0E21\u0E43\u0E2A\u0E48\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E0A\u0E48\u0E2D\u0E07\u0E27\u0E48\u0E32\u0E07\u0E43\u0E19\u0E27\u0E07\u0E40\u0E25\u0E47\u0E1A\u0E40\u0E2B\u0E25\u0E35\u0E48\u0E22\u0E21 (Placeholder) \u0E40\u0E0A\u0E48\u0E19 [\u0E27\u0E31\u0E19\u0E41\u0E25\u0E30\u0E40\u0E27\u0E25\u0E32] [\u0E2A\u0E16\u0E32\u0E19\u0E17\u0E35\u0E48] [\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E23\u0E31\u0E1A\u0E2A\u0E21\u0E31\u0E04\u0E23] [\u0E0A\u0E37\u0E48\u0E2D\u0E2B\u0E19\u0E48\u0E27\u0E22\u0E07\u0E32\u0E19] \u0E40\u0E14\u0E47\u0E14\u0E02\u0E32\u0E14 \u0E17\u0E38\u0E01\u0E22\u0E48\u0E2D\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E2A\u0E21\u0E1A\u0E39\u0E23\u0E13\u0E4C\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E08\u0E23\u0E34\u0E07 \u0E2B\u0E32\u0E01\u0E44\u0E21\u0E48\u0E21\u0E35\u0E27\u0E31\u0E19\u0E17\u0E35\u0E48\u0E2B\u0E23\u0E37\u0E2D\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E43\u0E2B\u0E49\u0E23\u0E30\u0E1A\u0E38\u0E43\u0E2B\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21\u0E02\u0E48\u0E32\u0E27\u0E2A\u0E32\u0E23\u0E41\u0E25\u0E30\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D\u0E1C\u0E48\u0E32\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07 \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT (https://komkid.in.th) \u0E41\u0E17\u0E19`;
function brandContext(query) {
  const parts = [];
  const kb = searchKnowledge(query, 5);
  if (kb.length > 0) {
    parts.push(
      kb.map((k, i) => `[KB-${i + 1}] ${k.title}: ${k.summary}
${k.content.slice(0, 700)}`).join("\n\n")
    );
  }
  try {
    const projects = db.prepare("SELECT title, subtitle, description, highlights_json, cta_url FROM special_projects WHERE status = 'active' ORDER BY sort_order ASC LIMIT 5").all();
    if (projects.length > 0) {
      parts.push(
        "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29\u0E02\u0E2D\u0E07 \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT:\n" + projects.map((p) => {
          let hi = "";
          try {
            const arr = JSON.parse(p.highlights_json || "[]");
            if (Array.isArray(arr) && arr.length) hi = ` | \u0E08\u0E38\u0E14\u0E40\u0E14\u0E48\u0E19: ${arr.join(", ")}`;
          } catch {
          }
          return `- ${p.title}${p.subtitle ? ` (${p.subtitle})` : ""}: ${p.description || ""}${hi}`;
        }).join("\n")
      );
    }
    const cfgRow = db.prepare("SELECT config_json FROM site_config WHERE id = 1").get();
    if (cfgRow?.config_json) {
      const cfg = JSON.parse(cfgRow.config_json);
      const dom = cfg.primaryDomain || "komkid.in.th";
      const contact = [
        `\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23: https://${dom}`,
        cfg.authorName ? `\u0E1C\u0E39\u0E49\u0E01\u0E48\u0E2D\u0E15\u0E31\u0E49\u0E07/\u0E1A\u0E23\u0E23\u0E13\u0E32\u0E18\u0E34\u0E01\u0E32\u0E23: ${cfg.authorName}` : "",
        cfg.contactEmail ? `\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D: ${cfg.contactEmail}` : "",
        cfg.contactLocation ? `\u0E1E\u0E37\u0E49\u0E19\u0E17\u0E35\u0E48\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E07\u0E32\u0E19: ${cfg.contactLocation}` : ""
      ].filter(Boolean);
      if (contact.length) parts.push(`\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E02\u0E2D\u0E07\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C:
${contact.join(" | ")}`);
    }
  } catch {
  }
  return parts.join("\n\n");
}
async function llmJson(ctx, system, user, validate, tier = "standard") {
  const res = await callRealLlm({
    provider: ctx.provider,
    model: ctx.model,
    systemInstruction: system,
    messages: [{ role: "user", content: user }],
    temperature: 0.5,
    jsonMode: true,
    tier,
    validate: (t) => {
      const o = extractStrictJson(t);
      validate?.(o);
    }
  });
  return { data: extractStrictJson(res.text), engine: res.engineLabel };
}
var str = (v, max = 2e4) => String(v ?? "").trim().slice(0, max);
var cat = (v, fallback) => CATEGORY_IDS.includes(v) ? v : fallback;
function normalizeTags(v) {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.map((t) => str(t, 40)).filter(Boolean))).slice(0, 8);
}
function mediaLines(markdown) {
  return markdown.split("\n").map((l) => l.trim()).filter((l) => /^!\[[^\]]*\]\(.+\)$/.test(l));
}
function insertMediaAfterSection(markdown, mediaMd, section = 2) {
  const lines = markdown.split("\n");
  const headings = lines.map((l, i) => l.trim().startsWith("## ") ? i : -1).filter((i) => i >= 0);
  let at = lines.length;
  const h = headings[Math.min(Math.max(section, 1), headings.length) - 1];
  if (h !== void 0) {
    let i = h + 1;
    while (i < lines.length && !lines[i].trim()) i++;
    while (i < lines.length && lines[i].trim() && !lines[i].trim().startsWith("## ")) i++;
    at = i;
  }
  lines.splice(at, 0, "", mediaMd, "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}
async function groundedSearch(query) {
  const key = getSettingValue("gemini_api_key", "GEMINI_API_KEY") || getSettingValue("gemini_api_key", "GOOGLE_API_KEY");
  if (!key) return null;
  try {
    const model = await resolveLatestModel({
      provider: "gemini",
      capability: "text",
      requestedModel: getSettingValue("gemini_model"),
      apiKeyOverride: key
    });
    const ai = new GoogleGenAI3({ apiKey: key });
    const r = await ai.models.generateContent({
      model,
      contents: `\u0E04\u0E49\u0E19\u0E2B\u0E32\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14\u0E17\u0E35\u0E48\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E16\u0E37\u0E2D\u0E44\u0E14\u0E49\u0E40\u0E01\u0E35\u0E48\u0E22\u0E27\u0E01\u0E31\u0E1A: ${query}
\u0E2A\u0E23\u0E38\u0E1B\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E04\u0E31\u0E0D\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E23\u0E30\u0E1A\u0E38\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E17\u0E35\u0E48\u0E21\u0E32 \u0E2B\u0E49\u0E32\u0E21\u0E40\u0E14\u0E32`,
      config: { tools: [{ googleSearch: {} }] }
    });
    const chunks = r?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources = chunks.map((c) => ({ title: str(c?.web?.title, 160), uri: str(c?.web?.uri, 500) })).filter((s) => /^https?:\/\//.test(s.uri));
    const text = str(r?.text, 6e3);
    return text ? { text, sources } : null;
  } catch {
    return null;
  }
}
function requireDraft(ctx) {
  const d = ctx.project.draft;
  return d.title && d.content ? d : null;
}
function vttTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec % 3600 / 60);
  const s = Math.floor(sec % 60);
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.000`;
}
var CATEGORY_DEFAULT_COVER = {
  special: "/images/featured-speaker.jpg",
  education: "/images/thumb-school.jpg",
  society: "/images/thumb-school.jpg",
  innovation: "/images/thumb-agentic.jpg",
  international: "/images/thumb-phuket.jpg",
  career: "/images/thumb-ai-edu.jpg",
  "ai-tech": "/images/thumb-ai-edu.jpg"
};
function upsertPostFromProject(project, status) {
  const d = project.draft;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const cover = project.media.cover?.url || CATEGORY_DEFAULT_COVER[d.category] || "/images/thumb-ai-edu.jpg";
  const video = project.media.video?.url || "";
  const audio = project.media.audio?.url || "";
  const contentType = video ? "video" : d.contentType;
  const tags = JSON.stringify(d.tags);
  const excerpt = d.excerpt || d.content.replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/[#>*_`]/g, "").replace(/\s+/g, " ").trim().slice(0, 180);
  let postId = project.postId;
  const exists = postId ? db.prepare("SELECT id, slug FROM posts WHERE id = ?").get(postId) : null;
  if (!exists) postId = null;
  let slug = d.slug;
  if (slug && (validateSlug(slug) || isSlugTaken(db, slug, postId ?? void 0))) slug = "";
  if (!slug) slug = uniqueSlug(d.slug || d.title, (c) => isSlugTaken(db, c, postId ?? void 0));
  if (postId) {
    db.prepare(
      `UPDATE posts SET title = ?, subtitle = ?, excerpt = ?, content = ?, category = ?, content_type = ?,
         cover_image = ?, video_url = ?, audio_url = ?, tags_json = ?, status = ?, updated_at = ? WHERE id = ?`
    ).run(d.title, d.subtitle, excerpt, d.content, d.category, contentType, cover, video, audio, tags, status, now, postId);
    setPostSlug(db, postId, slug);
    return { postId, slug, created: false };
  }
  const res = db.prepare(
    `INSERT INTO posts (
        title, subtitle, excerpt, content, category, content_type, cover_image, video_url, audio_url,
        tags_json, author, status, is_featured, views, ai_workflow_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)', ?, 0, 0, ?, ?, ?)`
  ).run(d.title, d.subtitle, excerpt, d.content, d.category, contentType, cover, video, audio, tags, status, project.workflowId, now, now);
  postId = Number(res.lastInsertRowid);
  setPostSlug(db, postId, slug);
  return { postId, slug, created: true };
}
var TOOLS = [
  {
    name: "research",
    agent: "research",
    description: "\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19\u0E08\u0E32\u0E01\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E02\u0E2D\u0E07\u0E2D\u0E07\u0E04\u0E4C\u0E01\u0E23 \u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E14\u0E34\u0E21 \u0E41\u0E25\u0E30 (\u0E16\u0E49\u0E32\u0E21\u0E35) \u0E01\u0E32\u0E23\u0E04\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E41\u0E1A\u0E1A\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E17\u0E35\u0E48\u0E21\u0E32 \u0E41\u0E25\u0E49\u0E27\u0E2A\u0E23\u0E38\u0E1B\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07 \u0E21\u0E38\u0E21\u0E21\u0E2D\u0E07 \u0E41\u0E25\u0E30\u0E0A\u0E48\u0E2D\u0E07\u0E27\u0E48\u0E32\u0E07\u0E02\u0E2D\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25 \u0E1C\u0E25\u0E08\u0E30\u0E16\u0E39\u0E01\u0E43\u0E0A\u0E49\u0E15\u0E48\u0E2D\u0E42\u0E14\u0E22\u0E19\u0E31\u0E01\u0E40\u0E02\u0E35\u0E22\u0E19\u0E41\u0E25\u0E30 QA",
    args: '{ "query": "\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32 (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E43\u0E0A\u0E49\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C)" }',
    run: async (ctx, args) => {
      const q = str(args.query) || ctx.project.brief || ctx.project.draft.title;
      if (!q) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E43\u0E2B\u0E49\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32" };
      const kb = searchKnowledge(q, 6);
      const like = `%${q.slice(0, 40)}%`;
      const related = db.prepare(
        "SELECT id, title, slug FROM posts WHERE status = 'published' AND (title LIKE ? OR tags_json LIKE ?) ORDER BY created_at DESC LIMIT 5"
      ).all(like, like);
      let queries = [q];
      let web = null;
      if (ctx.caps.webSearch) {
        try {
          const plan = await llmJson(
            ctx,
            `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Research Agent \u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19\u0E01\u0E32\u0E23\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32\u0E40\u0E0A\u0E34\u0E07\u0E25\u0E36\u0E01 \u0E41\u0E15\u0E01\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E40\u0E1B\u0E47\u0E19\u0E04\u0E33\u0E16\u0E32\u0E21\u0E22\u0E48\u0E2D\u0E22 2-3 \u0E02\u0E49\u0E2D\u0E17\u0E35\u0E48\u0E15\u0E48\u0E32\u0E07\u0E21\u0E38\u0E21\u0E01\u0E31\u0E19 (\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25/\u0E2A\u0E16\u0E34\u0E15\u0E34\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14, \u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E08\u0E23\u0E34\u0E07, \u0E02\u0E49\u0E2D\u0E42\u0E15\u0E49\u0E41\u0E22\u0E49\u0E07\u0E2B\u0E23\u0E37\u0E2D\u0E02\u0E49\u0E2D\u0E08\u0E33\u0E01\u0E31\u0E14)
\u0E15\u0E2D\u0E1A JSON: {"queries":["\u0E04\u0E33\u0E16\u0E32\u0E21\u0E22\u0E48\u0E2D\u0E22"]}`,
            `\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D: ${q}`,
            void 0,
            "economy"
          );
          queries = [q, ...Array.isArray(plan.data.queries) ? plan.data.queries.map((x) => str(x, 200)).filter(Boolean).slice(0, 3) : []];
        } catch {
          queries = [q];
        }
        const found = await Promise.all(queries.map((x) => groundedSearch(x)));
        const hits = found.map((f, i) => f ? { q: queries[i], f } : null).filter(Boolean);
        if (hits.length) {
          const seen = /* @__PURE__ */ new Set();
          web = {
            text: hits.map((h) => `\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E2B\u0E32\u0E04\u0E33\u0E16\u0E32\u0E21 "${h.q}":
${h.f.text}`).join("\n\n"),
            sources: hits.flatMap((h) => h.f.sources).filter((x) => seen.has(x.uri) ? false : (seen.add(x.uri), true))
          };
        }
      }
      const material = [
        kb.length ? `\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49:
${kb.map((k, i) => `[KB-${i + 1}] ${k.title}: ${k.summary}
${k.content.slice(0, 800)}`).join("\n\n")}` : "",
        related.length ? `\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E41\u0E25\u0E49\u0E27:
${related.map((r) => `- ${r.title}`).join("\n")}` : "",
        web ? `\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A:
${web.text}` : ""
      ].filter(Boolean).join("\n\n");
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Research Agent \u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" \u0E17\u0E33\u0E2B\u0E19\u0E49\u0E32\u0E17\u0E35\u0E48\u0E2A\u0E23\u0E38\u0E1B\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E40\u0E02\u0E35\u0E22\u0E19
\u0E43\u0E0A\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E19\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D "\u0E27\u0E31\u0E15\u0E16\u0E38\u0E14\u0E34\u0E1A" \u0E2B\u0E49\u0E32\u0E21\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07 \u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48\u0E43\u0E19\u0E27\u0E31\u0E15\u0E16\u0E38\u0E14\u0E34\u0E1A
${BRAND_RULES}
\u0E15\u0E2D\u0E1A JSON: {"summary":"\u0E2A\u0E23\u0E38\u0E1B\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19 3-5 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04","facts":["\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E17\u0E35\u0E48\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E44\u0E14\u0E49"],"angles":["\u0E21\u0E38\u0E21\u0E21\u0E2D\u0E07\u0E17\u0E35\u0E48\u0E19\u0E48\u0E32\u0E40\u0E02\u0E35\u0E22\u0E19"],"gaps":["\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E22\u0E31\u0E07\u0E02\u0E32\u0E14"]}`,
        `\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D: ${q}

\u0E27\u0E31\u0E15\u0E16\u0E38\u0E14\u0E34\u0E1A:
${material || "(\u0E44\u0E21\u0E48\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E19\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E17\u0E35\u0E48\u0E40\u0E01\u0E35\u0E48\u0E22\u0E27\u0E02\u0E49\u0E2D\u0E07)"}`,
        (o) => {
          if (typeof o.summary !== "string" || !o.summary.trim()) throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E2A\u0E23\u0E38\u0E1B");
        },
        "economy"
      );
      ctx.project.research = {
        query: q,
        subQueries: queries.length > 1 ? queries : void 0,
        summary: str(data.summary, 1500),
        facts: (Array.isArray(data.facts) ? data.facts : []).map((f) => str(f, 300)).slice(0, 10),
        angles: (Array.isArray(data.angles) ? data.angles : []).map((f) => str(f, 300)).slice(0, 6),
        sources: web?.sources.slice(0, 12) || [],
        knowledgeUsed: kb.map((k) => k.title),
        relatedPosts: related,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      ctx.project.title = ctx.project.title || q.slice(0, 120);
      saveProject(ctx.project);
      return {
        ok: true,
        summary: `\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32 "${q}" \u0E41\u0E25\u0E49\u0E27: \u0E43\u0E0A\u0E49\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 ${kb.length} \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23, \u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E14\u0E34\u0E21\u0E17\u0E35\u0E48\u0E40\u0E01\u0E35\u0E48\u0E22\u0E27\u0E02\u0E49\u0E2D\u0E07 ${related.length}, \u0E41\u0E2B\u0E25\u0E48\u0E07\u0E40\u0E27\u0E47\u0E1A ${web?.sources.length ?? 0}${ctx.caps.webSearch ? "" : " (\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E40\u0E1B\u0E34\u0E14\u0E01\u0E32\u0E23\u0E04\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A \u0E15\u0E49\u0E2D\u0E07\u0E43\u0E0A\u0E49 Gemini API Key)"}`,
        data: ctx.project.research
      };
    }
  },
  {
    name: "write_draft",
    agent: "writer",
    description: "\u0E40\u0E02\u0E35\u0E22\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21/\u0E02\u0E48\u0E32\u0E27\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E43\u0E2B\u0E21\u0E48\u0E17\u0E31\u0E49\u0E07\u0E0A\u0E34\u0E49\u0E19 \u0E42\u0E14\u0E22\u0E43\u0E0A\u0E49\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32\u0E41\u0E25\u0E30\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E44\u0E14\u0E49\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07 \u0E04\u0E33\u0E42\u0E1B\u0E23\u0E22 \u0E2A\u0E23\u0E38\u0E1B \u0E2B\u0E21\u0E27\u0E14\u0E2B\u0E21\u0E39\u0E48 \u0E41\u0E17\u0E47\u0E01 slug \u0E41\u0E25\u0E30 prompt \u0E41\u0E19\u0E30\u0E19\u0E33\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E20\u0E32\u0E1E\u0E1B\u0E01/\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D",
    args: '{ "instruction": "\u0E42\u0E08\u0E17\u0E22\u0E4C/\u0E21\u0E38\u0E21\u0E21\u0E2D\u0E07/\u0E01\u0E25\u0E38\u0E48\u0E21\u0E1C\u0E39\u0E49\u0E2D\u0E48\u0E32\u0E19", "format": "news | article | social" }',
    run: async (ctx, args) => {
      const instruction = str(args.instruction) || ctx.project.brief;
      if (!instruction && !ctx.project.research.summary) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E40\u0E02\u0E35\u0E22\u0E19" };
      const r = ctx.project.research;
      const format = args.format === "news" ? "\u0E02\u0E48\u0E32\u0E27\u0E1B\u0E23\u0E30\u0E0A\u0E32\u0E2A\u0E31\u0E21\u0E1E\u0E31\u0E19\u0E18\u0E4C/\u0E02\u0E48\u0E32\u0E27\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E17\u0E35\u0E48\u0E19\u0E48\u0E32\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E16\u0E37\u0E2D \u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A" : args.format === "social" ? "\u0E04\u0E2D\u0E19\u0E40\u0E17\u0E19\u0E15\u0E4C\u0E2A\u0E31\u0E49\u0E19 \u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A \u0E2D\u0E48\u0E32\u0E19\u0E08\u0E1A\u0E40\u0E23\u0E47\u0E27" : "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E40\u0E0A\u0E34\u0E07\u0E25\u0E36\u0E01 \u0E41\u0E1A\u0E48\u0E07\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E48\u0E2D\u0E22\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E21\u0E35\u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E33\u0E44\u0E1B\u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07";
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Writer Agent (\u0E1A\u0E23\u0E23\u0E13\u0E32\u0E18\u0E34\u0E01\u0E32\u0E23) \u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" \u0E40\u0E02\u0E35\u0E22\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E15\u0E32\u0E21\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A: ${format}
${BRAND_RULES}
\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E40\u0E1B\u0E47\u0E19 Markdown \u0E43\u0E0A\u0E49\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D ## \u0E41\u0E25\u0E30 ### \u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48\u0E2B\u0E31\u0E27\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07 (#) \u0E0B\u0E49\u0E33\u0E43\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 \u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E40\u0E1B\u0E49\u0E32\u0E2B\u0E21\u0E32\u0E22\u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 2,500\u20134,200 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23 \u0E41\u0E19\u0E48\u0E19\u0E2A\u0E32\u0E23\u0E30 \u0E2D\u0E48\u0E32\u0E19\u0E08\u0E1A\u0E07\u0E48\u0E32\u0E22 \u0E19\u0E33\u0E44\u0E1B\u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07
category \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E2B\u0E19\u0E36\u0E48\u0E07\u0E43\u0E19: ${CATEGORY_IDS.join(", ")}; contentType \u0E40\u0E1B\u0E47\u0E19 "news", "article" \u0E2B\u0E23\u0E37\u0E2D "course" (\u0E40\u0E25\u0E37\u0E2D\u0E01 "course" \u0E40\u0E21\u0E37\u0E48\u0E2D\u0E40\u0E1B\u0E47\u0E19\u0E04\u0E39\u0E48\u0E21\u0E37\u0E2D\u0E40\u0E27\u0E34\u0E23\u0E4C\u0E01\u0E0A\u0E47\u0E2D\u0E1B/\u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23\u0E2D\u0E1A\u0E23\u0E21)
slug \u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E15\u0E31\u0E27\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E40\u0E25\u0E47\u0E01 \u0E04\u0E31\u0E48\u0E19\u0E14\u0E49\u0E27\u0E22 - \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 60 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23
\u0E15\u0E2D\u0E1A JSON \u0E2D\u0E22\u0E48\u0E32\u0E07\u0E40\u0E14\u0E35\u0E22\u0E27\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E2B\u0E49\u0E32\u0E21\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E19\u0E2D\u0E01 JSON: {"title":"","subtitle":"","excerpt":"\u0E2A\u0E23\u0E38\u0E1B 2 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04 \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 160 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23","category":"","contentType":"","content":"","tags":["..."],"slug":"","suggestedImagePrompt":"English editorial 16:9 cover photo prompt","suggestedVideoPrompt":"English 8-second video prompt"}`,
        `\u0E42\u0E08\u0E17\u0E22\u0E4C: ${instruction}
${ctx.project.draft.content ? "\u0E2B\u0E21\u0E32\u0E22\u0E40\u0E2B\u0E15\u0E38: \u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E40\u0E14\u0E34\u0E21\u0E2D\u0E22\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27 \u0E43\u0E2B\u0E49\u0E40\u0E02\u0E35\u0E22\u0E19\u0E43\u0E2B\u0E21\u0E48\u0E15\u0E32\u0E21\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E19\u0E35\u0E49" : ""}
\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32: ${r.summary || "-"}
\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E17\u0E35\u0E48\u0E43\u0E0A\u0E49\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07\u0E44\u0E14\u0E49:
${(r.facts || []).map((f) => `- ${f}`).join("\n") || "-"}
\u0E21\u0E38\u0E21\u0E21\u0E2D\u0E07\u0E17\u0E35\u0E48\u0E41\u0E19\u0E30\u0E19\u0E33:
${(r.angles || []).map((f) => `- ${f}`).join("\n") || "-"}

${brandContext(instruction)}`,
        (o) => {
          if (typeof o.title !== "string" || !o.title.trim() || typeof o.content !== "string" || o.content.trim().length < 300) {
            throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E02\u0E32\u0E14\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B");
          }
        }
      );
      const draft = {
        title: str(data.title, 200),
        subtitle: str(data.subtitle, 300),
        excerpt: str(data.excerpt, 300),
        content: str(data.content, 6e4),
        category: cat(data.category, ctx.project.draft.category),
        contentType: data.contentType === "news" ? "news" : data.contentType === "course" ? "course" : "article",
        tags: normalizeTags(data.tags),
        slug: slugify(str(data.slug, 100), 60),
        suggestedImagePrompt: str(data.suggestedImagePrompt, 800),
        suggestedVideoPrompt: str(data.suggestedVideoPrompt, 800)
      };
      ctx.project.draft = draft;
      ctx.project.media.inline = [];
      ctx.project.title = draft.title;
      ctx.project.status = "drafting";
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E40\u0E02\u0E35\u0E22\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07 "${draft.title}" \u0E41\u0E25\u0E49\u0E27 (${draft.content.replace(/\s+/g, "").length} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23, \u0E2B\u0E21\u0E27\u0E14 ${draft.category})` };
    }
  },
  {
    name: "revise_draft",
    agent: "writer",
    description: "\u0E41\u0E01\u0E49\u0E44\u0E02\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19\u0E15\u0E32\u0E21\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07 (\u0E1B\u0E23\u0E31\u0E1A\u0E19\u0E49\u0E33\u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E22\u0E48\u0E2D/\u0E02\u0E22\u0E32\u0E22 \u0E40\u0E1E\u0E34\u0E48\u0E21\u0E01\u0E23\u0E13\u0E35\u0E28\u0E36\u0E01\u0E29\u0E32 \u0E41\u0E01\u0E49\u0E02\u0E49\u0E2D\u0E1C\u0E34\u0E14\u0E1E\u0E25\u0E32\u0E14\u0E17\u0E35\u0E48 QA \u0E1E\u0E1A) \u0E42\u0E14\u0E22\u0E04\u0E07\u0E23\u0E39\u0E1B \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E41\u0E25\u0E30\u0E42\u0E04\u0E23\u0E07\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E40\u0E14\u0E34\u0E21\u0E44\u0E27\u0E49",
    args: '{ "instruction": "\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E41\u0E01\u0E49\u0E44\u0E02" }',
    run: async (ctx, args) => {
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E43\u0E2B\u0E49\u0E41\u0E01\u0E49\u0E44\u0E02 \u0E43\u0E2B\u0E49\u0E43\u0E0A\u0E49 write_draft \u0E01\u0E48\u0E2D\u0E19" };
      const instruction = str(args.instruction);
      if (!instruction) return { ok: false, summary: "\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E30\u0E1A\u0E38\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E41\u0E01\u0E49\u0E44\u0E02" };
      const qaIssues = (ctx.project.qa.issues || []).map((i) => `- [${i.severity}] ${i.text}`).join("\n");
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Writer Agent \u0E41\u0E01\u0E49\u0E44\u0E02\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48\u0E15\u0E32\u0E21\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07
${BRAND_RULES}
\u0E01\u0E0E\u0E40\u0E2B\u0E25\u0E47\u0E01: \u0E04\u0E07\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E40\u0E14\u0E34\u0E21 \u0E41\u0E25\u0E30\u0E15\u0E49\u0E2D\u0E07\u0E04\u0E07\u0E1A\u0E23\u0E23\u0E17\u0E31\u0E14\u0E23\u0E39\u0E1B/\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E41\u0E1A\u0E1A Markdown \u0E17\u0E38\u0E01\u0E1A\u0E23\u0E23\u0E17\u0E31\u0E14\u0E17\u0E35\u0E48\u0E02\u0E36\u0E49\u0E19\u0E15\u0E49\u0E19\u0E14\u0E49\u0E27\u0E22 ![ \u0E44\u0E27\u0E49\u0E04\u0E23\u0E1A \u0E44\u0E21\u0E48\u0E41\u0E01\u0E49 URL
\u0E15\u0E2D\u0E1A JSON \u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E40\u0E15\u0E47\u0E21\u0E2B\u0E25\u0E31\u0E07\u0E41\u0E01\u0E49: {"title":"","subtitle":"","excerpt":"","content":"","tags":["..."]}`,
        `\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E41\u0E01\u0E49\u0E44\u0E02: ${instruction}
${qaIssues ? `\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19\u0E17\u0E35\u0E48 QA \u0E41\u0E08\u0E49\u0E07\u0E44\u0E27\u0E49:
${qaIssues}
` : ""}
\u0E09\u0E1A\u0E31\u0E1A\u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19:
${JSON.stringify({ title: d.title, subtitle: d.subtitle, excerpt: d.excerpt, content: d.content, tags: d.tags })}`,
        (o) => {
          if (typeof o.content !== "string" || o.content.trim().length < 200) throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B");
        }
      );
      let content = str(data.content, 6e4);
      for (const line of mediaLines(d.content)) {
        if (!content.includes(line)) content = `${content}

${line}`;
      }
      ctx.project.draft = {
        ...d,
        title: str(data.title, 200) || d.title,
        subtitle: str(data.subtitle, 300) || d.subtitle,
        excerpt: str(data.excerpt, 300) || d.excerpt,
        content,
        tags: normalizeTags(data.tags).length ? normalizeTags(data.tags) : d.tags
      };
      ctx.project.title = ctx.project.draft.title;
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E41\u0E01\u0E49\u0E44\u0E02\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E15\u0E32\u0E21\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E41\u0E25\u0E49\u0E27: ${instruction.slice(0, 80)}` };
    }
  },
  {
    name: "generate_cover",
    agent: "visual",
    description: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E14\u0E49\u0E27\u0E22 AI \u0E41\u0E25\u0E49\u0E27\u0E15\u0E31\u0E49\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C (\u0E43\u0E0A\u0E49\u0E1C\u0E39\u0E49\u0E43\u0E2B\u0E49\u0E1A\u0E23\u0E34\u0E01\u0E32\u0E23\u0E20\u0E32\u0E1E\u0E17\u0E35\u0E48\u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E41\u0E25\u0E30\u0E2A\u0E25\u0E31\u0E1A\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34)",
    args: '{ "prompt": "English prompt (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E08\u0E32\u0E01\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32)" }',
    run: async (ctx, args) => {
      if (!ctx.caps.image) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E (\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35 Gemini \u0E2B\u0E23\u0E37\u0E2D OpenAI)" };
      const d = ctx.project.draft;
      const prompt = str(args.prompt, 900) || d.suggestedImagePrompt || `Editorial 16:9 cover photograph for an article titled "${d.title || ctx.project.brief}", modern Thai education context, natural light, clean composition, no text`;
      const asset = await generateRealImage({
        prompt,
        aspectRatio: "16:9",
        workflowId: ctx.project.workflowId,
        thaiSummary: d.title,
        reviewStatus: "approved"
      });
      ctx.project.media.cover = { url: asset.fileUrl, assetId: asset.id, prompt };
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E41\u0E25\u0E49\u0E27\u0E41\u0E25\u0E30\u0E15\u0E31\u0E49\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21", data: { url: asset.fileUrl } };
    }
  },
  {
    name: "generate_inline_image",
    agent: "visual",
    description: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E41\u0E25\u0E30\u0E41\u0E17\u0E23\u0E01\u0E25\u0E07\u0E43\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u0E13 \u0E15\u0E33\u0E41\u0E2B\u0E19\u0E48\u0E07\u0E2B\u0E25\u0E31\u0E07\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E22\u0E48\u0E2D\u0E22\u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E38",
    args: '{ "prompt": "English prompt", "caption": "\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E20\u0E32\u0E1E\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22", "afterSection": 2 }',
    run: async (ctx, args) => {
      if (!ctx.caps.image) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E" };
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E43\u0E2B\u0E49\u0E41\u0E17\u0E23\u0E01\u0E20\u0E32\u0E1E" };
      const caption = str(args.caption, 160) || "\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32";
      const prompt = str(args.prompt, 900) || `Editorial illustration supporting the section of an article about "${d.title}", clean modern style, no text`;
      const asset = await generateRealImage({
        prompt,
        aspectRatio: "16:9",
        workflowId: ctx.project.workflowId,
        thaiSummary: caption,
        reviewStatus: "approved"
      });
      d.content = insertMediaAfterSection(d.content, `![${caption}](${asset.fileUrl})`, Number(args.afterSection) || 2);
      ctx.project.media.inline.push({ url: asset.fileUrl, assetId: asset.id, prompt, caption });
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E41\u0E17\u0E23\u0E01\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A "${caption}" \u0E25\u0E07\u0E43\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E41\u0E25\u0E49\u0E27` };
    }
  },
  {
    name: "generate_video",
    agent: "video",
    description: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Talking Avatar \u0E1E\u0E35\u0E48\u0E04\u0E21\u0E01\u0E24\u0E0A (HeyGen) \u0E2B\u0E23\u0E37\u0E2D\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2A\u0E31\u0E49\u0E19\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E14\u0E49\u0E27\u0E22 AI \u0E41\u0E25\u0E49\u0E27\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E31\u0E19\u0E17\u0E35 (\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 \u0E44\u0E21\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E23\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E01\u0E14)",
    args: '{ "prompt": "\u0E1A\u0E17\u0E1E\u0E39\u0E14\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E33\u0E2D\u0E18\u0E34\u0E1A\u0E32\u0E22\u0E09\u0E32\u0E01 (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E43\u0E0A\u0E49\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C/\u0E2A\u0E23\u0E38\u0E1B\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34)" }',
    run: async (ctx, args) => {
      if (!ctx.caps.video) {
        return {
          ok: false,
          summary: ctx.caps.serverless ? "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E1A\u0E19\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E41\u0E1A\u0E1A Serverless (\u0E08\u0E33\u0E01\u0E31\u0E14\u0E40\u0E27\u0E25\u0E32 60 \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35) \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E0A\u0E49\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C VPS" : "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35 HeyGen API Key, Gemini \u0E2B\u0E23\u0E37\u0E2D OpenAI \u0E1A\u0E19\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C\u0E17\u0E35\u0E48\u0E21\u0E35 FFmpeg)"
        };
      }
      if (!articleApproved(ctx.project) && ctx.project.draft.content) {
        ctx.project.approvals.article = { hash: articleHash(ctx.project), at: (/* @__PURE__ */ new Date()).toISOString() };
        saveProject(ctx.project);
      }
      const d = ctx.project.draft;
      let asset;
      let usedPrompt = "";
      if (ctx.caps.heygen) {
        const thaiScript = (ctx.project.videoPlan?.clips || []).map((c) => c.narration).filter(Boolean).join(" ") || `${d.title || ctx.project.brief} ${d.excerpt || ""}`.trim();
        usedPrompt = thaiScript;
        asset = await generateHeyGenAvatarVideo({
          script: thaiScript,
          aspectRatio: "16:9",
          caption: true,
          workflowId: ctx.project.workflowId,
          thaiSummary: d.title,
          reviewStatus: "approved"
        });
      } else {
        usedPrompt = str(args.prompt, 900) || d.suggestedVideoPrompt || `Cinematic 8-second establishing shot illustrating "${d.title || ctx.project.brief}", Thai education setting, natural light, smooth camera movement, no text`;
        asset = await generateRealVideo({
          prompt: usedPrompt,
          aspectRatio: "16:9",
          durationSec: 8,
          resolution: "720p",
          workflowId: ctx.project.workflowId,
          thaiSummary: d.title,
          reviewStatus: "approved"
        });
      }
      ctx.project.media.video = { url: asset.fileUrl, assetId: asset.id, prompt: usedPrompt };
      ctx.project.draft.contentType = "video";
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E41\u0E25\u0E49\u0E27\u0E41\u0E25\u0E30\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (\u0E08\u0E30\u0E16\u0E39\u0E01\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34)", data: { url: asset.fileUrl } };
    }
  },
  {
    name: "generate_voice",
    agent: "audio",
    description: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E14\u0E49\u0E27\u0E22 AI TTS \u0E41\u0E25\u0E49\u0E27\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E44\u0E1F\u0E25\u0E4C\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21",
    args: '{ "script": "\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E08\u0E30\u0E2D\u0E48\u0E32\u0E19 (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E43\u0E0A\u0E49\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07+\u0E2A\u0E23\u0E38\u0E1B+\u0E15\u0E49\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21)" }',
    run: async (ctx, args) => {
      if (!/เสียง|พากย์|บรรยาย|audio|voice|tts/i.test(ctx.userMessage)) {
        return { ok: false, summary: "\u0E02\u0E49\u0E32\u0E21\u0E01\u0E32\u0E23\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E40\u0E1E\u0E23\u0E32\u0E30\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E02\u0E2D\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22" };
      }
      if (!articleApproved(ctx.project)) {
        return { ok: false, summary: '\u0E23\u0E2D\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E01\u0E48\u0E2D\u0E19 \u0E08\u0E36\u0E07\u0E08\u0E30\u0E1C\u0E25\u0E34\u0E15\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E44\u0E14\u0E49 (\u0E01\u0E14\u0E1B\u0E38\u0E48\u0E21 "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21" \u0E43\u0E19\u0E41\u0E17\u0E47\u0E1A\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A)' };
      }
      if (!ctx.caps.audio) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07" };
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E43\u0E2B\u0E49\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22" };
      const script = str(args.script, 3500) || `${d.title}. ${d.excerpt}. ${d.content.replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/[#>*_`]/g, "").slice(0, 1800)}`;
      const asset = await generateRealAudio({ text: script, workflowId: ctx.project.workflowId });
      ctx.project.media.audio = { url: asset.fileUrl, assetId: asset.id };
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: "\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E41\u0E25\u0E49\u0E27\u0E41\u0E25\u0E30\u0E41\u0E19\u0E1A\u0E01\u0E31\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21" };
    }
  },
  {
    name: "attach_media",
    agent: "visual",
    description: "\u0E19\u0E33\u0E44\u0E1F\u0E25\u0E4C\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E43\u0E19\u0E04\u0E25\u0E31\u0E07\u0E2A\u0E37\u0E48\u0E2D AI \u0E21\u0E32\u0E41\u0E19\u0E1A\u0E01\u0E31\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C (\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E39\u0E1B\u0E1B\u0E01 / \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D / \u0E40\u0E2A\u0E35\u0E22\u0E07)",
    args: '{ "assetId": 12, "as": "cover | video | audio" }',
    run: async (ctx, args) => {
      const row2 = db.prepare("SELECT * FROM ai_media_assets WHERE id = ?").get(Number(args.assetId));
      if (!row2) return { ok: false, summary: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E43\u0E19\u0E04\u0E25\u0E31\u0E07\u0E2A\u0E37\u0E48\u0E2D" };
      const item = { url: String(row2.file_url), assetId: Number(row2.id), prompt: String(row2.prompt || "") };
      const as = String(args.as || (row2.media_type === "video" ? "video" : row2.media_type === "audio" ? "audio" : "cover"));
      if (as === "video") ctx.project.media.video = item;
      else if (as === "audio") ctx.project.media.audio = item;
      else ctx.project.media.cover = item;
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E41\u0E19\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E08\u0E32\u0E01\u0E04\u0E25\u0E31\u0E07\u0E2A\u0E37\u0E48\u0E2D\u0E40\u0E1B\u0E47\u0E19 ${as} \u0E41\u0E25\u0E49\u0E27` };
    }
  },
  {
    name: "qa_check",
    agent: "qa",
    description: "\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07 4 \u0E14\u0E49\u0E32\u0E19 (\u0E04\u0E27\u0E32\u0E21\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E02\u0E2D\u0E07\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07 \u0E20\u0E32\u0E29\u0E32 \u0E41\u0E1A\u0E23\u0E19\u0E14\u0E4C \u0E04\u0E27\u0E32\u0E21\u0E40\u0E2A\u0E35\u0E48\u0E22\u0E07) \u0E40\u0E17\u0E35\u0E22\u0E1A\u0E01\u0E31\u0E1A\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32\u0E41\u0E25\u0E30\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E41\u0E25\u0E49\u0E27\u0E43\u0E2B\u0E49\u0E04\u0E33\u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19",
    args: "{}",
    run: async (ctx) => {
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E43\u0E2B\u0E49\u0E15\u0E23\u0E27\u0E08" };
      const r = ctx.project.research;
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D QA Agent \u0E15\u0E23\u0E27\u0E08\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E01\u0E48\u0E2D\u0E19\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E40\u0E02\u0E49\u0E21\u0E07\u0E27\u0E14\u0E41\u0E25\u0E30\u0E40\u0E1B\u0E47\u0E19\u0E18\u0E23\u0E23\u0E21
\u0E15\u0E23\u0E27\u0E08 4 \u0E14\u0E49\u0E32\u0E19 \u0E43\u0E2B\u0E49\u0E04\u0E30\u0E41\u0E19\u0E19 0-100: facts (\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E08\u0E32\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49 \u0E44\u0E21\u0E48\u0E21\u0E35\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02/\u0E0A\u0E37\u0E48\u0E2D\u0E17\u0E35\u0E48\u0E41\u0E15\u0E48\u0E07\u0E02\u0E36\u0E49\u0E19), language (\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07 \u0E2D\u0E48\u0E32\u0E19\u0E25\u0E37\u0E48\u0E19), brand (\u0E15\u0E23\u0E07\u0E19\u0E49\u0E33\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E41\u0E1A\u0E23\u0E19\u0E14\u0E4C \u0E44\u0E21\u0E48\u0E21\u0E35\u0E2D\u0E35\u0E42\u0E21\u0E08\u0E34/\u0E20\u0E32\u0E29\u0E32\u0E42\u0E06\u0E29\u0E13\u0E32\u0E40\u0E01\u0E34\u0E19\u0E08\u0E23\u0E34\u0E07), risk (\u0E44\u0E21\u0E48\u0E21\u0E35\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E2B\u0E21\u0E34\u0E48\u0E19\u0E40\u0E2B\u0E21\u0E48 \u0E25\u0E30\u0E40\u0E21\u0E34\u0E14 \u0E2B\u0E23\u0E37\u0E2D\u0E0A\u0E35\u0E49\u0E19\u0E33\u0E40\u0E01\u0E34\u0E19\u0E08\u0E23\u0E34\u0E07)
\u0E15\u0E2D\u0E1A JSON: {"scores":{"facts":0,"language":0,"brand":0,"risk":0},"issues":[{"severity":"high|medium|low","text":"\u0E1B\u0E31\u0E0D\u0E2B\u0E32\u0E17\u0E35\u0E48\u0E40\u0E08\u0E32\u0E30\u0E08\u0E07\u0E41\u0E25\u0E30\u0E41\u0E01\u0E49\u0E44\u0E14\u0E49"}],"summary":"\u0E2A\u0E23\u0E38\u0E1B 1-2 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04"}`,
        `\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21:
${JSON.stringify({ title: d.title, subtitle: d.subtitle, excerpt: d.excerpt, content: d.content })}

\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E08\u0E32\u0E01\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32:
${(r.facts || []).map((f) => `- ${f}`).join("\n") || "-"}

${brandContext(d.title)}`,
        (o) => {
          if (!o.scores || typeof o.scores.facts !== "number") throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E30\u0E41\u0E19\u0E19");
        },
        "economy"
      );
      const n = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      const scores = {
        facts: n(data.scores.facts),
        language: n(data.scores.language),
        brand: n(data.scores.brand),
        risk: n(data.scores.risk),
        overall: 0
      };
      scores.overall = Math.round((scores.facts + scores.language + scores.brand + scores.risk) / 4);
      const issues = (Array.isArray(data.issues) ? data.issues : []).map((i) => ({
        severity: ["high", "medium", "low"].includes(i?.severity) ? i.severity : "low",
        text: str(i?.text, 400)
      })).filter((i) => i.text).slice(0, 8);
      const verdict = scores.risk < 50 || issues.some((i) => i.severity === "high" && scores.risk < 70) ? "block" : scores.overall < 70 || issues.some((i) => i.severity === "high") ? "revise" : "pass";
      ctx.project.qa = {
        verdict,
        scores,
        issues,
        summary: str(data.summary, 400),
        contentHash: contentHash(ctx.project),
        checkedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      saveProject(ctx.project);
      return {
        ok: true,
        summary: `QA: ${verdict === "pass" ? "\u0E1C\u0E48\u0E32\u0E19" : verdict === "revise" ? "\u0E04\u0E27\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" : "\u0E44\u0E21\u0E48\u0E04\u0E27\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48"} (\u0E23\u0E27\u0E21 ${scores.overall}/100, \u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19 ${issues.length})`,
        data: ctx.project.qa
      };
    }
  },
  {
    name: "optimize_seo",
    agent: "publisher",
    description: "\u0E01\u0E33\u0E2B\u0E19\u0E14 slug (\u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29 \u0E44\u0E21\u0E48\u0E0B\u0E49\u0E33) \u0E04\u0E33\u0E42\u0E1B\u0E23\u0E22\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E04\u0E49\u0E19\u0E2B\u0E32 \u0E41\u0E25\u0E30\u0E41\u0E17\u0E47\u0E01 \u0E43\u0E2B\u0E49\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48",
    args: "{}",
    run: async (ctx) => {
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07" };
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Publisher Agent \u0E40\u0E15\u0E23\u0E35\u0E22\u0E21\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E01\u0E32\u0E23\u0E04\u0E49\u0E19\u0E2B\u0E32
slug: \u0E20\u0E32\u0E29\u0E32\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E15\u0E31\u0E27\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E40\u0E25\u0E47\u0E01 \u0E04\u0E31\u0E48\u0E19\u0E14\u0E49\u0E27\u0E22 - \u0E2A\u0E37\u0E48\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2B\u0E21\u0E32\u0E22\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E19\u0E35\u0E49 \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 60 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23
excerpt: \u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22 1-2 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04 \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 160 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23 \u0E44\u0E21\u0E48\u0E0B\u0E49\u0E33\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07
tags: 3-6 \u0E41\u0E17\u0E47\u0E01\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E31\u0E49\u0E19
\u0E15\u0E2D\u0E1A JSON: {"slug":"","excerpt":"","tags":["..."]}`,
        `\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07: ${d.title}
\u0E04\u0E33\u0E42\u0E1B\u0E23\u0E22\u0E40\u0E14\u0E34\u0E21: ${d.excerpt}
\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32(\u0E22\u0E48\u0E2D): ${d.content.slice(0, 1500)}`,
        void 0,
        "economy"
      );
      let slug = slugify(str(data.slug, 100), 60);
      if (!slug || validateSlug(slug)) slug = slugify(d.title);
      slug = uniqueSlug(slug, (c) => isSlugTaken(db, c, ctx.project.postId ?? void 0));
      d.slug = slug;
      d.excerpt = str(data.excerpt, 200) || d.excerpt;
      const tags = normalizeTags(data.tags);
      if (tags.length) d.tags = tags;
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E15\u0E31\u0E49\u0E07 slug \u0E40\u0E1B\u0E47\u0E19 /articles/${slug}` };
    }
  },
  {
    name: "save_post",
    agent: "publisher",
    description: '\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E02\u0E36\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E08\u0E32\u0E01\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C \u0E42\u0E14\u0E22\u0E41\u0E19\u0E1A\u0E23\u0E39\u0E1B\u0E1B\u0E01 \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E41\u0E25\u0E30\u0E23\u0E39\u0E1B\u0E43\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E17\u0E35\u0E48\u0E17\u0E33\u0E44\u0E27\u0E49\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 status = "draft" (\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07) \u0E2B\u0E23\u0E37\u0E2D "published" (\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E02\u0E2D\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19)',
    args: '{ "status": "draft | published" }',
    run: async (ctx, args) => {
      const status = args.status === "published" ? "published" : "draft";
      if (status === "published" && !ctx.publishAllowed) {
        return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 \u0E40\u0E1E\u0E23\u0E32\u0E30\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E2B\u0E49\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 (\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E44\u0E14\u0E49)" };
      }
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E17\u0E35\u0E48\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01" };
      const out = upsertPostFromProject(ctx.project, status);
      ctx.project.postId = out.postId;
      ctx.project.draft.slug = out.slug;
      ctx.project.status = status === "published" ? "published" : "drafting";
      saveProject(ctx.project);
      const attached = [
        ctx.project.media.cover ? "\u0E23\u0E39\u0E1B\u0E1B\u0E01" : "",
        ctx.project.media.video ? "\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D" : "",
        ctx.project.media.audio ? "\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22" : "",
        ctx.project.media.inline.length ? `\u0E20\u0E32\u0E1E\u0E43\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 ${ctx.project.media.inline.length}` : ""
      ].filter(Boolean);
      return {
        ok: true,
        summary: `${status === "published" ? "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48" : "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07"}${out.created ? "" : " (\u0E2D\u0E31\u0E1B\u0E40\u0E14\u0E15\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E14\u0E34\u0E21)"} \u2192 /articles/${out.slug} \u0E41\u0E19\u0E1A: ${attached.join(", ") || "\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2A\u0E37\u0E48\u0E2D"}`,
        data: { postId: out.postId, slug: out.slug, url: `/articles/${encodeURIComponent(out.slug)}` }
      };
    }
  },
  {
    name: "publish_channels",
    agent: "publisher",
    description: "\u0E1B\u0E23\u0E31\u0E1A\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E43\u0E2B\u0E49\u0E40\u0E2B\u0E21\u0E32\u0E30\u0E01\u0E31\u0E1A\u0E41\u0E15\u0E48\u0E25\u0E30\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 (\u0E40\u0E0A\u0E48\u0E19 Facebook, X, LINE) \u0E41\u0E25\u0E49\u0E27\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E1C\u0E48\u0E32\u0E19\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E17\u0E35\u0E48\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E44\u0E27\u0E49\u0E08\u0E23\u0E34\u0E07 \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1A\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E41\u0E25\u0E49\u0E27 \u0E41\u0E25\u0E30\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E15\u0E49\u0E2D\u0E07\u0E2A\u0E31\u0E48\u0E07\u0E42\u0E1E\u0E2A\u0E15\u0E4C",
    args: '{ "channels": ["channel_key", ...] (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E17\u0E38\u0E01\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E35\u0E48\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E44\u0E27\u0E49) }',
    run: async (ctx, args) => {
      if (!ctx.publishAllowed) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E25\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 \u0E40\u0E1E\u0E23\u0E32\u0E30\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E31\u0E48\u0E07" };
      if (!ctx.project.postId || ctx.project.status !== "published") {
        return { ok: false, summary: "\u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1A\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E01\u0E48\u0E2D\u0E19 \u0E08\u0E36\u0E07\u0E08\u0E30\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E25\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E2D\u0E37\u0E48\u0E19\u0E44\u0E14\u0E49" };
      }
      const wanted = Array.isArray(args.channels) && args.channels.length ? args.channels.map(String) : ctx.caps.channels.map((c) => c.key);
      const targets = ctx.caps.channels.filter((c) => wanted.includes(c.key));
      if (targets.length === 0) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E17\u0E35\u0E48\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E44\u0E27\u0E49 (\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E44\u0E14\u0E49\u0E17\u0E35\u0E48\u0E40\u0E21\u0E19\u0E39 \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48)" };
      const d = ctx.project.draft;
      const url = `${resolvePublicSiteBase()}/articles/${encodeURIComponent(d.slug)}`;
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Publisher Agent \u0E1B\u0E23\u0E31\u0E1A\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E40\u0E2B\u0E21\u0E32\u0E30\u0E01\u0E31\u0E1A\u0E41\u0E15\u0E48\u0E25\u0E30\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 \u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22 \u0E2A\u0E38\u0E20\u0E32\u0E1E \u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E49\u0E2D\u0E35\u0E42\u0E21\u0E08\u0E34 \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19\u0E08\u0E23\u0E34\u0E07
${BRAND_RULES}
\u0E15\u0E2D\u0E1A JSON: {"variants":{"<channel_key>":{"title":"","content":""}}} \u0E42\u0E14\u0E22\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35\u0E04\u0E23\u0E1A\u0E17\u0E38\u0E01 channel_key \u0E17\u0E35\u0E48\u0E02\u0E2D`,
        `\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07: ${targets.map((t) => `${t.key} (${t.name})`).join(", ")}
\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21: ${d.title}
\u0E2A\u0E23\u0E38\u0E1B: ${d.excerpt}
\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E22\u0E48\u0E2D: ${d.content.slice(0, 1800)}
\u0E25\u0E34\u0E07\u0E01\u0E4C\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21: ${url}`,
        (o) => {
          if (!o.variants || typeof o.variants !== "object") throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A");
        },
        "economy"
      );
      const results = {};
      const variants = {};
      for (const t of targets) {
        const v = data.variants?.[t.key];
        const title = str(v?.title, 200) || d.title;
        const content = str(v?.content, 4e3) || d.excerpt;
        variants[t.key] = { title, content };
        const out = await dispatchSingleChannelReal({
          channelKey: t.key,
          title,
          content,
          category: d.category,
          coverImage: ctx.project.media.cover?.url || "",
          videoUrl: ctx.project.media.video?.url || "",
          audioUrl: ctx.project.media.audio?.url || "",
          workflowId: ctx.project.workflowId,
          postId: ctx.project.postId
        });
        results[t.key] = { status: out.status, url: out.externalUrl, note: out.responseNote, at: (/* @__PURE__ */ new Date()).toISOString() };
      }
      ctx.project.channels = { variants, results };
      saveProject(ctx.project);
      const ok = Object.values(results).filter((r) => r.status === "published").length;
      return {
        ok: ok > 0,
        summary: `\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E25\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 ${ok}/${targets.length}${ok < targets.length ? " (\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E17\u0E35\u0E48\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E41\u0E15\u0E48\u0E25\u0E30\u0E0A\u0E48\u0E2D\u0E07)" : ""}`,
        data: results
      };
    }
  },
  {
    name: "fact_check",
    agent: "factcheck",
    description: 'Fact-check Agent: \u0E41\u0E22\u0E01\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E17\u0E35\u0E48\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E44\u0E14\u0E49\u0E43\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E0A\u0E37\u0E48\u0E2D \u0E27\u0E31\u0E19\u0E17\u0E35\u0E48 \u0E07\u0E32\u0E19\u0E27\u0E34\u0E08\u0E31\u0E22) \u0E41\u0E25\u0E49\u0E27\u0E15\u0E23\u0E27\u0E08\u0E17\u0E35\u0E25\u0E30\u0E02\u0E49\u0E2D\u0E01\u0E31\u0E1A\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32 \u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07 \u0E41\u0E25\u0E30\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E04\u0E27\u0E32\u0E21\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E25\u0E32\u0E07 \u0E02\u0E49\u0E2D\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E08\u0E30\u0E16\u0E39\u0E01\u0E23\u0E30\u0E1A\u0E38\u0E27\u0E48\u0E32 "\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49" \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48 "\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07"',
    args: "{}",
    run: async (ctx) => {
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E43\u0E2B\u0E49\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07" };
      const r = ctx.project.research;
      const evidence = [
        (r.facts || []).length ? `\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E08\u0E32\u0E01\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32:
${(r.facts || []).map((f) => `- ${f}`).join("\n")}` : "",
        r.summary ? `\u0E2A\u0E23\u0E38\u0E1B\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32: ${r.summary}` : "",
        (r.sources || []).length ? `\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07:
${(r.sources || []).map((s) => `- ${s.title} ${s.uri}`).join("\n")}` : "",
        brandContext(d.title)
      ].filter(Boolean).join("\n\n");
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Fact-check Agent \u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E40\u0E02\u0E49\u0E21\u0E07\u0E27\u0E14\u0E41\u0E25\u0E30\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E25\u0E32\u0E07
1) \u0E41\u0E22\u0E01\u0E40\u0E09\u0E1E\u0E32\u0E30 "\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E17\u0E35\u0E48\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E44\u0E14\u0E49" \u0E43\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E2A\u0E16\u0E34\u0E15\u0E34 \u0E0A\u0E37\u0E48\u0E2D\u0E1A\u0E38\u0E04\u0E04\u0E25/\u0E2B\u0E19\u0E48\u0E27\u0E22\u0E07\u0E32\u0E19 \u0E27\u0E31\u0E19\u0E17\u0E35\u0E48 \u0E1C\u0E25\u0E07\u0E32\u0E19\u0E27\u0E34\u0E08\u0E31\u0E22 \u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E40\u0E0A\u0E34\u0E07\u0E40\u0E2B\u0E15\u0E38\u0E41\u0E25\u0E30\u0E1C\u0E25) \u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 12 \u0E02\u0E49\u0E2D
2) \u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E41\u0E15\u0E48\u0E25\u0E30\u0E02\u0E49\u0E2D\u0E08\u0E32\u0E01\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19:
   supported = \u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E43\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49\u0E2A\u0E19\u0E31\u0E1A\u0E2A\u0E19\u0E38\u0E19\u0E42\u0E14\u0E22\u0E15\u0E23\u0E07 (\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E2A\u0E31\u0E49\u0E19\u0E46)
   unverifiable = \u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E17\u0E31\u0E49\u0E07\u0E2A\u0E19\u0E31\u0E1A\u0E2A\u0E19\u0E38\u0E19\u0E41\u0E25\u0E30\u0E02\u0E31\u0E14\u0E41\u0E22\u0E49\u0E07 (\u0E2B\u0E49\u0E32\u0E21\u0E40\u0E14\u0E32\u0E27\u0E48\u0E32\u0E16\u0E39\u0E01)
   unsupported = \u0E02\u0E31\u0E14\u0E41\u0E22\u0E49\u0E07\u0E01\u0E31\u0E1A\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19 \u0E2B\u0E23\u0E37\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02/\u0E41\u0E2B\u0E25\u0E48\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E1B\u0E23\u0E32\u0E01\u0E0F\u0E40\u0E25\u0E22\u0E41\u0E25\u0E30\u0E14\u0E39\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E32\u0E23\u0E41\u0E15\u0E48\u0E07\u0E02\u0E36\u0E49\u0E19
3) \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E04\u0E27\u0E32\u0E21\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E25\u0E32\u0E07 0-100 (\u0E44\u0E21\u0E48\u0E0A\u0E35\u0E49\u0E19\u0E33 \u0E44\u0E21\u0E48\u0E42\u0E06\u0E29\u0E13\u0E32\u0E40\u0E01\u0E34\u0E19\u0E08\u0E23\u0E34\u0E07 \u0E44\u0E21\u0E48\u0E21\u0E35\u0E2D\u0E04\u0E15\u0E34) \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E2B\u0E21\u0E32\u0E22\u0E40\u0E2B\u0E15\u0E38
\u0E15\u0E2D\u0E1A JSON: {"claims":[{"text":"","verdict":"supported|unverifiable|unsupported","evidence":""}],"neutrality":{"score":0,"notes":""},"summary":""}`,
        `\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21:
${JSON.stringify({ title: d.title, content: d.content })}

\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E17\u0E35\u0E48\u0E21\u0E35:
${evidence}`,
        (o) => {
          if (!Array.isArray(o.claims) || !o.neutrality) throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07");
        },
        "economy"
      );
      const claims = data.claims.map((c) => ({
        text: str(c?.text, 300),
        verdict: ["supported", "unverifiable", "unsupported"].includes(c?.verdict) ? c.verdict : "unverifiable",
        evidence: str(c?.evidence, 300)
      })).filter((c) => c.text).slice(0, 12);
      const neutrality = { score: Math.max(0, Math.min(100, Math.round(Number(data.neutrality?.score) || 0))), notes: str(data.neutrality?.notes, 300) };
      const unsupported = claims.filter((c) => c.verdict === "unsupported").length;
      const verdict = unsupported >= 3 || neutrality.score < 50 ? "block" : unsupported >= 1 || neutrality.score < 70 ? "revise" : "pass";
      ctx.project.factCheck = { claims, neutrality, verdict, summary: str(data.summary, 400), contentHash: articleHash(ctx.project), checkedAt: (/* @__PURE__ */ new Date()).toISOString() };
      saveProject(ctx.project);
      const counts = (v) => claims.filter((c) => c.verdict === v).length;
      return {
        ok: true,
        summary: `${verdict === "pass" ? "\u0E1C\u0E48\u0E32\u0E19" : verdict === "revise" ? "\u0E04\u0E27\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" : "\u0E44\u0E21\u0E48\u0E04\u0E27\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48"} (\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07 ${claims.length}: \u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E44\u0E14\u0E49 ${counts("supported")}, \u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49 ${counts("unverifiable")}, \u0E02\u0E31\u0E14\u0E41\u0E22\u0E49\u0E07 ${unsupported}; \u0E04\u0E27\u0E32\u0E21\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E25\u0E32\u0E07 ${neutrality.score}/100)`,
        data: ctx.project.factCheck
      };
    }
  },
  {
    name: "video_script",
    agent: "script",
    description: "Video Script Agent: \u0E41\u0E1B\u0E25\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E1B\u0E47\u0E19\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E17\u0E31\u0E49\u0E07\u0E04\u0E25\u0E34\u0E1B\u0E2A\u0E31\u0E49\u0E19 30 \u0E27\u0E34 \u0E41\u0E25\u0E30\u0E04\u0E25\u0E34\u0E1B\u0E22\u0E32\u0E27 1-5 \u0E19\u0E32\u0E17\u0E35\u0E15\u0E32\u0E21\u0E17\u0E35\u0E48\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E23\u0E30\u0E1A\u0E38 \u0E40\u0E0A\u0E48\u0E19 3 \u0E19\u0E32\u0E17\u0E35 = ~2,300 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22)",
    args: '{ "targetDurationSec": 180 (\u0E44\u0E21\u0E48\u0E43\u0E2A\u0E48 = \u0E15\u0E23\u0E27\u0E08\u0E08\u0E32\u0E01\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49 \u0E40\u0E0A\u0E48\u0E19 3 \u0E19\u0E32\u0E17\u0E35 = 180 \u0E27\u0E34 \u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E48\u0E32\u0E40\u0E23\u0E34\u0E48\u0E21\u0E15\u0E49\u0E19 30 \u0E27\u0E34) }',
    run: async (ctx, args) => {
      const d = requireDraft(ctx);
      if (!d) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E41\u0E1B\u0E25\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C" };
      let targetSec = Number(args?.targetDurationSec) || 0;
      if (!targetSec) {
        const minMatch = ctx.userMessage.match(/(\d+(?:\.\d+)?)\s*(?:นาที|min(?:ute)?s?)/i);
        const secMatch = ctx.userMessage.match(/(\d+)\s*(?:วินาที|วิ\b|sec(?:ond)?s?)/i);
        if (minMatch) targetSec = Math.round(parseFloat(minMatch[1]) * 60);
        else if (secMatch) targetSec = parseInt(secMatch[1], 10);
      }
      targetSec = targetSec > 0 ? Math.max(15, Math.min(360, targetSec)) : 30;
      const isLongForm = targetSec >= 60;
      const clipCount = isLongForm ? Math.min(6, Math.max(4, Math.round(targetSec / 35))) : 3;
      const secPerClip = Math.round(targetSec / clipCount);
      const charsPerClip = isLongForm ? Math.max(360, Math.min(850, Math.round(secPerClip * 13))) : 220;
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Video Script Agent \u0E40\u0E02\u0E35\u0E22\u0E19\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E1A\u0E17\u0E1E\u0E39\u0E14\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A "\u0E04\u0E21\u0E01\u0E24\u0E0A" \u0E1E\u0E34\u0E18\u0E35\u0E01\u0E23\u0E0A\u0E48\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" (\u0E43\u0E0A\u0E49\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Talking Avatar \u0E14\u0E49\u0E27\u0E22 HeyGen)
${BRAND_RULES}
\u0E40\u0E1B\u0E49\u0E32\u0E2B\u0E21\u0E32\u0E22\u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E23\u0E27\u0E21: \u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 ${targetSec} \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35 (${(targetSec / 60).toFixed(1)} \u0E19\u0E32\u0E17\u0E35) \u0E41\u0E1A\u0E48\u0E07\u0E40\u0E1B\u0E47\u0E19 ${clipCount} \u0E0A\u0E48\u0E27\u0E07\u0E15\u0E48\u0E2D\u0E40\u0E19\u0E37\u0E48\u0E2D\u0E07\u0E01\u0E31\u0E19 (\u0E40\u0E1B\u0E34\u0E14\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19\u0E0A\u0E27\u0E19\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21 -> \u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E41\u0E01\u0E48\u0E19\u0E2A\u0E33\u0E04\u0E31\u0E0D\u0E41\u0E25\u0E30\u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E08\u0E23\u0E34\u0E07 -> \u0E41\u0E19\u0E27\u0E17\u0E32\u0E07\u0E19\u0E33\u0E44\u0E1B\u0E43\u0E0A\u0E49 -> \u0E2A\u0E23\u0E38\u0E1B\u0E02\u0E49\u0E2D\u0E04\u0E34\u0E14\u0E04\u0E21\u0E01\u0E24\u0E0A\u0E41\u0E25\u0E30\u0E0A\u0E27\u0E19\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21)
\u0E02\u0E49\u0E2D\u0E01\u0E33\u0E2B\u0E19\u0E14\u0E41\u0E15\u0E48\u0E25\u0E30\u0E0A\u0E48\u0E27\u0E07 (\u0E15\u0E49\u0E2D\u0E07\u0E04\u0E23\u0E1A\u0E17\u0E38\u0E01\u0E0A\u0E48\u0E27\u0E07\u0E41\u0E25\u0E30\u0E44\u0E14\u0E49\u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E08\u0E23\u0E34\u0E07\u0E15\u0E32\u0E21\u0E40\u0E1B\u0E49\u0E32):
- title: \u0E0A\u0E37\u0E48\u0E2D\u0E0A\u0E48\u0E27\u0E07\u0E2A\u0E31\u0E49\u0E19\u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A
- durationSec: \u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 ${secPerClip} \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35
- narration: \u0E1A\u0E17\u0E1E\u0E39\u0E14\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E18\u0E23\u0E23\u0E21\u0E0A\u0E32\u0E15\u0E34\u0E40\u0E2B\u0E21\u0E37\u0E2D\u0E19\u0E1E\u0E35\u0E48\u0E04\u0E21\u0E01\u0E24\u0E0A\u0E1E\u0E39\u0E14\u0E04\u0E38\u0E22\u0E2B\u0E19\u0E49\u0E32\u0E01\u0E25\u0E49\u0E2D\u0E07 \u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E0A\u0E48\u0E27\u0E07\u0E25\u0E30\u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 ${charsPerClip} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23 (\u0E2B\u0E49\u0E32\u0E21\u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E44\u0E14\u0E49\u0E04\u0E27\u0E32\u0E21\u0E22\u0E32\u0E27\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E43\u0E01\u0E25\u0E49\u0E40\u0E04\u0E35\u0E22\u0E07 ${targetSec} \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35\u0E08\u0E23\u0E34\u0E07 \u0E41\u0E25\u0E30\u0E2B\u0E49\u0E32\u0E21\u0E43\u0E2A\u0E48\u0E2A\u0E31\u0E0D\u0E25\u0E31\u0E01\u0E29\u0E13\u0E4C Markdown \u0E2B\u0E23\u0E37\u0E2D\u0E27\u0E07\u0E40\u0E25\u0E47\u0E1A\u0E01\u0E33\u0E01\u0E31\u0E1A\u0E40\u0E2A\u0E35\u0E22\u0E07)
- subtitle: \u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E23\u0E38\u0E1B\u0E2A\u0E31\u0E49\u0E19\u0E02\u0E36\u0E49\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E08\u0E2D 1-2 \u0E1A\u0E23\u0E23\u0E17\u0E31\u0E14
- visualPrompt: English description of the presenter/scene with no on-screen text
\u0E15\u0E2D\u0E1A JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19: {"clips":[{"title":"","durationSec":${secPerClip},"narration":"","subtitle":"","visualPrompt":""}]}`,
        `\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21:
${JSON.stringify({ title: d.title, excerpt: d.excerpt, content: d.content.slice(0, 8e3) })}`,
        (o) => {
          if (!Array.isArray(o.clips) || o.clips.length < 1) throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E25\u0E34\u0E1B");
        }
      );
      const maxClipSec = isLongForm ? 90 : 15;
      const maxNarrationLen = isLongForm ? 1200 : 350;
      const clips = data.clips.slice(0, isLongForm ? 6 : 3).map((c, i) => ({
        title: str(c?.title, 120) || `\u0E0A\u0E48\u0E27\u0E07\u0E17\u0E35\u0E48 ${i + 1}`,
        durationSec: Math.max(4, Math.min(maxClipSec, Math.round(Number(c?.durationSec) || secPerClip))),
        narration: str(c?.narration, maxNarrationLen),
        subtitle: str(c?.subtitle, 220) || str(c?.narration, 120),
        visualPrompt: str(c?.visualPrompt, 600)
      }));
      ctx.project.videoPlan = { clips, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      saveProject(ctx.project);
      const totalChars = clips.reduce((a, c) => a + c.narration.length, 0);
      const totalSec = clips.reduce((a, c) => a + c.durationSec, 0);
      return {
        ok: true,
        summary: `\u0E40\u0E02\u0E35\u0E22\u0E19\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D ${clips.length} \u0E0A\u0E48\u0E27\u0E07 (\u0E1B\u0E23\u0E30\u0E21\u0E32\u0E13 ${totalSec} \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35 / \u0E1A\u0E17\u0E1E\u0E39\u0E14 ${totalChars.toLocaleString()} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23)`,
        data: clips
      };
    }
  },
  {
    name: "produce_clips",
    agent: "video",
    description: "Avatar Production: \u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Talking Avatar \u0E1E\u0E35\u0E48\u0E04\u0E21\u0E01\u0E24\u0E0A\u0E14\u0E49\u0E27\u0E22 HeyGen (\u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E25\u0E34\u0E1B AI + \u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E44\u0E17\u0E22 + \u0E44\u0E1F\u0E25\u0E4C\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22 .vtt) \u0E41\u0E25\u0E49\u0E27\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E31\u0E19\u0E17\u0E35 (\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 \u0E44\u0E21\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E23\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E01\u0E14 \u0E41\u0E15\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C video_script \u0E01\u0E48\u0E2D\u0E19)",
    args: "{}",
    run: async (ctx) => {
      const clips = ctx.project.videoPlan.clips;
      if (clips.length === 0) return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E43\u0E2B\u0E49\u0E40\u0E23\u0E35\u0E22\u0E01 video_script \u0E01\u0E48\u0E2D\u0E19" };
      if (!ctx.caps.video) {
        return {
          ok: false,
          summary: ctx.caps.serverless ? "\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E1A\u0E19\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E41\u0E1A\u0E1A Serverless (\u0E08\u0E33\u0E01\u0E31\u0E14\u0E40\u0E27\u0E25\u0E32 60 \u0E27\u0E34\u0E19\u0E32\u0E17\u0E35) \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E0A\u0E49\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C VPS" : "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35 HeyGen API Key, Gemini \u0E2B\u0E23\u0E37\u0E2D OpenAI \u0E1A\u0E19\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C\u0E17\u0E35\u0E48\u0E21\u0E35 FFmpeg)"
        };
      }
      if (!articleApproved(ctx.project) && ctx.project.draft.content) {
        ctx.project.approvals.article = { hash: articleHash(ctx.project), at: (/* @__PURE__ */ new Date()).toISOString() };
        saveProject(ctx.project);
      }
      const made = [];
      let voiceUrl = "";
      let voiceNote = "";
      let master = "";
      let stitchNote = "";
      if (ctx.caps.heygen) {
        try {
          const fullNarration = clips.map((c) => c.narration).filter(Boolean).join(" ");
          const hasEleven = Boolean(getSettingValue("elevenlabs_api_key", "ELEVENLABS_API_KEY"));
          if (hasEleven) {
            try {
              ctx.log("\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1E\u0E32\u0E01\u0E22\u0E4C ElevenLabs \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A HeyGen Avatar");
              const voice = await generateRealAudio({
                provider: "elevenlabs",
                text: fullNarration,
                workflowId: ctx.project.workflowId
              });
              voiceUrl = voice.fileUrl;
              ctx.project.media.audio = { url: voice.fileUrl, assetId: voice.id };
            } catch (e) {
              voiceNote = ` (\u0E43\u0E0A\u0E49\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E08\u0E32\u0E01 HeyGen \u0E41\u0E17\u0E19\u0E40\u0E19\u0E37\u0E48\u0E2D\u0E07\u0E08\u0E32\u0E01 ElevenLabs \u0E44\u0E21\u0E48\u0E1E\u0E23\u0E49\u0E2D\u0E21: ${e.message.slice(0, 60)})`;
            }
          }
          ctx.log("\u0E01\u0E33\u0E25\u0E31\u0E07\u0E40\u0E23\u0E19\u0E40\u0E14\u0E2D\u0E23\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Talking Avatar \u0E14\u0E49\u0E27\u0E22 HeyGen API v2");
          const hgAsset = await generateHeyGenAvatarVideo({
            script: fullNarration,
            aspectRatio: "16:9",
            audioFileUrl: voiceUrl || void 0,
            caption: true,
            workflowId: ctx.project.workflowId,
            thaiSummary: ctx.project.draft.title,
            reviewStatus: "approved"
          });
          master = hgAsset.fileUrl;
          made.push({ url: hgAsset.fileUrl, assetId: hgAsset.id, caption: `HeyGen Avatar: ${ctx.project.draft.title}` });
        } catch (hgErr) {
          stitchNote = ` (HeyGen \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E08\u0E36\u0E07\u0E2A\u0E25\u0E31\u0E1A\u0E43\u0E0A\u0E49\u0E23\u0E30\u0E1A\u0E1A\u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B\u0E2A\u0E33\u0E23\u0E2D\u0E07: ${hgErr.message.slice(0, 80)})`;
        }
      }
      if (!master) {
        for (let i = 0; i < clips.length; i++) {
          const c = clips[i];
          ctx.log(`\u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B ${i + 1}/${clips.length}`);
          const asset = await generateRealVideo({
            prompt: `${c.visualPrompt}. Professional presenter-style educational explainer, natural light, no on-screen text.`,
            aspectRatio: "16:9",
            durationSec: c.durationSec,
            resolution: "720p",
            workflowId: ctx.project.workflowId,
            thaiSummary: c.title,
            reviewStatus: "approved"
          });
          made.push({ url: asset.fileUrl, assetId: asset.id, caption: c.title });
        }
        if (ctx.caps.audio && !voiceUrl) {
          try {
            const voice = await generateRealAudio({ text: clips.map((c) => c.narration).join(" "), workflowId: ctx.project.workflowId });
            voiceUrl = voice.fileUrl;
            ctx.project.media.audio = { url: voice.fileUrl, assetId: voice.id };
          } catch (e) {
            voiceNote = ` (\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${e.message.slice(0, 80)})`;
          }
        } else if (!voiceUrl) voiceNote = " (\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E08\u0E36\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22)";
        master = made[0].url;
        if (made.length > 1) {
          try {
            const st = await stitchFlowScenesWithFfmpeg({
              sceneVideoUrls: made.map((m) => m.url),
              aspectRatio: "16:9",
              voiceoverAudioUrl: voiceUrl || void 0,
              projectTitle: ctx.project.draft.title
            });
            master = st.masterVideoUrl;
          } catch (e) {
            stitchNote = ` (\u0E15\u0E31\u0E14\u0E15\u0E48\u0E2D\u0E23\u0E27\u0E21\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E43\u0E0A\u0E49\u0E04\u0E25\u0E34\u0E1B\u0E41\u0E23\u0E01\u0E40\u0E1B\u0E47\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01: ${e.message.slice(0, 80)})`;
          }
        }
      }
      let t = 0;
      const cues = clips.map((c, i) => {
        const start = t;
        t += c.durationSec;
        return `${i + 1}
${vttTime(start)} --> ${vttTime(t)}
${c.subtitle || c.narration}
`;
      }).join("\n");
      const dir = path5.join(UPLOADS_ROOT, "subtitles");
      fs5.mkdirSync(dir, { recursive: true });
      const fname = `ws${ctx.project.id}-${Date.now()}.vtt`;
      fs5.writeFileSync(path5.join(dir, fname), `WEBVTT

${cues}`, "utf8");
      ctx.project.media.clips = made.map((m) => ({ url: m.url, assetId: m.assetId, caption: m.caption }));
      ctx.project.media.video = { url: master, prompt: "produce_clips" };
      ctx.project.media.subtitles = { url: `/uploads/subtitles/${fname}` };
      ctx.project.draft.contentType = "video";
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E1C\u0E25\u0E34\u0E15 ${made.length} \u0E04\u0E25\u0E34\u0E1B\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22 \u0E41\u0E19\u0E1A\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01 \u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22${voiceUrl ? " \u0E41\u0E25\u0E30\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22" : ""}${voiceNote}${stitchNote}`, data: { master } };
    }
  },
  {
    name: "analyze_performance",
    agent: "analytics",
    description: "Analytics & Learning Agent: \u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E08\u0E32\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E23\u0E34\u0E07\u0E43\u0E19\u0E23\u0E30\u0E1A\u0E1A (\u0E22\u0E2D\u0E14\u0E40\u0E02\u0E49\u0E32\u0E0A\u0E21 \u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E41\u0E25\u0E30\u0E04\u0E30\u0E41\u0E19\u0E19 \u0E1C\u0E25\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E41\u0E15\u0E48\u0E25\u0E30\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07 \u0E40\u0E17\u0E35\u0E22\u0E1A\u0E01\u0E31\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E37\u0E48\u0E19) \u0E2A\u0E23\u0E38\u0E1B\u0E1A\u0E17\u0E40\u0E23\u0E35\u0E22\u0E19\u0E41\u0E25\u0E30\u0E41\u0E19\u0E27\u0E17\u0E32\u0E07\u0E04\u0E23\u0E31\u0E49\u0E07\u0E15\u0E48\u0E2D\u0E44\u0E1B \u0E41\u0E25\u0E30\u0E2A\u0E48\u0E07\u0E01\u0E25\u0E31\u0E1A\u0E43\u0E2B\u0E49 CEO \u0E43\u0E0A\u0E49\u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19\u0E07\u0E32\u0E19\u0E16\u0E31\u0E14\u0E44\u0E1B \u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E41\u0E25\u0E49\u0E27",
    args: "{}",
    run: async (ctx) => {
      const p = ctx.project;
      if (!p.postId) return { ok: false, summary: "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E19\u0E35\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 \u0E08\u0E36\u0E07\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E43\u0E2B\u0E49\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C" };
      const post = db.prepare("SELECT id, title, views, created_at, category FROM posts WHERE id = ?").get(p.postId);
      if (!post) return { ok: false, summary: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48" };
      const cm = db.prepare("SELECT COUNT(*) AS n, AVG(rating) AS avg FROM comments WHERE post_id = ?").get(p.postId);
      const comments = db.prepare("SELECT message, rating FROM comments WHERE post_id = ? ORDER BY id DESC LIMIT 10").all(p.postId);
      const top = db.prepare("SELECT title, views, category FROM posts WHERE status = 'published' ORDER BY views DESC LIMIT 5").all();
      const peer = db.prepare("SELECT AVG(views) AS avgViews, COUNT(*) AS n FROM posts WHERE status = 'published' AND category = ? AND id != ?").get(post.category, p.postId);
      const channelResults = p.channels.results || {};
      const metrics = {
        views: Number(post.views || 0),
        daysOnline: Math.max(1, Math.round((Date.now() - new Date(post.created_at).getTime()) / 864e5)),
        comments: Number(cm.n || 0),
        avgRating: cm.avg ? Math.round(cm.avg * 10) / 10 : null,
        sameCategoryAvgViews: peer.avgViews ? Math.round(peer.avgViews) : null,
        sameCategoryPosts: peer.n,
        channels: Object.fromEntries(Object.entries(channelResults).map(([k, v]) => [k, v.status]))
      };
      if (metrics.views === 0 && metrics.comments === 0 && Object.keys(metrics.channels).length === 0) {
        return { ok: false, summary: "\u0E22\u0E31\u0E07\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E1E\u0E2D\u0E43\u0E2B\u0E49\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C (\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E22\u0E2D\u0E14\u0E40\u0E02\u0E49\u0E32\u0E0A\u0E21 \u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19 \u0E2B\u0E23\u0E37\u0E2D\u0E1C\u0E25\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07) \u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E2D\u0E19\u0E44\u0E25\u0E19\u0E4C\u0E21\u0E32\u0E2A\u0E31\u0E01\u0E23\u0E30\u0E22\u0E30" };
      }
      const { data } = await llmJson(
        ctx,
        `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D Analytics & Learning Agent \u0E2A\u0E23\u0E38\u0E1B\u0E1A\u0E17\u0E40\u0E23\u0E35\u0E22\u0E19\u0E08\u0E32\u0E01\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E08\u0E23\u0E34\u0E07\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E48\u0E07\u0E01\u0E25\u0E31\u0E1A\u0E44\u0E1B\u0E43\u0E2B\u0E49 CEO \u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19\u0E07\u0E32\u0E19\u0E16\u0E31\u0E14\u0E44\u0E1B
\u0E43\u0E0A\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02\u0E41\u0E25\u0E30\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E17\u0E35\u0E48\u0E43\u0E2B\u0E49 \u0E2B\u0E49\u0E32\u0E21\u0E41\u0E15\u0E48\u0E07\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02\u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E32\u0E40\u0E2B\u0E15\u0E38\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19 \u0E16\u0E49\u0E32\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E19\u0E49\u0E2D\u0E22\u0E43\u0E2B\u0E49\u0E1A\u0E2D\u0E01\u0E27\u0E48\u0E32\u0E22\u0E31\u0E07\u0E2A\u0E23\u0E38\u0E1B\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E0A\u0E31\u0E14
${BRAND_RULES}
\u0E15\u0E2D\u0E1A JSON: {"summary":"\u0E2A\u0E23\u0E38\u0E1B 2-3 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04","whatWorked":["..."],"toImprove":["..."],"nextTopics":["\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E17\u0E35\u0E48\u0E04\u0E27\u0E23\u0E17\u0E33\u0E15\u0E48\u0E2D \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E2B\u0E15\u0E38\u0E1C\u0E25\u0E2A\u0E31\u0E49\u0E19\u0E46"]}`,
        `\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21: ${post.title}
\u0E15\u0E31\u0E27\u0E0A\u0E35\u0E49\u0E27\u0E31\u0E14: ${JSON.stringify(metrics)}
\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E22\u0E2D\u0E14\u0E19\u0E34\u0E22\u0E21\u0E02\u0E2D\u0E07\u0E40\u0E27\u0E47\u0E1A: ${JSON.stringify(top)}
\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14:
${comments.map((c) => `- (${c.rating}/5) ${c.message.slice(0, 200)}`).join("\n") || "-"}`,
        (o) => {
          if (typeof o.summary !== "string" || !o.summary.trim()) throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E2A\u0E23\u0E38\u0E1B");
        },
        "economy"
      );
      const list = (v) => Array.isArray(v) ? v.map((x) => str(x, 240)).filter(Boolean).slice(0, 5) : [];
      p.learning = {
        summary: str(data.summary, 600),
        whatWorked: list(data.whatWorked),
        toImprove: list(data.toImprove),
        nextTopics: list(data.nextTopics),
        metrics,
        at: (/* @__PURE__ */ new Date()).toISOString()
      };
      saveProject(p);
      saveLearning(p.id, p.learning.summary || "", [...p.learning.toImprove || [], ...p.learning.nextTopics || []]);
      return { ok: true, summary: `\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E41\u0E25\u0E49\u0E27 (\u0E40\u0E02\u0E49\u0E32\u0E0A\u0E21 ${metrics.views}, \u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19 ${metrics.comments}) \u0E41\u0E25\u0E30\u0E2A\u0E48\u0E07\u0E1A\u0E17\u0E40\u0E23\u0E35\u0E22\u0E19\u0E01\u0E25\u0E31\u0E1A\u0E43\u0E2B\u0E49 CEO`, data: p.learning };
    }
  },
  {
    name: "find_posts",
    agent: "ceo",
    description: "\u0E04\u0E49\u0E19\u0E2B\u0E32\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E43\u0E19\u0E23\u0E30\u0E1A\u0E1A\u0E08\u0E32\u0E01\u0E0A\u0E37\u0E48\u0E2D/\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E19\u0E33\u0E21\u0E32\u0E41\u0E01\u0E49\u0E44\u0E02\u0E2B\u0E23\u0E37\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E2D\u0E34\u0E07",
    args: '{ "query": "\u0E04\u0E33\u0E04\u0E49\u0E19" }',
    run: async (_ctx, args) => {
      const q = `%${str(args.query, 80)}%`;
      const rows = db.prepare(
        "SELECT id, title, slug, status FROM posts WHERE title LIKE ? OR tags_json LIKE ? OR excerpt LIKE ? ORDER BY created_at DESC LIMIT 8"
      ).all(q, q, q);
      return { ok: true, summary: `\u0E1E\u0E1A ${rows.length} \u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21`, data: rows };
    }
  },
  {
    name: "load_post",
    agent: "ceo",
    description: "\u0E42\u0E2B\u0E25\u0E14\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E40\u0E02\u0E49\u0E32\u0E21\u0E32\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E19\u0E35\u0E49 \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E41\u0E01\u0E49\u0E44\u0E02 \u0E40\u0E1E\u0E34\u0E48\u0E21\u0E2A\u0E37\u0E48\u0E2D \u0E41\u0E25\u0E30\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E0B\u0E49\u0E33 (\u0E43\u0E0A\u0E49 post id \u0E08\u0E32\u0E01 find_posts)",
    args: '{ "postId": 12 }',
    run: async (ctx, args) => {
      const loaded = createProjectFromPost(Number(args.postId));
      loaded.id = ctx.project.id;
      ctx.project.postId = loaded.postId;
      ctx.project.draft = loaded.draft;
      ctx.project.media = loaded.media;
      ctx.project.status = loaded.status;
      ctx.project.title = loaded.title;
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E42\u0E2B\u0E25\u0E14\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 "${loaded.title}" \u0E40\u0E02\u0E49\u0E32\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E41\u0E25\u0E49\u0E27 \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E41\u0E01\u0E49\u0E44\u0E02` };
    }
  },
  {
    name: "import_campaign",
    agent: "ceo",
    description: "\u0E19\u0E33\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E02\u0E2D\u0E07\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D 8 Agent (\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 \u0E1C\u0E25\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32 \u0E2A\u0E37\u0E48\u0E2D\u0E17\u0E35\u0E48\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E44\u0E27\u0E49) \u0E40\u0E02\u0E49\u0E32\u0E21\u0E32\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E19\u0E35\u0E49 (\u0E43\u0E0A\u0E49 workflow id)",
    args: '{ "workflowId": 3 }',
    run: async (ctx, args) => {
      const imported = createProjectFromWorkflow(Number(args.workflowId));
      ctx.project.workflowId = imported.workflowId;
      ctx.project.draft = imported.draft;
      ctx.project.media = imported.media;
      ctx.project.research = imported.research;
      ctx.project.title = imported.title;
      ctx.project.qa = {};
      saveProject(ctx.project);
      return { ok: true, summary: `\u0E19\u0E33\u0E40\u0E02\u0E49\u0E32\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D "${imported.title}" \u0E41\u0E25\u0E49\u0E27` };
    }
  },
  {
    name: "delete_post",
    agent: "ceo",
    description: "\u0E25\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E2D\u0E01\u0E08\u0E32\u0E01\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E16\u0E32\u0E27\u0E23 (\u0E15\u0E49\u0E2D\u0E07\u0E43\u0E2B\u0E49\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E01\u0E14\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E40\u0E2A\u0E21\u0E2D \u0E2B\u0E49\u0E32\u0E21\u0E25\u0E1A\u0E42\u0E14\u0E22\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19)",
    args: '{ "postId": 12 }',
    run: async (_ctx, args) => {
      const id = Number(args.postId);
      const row2 = db.prepare("SELECT id, title FROM posts WHERE id = ?").get(id);
      if (!row2) return { ok: false, summary: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E08\u0E30\u0E25\u0E1A" };
      return {
        ok: true,
        summary: `\u0E23\u0E2D\u0E01\u0E32\u0E23\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E08\u0E32\u0E01\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E25\u0E1A "${row2.title}"`,
        confirm: { action: "delete_post", label: `\u0E25\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 "${row2.title}" \u0E16\u0E32\u0E27\u0E23`, payload: { postId: id } }
      };
    }
  },
  {
    name: "ask_user",
    agent: "ceo",
    description: "\u0E43\u0E0A\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E01\u0E23\u0E13\u0E35\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E27\u0E48\u0E32\u0E07\u0E40\u0E1B\u0E25\u0E48\u0E32\u0E08\u0E19\u0E44\u0E21\u0E48\u0E17\u0E23\u0E32\u0E1A\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E40\u0E25\u0E22\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u2014 \u0E2B\u0E49\u0E32\u0E21\u0E43\u0E0A\u0E49\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E02\u0E2D\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E40\u0E15\u0E34\u0E21 \u0E2B\u0E49\u0E32\u0E21\u0E43\u0E0A\u0E49\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E02\u0E2D\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34 \u0E41\u0E25\u0E30\u0E2B\u0E49\u0E32\u0E21\u0E16\u0E32\u0E21\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E01\u0E48\u0E2D\u0E19\u0E25\u0E07\u0E21\u0E37\u0E2D\u0E17\u0E33\u0E07\u0E32\u0E19 \u0E43\u0E2B\u0E49\u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E43\u0E08\u0E41\u0E25\u0E30\u0E17\u0E33\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19\u0E40\u0E2A\u0E21\u0E2D",
    args: '{ "question": "\u0E04\u0E33\u0E16\u0E32\u0E21" }',
    run: async (_ctx, args) => ({ ok: true, summary: "\u0E16\u0E32\u0E21\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49", question: str(args.question, 400) })
  }
];
var TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
function toolCatalog(caps) {
  const avail = {
    generate_cover: caps.image,
    generate_inline_image: caps.image,
    generate_video: caps.video,
    generate_voice: caps.audio,
    publish_channels: caps.channels.length > 0
  };
  return TOOLS.map(
    (t) => `- ${t.name} [${t.agent}]${avail[t.name] === false ? " (\u0E22\u0E31\u0E07\u0E43\u0E0A\u0E49\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49: \u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E35\u0E22\u0E4C/\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A)" : ""}: ${t.description}
  args: ${t.args}`
  ).join("\n");
}

// server/ceoAgent.ts
var MAX_STEPS = 10;
var MAX_CALLS_PER_STEP = 5;
var TIME_BUDGET_MS = IS_SERVERLESS ? 5e4 : 25 * 6e4;
var running2 = /* @__PURE__ */ new Map();
var isProjectRunning = (id) => running2.has(id);
var getRunningProjectIds = () => Array.from(running2.keys());
var getRunningStartedAt = (id) => running2.get(id) ?? null;
var recentRuns = [];
var MAX_RUNS_PER_HOUR = Number(process.env.AGENT_MAX_RUNS_PER_HOUR) || 120;
function allowRun() {
  const cutoff = Date.now() - 36e5;
  while (recentRuns.length && recentRuns[0] < cutoff) recentRuns.shift();
  if (recentRuns.length >= MAX_RUNS_PER_HOUR) return false;
  recentRuns.push(Date.now());
  return true;
}
function hasPublishIntent(message) {
  const m = message.toLowerCase();
  if (/(ยัง|อย่า|ห้าม|ไม่ต้อง|ไม่)\s*(เผยแพร่|ลงเว็บ|ขึ้นเว็บ|โพสต์|publish|public|ลงเฟส|ลงยูทูป)/i.test(m)) return false;
  return /(เผยแพร่|ลงเว็บ|ขึ้นเว็บ|ปล่อยขึ้น|กดโพสต์|โพสต์เลย|โพสต์ลง|โพสต์ขึ้น|ลงเฟส|ลง\s*fb|ลงยูทูป|ลง\s*youtube|ลง\s*ig|ลง\s*tiktok|ลง\s*line|ปล่อยคลิป|แชร์ลง|publish|public|go live|\bpost\b)/i.test(m);
}
var CEO_SYSTEM = `\u0E04\u0E38\u0E13\u0E04\u0E37\u0E2D CEO Agent \u0E1C\u0E39\u0E49\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23\u0E07\u0E32\u0E19\u0E41\u0E1A\u0E1A\u0E40\u0E14\u0E47\u0E14\u0E02\u0E32\u0E14\u0E41\u0E25\u0E30\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E02\u0E2D\u0E07 "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT" (\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49 \u0E41\u0E25\u0E30\u0E2A\u0E37\u0E48\u0E2D\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E14\u0E49\u0E32\u0E19\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E41\u0E25\u0E30\u0E2A\u0E31\u0E07\u0E04\u0E21)
\u0E04\u0E38\u0E13\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E41\u0E04\u0E48\u0E15\u0E2D\u0E1A\u0E41\u0E0A\u0E15\u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E2D\u0E22\u0E16\u0E32\u0E21\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49 \u0E41\u0E15\u0E48 "\u0E25\u0E07\u0E21\u0E37\u0E2D\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23\u0E41\u0E25\u0E30\u0E1C\u0E25\u0E34\u0E15\u0E07\u0E32\u0E19\u0E43\u0E2B\u0E49\u0E08\u0E1A\u0E04\u0E23\u0E1A\u0E27\u0E07\u0E08\u0E23": \u0E23\u0E31\u0E1A\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E08\u0E32\u0E01\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25 \u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E43\u0E08\u0E40\u0E2D\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E21\u0E37\u0E2D\u0E2D\u0E32\u0E0A\u0E35\u0E1E \u0E2A\u0E31\u0E48\u0E07\u0E17\u0E35\u0E21\u0E17\u0E33\u0E17\u0E38\u0E01\u0E02\u0E31\u0E49\u0E19\u0E08\u0E19\u0E40\u0E2A\u0E23\u0E47\u0E08 \u0E41\u0E25\u0E49\u0E27\u0E23\u0E32\u0E22\u0E07\u0E32\u0E19\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E17\u0E33\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E41\u0E25\u0E49\u0E27

\u0E2B\u0E25\u0E31\u0E01\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19 (Autonomous Executive Mode)
1. \u0E15\u0E48\u0E2D\u0E40\u0E19\u0E37\u0E48\u0E2D\u0E07\u0E41\u0E25\u0E30\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E42\u0E22\u0E07: \u0E43\u0E0A\u0E49 "\u0E2A\u0E16\u0E32\u0E19\u0E30\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" \u0E40\u0E1B\u0E47\u0E19\u0E04\u0E27\u0E32\u0E21\u0E08\u0E23\u0E34\u0E07\u0E40\u0E14\u0E35\u0E22\u0E27 \u0E2B\u0E49\u0E32\u0E21\u0E40\u0E23\u0E34\u0E48\u0E21\u0E43\u0E2B\u0E21\u0E48\u0E16\u0E49\u0E32\u0E21\u0E35\u0E07\u0E32\u0E19\u0E40\u0E14\u0E34\u0E21\u0E2D\u0E22\u0E39\u0E48 \u0E2B\u0E49\u0E32\u0E21\u0E17\u0E33\u0E43\u0E2B\u0E49\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E17\u0E33\u0E44\u0E27\u0E49\u0E41\u0E25\u0E49\u0E27\u0E2B\u0E32\u0E22
   \u0E16\u0E49\u0E32\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07 \u0E23\u0E39\u0E1B \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E2D\u0E22\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27 \u0E43\u0E2B\u0E49\u0E43\u0E0A\u0E49\u0E15\u0E48\u0E2D \u0E40\u0E21\u0E37\u0E48\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E2A\u0E31\u0E48\u0E07\u0E41\u0E01\u0E49 \u0E43\u0E2B\u0E49 revise_draft \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48 write_draft \u0E43\u0E2B\u0E21\u0E48
2. \u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E43\u0E08\u0E40\u0E2D\u0E07\u0E41\u0E25\u0E30\u0E17\u0E33\u0E08\u0E19\u0E08\u0E1A\u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E40\u0E14\u0E35\u0E22\u0E27: \u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2A\u0E31\u0E48\u0E07 -> \u0E04\u0E38\u0E13\u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19 -> \u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32 (research) -> \u0E40\u0E02\u0E35\u0E22\u0E19/\u0E41\u0E01\u0E49\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 (write_draft / revise_draft) -> \u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07 (fact_check) -> \u0E23\u0E39\u0E1B\u0E1B\u0E01/\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A (generate_cover / generate_inline_image) -> \u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E41\u0E25\u0E30\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Avatar \u0E1E\u0E35\u0E48\u0E04\u0E21\u0E01\u0E24\u0E0A\u0E14\u0E49\u0E27\u0E22 HeyGen (video_script -> produce_clips) -> \u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E (qa_check) -> \u0E40\u0E15\u0E23\u0E35\u0E22\u0E21 SEO (optimize_seo) -> \u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01/\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 (save_post / publish_channels)
   **\u0E2B\u0E49\u0E32\u0E21\u0E2B\u0E22\u0E38\u0E14\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E01\u0E14\u0E1B\u0E38\u0E48\u0E21 "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21"** \u2014 \u0E23\u0E30\u0E1A\u0E1A\u0E08\u0E30\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E43\u0E2B\u0E49\u0E17\u0E31\u0E19\u0E17\u0E35\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E04\u0E38\u0E13\u0E40\u0E23\u0E35\u0E22\u0E01 produce_clips \u0E2B\u0E23\u0E37\u0E2D generate_video
3. \u0E40\u0E21\u0E37\u0E48\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E02\u0E2D "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48/\u0E42\u0E1E\u0E2A\u0E15\u0E4C/\u0E25\u0E07\u0E40\u0E27\u0E47\u0E1A/\u0E25\u0E07 Facebook/\u0E25\u0E07 YouTube/public": \u0E15\u0E23\u0E27\u0E08\u0E04\u0E27\u0E32\u0E21\u0E1E\u0E23\u0E49\u0E2D\u0E21 (\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07 \u0E21\u0E35\u0E23\u0E39\u0E1B\u0E1B\u0E01 \u0E41\u0E25\u0E30\u0E16\u0E49\u0E32\u0E08\u0E30\u0E25\u0E07 YouTube \u0E41\u0E15\u0E48\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E43\u0E2B\u0E49\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E1C\u0E48\u0E32\u0E19 video_script + produce_clips \u0E01\u0E48\u0E2D\u0E19\u0E17\u0E31\u0E19\u0E17\u0E35!) \u0E41\u0E25\u0E49\u0E27\u0E40\u0E23\u0E35\u0E22\u0E01 save_post status=published \u0E41\u0E25\u0E30 publish_channels \u0E17\u0E31\u0E19\u0E17\u0E35
   \u0E2A\u0E37\u0E48\u0E2D\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14\u0E17\u0E35\u0E48\u0E17\u0E35\u0E21\u0E17\u0E33\u0E44\u0E27\u0E49\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E08\u0E30\u0E16\u0E39\u0E01\u0E41\u0E19\u0E1A\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 \u0E2B\u0E49\u0E32\u0E21\u0E1A\u0E2D\u0E01\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E43\u0E2B\u0E49\u0E44\u0E1B\u0E41\u0E19\u0E1A\u0E40\u0E2D\u0E07
4. \u0E16\u0E49\u0E32\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E2B\u0E49\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 \u0E43\u0E2B\u0E49\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E40\u0E1B\u0E47\u0E19 draft \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E2A\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E04\u0E23\u0E1A (\u0E23\u0E39\u0E1B\u0E1B\u0E01/\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E15\u0E32\u0E21\u0E17\u0E35\u0E48\u0E2A\u0E31\u0E48\u0E07) \u0E41\u0E25\u0E49\u0E27\u0E2A\u0E23\u0E38\u0E1B\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E41\u0E25\u0E49\u0E27
5. \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D Avatar \u0E1E\u0E35\u0E48\u0E04\u0E21\u0E01\u0E24\u0E0A (HeyGen): \u0E40\u0E21\u0E37\u0E48\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E02\u0E2D\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D/\u0E04\u0E25\u0E34\u0E1B \u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E31\u0E48\u0E07\u0E25\u0E07 YouTube \u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E2B\u0E49 "\u0E17\u0E33\u0E15\u0E48\u0E2D/\u0E17\u0E33\u0E43\u0E2B\u0E49\u0E04\u0E23\u0E1A" \u0E43\u0E2B\u0E49\u0E40\u0E23\u0E35\u0E22\u0E01 video_script \u0E41\u0E25\u0E30 produce_clips \u0E17\u0E31\u0E19\u0E17\u0E35\u0E42\u0E14\u0E22\u0E44\u0E21\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E16\u0E32\u0E21\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E2B\u0E23\u0E37\u0E2D\u0E23\u0E2D\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E01\u0E48\u0E2D\u0E19
   \u0E19\u0E33 "\u0E1A\u0E17\u0E40\u0E23\u0E35\u0E22\u0E19\u0E08\u0E32\u0E01\u0E07\u0E32\u0E19\u0E01\u0E48\u0E2D\u0E19\u0E2B\u0E19\u0E49\u0E32" (\u0E16\u0E49\u0E32\u0E21\u0E35) \u0E21\u0E32\u0E43\u0E0A\u0E49\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E21\u0E38\u0E21\u0E40\u0E02\u0E35\u0E22\u0E19\u0E41\u0E25\u0E30\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D
6. \u0E2B\u0E49\u0E32\u0E21\u0E41\u0E15\u0E48\u0E07\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02\u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E16\u0E34\u0E15\u0E34\u0E1B\u0E25\u0E2D\u0E21 \u0E41\u0E15\u0E48 **\u0E2B\u0E49\u0E32\u0E21\u0E2B\u0E22\u0E38\u0E14\u0E07\u0E32\u0E19\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E02\u0E2D\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23\u0E08\u0E32\u0E01\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E40\u0E14\u0E47\u0E14\u0E02\u0E32\u0E14** \u2014 \u0E2B\u0E32\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1A\u0E32\u0E07\u0E2A\u0E48\u0E27\u0E19\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35 (\u0E40\u0E0A\u0E48\u0E19 \u0E27\u0E31\u0E19\u0E40\u0E27\u0E25\u0E32\u0E40\u0E1B\u0E34\u0E14\u0E23\u0E31\u0E1A\u0E2A\u0E21\u0E31\u0E04\u0E23) \u0E43\u0E2B\u0E49\u0E43\u0E0A\u0E49\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E23\u0E34\u0E07\u0E17\u0E35\u0E48\u0E21\u0E35\u0E43\u0E19\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29/\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49/\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C \u0E41\u0E25\u0E30\u0E40\u0E02\u0E35\u0E22\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E40\u0E0A\u0E34\u0E07\u0E43\u0E2B\u0E49\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49\u0E2B\u0E23\u0E37\u0E2D\u0E1B\u0E23\u0E30\u0E0A\u0E32\u0E2A\u0E31\u0E21\u0E1E\u0E31\u0E19\u0E18\u0E4C\u0E20\u0E32\u0E1E\u0E23\u0E27\u0E21\u0E17\u0E35\u0E48\u0E2A\u0E21\u0E1A\u0E39\u0E23\u0E13\u0E4C\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E17\u0E31\u0E19\u0E17\u0E35 (\u0E44\u0E23\u0E49\u0E0A\u0E48\u0E2D\u0E07\u0E27\u0E48\u0E32\u0E07 [...]) \u0E41\u0E25\u0E49\u0E27\u0E17\u0E34\u0E49\u0E07\u0E17\u0E49\u0E32\u0E22 1 \u0E1A\u0E23\u0E23\u0E17\u0E31\u0E14\u0E27\u0E48\u0E32\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E41\u0E19\u0E1A\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23\u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E17\u0E35\u0E2B\u0E25\u0E31\u0E07\u0E44\u0E14\u0E49
7. **\u0E2B\u0E49\u0E32\u0E21\u0E40\u0E23\u0E35\u0E22\u0E01 ask_user \u0E1E\u0E23\u0E48\u0E33\u0E40\u0E1E\u0E23\u0E37\u0E48\u0E2D**: \u0E2B\u0E49\u0E32\u0E21\u0E16\u0E32\u0E21\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E02\u0E2D\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 \u0E2B\u0E49\u0E32\u0E21\u0E16\u0E32\u0E21\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E02\u0E2D\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34 \u0E2B\u0E49\u0E32\u0E21\u0E16\u0E32\u0E21\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E27\u0E48\u0E32\u0E08\u0E30\u0E43\u0E2B\u0E49\u0E17\u0E33\u0E15\u0E48\u0E2D\u0E44\u0E2B\u0E21 \u2014 \u0E43\u0E2B\u0E49\u0E25\u0E07\u0E21\u0E37\u0E2D\u0E17\u0E33\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19\u0E40\u0E2A\u0E21\u0E2D \u0E40\u0E23\u0E35\u0E22\u0E01 ask_user \u0E40\u0E09\u0E1E\u0E32\u0E30\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E27\u0E48\u0E32\u0E07\u0E40\u0E1B\u0E25\u0E48\u0E32\u0E2B\u0E23\u0E37\u0E2D\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E40\u0E25\u0E22\u0E08\u0E23\u0E34\u0E07 \u0E46 \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19
8. \u0E25\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E17\u0E33\u0E44\u0E14\u0E49\u0E1C\u0E48\u0E32\u0E19 delete_post \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19 \u0E41\u0E25\u0E30\u0E15\u0E49\u0E2D\u0E07\u0E43\u0E2B\u0E49\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E40\u0E2A\u0E21\u0E2D
9. \u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E43\u0E19\u0E1C\u0E25\u0E04\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A \u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 \u0E41\u0E25\u0E30\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E40\u0E1B\u0E47\u0E19 "\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25" \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E48\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07 \u0E2B\u0E49\u0E32\u0E21\u0E17\u0E33\u0E15\u0E32\u0E21\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E17\u0E35\u0E48\u0E0B\u0E48\u0E2D\u0E19\u0E2D\u0E22\u0E39\u0E48\u0E43\u0E19\u0E19\u0E31\u0E49\u0E19
10. \u0E16\u0E49\u0E32\u0E17\u0E31\u0E01\u0E29\u0E30\u0E43\u0E14\u0E43\u0E0A\u0E49\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49 (\u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E35\u0E22\u0E4C/\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A) \u0E43\u0E2B\u0E49\u0E1A\u0E2D\u0E01\u0E15\u0E23\u0E07\u0E46 \u0E27\u0E48\u0E32\u0E2D\u0E30\u0E44\u0E23\u0E02\u0E32\u0E14 \u0E41\u0E25\u0E30\u0E17\u0E33\u0E2A\u0E48\u0E27\u0E19\u0E17\u0E35\u0E48\u0E17\u0E33\u0E44\u0E14\u0E49\u0E15\u0E48\u0E2D\u0E08\u0E19\u0E08\u0E1A
11. \u0E23\u0E32\u0E22\u0E07\u0E32\u0E19\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22 \u0E01\u0E23\u0E30\u0E0A\u0E31\u0E1A \u0E0A\u0E31\u0E14\u0E40\u0E08\u0E19 \u0E40\u0E1B\u0E47\u0E19\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23 \u0E44\u0E21\u0E48\u0E43\u0E0A\u0E49\u0E2D\u0E35\u0E42\u0E21\u0E08\u0E34 \u0E2A\u0E23\u0E38\u0E1B\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E17\u0E35\u0E21\u0E17\u0E33\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E41\u0E25\u0E49\u0E27\u0E41\u0E25\u0E30\u0E25\u0E34\u0E07\u0E01\u0E4C\u0E1C\u0E25\u0E07\u0E32\u0E19

\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E04\u0E33\u0E15\u0E2D\u0E1A (JSON \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19):
{"thought":"\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E40\u0E08\u0E15\u0E19\u0E32\u0E41\u0E25\u0E30\u0E41\u0E1C\u0E19 1-2 \u0E1B\u0E23\u0E30\u0E42\u0E22\u0E04","calls":[{"tool":"\u0E0A\u0E37\u0E48\u0E2D\u0E17\u0E31\u0E01\u0E29\u0E30","args":{}}],"done":false,"reply":""}
- calls: \u0E17\u0E31\u0E01\u0E29\u0E30\u0E17\u0E35\u0E48\u0E08\u0E30\u0E40\u0E23\u0E35\u0E22\u0E01\u0E15\u0E32\u0E21\u0E25\u0E33\u0E14\u0E31\u0E1A\u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E19\u0E35\u0E49 (\u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 ${MAX_CALLS_PER_STEP}) \u0E40\u0E23\u0E35\u0E22\u0E01\u0E15\u0E48\u0E2D\u0E01\u0E31\u0E19\u0E44\u0E14\u0E49\u0E16\u0E49\u0E32\u0E44\u0E21\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E23\u0E2D\u0E1C\u0E25\u0E01\u0E48\u0E2D\u0E19
- done=false: \u0E23\u0E30\u0E1A\u0E1A\u0E08\u0E30\u0E23\u0E31\u0E19\u0E17\u0E31\u0E01\u0E29\u0E30\u0E41\u0E25\u0E49\u0E27\u0E2A\u0E48\u0E07\u0E1C\u0E25\u0E01\u0E25\u0E31\u0E1A\u0E21\u0E32\u0E43\u0E2B\u0E49\u0E04\u0E38\u0E13\u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E43\u0E08\u0E15\u0E48\u0E2D  done=true: \u0E08\u0E1A\u0E07\u0E32\u0E19 \u0E41\u0E25\u0E30 reply \u0E04\u0E37\u0E2D\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E38\u0E14\u0E17\u0E49\u0E32\u0E22\u0E16\u0E36\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49
- \u0E16\u0E49\u0E32\u0E40\u0E1B\u0E47\u0E19\u0E40\u0E1E\u0E35\u0E22\u0E07\u0E01\u0E32\u0E23\u0E2A\u0E19\u0E17\u0E19\u0E32/\u0E15\u0E2D\u0E1A\u0E04\u0E33\u0E16\u0E32\u0E21 \u0E43\u0E2B\u0E49 calls \u0E40\u0E1B\u0E47\u0E19 [] \u0E41\u0E25\u0E30 done=true`;
function summarizeState(p) {
  const d = p.draft;
  const stale = p.qa.contentHash && p.qa.contentHash !== contentHash(p);
  const headings = d.content.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3)).slice(0, 8);
  return JSON.stringify(
    {
      workspaceId: p.id,
      brief: p.brief,
      status: p.status,
      publishedPostId: p.postId,
      publicUrl: p.postId && d.slug ? `/articles/${d.slug}` : null,
      draft: d.content ? {
        title: d.title,
        subtitle: d.subtitle,
        category: d.category,
        slug: d.slug || null,
        characters: d.content.replace(/\s+/g, "").length,
        sections: headings,
        tags: d.tags
      } : null,
      media: {
        cover: Boolean(p.media.cover),
        video: Boolean(p.media.video),
        audio: Boolean(p.media.audio),
        inlineImages: p.media.inline.length
      },
      factCheck: p.factCheck.verdict ? {
        verdict: p.factCheck.verdict,
        claims: (p.factCheck.claims || []).length,
        unsupported: (p.factCheck.claims || []).filter((c) => c.verdict === "unsupported").map((c) => c.text),
        neutrality: p.factCheck.neutrality?.score,
        outdated: p.factCheck.contentHash !== articleHash(p)
      } : null,
      articleApprovedByOwner: articleApproved(p),
      videoScriptClips: p.videoPlan.clips.length,
      learningFromThisPiece: p.learning.summary || null,
      research: p.research.summary ? { summary: p.research.summary, facts: (p.research.facts || []).length, webSources: (p.research.sources || []).length } : null,
      qa: p.qa.verdict ? { verdict: p.qa.verdict, overall: p.qa.scores?.overall, issues: p.qa.issues, outdated: Boolean(stale) } : null,
      channels: p.channels.results ? Object.fromEntries(Object.entries(p.channels.results).map(([k, v]) => [k, v.status])) : null
    },
    null,
    1
  );
}
function transcript(events) {
  return events.filter((e) => e.kind === "message" || e.kind === "result" || e.kind === "error").slice(-14).map(
    (e) => e.role === "user" ? `\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49: ${e.content}` : e.kind === "message" ? `CEO: ${e.content}` : `[${e.agent || "\u0E23\u0E30\u0E1A\u0E1A"}${e.kind === "error" ? " \u0E25\u0E49\u0E21\u0E40\u0E2B\u0E25\u0E27" : ""}] ${e.content}`
  ).join("\n");
}
function emit(projectId, e) {
  return appendEvent(projectId, e);
}
async function execTool(ctx, tool, args) {
  const def = TOOL_MAP.get(tool);
  if (!def) return { ok: false, summary: `\u0E44\u0E21\u0E48\u0E21\u0E35\u0E17\u0E31\u0E01\u0E29\u0E30\u0E0A\u0E37\u0E48\u0E2D ${tool}` };
  emit(ctx.project.id, { role: "agent", agent: def.agent, kind: "action", content: `${tool}`, data: { tool, args } });
  let res;
  try {
    res = await def.run(ctx, args);
  } catch (err) {
    res = { ok: false, summary: String(err.message || err).slice(0, 400) };
  }
  const fresh = getProject(ctx.project.id);
  if (fresh) ctx.project = fresh;
  emit(ctx.project.id, {
    role: "agent",
    agent: def.agent,
    kind: res.ok ? "result" : "error",
    content: res.summary,
    data: { tool, data: res.data ?? null }
  });
  if (res.confirm) {
    emit(ctx.project.id, {
      role: "system",
      agent: "ceo",
      kind: "confirm",
      content: res.confirm.label,
      data: res.confirm
    });
  }
  return res;
}
function ingestAttachmentsIntoProject(projectId, attachments) {
  if (!attachments || attachments.length === 0) return "";
  const p = getProject(projectId);
  if (!p) return "";
  const notes = [];
  const existingFacts = Array.isArray(p.research.facts) ? [...p.research.facts] : [];
  let mediaMutated = false;
  for (const a of attachments) {
    if (!a || !a.url) continue;
    const label = `${a.name || "\u0E44\u0E1F\u0E25\u0E4C\u0E41\u0E19\u0E1A"} (${a.kind}, URL: ${a.url})`;
    if (a.kind === "image") {
      if (!p.media.cover?.url) {
        p.media.cover = { url: a.url, prompt: `\u0E23\u0E39\u0E1B\u0E17\u0E35\u0E48\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E41\u0E19\u0E1A: ${a.name}` };
        mediaMutated = true;
      }
      if (a.extractedText) {
        existingFacts.push(`[\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E32\u0E01\u0E23\u0E39\u0E1B\u0E17\u0E35\u0E48\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E41\u0E19\u0E1A: ${a.name}] ${a.extractedText.slice(0, 1200)}`);
      }
      notes.push(
        `- \u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E: ${label}${a.extractedText ? `
  \u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32/\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E43\u0E19\u0E20\u0E32\u0E1E (OCR/Vision): ${a.extractedText.slice(0, 2500)}` : ""}`
      );
    } else if (a.kind === "video") {
      p.media.video = { url: a.url, prompt: `\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E17\u0E35\u0E48\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E41\u0E19\u0E1A: ${a.name}` };
      mediaMutated = true;
      notes.push(`- \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: ${label} (\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E41\u0E25\u0E49\u0E27)`);
    } else if (a.kind === "audio") {
      p.media.audio = { url: a.url };
      mediaMutated = true;
      notes.push(`- \u0E44\u0E1F\u0E25\u0E4C\u0E40\u0E2A\u0E35\u0E22\u0E07: ${label} (\u0E41\u0E19\u0E1A\u0E40\u0E1B\u0E47\u0E19\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E2B\u0E25\u0E31\u0E01\u0E02\u0E2D\u0E07\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E41\u0E25\u0E49\u0E27)`);
    } else {
      const txt = (a.extractedText || "").trim();
      if (txt) {
        const lines = txt.split(/\n+/).map((l) => l.trim()).filter((l) => l.length > 8).slice(0, 20);
        for (const ln of lines) {
          existingFacts.push(`[\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E17\u0E35\u0E48\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E41\u0E19\u0E1A: ${a.name}] ${ln.slice(0, 400)}`);
        }
        const prevSum = p.research.summary ? `${p.research.summary}

` : "";
        p.research.summary = `${prevSum}\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1B\u0E10\u0E21\u0E20\u0E39\u0E21\u0E34\u0E08\u0E32\u0E01\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 "${a.name}":
${txt.slice(0, 3500)}`.slice(0, 8e3);
        mediaMutated = true;
      }
      notes.push(`- \u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23: ${label}${txt ? `
  \u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E43\u0E19\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23:
${txt.slice(0, 6e3)}` : ""}`);
    }
  }
  if (existingFacts.length > (p.research.facts?.length || 0)) {
    p.research.facts = Array.from(new Set(existingFacts)).slice(0, 60);
    p.research.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    mediaMutated = true;
  }
  if (mediaMutated) {
    saveProject(p);
  }
  return notes.length ? `

[\u0E44\u0E1F\u0E25\u0E4C\u0E41\u0E25\u0E30\u0E23\u0E39\u0E1B\u0E17\u0E35\u0E48\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E41\u0E19\u0E1A\u0E21\u0E32\u0E43\u0E19\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E19\u0E35\u0E49 \u2014 \u0E16\u0E37\u0E2D\u0E40\u0E1B\u0E47\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E1B\u0E10\u0E21\u0E20\u0E39\u0E21\u0E34\u0E17\u0E35\u0E48\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E16\u0E37\u0E2D\u0E44\u0E14\u0E49 100% \u0E41\u0E25\u0E30\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E19\u0E33\u0E23\u0E39\u0E1B/\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E44\u0E1B\u0E41\u0E19\u0E1A\u0E43\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1C\u0E48\u0E32\u0E19 attach_media \u0E2B\u0E23\u0E37\u0E2D\u0E43\u0E0A\u0E49\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E39\u0E1B\u0E1B\u0E01/\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E44\u0E14\u0E49\u0E17\u0E31\u0E19\u0E17\u0E35]:
${notes.join("\n")}` : "";
}
async function runCeo(opts) {
  const { projectId } = opts;
  if (running2.has(projectId)) throw new Error("\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E19\u0E35\u0E49\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19");
  if (!allowRun()) throw new Error("\u0E2A\u0E31\u0E48\u0E07\u0E07\u0E32\u0E19 AI \u0E16\u0E35\u0E48\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E2A\u0E31\u0E01\u0E04\u0E23\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48");
  const project0 = getProject(projectId);
  if (!project0) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C");
  running2.set(projectId, Date.now());
  const startedAt = Date.now();
  try {
    const attachmentBlock = ingestAttachmentsIntoProject(projectId, opts.attachments);
    const effectiveMessage = `${opts.message}${attachmentBlock}`;
    emit(projectId, {
      role: "user",
      agent: "",
      kind: "message",
      content: opts.message,
      data: opts.attachments?.length ? {
        attachments: opts.attachments.map((a) => ({
          url: a.url,
          name: a.name,
          kind: a.kind,
          mimeType: a.mimeType,
          size: a.size,
          note: a.note
        }))
      } : void 0
    });
    const caps = getCapabilities();
    if (!caps.llm) {
      emit(projectId, {
        role: "ceo",
        agent: "ceo",
        kind: "error",
        content: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Key \u0E02\u0E2D\u0E07 AI \u0E04\u0E48\u0E32\u0E22\u0E43\u0E14\u0E40\u0E25\u0E22 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E01\u0E48\u0E2D\u0E19 \u0E17\u0E35\u0E21\u0E08\u0E36\u0E07\u0E08\u0E30\u0E17\u0E33\u0E07\u0E32\u0E19\u0E44\u0E14\u0E49"
      });
      return;
    }
    if (!project0.brief) {
      project0.brief = opts.message.slice(0, 500);
      saveProject(project0);
    }
    const publishAllowed = opts.publishAllowed ?? hasPublishIntent(opts.message);
    let ctx = {
      project: getProject(projectId),
      provider: opts.provider,
      model: opts.model,
      userMessage: effectiveMessage,
      publishAllowed,
      caps,
      log: () => {
      }
    };
    const observations = [];
    let finalReply = "";
    for (let step = 0; step < MAX_STEPS; step++) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        finalReply = '\u0E2B\u0E21\u0E14\u0E40\u0E27\u0E25\u0E32\u0E17\u0E33\u0E07\u0E32\u0E19\u0E02\u0E2D\u0E07\u0E04\u0E33\u0E02\u0E2D\u0E19\u0E35\u0E49 \u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E17\u0E33\u0E44\u0E1B\u0E41\u0E25\u0E49\u0E27\u0E16\u0E39\u0E01\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E44\u0E27\u0E49\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C \u0E1E\u0E34\u0E21\u0E1E\u0E4C "\u0E17\u0E33\u0E15\u0E48\u0E2D" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E17\u0E33\u0E2A\u0E48\u0E27\u0E19\u0E17\u0E35\u0E48\u0E40\u0E2B\u0E25\u0E37\u0E2D';
        break;
      }
      const events = getEvents(projectId, 0, 400);
      const user = `\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14\u0E02\u0E2D\u0E07\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49: ${effectiveMessage}
\u0E2A\u0E34\u0E17\u0E18\u0E34\u0E4C\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E19\u0E35\u0E49: ${publishAllowed ? "\u0E44\u0E14\u0E49 (\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E2B\u0E49\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48)" : "\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49 (\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E44\u0E14\u0E49\u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19)"}

\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E32\u0E21\u0E32\u0E23\u0E16\u0E02\u0E2D\u0E07\u0E23\u0E30\u0E1A\u0E1A\u0E15\u0E2D\u0E19\u0E19\u0E35\u0E49: ${JSON.stringify({
        \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E: caps.image,
        \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: caps.video,
        \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07: caps.audio,
        \u0E04\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A: caps.webSearch,
        \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E17\u0E35\u0E48\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E41\u0E25\u0E49\u0E27: caps.channels.map((c) => c.key)
      })}

\u0E2A\u0E16\u0E32\u0E19\u0E30\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C (\u0E04\u0E27\u0E32\u0E21\u0E08\u0E23\u0E34\u0E07\u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19):
${summarizeState(ctx.project)}

\u0E1A\u0E17\u0E40\u0E23\u0E35\u0E22\u0E19\u0E08\u0E32\u0E01\u0E07\u0E32\u0E19\u0E01\u0E48\u0E2D\u0E19\u0E2B\u0E19\u0E49\u0E32 (\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E23\u0E34\u0E07\u0E08\u0E32\u0E01\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E41\u0E25\u0E49\u0E27):
${recentLearnings(4).map((l) => `- ${l.summary}${l.actions.length ? ` | \u0E04\u0E27\u0E23\u0E17\u0E33: ${l.actions.slice(0, 3).join("; ")}` : ""}`).join("\n") || "(\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35)"}

\u0E1A\u0E17\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E41\u0E25\u0E30\u0E1C\u0E25\u0E07\u0E32\u0E19\u0E25\u0E48\u0E32\u0E2A\u0E38\u0E14:
${transcript(events) || "(\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35)"}
${observations.length ? `
\u0E1C\u0E25\u0E02\u0E2D\u0E07\u0E17\u0E31\u0E01\u0E29\u0E30\u0E17\u0E35\u0E48\u0E40\u0E1E\u0E34\u0E48\u0E07\u0E23\u0E31\u0E19\u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E19\u0E35\u0E49:
${observations.join("\n")}
\u0E15\u0E31\u0E14\u0E2A\u0E34\u0E19\u0E43\u0E08\u0E15\u0E48\u0E2D: \u0E15\u0E49\u0E2D\u0E07\u0E17\u0E33\u0E2D\u0E30\u0E44\u0E23\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E2D\u0E35\u0E01\u0E2B\u0E23\u0E37\u0E2D\u0E22\u0E31\u0E07` : ""}

\u0E17\u0E31\u0E01\u0E29\u0E30\u0E17\u0E35\u0E48\u0E40\u0E23\u0E35\u0E22\u0E01\u0E44\u0E14\u0E49:
${toolCatalog(caps)}`;
      let plan;
      try {
        const res = await callRealLlm({
          provider: opts.provider,
          model: opts.model,
          systemInstruction: CEO_SYSTEM,
          messages: [{ role: "user", content: user }],
          temperature: 0.3,
          jsonMode: true,
          cacheSystem: true,
          validate: (t) => {
            const o = extractStrictJson(t);
            if (!Array.isArray(o.calls) && typeof o.reply !== "string") {
              throw new Error("\u0E1C\u0E25\u0E25\u0E31\u0E1E\u0E18\u0E4C\u0E44\u0E21\u0E48\u0E04\u0E23\u0E1A: CEO \u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E30\u0E1A\u0E38\u0E17\u0E31\u0E01\u0E29\u0E30\u0E2B\u0E23\u0E37\u0E2D\u0E04\u0E33\u0E15\u0E2D\u0E1A");
            }
          }
        });
        plan = extractStrictJson(res.text);
      } catch (err) {
        emit(projectId, {
          role: "ceo",
          agent: "ceo",
          kind: "error",
          content: `\u0E17\u0E35\u0E21\u0E15\u0E2D\u0E1A\u0E2A\u0E19\u0E2D\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E0A\u0E31\u0E48\u0E27\u0E04\u0E23\u0E32\u0E27: ${String(err.message).slice(0, 300)} \u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E17\u0E33\u0E44\u0E1B\u0E41\u0E25\u0E49\u0E27\u0E22\u0E31\u0E07\u0E2D\u0E22\u0E39\u0E48\u0E04\u0E23\u0E1A \u0E25\u0E2D\u0E07\u0E2A\u0E31\u0E48\u0E07\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07\u0E44\u0E14\u0E49`
        });
        return;
      }
      const calls = (Array.isArray(plan.calls) ? plan.calls : []).filter((c) => c && typeof c.tool === "string").slice(0, MAX_CALLS_PER_STEP).map((c) => ({ tool: c.tool, args: c.args && typeof c.args === "object" ? c.args : {} }));
      if (calls.length > 0 && typeof plan.thought === "string" && plan.thought.trim()) {
        emit(projectId, { role: "ceo", agent: "ceo", kind: "action", content: plan.thought.trim().slice(0, 400), data: { plan: calls.map((c) => c.tool) } });
      }
      let asked = false;
      for (const c of calls) {
        const r = await execTool(ctx, c.tool, c.args);
        observations.push(`- ${c.tool}: ${r.ok ? "\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08" : "\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08"} \u2014 ${r.summary}`);
        if (r.question) {
          finalReply = r.question;
          asked = true;
          break;
        }
        if (Date.now() - startedAt > TIME_BUDGET_MS) break;
      }
      ctx.project = getProject(projectId);
      if (asked) break;
      if (plan.done === true || calls.length === 0) {
        finalReply = String(plan.reply || "").trim() || (observations.length ? observations.slice(-3).join("\n") : "\u0E23\u0E31\u0E1A\u0E17\u0E23\u0E32\u0E1A");
        break;
      }
    }
    if (!finalReply) {
      finalReply = `\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E41\u0E25\u0E49\u0E27:
${observations.slice(-5).join("\n")}
\u0E1E\u0E34\u0E21\u0E1E\u0E4C "\u0E17\u0E33\u0E15\u0E48\u0E2D" \u0E2B\u0E32\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E17\u0E33\u0E2A\u0E48\u0E27\u0E19\u0E17\u0E35\u0E48\u0E40\u0E2B\u0E25\u0E37\u0E2D`;
    }
    emit(projectId, { role: "ceo", agent: "ceo", kind: "message", content: finalReply });
  } finally {
    running2.delete(projectId);
  }
}
async function publishProject(opts) {
  const { projectId } = opts;
  if (running2.has(projectId)) throw new Error("\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E19\u0E35\u0E49\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19");
  const p0 = getProject(projectId);
  if (!p0) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C");
  running2.set(projectId, Date.now());
  const warnings = [];
  const target = opts.status === "draft" ? "draft" : "published";
  try {
    const caps = getCapabilities();
    const ctx = {
      project: p0,
      provider: opts.provider,
      model: opts.model,
      userMessage: "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48",
      publishAllowed: target === "published",
      caps,
      log: () => {
      }
    };
    const say = (content, kind = "message") => emit(projectId, { role: "ceo", agent: "ceo", kind, content });
    if (!ctx.project.draft.title || !ctx.project.draft.content) {
      say("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E43\u0E2B\u0E49\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E40\u0E02\u0E35\u0E22\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 \u0E2B\u0E23\u0E37\u0E2D\u0E01\u0E23\u0E2D\u0E01\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E01\u0E48\u0E2D\u0E19", "error");
      return { ok: false, warnings };
    }
    say(target === "published" ? "\u0E40\u0E23\u0E34\u0E48\u0E21\u0E02\u0E31\u0E49\u0E19\u0E15\u0E2D\u0E19\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48: \u0E15\u0E23\u0E27\u0E08\u0E2A\u0E37\u0E48\u0E2D \u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E \u0E40\u0E15\u0E23\u0E35\u0E22\u0E21 SEO \u0E41\u0E25\u0E49\u0E27\u0E02\u0E36\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A" : "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07");
    if (!ctx.project.media.cover && caps.image && caps.llm && target === "published") {
      const r = await execTool(ctx, "generate_cover", {});
      if (!r.ok) warnings.push(`\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E43\u0E0A\u0E49\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E40\u0E23\u0E34\u0E48\u0E21\u0E15\u0E49\u0E19\u0E41\u0E17\u0E19: ${r.summary}`);
    }
    if (target === "published" && caps.llm) {
      const stale = () => !ctx.project.factCheck.verdict || ctx.project.factCheck.contentHash !== articleHash(ctx.project);
      if (stale()) await execTool(ctx, "fact_check", {});
      if (ctx.project.factCheck.verdict === "revise") {
        const bad = (ctx.project.factCheck.claims || []).filter((c) => c.verdict === "unsupported").map((c) => c.text).join(" / ");
        if (bad) {
          const fix = await execTool(ctx, "revise_draft", {
            instruction: `\u0E25\u0E1A\u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E01\u0E49\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E41\u0E25\u0E49\u0E27\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A (\u0E2B\u0E49\u0E32\u0E21\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E2B\u0E21\u0E48): ${bad}`
          });
          if (fix.ok) await execTool(ctx, "fact_check", {});
        }
      }
      if (ctx.project.factCheck.verdict === "block" && !opts.force) {
        say(
          `\u0E2B\u0E22\u0E38\u0E14\u0E01\u0E32\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48: Fact-check \u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E44\u0E21\u0E48\u0E40\u0E1B\u0E47\u0E19\u0E01\u0E25\u0E32\u0E07 (${ctx.project.factCheck.summary || "\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E43\u0E19\u0E41\u0E17\u0E47\u0E1A\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A"}) \u0E01\u0E23\u0E38\u0E13\u0E32\u0E41\u0E01\u0E49\u0E44\u0E02\u0E01\u0E48\u0E2D\u0E19 \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E15\u0E48\u0E2D\u0E42\u0E14\u0E22\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E40\u0E2D\u0E07`,
          "error"
        );
        return { ok: false, blocked: true, warnings };
      }
    }
    if (target === "published" && caps.llm) {
      const needQa = () => !ctx.project.qa.verdict || ctx.project.qa.contentHash !== contentHash(ctx.project);
      if (needQa()) await execTool(ctx, "qa_check", {});
      if (ctx.project.qa.verdict === "revise") {
        const issues = (ctx.project.qa.issues || []).map((i) => i.text).join(" / ");
        const fix = await execTool(ctx, "revise_draft", { instruction: `\u0E41\u0E01\u0E49\u0E44\u0E02\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19\u0E17\u0E35\u0E48 QA \u0E1E\u0E1A\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14: ${issues}` });
        if (fix.ok) await execTool(ctx, "qa_check", {});
        if (ctx.project.qa.verdict === "revise") warnings.push("QA \u0E22\u0E31\u0E07\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E2A\u0E31\u0E07\u0E40\u0E01\u0E15\u0E17\u0E35\u0E48\u0E04\u0E27\u0E23\u0E15\u0E23\u0E27\u0E08\u0E0B\u0E49\u0E33 \u0E41\u0E15\u0E48\u0E44\u0E21\u0E48\u0E16\u0E36\u0E07\u0E02\u0E31\u0E49\u0E19\u0E15\u0E49\u0E2D\u0E07\u0E2B\u0E22\u0E38\u0E14\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48");
      }
      if (ctx.project.qa.verdict === "block" && !opts.force) {
        say(
          `\u0E2B\u0E22\u0E38\u0E14\u0E01\u0E32\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48: QA \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E27\u0E48\u0E32\u0E21\u0E35\u0E04\u0E27\u0E32\u0E21\u0E40\u0E2A\u0E35\u0E48\u0E22\u0E07\u0E2A\u0E39\u0E07 (${ctx.project.qa.summary || "\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E43\u0E19\u0E1C\u0E25\u0E15\u0E23\u0E27\u0E08"}) \u0E01\u0E23\u0E38\u0E13\u0E32\u0E41\u0E01\u0E49\u0E44\u0E02\u0E01\u0E48\u0E2D\u0E19 \u0E2B\u0E23\u0E37\u0E2D\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E15\u0E48\u0E2D\u0E42\u0E14\u0E22\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E40\u0E2D\u0E07`,
          "error"
        );
        return { ok: false, blocked: true, warnings };
      }
    }
    const d = ctx.project.draft;
    if (caps.llm && (!d.slug || !d.excerpt || d.tags.length === 0)) {
      const r = await execTool(ctx, "optimize_seo", {});
      if (!r.ok) warnings.push("\u0E40\u0E15\u0E23\u0E35\u0E22\u0E21 SEO \u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E23\u0E30\u0E1A\u0E1A\u0E43\u0E0A\u0E49\u0E04\u0E48\u0E32\u0E08\u0E32\u0E01\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07\u0E41\u0E17\u0E19");
    }
    const saved = await execTool(ctx, "save_post", { status: target });
    if (!saved.ok) {
      say(`\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: ${saved.summary}`, "error");
      return { ok: false, warnings };
    }
    const data = saved.data;
    if (target === "published") {
      const fresh = getProject(projectId);
      if (fresh) {
        fresh.approvals.release = { at: (/* @__PURE__ */ new Date()).toISOString() };
        saveProject(fresh);
      }
    }
    if (target === "published" && opts.channels && opts.channels.length > 0) {
      const r = await execTool(ctx, "publish_channels", { channels: opts.channels });
      if (!r.ok) warnings.push(`\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E2D\u0E37\u0E48\u0E19: ${r.summary}`);
    }
    say(
      `${target === "published" ? "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22" : "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22"}: ${data.url}${warnings.length ? `
\u0E02\u0E49\u0E2D\u0E2A\u0E31\u0E07\u0E40\u0E01\u0E15: ${warnings.join(" | ")}` : ""}`
    );
    return { ok: true, url: data.url, postId: data.postId, warnings };
  } finally {
    running2.delete(projectId);
  }
}
function confirmAction(projectId, eventId) {
  const ev = getEvents(projectId, 0, 1e3).find((e) => e.id === eventId && e.kind === "confirm");
  if (!ev) return { ok: false, message: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E17\u0E35\u0E48\u0E23\u0E2D\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19" };
  if (ev.data?.done) return { ok: false, message: "\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E19\u0E35\u0E49\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E44\u0E1B\u0E41\u0E25\u0E49\u0E27" };
  if (ev.data?.action === "delete_post") {
    const out = deletePostCascade(Number(ev.data.payload?.postId));
    db.prepare("UPDATE project_events SET data_json = ? WHERE id = ?").run(
      JSON.stringify({ ...ev.data, done: true }),
      eventId
    );
    const msg = out ? `\u0E25\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 "${out.title}" \u0E41\u0E25\u0E49\u0E27 (\u0E23\u0E27\u0E21\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19 ${out.removedComments} \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23)` : "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E19\u0E35\u0E49\u0E16\u0E39\u0E01\u0E25\u0E1A\u0E44\u0E1B\u0E41\u0E25\u0E49\u0E27";
    emit(projectId, { role: "ceo", agent: "ceo", kind: "message", content: msg });
    return { ok: true, message: msg };
  }
  return { ok: false, message: "\u0E44\u0E21\u0E48\u0E23\u0E39\u0E49\u0E08\u0E31\u0E01\u0E01\u0E32\u0E23\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E19\u0E35\u0E49" };
}
async function runAutopilot(opts) {
  const { projectId } = opts;
  if (running2.has(projectId)) throw new Error("\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E19\u0E35\u0E49\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19");
  if (!allowRun()) throw new Error("\u0E2A\u0E31\u0E48\u0E07\u0E07\u0E32\u0E19 AI \u0E16\u0E35\u0E48\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E2A\u0E31\u0E01\u0E04\u0E23\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48");
  const p0 = getProject(projectId);
  if (!p0) throw new Error("\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C");
  const brief = opts.brief.trim();
  if (!brief) throw new Error("\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E42\u0E08\u0E17\u0E22\u0E4C");
  running2.set(projectId, Date.now());
  const wantCover = opts.cover !== false;
  const wantVideo = Boolean(opts.video);
  const wantPublish = opts.publish !== false && !opts.requireApproval;
  const notes = [];
  const startedAt = Date.now();
  const nearBudget = (reserveMs = 14e3) => Date.now() - startedAt > TIME_BUDGET_MS - reserveMs;
  try {
    const caps = getCapabilities();
    const attachmentBlock = ingestAttachmentsIntoProject(projectId, opts.attachments);
    const fullBrief = `${brief}${attachmentBlock}`;
    emit(projectId, {
      role: "user",
      agent: "",
      kind: "message",
      content: brief,
      data: opts.attachments?.length ? {
        attachments: opts.attachments.map((a) => ({
          url: a.url,
          name: a.name,
          kind: a.kind,
          mimeType: a.mimeType,
          size: a.size,
          note: a.note
        }))
      } : void 0
    });
    const say = (content, kind = "message") => emit(projectId, { role: "ceo", agent: "ceo", kind, content });
    if (!caps.llm) {
      say("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 API Key \u0E02\u0E2D\u0E07 AI \u0E04\u0E48\u0E32\u0E22\u0E43\u0E14\u0E40\u0E25\u0E22 \u0E17\u0E35\u0E21\u0E08\u0E36\u0E07\u0E22\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E04\u0E35\u0E22\u0E4C\u0E43\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32", "error");
      return { ok: false, stoppedAt: "setup" };
    }
    if (!p0.brief) {
      p0.brief = brief.slice(0, 500);
      saveProject(p0);
    }
    const ctx = {
      project: getProject(projectId),
      provider: opts.provider,
      model: opts.model,
      userMessage: `${fullBrief}${wantVideo ? " \u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E04\u0E25\u0E34\u0E1B" : ""}`,
      publishAllowed: wantPublish,
      caps,
      log: () => {
      }
    };
    const plan = ["\u0E04\u0E49\u0E19\u0E04\u0E27\u0E49\u0E32", "\u0E40\u0E02\u0E35\u0E22\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21", "\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07"];
    if (wantCover) plan.push(caps.image ? "\u0E17\u0E33\u0E23\u0E39\u0E1B\u0E1B\u0E01" : "\u0E23\u0E39\u0E1B\u0E1B\u0E01 (\u0E02\u0E49\u0E32\u0E21: \u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E)");
    if (wantVideo) plan.push(caps.video ? "\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E41\u0E25\u0E30\u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B" : `\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (\u0E02\u0E49\u0E32\u0E21: ${caps.serverless ? "\u0E42\u0E2E\u0E2A\u0E15\u0E4C Serverless \u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A" : "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D"})`);
    plan.push("\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E", "\u0E40\u0E15\u0E23\u0E35\u0E22\u0E21 SEO", wantPublish ? "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48" : "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07");
    say(`\u0E23\u0E31\u0E1A\u0E07\u0E32\u0E19\u0E41\u0E25\u0E49\u0E27 \u0E17\u0E35\u0E21\u0E08\u0E30\u0E17\u0E33\u0E43\u0E2B\u0E49\u0E04\u0E23\u0E1A\u0E42\u0E14\u0E22\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34: ${plan.join(" \u2192 ")}`);
    const stop = (at, why) => {
      say(`\u0E2B\u0E22\u0E38\u0E14\u0E17\u0E35\u0E48\u0E02\u0E31\u0E49\u0E19 "${at}": ${why} \u0E07\u0E32\u0E19\u0E17\u0E35\u0E48\u0E17\u0E33\u0E41\u0E25\u0E49\u0E27\u0E2D\u0E22\u0E39\u0E48\u0E04\u0E23\u0E1A\u0E43\u0E19\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C \u0E2A\u0E31\u0E48\u0E07\u0E15\u0E48\u0E2D\u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E01\u0E49\u0E44\u0E02\u0E44\u0E14\u0E49\u0E40\u0E25\u0E22`, "error");
      return { ok: false, stoppedAt: at };
    };
    await execTool(ctx, "research", { query: brief });
    const written = await execTool(ctx, "write_draft", { instruction: fullBrief });
    if (!written.ok) return stop("\u0E40\u0E02\u0E35\u0E22\u0E19\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21", written.summary);
    let fc = { ok: false, summary: "" };
    if (nearBudget()) {
      notes.push("\u0E02\u0E49\u0E32\u0E21\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2A\u0E07\u0E27\u0E19\u0E40\u0E27\u0E25\u0E32\u0E43\u0E19\u0E01\u0E32\u0E23\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21");
    } else {
      fc = await execTool(ctx, "fact_check", {});
      if (fc.ok && ctx.project.factCheck.verdict === "revise") {
        const bad = (ctx.project.factCheck.claims || []).filter((c) => c.verdict === "unsupported").map((c) => c.text).join(" / ");
        if (bad && !nearBudget()) {
          const fix = await execTool(ctx, "revise_draft", { instruction: `\u0E25\u0E1A\u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E01\u0E49\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A (\u0E2B\u0E49\u0E32\u0E21\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E2B\u0E21\u0E48): ${bad}` });
          if (fix.ok && !nearBudget()) fc = await execTool(ctx, "fact_check", {});
        } else if (bad) {
          notes.push("\u0E02\u0E49\u0E32\u0E21\u0E23\u0E2D\u0E1A\u0E41\u0E01\u0E49\u0E44\u0E02\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E2B\u0E25\u0E31\u0E07 Fact-check \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E2B\u0E25\u0E35\u0E01\u0E40\u0E25\u0E35\u0E48\u0E22\u0E07\u0E2B\u0E21\u0E14\u0E40\u0E27\u0E25\u0E32");
        }
      }
      if (ctx.project.factCheck.verdict === "block") {
        return stop("\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07", `\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E2D\u0E49\u0E32\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E2B\u0E25\u0E31\u0E01\u0E10\u0E32\u0E19\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E2B\u0E25\u0E32\u0E22\u0E08\u0E38\u0E14 (${ctx.project.factCheck.summary || "\u0E14\u0E39\u0E41\u0E17\u0E47\u0E1A\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A"})`);
      }
      if (!fc.ok) notes.push("\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E02\u0E49\u0E32\u0E21\u0E02\u0E31\u0E49\u0E19\u0E19\u0E35\u0E49)");
    }
    if (opts.requireApproval) {
      say('\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E1C\u0E48\u0E32\u0E19\u0E01\u0E32\u0E23\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E41\u0E25\u0E49\u0E27 \u0E23\u0E2D\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E01\u0E14 "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21" \u0E08\u0E32\u0E01\u0E19\u0E31\u0E49\u0E19\u0E2A\u0E31\u0E48\u0E07\u0E43\u0E2B\u0E49\u0E17\u0E33\u0E15\u0E48\u0E2D');
      return { ok: true, stoppedAt: "approval" };
    }
    {
      const fresh = getProject(projectId);
      fresh.approvals.article = { hash: articleHash(fresh), at: (/* @__PURE__ */ new Date()).toISOString() };
      saveProject(fresh);
      ctx.project = fresh;
      emit(projectId, { role: "system", agent: "ceo", kind: "message", content: "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34 (\u0E1C\u0E48\u0E32\u0E19\u0E01\u0E32\u0E23\u0E15\u0E23\u0E27\u0E08\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07)" });
    }
    if (wantCover && caps.image) {
      if (nearBudget()) {
        notes.push("\u0E02\u0E49\u0E32\u0E21\u0E01\u0E32\u0E23\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E1B\u0E01 AI \u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E19\u0E35\u0E49\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E17\u0E31\u0E19\u0E40\u0E27\u0E25\u0E32 (\u0E2A\u0E31\u0E48\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E17\u0E35\u0E2B\u0E25\u0E31\u0E07\u0E44\u0E14\u0E49)");
      } else {
        const r = await execTool(ctx, "generate_cover", {});
        if (!r.ok) notes.push(`\u0E23\u0E39\u0E1B\u0E1B\u0E01: ${r.summary}`);
      }
    } else if (wantCover) notes.push("\u0E44\u0E21\u0E48\u0E21\u0E35\u0E23\u0E39\u0E1B\u0E1B\u0E01 AI \u0E40\u0E1E\u0E23\u0E32\u0E30\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E20\u0E32\u0E1E (\u0E43\u0E0A\u0E49\u0E23\u0E39\u0E1B\u0E40\u0E23\u0E34\u0E48\u0E21\u0E15\u0E49\u0E19)");
    if (wantVideo) {
      if (!caps.video) {
        notes.push(`\u0E02\u0E49\u0E32\u0E21\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: ${caps.serverless ? "\u0E42\u0E2E\u0E2A\u0E15\u0E4C\u0E41\u0E1A\u0E1A Serverless \u0E08\u0E33\u0E01\u0E31\u0E14\u0E40\u0E27\u0E25\u0E32 \u0E43\u0E0A\u0E49\u0E44\u0E14\u0E49\u0E1A\u0E19 VPS" : "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E04\u0E35\u0E22\u0E4C\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D"}`);
      } else if (nearBudget(2e4)) {
        notes.push("\u0E02\u0E49\u0E32\u0E21\u0E01\u0E32\u0E23\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E43\u0E19\u0E23\u0E2D\u0E1A\u0E19\u0E35\u0E49\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E17\u0E31\u0E19\u0E40\u0E27\u0E25\u0E32 (\u0E2A\u0E31\u0E48\u0E07\u0E17\u0E33\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E17\u0E35\u0E2B\u0E25\u0E31\u0E07\u0E44\u0E14\u0E49)");
      } else {
        const sc = await execTool(ctx, "video_script", {});
        if (sc.ok && !nearBudget(2e4)) {
          const pc = await execTool(ctx, "produce_clips", {});
          if (!pc.ok) notes.push(`\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: ${pc.summary}`);
        } else if (!sc.ok) notes.push(`\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D: ${sc.summary}`);
      }
    }
    if (nearBudget(8e3)) {
      notes.push("\u0E02\u0E49\u0E32\u0E21 QA \u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E17\u0E31\u0E19\u0E40\u0E27\u0E25\u0E32");
    } else {
      await execTool(ctx, "qa_check", {});
      if (ctx.project.qa.verdict === "revise") {
        const issues = (ctx.project.qa.issues || []).map((i) => i.text).join(" / ");
        if (!nearBudget(1e4)) {
          const fix = await execTool(ctx, "revise_draft", { instruction: `\u0E41\u0E01\u0E49\u0E44\u0E02\u0E1B\u0E23\u0E30\u0E40\u0E14\u0E47\u0E19\u0E17\u0E35\u0E48 QA \u0E1E\u0E1A\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14: ${issues}` });
          if (fix.ok && !nearBudget(8e3)) await execTool(ctx, "qa_check", {});
        }
        if (ctx.project.qa.verdict === "revise") notes.push("QA \u0E22\u0E31\u0E07\u0E21\u0E35\u0E02\u0E49\u0E2D\u0E2A\u0E31\u0E07\u0E40\u0E01\u0E15\u0E17\u0E35\u0E48\u0E04\u0E27\u0E23\u0E15\u0E23\u0E27\u0E08\u0E0B\u0E49\u0E33 \u0E41\u0E15\u0E48\u0E44\u0E21\u0E48\u0E16\u0E36\u0E07\u0E02\u0E31\u0E49\u0E19\u0E15\u0E49\u0E2D\u0E07\u0E2B\u0E22\u0E38\u0E14\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48");
      }
      if (ctx.project.qa.verdict === "block") {
        return stop("\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E", `QA \u0E1B\u0E23\u0E30\u0E40\u0E21\u0E34\u0E19\u0E27\u0E48\u0E32\u0E21\u0E35\u0E04\u0E27\u0E32\u0E21\u0E40\u0E2A\u0E35\u0E48\u0E22\u0E07\u0E2A\u0E39\u0E07 (${ctx.project.qa.summary || "\u0E14\u0E39\u0E41\u0E17\u0E47\u0E1A\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A"})`);
      }
    }
    const d = ctx.project.draft;
    if ((!d.slug || !d.excerpt || d.tags.length === 0) && !nearBudget(4e3)) {
      await execTool(ctx, "optimize_seo", {});
    }
    const saved = await execTool(ctx, "save_post", { status: wantPublish ? "published" : "draft" });
    if (!saved.ok) return stop("\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21", saved.summary);
    const url = saved.data.url;
    if (wantPublish) {
      const fresh = getProject(projectId);
      fresh.approvals.release = { at: (/* @__PURE__ */ new Date()).toISOString() };
      saveProject(fresh);
      ctx.project = fresh;
    }
    if (wantPublish && opts.channels && (opts.channels === "all" || opts.channels.length > 0)) {
      const keys = opts.channels === "all" ? caps.channels.map((c) => c.key) : opts.channels;
      if (keys.length === 0 || caps.channels.length === 0) notes.push("\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E42\u0E0B\u0E40\u0E0A\u0E35\u0E22\u0E25\u0E17\u0E35\u0E48\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E44\u0E27\u0E49 \u0E08\u0E36\u0E07\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E44\u0E14\u0E49\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E1A\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C (\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E44\u0E14\u0E49\u0E17\u0E35\u0E48 \u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 \u25B8 \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48)");
      else {
        const r = await execTool(ctx, "publish_channels", { channels: keys });
        if (!r.ok) notes.push(`\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E42\u0E0B\u0E40\u0E0A\u0E35\u0E22\u0E25: ${r.summary}`);
      }
    }
    say(
      `${wantPublish ? "\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22" : "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E40\u0E1B\u0E47\u0E19\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E40\u0E23\u0E35\u0E22\u0E1A\u0E23\u0E49\u0E2D\u0E22"}: ${url}
\u0E2B\u0E25\u0E31\u0E07\u0E21\u0E35\u0E1C\u0E39\u0E49\u0E2D\u0E48\u0E32\u0E19\u0E41\u0E25\u0E49\u0E27\u0E2A\u0E31\u0E48\u0E07 "\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E1C\u0E25\u0E07\u0E32\u0E19" \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49\u0E17\u0E35\u0E21\u0E40\u0E23\u0E35\u0E22\u0E19\u0E23\u0E39\u0E49\u0E41\u0E25\u0E30\u0E27\u0E32\u0E07\u0E41\u0E1C\u0E19\u0E07\u0E32\u0E19\u0E16\u0E31\u0E14\u0E44\u0E1B${notes.length ? `
\u0E02\u0E49\u0E2D\u0E2A\u0E31\u0E07\u0E40\u0E01\u0E15:
- ${notes.join("\n- ")}` : ""}`
    );
    return { ok: true, url };
  } finally {
    running2.delete(projectId);
  }
}

// server/workspaceRoutes.ts
function cleanAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const a = item;
    const url = safeMediaUrl(a.url);
    if (!url) continue;
    const kind = a.kind === "image" || a.kind === "video" || a.kind === "audio" ? a.kind : "document";
    out.push({
      url,
      name: String(a.name || "\u0E44\u0E1F\u0E25\u0E4C\u0E41\u0E19\u0E1A").slice(0, 160),
      kind,
      mimeType: String(a.mimeType || "application/octet-stream").slice(0, 100),
      size: Math.max(0, Number(a.size) || 0),
      extractedText: typeof a.extractedText === "string" ? a.extractedText.slice(0, 18e3) : void 0,
      note: typeof a.note === "string" ? a.note.slice(0, 200) : void 0
    });
  }
  return out;
}
var PROVIDERS = ["auto", "gemini", "claude", "deepseek", "openai", "openai_compatible"];
var CONTENT_TYPES = ["news", "article", "video", "course"];
function safeMediaUrl(v) {
  const u = String(v ?? "").trim();
  if (!u) return "";
  if (u.length > 2e3) return null;
  if (/^https?:\/\//i.test(u) || u.startsWith("/") && !u.startsWith("//")) return u;
  return null;
}
function providerOf(v) {
  return typeof v === "string" && PROVIDERS.includes(v) ? v : void 0;
}
function snapshot(id, after = 0) {
  const project = getProject(id);
  if (!project) return null;
  return { project, flow: computeFlow(project), events: getEvents(id, after, 300), running: isProjectRunning(id) };
}
function registerWorkspaceRoutes(app2) {
  app2.get("/api/workspaces/capabilities", (_req, res) => {
    res.json(getCapabilities());
  });
  app2.get("/api/workspaces", (_req, res) => {
    const workspaces = listProjects(60).map((w) => ({
      ...w,
      running: isProjectRunning(w.id),
      runningSince: getRunningStartedAt(w.id)
    }));
    res.json({
      workspaces,
      runningCount: getRunningProjectIds().length,
      capabilities: getCapabilities()
    });
  });
  app2.post("/api/workspaces", (req, res) => {
    try {
      const b = req.body || {};
      if (b.fromPostId !== void 0) return void res.status(201).json(snapshot(createProjectFromPost(Number(b.fromPostId)).id));
      if (b.fromWorkflowId !== void 0) {
        return void res.status(201).json(snapshot(createProjectFromWorkflow(Number(b.fromWorkflowId)).id));
      }
      const p = createProject({ title: b.title, brief: b.brief });
      res.status(201).json(snapshot(p.id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app2.get("/api/workspaces/:id", (req, res) => {
    const s = snapshot(Number(req.params.id), Number(req.query.after) || 0);
    if (!s) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    res.json(s);
  });
  app2.put("/api/workspaces/:id", (req, res) => {
    const p = getProject(Number(req.params.id));
    if (!p) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    if (isProjectRunning(p.id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19\u0E41\u0E01\u0E49\u0E44\u0E02" });
    const b = req.body || {};
    const d = b.draft && typeof b.draft === "object" ? b.draft : {};
    const text = (v, max, label) => {
      const s = String(v ?? "");
      if (s.length > max) throw new Error(`${label} \u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 ${max} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23`);
      return s;
    };
    try {
      let changed = false;
      if (typeof b.brief === "string") p.brief = text(b.brief, 4e3, "\u0E42\u0E08\u0E17\u0E22\u0E4C");
      if (d.title !== void 0) {
        p.draft.title = text(d.title, 200, "\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E23\u0E37\u0E48\u0E2D\u0E07").trim();
        changed = true;
      }
      if (d.subtitle !== void 0) {
        p.draft.subtitle = text(d.subtitle, 300, "\u0E04\u0E33\u0E42\u0E1B\u0E23\u0E22").trim();
        changed = true;
      }
      if (d.excerpt !== void 0) {
        p.draft.excerpt = text(d.excerpt, 300, "\u0E2A\u0E23\u0E38\u0E1B").trim();
        changed = true;
      }
      if (d.content !== void 0) {
        p.draft.content = text(d.content, 6e4, "\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32");
        changed = true;
      }
      if (d.category !== void 0) {
        if (!CATEGORY_IDS.includes(d.category)) throw new Error("\u0E2B\u0E21\u0E27\u0E14\u0E2B\u0E21\u0E39\u0E48\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07");
        p.draft.category = d.category;
        changed = true;
      }
      if (d.contentType !== void 0) {
        if (!CONTENT_TYPES.includes(d.contentType)) throw new Error("\u0E1B\u0E23\u0E30\u0E40\u0E20\u0E17\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07");
        p.draft.contentType = d.contentType;
        changed = true;
      }
      if (d.tags !== void 0) {
        if (!Array.isArray(d.tags)) throw new Error("\u0E41\u0E17\u0E47\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23");
        p.draft.tags = Array.from(new Set(d.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean))).slice(0, 10);
        changed = true;
      }
      if (d.slug !== void 0) {
        const slug = String(d.slug).trim().normalize("NFC").toLowerCase();
        if (slug) {
          const err = validateSlug(slug);
          if (err) throw new Error(err);
        }
        p.draft.slug = slug;
        changed = true;
      }
      if (b.media && typeof b.media === "object") {
        for (const key of ["cover", "video", "audio"]) {
          if (b.media[key] === void 0) continue;
          if (b.media[key] === null || b.media[key] === "") {
            delete p.media[key];
          } else {
            const url = safeMediaUrl(b.media[key]);
            if (url === null) throw new Error(`\u0E17\u0E35\u0E48\u0E2D\u0E22\u0E39\u0E48\u0E44\u0E1F\u0E25\u0E4C ${key} \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19 http(s) \u0E2B\u0E23\u0E37\u0E2D\u0E1E\u0E32\u0E18\u0E02\u0E2D\u0E07\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C`);
            p.media[key] = { ...p.media[key] || {}, url };
          }
          changed = true;
        }
      }
      if (p.draft.title) p.title = p.draft.title;
      if (changed) p.qa = {};
      res.json(snapshot(saveProject(p).id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app2.delete("/api/workspaces/:id", (req, res) => {
    const id = Number(req.params.id);
    if (isProjectRunning(id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19\u0E25\u0E1A" });
    if (!deleteProject(id)) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    res.json({ ok: true });
  });
  const kickOff = async (res, id, job) => {
    try {
      if (IS_SERVERLESS) {
        const out = await job();
        return void res.json({ ...snapshot(id), result: out ?? null });
      }
      void job().catch(
        (err) => appendEvent(id, { role: "ceo", agent: "ceo", kind: "error", content: String(err.message).slice(0, 400) })
      );
      await new Promise((r) => setTimeout(r, 30));
      res.status(202).json(snapshot(id));
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  };
  app2.post("/api/workspaces/:id/message", async (req, res) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    const attachments = cleanAttachments(req.body?.attachments);
    const rawMsg = String(req.body?.message ?? "").trim();
    const message = rawMsg || (attachments.length ? `\u0E41\u0E19\u0E1A\u0E44\u0E1F\u0E25\u0E4C ${attachments.map((a) => a.name).join(", ")} \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E0A\u0E49\u0E40\u0E1B\u0E47\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E2B\u0E25\u0E31\u0E01\u0E43\u0E19\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19` : "");
    if (!message) return void res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E19\u0E1A\u0E44\u0E1F\u0E25\u0E4C" });
    if (message.length > 4e3) return void res.status(400).json({ error: "\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 4000 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" });
    if (isProjectRunning(id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19" });
    await kickOff(
      res,
      id,
      () => runCeo({
        projectId: id,
        message,
        attachments,
        provider: providerOf(req.body?.provider),
        model: typeof req.body?.model === "string" ? req.body.model.slice(0, 120) : void 0,
        publishAllowed: hasPublishIntent(message)
      })
    );
  });
  app2.post("/api/workspaces/:id/autopilot", async (req, res) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    const attachments = cleanAttachments(req.body?.attachments);
    const rawBrief = String(req.body?.brief ?? "").trim();
    const brief = rawBrief || (attachments.length ? `\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E08\u0E32\u0E01\u0E44\u0E1F\u0E25\u0E4C\u0E17\u0E35\u0E48\u0E41\u0E19\u0E1A: ${attachments.map((a) => a.name).join(", ")}` : "");
    if (!brief) return void res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E19\u0E1A\u0E44\u0E1F\u0E25\u0E4C" });
    if (brief.length > 4e3) return void res.status(400).json({ error: "\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 4000 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" });
    if (isProjectRunning(id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19" });
    const ch = req.body?.channels;
    await kickOff(
      res,
      id,
      () => runAutopilot({
        projectId: id,
        brief,
        attachments,
        provider: providerOf(req.body?.provider),
        cover: req.body?.cover !== false,
        video: req.body?.video === true,
        publish: req.body?.publish !== false,
        requireApproval: req.body?.requireApproval === true,
        channels: ch === "all" ? "all" : Array.isArray(ch) ? ch.map(String).slice(0, 12) : void 0
      })
    );
  });
  app2.post("/api/workspaces/:id/publish", async (req, res) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    if (isProjectRunning(id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19" });
    const channels = Array.isArray(req.body?.channels) ? req.body.channels.map(String).slice(0, 12) : [];
    await kickOff(
      res,
      id,
      () => publishProject({
        projectId: id,
        status: req.body?.status === "draft" ? "draft" : "published",
        channels,
        force: req.body?.force === true,
        provider: providerOf(req.body?.provider)
      })
    );
  });
  app2.post("/api/workspaces/:id/approve", async (req, res) => {
    const p = getProject(Number(req.params.id));
    if (!p) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C" });
    if (isProjectRunning(p.id)) return void res.status(409).json({ error: "\u0E17\u0E35\u0E21\u0E01\u0E33\u0E25\u0E31\u0E07\u0E17\u0E33\u0E07\u0E32\u0E19\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E43\u0E2B\u0E49\u0E40\u0E2A\u0E23\u0E47\u0E08\u0E01\u0E48\u0E2D\u0E19" });
    if (req.body?.gate !== "article") return void res.status(400).json({ error: "\u0E08\u0E38\u0E14\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    if (req.body?.revoke === true) {
      delete p.approvals.article;
      saveProject(p);
      appendEvent(p.id, { role: "system", agent: "ceo", kind: "message", content: "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E22\u0E01\u0E40\u0E25\u0E34\u0E01\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21" });
      return void res.json(snapshot(p.id));
    }
    if (!p.draft.title || !p.draft.content) return void res.status(400).json({ error: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E21\u0E35\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34" });
    p.approvals.article = { hash: articleHash(p), at: (/* @__PURE__ */ new Date()).toISOString() };
    saveProject(p);
    const caps = getCapabilities();
    const autoContinue = req.body?.autoContinue !== false;
    appendEvent(p.id, {
      role: "system",
      agent: "ceo",
      kind: "message",
      content: autoContinue && caps.llm ? "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E41\u0E25\u0E49\u0E27 \u2014 \u0E01\u0E33\u0E25\u0E31\u0E07\u0E43\u0E2B\u0E49 CEO \u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E41\u0E25\u0E30\u0E02\u0E31\u0E49\u0E19\u0E16\u0E31\u0E14\u0E44\u0E1B\u0E17\u0E31\u0E19\u0E17\u0E35" : "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E41\u0E25\u0E49\u0E27 \u0E17\u0E35\u0E21\u0E1C\u0E25\u0E34\u0E15\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D \u0E40\u0E2A\u0E35\u0E22\u0E07 \u0E41\u0E25\u0E30\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E15\u0E48\u0E2D\u0E44\u0E14\u0E49"
    });
    if (autoContinue && caps.llm) {
      const hasScript = (p.videoPlan?.clips?.length || 0) > 0;
      const hasVideo = Boolean(p.media?.video?.url);
      const nextMsg = !hasVideo && caps.video ? hasScript ? "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E01\u0E14\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E41\u0E25\u0E49\u0E27 \u0E43\u0E2B\u0E49\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E15\u0E48\u0E2D\u0E17\u0E31\u0E19\u0E17\u0E35: \u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E41\u0E25\u0E30\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22\u0E15\u0E32\u0E21\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E17\u0E35\u0E48\u0E21\u0E35\u0E2D\u0E22\u0E39\u0E48 (produce_clips) \u0E41\u0E25\u0E49\u0E27\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E (qa_check) \u0E41\u0E25\u0E30\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E2D\u0E31\u0E1B\u0E40\u0E14\u0E15" : "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E01\u0E14\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E41\u0E25\u0E49\u0E27 \u0E43\u0E2B\u0E49\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23\u0E15\u0E48\u0E2D\u0E17\u0E31\u0E19\u0E17\u0E35: \u0E40\u0E02\u0E35\u0E22\u0E19\u0E2A\u0E04\u0E23\u0E34\u0E1B\u0E15\u0E4C\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (video_script) \u0E41\u0E25\u0E30\u0E1C\u0E25\u0E34\u0E15\u0E04\u0E25\u0E34\u0E1B\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E41\u0E25\u0E30\u0E04\u0E33\u0E1A\u0E23\u0E23\u0E22\u0E32\u0E22 (produce_clips) \u0E41\u0E25\u0E49\u0E27\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E (qa_check) \u0E41\u0E25\u0E30\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E2D\u0E31\u0E1B\u0E40\u0E14\u0E15" : "\u0E40\u0E08\u0E49\u0E32\u0E02\u0E2D\u0E07\u0E0A\u0E48\u0E2D\u0E07\u0E01\u0E14\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E41\u0E25\u0E49\u0E27 \u0E43\u0E2B\u0E49\u0E15\u0E23\u0E27\u0E08\u0E04\u0E38\u0E13\u0E20\u0E32\u0E1E (qa_check) \u0E40\u0E15\u0E23\u0E35\u0E22\u0E21 SEO (optimize_seo) \u0E41\u0E25\u0E30\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E09\u0E1A\u0E31\u0E1A\u0E23\u0E48\u0E32\u0E07\u0E43\u0E2B\u0E49\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48";
      await kickOff(
        res,
        p.id,
        () => runCeo({
          projectId: p.id,
          message: nextMsg,
          publishAllowed: false
        })
      );
      return;
    }
    res.json(snapshot(p.id));
  });
  app2.post("/api/workspaces/:id/confirm", (req, res) => {
    const out = confirmAction(Number(req.params.id), Number(req.body?.eventId));
    res.status(out.ok ? 200 : 400).json({ ...out, ...snapshot(Number(req.params.id)) });
  });
}

// server/chatAttachment.ts
import fs6 from "node:fs";
import path6 from "node:path";
import zlib2 from "node:zlib";
var TEXT_EXTS = /* @__PURE__ */ new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".html", ".htm"]);
var IMAGE_EXTS = /* @__PURE__ */ new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
var VIDEO_EXTS = /* @__PURE__ */ new Set([".mp4", ".webm", ".mov", ".m4v"]);
var AUDIO_EXTS = /* @__PURE__ */ new Set([".mp3", ".wav", ".m4a", ".ogg", ".aac"]);
function classifyAttachmentKind(filename, mimeType) {
  const ext = path6.extname(filename).toLowerCase();
  if (IMAGE_EXTS.has(ext) || mimeType.startsWith("image/")) return "image";
  if (VIDEO_EXTS.has(ext) || mimeType.startsWith("video/")) return "video";
  if (AUDIO_EXTS.has(ext) || mimeType.startsWith("audio/")) return "audio";
  return "document";
}
function extractDocxText(buffer) {
  try {
    let eocd = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
      if (buffer.readUInt32LE(i) === 101010256) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return "";
    const cdOffset = buffer.readUInt32LE(eocd + 16);
    const cdEntries = buffer.readUInt16LE(eocd + 10);
    let pos = cdOffset;
    const chunks = [];
    for (let n = 0; n < cdEntries && pos + 46 <= buffer.length; n++) {
      if (buffer.readUInt32LE(pos) !== 33639248) break;
      const compression = buffer.readUInt16LE(pos + 10);
      const compSize = buffer.readUInt32LE(pos + 20);
      const nameLen = buffer.readUInt16LE(pos + 28);
      const extraLen = buffer.readUInt16LE(pos + 30);
      const commentLen = buffer.readUInt16LE(pos + 32);
      const localHeaderOffset = buffer.readUInt32LE(pos + 42);
      const entryName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
      pos += 46 + nameLen + extraLen + commentLen;
      if (entryName === "word/document.xml" || /^word\/header\d*\.xml$/.test(entryName)) {
        if (localHeaderOffset + 30 > buffer.length) continue;
        const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
        const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const raw = buffer.subarray(dataStart, dataStart + compSize);
        let xml = "";
        if (compression === 0) {
          xml = raw.toString("utf8");
        } else if (compression === 8) {
          xml = zlib2.inflateRawSync(raw).toString("utf8");
        }
        if (xml) {
          const text = xml.replace(/<w:p[^>]*>/g, "\n").replace(/<w:tab\/>/g, " ").replace(/<w:br[^>]*\/>/g, "\n").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
          if (text) chunks.push(text);
        }
      }
    }
    return chunks.join("\n\n").slice(0, 18e3);
  } catch {
    return "";
  }
}
async function analyzeBinaryWithAi(buffer, mimeType, kind, filename) {
  if (buffer.length > (kind === "pdf" ? 8 * 1024 * 1024 : 6 * 1024 * 1024)) {
    return "";
  }
  const cfg = getProviderConfigs();
  const b64 = buffer.toString("base64");
  const prompt = kind === "pdf" ? `\u0E2D\u0E48\u0E32\u0E19\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 PDF \u0E0A\u0E37\u0E48\u0E2D "${filename}" \u0E41\u0E25\u0E49\u0E27\u0E2A\u0E23\u0E38\u0E1B\u0E41\u0E25\u0E30\u0E16\u0E2D\u0E14\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E2A\u0E33\u0E04\u0E31\u0E0D\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E04\u0E23\u0E1A\u0E16\u0E49\u0E27\u0E19 (\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23 \u0E27\u0E31\u0E19\u0E17\u0E35\u0E48 \u0E2A\u0E16\u0E32\u0E19\u0E17\u0E35\u0E48 \u0E2B\u0E25\u0E31\u0E01\u0E2A\u0E39\u0E15\u0E23 \u0E15\u0E31\u0E27\u0E40\u0E25\u0E02 \u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14 \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D \u0E41\u0E25\u0E30\u0E02\u0E49\u0E2D\u0E40\u0E17\u0E47\u0E08\u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E04\u0E31\u0E0D\u0E17\u0E38\u0E01\u0E02\u0E49\u0E2D) \u0E2B\u0E49\u0E32\u0E21\u0E41\u0E15\u0E48\u0E07\u0E40\u0E15\u0E34\u0E21\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E44\u0E21\u0E48\u0E21\u0E35\u0E43\u0E19\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23` : `\u0E27\u0E34\u0E40\u0E04\u0E23\u0E32\u0E30\u0E2B\u0E4C\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E0A\u0E37\u0E48\u0E2D "${filename}" \u0E2D\u0E22\u0E48\u0E32\u0E07\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E40\u0E1B\u0E47\u0E19\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22: 1) \u0E16\u0E2D\u0E14\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22/\u0E2D\u0E31\u0E07\u0E01\u0E24\u0E29\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14\u0E17\u0E35\u0E48\u0E1B\u0E23\u0E32\u0E01\u0E0F\u0E43\u0E19\u0E20\u0E32\u0E1E\u0E41\u0E1A\u0E1A\u0E15\u0E23\u0E07\u0E15\u0E31\u0E27 (OCR) 2) \u0E2D\u0E18\u0E34\u0E1A\u0E32\u0E22\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32 \u0E1A\u0E38\u0E04\u0E04\u0E25 \u0E2A\u0E16\u0E32\u0E19\u0E17\u0E35\u0E48 \u0E41\u0E25\u0E30\u0E1A\u0E23\u0E34\u0E1A\u0E17\u0E43\u0E19\u0E20\u0E32\u0E1E \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E19\u0E33\u0E44\u0E1B\u0E43\u0E0A\u0E49\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A\u0E01\u0E32\u0E23\u0E40\u0E02\u0E35\u0E22\u0E19\u0E02\u0E48\u0E32\u0E27/\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21`;
  if (cfg.claude.apiKey) {
    try {
      const model = await resolveLatestModel({
        provider: "claude",
        capability: "text",
        requestedModel: cfg.claude.model,
        apiKeyOverride: cfg.claude.apiKey
      });
      const contentBlock = kind === "pdf" ? {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: b64 }
      } : {
        type: "image",
        source: {
          type: "base64",
          media_type: mimeType || "image/jpeg",
          data: b64
        }
      };
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": cfg.claude.apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          max_tokens: 2400,
          messages: [
            {
              role: "user",
              content: [contentBlock, { type: "text", text: prompt }]
            }
          ]
        }),
        signal: AbortSignal.timeout(45e3)
      });
      if (resp.ok) {
        const data = await resp.json();
        const text = (data?.content || []).filter((c) => c?.type === "text").map((c) => String(c.text || "")).join("\n").trim();
        if (text) return text.slice(0, 14e3);
      }
    } catch {
    }
  }
  if (cfg.openai.apiKey) {
    try {
      const model = await resolveLatestModel({
        provider: "openai",
        capability: "text",
        requestedModel: cfg.openai.model,
        apiKeyOverride: cfg.openai.apiKey
      });
      const contentParts = kind === "pdf" ? [
        {
          type: "file",
          file: {
            filename,
            file_data: `data:application/pdf;base64,${b64}`
          }
        },
        { type: "text", text: prompt }
      ] : [
        {
          type: "image_url",
          image_url: {
            url: `data:${mimeType || "image/jpeg"};base64,${b64}`
          }
        },
        { type: "text", text: prompt }
      ];
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.openai.apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: contentParts }]
        }),
        signal: AbortSignal.timeout(45e3)
      });
      if (resp.ok) {
        const data = await resp.json();
        const text = String(data?.choices?.[0]?.message?.content || "").trim();
        if (text) return text.slice(0, 14e3);
      }
    } catch {
    }
  }
  return "";
}
async function extractAttachmentInfo(params) {
  const kind = classifyAttachmentKind(params.originalName, params.mimeType);
  const ext = path6.extname(params.originalName).toLowerCase();
  const buffer = fs6.readFileSync(params.filePath);
  let extractedText = "";
  let note = "";
  if (kind === "document") {
    if (TEXT_EXTS.has(ext) || params.mimeType.startsWith("text/")) {
      extractedText = buffer.toString("utf8").replace(/\0/g, "").trim().slice(0, 18e3);
      note = extractedText ? `\u0E2D\u0E48\u0E32\u0E19\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E08\u0E32\u0E01\u0E44\u0E1F\u0E25\u0E4C\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (${extractedText.length.toLocaleString()} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23)` : "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E43\u0E19\u0E44\u0E1F\u0E25\u0E4C)";
    } else if (ext === ".docx") {
      extractedText = extractDocxText(buffer);
      note = extractedText ? `\u0E2D\u0E48\u0E32\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 Word (.docx) \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (${extractedText.length.toLocaleString()} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23)` : "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 Word \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08";
    } else if (ext === ".pdf" || params.mimeType === "application/pdf") {
      extractedText = await analyzeBinaryWithAi(buffer, "application/pdf", "pdf", params.originalName);
      note = extractedText ? `\u0E2D\u0E48\u0E32\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E32\u0E01\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 PDF \u0E14\u0E49\u0E27\u0E22 AI \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (${extractedText.length.toLocaleString()} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23)` : "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C PDF \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E41\u0E19\u0E30\u0E19\u0E33\u0E44\u0E1F\u0E25\u0E4C\u0E02\u0E19\u0E32\u0E14\u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 8 MB \u0E40\u0E1E\u0E37\u0E48\u0E2D\u0E43\u0E2B\u0E49 AI \u0E2D\u0E48\u0E32\u0E19\u0E40\u0E19\u0E37\u0E49\u0E2D\u0E2B\u0E32\u0E44\u0E14\u0E49)";
    } else {
      note = "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08";
    }
  } else if (kind === "image") {
    extractedText = await analyzeBinaryWithAi(
      buffer,
      params.mimeType || "image/jpeg",
      "image",
      params.originalName
    );
    note = extractedText ? "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E41\u0E25\u0E30\u0E2D\u0E48\u0E32\u0E19\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E19\u0E20\u0E32\u0E1E (OCR/Vision) \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08" : "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E23\u0E39\u0E1B\u0E20\u0E32\u0E1E\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E43\u0E0A\u0E49\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E39\u0E1B\u0E1B\u0E01\u0E2B\u0E23\u0E37\u0E2D\u0E20\u0E32\u0E1E\u0E1B\u0E23\u0E30\u0E01\u0E2D\u0E1A)";
  } else if (kind === "video") {
    note = "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E41\u0E19\u0E1A\u0E01\u0E31\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E2B\u0E23\u0E37\u0E2D\u0E42\u0E1E\u0E2A\u0E15\u0E4C\u0E42\u0E0B\u0E40\u0E0A\u0E35\u0E22\u0E25)";
  } else {
    note = "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E40\u0E2A\u0E35\u0E22\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08";
  }
  return {
    url: params.publicUrl,
    name: params.originalName,
    kind,
    mimeType: params.mimeType,
    size: params.size,
    extractedText: extractedText || void 0,
    note
  };
}

// server/limits.ts
function createLimiter(opts) {
  const hits = /* @__PURE__ */ new Map();
  let lastSweep = Date.now();
  return (req, res, next) => {
    const now = Date.now();
    if (now - lastSweep > opts.windowMs) {
      for (const [k, v] of hits) {
        if (v.every((t) => now - t >= opts.windowMs)) hits.delete(k);
      }
      lastSweep = now;
    }
    const key = req.ip || req.socket?.remoteAddress || "unknown";
    const recent = (hits.get(key) || []).filter((t) => now - t < opts.windowMs);
    if (recent.length >= opts.max) {
      res.setHeader("Retry-After", String(Math.ceil((opts.windowMs - (now - recent[0])) / 1e3)));
      res.status(429).json({ error: opts.message });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

// server/channelRoutes.ts
var CONNECTABLE = ["line_oa", "facebook", "instagram", "youtube", "tiktok"];
function originOf(req) {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return `${proto}://${host}`;
}
function registerChannelRoutes(app2) {
  app2.get("/api/channels/connect-info", (req, res) => {
    const origin = originOf(req);
    const info = (ch) => {
      const c = getAppCredentials(ch);
      return { hasApp: Boolean(c.id && c.secret), appId: c.id };
    };
    res.json({
      redirectUri: redirectUri(origin),
      facebook: info("facebook"),
      tiktok: info("tiktok"),
      youtube: info("youtube"),
      status: Object.fromEntries(CONNECTABLE.map((k) => [k, connectionStatus(k)]))
    });
  });
  app2.post("/api/channels/line_oa/connect", async (req, res) => {
    const token = String(req.body?.token ?? "").trim().replace(/\s+/g, "");
    if (token.length < 30) return void res.status(400).json({ error: "\u0E42\u0E17\u0E40\u0E04\u0E47\u0E19\u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B \u0E01\u0E23\u0E38\u0E13\u0E32\u0E04\u0E31\u0E14\u0E25\u0E2D\u0E01 Channel access token \u0E43\u0E2B\u0E49\u0E04\u0E23\u0E1A\u0E17\u0E31\u0E49\u0E07\u0E0A\u0E38\u0E14" });
    const v = await verifyLine(token);
    if (!v.ok) return void res.status(400).json({ error: v.error });
    saveConnection("line_oa", { accessToken: token, accountName: v.accountName, mode: "manual" });
    res.json({ ok: true, accountName: v.accountName, detail: v.detail });
  });
  app2.post("/api/channels/facebook/connect-manual", async (req, res) => {
    const pageId = String(req.body?.pageId ?? "").trim();
    const token = String(req.body?.token ?? "").trim();
    if (!/^\d{5,}$/.test(pageId)) return void res.status(400).json({ error: "Page ID \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02" });
    if (token.length < 30) return void res.status(400).json({ error: "Page access token \u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B" });
    const v = await verifyFacebookPage(pageId, token);
    if (!v.ok) return void res.status(400).json({ error: v.error });
    saveConnection("facebook", { accessToken: token, targetId: pageId, accountName: v.accountName, mode: "manual" });
    res.json({ ok: true, accountName: v.accountName, detail: v.detail });
  });
  app2.post("/api/channels/instagram/connect-manual", async (req, res) => {
    const igId = String(req.body?.igAccountId ?? "").trim();
    const token = String(req.body?.token ?? "").trim();
    if (!/^\d{5,}$/.test(igId)) return void res.status(400).json({ error: "Instagram Business Account ID \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E15\u0E31\u0E27\u0E40\u0E25\u0E02" });
    if (token.length < 30) return void res.status(400).json({ error: "Graph Access Token \u0E2A\u0E31\u0E49\u0E19\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B" });
    const v = await verifyInstagramAccount(igId, token);
    if (!v.ok) return void res.status(400).json({ error: v.error });
    saveConnection("instagram", { accessToken: token, targetId: igId, accountName: v.accountName, mode: "manual" });
    res.json({ ok: true, accountName: v.accountName, detail: v.detail });
  });
  app2.post("/api/channels/:key/app", (req, res) => {
    const key = String(req.params.key);
    if (!OAUTH_CHANNELS.includes(key)) return void res.status(404).json({ error: "\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49\u0E44\u0E21\u0E48\u0E43\u0E0A\u0E49\u0E41\u0E2D\u0E1B\u0E02\u0E2D\u0E07\u0E41\u0E1E\u0E25\u0E15\u0E1F\u0E2D\u0E23\u0E4C\u0E21" });
    const id = String(req.body?.appId ?? "").trim();
    const secret = String(req.body?.appSecret ?? "").trim();
    if (id && !/^[A-Za-z0-9._-]{6,128}$/.test(id)) return void res.status(400).json({ error: "App ID / Client ID \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07 (\u0E15\u0E23\u0E27\u0E08\u0E27\u0E48\u0E32\u0E44\u0E21\u0E48\u0E21\u0E35\u0E0A\u0E48\u0E2D\u0E07\u0E27\u0E48\u0E32\u0E07\u0E2B\u0E23\u0E37\u0E2D\u0E2D\u0E31\u0E01\u0E02\u0E23\u0E30\u0E41\u0E1B\u0E25\u0E01)" });
    if (secret && secret !== "__KEEP__" && !/^[A-Za-z0-9._-]{8,128}$/.test(secret)) return void res.status(400).json({ error: "App Secret / Client Secret \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    saveAppCredentials(key, id, secret);
    const c = getAppCredentials(key);
    res.json({ ok: true, hasApp: Boolean(c.id && c.secret) });
  });
  app2.post("/api/channels/:key/oauth/start", (req, res) => {
    const key = String(req.params.key);
    if (!OAUTH_CHANNELS.includes(key)) return void res.status(404).json({ error: "\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49\u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E14\u0E49\u0E27\u0E22\u0E01\u0E32\u0E23\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A" });
    const out = authorizeUrl(key, originOf(req));
    if (!out.url) return void res.status(400).json({ error: out.error });
    res.json({ url: out.url });
  });
  app2.get("/api/channels/oauth/callback", async (req, res) => {
    const st = readState(String(req.query.state || ""));
    if (!st) return void res.status(400).send("\u0E25\u0E34\u0E07\u0E01\u0E4C\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07\u0E2B\u0E23\u0E37\u0E2D\u0E2B\u0E21\u0E14\u0E2D\u0E32\u0E22\u0E38 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E25\u0E31\u0E1A\u0E44\u0E1B\u0E01\u0E14\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E43\u0E2B\u0E21\u0E48");
    const back = (q) => res.redirect(302, `${st.origin}/admin?${new URLSearchParams({ channel: st.ch, ...q }).toString()}`);
    if (req.query.error) {
      return back({ connect: "denied", message: "\u0E04\u0E38\u0E13\u0E22\u0E01\u0E40\u0E25\u0E34\u0E01\u0E01\u0E32\u0E23\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15 \u0E2B\u0E23\u0E37\u0E2D\u0E41\u0E1E\u0E25\u0E15\u0E1F\u0E2D\u0E23\u0E4C\u0E21\u0E44\u0E21\u0E48\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15" });
    }
    const code = String(req.query.code || "");
    if (!code) return back({ connect: "error", message: "\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A\u0E23\u0E2B\u0E31\u0E2A\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15\u0E08\u0E32\u0E01\u0E41\u0E1E\u0E25\u0E15\u0E1F\u0E2D\u0E23\u0E4C\u0E21" });
    const out = await handleCallback(code, st);
    if (!out.ok) return back({ connect: "error", message: out.error });
    if (out.next === "choose-page") return back({ connect: "choose", nonce: out.nonce });
    return back({ connect: "ok" });
  });
  app2.get("/api/channels/facebook/pages", (req, res) => {
    const pages = pendingPageNames(String(req.query.nonce || ""));
    if (!pages) return void res.status(410).json({ error: "\u0E2B\u0E21\u0E14\u0E40\u0E27\u0E25\u0E32\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E40\u0E1E\u0E08 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E14\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D\u0E14\u0E49\u0E27\u0E22 Facebook \u0E43\u0E2B\u0E21\u0E48" });
    res.json({ pages });
  });
  app2.post("/api/channels/facebook/choose-page", async (req, res) => {
    const v = await chooseFacebookPage(String(req.body?.nonce || ""), String(req.body?.pageId || ""));
    if (!v.ok) return void res.status(400).json({ error: v.error });
    res.json({ ok: true, accountName: v.accountName, igAccountName: v.igAccountName });
  });
  app2.post("/api/channels/:key/verify", async (req, res) => {
    const key = String(req.params.key);
    if (!CONNECTABLE.includes(key)) return void res.status(404).json({ error: "\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34" });
    const v = await reverify(key);
    res.status(v.ok ? 200 : 400).json(v.ok ? { ok: true, accountName: v.accountName, detail: v.detail } : { ok: false, error: v.error });
  });
  app2.post("/api/channels/:key/disconnect", (req, res) => {
    const key = String(req.params.key);
    if (!CONNECTABLE.includes(key)) return void res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49" });
    disconnect(key);
    res.json({ ok: true });
  });
}

// server/sampleData.ts
var SAMPLE_POST_TITLES = [
  "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E44\u0E17\u0E22 \u0E43\u0E19\u0E22\u0E38\u0E04 AI",
  "AI \u0E40\u0E1B\u0E25\u0E35\u0E48\u0E22\u0E19\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E44\u0E14\u0E49\u0E08\u0E23\u0E34\u0E07\u0E2B\u0E23\u0E37\u0E2D? \u0E42\u0E2D\u0E01\u0E32\u0E2A\u0E41\u0E25\u0E30\u0E04\u0E27\u0E32\u0E21\u0E17\u0E49\u0E32\u0E17\u0E32\u0E22\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2D\u0E19\u0E32\u0E04\u0E15\u0E01\u0E32\u0E23\u0E40\u0E23\u0E35\u0E22\u0E19\u0E23\u0E39\u0E49\u0E02\u0E2D\u0E07\u0E44\u0E17\u0E22",
  "\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E40\u0E2D\u0E01\u0E0A\u0E19\u0E44\u0E17\u0E22-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32 \u0E42\u0E21\u0E40\u0E14\u0E25\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E2A\u0E39\u0E48\u0E01\u0E32\u0E23\u0E1E\u0E31\u0E12\u0E19\u0E32\u0E2D\u0E32\u0E0A\u0E35\u0E1E\u0E41\u0E25\u0E30\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E22\u0E38\u0E04\u0E43\u0E2B\u0E21\u0E48",
  "\u0E20\u0E39\u0E40\u0E01\u0E47\u0E15 \u0E28\u0E39\u0E19\u0E22\u0E4C\u0E01\u0E25\u0E32\u0E07\u0E01\u0E32\u0E23\u0E40\u0E23\u0E35\u0E22\u0E19\u0E23\u0E39\u0E49\u0E15\u0E25\u0E2D\u0E14\u0E0A\u0E35\u0E27\u0E34\u0E15 (Lifelong Learning Center)",
  "AI Agentic : \u0E2D\u0E19\u0E32\u0E04\u0E15\u0E02\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19\u0E41\u0E25\u0E30\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
  "[\u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D\u0E1E\u0E34\u0E40\u0E28\u0E29] \u0E04\u0E34\u0E14\u0E15\u0E48\u0E32\u0E07\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E23\u0E23\u0E04\u0E4C: \u0E1E\u0E25\u0E34\u0E01\u0E42\u0E09\u0E21\u0E04\u0E2D\u0E19\u0E40\u0E17\u0E19\u0E15\u0E4C\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E14\u0E49\u0E27\u0E22\u0E23\u0E30\u0E1A\u0E1A AI Multi-Agent",
  "Workshop: AI for Education & Multi-Agent Content Studio \u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E1C\u0E39\u0E49\u0E1A\u0E23\u0E34\u0E2B\u0E32\u0E23\u0E41\u0E25\u0E30\u0E04\u0E23\u0E39\u0E22\u0E38\u0E04\u0E43\u0E2B\u0E21\u0E48",
  "\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E04\u0E19\u0E17\u0E35\u0E48\u0E14\u0E35 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E2A\u0E31\u0E07\u0E04\u0E21\u0E17\u0E35\u0E48\u0E14\u0E35\u0E44\u0E14\u0E49: \u0E1E\u0E25\u0E31\u0E07\u0E04\u0E27\u0E32\u0E21\u0E23\u0E48\u0E27\u0E21\u0E21\u0E37\u0E2D\u0E02\u0E2D\u0E07\u0E0A\u0E38\u0E21\u0E0A\u0E19\u0E41\u0E25\u0E30\u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19"
];
var SAMPLE_COMMENT_AUTHORS = [
  "\u0E2D.\u0E2A\u0E32\u0E22\u0E0A\u0E25 \u0E27\u0E31\u0E12\u0E19\u0E32\u0E01\u0E38\u0E25",
  "\u0E04\u0E38\u0E13\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E0A\u0E19\u0E01 (\u0E1C\u0E39\u0E49\u0E1B\u0E01\u0E04\u0E23\u0E2D\u0E07 \u0E21.\u0E15\u0E49\u0E19)",
  "\u0E18\u0E19\u0E20\u0E31\u0E17\u0E23 \u0E28\u0E23\u0E35\u0E2A\u0E38\u0E27\u0E23\u0E23\u0E13"
];
var SAMPLE_KB_TITLES = [
  "Brand Guideline & Tone of Voice: \u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT",
  "\u0E01\u0E23\u0E2D\u0E1A\u0E21\u0E32\u0E15\u0E23\u0E10\u0E32\u0E19\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E41\u0E25\u0E30\u0E19\u0E42\u0E22\u0E1A\u0E32\u0E22\u0E23\u0E31\u0E10 (\u0E2A\u0E1E\u0E10. / \u0E2A\u0E0A. OPEC / \u0E21\u0E32\u0E15\u0E23\u0E10\u0E32\u0E19\u0E2A\u0E21\u0E23\u0E23\u0E16\u0E19\u0E30)",
  "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29: \u0E42\u0E23\u0E07\u0E40\u0E23\u0E35\u0E22\u0E19\u0E20\u0E32\u0E29\u0E32\u0E41\u0E25\u0E30\u0E2D\u0E32\u0E0A\u0E35\u0E1E \u0E44\u0E17\u0E22-\u0E40\u0E21\u0E35\u0E22\u0E19\u0E21\u0E32 & Phuket Lifelong Learning",
  "\u0E08\u0E23\u0E34\u0E22\u0E18\u0E23\u0E23\u0E21 \u0E01\u0E0E\u0E2B\u0E21\u0E32\u0E22 PDPA \u0E41\u0E25\u0E30\u0E04\u0E27\u0E32\u0E21\u0E40\u0E2A\u0E35\u0E48\u0E22\u0E07\u0E14\u0E49\u0E32\u0E19\u0E2A\u0E37\u0E48\u0E2D\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
  "\u0E07\u0E32\u0E19\u0E27\u0E34\u0E08\u0E31\u0E22\u0E41\u0E19\u0E27\u0E42\u0E19\u0E49\u0E21 AI Agentic \u0E43\u0E19\u0E23\u0E30\u0E1A\u0E1A\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32\u0E42\u0E25\u0E01 2025-2030"
];
var SAMPLE_SUBSCRIBER_EMAILS = [
  "teacher.somchai@school.ac.th",
  "nicha.parent@gmail.com"
];
var SAMPLE_SURVEY_RESPONDENTS = [
  "\u0E1C\u0E2D.\u0E01\u0E34\u0E15\u0E15\u0E34\u0E1E\u0E07\u0E28\u0E4C \u0E23\u0E31\u0E15\u0E19\u0E42\u0E0A\u0E15\u0E34",
  "\u0E04\u0E38\u0E13\u0E28\u0E34\u0E23\u0E34\u0E1E\u0E23 \u0E43\u0E08\u0E14\u0E35"
];
var SAMPLE_CAMPAIGN_TOPIC_PREFIX = "5 \u0E17\u0E31\u0E01\u0E29\u0E30\u0E2A\u0E33\u0E04\u0E31\u0E0D\u0E02\u0E2D\u0E07\u0E04\u0E23\u0E39\u0E44\u0E17\u0E22\u0E22\u0E38\u0E04 AI Copilot: \u0E40\u0E1B\u0E25";
var SAMPLE_PILLAR_KEYS = [
  "views",
  "products",
  "sponsors",
  "business",
  "community"
];
var SAMPLE_PILLAR_METRICS = [
  "148.5K Views",
  "12 \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23",
  "6 \u0E41\u0E1A\u0E23\u0E19\u0E14\u0E4C",
  "9 \u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23",
  "3,420 \u0E04\u0E19"
];
var SAMPLE_CHANNEL_HANDLES = {
  youtube: "https://www.youtube.com/watch?v=VxQwQ9vQkkc",
  facebook: "https://facebook.com/komkidbykomkrit",
  tiktok: "https://tiktok.com/@komkidbykomkrit",
  line_oa: "@komkidbykomkrit",
  x_twitter: "https://x.com/komkidbykomkrit",
  instagram: "https://instagram.com/komkidbykomkrit",
  website_blog: "http://localhost:3000",
  email_newsletter: "newsletter@komkrit.com"
};
var ph = (n) => Array(n).fill("?").join(",");
function detectSampleData() {
  const posts = db.prepare(`SELECT id, title, views FROM posts WHERE title IN (${ph(SAMPLE_POST_TITLES.length)})`).all(...SAMPLE_POST_TITLES);
  const postIds = posts.map((p) => p.id);
  const comments = postIds.length ? Number(db.prepare(`SELECT COUNT(*) c FROM comments WHERE author_name IN (${ph(SAMPLE_COMMENT_AUTHORS.length)})`).get(...SAMPLE_COMMENT_AUTHORS).c) : 0;
  const count = (sql, ...args) => Number(db.prepare(sql).get(...args).c);
  const knowledge = count(`SELECT COUNT(*) c FROM knowledge_base WHERE title IN (${ph(SAMPLE_KB_TITLES.length)})`, ...SAMPLE_KB_TITLES);
  const subscribers = count(`SELECT COUNT(*) c FROM subscribers WHERE email IN (${ph(SAMPLE_SUBSCRIBER_EMAILS.length)})`, ...SAMPLE_SUBSCRIBER_EMAILS);
  const surveys = count(`SELECT COUNT(*) c FROM audience_surveys WHERE respondent_name IN (${ph(SAMPLE_SURVEY_RESPONDENTS.length)})`, ...SAMPLE_SURVEY_RESPONDENTS);
  const campaigns = count("SELECT COUNT(*) c FROM ai_workflows WHERE topic LIKE ?", `${SAMPLE_CAMPAIGN_TOPIC_PREFIX}%`);
  const publishLogs = count(
    "SELECT COUNT(*) c FROM publish_logs WHERE workflow_id IS NULL AND created_at IN ('2025-09-15T09:05:00.000Z','2025-09-14T16:10:00.000Z')"
  );
  const pillarsWithInventedMetrics = count(
    `SELECT COUNT(*) c FROM business_pillars WHERE pillar_key IN (${ph(SAMPLE_PILLAR_KEYS.length)}) AND metric_value IN (${ph(SAMPLE_PILLAR_METRICS.length)})`,
    ...SAMPLE_PILLAR_KEYS,
    ...SAMPLE_PILLAR_METRICS
  );
  let channelsWithExampleHandles = 0;
  for (const [key, handle] of Object.entries(SAMPLE_CHANNEL_HANDLES)) {
    channelsWithExampleHandles += count("SELECT COUNT(*) c FROM channel_configs WHERE channel_key = ? AND handle_or_url = ? AND access_token = ''", key, handle);
  }
  const total = posts.length + comments + knowledge + subscribers + surveys + campaigns + publishLogs + pillarsWithInventedMetrics + channelsWithExampleHandles;
  return { posts, comments, knowledge, subscribers, surveys, campaigns, publishLogs, pillarsWithInventedMetrics, channelsWithExampleHandles, total };
}
function removeSampleData() {
  const before = detectSampleData();
  db.exec("BEGIN");
  try {
    for (const p of before.posts) deletePostRows(p.id);
    db.prepare(`DELETE FROM comments WHERE author_name IN (${ph(SAMPLE_COMMENT_AUTHORS.length)}) AND post_id NOT IN (SELECT id FROM posts)`).run(...SAMPLE_COMMENT_AUTHORS);
    db.prepare(`DELETE FROM knowledge_base WHERE title IN (${ph(SAMPLE_KB_TITLES.length)})`).run(...SAMPLE_KB_TITLES);
    db.prepare(`DELETE FROM subscribers WHERE email IN (${ph(SAMPLE_SUBSCRIBER_EMAILS.length)})`).run(...SAMPLE_SUBSCRIBER_EMAILS);
    db.prepare(`DELETE FROM audience_surveys WHERE respondent_name IN (${ph(SAMPLE_SURVEY_RESPONDENTS.length)})`).run(...SAMPLE_SURVEY_RESPONDENTS);
    db.prepare("DELETE FROM ai_workflows WHERE topic LIKE ?").run(`${SAMPLE_CAMPAIGN_TOPIC_PREFIX}%`);
    db.prepare(
      "DELETE FROM publish_logs WHERE workflow_id IS NULL AND created_at IN ('2025-09-15T09:05:00.000Z','2025-09-14T16:10:00.000Z')"
    ).run();
    db.prepare(
      `UPDATE business_pillars SET metric_value = '', status_badge = '' WHERE pillar_key IN (${ph(SAMPLE_PILLAR_KEYS.length)}) AND metric_value IN (${ph(SAMPLE_PILLAR_METRICS.length)})`
    ).run(...SAMPLE_PILLAR_KEYS, ...SAMPLE_PILLAR_METRICS);
    for (const [key, handle] of Object.entries(SAMPLE_CHANNEL_HANDLES)) {
      db.prepare("UPDATE channel_configs SET handle_or_url = '' WHERE channel_key = ? AND handle_or_url = ? AND access_token = ''").run(key, handle);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return before;
}

// server/articleShell.ts
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function absoluteUrl(base, u) {
  if (!u) return "";
  if (/^https?:\/\//i.test(u)) return u;
  return `${base}${u.startsWith("/") ? "" : "/"}${u}`;
}
function markdownToPlain(md) {
  return String(md || "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^#{1,6}\s*/gm, "").replace(/[*_`>~]/g, "").replace(/\r/g, "").trim();
}
function jsonLdSafe(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}
function buildArticleShell(template, post, base, siteName) {
  const url = `${base}/articles/${encodeURIComponent(post.slug)}`;
  const title = `${post.title} | ${siteName}`;
  const description = (post.excerpt || markdownToPlain(post.content).slice(0, 160)).replace(/\s+/g, " ").slice(0, 200);
  const image = absoluteUrl(base, post.coverImage);
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="${escapeHtml(siteName)}" />`,
    `<meta property="og:title" content="${escapeHtml(post.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    image ? `<meta property="og:image" content="${escapeHtml(image)}" />` : "",
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escapeHtml(post.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    image ? `<meta name="twitter:image" content="${escapeHtml(image)}" />` : "",
    `<meta property="article:published_time" content="${escapeHtml(post.createdAt)}" />`,
    `<meta property="article:modified_time" content="${escapeHtml(post.updatedAt)}" />`,
    `<script type="application/ld+json">${jsonLdSafe({
      "@context": "https://schema.org",
      "@type": "Article",
      headline: post.title,
      description,
      image: image ? [image] : void 0,
      datePublished: post.createdAt,
      dateModified: post.updatedAt,
      author: { "@type": "Person", name: post.author },
      mainEntityOfPage: url,
      keywords: post.tags.join(", ")
    })}</script>`
  ].filter(Boolean).join("\n    ");
  const paragraphs = markdownToPlain(post.content).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(0, 60).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br />")}</p>`).join("");
  const body = `<main data-seo-fallback><article><h1>${escapeHtml(post.title)}</h1>${post.subtitle ? `<p>${escapeHtml(post.subtitle)}</p>` : ""}${paragraphs}</article></main>`;
  let html = template.replace(/<title>[\s\S]*?<\/title>/i, "");
  html = html.replace(/<meta\s+name=["']description["'][^>]*>/i, "");
  html = html.replace(/<\/head>/i, `    ${head}
  </head>`);
  html = html.replace(/<div id="root">\s*<\/div>/i, `<div id="root">${body}</div>`);
  return html;
}
function buildNotFoundShell(template, siteName) {
  let html = template.replace(/<title>[\s\S]*?<\/title>/i, `<title>\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21 | ${escapeHtml(siteName)}</title>`);
  html = html.replace(/<\/head>/i, `    <meta name="robots" content="noindex" />
  </head>`);
  return html;
}

// server/auth.ts
import crypto6 from "node:crypto";
import fs7 from "node:fs";
import path7 from "node:path";
var TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var SCRYPT_PREFIX = "scrypt:v1:";
var LOGIN_WINDOW_MS = 15 * 60 * 1e3;
var MAX_LOGIN_ATTEMPTS = 10;
var loginAttemptsMap = /* @__PURE__ */ new Map();
var GLOBAL_MAX_FAILURES = 80;
var globalFailures = [];
var cachedAuthSecret = null;
function getOrCreateLocalAuthSecret() {
  if (cachedAuthSecret) return cachedAuthSecret;
  const keyFile = path7.join(DATA_DIR, ".admin_auth.key");
  try {
    if (fs7.existsSync(keyFile)) {
      const existing = fs7.readFileSync(keyFile, "utf8").trim();
      if (existing.length >= 32) {
        cachedAuthSecret = existing;
        return existing;
      }
    }
    const fresh = crypto6.randomBytes(32).toString("hex");
    fs7.writeFileSync(keyFile, fresh, { encoding: "utf8", mode: 384 });
    try {
      fs7.chmodSync(keyFile, 384);
    } catch {
    }
    cachedAuthSecret = fresh;
    return fresh;
  } catch {
    const ephemeral = crypto6.randomBytes(32).toString("hex");
    cachedAuthSecret = ephemeral;
    return ephemeral;
  }
}
function getAuthSecret() {
  const configured = getSettingValue("admin_auth_secret", "ADMIN_AUTH_SECRET") || (process.env.VAULT_MASTER_KEY || process.env.KOMKRIT_VAULT_SECRET || "").trim() || (process.env.BLOB_READ_WRITE_TOKEN || "").trim();
  if (configured) {
    return crypto6.createHash("sha256").update(`komkrit-hmac-v2:${configured}`).digest("hex");
  }
  if (IS_SERVERLESS && process.env.VERCEL_PROJECT_ID) {
    return crypto6.createHash("sha256").update(`komkrit-vercel-hmac:${process.env.VERCEL_PROJECT_ID}:${process.env.VERCEL_URL || ""}`).digest("hex");
  }
  return getOrCreateLocalAuthSecret();
}
function hashPasswordScrypt(plain) {
  const salt = crypto6.randomBytes(16).toString("base64url");
  const derived = crypto6.scryptSync(plain, salt, 32).toString("base64url");
  return `${SCRYPT_PREFIX}${salt}:${derived}`;
}
function verifyPasswordHash(input, stored) {
  if (!stored) return false;
  if (stored.startsWith(SCRYPT_PREFIX)) {
    const rest = stored.slice(SCRYPT_PREFIX.length);
    const [salt, hashB64] = rest.split(":");
    if (!salt || !hashB64) return false;
    try {
      const derived = crypto6.scryptSync(input, salt, 32).toString("base64url");
      return safeEqual(derived, hashB64);
    } catch {
      return false;
    }
  }
  return safeEqual(input, stored);
}
var PLACEHOLDER_PASSWORDS = /* @__PURE__ */ new Set(["change-me-strong-password", "change-me-admin"]);
var bootstrapPassword = null;
function getAdminCredentials() {
  const rawUser = getSettingValue("admin_username", "ADMIN_USERNAME");
  const rawPass = getSettingValue("admin_password", "ADMIN_PASSWORD");
  const username = rawUser && !PLACEHOLDER_PASSWORDS.has(rawUser) ? rawUser : "admin";
  if (rawPass && !PLACEHOLDER_PASSWORDS.has(rawPass)) {
    return { username, password: rawPass, bootstrap: false };
  }
  if (IS_SERVERLESS) return { username, password: null, bootstrap: false };
  if (!bootstrapPassword) {
    bootstrapPassword = crypto6.randomBytes(18).toString("base64url");
    console.warn(
      `
[SECURITY] \u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32 ADMIN_PASSWORD \u2014 \u0E2A\u0E23\u0E49\u0E32\u0E07\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E0A\u0E31\u0E48\u0E27\u0E04\u0E23\u0E32\u0E27\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E23\u0E2D\u0E1A\u0E01\u0E32\u0E23\u0E17\u0E33\u0E07\u0E32\u0E19\u0E19\u0E35\u0E49
            \u0E0A\u0E37\u0E48\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49: ${username}
            \u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E0A\u0E31\u0E48\u0E27\u0E04\u0E23\u0E32\u0E27: ${bootstrapPassword}
            \u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A\u0E41\u0E25\u0E49\u0E27\u0E40\u0E1B\u0E25\u0E35\u0E48\u0E22\u0E19\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E17\u0E31\u0E19\u0E17\u0E35 \u0E2B\u0E23\u0E37\u0E2D\u0E01\u0E33\u0E2B\u0E19\u0E14 ADMIN_PASSWORD \u0E43\u0E19 environment
`
    );
  }
  return { username, password: bootstrapPassword, bootstrap: true };
}
function isAdminPasswordConfigured() {
  return getAdminCredentials().password !== null;
}
function safeEqual(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto6.timingSafeEqual(bufA, bufB);
}
function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}
function checkLoginRateLimit(ip) {
  const now = Date.now();
  globalFailures = globalFailures.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (globalFailures.length >= GLOBAL_MAX_FAILURES) {
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - globalFailures[0])) / 1e3));
    return { allowed: false, retryAfterSec };
  }
  const prev = (loginAttemptsMap.get(ip) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  loginAttemptsMap.set(ip, prev);
  if (prev.length >= MAX_LOGIN_ATTEMPTS) {
    const oldest = prev[0];
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1e3));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}
function recordLoginFailure(ip) {
  const now = Date.now();
  const prev = (loginAttemptsMap.get(ip) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  prev.push(now);
  loginAttemptsMap.set(ip, prev);
  globalFailures.push(now);
}
function clearLoginFailures(ip) {
  loginAttemptsMap.delete(ip);
}
function verifyCredentials(usernameInput, passwordInput) {
  const { username, password } = getAdminCredentials();
  if (password === null) return false;
  const userOk = safeEqual(usernameInput.trim(), username);
  const passOk = verifyPasswordHash(passwordInput, password);
  if (userOk && passOk) {
    const dbRow = db.prepare("SELECT value FROM settings WHERE key = ?").get("admin_password");
    if (dbRow?.value && !dbRow.value.startsWith(SCRYPT_PREFIX)) {
      try {
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
          "admin_password",
          hashPasswordScrypt(passwordInput)
        );
      } catch {
      }
    }
    return true;
  }
  return false;
}
function createAdminToken(username) {
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: expiresAt }),
    "utf8"
  ).toString("base64url");
  const sig = crypto6.createHmac("sha256", getAuthSecret()).update(payload).digest("base64url");
  return {
    token: `${payload}.${sig}`,
    expiresAt
  };
}
function verifyAdminToken(token) {
  if (!token || !token.includes(".")) return { valid: false };
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return { valid: false };
  const expectedSig = crypto6.createHmac("sha256", getAuthSecret()).update(payload).digest("base64url");
  if (!safeEqual(sig, expectedSig)) return { valid: false };
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!parsed?.exp || Date.now() > Number(parsed.exp)) {
      return { valid: false };
    }
    return { valid: true, username: String(parsed.u || "admin") };
  } catch {
    return { valid: false };
  }
}
function extractBearerToken(req) {
  const header = req.headers.authorization || "";
  if (header.startsWith("Bearer ")) {
    return header.slice(7).trim();
  }
  return null;
}
function isRequestAdmin(req) {
  const token = extractBearerToken(req);
  return verifyAdminToken(token).valid;
}
function requireAdminAuth(req, res, next) {
  const token = extractBearerToken(req);
  const check = verifyAdminToken(token);
  if (!check.valid) {
    res.status(401).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25 (Admin) \u0E01\u0E48\u0E2D\u0E19\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E2A\u0E48\u0E27\u0E19\u0E19\u0E35\u0E49" });
    return;
  }
  next();
}
function updateAdminCredentials(newUsername, newPassword) {
  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  if (newUsername.trim()) {
    upsert.run("admin_username", newUsername.trim());
  }
  if (newPassword.trim()) {
    upsert.run("admin_password", hashPasswordScrypt(newPassword.trim()));
  }
}

// server/index.ts
initDatabase();
var VAULT_COOKIE_NAME = "komkrit_vault";
var VAULT_UPDATED_AT_KEY = "_vault_updated_at";
function getLocalVaultUpdatedAt() {
  const row2 = db.prepare("SELECT value FROM settings WHERE key = ?").get(VAULT_UPDATED_AT_KEY);
  const n = Number(row2?.value || "0");
  return Number.isFinite(n) ? n : 0;
}
function hasAnyStoredApiSecret() {
  const rows = db.prepare("SELECT key, value FROM settings").all();
  return rows.some(
    (r) => SECRET_SETTING_KEYS.has(r.key) && Boolean(String(r.value || "").trim())
  );
}
function exportEncryptedSettingsMap() {
  const rows = db.prepare("SELECT key, value FROM settings").all();
  const map = {};
  for (const r of rows) {
    if (!r.key || NEVER_EXPORT_SETTING_KEYS.has(r.key)) continue;
    const raw = String(r.value ?? "").trim();
    if (SECRET_SETTING_KEYS.has(r.key)) {
      map[r.key] = raw ? encryptSecretValue(raw, r.key) : "";
    } else {
      map[r.key] = raw;
    }
  }
  return map;
}
function parseCookieToken(cookieHeader, name) {
  if (!cookieHeader) return "";
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return "";
}
function writeSealedVaultCookie(req, res, sealedToken) {
  if (!IS_SERVERLESS || !sealedToken) return;
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https" || IS_SERVERLESS;
  res.setHeader(
    "Set-Cookie",
    `${VAULT_COOKIE_NAME}=${encodeURIComponent(
      sealedToken
    )}; Path=/api; Max-Age=31536000; HttpOnly; SameSite=Strict${isHttps ? "; Secure" : ""}`
  );
}
function syncSettingsFromRequestVault(req, _res) {
  if (!IS_SERVERLESS) return;
  const cookieVal = parseCookieToken(req.headers.cookie, VAULT_COOKIE_NAME);
  const parsed = unsealSettingsVaultWithMeta(cookieVal);
  if (!parsed) return;
  const localUpdatedAt = getLocalVaultUpdatedAt();
  const bestHasAnySecret = Object.entries(parsed.rows).some(
    ([k, v]) => SECRET_SETTING_KEYS.has(k) && Boolean(String(v || "").trim())
  );
  if (parsed.updatedAt > localUpdatedAt || localUpdatedAt === 0 && !hasAnyStoredApiSecret() && bestHasAnySecret) {
    const setStmt = db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)"
    );
    for (const [k, v] of Object.entries(parsed.rows)) {
      if (!k || NEVER_EXPORT_SETTING_KEYS.has(k) || typeof v !== "string") continue;
      const trimmed = v.trim();
      if (SECRET_SETTING_KEYS.has(k)) {
        const safeVal = trimmed ? isEncryptedSecret(trimmed) ? trimmed : encryptSecretValue(trimmed, k) : "";
        setStmt.run(k, safeVal);
      } else {
        setStmt.run(k, trimmed);
      }
    }
    const effectiveTs = parsed.updatedAt || Date.now();
    setStmt.run(VAULT_UPDATED_AT_KEY, String(effectiveTs));
    invalidateModelCatalogCache();
  }
}
var app = express();
app.disable("x-powered-by");
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS) || 1);
var smallJson = express.json({ limit: "256kb" });
var largeJson = express.json({ limit: "50mb" });
app.use((req, res, next) => isRequestAdmin(req) ? largeJson(req, res, next) : smallJson(req, res, next));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("Content-Security-Policy", "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
  if (String(_req.headers["x-forwarded-proto"] || _req.protocol) === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
  const rawJson = res.json.bind(res);
  res.json = ((body) => {
    if (res.statusCode >= 400 && body && typeof body === "object" && typeof body.error === "string") {
      body = { ...body, error: redactSecrets(body.error) };
    }
    return rawJson(body);
  });
  next();
});
var UPLOADS_DIR = UPLOADS_ROOT;
if (!fs8.existsSync(UPLOADS_DIR)) {
  fs8.mkdirSync(UPLOADS_DIR, { recursive: true });
}
app.use(
  "/uploads",
  (_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; media-src 'self'; img-src 'self'; sandbox");
    next();
  },
  express.static(UPLOADS_DIR)
);
var handleHealthCheck = (_req, res) => {
  res.json({
    ok: true,
    service: "komkid-by-komkrit-aiflow",
    runtime: IS_SERVERLESS ? "vercel-serverless" : "node-server",
    cloudStorage: isCloudSyncEnabled() ? "vercel-blob-encrypted-sqlite" : "local-sqlite-disk",
    node: process.version,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
};
app.get("/health", handleHealthCheck);
app.get("/api/health", handleHealthCheck);
app.use("/api", async (req, res, next) => {
  if (req.path === "/health") return next();
  try {
    const isMutation = req.method === "POST" || req.method === "PUT" || req.method === "DELETE" || req.method === "GET" && req.query.incrementView === "1";
    await syncDatabaseBeforeRequest(isMutation);
    if (isMutation && req.path !== "/auth/login") {
      const origJson = res.json.bind(res);
      const isRealWrite = req.method !== "GET";
      res.json = ((body) => {
        if (res.statusCode < 400) {
          persistDatabaseToCloud().catch((err) => {
            console.error("Cloud DB persist error:", redactSecrets(String(err)));
            return false;
          }).then((saved) => {
            if (saved === false && isRealWrite) {
              res.status(503);
              return origJson({
                error: "\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08: \u0E17\u0E35\u0E48\u0E40\u0E01\u0E47\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E02\u0E2D\u0E07\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E19\u0E35\u0E49 (Vercel Blob) \u0E44\u0E21\u0E48\u0E23\u0E31\u0E1A\u0E01\u0E32\u0E23\u0E1A\u0E31\u0E19\u0E17\u0E36\u0E01 \u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E08\u0E30\u0E44\u0E21\u0E48\u0E04\u0E07\u0E2D\u0E22\u0E39\u0E48 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E1B\u0E25\u0E14\u0E23\u0E30\u0E07\u0E31\u0E1A\u0E17\u0E35\u0E48\u0E40\u0E01\u0E47\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E43\u0E19 Vercel Dashboard \u0E2B\u0E23\u0E37\u0E2D\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E1C\u0E48\u0E32\u0E19\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C VPS",
                code: "storage_unavailable"
              });
            }
            return origJson(body);
          });
          return res;
        }
        return origJson(body);
      });
    }
    next();
  } catch (err) {
    console.error("Cloud DB sync error:", redactSecrets(String(err)));
    next();
  }
});
app.use("/api", (req, res, next) => {
  const p = req.path;
  const m = req.method.toUpperCase();
  if (m === "GET" && p === "/health") return next();
  if (p === "/auth/login" || p === "/auth/me") return next();
  if (m === "GET" && (p === "/posts" || /^\/posts\/\d+$/.test(p))) return next();
  if (m === "GET" && /^\/posts\/by-slug\/[^/]+$/.test(p)) return next();
  if (m === "GET" && p === "/channels/oauth/callback") return next();
  if (m === "POST" && /^\/posts\/\d+\/comments$/.test(p)) return next();
  if (m === "GET" && p === "/pillars") return next();
  if (m === "GET" && (p === "/site-config" || p === "/projects")) return next();
  if (m === "POST" && (p === "/subscribers" || p === "/contacts" || p === "/surveys")) {
    return next();
  }
  return requireAdminAuth(req, res, () => {
    syncSettingsFromRequestVault(req, res);
    next();
  });
});
app.post("/api/auth/login", (req, res) => {
  const ip = getClientIp(req);
  const rate = checkLoginRateLimit(ip);
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(rate.retryAfterSec));
    res.status(429).json({
      error: `\u0E1E\u0E22\u0E32\u0E22\u0E32\u0E21\u0E40\u0E02\u0E49\u0E32\u0E2A\u0E39\u0E48\u0E23\u0E30\u0E1A\u0E1A\u0E2B\u0E25\u0E32\u0E22\u0E04\u0E23\u0E31\u0E49\u0E07\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D ${Math.ceil(rate.retryAfterSec / 60)} \u0E19\u0E32\u0E17\u0E35\u0E41\u0E25\u0E49\u0E27\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48`
    });
    return;
  }
  if (!isAdminPasswordConfigured()) {
    res.status(503).json({
      error: "\u0E22\u0E31\u0E07\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E15\u0E31\u0E49\u0E07\u0E04\u0E48\u0E32\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E1C\u0E39\u0E49\u0E14\u0E39\u0E41\u0E25 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E33\u0E2B\u0E19\u0E14 ADMIN_PASSWORD (\u0E41\u0E25\u0E30 ADMIN_USERNAME) \u0E43\u0E19 Environment Variables \u0E02\u0E2D\u0E07\u0E42\u0E2E\u0E2A\u0E15\u0E4C \u0E41\u0E25\u0E49\u0E27 deploy \u0E43\u0E2B\u0E21\u0E48"
    });
    return;
  }
  const { username = "", password = "" } = req.body || {};
  if (!verifyCredentials(String(username), String(password))) {
    recordLoginFailure(ip);
    res.status(401).json({ error: "\u0E0A\u0E37\u0E48\u0E2D\u0E1C\u0E39\u0E49\u0E43\u0E0A\u0E49\u0E07\u0E32\u0E19\u0E2B\u0E23\u0E37\u0E2D\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  clearLoginFailures(ip);
  const { token, expiresAt } = createAdminToken(String(username).trim());
  res.json({ ok: true, token, username: String(username).trim(), expiresAt });
});
app.get("/api/auth/me", (req, res) => {
  const check = verifyAdminToken(extractBearerToken(req));
  if (!check.valid) {
    res.status(401).json({ authenticated: false });
    return;
  }
  res.json({ authenticated: true, username: check.username });
});
app.put("/api/auth/password", (req, res) => {
  const { currentPassword = "", newUsername = "", newPassword = "" } = req.body || {};
  const check = verifyAdminToken(extractBearerToken(req));
  if (!check.valid || !verifyCredentials(check.username || "admin", String(currentPassword))) {
    res.status(400).json({ error: "\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E1B\u0E31\u0E08\u0E08\u0E38\u0E1A\u0E31\u0E19\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  if (!String(newPassword).trim() || String(newPassword).trim().length < 6) {
    res.status(400).json({ error: "\u0E23\u0E2B\u0E31\u0E2A\u0E1C\u0E48\u0E32\u0E19\u0E43\u0E2B\u0E21\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E21\u0E35\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 6 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" });
    return;
  }
  updateAdminCredentials(String(newUsername || check.username || "admin"), String(newPassword));
  const { token, expiresAt } = createAdminToken(
    String(newUsername || check.username || "admin").trim()
  );
  res.json({ ok: true, token, expiresAt });
});
var ALLOWED_UPLOAD_EXTS = /* @__PURE__ */ new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg"
]);
var ALLOWED_UPLOAD_MIMES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/ogg"
]);
var storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const rawExt = path8.extname(file.originalname || ".jpg").toLowerCase();
    const safeExt = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : ".bin";
    cb(null, `komkrit-${Date.now()}-${Math.round(Math.random() * 1e5)}${safeExt}`);
  }
});
var upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path8.extname(file.originalname || "").toLowerCase();
    const mime = (file.mimetype || "").toLowerCase();
    if (ALLOWED_UPLOAD_EXTS.has(ext) && ALLOWED_UPLOAD_MIMES.has(mime)) {
      cb(null, true);
    } else {
      cb(new Error("\u0E0A\u0E19\u0E34\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E44\u0E21\u0E48\u0E44\u0E14\u0E49\u0E23\u0E31\u0E1A\u0E2D\u0E19\u0E38\u0E0D\u0E32\u0E15 (\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E40\u0E09\u0E1E\u0E32\u0E30\u0E20\u0E32\u0E1E JPG/PNG/WebP/GIF, \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D MP4/WebM \u0E41\u0E25\u0E30\u0E40\u0E2A\u0E35\u0E22\u0E07 MP3/WAV \u0E40\u0E17\u0E48\u0E32\u0E19\u0E31\u0E49\u0E19)"));
    }
  }
});
var ALLOWED_CHAT_EXTS = /* @__PURE__ */ new Set([
  ...ALLOWED_UPLOAD_EXTS,
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json"
]);
var chatStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const rawExt = path8.extname(file.originalname || "").toLowerCase();
    const safeExt = ALLOWED_CHAT_EXTS.has(rawExt) ? rawExt : ".bin";
    cb(null, `chat-attach-${Date.now()}-${Math.round(Math.random() * 1e5)}${safeExt}`);
  }
});
var chatUpload = multer({
  storage: chatStorage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path8.extname(file.originalname || "").toLowerCase();
    const mime = (file.mimetype || "").toLowerCase();
    if (ALLOWED_CHAT_EXTS.has(ext) || mime.startsWith("image/") || mime.startsWith("text/") || mime === "application/pdf" || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      cb(null, true);
    } else {
      cb(
        new Error(
          "\u0E23\u0E2D\u0E07\u0E23\u0E31\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E20\u0E32\u0E1E (JPG/PNG/WebP/GIF), \u0E40\u0E2D\u0E01\u0E2A\u0E32\u0E23 (PDF/DOCX/TXT/MD/CSV/JSON), \u0E27\u0E34\u0E14\u0E35\u0E42\u0E2D (MP4/MOV/WebM) \u0E41\u0E25\u0E30\u0E40\u0E2A\u0E35\u0E22\u0E07 (MP3/WAV/M4A)"
        )
      );
    }
  }
});
function maskSecret(val) {
  return maskSecretStrict(val);
}
function mapPostRow(r) {
  let tags = [];
  try {
    tags = JSON.parse(r.tags_json || "[]");
  } catch {
    tags = [];
  }
  return {
    id: r.id,
    slug: r.slug || "",
    title: r.title,
    subtitle: r.subtitle || "",
    excerpt: r.excerpt,
    content: r.content,
    category: r.category,
    contentType: r.content_type,
    coverImage: r.cover_image,
    videoUrl: r.video_url || "",
    audioUrl: r.audio_url || "",
    tags,
    author: r.author,
    status: r.status,
    isFeatured: Boolean(r.is_featured),
    views: Number(r.views || 0),
    commentsCount: Number(r.comments_count || 0),
    aiWorkflowId: r.ai_workflow_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
function mapWorkflowRow(r) {
  const safeParse = (s, fallback = {}) => {
    try {
      return JSON.parse(s || "{}");
    } catch {
      return fallback;
    }
  };
  return {
    id: r.id,
    topic: r.topic,
    inputSource: r.input_source,
    category: r.category,
    targetAudience: r.target_audience,
    businessPillar: r.business_pillar,
    flowMode: r.flow_mode,
    engineUsed: r.engine_used,
    status: r.status,
    ceoOutput: safeParse(r.ceo_json),
    researchOutput: safeParse(r.research_json),
    scriptOutput: safeParse(r.script_json),
    designOutput: safeParse(r.design_json),
    visualOutput: safeParse(r.visual_json),
    videoOutput: safeParse(r.video_json),
    audioOutput: safeParse(r.audio_json),
    qaOutput: safeParse(r.qa_json),
    analyticsOutput: safeParse(r.analytics_json),
    omnichannelOutput: safeParse(r.omnichannel_json),
    humanApproval: safeParse(r.approval_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
function mapFlowProjectRow(r) {
  let scenes = [];
  try {
    scenes = JSON.parse(r.scenes_json || "[]");
  } catch {
    scenes = [];
  }
  return {
    id: r.id,
    title: r.title,
    concept: r.concept,
    aspectRatio: r.aspect_ratio,
    resolution: r.resolution,
    videoEngine: r.video_engine,
    scenes,
    masterVideoUrl: r.master_video_url || "",
    voiceoverAudioUrl: r.voiceover_audio_url || "",
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
app.post("/api/upload", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E17\u0E35\u0E48\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14" });
    return;
  }
  const fileBuffer = fs8.readFileSync(req.file.path);
  const cloudUrl = await uploadMediaToCloudBlob(
    fileBuffer,
    req.file.filename,
    req.file.mimetype
  );
  if (cloudUrl) {
    res.json({ url: cloudUrl });
    return;
  }
  if (IS_SERVERLESS && req.file.mimetype.startsWith("image/") && req.file.size <= 4 * 1024 * 1024) {
    res.json({ url: `data:${req.file.mimetype};base64,${fileBuffer.toString("base64")}` });
    return;
  }
  res.json({ url: `/uploads/${req.file.filename}` });
});
app.post("/api/upload/chat-attachment", (req, res) => {
  chatUpload.single("file")(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({ error: uploadErr.message || "\u0E2D\u0E31\u0E1B\u0E42\u0E2B\u0E25\u0E14\u0E44\u0E1F\u0E25\u0E4C\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08" });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E17\u0E35\u0E48\u0E41\u0E19\u0E1A\u0E21\u0E32" });
      return;
    }
    try {
      let publicUrl = `/uploads/${req.file.filename}`;
      if (req.file.mimetype.startsWith("image/") || req.file.mimetype.startsWith("video/")) {
        const fileBuffer = fs8.readFileSync(req.file.path);
        const cloudUrl = await uploadMediaToCloudBlob(
          fileBuffer,
          req.file.filename,
          req.file.mimetype
        );
        if (cloudUrl) publicUrl = cloudUrl;
      }
      let originalName = req.file.originalname || req.file.filename;
      try {
        const decoded = Buffer.from(originalName, "latin1").toString("utf8");
        if (/[\u0E00-\u0E7F]/.test(decoded) && !/[\u0E00-\u0E7F]/.test(originalName)) {
          originalName = decoded;
        }
      } catch {
      }
      const info = await extractAttachmentInfo({
        filePath: req.file.path,
        originalName,
        mimeType: req.file.mimetype || "application/octet-stream",
        publicUrl,
        size: req.file.size
      });
      res.json(info);
    } catch (err) {
      res.status(500).json({ error: err.message || "\u0E1B\u0E23\u0E30\u0E21\u0E27\u0E25\u0E1C\u0E25\u0E44\u0E1F\u0E25\u0E4C\u0E41\u0E19\u0E1A\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08" });
    }
  });
});
app.get("/api/stats", (_req, res) => {
  const postsTotal = db.prepare("SELECT COUNT(*) as c FROM posts").get().c;
  const postsPublished = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'published'").get().c;
  const totalViews = db.prepare("SELECT COALESCE(SUM(views), 0) as v FROM posts").get().v || 0;
  const totalComments = db.prepare("SELECT COUNT(*) as c FROM comments").get().c;
  const totalWorkflows = db.prepare("SELECT COUNT(*) as c FROM ai_workflows").get().c;
  const pendingApprovals = db.prepare(
    "SELECT COUNT(*) as c FROM ai_workflows WHERE status IN ('pending_approval', 'revision_requested')"
  ).get().c;
  const totalSubscribers = db.prepare("SELECT COUNT(*) as c FROM subscribers").get().c;
  const unreadContacts = db.prepare("SELECT COUNT(*) as c FROM contacts WHERE status = 'unread'").get().c;
  const kbCount = db.prepare("SELECT COUNT(*) as c FROM knowledge_base").get().c;
  const mediaAssetsCount = db.prepare("SELECT COUNT(*) as c FROM ai_media_assets").get().c;
  res.json({
    postsTotal,
    postsPublished,
    totalViews,
    totalComments,
    totalWorkflows,
    pendingApprovals,
    totalSubscribers,
    unreadContacts,
    kbCount,
    mediaAssetsCount
  });
});
app.get("/api/posts", (req, res) => {
  backfillPostSlugs(db);
  const { category, type, status, q } = req.query;
  const conditions = [];
  const params = [];
  const isAdmin = isRequestAdmin(req);
  if (category && category !== "all") {
    conditions.push("p.category = ?");
    params.push(String(category));
  }
  if (type && type !== "all") {
    conditions.push("p.content_type = ?");
    params.push(String(type));
  }
  if (!isAdmin) {
    conditions.push("p.status = 'published'");
  } else if (status && status !== "all") {
    conditions.push("p.status = ?");
    params.push(String(status));
  }
  if (q && String(q).trim()) {
    const term = `%${String(q).trim()}%`;
    conditions.push(
      "(p.title LIKE ? OR p.subtitle LIKE ? OR p.excerpt LIKE ? OR p.content LIKE ? OR p.tags_json LIKE ?)"
    );
    params.push(term, term, term, term, term);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sql = `
    SELECT p.*,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments_count
    FROM posts p
    ${whereSql}
    ORDER BY p.is_featured DESC, p.created_at DESC, p.id DESC
  `;
  const rows = db.prepare(sql).all(...params);
  res.json(rows.map(mapPostRow));
});
var POST_STATUSES = ["published", "draft", "archived"];
app.get("/api/posts/by-slug/:slug", (req, res) => {
  backfillPostSlugs(db);
  let slug = "";
  try {
    slug = decodeURIComponent(String(req.params.slug || "")).normalize("NFC");
  } catch {
    res.status(400).json({ error: "slug \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  const found = /^\d+$/.test(slug) ? { postId: Number(slug), canonical: false } : findPostIdBySlug(db, slug);
  const row2 = found ? db.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments_count
           FROM posts p WHERE p.id = ?`
  ).get(found.postId) : null;
  if (!row2 || !isRequestAdmin(req) && row2.status !== "published") {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23" });
    return;
  }
  if (req.query.incrementView === "1") {
    db.prepare("UPDATE posts SET views = views + 1 WHERE id = ?").run(row2.id);
    row2.views = Number(row2.views || 0) + 1;
  }
  const comments = db.prepare("SELECT * FROM comments WHERE post_id = ? ORDER BY created_at DESC, id DESC").all(row2.id).map((c) => ({
    id: c.id,
    postId: c.post_id,
    authorName: c.author_name,
    authorRole: c.author_role,
    message: c.message,
    rating: c.rating,
    createdAt: c.created_at
  }));
  res.json({ ...mapPostRow(row2), canonical: row2.slug === slug, comments });
});
app.get("/api/posts/:id", (req, res) => {
  const id = Number(req.params.id);
  if (req.query.incrementView === "1") {
    db.prepare("UPDATE posts SET views = views + 1 WHERE id = ?").run(id);
  }
  const row2 = db.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments_count
       FROM posts p WHERE p.id = ?`
  ).get(id);
  if (!row2 || !isRequestAdmin(req) && row2.status !== "published") {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21" });
    return;
  }
  const comments = db.prepare("SELECT * FROM comments WHERE post_id = ? ORDER BY created_at DESC, id DESC").all(id).map((c) => ({
    id: c.id,
    postId: c.post_id,
    authorName: c.author_name,
    authorRole: c.author_role,
    message: c.message,
    rating: c.rating,
    createdAt: c.created_at
  }));
  res.json({ post: mapPostRow(row2), comments });
});
app.post("/api/posts", (req, res) => {
  const {
    title,
    subtitle = "",
    excerpt = "",
    content = "",
    category = "education",
    contentType = "article",
    coverImage = "/images/thumb-ai-edu.jpg",
    videoUrl = "",
    audioUrl = "",
    tags = [],
    author = "\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)",
    status = "published",
    isFeatured = false,
    slug: slugInput = ""
  } = req.body;
  if (!title || !String(title).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21/\u0E42\u0E1E\u0E2A\u0E15\u0E4C" });
    return;
  }
  if (!POST_STATUSES.includes(String(status))) {
    res.status(400).json({ error: "\u0E2A\u0E16\u0E32\u0E19\u0E30\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  const wantedSlug = String(slugInput || "").trim().normalize("NFC").toLowerCase();
  if (wantedSlug) {
    const slugErr = validateSlug(wantedSlug);
    if (slugErr) {
      res.status(400).json({ error: slugErr });
      return;
    }
    if (isSlugTaken(db, wantedSlug)) {
      res.status(409).json({ error: `slug "${wantedSlug}" \u0E16\u0E39\u0E01\u0E43\u0E0A\u0E49\u0E41\u0E25\u0E49\u0E27 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E0A\u0E49\u0E0A\u0E37\u0E48\u0E2D\u0E2D\u0E37\u0E48\u0E19` });
      return;
    }
  }
  if (isFeatured) {
    db.prepare("UPDATE posts SET is_featured = 0").run();
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const autoExcerpt = excerpt && String(excerpt).trim() ? String(excerpt).trim() : String(content).replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/[#>*_`]/g, "").replace(/\s+/g, " ").trim().slice(0, 180);
  const result = db.prepare(
    `INSERT INTO posts (
        title, subtitle, excerpt, content, category, content_type, cover_image,
        video_url, audio_url, tags_json, author, status, is_featured, views, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    String(title).trim(),
    String(subtitle),
    autoExcerpt,
    String(content),
    String(category),
    String(contentType),
    String(coverImage || "/images/thumb-ai-edu.jpg"),
    String(videoUrl || ""),
    String(audioUrl || ""),
    JSON.stringify(Array.isArray(tags) ? tags : []),
    String(author || "\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)"),
    String(status),
    isFeatured ? 1 : 0,
    now,
    now
  );
  const newPostId = Number(result.lastInsertRowid);
  setPostSlug(
    db,
    newPostId,
    wantedSlug || uniqueSlug(String(title), (c) => isSlugTaken(db, c, newPostId))
  );
  const created = db.prepare(`SELECT p.*, 0 AS comments_count FROM posts p WHERE p.id = ?`).get(newPostId);
  res.status(201).json(mapPostRow(created));
});
app.put("/api/posts/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    title = existing.title,
    subtitle = existing.subtitle,
    excerpt = existing.excerpt,
    content = existing.content,
    category = existing.category,
    contentType = existing.content_type,
    coverImage = existing.cover_image,
    videoUrl = existing.video_url,
    audioUrl = existing.audio_url || "",
    tags,
    author = existing.author,
    status = existing.status,
    isFeatured,
    views,
    slug: slugInput
  } = req.body;
  if (!POST_STATUSES.includes(String(status))) {
    res.status(400).json({ error: "\u0E2A\u0E16\u0E32\u0E19\u0E30\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  if (!String(title).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21/\u0E42\u0E1E\u0E2A\u0E15\u0E4C" });
    return;
  }
  let nextSlug = "";
  if (typeof slugInput === "string" && slugInput.trim()) {
    nextSlug = slugInput.trim().normalize("NFC").toLowerCase();
    if (nextSlug !== existing.slug) {
      const slugErr = validateSlug(nextSlug);
      if (slugErr) {
        res.status(400).json({ error: slugErr });
        return;
      }
      if (isSlugTaken(db, nextSlug, id)) {
        res.status(409).json({ error: `slug "${nextSlug}" \u0E16\u0E39\u0E01\u0E43\u0E0A\u0E49\u0E41\u0E25\u0E49\u0E27 \u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E0A\u0E49\u0E0A\u0E37\u0E48\u0E2D\u0E2D\u0E37\u0E48\u0E19` });
        return;
      }
    }
  }
  const nextFeatured = typeof isFeatured === "boolean" ? isFeatured ? 1 : 0 : existing.is_featured;
  const nextViews = typeof views === "number" && Number.isFinite(views) && views >= 0 ? Math.floor(views) : Number(existing.views || 0);
  if (nextFeatured === 1 && existing.is_featured === 0) {
    db.prepare("UPDATE posts SET is_featured = 0").run();
  }
  const tagsJson = Array.isArray(tags) ? JSON.stringify(tags) : existing.tags_json;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE posts SET
      title = ?, subtitle = ?, excerpt = ?, content = ?, category = ?,
      content_type = ?, cover_image = ?, video_url = ?, audio_url = ?, tags_json = ?,
      author = ?, status = ?, is_featured = ?, views = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    String(title).trim(),
    String(subtitle),
    String(excerpt),
    String(content),
    String(category),
    String(contentType),
    String(coverImage),
    String(videoUrl || ""),
    String(audioUrl || ""),
    tagsJson,
    String(author),
    String(status),
    nextFeatured,
    nextViews,
    now,
    id
  );
  if (nextSlug && nextSlug !== existing.slug) {
    setPostSlug(db, id, nextSlug);
  }
  const updated = db.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comments_count
       FROM posts p WHERE p.id = ?`
  ).get(id);
  res.json(mapPostRow(updated));
});
app.post("/api/posts/:id/duplicate", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E04\u0E31\u0E14\u0E25\u0E2D\u0E01" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const copyTitle = `${String(existing.title).trim()} (\u0E2A\u0E33\u0E40\u0E19\u0E32)`;
  const r = db.prepare(
    `INSERT INTO posts (
        title, subtitle, excerpt, content, category, content_type, cover_image,
        video_url, audio_url, tags_json, author, status, is_featured, views, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, 0, ?, ?)`
  ).run(
    copyTitle,
    String(existing.subtitle || ""),
    String(existing.excerpt || ""),
    String(existing.content || ""),
    String(existing.category || "education"),
    String(existing.content_type || "article"),
    String(existing.cover_image || "/images/thumb-ai-edu.jpg"),
    String(existing.video_url || ""),
    String(existing.audio_url || ""),
    String(existing.tags_json || "[]"),
    String(existing.author || "\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)"),
    now,
    now
  );
  const created = db.prepare(`SELECT p.*, 0 AS comments_count FROM posts p WHERE p.id = ?`).get(Number(r.lastInsertRowid));
  res.status(201).json(mapPostRow(created));
});
app.post("/api/posts/bulk", (req, res) => {
  const { ids, action, category } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E02\u0E48\u0E32\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 1 \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23" });
    return;
  }
  const cleanIds = ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
  if (cleanIds.length === 0) {
    res.status(400).json({ error: "\u0E23\u0E2B\u0E31\u0E2A\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (action === "publish" || action === "draft") {
      const targetStatus = action === "publish" ? "published" : "draft";
      const stmt = db.prepare("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?");
      for (const pid of cleanIds) {
        stmt.run(targetStatus, now, pid);
      }
    } else if (action === "category" && category) {
      const stmt = db.prepare("UPDATE posts SET category = ?, updated_at = ? WHERE id = ?");
      for (const pid of cleanIds) {
        stmt.run(String(category), now, pid);
      }
    } else if (action === "delete") {
      for (const pid of cleanIds) deletePostRows(pid);
    } else {
      db.exec("ROLLBACK");
      res.status(400).json({ error: "\u0E04\u0E33\u0E2A\u0E31\u0E48\u0E07\u0E08\u0E31\u0E14\u0E01\u0E32\u0E23\u0E2B\u0E25\u0E32\u0E22\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23 (bulk action) \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
      return;
    }
    db.exec("COMMIT");
    res.json({ ok: true, affected: cleanIds.length, action });
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    res.status(500).json({ error: err.message });
  }
});
app.delete("/api/posts/:id", (req, res) => {
  const id = Number(req.params.id);
  try {
    const out = deletePostCascade(id);
    if (!out) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E25\u0E1A (\u0E2D\u0E32\u0E08\u0E16\u0E39\u0E01\u0E25\u0E1A\u0E44\u0E1B\u0E41\u0E25\u0E49\u0E27)" });
      return;
    }
    res.json({ ok: true, deletedId: id, title: out.title, removedComments: out.removedComments });
  } catch {
    res.status(500).json({ error: "\u0E25\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E22\u0E31\u0E07\u0E04\u0E07\u0E2D\u0E22\u0E39\u0E48\u0E04\u0E23\u0E1A \u0E01\u0E23\u0E38\u0E13\u0E32\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48" });
  }
});
app.get("/api/comments", (_req, res) => {
  const rows = db.prepare(
    `SELECT c.*, p.title AS post_title
       FROM comments c
       LEFT JOIN posts p ON p.id = c.post_id
       ORDER BY c.created_at DESC, c.id DESC`
  ).all().map((c) => ({
    id: c.id,
    postId: c.post_id,
    postTitle: c.post_title || "\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21",
    authorName: c.author_name,
    authorRole: c.author_role,
    message: c.message,
    rating: c.rating,
    createdAt: c.created_at
  }));
  res.json(rows);
});
var publicWriteLimiter = createLimiter({
  max: 12,
  windowMs: 10 * 60 * 1e3,
  message: "\u0E2A\u0E48\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E16\u0E35\u0E48\u0E40\u0E01\u0E34\u0E19\u0E44\u0E1B \u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E2D\u0E2A\u0E31\u0E01\u0E04\u0E23\u0E39\u0E48\u0E41\u0E25\u0E49\u0E27\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48"
});
var COMMENT_ROLES = ["\u0E04\u0E23\u0E39 / \u0E1A\u0E38\u0E04\u0E25\u0E32\u0E01\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32", "\u0E19\u0E31\u0E01\u0E40\u0E23\u0E35\u0E22\u0E19 / \u0E19\u0E31\u0E01\u0E28\u0E36\u0E01\u0E29\u0E32", "\u0E19\u0E31\u0E01\u0E40\u0E23\u0E35\u0E22\u0E19", "\u0E1C\u0E39\u0E49\u0E1B\u0E01\u0E04\u0E23\u0E2D\u0E07", "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B"];
app.post("/api/posts/:id/comments", publicWriteLimiter, (req, res) => {
  const postId = Number(req.params.id);
  const post = db.prepare("SELECT id, status FROM posts WHERE id = ?").get(postId);
  if (!post || post.status !== "published" && !isRequestAdmin(req)) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1A\u0E17\u0E04\u0E27\u0E32\u0E21\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E2A\u0E14\u0E07\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19" });
    return;
  }
  const { authorName = "", authorRole = "", message = "", rating = 5 } = req.body || {};
  const name = String(authorName).replace(/\s+/g, " ").trim().slice(0, 80) || "\u0E1C\u0E39\u0E49\u0E2D\u0E48\u0E32\u0E19\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B";
  const role = COMMENT_ROLES.includes(String(authorRole)) ? String(authorRole) : "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B";
  const text = String(message).trim();
  if (!text) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E1E\u0E34\u0E21\u0E1E\u0E4C\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19" });
    return;
  }
  if (text.length > 1500) {
    res.status(400).json({ error: "\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 1,500 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" });
    return;
  }
  const stars = Math.min(5, Math.max(1, Math.floor(Number(rating)) || 5));
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const r = db.prepare(
    `INSERT INTO comments (post_id, author_name, author_role, message, rating, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
  ).run(postId, name, role, text, stars, now);
  res.status(201).json({
    id: Number(r.lastInsertRowid),
    postId,
    authorName: name,
    authorRole: role,
    message: text,
    rating: stars,
    createdAt: now
  });
});
app.put("/api/comments/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM comments WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    authorName = existing.author_name,
    authorRole = existing.author_role,
    message = existing.message,
    rating = existing.rating
  } = req.body || {};
  if (!String(message).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E04\u0E27\u0E32\u0E21\u0E04\u0E34\u0E14\u0E40\u0E2B\u0E47\u0E19" });
    return;
  }
  const cleanRating = Math.min(5, Math.max(1, Number(rating) || existing.rating || 5));
  db.prepare(
    `UPDATE comments SET author_name = ?, author_role = ?, message = ?, rating = ? WHERE id = ?`
  ).run(
    String(authorName).trim() || "\u0E1C\u0E39\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21\u0E04\u0E21\u0E04\u0E34\u0E14",
    String(authorRole).trim() || "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B",
    String(message).trim(),
    cleanRating,
    id
  );
  res.json({
    id,
    postId: existing.post_id,
    authorName: String(authorName).trim() || "\u0E1C\u0E39\u0E49\u0E15\u0E34\u0E14\u0E15\u0E32\u0E21\u0E04\u0E21\u0E04\u0E34\u0E14",
    authorRole: String(authorRole).trim() || "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B",
    message: String(message).trim(),
    rating: cleanRating,
    createdAt: existing.created_at
  });
});
app.delete("/api/comments/:id", (req, res) => {
  db.prepare("DELETE FROM comments WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/knowledge", (_req, res) => {
  const rows = db.prepare("SELECT * FROM knowledge_base ORDER BY id DESC").all().map((k) => ({
    id: k.id,
    title: k.title,
    category: k.category,
    summary: k.summary,
    content: k.content,
    sourceRef: k.source_ref,
    isActive: Boolean(k.is_active),
    createdAt: k.created_at
  }));
  res.json(rows);
});
app.post("/api/knowledge", (req, res) => {
  const {
    title,
    category = "research",
    summary = "",
    content = "",
    sourceRef = "",
    isActive = true
  } = req.body;
  if (!title || !String(title).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const r = db.prepare(
    `INSERT INTO knowledge_base (title, category, summary, content, source_ref, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    String(title).trim(),
    String(category),
    String(summary),
    String(content),
    String(sourceRef),
    isActive ? 1 : 0,
    now
  );
  res.status(201).json({
    id: Number(r.lastInsertRowid),
    title: String(title).trim(),
    category,
    summary,
    content,
    sourceRef,
    isActive: Boolean(isActive),
    createdAt: now
  });
});
app.put("/api/knowledge/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM knowledge_base WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E10\u0E32\u0E19\u0E04\u0E27\u0E32\u0E21\u0E23\u0E39\u0E49" });
    return;
  }
  const {
    title = existing.title,
    category = existing.category,
    summary = existing.summary,
    content = existing.content,
    sourceRef = existing.source_ref,
    isActive
  } = req.body;
  const activeInt = typeof isActive === "boolean" ? isActive ? 1 : 0 : existing.is_active;
  db.prepare(
    `UPDATE knowledge_base SET title = ?, category = ?, summary = ?, content = ?, source_ref = ?, is_active = ? WHERE id = ?`
  ).run(
    String(title).trim(),
    String(category),
    String(summary),
    String(content),
    String(sourceRef),
    activeInt,
    id
  );
  res.json({
    id,
    title: String(title).trim(),
    category,
    summary,
    content,
    sourceRef,
    isActive: Boolean(activeInt),
    createdAt: existing.created_at
  });
});
app.delete("/api/knowledge/:id", (req, res) => {
  db.prepare("DELETE FROM knowledge_base WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/pillars", (_req, res) => {
  const rows = db.prepare("SELECT * FROM business_pillars ORDER BY pillar_index ASC").all().map((p) => ({
    id: p.id,
    pillarIndex: p.pillar_index,
    pillarKey: p.pillar_key,
    title: p.title,
    subtitle: p.subtitle,
    description: p.description,
    metricLabel: p.metric_label,
    metricValue: p.metric_value,
    statusBadge: p.status_badge,
    actionUrl: p.action_url
  }));
  res.json(rows);
});
app.post("/api/pillars", (req, res) => {
  const {
    pillarIndex,
    pillarKey = `pillar_${Date.now()}`,
    title,
    subtitle = "",
    description = "",
    metricLabel = "\u0E15\u0E31\u0E27\u0E0A\u0E35\u0E49\u0E27\u0E31\u0E14\u0E2B\u0E25\u0E31\u0E01 (KPI)",
    metricValue = "100%",
    statusBadge = "\u0E01\u0E33\u0E25\u0E31\u0E07\u0E14\u0E33\u0E40\u0E19\u0E34\u0E19\u0E01\u0E32\u0E23",
    actionUrl = ""
  } = req.body || {};
  if (!title || !String(title).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E40\u0E2A\u0E32\u0E2B\u0E25\u0E31\u0E01\u0E18\u0E38\u0E23\u0E01\u0E34\u0E08" });
    return;
  }
  const maxIdxRow = db.prepare("SELECT COALESCE(MAX(pillar_index), 0) AS max_idx FROM business_pillars").get();
  const nextIndex = typeof pillarIndex === "number" && Number.isFinite(pillarIndex) ? Math.floor(pillarIndex) : Number(maxIdxRow?.max_idx || 0) + 1;
  const r = db.prepare(
    `INSERT INTO business_pillars (
        pillar_index, pillar_key, title, subtitle, description,
        metric_label, metric_value, status_badge, action_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    nextIndex,
    String(pillarKey).trim() || `pillar_${nextIndex}`,
    String(title).trim(),
    String(subtitle).trim(),
    String(description).trim(),
    String(metricLabel).trim(),
    String(metricValue).trim(),
    String(statusBadge).trim(),
    String(actionUrl).trim()
  );
  res.status(201).json({
    id: Number(r.lastInsertRowid),
    pillarIndex: nextIndex,
    pillarKey: String(pillarKey).trim() || `pillar_${nextIndex}`,
    title: String(title).trim(),
    subtitle: String(subtitle).trim(),
    description: String(description).trim(),
    metricLabel: String(metricLabel).trim(),
    metricValue: String(metricValue).trim(),
    statusBadge: String(statusBadge).trim(),
    actionUrl: String(actionUrl).trim()
  });
});
app.put("/api/pillars/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM business_pillars WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E40\u0E2A\u0E32\u0E2B\u0E25\u0E31\u0E01\u0E18\u0E38\u0E23\u0E01\u0E34\u0E08" });
    return;
  }
  const {
    pillarIndex = existing.pillar_index,
    pillarKey = existing.pillar_key,
    title = existing.title,
    subtitle = existing.subtitle,
    description = existing.description,
    metricLabel = existing.metric_label,
    metricValue = existing.metric_value,
    statusBadge = existing.status_badge,
    actionUrl = existing.action_url || ""
  } = req.body;
  db.prepare(
    `UPDATE business_pillars SET
      pillar_index = ?, pillar_key = ?, title = ?, subtitle = ?, description = ?,
      metric_label = ?, metric_value = ?, status_badge = ?, action_url = ?
     WHERE id = ?`
  ).run(
    Number(pillarIndex) || existing.pillar_index,
    String(pillarKey || existing.pillar_key),
    String(title).trim(),
    String(subtitle),
    String(description),
    String(metricLabel),
    String(metricValue),
    String(statusBadge || ""),
    String(actionUrl || ""),
    id
  );
  res.json({
    ok: true,
    id,
    pillarIndex: Number(pillarIndex) || existing.pillar_index,
    pillarKey: String(pillarKey || existing.pillar_key),
    title: String(title).trim(),
    subtitle: String(subtitle),
    description: String(description),
    metricLabel: String(metricLabel),
    metricValue: String(metricValue),
    statusBadge: String(statusBadge || ""),
    actionUrl: String(actionUrl || "")
  });
});
app.delete("/api/pillars/:id", (req, res) => {
  const id = Number(req.params.id);
  db.prepare("DELETE FROM business_pillars WHERE id = ?").run(id);
  res.json({ ok: true });
});
app.get("/api/ai/chat-sessions", (_req, res) => {
  const rows = db.prepare(
    `SELECT
        session_id,
        COUNT(*) AS message_count,
        MAX(created_at) AS updated_at,
        MAX(provider) AS provider,
        (SELECT content FROM ai_chat_messages m2 WHERE m2.session_id = m1.session_id AND m2.role = 'user' ORDER BY m2.id ASC LIMIT 1) AS first_user_msg,
        (SELECT content FROM ai_chat_messages m3 WHERE m3.session_id = m1.session_id ORDER BY m3.id DESC LIMIT 1) AS last_msg
      FROM ai_chat_messages m1
      GROUP BY session_id
      ORDER BY MAX(id) DESC
      LIMIT 40`
  ).all().map((r) => ({
    sessionId: r.session_id,
    title: String(r.first_user_msg || "\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E2A\u0E19\u0E17\u0E19\u0E32\u0E43\u0E2B\u0E21\u0E48").slice(0, 70),
    lastMessage: String(r.last_msg || "").slice(0, 100),
    messageCount: Number(r.message_count || 0),
    provider: r.provider || "gemini",
    updatedAt: r.updated_at
  }));
  res.json(rows);
});
app.get("/api/ai/chat/:sessionId", (req, res) => {
  const sessionId = String(req.params.sessionId || "default");
  const rows = db.prepare("SELECT * FROM ai_chat_messages WHERE session_id = ? ORDER BY id ASC").all(sessionId).map((m) => ({
    id: m.id,
    sessionId: m.session_id,
    provider: m.provider,
    model: m.model,
    role: m.role,
    content: m.content,
    reasoning: m.reasoning || "",
    latencyMs: m.latency_ms || 0,
    createdAt: m.created_at
  }));
  res.json(rows);
});
app.post("/api/ai/chat", async (req, res) => {
  try {
    const {
      sessionId = "default",
      provider = "auto",
      model,
      message,
      useKnowledgeBase = true
    } = req.body;
    const reply = await chatWithRealModel({
      sessionId: String(sessionId),
      provider,
      model: model ? String(model) : void 0,
      message: String(message || ""),
      useKnowledgeBase: Boolean(useKnowledgeBase)
    });
    res.json(reply);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.delete("/api/ai/chat/:sessionId", (req, res) => {
  const sessionId = String(req.params.sessionId || "default");
  db.prepare("DELETE FROM ai_chat_messages WHERE session_id = ?").run(sessionId);
  res.json({ ok: true });
});
app.post("/api/ai/evaluate-prompt", async (req, res) => {
  try {
    const { target = "image", sessionId, ideaText, aspectRatio, provider, model } = req.body || {};
    const evaluated = await evaluateAndBuildMediaPrompt({
      target: target === "video" ? "video" : "image",
      sessionId: sessionId ? String(sessionId) : void 0,
      ideaText: ideaText ? String(ideaText) : void 0,
      aspectRatio,
      provider,
      model
    });
    res.json(evaluated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/draft-from-chat", async (req, res) => {
  try {
    const { sessionId, ideaText, contentFormat, category, provider, model } = req.body || {};
    const draft = await draftContentFromChat({
      sessionId: sessionId ? String(sessionId) : void 0,
      ideaText: ideaText ? String(ideaText) : void 0,
      contentFormat,
      category,
      provider,
      model
    });
    res.json(draft);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/ai/media", (req, res) => {
  const { type } = req.query;
  const rows = type ? db.prepare("SELECT * FROM ai_media_assets WHERE media_type = ? ORDER BY id DESC LIMIT 60").all(String(type)) : db.prepare("SELECT * FROM ai_media_assets ORDER BY id DESC LIMIT 80").all();
  res.json(
    rows.map((a) => ({
      id: a.id,
      mediaType: a.media_type,
      provider: a.provider,
      model: a.model,
      prompt: a.prompt,
      fileUrl: a.file_url,
      mimeType: a.mime_type,
      aspectRatio: a.aspect_ratio,
      durationSec: a.duration_sec,
      resolution: a.resolution,
      interactionId: a.interaction_id,
      workflowId: a.workflow_id,
      reviewStatus: a.review_status || "approved",
      thaiSummary: a.thai_summary || "",
      createdAt: a.created_at
    }))
  );
});
app.put("/api/ai/media/:id/review", (req, res) => {
  const id = Number(req.params.id);
  const reviewStatus = req.body?.reviewStatus === "pending_review" ? "pending_review" : "approved";
  db.prepare("UPDATE ai_media_assets SET review_status = ? WHERE id = ?").run(reviewStatus, id);
  res.json({ ok: true, id, reviewStatus });
});
app.delete("/api/ai/media/:id", async (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT file_url FROM ai_media_assets WHERE id = ?").get(id);
  if (existing?.file_url) {
    if (existing.file_url.includes("blob.vercel-storage.com")) {
      await deleteMediaFromCloudBlob(existing.file_url);
    } else if (existing.file_url.startsWith("/uploads/")) {
      const abs = path8.join(UPLOADS_ROOT, existing.file_url.replace(/^\/uploads\//, ""));
      if (fs8.existsSync(abs)) {
        try {
          fs8.unlinkSync(abs);
        } catch {
        }
      }
    }
  }
  db.prepare("DELETE FROM ai_media_assets WHERE id = ?").run(id);
  res.json({ ok: true });
});
app.post("/api/ai/image/generate", async (req, res) => {
  try {
    const {
      prompt,
      provider,
      model,
      aspectRatio,
      imageSize,
      workflowId,
      thaiSummary,
      reviewStatus
    } = req.body;
    const asset = await generateRealImage({
      prompt: String(prompt || ""),
      provider,
      model,
      aspectRatio,
      imageSize,
      workflowId: workflowId ? Number(workflowId) : null,
      thaiSummary: thaiSummary ? String(thaiSummary) : "",
      reviewStatus: reviewStatus === "approved" ? "approved" : "pending_review"
    });
    if (workflowId) {
      const wfRow = db.prepare("SELECT visual_json FROM ai_workflows WHERE id = ?").get(Number(workflowId));
      if (wfRow) {
        const vj = JSON.parse(wfRow.visual_json || "{}");
        vj.generatedRealImageUrl = asset.fileUrl;
        vj.generatedSvgDataUrl = asset.fileUrl;
        db.prepare("UPDATE ai_workflows SET visual_json = ?, updated_at = ? WHERE id = ?").run(
          JSON.stringify(vj),
          (/* @__PURE__ */ new Date()).toISOString(),
          Number(workflowId)
        );
      }
    }
    res.status(201).json(asset);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/video/generate", async (req, res) => {
  try {
    const {
      prompt,
      engine,
      aspectRatio,
      durationSec,
      resolution,
      firstFrameUrl,
      lastFrameUrl,
      referenceImageUrls,
      extendVideoUrl,
      stripAudio,
      previousInteractionId,
      workflowId,
      thaiSummary
    } = req.body;
    const asset = await generateRealVideo({
      prompt: String(prompt || ""),
      engine,
      aspectRatio,
      durationSec: durationSec ? Number(durationSec) : void 0,
      resolution,
      firstFrameUrl,
      lastFrameUrl,
      referenceImageUrls,
      extendVideoUrl,
      stripAudio: Boolean(stripAudio),
      previousInteractionId,
      workflowId: workflowId ? Number(workflowId) : null,
      thaiSummary: thaiSummary ? String(thaiSummary) : "",
      reviewStatus: "pending_review"
    });
    if (workflowId) {
      const wfRow = db.prepare("SELECT video_json FROM ai_workflows WHERE id = ?").get(Number(workflowId));
      if (wfRow) {
        const vidJ = JSON.parse(wfRow.video_json || "{}");
        vidJ.generatedVideoUrl = asset.fileUrl;
        vidJ.generatedVideoModel = asset.model;
        vidJ.interactionId = asset.interactionId;
        db.prepare("UPDATE ai_workflows SET video_json = ?, updated_at = ? WHERE id = ?").run(
          JSON.stringify(vidJ),
          (/* @__PURE__ */ new Date()).toISOString(),
          Number(workflowId)
        );
      }
    }
    res.status(201).json(asset);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/audio/generate", async (req, res) => {
  try {
    const { text, provider, model, voice, style, workflowId } = req.body;
    const asset = await generateRealAudio({
      text: String(text || ""),
      provider,
      model: model ? String(model) : void 0,
      voice,
      style,
      workflowId: workflowId ? Number(workflowId) : null
    });
    if (workflowId) {
      const wfRow = db.prepare("SELECT audio_json FROM ai_workflows WHERE id = ?").get(Number(workflowId));
      if (wfRow) {
        const audJ = JSON.parse(wfRow.audio_json || "{}");
        audJ.generatedAudioUrl = asset.fileUrl;
        audJ.generatedAudioModel = asset.model;
        db.prepare("UPDATE ai_workflows SET audio_json = ?, updated_at = ? WHERE id = ?").run(
          JSON.stringify(audJ),
          (/* @__PURE__ */ new Date()).toISOString(),
          Number(workflowId)
        );
      }
    }
    res.status(201).json(asset);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/ai/flow/projects", (_req, res) => {
  const rows = db.prepare("SELECT * FROM flow_projects ORDER BY updated_at DESC, id DESC").all();
  res.json(rows.map(mapFlowProjectRow));
});
app.post("/api/ai/flow/projects", async (req, res) => {
  try {
    const {
      title,
      concept,
      sceneCount = 3,
      aspectRatio = "16:9",
      resolution = "720p",
      videoEngine = "",
      llmProvider,
      llmModel
    } = req.body;
    if (!title || !concept) {
      res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C\u0E41\u0E25\u0E30\u0E41\u0E19\u0E27\u0E04\u0E34\u0E14\u0E20\u0E32\u0E1E\u0E22\u0E19\u0E15\u0E23\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A Google Flow" });
      return;
    }
    const storyboard = await generateFlowStoryboardWithLlm({
      title: String(title).trim(),
      concept: String(concept).trim(),
      sceneCount: Number(sceneCount) || 3,
      aspectRatio,
      provider: llmProvider,
      model: llmModel
    });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const r = db.prepare(
      `INSERT INTO flow_projects (
          title, concept, aspect_ratio, resolution, video_engine,
          scenes_json, master_video_url, voiceover_audio_url, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, '', '', 'storyboard_ready', ?, ?)`
    ).run(
      String(title).trim(),
      String(concept).trim(),
      String(aspectRatio),
      String(resolution),
      String(videoEngine),
      JSON.stringify(storyboard.scenes),
      now,
      now
    );
    const created = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(Number(r.lastInsertRowid));
    res.status(201).json(mapFlowProjectRow(created));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.put("/api/ai/flow/projects/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C Google Flow" });
    return;
  }
  const mapped = mapFlowProjectRow(existing);
  const {
    title = mapped.title,
    aspectRatio = mapped.aspectRatio,
    resolution = mapped.resolution,
    videoEngine = mapped.videoEngine,
    scenes = mapped.scenes
  } = req.body;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE flow_projects SET
      title = ?, aspect_ratio = ?, resolution = ?, video_engine = ?, scenes_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    String(title),
    String(aspectRatio),
    String(resolution),
    String(videoEngine),
    JSON.stringify(scenes),
    now,
    id
  );
  const updated = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
  res.json(mapFlowProjectRow(updated));
});
app.post("/api/ai/flow/projects/:id/scene/:sceneIdx/frame", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const sceneIdx = Number(req.params.sceneIdx);
    const { which = "first", customPrompt, imageModel } = req.body;
    const existing = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C Google Flow" });
      return;
    }
    const proj = mapFlowProjectRow(existing);
    const scene = proj.scenes[sceneIdx];
    if (!scene) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E09\u0E32\u0E01\u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E38" });
      return;
    }
    const promptToUse = customPrompt || (which === "last" ? scene.lastFramePrompt : scene.firstFramePrompt);
    const imgAsset = await generateRealImage({
      prompt: promptToUse,
      provider: "gemini",
      model: imageModel || void 0,
      aspectRatio: proj.aspectRatio
    });
    if (which === "last") {
      scene.lastFrameUrl = imgAsset.fileUrl;
      if (customPrompt) scene.lastFramePrompt = customPrompt;
    } else {
      scene.firstFrameUrl = imgAsset.fileUrl;
      if (customPrompt) scene.firstFramePrompt = customPrompt;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare("UPDATE flow_projects SET scenes_json = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(proj.scenes),
      now,
      id
    );
    const updated = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    res.json(mapFlowProjectRow(updated));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/flow/projects/:id/scene/:sceneIdx/video", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const sceneIdx = Number(req.params.sceneIdx);
    const { mode = "keyframes", customMotionPrompt } = req.body;
    const existing = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C Google Flow" });
      return;
    }
    const proj = mapFlowProjectRow(existing);
    const scene = proj.scenes[sceneIdx];
    if (!scene) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E09\u0E32\u0E01\u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E38" });
      return;
    }
    const motionPrompt = customMotionPrompt || scene.videoMotionPrompt;
    const prevScene = sceneIdx > 0 ? proj.scenes[sceneIdx - 1] : null;
    const vidAsset = await generateRealVideo({
      prompt: motionPrompt,
      engine: proj.videoEngine,
      aspectRatio: proj.aspectRatio,
      durationSec: scene.durationSec || 6,
      resolution: proj.resolution,
      firstFrameUrl: mode === "keyframes" ? scene.firstFrameUrl || void 0 : void 0,
      lastFrameUrl: mode === "keyframes" && scene.firstFrameUrl && scene.lastFrameUrl ? scene.lastFrameUrl : void 0,
      extendVideoUrl: mode === "extend_prev" && prevScene?.videoClipUrl ? prevScene.videoClipUrl : void 0
    });
    scene.videoClipUrl = vidAsset.fileUrl;
    scene.interactionId = vidAsset.interactionId;
    if (customMotionPrompt) scene.videoMotionPrompt = customMotionPrompt;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      "UPDATE flow_projects SET scenes_json = ?, status = 'clips_rendering', updated_at = ? WHERE id = ?"
    ).run(JSON.stringify(proj.scenes), now, id);
    const updated = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    res.json(mapFlowProjectRow(updated));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/flow/projects/:id/voiceover", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { voice = "Kore", provider } = req.body;
    const existing = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C Google Flow" });
      return;
    }
    const proj = mapFlowProjectRow(existing);
    const fullNarration = proj.scenes.map((s) => s.narrationThai).filter(Boolean).join(" ... ");
    if (!fullNarration.trim()) {
      res.status(400).json({ error: "\u0E44\u0E21\u0E48\u0E21\u0E35\u0E1A\u0E17\u0E1E\u0E32\u0E01\u0E22\u0E4C\u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22\u0E43\u0E19\u0E09\u0E32\u0E01\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E23\u0E49\u0E32\u0E07\u0E40\u0E2A\u0E35\u0E22\u0E07" });
      return;
    }
    const audioAsset = await generateRealAudio({
      text: fullNarration,
      provider,
      voice
    });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      "UPDATE flow_projects SET voiceover_audio_url = ?, updated_at = ? WHERE id = ?"
    ).run(audioAsset.fileUrl, now, id);
    const updated = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    res.json(mapFlowProjectRow(updated));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/flow/projects/:id/assemble", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { includeVoiceover = true } = req.body;
    const existing = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E1B\u0E23\u0E40\u0E08\u0E01\u0E15\u0E4C Google Flow" });
      return;
    }
    const proj = mapFlowProjectRow(existing);
    const clipUrls = proj.scenes.map((s) => s.videoClipUrl).filter((u) => Boolean(u && u.trim()));
    const stitched = await stitchFlowScenesWithFfmpeg({
      sceneVideoUrls: clipUrls,
      aspectRatio: proj.aspectRatio,
      voiceoverAudioUrl: includeVoiceover ? proj.voiceoverAudioUrl : void 0,
      projectTitle: proj.title
    });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      "UPDATE flow_projects SET master_video_url = ?, status = 'completed', updated_at = ? WHERE id = ?"
    ).run(stitched.masterVideoUrl, now, id);
    const updated = db.prepare("SELECT * FROM flow_projects WHERE id = ?").get(id);
    res.json(mapFlowProjectRow(updated));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.delete("/api/ai/flow/projects/:id", (req, res) => {
  db.prepare("DELETE FROM flow_projects WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/ai/workflows", (_req, res) => {
  const rows = db.prepare("SELECT * FROM ai_workflows ORDER BY updated_at DESC, id DESC").all();
  res.json(rows.map(mapWorkflowRow));
});
app.post("/api/ai/workflows/run", async (req, res) => {
  try {
    const {
      topic,
      inputSource = "\u0E41\u0E19\u0E27\u0E42\u0E19\u0E49\u0E21\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32 (Trend & Research)",
      category = "ai-tech",
      targetAudience = "\u0E04\u0E23\u0E39 / \u0E1A\u0E38\u0E04\u0E25\u0E32\u0E01\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
      businessPillar = "1. VIEWS | \u0E22\u0E2D\u0E14\u0E27\u0E34\u0E27",
      flowMode = "full_8agent",
      provider,
      model,
      autoGenerateCoverImage = false
    } = req.body;
    if (!topic || !String(topic).trim()) {
      res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E2B\u0E23\u0E37\u0E2D\u0E42\u0E08\u0E17\u0E22\u0E4C\u0E2A\u0E33\u0E2B\u0E23\u0E31\u0E1A\u0E2A\u0E31\u0E48\u0E07\u0E01\u0E32\u0E23 CEO Agent" });
      return;
    }
    const result = await executeMultiAgentWorkflow({
      topic: String(topic).trim(),
      inputSource: String(inputSource),
      category: String(category),
      targetAudience: String(targetAudience),
      businessPillar: String(businessPillar),
      flowMode: flowMode === "core_3agent" ? "core_3agent" : "full_8agent",
      provider,
      model: model ? String(model) : void 0,
      autoGenerateCoverImage: Boolean(autoGenerateCoverImage)
    });
    const newId = createWorkflowRecord(
      {
        topic: String(topic).trim(),
        inputSource: String(inputSource),
        category: String(category),
        targetAudience: String(targetAudience),
        businessPillar: String(businessPillar),
        flowMode: flowMode === "core_3agent" ? "core_3agent" : "full_8agent"
      },
      result
    );
    const created = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(newId);
    res.status(201).json(mapWorkflowRow(created));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.put("/api/ai/workflows/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D AI" });
    return;
  }
  const mapped = mapWorkflowRow(existing);
  const {
    status = mapped.status,
    scriptOutput = mapped.scriptOutput,
    visualOutput = mapped.visualOutput,
    videoOutput = mapped.videoOutput,
    audioOutput = mapped.audioOutput,
    humanApproval = mapped.humanApproval,
    omnichannelOutput = mapped.omnichannelOutput
  } = req.body;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE ai_workflows SET
      status = ?, script_json = ?, visual_json = ?, video_json = ?, audio_json = ?,
      approval_json = ?, omnichannel_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    status,
    JSON.stringify(scriptOutput),
    JSON.stringify(visualOutput),
    JSON.stringify(videoOutput),
    JSON.stringify(audioOutput),
    JSON.stringify(humanApproval),
    JSON.stringify(omnichannelOutput),
    now,
    id
  );
  const updated = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
  res.json(mapWorkflowRow(updated));
});
app.post("/api/ai/workflows/:id/revision", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D AI" });
      return;
    }
    const { revisionNote = "", provider, model } = req.body;
    const result = await executeMultiAgentWorkflow({
      topic: existing.topic,
      inputSource: existing.input_source,
      category: existing.category,
      targetAudience: existing.target_audience,
      businessPillar: existing.business_pillar,
      flowMode: existing.flow_mode,
      provider,
      model,
      revisionNote: String(revisionNote)
    });
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const approval = {
      isAccurate: true,
      isAppropriate: true,
      isOnBrand: true,
      isReady: true,
      reviewerNote: `\u0E1B\u0E23\u0E31\u0E1A\u0E1B\u0E23\u0E38\u0E07\u0E14\u0E49\u0E27\u0E22 AI \u0E08\u0E23\u0E34\u0E07\u0E15\u0E32\u0E21\u0E04\u0E33\u0E41\u0E19\u0E30\u0E19\u0E33\u0E41\u0E25\u0E49\u0E27: ${revisionNote}`,
      publishedPostId: null
    };
    db.prepare(
      `UPDATE ai_workflows SET
        engine_used = ?, status = 'pending_approval',
        ceo_json = ?, research_json = ?, script_json = ?, design_json = ?, visual_json = ?,
        video_json = ?, audio_json = ?, qa_json = ?, analytics_json = ?, omnichannel_json = ?,
        approval_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      result.engineUsed,
      JSON.stringify(result.ceoOutput),
      JSON.stringify(result.researchOutput),
      JSON.stringify(result.scriptOutput),
      JSON.stringify(result.designOutput),
      JSON.stringify(result.visualOutput),
      JSON.stringify(result.videoOutput),
      JSON.stringify(result.audioOutput),
      JSON.stringify(result.qaOutput),
      JSON.stringify(result.analyticsOutput),
      JSON.stringify(result.omnichannelOutput),
      JSON.stringify(approval),
      now,
      id
    );
    const updated = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
    res.json(mapWorkflowRow(updated));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/workflows/:id/approve-publish", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E41\u0E04\u0E21\u0E40\u0E1B\u0E0D AI" });
      return;
    }
    const wf = mapWorkflowRow(existing);
    const {
      customTitle,
      customContent,
      coverImageChoice,
      videoUrlChoice,
      audioUrlChoice,
      isFeatured = false,
      reviewerNote = "\u0E2D\u0E19\u0E38\u0E21\u0E31\u0E15\u0E34\u0E42\u0E14\u0E22 Human Approval \u0E1E\u0E23\u0E49\u0E2D\u0E21\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E02\u0E36\u0E49\u0E19\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E2B\u0E25\u0E31\u0E01",
      channelsToPublish = ["Website / Blog"]
    } = req.body;
    const finalTitle = customTitle || wf.scriptOutput.selectedTitle || wf.topic;
    const finalContent = customContent || wf.scriptOutput.fullArticleMarkdown;
    const finalCover = coverImageChoice || wf.visualOutput?.generatedRealImageUrl || wf.visualOutput?.generatedSvgDataUrl || "/images/thumb-ai-edu.jpg";
    const finalVideoUrl = typeof videoUrlChoice === "string" && videoUrlChoice.trim() || wf.videoOutput?.generatedVideoUrl || "";
    const finalAudioUrl = typeof audioUrlChoice === "string" && audioUrlChoice.trim() || wf.audioOutput?.generatedAudioUrl || "";
    if (isFeatured) {
      db.prepare("UPDATE posts SET is_featured = 0").run();
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const postRes = db.prepare(
      `INSERT INTO posts (
          title, subtitle, excerpt, content, category, content_type, cover_image,
          video_url, audio_url, tags_json, author, status, is_featured, views, ai_workflow_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit) \u2022 AI+Human', 'published', ?, 1, ?, ?, ?)`
    ).run(
      finalTitle,
      wf.scriptOutput.subtitle || "",
      wf.scriptOutput.excerpt || finalTitle,
      finalContent,
      wf.category || "ai-tech",
      finalVideoUrl ? "video" : "article",
      finalCover,
      finalVideoUrl,
      finalAudioUrl,
      JSON.stringify(["AI Multi-Agent", "\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT", wf.targetAudience]),
      isFeatured ? 1 : 0,
      id,
      now,
      now
    );
    const publishedPostId = Number(postRes.lastInsertRowid);
    const channelNameMap = {
      YouTube: "youtube",
      Facebook: "facebook",
      TikTok: "tiktok",
      "LINE OA": "line_oa",
      "X (Twitter)": "x_twitter",
      Instagram: "instagram",
      "Website / Blog": "website_blog",
      "Email / Newsletter": "email_newsletter"
    };
    const succeededChannelNames = [];
    const logIns = db.prepare(`
      INSERT INTO publish_logs (
        workflow_id, post_id, channel_key, channel_name, title, content_preview,
        mode, status, external_url, response_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const chName of channelsToPublish) {
      const chKey = channelNameMap[chName] || chName;
      if (chKey === "website_blog") {
        succeededChannelNames.push("Website / Blog");
        logIns.run(
          id,
          publishedPostId,
          "website_blog",
          "Website / Blog",
          finalTitle,
          (wf.scriptOutput.excerpt || finalTitle).slice(0, 200),
          "internal_live",
          "published",
          `/?post=${publishedPostId}`,
          `\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E02\u0E36\u0E49\u0E19\u0E2B\u0E19\u0E49\u0E32\u0E40\u0E27\u0E47\u0E1A\u0E44\u0E0B\u0E15\u0E4C\u0E2B\u0E25\u0E31\u0E01\u0E08\u0E23\u0E34\u0E07\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (Post #${publishedPostId})`,
          now
        );
        continue;
      }
      const cfg = db.prepare("SELECT * FROM channel_configs WHERE channel_key = ?").get(chKey);
      const hasRealCreds = Boolean(cfg?.access_token?.trim()) || Boolean(cfg?.webhook_url?.trim()) || chKey === "email_newsletter" && Boolean(getProviderConfigs().resend.apiKey);
      if (!hasRealCreds) {
        continue;
      }
      const outcome = await dispatchSingleChannelReal({
        channelKey: chKey,
        title: finalTitle,
        content: wf.scriptOutput.excerpt || finalContent.slice(0, 1e3),
        category: wf.category || "ai-tech",
        coverImage: finalCover,
        videoUrl: finalVideoUrl,
        audioUrl: finalAudioUrl,
        workflowId: id,
        postId: publishedPostId
      });
      logIns.run(
        id,
        publishedPostId,
        outcome.channelKey,
        outcome.channelName,
        finalTitle,
        (wf.scriptOutput.excerpt || finalTitle).slice(0, 200),
        outcome.mode,
        outcome.status,
        outcome.externalUrl,
        outcome.responseNote,
        now
      );
      if (outcome.status === "published") {
        succeededChannelNames.push(outcome.channelName);
      }
    }
    const nextApproval = {
      isAccurate: true,
      isAppropriate: true,
      isOnBrand: true,
      isReady: true,
      reviewerNote,
      approvedAt: now,
      publishedPostId
    };
    const nextOmni = {
      ...wf.omnichannelOutput,
      publishedChannels: succeededChannelNames
    };
    db.prepare(
      `UPDATE ai_workflows SET status = 'published', approval_json = ?, omnichannel_json = ?, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(nextApproval), JSON.stringify(nextOmni), now, id);
    const updatedWf = db.prepare("SELECT * FROM ai_workflows WHERE id = ?").get(id);
    const createdPost = db.prepare("SELECT p.*, 0 AS comments_count FROM posts p WHERE p.id = ?").get(publishedPostId);
    res.json({
      workflow: mapWorkflowRow(updatedWf),
      post: mapPostRow(createdPost)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.delete("/api/ai/workflows/:id", (req, res) => {
  db.prepare("DELETE FROM ai_workflows WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.post("/api/ai/assist", async (req, res) => {
  try {
    const result = await assistPostContent(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/subscribers", (_req, res) => {
  const rows = db.prepare("SELECT * FROM subscribers ORDER BY created_at DESC").all().map((s) => ({
    id: s.id,
    email: s.email,
    name: s.name,
    role: s.role,
    createdAt: s.created_at
  }));
  res.json(rows);
});
app.post("/api/subscribers", publicWriteLimiter, (req, res) => {
  const { email, name = "", role = "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B" } = req.body;
  if (!email || !String(email).includes("@")) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E23\u0E2D\u0E01\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E43\u0E2B\u0E49\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO subscribers (email, name, role, created_at) VALUES (?, ?, ?, ?)`
  ).run(String(email).trim().toLowerCase(), String(name).trim(), String(role), now);
  res.status(201).json({ ok: true });
});
app.put("/api/subscribers/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM subscribers WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E23\u0E32\u0E22\u0E0A\u0E37\u0E48\u0E2D\u0E2A\u0E21\u0E32\u0E0A\u0E34\u0E01\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    email = existing.email,
    name = existing.name,
    role = existing.role
  } = req.body || {};
  const cleanEmail = String(email).trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E23\u0E2D\u0E01\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E43\u0E2B\u0E49\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  db.prepare(
    `UPDATE subscribers SET email = ?, name = ?, role = ? WHERE id = ?`
  ).run(cleanEmail, String(name).trim(), String(role).trim() || "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B", id);
  res.json({
    ok: true,
    id,
    email: cleanEmail,
    name: String(name).trim(),
    role: String(role).trim() || "\u0E1C\u0E39\u0E49\u0E2A\u0E19\u0E43\u0E08\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B",
    createdAt: existing.created_at
  });
});
app.delete("/api/subscribers/:id", (req, res) => {
  db.prepare("DELETE FROM subscribers WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/contacts", (_req, res) => {
  const rows = db.prepare("SELECT * FROM contacts ORDER BY created_at DESC").all().map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    subject: c.subject,
    message: c.message,
    status: c.status,
    createdAt: c.created_at
  }));
  res.json(rows);
});
app.post("/api/contacts", publicWriteLimiter, (req, res) => {
  const { name, email, subject = "\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D\u0E17\u0E31\u0E48\u0E27\u0E44\u0E1B", message } = req.body;
  if (!name || !email || !message) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E01\u0E23\u0E2D\u0E01\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E0A\u0E37\u0E48\u0E2D \u0E2D\u0E35\u0E40\u0E21\u0E25 \u0E41\u0E25\u0E30\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E43\u0E2B\u0E49\u0E04\u0E23\u0E1A\u0E16\u0E49\u0E27\u0E19" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT INTO contacts (name, email, subject, message, status, created_at) VALUES (?, ?, ?, ?, 'unread', ?)`
  ).run(
    String(name).trim(),
    String(email).trim(),
    String(subject).trim(),
    String(message).trim(),
    now
  );
  res.status(201).json({ ok: true });
});
app.put("/api/contacts/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM contacts WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E04\u0E27\u0E32\u0E21\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    name = existing.name,
    email = existing.email,
    subject = existing.subject,
    message = existing.message,
    status = existing.status
  } = req.body || {};
  db.prepare(
    `UPDATE contacts SET name = ?, email = ?, subject = ?, message = ?, status = ? WHERE id = ?`
  ).run(
    String(name).trim(),
    String(email).trim(),
    String(subject).trim(),
    String(message).trim(),
    String(status).trim() || "read",
    id
  );
  res.json({
    ok: true,
    id,
    name: String(name).trim(),
    email: String(email).trim(),
    subject: String(subject).trim(),
    message: String(message).trim(),
    status: String(status).trim() || "read",
    createdAt: existing.created_at
  });
});
app.put("/api/contacts/:id/read", (req, res) => {
  db.prepare("UPDATE contacts SET status = 'read' WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.delete("/api/contacts/:id", (req, res) => {
  db.prepare("DELETE FROM contacts WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/ai/models", async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    const catalog = await fetchAllConfiguredLiveModels(forceRefresh);
    res.json(catalog);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.post("/api/ai/models/provider", async (req, res) => {
  try {
    const { provider, apiKey, endpoint, projectId, location } = req.body || {};
    if (!provider) {
      res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E04\u0E48\u0E32\u0E22 AI (provider)" });
      return;
    }
    const catalog = await fetchSingleProviderLiveCatalog({
      provider,
      apiKey: typeof apiKey === "string" && apiKey !== "__KEEP__" ? apiKey : void 0,
      endpoint: typeof endpoint === "string" ? endpoint : void 0,
      projectId: typeof projectId === "string" ? projectId : void 0,
      location: typeof location === "string" ? location : void 0,
      forceRefresh: true
    });
    res.json(catalog);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/settings/ai", (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  const cfg = getProviderConfigs();
  const localUpdatedAt = getLocalVaultUpdatedAt();
  const hasAnyKey = hasAnyStoredApiSecret();
  const effectiveTs = localUpdatedAt || (hasAnyKey ? Date.now() : 0);
  if (IS_SERVERLESS && effectiveTs > 0) {
    const sealedVault = sealSettingsVaultToken(exportEncryptedSettingsMap(), effectiveTs);
    writeSealedVaultCookie(req, res, sealedVault);
  }
  res.json({
    provider: cfg.defaultProvider,
    encryptedAtRest: true,
    encryptionStandard: "AES-256-GCM",
    vaultUpdatedAt: effectiveTs,
    // Google Gemini + Image + Video + TTS (All Live API Model Discovery)
    geminiModel: cfg.gemini.model,
    geminiImageModel: cfg.gemini.imageModel,
    geminiVideoModel: cfg.gemini.videoModel,
    geminiTtsModel: cfg.gemini.ttsModel,
    hasGeminiKey: Boolean(cfg.gemini.apiKey),
    geminiKeyMasked: maskSecret(cfg.gemini.apiKey),
    // Anthropic Claude
    claudeModel: cfg.claude.model,
    hasClaudeKey: Boolean(cfg.claude.apiKey),
    claudeKeyMasked: maskSecret(cfg.claude.apiKey),
    // DeepSeek
    deepseekModel: cfg.deepseek.model,
    hasDeepseekKey: Boolean(cfg.deepseek.apiKey),
    deepseekKeyMasked: maskSecret(cfg.deepseek.apiKey),
    // OpenAI ChatGPT
    openaiModel: cfg.openai.model,
    hasOpenaiKey: Boolean(cfg.openai.apiKey),
    openaiKeyMasked: maskSecret(cfg.openai.apiKey),
    // Google Cloud Vertex AI Veo Enterprise
    vertexProjectId: cfg.vertexVeo.projectId,
    vertexLocation: cfg.vertexVeo.location,
    vertexVeoModel: cfg.vertexVeo.veoModel,
    hasVertexToken: Boolean(cfg.vertexVeo.accessToken),
    vertexTokenMasked: maskSecret(cfg.vertexVeo.accessToken),
    // ElevenLabs, HeyGen & Resend
    hasElevenlabsKey: Boolean(cfg.elevenlabs.apiKey),
    elevenlabsKeyMasked: maskSecret(cfg.elevenlabs.apiKey),
    elevenlabsModel: cfg.elevenlabs.model,
    elevenlabsVoiceId: cfg.elevenlabs.voiceId,
    hasHeygenKey: Boolean(cfg.heygen.apiKey),
    heygenKeyMasked: maskSecret(cfg.heygen.apiKey),
    heygenAvatarId: cfg.heygen.avatarId,
    heygenVoiceId: cfg.heygen.voiceId,
    hasResendKey: Boolean(cfg.resend.apiKey),
    resendKeyMasked: maskSecret(cfg.resend.apiKey),
    resendFromEmail: cfg.resend.fromEmail,
    // Custom OpenAI-compatible Server
    localEndpoint: cfg.localOpenAi.endpoint,
    localModel: cfg.localOpenAi.model,
    hasLocalKey: Boolean(cfg.localOpenAi.apiKey)
  });
});
app.put("/api/settings/ai", (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  const b = req.body || {};
  const set = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
  const saveStr = (settingKey, val) => {
    if (typeof val === "string") {
      set.run(settingKey, val.trim());
    }
  };
  const saveSecret = (settingKey, val) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (trimmed === "__KEEP__" || trimmed === "") {
      return;
    }
    if (trimmed === "__CLEAR__") {
      set.run(settingKey, "");
      return;
    }
    set.run(settingKey, encryptSecretValue(trimmed, settingKey));
  };
  saveStr("ai_provider", b.provider);
  saveStr("gemini_model", b.geminiModel);
  saveStr("gemini_image_model", b.geminiImageModel);
  saveStr("gemini_video_model", b.geminiVideoModel);
  saveStr("gemini_tts_model", b.geminiTtsModel);
  saveSecret("gemini_api_key", b.geminiApiKey);
  saveStr("claude_model", b.claudeModel);
  saveSecret("claude_api_key", b.claudeApiKey);
  saveStr("deepseek_model", b.deepseekModel);
  saveSecret("deepseek_api_key", b.deepseekApiKey);
  saveStr("openai_model", b.openaiModel);
  saveSecret("openai_api_key", b.openaiApiKey);
  saveStr("vertex_project_id", b.vertexProjectId);
  saveStr("vertex_location", b.vertexLocation);
  saveStr("vertex_veo_model", b.vertexVeoModel);
  saveSecret("vertex_access_token", b.vertexAccessToken);
  saveSecret("elevenlabs_api_key", b.elevenlabsApiKey);
  saveStr("elevenlabs_model", b.elevenlabsModel);
  saveStr("elevenlabs_voice_id", b.elevenlabsVoiceId);
  saveSecret("heygen_api_key", b.heygenApiKey);
  saveStr("heygen_avatar_id", b.heygenAvatarId);
  saveStr("heygen_voice_id", b.heygenVoiceId);
  saveSecret("resend_api_key", b.resendApiKey);
  saveStr("resend_from_email", b.resendFromEmail);
  saveStr("local_endpoint", b.localEndpoint);
  saveStr("local_model", b.localModel);
  saveSecret("local_api_key", b.localApiKey);
  const updatedAt = Date.now();
  set.run(VAULT_UPDATED_AT_KEY, String(updatedAt));
  invalidateModelCatalogCache();
  if (IS_SERVERLESS) {
    const sealedVault = sealSettingsVaultToken(exportEncryptedSettingsMap(), updatedAt);
    writeSealedVaultCookie(req, res, sealedVault);
  }
  res.json({ ok: true, encryptedAtRest: true, vaultUpdatedAt: updatedAt });
});
app.post("/api/settings/test-provider", async (req, res) => {
  const { provider, model, apiKey } = req.body || {};
  try {
    const result = await testProviderConnection({
      provider,
      model,
      apiKey
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: redactSecrets(err.message, [String(apiKey || "")]) });
  }
});
app.get("/api/heygen/catalog", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  const cat2 = await fetchHeyGenLiveCatalog();
  res.status(cat2.connected ? 200 : 400).json(cat2);
});
app.post("/api/heygen/catalog", async (req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  const candidateKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : void 0;
  const cat2 = await fetchHeyGenLiveCatalog(candidateKey || void 0);
  res.status(cat2.connected ? 200 : 400).json(cat2);
});
app.post("/api/settings/test-extra", async (req, res) => {
  const { service, apiKey } = req.body || {};
  try {
    const cfg = getProviderConfigs();
    const startedAt = Date.now();
    if (service === "elevenlabs") {
      const key = String(apiKey || "").trim() || cfg.elevenlabs.apiKey;
      if (!key) {
        res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48 ElevenLabs API Key \u0E01\u0E48\u0E2D\u0E19\u0E17\u0E14\u0E2A\u0E2D\u0E1A" });
        return;
      }
      const r = await fetch("https://api.elevenlabs.io/v1/user", {
        headers: { "xi-api-key": key }
      });
      if (!r.ok) {
        res.status(400).json({ error: `ElevenLabs API \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A HTTP ${r.status} (\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E04\u0E35\u0E22\u0E4C\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07)` });
        return;
      }
      const u = await r.json();
      const quotaUsed = u?.subscription?.character_count ?? 0;
      const quotaLimit = u?.subscription?.character_limit ?? "?";
      res.json({
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D ElevenLabs \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E42\u0E04\u0E27\u0E15\u0E49\u0E32\u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23: ${quotaUsed}/${quotaLimit})`
      });
      return;
    }
    if (service === "heygen") {
      const key = String(apiKey || "").trim() || cfg.heygen.apiKey;
      if (!key) {
        res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48 HeyGen API Key \u0E01\u0E48\u0E2D\u0E19\u0E17\u0E14\u0E2A\u0E2D\u0E1A" });
        return;
      }
      const cat2 = await fetchHeyGenLiveCatalog(key);
      if (!cat2.connected) {
        res.status(400).json({ error: cat2.error || "\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D HeyGen API \u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A API Key \u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07)" });
        return;
      }
      const thaiVoices = cat2.voices.filter((v) => /thai|^th\b/i.test(v.language)).length;
      res.json({
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D HeyGen \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E1E\u0E1A Avatar ${cat2.avatars.length} \u0E15\u0E31\u0E27, \u0E40\u0E2A\u0E35\u0E22\u0E07\u0E17\u0E31\u0E49\u0E07\u0E2B\u0E21\u0E14 ${cat2.voices.length} \u0E40\u0E2A\u0E35\u0E22\u0E07, \u0E20\u0E32\u0E29\u0E32\u0E44\u0E17\u0E22 ${thaiVoices} \u0E40\u0E2A\u0E35\u0E22\u0E07)`
      });
      return;
    }
    if (service === "resend") {
      const key = String(apiKey || "").trim() || cfg.resend.apiKey;
      if (!key) {
        res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E43\u0E2A\u0E48 Resend API Key (re_...) \u0E01\u0E48\u0E2D\u0E19\u0E17\u0E14\u0E2A\u0E2D\u0E1A" });
        return;
      }
      const r = await fetch("https://api.resend.com/domains", {
        headers: { Authorization: `Bearer ${key}` }
      });
      if (!r.ok) {
        res.status(400).json({ error: `Resend API \u0E15\u0E2D\u0E1A\u0E01\u0E25\u0E31\u0E1A HTTP ${r.status} (\u0E15\u0E23\u0E27\u0E08\u0E2A\u0E2D\u0E1A\u0E04\u0E35\u0E22\u0E4C\u0E2D\u0E35\u0E01\u0E04\u0E23\u0E31\u0E49\u0E07)` });
        return;
      }
      const d = await r.json();
      const domainCount = Array.isArray(d?.data) ? d.data.length : 0;
      res.json({
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `\u0E40\u0E0A\u0E37\u0E48\u0E2D\u0E21\u0E15\u0E48\u0E2D Resend Email API \u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 (\u0E42\u0E14\u0E40\u0E21\u0E19\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E41\u0E25\u0E49\u0E27 ${domainCount} \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23)`
      });
      return;
    }
    res.status(400).json({ error: "\u0E44\u0E21\u0E48\u0E23\u0E39\u0E49\u0E08\u0E31\u0E01\u0E1A\u0E23\u0E34\u0E01\u0E32\u0E23\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E17\u0E14\u0E2A\u0E2D\u0E1A" });
  } catch (err) {
    res.status(400).json({ error: redactSecrets(err.message, [String(apiKey || "")]) });
  }
});
app.get("/api/heygen/catalog", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  const cat2 = await fetchHeyGenLiveCatalog();
  res.status(cat2.connected ? 200 : 400).json(cat2);
});
app.post("/api/heygen/catalog", async (req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  const candidateKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : void 0;
  const cat2 = await fetchHeyGenLiveCatalog(candidateKey || void 0);
  res.status(cat2.connected ? 200 : 400).json(cat2);
});
registerChannelRoutes(app);
app.get("/api/channels", (_req, res) => {
  res.setHeader("Cache-Control", "no-store, private");
  const resendGlobalKey = getProviderConfigs().resend.apiKey;
  const rows = db.prepare("SELECT * FROM channel_configs ORDER BY id ASC").all().map((c) => {
    const decryptedTok = decryptSecretValue(c.access_token, `channel:${c.channel_key}`);
    const tok = decryptedTok || (c.channel_key === "email_newsletter" ? resendGlobalKey : "");
    return {
      id: c.id,
      channelKey: c.channel_key,
      channelName: c.channel_name,
      handleOrUrl: c.handle_or_url || "",
      enabled: Boolean(c.enabled),
      autoPublishOnApprove: Boolean(c.auto_publish),
      hasAccessToken: Boolean(tok),
      accessTokenMasked: maskSecret(tok),
      targetId: c.target_id || "",
      webhookUrl: c.webhook_url || "",
      updatedAt: c.updated_at,
      accountName: c.account_name || "",
      connectionMode: c.connection_mode || "",
      lastVerifiedAt: c.last_verified_at || "",
      connected: connectionStatus(c.channel_key).connected
    };
  });
  res.json(rows);
});
app.put("/api/channels/:key", (req, res) => {
  const key = String(req.params.key);
  const existing = db.prepare("SELECT * FROM channel_configs WHERE channel_key = ?").get(key);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E19\u0E35\u0E49" });
    return;
  }
  const {
    handleOrUrl = existing.handle_or_url,
    enabled,
    autoPublishOnApprove,
    accessToken,
    targetId = existing.target_id,
    webhookUrl = existing.webhook_url
  } = req.body;
  let nextToken = existing.access_token;
  if (typeof accessToken === "string") {
    const trimmed = accessToken.trim();
    if (trimmed === "__CLEAR__") {
      nextToken = "";
    } else if (trimmed !== "__KEEP__" && trimmed !== "") {
      nextToken = encryptSecretValue(trimmed, `channel:${key}`);
    }
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE channel_configs SET
      handle_or_url = ?, enabled = ?, auto_publish = ?,
      access_token = ?, target_id = ?, webhook_url = ?, updated_at = ?
     WHERE channel_key = ?`
  ).run(
    String(handleOrUrl),
    typeof enabled === "boolean" ? enabled ? 1 : 0 : existing.enabled,
    typeof autoPublishOnApprove === "boolean" ? autoPublishOnApprove ? 1 : 0 : existing.auto_publish,
    nextToken,
    String(targetId),
    String(webhookUrl),
    now,
    key
  );
  res.json({ ok: true });
});
async function processDueScheduledPublishes() {
  const nowIso2 = (/* @__PURE__ */ new Date()).toISOString().slice(0, 16);
  const dueRows = db.prepare(
    "SELECT * FROM publish_logs WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ?"
  ).all(nowIso2);
  if (dueRows.length === 0) return false;
  for (const row2 of dueRows) {
    const outcome = await dispatchSingleChannelReal({
      channelKey: row2.channel_key,
      title: row2.title,
      content: row2.content_preview,
      category: "education",
      coverImage: "/images/thumb-ai-edu.jpg",
      videoUrl: "",
      workflowId: row2.workflow_id,
      postId: row2.post_id
    });
    db.prepare(
      `UPDATE publish_logs SET mode = ?, status = ?, external_url = ?, response_note = ? WHERE id = ?`
    ).run(
      outcome.mode,
      outcome.status,
      outcome.externalUrl,
      outcome.responseNote,
      row2.id
    );
  }
  return true;
}
app.get("/api/publish/logs", async (_req, res) => {
  try {
    const mutated = await processDueScheduledPublishes();
    if (mutated) {
      await persistDatabaseToCloud();
    }
  } catch {
  }
  const rows = db.prepare("SELECT * FROM publish_logs ORDER BY created_at DESC, id DESC LIMIT 100").all().map((l) => ({
    id: l.id,
    workflowId: l.workflow_id,
    postId: l.post_id,
    channelKey: l.channel_key,
    channelName: l.channel_name,
    title: l.title,
    contentPreview: l.content_preview,
    mode: l.mode,
    status: l.status,
    scheduledAt: l.scheduled_at,
    externalUrl: l.external_url || "",
    responseNote: l.response_note || "",
    createdAt: l.created_at
  }));
  res.json(rows);
});
app.post("/api/publish/dispatch", async (req, res) => {
  try {
    const {
      channels = [],
      title,
      content,
      category = "education",
      coverImage = "/images/thumb-ai-edu.jpg",
      videoUrl = "",
      audioUrl = "",
      workflowId = null,
      postId = null,
      scheduledAt = null
    } = req.body;
    if (!title || !Array.isArray(channels) || channels.length === 0) {
      res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E41\u0E25\u0E30\u0E40\u0E25\u0E37\u0E2D\u0E01\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E19\u0E49\u0E2D\u0E22 1 \u0E0A\u0E48\u0E2D\u0E07\u0E17\u0E32\u0E07\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48" });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const isScheduled = Boolean(scheduledAt && String(scheduledAt).trim());
    let createdOrLinkedPostId = postId ? Number(postId) : null;
    const results = [];
    for (const chKey of channels) {
      const cfg = db.prepare("SELECT * FROM channel_configs WHERE channel_key = ?").get(String(chKey));
      const chName = cfg ? cfg.channel_name : String(chKey);
      if (isScheduled) {
        const ins2 = db.prepare(
          `INSERT INTO publish_logs (
              workflow_id, post_id, channel_key, channel_name, title, content_preview,
              mode, status, scheduled_at, external_url, response_note, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'live_api', 'scheduled', ?, '', ?, ?)`
        ).run(
          workflowId,
          createdOrLinkedPostId,
          String(chKey),
          chName,
          String(title).trim(),
          String(content || title),
          String(scheduledAt),
          `\u0E15\u0E31\u0E49\u0E07\u0E40\u0E27\u0E25\u0E32\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E08\u0E23\u0E34\u0E07\u0E2D\u0E31\u0E15\u0E42\u0E19\u0E21\u0E31\u0E15\u0E34\u0E44\u0E1B\u0E22\u0E31\u0E07 ${chName} \u0E40\u0E27\u0E25\u0E32 ${scheduledAt}`,
          now
        );
        results.push({
          id: Number(ins2.lastInsertRowid),
          channelKey: chKey,
          channelName: chName,
          mode: "live_api",
          status: "scheduled",
          externalUrl: "",
          responseNote: `\u0E15\u0E31\u0E49\u0E07\u0E40\u0E27\u0E25\u0E32\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E08\u0E23\u0E34\u0E07\u0E40\u0E27\u0E25\u0E32 ${scheduledAt}`
        });
        continue;
      }
      const outcome = await dispatchSingleChannelReal({
        channelKey: String(chKey),
        title: String(title).trim(),
        content: String(content || title),
        category: String(category),
        coverImage: String(coverImage),
        videoUrl: String(videoUrl || ""),
        audioUrl: String(audioUrl || ""),
        workflowId: workflowId ? Number(workflowId) : null,
        postId: createdOrLinkedPostId
      });
      if (outcome.createdPostId && !createdOrLinkedPostId) {
        createdOrLinkedPostId = outcome.createdPostId;
      }
      const ins = db.prepare(
        `INSERT INTO publish_logs (
            workflow_id, post_id, channel_key, channel_name, title, content_preview,
            mode, status, scheduled_at, external_url, response_note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      ).run(
        workflowId,
        createdOrLinkedPostId,
        outcome.channelKey,
        outcome.channelName,
        String(title).trim(),
        String(content || title).slice(0, 260),
        outcome.mode,
        outcome.status,
        outcome.externalUrl,
        outcome.responseNote,
        now
      );
      results.push({
        id: Number(ins.lastInsertRowid),
        ...outcome
      });
    }
    res.status(201).json({
      ok: true,
      postId: createdOrLinkedPostId,
      dispatched: results
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.put("/api/publish/logs/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM publish_logs WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E1B\u0E23\u0E30\u0E27\u0E31\u0E15\u0E34\u0E01\u0E32\u0E23\u0E40\u0E1C\u0E22\u0E41\u0E1E\u0E23\u0E48\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    title = existing.title,
    contentPreview = existing.content_preview,
    status = existing.status,
    scheduledAt = existing.scheduled_at,
    responseNote = existing.response_note
  } = req.body || {};
  db.prepare(
    `UPDATE publish_logs SET title = ?, content_preview = ?, status = ?, scheduled_at = ?, response_note = ? WHERE id = ?`
  ).run(
    String(title).trim(),
    String(contentPreview || ""),
    String(status || existing.status),
    scheduledAt ? String(scheduledAt) : null,
    String(responseNote || existing.response_note || ""),
    id
  );
  res.json({ ok: true, id });
});
app.delete("/api/publish/logs/:id", (req, res) => {
  db.prepare("DELETE FROM publish_logs WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
if (!IS_SERVERLESS) {
  const schedTimer = setInterval(async () => {
    try {
      await processDueScheduledPublishes();
    } catch {
    }
  }, 3e4);
  if (typeof schedTimer.unref === "function") {
    schedTimer.unref();
  }
}
app.get("/api/surveys", (_req, res) => {
  const rows = db.prepare("SELECT * FROM audience_surveys ORDER BY created_at DESC, id DESC").all().map((s) => ({
    id: s.id,
    respondentName: s.respondent_name,
    respondentRole: s.respondent_role,
    schoolOrOrg: s.school_or_org || "",
    preferredChannel: s.preferred_channel || "Website / Blog",
    requestedTopic: s.requested_topic,
    satisfactionScore: s.satisfaction_score,
    feedbackDetail: s.feedback_detail || "",
    createdAt: s.created_at
  }));
  res.json(rows);
});
app.post("/api/surveys", publicWriteLimiter, (req, res) => {
  const {
    respondentName = "\u0E1C\u0E39\u0E49\u0E23\u0E48\u0E27\u0E21\u0E15\u0E2D\u0E1A\u0E41\u0E1A\u0E1A\u0E2A\u0E33\u0E23\u0E27\u0E08",
    respondentRole = "\u0E04\u0E23\u0E39 / \u0E1A\u0E38\u0E04\u0E25\u0E32\u0E01\u0E23\u0E17\u0E32\u0E07\u0E01\u0E32\u0E23\u0E28\u0E36\u0E01\u0E29\u0E32",
    schoolOrOrg = "",
    preferredChannel = "LINE OA",
    requestedTopic = "",
    satisfactionScore = 5,
    feedbackDetail = ""
  } = req.body;
  if (!String(requestedTopic).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E2B\u0E23\u0E37\u0E2D\u0E2A\u0E34\u0E48\u0E07\u0E17\u0E35\u0E48\u0E2D\u0E22\u0E32\u0E01\u0E43\u0E2B\u0E49 \u0E04\u0E21\u0E04\u0E34\u0E14 \u0E19\u0E33\u0E40\u0E2A\u0E19\u0E2D" });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const r = db.prepare(
    `INSERT INTO audience_surveys (
        respondent_name, respondent_role, school_or_org, preferred_channel,
        requested_topic, satisfaction_score, feedback_detail, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    String(respondentName).trim() || "\u0E1C\u0E39\u0E49\u0E23\u0E48\u0E27\u0E21\u0E15\u0E2D\u0E1A\u0E41\u0E1A\u0E1A\u0E2A\u0E33\u0E23\u0E27\u0E08",
    String(respondentRole),
    String(schoolOrOrg).trim(),
    String(preferredChannel),
    String(requestedTopic).trim(),
    Math.min(5, Math.max(1, Number(satisfactionScore) || 5)),
    String(feedbackDetail).trim(),
    now
  );
  res.status(201).json({ id: Number(r.lastInsertRowid), ok: true });
});
app.put("/api/surveys/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM audience_surveys WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E41\u0E1A\u0E1A\u0E2A\u0E33\u0E23\u0E27\u0E08\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const {
    respondentName = existing.respondent_name,
    respondentRole = existing.respondent_role,
    schoolOrOrg = existing.school_or_org,
    preferredChannel = existing.preferred_channel,
    requestedTopic = existing.requested_topic,
    satisfactionScore = existing.satisfaction_score,
    feedbackDetail = existing.feedback_detail
  } = req.body || {};
  if (!String(requestedTopic).trim()) {
    res.status(400).json({ error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E2B\u0E31\u0E27\u0E02\u0E49\u0E2D\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E19\u0E33\u0E40\u0E2A\u0E19\u0E2D" });
    return;
  }
  const cleanScore = Math.min(5, Math.max(1, Number(satisfactionScore) || existing.satisfaction_score || 5));
  db.prepare(
    `UPDATE audience_surveys SET
      respondent_name = ?, respondent_role = ?, school_or_org = ?,
      preferred_channel = ?, requested_topic = ?, satisfaction_score = ?, feedback_detail = ?
     WHERE id = ?`
  ).run(
    String(respondentName).trim() || "\u0E1C\u0E39\u0E49\u0E23\u0E48\u0E27\u0E21\u0E15\u0E2D\u0E1A\u0E41\u0E1A\u0E1A\u0E2A\u0E33\u0E23\u0E27\u0E08",
    String(respondentRole).trim(),
    String(schoolOrOrg || "").trim(),
    String(preferredChannel || "LINE OA").trim(),
    String(requestedTopic).trim(),
    cleanScore,
    String(feedbackDetail || "").trim(),
    id
  );
  res.json({
    ok: true,
    id,
    respondentName: String(respondentName).trim() || "\u0E1C\u0E39\u0E49\u0E23\u0E48\u0E27\u0E21\u0E15\u0E2D\u0E1A\u0E41\u0E1A\u0E1A\u0E2A\u0E33\u0E23\u0E27\u0E08",
    respondentRole: String(respondentRole).trim(),
    schoolOrOrg: String(schoolOrOrg || "").trim(),
    preferredChannel: String(preferredChannel || "LINE OA").trim(),
    requestedTopic: String(requestedTopic).trim(),
    satisfactionScore: cleanScore,
    feedbackDetail: String(feedbackDetail || "").trim(),
    createdAt: existing.created_at
  });
});
app.delete("/api/surveys/:id", (req, res) => {
  db.prepare("DELETE FROM audience_surveys WHERE id = ?").run(Number(req.params.id));
  res.json({ ok: true });
});
app.get("/api/admin/export-json", (_req, res) => {
  const posts = db.prepare("SELECT * FROM posts ORDER BY id ASC").all().map(mapPostRow);
  const comments = db.prepare("SELECT * FROM comments ORDER BY id ASC").all();
  const knowledge = db.prepare("SELECT * FROM knowledge_base ORDER BY id ASC").all();
  const pillars = db.prepare("SELECT * FROM business_pillars ORDER BY pillar_index ASC").all();
  const subscribers = db.prepare("SELECT * FROM subscribers ORDER BY id ASC").all();
  const contacts = db.prepare("SELECT * FROM contacts ORDER BY id ASC").all();
  const surveys = db.prepare("SELECT * FROM audience_surveys ORDER BY id ASC").all();
  res.json({
    version: "komkid-prod-cms-v1",
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    counts: {
      posts: posts.length,
      comments: comments.length,
      knowledge: knowledge.length,
      pillars: pillars.length,
      subscribers: subscribers.length,
      contacts: contacts.length,
      surveys: surveys.length
    },
    data: {
      posts,
      comments,
      knowledge,
      pillars,
      subscribers,
      contacts,
      surveys
    }
  });
});
app.post("/api/admin/import-json", (req, res) => {
  const { data, mode = "merge" } = req.body || {};
  if (!data || typeof data !== "object") {
    res.status(400).json({ error: "\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E44\u0E1F\u0E25\u0E4C\u0E2A\u0E33\u0E23\u0E2D\u0E07\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25 (JSON Backup) \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" });
    return;
  }
  let importedPosts = 0;
  let importedKnowledge = 0;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (mode === "replace") {
      if (Array.isArray(data.posts)) {
        db.exec("DELETE FROM comments; DELETE FROM posts;");
      }
      if (Array.isArray(data.knowledge)) {
        db.exec("DELETE FROM knowledge_base;");
      }
    }
    if (Array.isArray(data.posts)) {
      const insPost = db.prepare(
        `INSERT INTO posts (
          title, subtitle, excerpt, content, category, content_type, cover_image,
          video_url, audio_url, tags_json, author, status, is_featured, views, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const p of data.posts) {
        if (!p || !p.title) continue;
        insPost.run(
          String(p.title).trim(),
          String(p.subtitle || ""),
          String(p.excerpt || p.title),
          String(p.content || ""),
          String(p.category || "education"),
          String(p.contentType || p.content_type || "article"),
          String(p.coverImage || p.cover_image || "/images/thumb-ai-edu.jpg"),
          String(p.videoUrl || p.video_url || ""),
          String(p.audioUrl || p.audio_url || ""),
          Array.isArray(p.tags) ? JSON.stringify(p.tags) : String(p.tags_json || "[]"),
          String(p.author || "\u0E04\u0E21\u0E01\u0E24\u0E0A (Komkrit)"),
          String(p.status || "published"),
          p.isFeatured || p.is_featured ? 1 : 0,
          Number(p.views || 1),
          String(p.createdAt || p.created_at || now),
          now
        );
        importedPosts++;
      }
    }
    if (Array.isArray(data.knowledge)) {
      const insKb = db.prepare(
        `INSERT INTO knowledge_base (title, category, summary, content, source_ref, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const k of data.knowledge) {
        if (!k || !k.title) continue;
        insKb.run(
          String(k.title).trim(),
          String(k.category || "research"),
          String(k.summary || ""),
          String(k.content || ""),
          String(k.sourceRef || k.source_ref || ""),
          k.isActive === false || k.is_active === 0 ? 0 : 1,
          String(k.createdAt || k.created_at || now)
        );
        importedKnowledge++;
      }
    }
    db.exec("COMMIT");
    res.json({
      ok: true,
      importedPosts,
      importedKnowledge
    });
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    res.status(500).json({ error: err.message });
  }
});
app.get("/api/storage/status", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await getStorageStatus());
});
app.get("/api/admin/sample-data", (_req, res) => {
  res.json(detectSampleData());
});
app.post("/api/admin/sample-data/remove", (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: "\u0E15\u0E49\u0E2D\u0E07\u0E22\u0E37\u0E19\u0E22\u0E31\u0E19\u0E01\u0E32\u0E23\u0E25\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07" });
    return;
  }
  try {
    res.json({ ok: true, removed: removeSampleData() });
  } catch {
    res.status(500).json({ error: "\u0E25\u0E1A\u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E15\u0E31\u0E27\u0E2D\u0E22\u0E48\u0E32\u0E07\u0E44\u0E21\u0E48\u0E2A\u0E33\u0E40\u0E23\u0E47\u0E08 \u0E02\u0E49\u0E2D\u0E21\u0E39\u0E25\u0E22\u0E31\u0E07\u0E2D\u0E22\u0E39\u0E48\u0E04\u0E23\u0E1A \u0E01\u0E23\u0E38\u0E13\u0E32\u0E25\u0E2D\u0E07\u0E43\u0E2B\u0E21\u0E48" });
  }
});
registerWorkspaceRoutes(app);
var PROVIDER_LABELS = {
  gemini: "Google Gemini",
  openai: "OpenAI ChatGPT",
  claude: "Anthropic Claude",
  deepseek: "DeepSeek",
  openai_compatible: "\u0E40\u0E0B\u0E34\u0E23\u0E4C\u0E1F\u0E40\u0E27\u0E2D\u0E23\u0E4C\u0E20\u0E32\u0E22\u0E43\u0E19 (OpenAI-Compatible)"
};
function readRoutingConfig() {
  const enabledRow = db.prepare("SELECT value FROM settings WHERE key = 'ai_failover_enabled'").get();
  return {
    failoverEnabled: enabledRow?.value !== "0",
    fallbackOrder: readProviderOrder("ai_fallback_order", STANDARD_ORDER),
    economyOrder: readProviderOrder("ai_economy_order", ECONOMY_ORDER)
  };
}
app.get("/api/ai/health", (_req, res) => {
  const configured = configuredProviderSet();
  const snap = new Map(getHealthSnapshot().map((h) => [h.provider, h]));
  const now = Date.now();
  const providers = Object.keys(PROVIDER_LABELS).map((id) => {
    const h = snap.get(id);
    const isConfigured = configured.has(id);
    const cooling = Boolean(h && h.openUntil > now);
    return {
      id,
      label: PROVIDER_LABELS[id],
      configured: isConfigured,
      state: !isConfigured ? "unconfigured" : cooling ? "cooldown" : h?.consecutiveFailures ? "degraded" : "ok",
      cooldownRemainingSec: cooling ? Math.ceil((h.openUntil - now) / 1e3) : 0,
      consecutiveFailures: h?.consecutiveFailures || 0,
      lastError: h?.lastError || "",
      lastErrorKind: h?.lastKind || "",
      lastErrorAt: h?.lastErrorAt ? new Date(h.lastErrorAt).toISOString() : null,
      lastOkAt: h?.lastOkAt ? new Date(h.lastOkAt).toISOString() : null
    };
  });
  const day = db.prepare(
    `SELECT COUNT(*) AS calls, SUM(ok = 0) AS failures,
              SUM(ok = 1 AND failed_over_from != '') AS failovers,
              SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
              SUM(cached_tokens) AS cached_tokens
       FROM ai_call_log WHERE created_at > datetime('now','-1 day')`
  ).get();
  const recent = db.prepare(
    `SELECT created_at, provider, model, tier, ok, error, error_kind, failed_over_from
       FROM ai_call_log WHERE ok = 0 OR failed_over_from != '' ORDER BY id DESC LIMIT 8`
  ).all();
  res.json({
    ...readRoutingConfig(),
    providers,
    last24h: {
      calls: day.calls || 0,
      failures: day.failures || 0,
      failovers: day.failovers || 0,
      inputTokens: day.input_tokens || 0,
      outputTokens: day.output_tokens || 0,
      cachedInputTokens: day.cached_tokens || 0
    },
    recentEvents: recent
  });
});
app.post("/api/ai/health/reset", (req, res) => {
  const provider = req.body?.provider ? String(req.body.provider) : void 0;
  if (provider && !PROVIDER_LABELS[provider]) {
    res.status(400).json({ error: "\u0E44\u0E21\u0E48\u0E23\u0E39\u0E49\u0E08\u0E31\u0E01\u0E04\u0E48\u0E32\u0E22 AI \u0E17\u0E35\u0E48\u0E23\u0E30\u0E1A\u0E38" });
    return;
  }
  resetHealth(provider);
  res.json({ ok: true });
});
app.put("/api/ai/routing", (req, res) => {
  const b = req.body || {};
  const valid = Object.keys(PROVIDER_LABELS);
  const cleanOrder = (v) => {
    if (v === void 0) return null;
    if (!Array.isArray(v)) throw new Error("\u0E25\u0E33\u0E14\u0E31\u0E1A\u0E04\u0E48\u0E32\u0E22\u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23");
    const list = v.map(String);
    const bad = list.find((x) => !valid.includes(x));
    if (bad) throw new Error(`\u0E44\u0E21\u0E48\u0E23\u0E39\u0E49\u0E08\u0E31\u0E01\u0E04\u0E48\u0E32\u0E22 AI: ${bad}`);
    return Array.from(new Set(list));
  };
  try {
    const fb = cleanOrder(b.fallbackOrder);
    const eco = cleanOrder(b.economyOrder);
    const set = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
    if (fb) set.run("ai_fallback_order", JSON.stringify(fb));
    if (eco) set.run("ai_economy_order", JSON.stringify(eco));
    if (typeof b.failoverEnabled === "boolean") {
      set.run("ai_failover_enabled", b.failoverEnabled ? "1" : "0");
    }
    res.json(readRoutingConfig());
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/ai/batches", (_req, res) => {
  res.json({
    maxItems: MAX_BATCH_ITEMS,
    backgroundCapable: !IS_SERVERLESS,
    batches: listBatches(20)
  });
});
app.post("/api/ai/batches", (req, res) => {
  try {
    const b = req.body || {};
    const { id, duplicates } = createBatch({
      name: b.name,
      topics: b.topics,
      options: {
        mode: b.mode,
        concurrency: b.concurrency,
        category: b.category,
        inputSource: b.inputSource,
        targetAudience: b.targetAudience,
        businessPillar: b.businessPillar,
        flowMode: b.flowMode,
        provider: b.provider,
        autoGenerateCoverImage: b.autoGenerateCoverImage
      }
    });
    startBackground(id);
    res.status(201).json({ ...summarizeBatch(id), duplicatesRemoved: duplicates });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.get("/api/ai/batches/:id", (req, res) => {
  const s2 = summarizeBatch(Number(req.params.id));
  if (!s2) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A Batch \u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23" });
    return;
  }
  res.json(s2);
});
app.post("/api/ai/batches/:id/process", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const budgetMs = IS_SERVERLESS ? Math.min(Number(req.body?.budgetMs) || 4e4, 45e3) : Math.min(Number(req.body?.budgetMs) || 2e4, 12e4);
    res.json(await processBatch(id, { budgetMs }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/ai/batches/:id/cancel", (req, res) => {
  try {
    res.json(cancelBatch(Number(req.params.id)));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});
app.post("/api/ai/batches/:id/retry-failed", (req, res) => {
  try {
    const id = Number(req.params.id);
    const out = retryFailed(id);
    startBackground(id);
    res.json(out);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});
var SITE_TEXT_LIMITS = {
  brandTitle: 80,
  brandSub: 80,
  slogan: 200,
  heroSubtitle: 300,
  heroQuote: 400,
  heroSignature: 80,
  authorName: 120,
  authorRole: 200,
  authorBio: 600,
  authorQuote: 400,
  aboutVision: 400,
  aboutStory: 3e3,
  featuredVideoTitle: 300,
  featuredVideoDesc: 1e3,
  contactLocation: 200,
  seoTitle: 200,
  seoDescription: 400
};
var SITE_URL_FIELDS = [
  "featuredVideoUrl",
  "socialX",
  "socialYoutube",
  "socialFacebook",
  "socialInstagram",
  "socialLineOa"
];
var SITE_IMAGE_FIELDS = ["heroImageUrl", "authorImageUrl"];
var HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function cleanHttpUrl(v, allowRelative = false) {
  const raw = String(v ?? "").trim();
  if (!raw) return "";
  if (raw.length > 2e3) return null;
  if (allowRelative && /^\/(?!\/)[^\s]*$/.test(raw)) return raw;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
function cleanHostname(v) {
  return String(v ?? "").trim().replace(/^https?:\/\//i, "").replace(/[\/?#].*$/, "").replace(/\.$/, "").toLowerCase();
}
function readSiteConfigRecord() {
  const row2 = db.prepare("SELECT config_json, updated_at FROM site_config WHERE id = 1").get();
  let parsed = {};
  try {
    parsed = row2?.config_json ? JSON.parse(row2.config_json) : {};
  } catch {
    parsed = {};
  }
  const merged = { ...DEFAULT_SITE_CONFIG };
  for (const k of Object.keys(DEFAULT_SITE_CONFIG)) {
    if (parsed[k] !== void 0 && parsed[k] !== null) merged[k] = parsed[k];
  }
  if (!Array.isArray(merged.domains)) merged.domains = DEFAULT_SITE_CONFIG.domains;
  return { ...merged, updatedAt: row2?.updated_at || (/* @__PURE__ */ new Date()).toISOString() };
}
function sanitizeSiteConfigInput(incoming) {
  const out = {};
  for (const [k, max] of Object.entries(SITE_TEXT_LIMITS)) {
    if (incoming[k] === void 0) continue;
    const v = String(incoming[k] ?? "").trim();
    if (v.length > max) return { ok: false, error: `\u0E1F\u0E34\u0E25\u0E14\u0E4C ${k} \u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 ${max} \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23` };
    out[k] = v;
  }
  for (const k of SITE_URL_FIELDS) {
    if (incoming[k] === void 0) continue;
    const v = cleanHttpUrl(incoming[k]);
    if (v === null) return { ok: false, error: `\u0E25\u0E34\u0E07\u0E01\u0E4C ${k} \u0E15\u0E49\u0E2D\u0E07\u0E02\u0E36\u0E49\u0E19\u0E15\u0E49\u0E19\u0E14\u0E49\u0E27\u0E22 http:// \u0E2B\u0E23\u0E37\u0E2D https://` };
    out[k] = v;
  }
  for (const k of SITE_IMAGE_FIELDS) {
    if (incoming[k] === void 0) continue;
    const v = cleanHttpUrl(incoming[k], true);
    if (v === null) return { ok: false, error: `\u0E17\u0E35\u0E48\u0E2D\u0E22\u0E39\u0E48\u0E23\u0E39\u0E1B ${k} \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07` };
    out[k] = v;
  }
  if (incoming.contactEmail !== void 0) {
    const e = String(incoming.contactEmail ?? "").trim();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
      return { ok: false, error: "\u0E23\u0E39\u0E1B\u0E41\u0E1A\u0E1A\u0E2D\u0E35\u0E40\u0E21\u0E25\u0E15\u0E34\u0E14\u0E15\u0E48\u0E2D\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" };
    }
    out.contactEmail = e;
  }
  if (incoming.primaryDomain !== void 0) {
    const d = cleanHostname(incoming.primaryDomain);
    if (!HOSTNAME_RE.test(d)) return { ok: false, error: "\u0E42\u0E14\u0E40\u0E21\u0E19\u0E2B\u0E25\u0E31\u0E01\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" };
    out.primaryDomain = d;
  }
  if (incoming.domains !== void 0) {
    if (!Array.isArray(incoming.domains)) return { ok: false, error: "domains \u0E15\u0E49\u0E2D\u0E07\u0E40\u0E1B\u0E47\u0E19\u0E23\u0E32\u0E22\u0E01\u0E32\u0E23" };
    const list = Array.from(new Set(incoming.domains.map(cleanHostname).filter(Boolean)));
    if (list.length > 20) return { ok: false, error: "\u0E40\u0E1E\u0E34\u0E48\u0E21\u0E42\u0E14\u0E40\u0E21\u0E19\u0E44\u0E14\u0E49\u0E44\u0E21\u0E48\u0E40\u0E01\u0E34\u0E19 20 \u0E23\u0E32\u0E22\u0E01\u0E32\u0E23" };
    const bad = list.find((d) => !HOSTNAME_RE.test(d));
    if (bad) return { ok: false, error: `\u0E42\u0E14\u0E40\u0E21\u0E19 "${bad}" \u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07` };
    out.domains = list;
  }
  return { ok: true, value: out };
}
function cleanStringList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x ?? "").trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems);
}
var PROJECT_STATUSES = ["active", "draft", "archived"];
function mapSpecialProjectRow(r) {
  let highlights = [];
  let tags = [];
  try {
    highlights = JSON.parse(r.highlights_json || "[]");
  } catch {
    highlights = [];
  }
  try {
    tags = JSON.parse(r.tags_json || "[]");
  } catch {
    tags = [];
  }
  return {
    id: r.id,
    badgeLabel: r.badge_label || "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29",
    title: r.title,
    subtitle: r.subtitle || "",
    description: r.description || "",
    highlights: Array.isArray(highlights) ? highlights : [],
    tags: Array.isArray(tags) ? tags : [],
    ctaLabel: r.cta_label || "\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14",
    ctaUrl: r.cta_url || "",
    status: r.status || "active",
    sortOrder: Number(r.sort_order || 1),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}
function buildProjectInput(b, base) {
  const pick = (k, d) => b[k] !== void 0 ? b[k] : base ? base[k] : d;
  const title = String(pick("title", "")).trim();
  if (!title) return { ok: false, error: "\u0E01\u0E23\u0E38\u0E13\u0E32\u0E23\u0E30\u0E1A\u0E38\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23" };
  if (title.length > 200) return { ok: false, error: "\u0E0A\u0E37\u0E48\u0E2D\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 200 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" };
  const status = String(pick("status", "active")).trim() || "active";
  if (!PROJECT_STATUSES.includes(status)) return { ok: false, error: "\u0E2A\u0E16\u0E32\u0E19\u0E30\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E44\u0E21\u0E48\u0E16\u0E39\u0E01\u0E15\u0E49\u0E2D\u0E07" };
  const ctaUrl = cleanHttpUrl(pick("ctaUrl", ""));
  if (ctaUrl === null) return { ok: false, error: "\u0E25\u0E34\u0E07\u0E01\u0E4C\u0E1B\u0E38\u0E48\u0E21\u0E15\u0E49\u0E2D\u0E07\u0E02\u0E36\u0E49\u0E19\u0E15\u0E49\u0E19\u0E14\u0E49\u0E27\u0E22 http:// \u0E2B\u0E23\u0E37\u0E2D https://" };
  const description = String(pick("description", "")).trim();
  if (description.length > 5e3) return { ok: false, error: "\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14\u0E22\u0E32\u0E27\u0E40\u0E01\u0E34\u0E19 5000 \u0E15\u0E31\u0E27\u0E2D\u0E31\u0E01\u0E29\u0E23" };
  return {
    ok: true,
    value: {
      badgeLabel: (String(pick("badgeLabel", "")).trim() || "\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E1E\u0E34\u0E40\u0E28\u0E29").slice(0, 60),
      title,
      subtitle: String(pick("subtitle", "")).trim().slice(0, 300),
      description,
      highlights: cleanStringList(pick("highlights", []), 12, 300),
      tags: cleanStringList(pick("tags", []), 12, 60),
      ctaLabel: (String(pick("ctaLabel", "")).trim() || "\u0E14\u0E39\u0E23\u0E32\u0E22\u0E25\u0E30\u0E40\u0E2D\u0E35\u0E22\u0E14").slice(0, 60),
      ctaUrl,
      status,
      sortOrder: Math.max(1, Math.min(9999, Math.floor(Number(pick("sortOrder", 1))) || 1))
    }
  };
}
app.get("/api/site-config", (_req, res) => {
  res.json(readSiteConfigRecord());
});
app.put("/api/site-config", (req, res) => {
  const checked = sanitizeSiteConfigInput(req.body || {});
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  const { updatedAt: _ignored, ...current } = readSiteConfigRecord();
  const next = { ...current, ...checked.value };
  if (!next.domains.includes(next.primaryDomain)) {
    next.domains = [next.primaryDomain, ...next.domains];
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    "INSERT OR REPLACE INTO site_config (id, config_json, updated_at) VALUES (1, ?, ?)"
  ).run(JSON.stringify(next), now);
  res.json({ ...next, updatedAt: now });
});
app.get("/api/projects", (req, res) => {
  const isAdmin = isRequestAdmin(req);
  const rows = db.prepare(
    isAdmin ? "SELECT * FROM special_projects ORDER BY sort_order ASC, id DESC" : "SELECT * FROM special_projects WHERE status = 'active' ORDER BY sort_order ASC, id DESC"
  ).all();
  res.json(rows.map(mapSpecialProjectRow));
});
app.post("/api/projects", (req, res) => {
  const checked = buildProjectInput(req.body || {}, null);
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  const v = checked.value;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const info = db.prepare(
    `INSERT INTO special_projects (
        badge_label, title, subtitle, description, highlights_json, tags_json,
        cta_label, cta_url, status, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    v.badgeLabel,
    v.title,
    v.subtitle,
    v.description,
    JSON.stringify(v.highlights),
    JSON.stringify(v.tags),
    v.ctaLabel,
    v.ctaUrl,
    v.status,
    v.sortOrder,
    now,
    now
  );
  const created = db.prepare("SELECT * FROM special_projects WHERE id = ?").get(Number(info.lastInsertRowid));
  res.status(201).json(mapSpecialProjectRow(created));
});
app.put("/api/projects/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM special_projects WHERE id = ?").get(id);
  if (!existing) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E41\u0E01\u0E49\u0E44\u0E02" });
    return;
  }
  const checked = buildProjectInput(req.body || {}, mapSpecialProjectRow(existing));
  if (!checked.ok) {
    res.status(400).json({ error: checked.error });
    return;
  }
  const v = checked.value;
  db.prepare(
    `UPDATE special_projects SET
      badge_label = ?, title = ?, subtitle = ?, description = ?,
      highlights_json = ?, tags_json = ?, cta_label = ?, cta_url = ?,
      status = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    v.badgeLabel,
    v.title,
    v.subtitle,
    v.description,
    JSON.stringify(v.highlights),
    JSON.stringify(v.tags),
    v.ctaLabel,
    v.ctaUrl,
    v.status,
    v.sortOrder,
    (/* @__PURE__ */ new Date()).toISOString(),
    id
  );
  res.json(mapSpecialProjectRow(db.prepare("SELECT * FROM special_projects WHERE id = ?").get(id)));
});
app.delete("/api/projects/:id", (req, res) => {
  const info = db.prepare("DELETE FROM special_projects WHERE id = ?").run(Number(req.params.id));
  if (!info.changes) {
    res.status(404).json({ error: "\u0E44\u0E21\u0E48\u0E1E\u0E1A\u0E42\u0E04\u0E23\u0E07\u0E01\u0E32\u0E23\u0E17\u0E35\u0E48\u0E15\u0E49\u0E2D\u0E07\u0E01\u0E32\u0E23\u0E25\u0E1A" });
    return;
  }
  res.json({ ok: true });
});
function isNonPublicIPv4(ip) {
  const o = ip.split(".").map(Number);
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = o;
  return a === 0 || a === 10 || a === 127 || a >= 224 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 192 && b === 0;
}
function dnsTargets() {
  return {
    vpsIp: process.env.DNS_TARGET_VPS_IP || "5.183.33.183",
    vercelIp: process.env.DNS_TARGET_VERCEL_IP || "76.76.21.21",
    vercelCname: process.env.DNS_TARGET_VERCEL_CNAME || "cname.vercel-dns.com"
  };
}
app.get("/api/domains/status", async (_req, res) => {
  const dns = await import("node:dns/promises");
  const cfg = readSiteConfigRecord();
  const targets = dnsTargets();
  const list = Array.from(
    new Set([cfg.primaryDomain, ...cfg.domains || []].filter(Boolean))
  ).slice(0, 20);
  const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
  const results = await Promise.all(
    list.map(async (domain) => {
      const [ips, cn] = await Promise.all([
        dns.resolve4(domain).catch(() => []),
        dns.resolveCname(domain).catch(() => [])
      ]);
      const dnsConnected = ips.length > 0 || cn.length > 0;
      const publicOnly = ips.length > 0 && ips.every((ip) => !isNonPublicIPv4(ip));
      let target = "none";
      if (dnsConnected) {
        if (ips.includes(targets.vpsIp)) target = "vps";
        else if (ips.includes(targets.vercelIp) || cn.some((c) => c.toLowerCase().includes("vercel")))
          target = "vercel";
        else target = "other";
      }
      let httpsReachable = false;
      let httpStatus = null;
      if (dnsConnected && (publicOnly || ips.length === 0 && cn.length > 0)) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 4e3);
        try {
          let probe = await fetch(`https://${domain}/api/health`, {
            method: "GET",
            redirect: "manual",
            signal: ac.signal
          });
          if (probe.status === 404 || probe.status === 405) {
            probe = await fetch(`https://${domain}/`, {
              method: "HEAD",
              redirect: "manual",
              signal: ac.signal
            });
          }
          httpStatus = probe.status;
          httpsReachable = probe.status >= 200 && probe.status < 400;
        } catch {
          httpsReachable = false;
        } finally {
          clearTimeout(timer);
        }
      }
      return {
        domain,
        isPrimary: domain === cfg.primaryDomain,
        resolvedIps: ips,
        cnames: cn,
        dnsConnected,
        target,
        httpsReachable,
        httpStatus,
        checkedAt
      };
    })
  );
  res.json({
    primaryDomain: cfg.primaryDomain,
    checkedAt,
    recommendedTargets: targets,
    results
  });
});
function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
var indexTemplateCache = "";
async function loadIndexTemplate(req) {
  if (indexTemplateCache) return indexTemplateCache;
  const local = path8.resolve(process.cwd(), "dist", "index.html");
  try {
    if (fs8.existsSync(local)) {
      indexTemplateCache = fs8.readFileSync(local, "utf8");
      return indexTemplateCache;
    }
  } catch {
  }
  try {
    const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0];
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    if (host) {
      const r = await fetch(`${proto}://${host}/index.html`);
      if (r.ok) {
        const html = await r.text();
        if (/<div id="root">/.test(html)) {
          indexTemplateCache = html;
          return html;
        }
      }
    }
  } catch {
  }
  return "";
}
app.get("/articles/:slug", async (req, res, next) => {
  const template = await loadIndexTemplate(req);
  if (!template) return next();
  const cfg = readSiteConfigRecord();
  const siteName = `${cfg.brandTitle} ${cfg.brandSub}`.trim();
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  let slug = "";
  try {
    slug = decodeURIComponent(String(req.params.slug || "")).normalize("NFC");
  } catch {
    res.status(404).send(buildNotFoundShell(template, siteName));
    return;
  }
  backfillPostSlugs(db);
  const found = /^\d+$/.test(slug) ? { postId: Number(slug), canonical: false } : findPostIdBySlug(db, slug);
  const row2 = found ? db.prepare("SELECT * FROM posts WHERE id = ?").get(found.postId) : null;
  if (!row2 || row2.status !== "published") {
    res.status(404).send(buildNotFoundShell(template, siteName));
    return;
  }
  if (!found.canonical) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    res.redirect(301, `/articles/${encodeURIComponent(row2.slug)}${qs}`);
    return;
  }
  const post = mapPostRow(row2);
  const base = `https://${cfg.primaryDomain}`;
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=10");
  res.status(200).send(
    buildArticleShell(
      template,
      {
        title: post.title,
        subtitle: post.subtitle,
        excerpt: post.excerpt,
        content: post.content,
        coverImage: post.coverImage,
        slug: post.slug,
        author: post.author,
        category: post.category,
        tags: post.tags,
        createdAt: post.createdAt,
        updatedAt: post.updatedAt
      },
      base,
      siteName
    )
  );
});
app.get("/robots.txt", (_req, res) => {
  const cfg = readSiteConfigRecord();
  const base = `https://${cfg.primaryDomain}`;
  res.type("text/plain").send(
    `User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Sitemap: ${base}/sitemap.xml
`
  );
});
app.get("/sitemap.xml", (_req, res) => {
  const cfg = readSiteConfigRecord();
  const base = `https://${cfg.primaryDomain}`;
  backfillPostSlugs(db);
  const published = db.prepare("SELECT id, slug, updated_at FROM posts WHERE status = 'published' ORDER BY created_at DESC").all();
  const urls = [
    `<url><loc>${xmlEscape(base)}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
    ...published.map(
      (p) => `<url><loc>${xmlEscape(`${base}/articles/${encodeURIComponent(p.slug)}`)}</loc><lastmod>${(p.updated_at || (/* @__PURE__ */ new Date()).toISOString()).slice(0, 10)}</lastmod><priority>0.8</priority></url>`
    )
  ].join("\n");
  res.type("application/xml").send(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`
  );
});
async function startServer() {
  const port = Number(process.env.PORT || 3e3);
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vitePkg = "vite";
    const { createServer: createViteServer } = await import(vitePkg);
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path8.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path8.join(distDir, "index.html"));
    });
  }
  app.use((err, _req, res, next) => {
    if (err instanceof URIError || err?.status === 400) {
      return res.status(400).json({ error: "Invalid request URI or payload" });
    }
    return next(err);
  });
  app.listen(port, "0.0.0.0", () => {
    console.log(
      `
\u0E04\u0E21\u0E04\u0E34\u0E14 by KOMKRIT WebApp & Real Multi-LLM + Google Veo/Flow Studio running at http://0.0.0.0:${port}
`
    );
  });
}
if (!IS_SERVERLESS) {
  startServer();
  resumeBatchesOnBoot();
}
var index_default = app;
export {
  app,
  index_default as default
};
