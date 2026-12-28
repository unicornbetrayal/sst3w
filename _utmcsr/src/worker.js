import { DurableObject } from "cloudflare:workers";

const SESSION_DAYS = 30;
const MAX_FAILED_LOGINS = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_BODY = 512 * 1024;
const MAX_IMPORT = 1000;
const FIRST_MEET = "Meet 1";
const SPLITS = ["nether", "bastion", "fortress", "blind", "stronghold", "end"];

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith("/api/")) {
      return new Response("Not found", { status: 404 });
    }
    return env.LEADERBOARD.get(env.LEADERBOARD.idFromName("club")).fetch(request);
  },
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

function text(value, label, max, required = false) {
  if (value != null && typeof value !== "string") throw new ApiError(400, `${label} must be text.`);
  const clean = (value ?? "").replace(/\s+/g, " ").trim();
  if (required && !clean) throw new ApiError(400, `${label} is required.`);
  if (clean.length > max) throw new ApiError(400, `${label} is too long (max ${max} characters).`);
  return clean;
}

function person(body) {
  const username = text(body?.username, "Username", 40);
  const name = text(body?.name, "Name", 80) || username;
  if (!name) throw new ApiError(400, "Enter a name or a username.");
  return { name, username };
}

function splitTimes(input, finish) {
  const splits = {};
  for (const key of SPLITS) {
    const ms = input?.[key];
    if (ms == null) continue;
    if (!Number.isSafeInteger(ms) || ms <= 0) throw new ApiError(400, "One of the splits isn't a valid time.");
    if (ms > finish) throw new ApiError(400, "Splits can't be later than the finish time.");
    splits[key] = ms;
  }
  const times = Object.values(splits);
  if (splits.nether > Math.min(...times)) throw new ApiError(400, "Nether enter has to be the first split.");
  if (splits.end < Math.max(...times)) throw new ApiError(400, "End enter has to be the last split before the finish.");
  return splits;
}

function idPrefix(name, year) {
  const words = name
    .normalize("NFD")
    .toUpperCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Z]/g, ""))
    .filter(Boolean);
  const last = words.length ? words[words.length - 1] : "";
  const first = words.length > 1 ? words[0] : "";
  return year + (last + first).slice(0, 4).padEnd(4, "X");
}

export class Leaderboard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS people (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS meets (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          person_id TEXT NOT NULL REFERENCES people(id),
          meet_id INTEGER NOT NULL REFERENCES meets(id),
          ms INTEGER NOT NULL, date TEXT NOT NULL, video TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS failed_logins (ip TEXT NOT NULL, at INTEGER NOT NULL);
      `);
      if (!this.sql.exec("SELECT * FROM results LIMIT 0").columnNames.includes("splits")) {
        this.sql.exec("ALTER TABLE results ADD COLUMN splits TEXT NOT NULL DEFAULT '{}'");
      }
      ctx.storage.transactionSync(() => this.shortenIds());
      if (!(await ctx.storage.get("seeded"))) {
        this.sql.exec("INSERT INTO meets (name) VALUES (?)", FIRST_MEET);
        await ctx.storage.put("seeded", true);
      }
    });
  }

  one(query, ...args) {
    return this.sql.exec(query, ...args).toArray()[0];
  }

  newId(name, year = String(new Date().getUTCFullYear())) {
    const prefix = idPrefix(name, year);
    let n = 1;
    const id = () => prefix + String(n).padStart(2, "0");
    while (this.one("SELECT 1 AS taken FROM people WHERE id = ?", id())) n++;
    return id();
  }

  shortenIds() {
    for (const p of this.sql.exec("SELECT * FROM people ORDER BY rowid").toArray()) {
      if (!/^\d{4}[A-Z]{6}\d+$/.test(p.id)) continue;
      const id = this.newId(p.name, p.id.slice(0, 4));
      this.sql.exec("INSERT INTO people VALUES (?, ?, ?)", id, p.name, p.username);
      this.sql.exec("UPDATE results SET person_id = ? WHERE person_id = ?", id, p.id);
      this.sql.exec("DELETE FROM people WHERE id = ?", p.id);
    }
  }

  async fetch(request) {
    try {
      return await this.route(request);
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: "Something went wrong on the server." }, 500);
    }
  }

  async route(request) {
    const url = new URL(request.url);
    const [resource, id, extra] = url.pathname.slice("/api/".length).split("/");
    const { method } = request;
    if (extra !== undefined) throw new ApiError(404, "Not found.");

    if (method === "GET" && !id) {
      if (resource === "data") return json(this.data());
      if (resource === "session") {
        return json({ admin: await this.isAdmin(request), captcha: this.env.TURNSTILE_SITE_KEY ?? null });
      }
    }
    if (method === "GET") throw new ApiError(404, "Not found.");

    if (request.headers.get("Origin") !== url.origin) throw new ApiError(403, "Cross-site request blocked.");
    const body = await this.body(request);

    if (method === "POST" && resource === "login" && !id) return this.login(request, body);
    if (method === "POST" && resource === "logout" && !id) return this.logout(request);

    if (!(await this.isAdmin(request))) throw new ApiError(401, "Please log in again.");

    const handler = {
      "POST people": () => this.importPeople(body),
      "PUT people": () => this.updatePerson(id, body),
      "DELETE people": () => this.deletePerson(id),
      "POST meets": () => this.saveMeet(null, body),
      "PUT meets": () => this.saveMeet(id, body),
      "DELETE meets": () => this.deleteMeet(id),
      "POST results": () => this.saveResult(null, body),
      "PUT results": () => this.saveResult(id, body),
      "DELETE results": () => this.deleteResult(id),
    }[`${method} ${resource}`];
    if (!handler || (method === "POST") === Boolean(id)) throw new ApiError(404, "Not found.");
    return json(this.ctx.storage.transactionSync(handler) ?? { ok: true });
  }

  async body(request) {
    const raw = await request.text();
    if (raw.length > MAX_BODY) throw new ApiError(413, "That's too much data at once.");
    if (!raw) return {};
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      throw new ApiError(400, "Invalid request.");
    }
  }

  data() {
    return {
      people: this.sql.exec("SELECT * FROM people ORDER BY name COLLATE NOCASE").toArray(),
      meets: this.sql.exec("SELECT * FROM meets ORDER BY id DESC").toArray(),
      results: this.sql.exec("SELECT * FROM results ORDER BY ms, date, id").toArray()
        .map((r) => ({ ...r, splits: JSON.parse(r.splits) })),
    };
  }

  async sessionKey(request) {
    const token = /(?:^|;\s*)session=([0-9a-f]{64})/.exec(request.headers.get("Cookie") ?? "")?.[1];
    return token && this.env.ADMIN_PASSWORD ? hex(await sha256(`${token}:${this.env.ADMIN_PASSWORD}`)) : null;
  }

  async isAdmin(request) {
    const key = await this.sessionKey(request);
    return Boolean(key && this.one("SELECT 1 AS ok FROM sessions WHERE key = ? AND expires > ?", key, Date.now()));
  }

  async checkCaptcha(token, ip) {
    const { TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secret } = this.env;
    if (!siteKey && !secret) return;
    if (!siteKey || !secret) throw new ApiError(503, "The captcha needs both of its keys set in Cloudflare.");
    if (typeof token !== "string" || !token) throw new ApiError(400, "Complete the captcha first.");
    let result;
    try {
      const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, response: token, remoteip: ip }),
      });
      result = await res.json();
    } catch {
      throw new ApiError(503, "Couldn't check the captcha. Please try again.");
    }
    if (!result.success) throw new ApiError(403, "The captcha check failed. Please try again.");
  }

  async login(request, body) {
    const password = this.env.ADMIN_PASSWORD;
    if (!password) throw new ApiError(503, "No admin password has been set in Cloudflare yet.");

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    await this.checkCaptcha(body.captcha, ip);
    const now = Date.now();
    const [given, actual] = await Promise.all([sha256(String(body.password ?? "")), sha256(password)]);

    this.sql.exec("DELETE FROM failed_logins WHERE at < ?", now - LOGIN_WINDOW_MS);
    if (this.one("SELECT COUNT(*) AS n FROM failed_logins WHERE ip = ?", ip).n >= MAX_FAILED_LOGINS) {
      throw new ApiError(429, "Too many wrong passwords. Try again in 15 minutes.");
    }
    if (!crypto.subtle.timingSafeEqual(given, actual)) {
      this.sql.exec("INSERT INTO failed_logins VALUES (?, ?)", ip, now);
      throw new ApiError(401, "Wrong password.");
    }

    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    const key = hex(await sha256(`${token}:${password}`));
    this.sql.exec("DELETE FROM sessions WHERE expires < ?", now);
    this.sql.exec("INSERT INTO sessions VALUES (?, ?)", key, now + SESSION_DAYS * 86400000);
    return json({ ok: true }, 200, { "Set-Cookie": this.cookie(token, SESSION_DAYS * 86400) });
  }

  async logout(request) {
    const key = await this.sessionKey(request);
    if (key) this.sql.exec("DELETE FROM sessions WHERE key = ?", key);
    return json({ ok: true }, 200, { "Set-Cookie": this.cookie("", 0) });
  }

  cookie(value, maxAge) {
    return `session=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
  }

  findDuplicate({ name, username }, exceptId = "") {
    return this.one(
      `SELECT id FROM people WHERE id <> ?1 AND (
         (?2 <> '' AND lower(username) = lower(?2)) OR
         ((?2 = '' OR username = '') AND lower(name) = lower(?3)))`,
      exceptId, username, name,
    );
  }

  importPeople(body) {
    if (!Array.isArray(body.people) || !body.people.length) throw new ApiError(400, "There's nobody to import.");
    if (body.people.length > MAX_IMPORT) throw new ApiError(400, `Import at most ${MAX_IMPORT} people at a time.`);
    let added = 0;
    const skipped = [];
    for (const row of body.people) {
      const p = person(row);
      if (this.findDuplicate(p)) {
        skipped.push(p.name);
        continue;
      }
      this.sql.exec("INSERT INTO people VALUES (?, ?, ?)", this.newId(p.name), p.name, p.username);
      added++;
    }
    return { added, skipped };
  }

  requirePerson(id) {
    if (typeof id !== "string" || !this.one("SELECT 1 AS ok FROM people WHERE id = ?", id)) {
      throw new ApiError(404, "That person doesn't exist.");
    }
  }

  updatePerson(id, body) {
    this.requirePerson(id);
    const p = person(body);
    if (this.findDuplicate(p, id)) throw new ApiError(409, "Someone else already has that name or username.");
    this.sql.exec("UPDATE people SET name = ?, username = ? WHERE id = ?", p.name, p.username, id);
  }

  deletePerson(id) {
    this.requirePerson(id);
    this.sql.exec("DELETE FROM results WHERE person_id = ?", id);
    this.sql.exec("DELETE FROM people WHERE id = ?", id);
  }

  requireMeet(id) {
    if (!this.one("SELECT 1 AS ok FROM meets WHERE id = ?", Number(id) || 0)) {
      throw new ApiError(404, "That meet doesn't exist.");
    }
  }

  saveMeet(id, body) {
    const name = text(body.name, "Meet name", 60, true);
    if (id) this.requireMeet(id);
    if (this.one("SELECT 1 AS ok FROM meets WHERE name = ? AND id <> ?", name, Number(id) || 0)) {
      throw new ApiError(409, "That meet already exists.");
    }
    if (id) this.sql.exec("UPDATE meets SET name = ? WHERE id = ?", name, Number(id));
    else this.sql.exec("INSERT INTO meets (name) VALUES (?)", name);
  }

  deleteMeet(id) {
    this.requireMeet(id);
    if (this.one("SELECT 1 AS ok FROM results WHERE meet_id = ?", Number(id))) {
      throw new ApiError(409, "That meet has times in it. Delete those times first.");
    }
    this.sql.exec("DELETE FROM meets WHERE id = ?", Number(id));
  }

  requireResult(id) {
    if (!this.one("SELECT 1 AS ok FROM results WHERE id = ?", Number(id) || 0)) {
      throw new ApiError(404, "That time doesn't exist.");
    }
  }

  saveResult(id, body) {
    if (id) this.requireResult(id);
    this.requirePerson(body.person_id);
    this.requireMeet(body.meet_id);
    const { ms, date } = body;
    if (!Number.isSafeInteger(ms) || ms <= 0 || ms >= 1000 * 3600000) throw new ApiError(400, "That time isn't valid.");
    const parsed = /^\d{4}-\d\d-\d\d$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
    if (Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
      throw new ApiError(400, "That date isn't valid.");
    }
    const video = text(body.video, "Match link", 300);
    if (video && !(/^https?:\/\//i.test(video) && URL.canParse(video))) {
      throw new ApiError(400, "The match link must start with https://");
    }
    const splits = JSON.stringify(splitTimes(body.splits, ms));
    const values = [body.person_id, Number(body.meet_id), ms, date, video, splits];
    if (id) {
      this.sql.exec(
        "UPDATE results SET person_id = ?, meet_id = ?, ms = ?, date = ?, video = ?, splits = ? WHERE id = ?",
        ...values, Number(id),
      );
    } else {
      this.sql.exec(
        "INSERT INTO results (person_id, meet_id, ms, date, video, splits) VALUES (?, ?, ?, ?, ?, ?)",
        ...values,
      );
    }
  }

  deleteResult(id) {
    this.requireResult(id);
    this.sql.exec("DELETE FROM results WHERE id = ?", Number(id));
  }
}
