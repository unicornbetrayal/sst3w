const main = document.getElementById("main");
const toastEl = document.getElementById("toast");
let db = { people: [], meets: [], results: [] };
let isAdmin = false;
let captchaKey = null;
let captchaScript;
let captchaWidget;

const SPLITS = [
  ["nether", "Nether enter"], ["bastion", "Bastion"], ["fortress", "Fortress"],
  ["blind", "Blind"], ["stronghold", "Stronghold enter"], ["end", "End enter"],
];

class Safe {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const escape = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const render = (v) => {
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  return v == null || v === false ? "" : escape(v);
};
const html = (parts, ...values) => new Safe(parts.reduce((out, part, i) => out + render(values[i - 1]) + part));

export function formatTime(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return (h ? `${h}:${pad(m)}` : m) + `:${pad(s)}.${pad(ms % 1000, 3)}`;
}

export function parseTime(input) {
  const match = /^(?:(?:(\d{1,3}):)?(\d{1,3}):)?(\d{1,6})(?:[.,](\d{1,3}))?$/.exec(input.trim());
  if (!match) return null;
  const [, h, m, s, frac = ""] = match;
  if ((m !== undefined && (s.length !== 2 || +s > 59)) || (h !== undefined && (m.length !== 2 || +m > 59))) return null;
  return (((+h || 0) * 60 + (+m || 0)) * 60 + +s) * 1000 + +frac.padEnd(3, "0") || null;
}

const formatDate = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const personById = (id) => db.people.find((p) => p.id === id);
const meetById = (id) => db.meets.find((m) => m.id === id);

function bestRuns(meetId) {
  const seen = new Set();
  return db.results.filter((r) => (!meetId || r.meet_id === meetId) && !seen.has(r.person_id) && seen.add(r.person_id));
}

function withRanks(runs) {
  let rank = 0;
  return runs.map((run, i) => {
    if (!i || runs[i - 1].ms !== run.ms) rank = i + 1;
    return { run, rank };
  });
}

const personLink = (p) => html`<a href="/people/${p.id}">${p.name}</a>`;
const runLink = (r) => html`<a href="/runs/${r.id}">${formatTime(r.ms)}</a>`;
const videoLink =(r) => r.video && html`<a href="${r.video}" target="_blank" rel="noopener noreferrer">View match</a>`;

function avatar(username) {
  const skin = /^\w{2,16}$/.test(username) ? username : "MHF_Steve";
  return html`<img src="https://mc-heads.net/avatar/${skin}/120" alt="" width="120" height="120" referrerpolicy="no-referrer">`;
}

function rankingTable(runs, showMeet) {
  return html`<div class="table-wrap"><table>
    <thead><tr><th class="num rank">#</th><th>Name</th><th class="num">Time</th>${showMeet && html`<th>Meet</th>`}<th>Date</th><th>MCSR Ranked Match Link</th></tr></thead>
    <tbody>${withRanks(runs).map(({ run, rank }) => {
      const p = personById(run.person_id);
      return html`<tr><td class="num rank">${rank}</td>
        <td>${personLink(p)} ${p.username && p.username !== p.name && html`<span class="user">${p.username}</span>`}</td>
        <td class="num time">${runLink(run)}</td>
        ${showMeet && html`<td><a href="/?meet=${run.meet_id}">${meetById(run.meet_id).name}</a></td>`}
        <td class="nowrap">${formatDate(run.date)}</td><td>${videoLink(run)}</td></tr>`;
    })}</tbody></table></div>`;
}

function recordsPage() {
  const runs = bestRuns();
  return html`<h1>Records</h1>
    ${runs.length ? rankingTable(runs, true) : html`<p class="muted">No times yet.</p>`}`;
}

function leaderboardPage(params) {
  if (!db.meets.length) return html`<h1>Leaderboard</h1><p>No meets have been added yet.</p>`;
  const meet = meetById(Number(params.get("meet"))) ?? db.meets[0];
  const runs = bestRuns(meet.id);
  return html`
    <h1>Leaderboard</h1>
    <div class="filters"><label>Meet<select id="meet" autocomplete="off">${db.meets.map((m) => option(m.id, m.name, m === meet))}</select></label></div>
    ${runs.length ? rankingTable(runs) : html`<p class="muted">No times at this meet yet.</p>`}`;
}

const searchBox = html`<label class="search">Search name or username<input type="search" id="search" autocomplete="off"></label>`;

function peoplePage() {
  const runs = (p) => db.results.filter((r) => r.person_id === p.id).length;
  return html`<h1>People</h1>
    ${db.people.length
      ? html`${searchBox}<div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Username</th><th class="num">Runs</th></tr></thead>
          <tbody>${db.people.map((p) => html`<tr data-search="${`${p.name} ${p.username}`.toLowerCase()}">
            <td>${personLink(p)}</td><td>${p.username}</td><td class="num">${runs(p)}</td></tr>`)}</tbody>
        </table></div><p class="muted" id="no-match" hidden>Nobody matches that search.</p>`
      : html`<p class="muted">Nobody has been added yet.</p>`}`;
}

function personPage(id) {
  const p = personById(id);
  if (!p) return html`<h1>Person not found</h1><p><a href="/people">See everyone</a></p>`;
  const runs = db.results.filter((r) => r.person_id === id);
  const meets = db.meets.filter((m) => runs.some((r) => r.meet_id === m.id));
  return html`
    <div class="profile-head">${avatar(p.username)}<h1>${p.name}</h1></div>
    <div class="table-wrap"><table class="summary">
      <thead><tr><th>Username</th><th>Runs</th></tr></thead>
      <tbody><tr><td>${p.username || "Not set"}</td><td>${runs.length}</td></tr></tbody>
    </table></div>
    <h2>Results</h2>
    ${!runs.length && html`<p class="muted">No times yet.</p>`}
    ${meets.map((m) => {
      const { rank } = withRanks(bestRuns(m.id)).find((x) => x.run.person_id === id);
      return html`<h3><a href="/?meet=${m.id}">${m.name}</a> <span class="user">Rank ${rank}</span></h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Date</th><th class="num">Time</th><th>MCSR Ranked Match Link</th></tr></thead>
          <tbody>${runs.filter((r) => r.meet_id === m.id).map((r) => html`<tr><td class="nowrap">${formatDate(r.date)}</td>
            <td class="num time">${runLink(r)}</td><td>${videoLink(r)}</td></tr>`)}</tbody>
        </table></div>`;
    })}`;
}

function runPage(id) {
  const run = db.results.find((r) => r.id === Number(id));
  if (!run) return html`<h1>Run not found</h1><p><a href="/">Go to the leaderboard</a></p>`;
  const meet = meetById(run.meet_id);
  const splits = SPLITS.filter(([key]) => run.splits[key]).sort(([a], [b]) => run.splits[a] - run.splits[b]);
  return html`
    <h1>${formatTime(run.ms)}</h1>
    <div class="table-wrap"><table>
      <thead><tr><th>Name</th><th>Meet</th><th>Date</th><th>MCSR Ranked Match Link</th></tr></thead>
      <tbody><tr><td>${personLink(personById(run.person_id))}</td><td><a href="/?meet=${meet.id}">${meet.name}</a></td>
        <td class="nowrap">${formatDate(run.date)}</td><td>${videoLink(run)}</td></tr></tbody>
    </table></div>
    <h2>Splits</h2>
    ${splits.length
      ? html`<div class="table-wrap"><table>
          <thead><tr><th>Split</th><th class="num">Time</th></tr></thead>
          <tbody>${splits.map(([key, label]) => html`<tr><td>${label}</td><td class="num">${formatTime(run.splits[key])}</td></tr>`)}
            <tr><td>Finish</td><td class="num time">${formatTime(run.ms)}</td></tr></tbody>
        </table></div>`
      : html`<p class="muted">No splits were inputted for this run</p>`}`;
}

const ADMIN_TABS =[["times", "Times"], ["import", "Import people"], ["people", "People"], ["meets", "Meets"]];

function adminPage(params) {
  if (!isAdmin) {
    return html`<h1>Admin login</h1>
      <form data-form="login" class="narrow">
        <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
        ${captchaKey && html`<div id="captcha"></div>`}
        <p class="error" role="alert"></p>
        <div class="form-actions"><button class="primary">Log in</button></div>
      </form>`;
  }
  const tab = ADMIN_TABS.some(([key]) => key === params.get("tab")) ? params.get("tab") : "times";
  return html`
    <div class="admin-head"><h1>Admin</h1><button type="button" data-action="logout">Log out</button></div>
    <nav class="choices admin-tabs" aria-label="Admin">${ADMIN_TABS.map(([key, label]) =>
      html`<a href="/admin?tab=${key}" ${key === tab && html`aria-current="true"`}>${label}</a>`)}</nav>
    ${{ times: adminTimes, import: adminImport, people: adminPeople, meets: adminMeets }[tab](params)}`;
}

const option = (value, label, selected) => html`<option value="${value}" ${selected && html`selected`}>${label}</option>`;
const personLabel = (p) => (p.username && p.username !== p.name ? `${p.name} (${p.username})` : p.name);

let lastEntry = {};

function adminTimes(params) {
  if (!db.people.length) return html`<p>Add some people first. <a href="/admin?tab=import">Import people</a></p>`;
  if (!db.meets.length) return html`<p>Add a meet first. <a href="/admin?tab=meets">Meets</a></p>`;
  const editing = db.results.find((r) => r.id === Number(params.get("edit")));
  const v = editing ?? { date: today(), ...lastEntry };
  const newest = [...db.results].sort((a, b) => b.id - a.id);
  return html`
    <form data-form="result" data-id="${editing?.id}">
      <h2>${editing ? "Edit time" : "Add a time"}</h2>
      <div class="grid">
        <label>Person<select name="person_id" required>
          ${option("", "Choose a person", !v.person_id)}${db.people.map((p) => option(p.id, personLabel(p), p.id === v.person_id))}</select></label>
        <label>Meet<select name="meet_id" required>${db.meets.map((m) => option(m.id, m.name, m.id === v.meet_id))}</select></label>
        <label>Time<input name="time" required autocomplete="off" placeholder="12:34.567" value="${editing && formatTime(editing.ms)}"></label>
        <label>Date<input type="date" name="date" required value="${v.date}"></label>
        <label>MCSR Ranked match link (optional)<input type="url" name="video" maxlength="300" autocomplete="off" placeholder="https://mcsrranked.com/" value="${editing?.video}"></label>
      </div>
      <h3>Splits (optional)</h3>
      <div class="grid">${SPLITS.map(([key, label]) => html`<label>${label}<input name="split_${key}" autocomplete="off"
        value="${editing?.splits[key] && formatTime(editing.splits[key])}"></label>`)}</div>
      <p class="error" role="alert"></p>
      <div class="form-actions"><button class="primary">${editing ? "Save changes" : "Add time"}</button>
        ${editing && html`<a class="button" href="/admin?tab=times">Cancel</a>`}</div>
    </form>
    <h2>Times entered</h2>
    ${newest.length
      ? html`${searchBox}<div class="table-wrap"><table>
        <thead><tr><th>Name</th><th>Meet</th><th class="num">Time</th><th>Date</th><th></th></tr></thead>
        <tbody>${newest.map((r) => {
          const p = personById(r.person_id);
          return html`<tr data-search="${`${p.name} ${p.username}`.toLowerCase()}"><td>${personLink(p)}</td><td>${meetById(r.meet_id).name}</td>
            <td class="num time">${runLink(r)}</td><td class="nowrap">${formatDate(r.date)}</td>
            <td class="actions"><button type="button" data-action="edit-result" data-id="${r.id}">Edit</button>
              <button type="button" class="danger" data-action="delete-result" data-id="${r.id}">Delete</button></td></tr>`;
        })}</tbody></table></div><p class="muted" id="no-match" hidden>Nobody matches that search.</p>`
      : html`<p class="muted">Nothing entered yet.</p>`}`;
}

function adminImport() {
  return html`
    <form data-form="import">
      <h2>Import people</h2>
      <p>One person per line, as <strong>name, username</strong>. You can also paste two columns straight from a spreadsheet. Anyone already in the club is skipped.</p>
      <label>People<textarea name="people" placeholder="Alex Siauw, Lukury&#10;Jonathan Truchot, boba7" spellcheck="false"></textarea></label>
      <p class="hint">A line with just one thing on it is used as the name.</p>
      <div id="preview" aria-live="polite"></div>
      <p class="error" role="alert"></p>
      <div class="form-actions"><button class="primary" disabled>Import</button></div>
    </form>`;
}

function adminPeople(params) {
  const editing = personById(params.get("edit"));
  return html`
    ${editing && html`<form data-form="person" data-id="${editing.id}">
      <h2>Edit ${editing.name}</h2>
      <div class="grid"><label>Name<input name="name" maxlength="80" value="${editing.name}"></label>
        <label>Username<input name="username" maxlength="40" value="${editing.username}"></label></div>
      <p class="error" role="alert"></p>
      <div class="form-actions"><button class="primary">Save changes</button><a class="button" href="/admin?tab=people">Cancel</a></div>
    </form>`}
    <h2>People</h2>
    ${db.people.length
      ? html`${searchBox}<div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th><th></th></tr></thead>
        <tbody>${db.people.map((p) => html`<tr data-search="${`${p.name} ${p.username}`.toLowerCase()}">
          <td>${personLink(p)}</td><td>${p.username}</td>
          <td class="actions"><button type="button" data-action="edit-person" data-id="${p.id}">Edit</button>
            <button type="button" class="danger" data-action="delete-person" data-id="${p.id}">Delete</button></td></tr>`)}</tbody></table></div>
        <p class="muted" id="no-match" hidden>Nobody matches that search.</p>`
      : html`<p>Nobody yet. <a href="/admin?tab=import">Import people</a></p>`}`;
}

function adminMeets() {
  return html`
    <form data-form="meet"><h2>Add a meet</h2>
      <div class="inline"><label>Name<input name="name" required maxlength="60" autocomplete="off"></label><button class="primary">Add</button></div>
      <p class="error" role="alert"></p></form>
    <h2>Meets</h2>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th class="num">Times</th><th></th></tr></thead>
      <tbody>${db.meets.map((m) => html`<tr><td>${m.name}</td><td class="num">${db.results.filter((r) => r.meet_id === m.id).length}</td>
        <td class="actions"><button type="button" data-action="rename-meet" data-id="${m.id}">Rename</button>
          <button type="button" class="danger" data-action="delete-meet" data-id="${m.id}">Delete</button></td></tr>`)}</tbody></table></div>`;
}

export function parsePeople(input) {
  const people = [];
  for (const line of input.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = line.includes("\t") ? "\t" : ",";
    const fields = [""];
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"' && quoted && line[i + 1] === '"') fields[fields.length - 1] += line[++i];
      else if (c === '"' && (quoted || !fields.at(-1).trim())) quoted = !quoted;
      else if (c === separator && !quoted) fields.push("");
      else fields[fields.length - 1] += c;
    }
    const [name, username = ""] = fields.map((f) => f.trim());
    if (!name && !username) continue;
    if (!people.length && /^(full |real )?names?$/i.test(name) && /^$|user|ign|minecraft/i.test(username)) continue;
    people.push({ name: name || username, username });
  }
  return people;
}

function previewImport(form) {
  const people = parsePeople(form.people.value);
  const button = form.querySelector("button.primary");
  button.disabled = !people.length;
  button.textContent = people.length ? `Import ${plural(people.length, "person", "people")}` : "Import";
  form.querySelector("#preview").innerHTML = people.length
    ? html`<h3>Preview</h3><div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th></tr></thead>
        <tbody>${people.slice(0, 10).map((p) => html`<tr><td>${p.name}</td><td>${p.username}</td></tr>`)}</tbody></table></div>
        ${people.length > 10 && html`<p class="hint">And ${people.length - 10} more.</p>`}`
    : "";
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "login") {
      isAdmin = false;
      show();
      toast("You've been logged out. Please log in again.");
    }
    throw new Error(data.error ?? "Something went wrong. Please try again.");
  }
  return data;
}
const reload = async () => { db = await api("GET", "data"); };

let toastTimer;
function toast(message) {
  toastEl.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.textContent = ""; }, 5000);
}

const forms = {
  async login(form) {
    const captcha = form.elements["cf-turnstile-response"]?.value;
    if (captchaKey && !captcha) throw new Error("Complete the captcha first.");
    try {
      await api("POST", "login", { password: form.password.value, captcha });
    } catch (err) {
      if (captchaWidget) turnstile.reset(captchaWidget);
      throw err;
    }
    isAdmin = true;
    show();
  },
  async result(form) {
    const ms = parseTime(form.time.value);
    if (!ms) {
      form.time.focus();
      throw new Error("Enter the time like 12:34.567 or 1:02:03.");
    }
    const splits = {};
    for (const [key, label] of SPLITS) {
      const input = form.elements[`split_${key}`];
      if (!input.value.trim()) continue;
      splits[key] = parseTime(input.value);
      if (!splits[key]) {
        input.focus();
        throw new Error(`Enter ${label} like 2:34 or 2:34.567.`);
      }
    }
    const entry = { person_id: form.person_id.value, meet_id: Number(form.meet_id.value), date: form.date.value };
    const id = form.dataset.id;
    await api(id ? "PUT" : "POST", id ? `results/${id}` : "results", { ...entry, ms, splits, video: form.video.value });
    if (!id) lastEntry = { meet_id: entry.meet_id, date: entry.date };
    await reload();
    go("/admin?tab=times");
    toast(`${id ? "Saved" : "Added"} ${formatTime(ms)} for ${personById(entry.person_id).name}.`);
    if (!id) main.querySelector("[name=person_id]").focus();
  },
  async import(form) {
    const { added, skipped } = await api("POST", "people", { people: parsePeople(form.people.value) });
    await reload();
    go("/admin?tab=people");
    toast(`Imported ${plural(added, "person", "people")}.` + (skipped.length ? ` Skipped ${skipped.length} already in the club.` : ""));
  },
  async person(form) {
    await api("PUT", `people/${form.dataset.id}`, { name: form.elements.name.value, username: form.username.value });
    await reload();
    go("/admin?tab=people");
    toast("Saved.");
  },
  async meet(form) {
    await api("POST", "meets", { name: form.elements.name.value });
    await reload();
    show();
    toast("Meet added.");
  },
};

const actions = {
  async logout() {
    await api("POST", "logout");
    isAdmin = false;
    show();
  },
  "edit-result": (id) => go(`/admin?tab=times&edit=${id}`),
  "edit-person": (id) => go(`/admin?tab=people&edit=${id}`),
  async "delete-result"(id) {
    const r = db.results.find((x) => x.id === Number(id));
    await remove(`Delete ${personById(r.person_id).name}'s ${formatTime(r.ms)}? This can't be undone.`, `results/${id}`);
  },
  async "delete-person"(id) {
    const runs = db.results.filter((r) => r.person_id === id).length;
    await remove(`Delete ${personById(id).name}${runs ? ` and their ${plural(runs, "time")}` : ""}? This can't be undone.`, `people/${id}`);
  },
  async "delete-meet"(id) {
    await remove(`Delete the meet "${meetById(Number(id)).name}"?`, `meets/${id}`);
  },
  async "rename-meet"(id) {
    const name = prompt("New meet name", meetById(Number(id)).name);
    if (name === null) return;
    await api("PUT", `meets/${id}`, { name });
    await reload();
    show();
  },
};

async function remove(question, path) {
  if (!confirm(question)) return;
  await api("DELETE", path);
  await reload();
  go(location.pathname + location.search.replace(/&edit=[^&]*/, ""));
  toast("Deleted.");
}

document.addEventListener("submit", async (e) => {
  const form = e.target;
  if (!forms[form.dataset.form]) return;
  e.preventDefault();
  const button = form.querySelector("button.primary");
  const error = form.querySelector(".error");
  if (button.disabled) return;
  button.disabled = true;
  error.textContent = "";
  try {
    await forms[form.dataset.form](form);
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

document.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-action]");
  if (button) {
    button.disabled = true;
    try {
      await actions[button.dataset.action](button.dataset.id);
    } catch (err) {
      toast(err.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  const link = e.target.closest("a[href^='/']");
  if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    go(link.getAttribute("href"));
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "search") {
    const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const row of main.querySelectorAll("[data-search]")) {
      row.hidden = !words.every((w) => row.dataset.search.includes(w));
      if (!row.hidden) shown++;
    }
    document.getElementById("no-match").hidden = shown > 0;
  } else if (e.target.name === "people") previewImport(e.target.form);
});

document.addEventListener("change", (e) => {
  if (e.target.id !== "meet") return;
  go(`/?meet=${e.target.value}`);
  document.getElementById("meet").focus();
});

function loadCaptcha() {
  captchaScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onload = resolve;
    script.onerror = () => {
      captchaScript = undefined;
      reject(new Error("The captcha didn't load. Refresh the page and try again."));
    };
    document.head.append(script);
  });
  return captchaScript;
}

async function showCaptcha() {
  const box = document.getElementById("captcha");
  if (!box) return;
  try {
    await loadCaptcha();
    if (box.isConnected) captchaWidget = turnstile.render(box, { sitekey: captchaKey, theme: document.documentElement.dataset.theme });
  } catch (err) {
    if (box.isConnected) box.closest("form").querySelector(".error").textContent = err.message;
  }
}

function show() {
  if (captchaWidget) turnstile.remove(captchaWidget);
  captchaWidget = undefined;
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(location.search);
  const profile = /^\/people\/([^/]+)$/.exec(path);
  const run = /^\/runs\/(\d+)$/.exec(path);
  const pages = { "/": leaderboardPage, "/records": recordsPage,"/people": peoplePage, "/admin": adminPage };
  main.innerHTML = profile
    ? personPage(profile[1])
    : run
    ? runPage(run[1])
    : pages[path]?.(params) ?? html`<h1>Page not found</h1><p><a href="/">Go to the leaderboard</a></p>`;
  document.title = path === "/" ? "UTMCSR" : `${main.querySelector("h1").textContent} | UTMCSR`;
  for (const a of document.querySelectorAll(".site-header nav a, .site-footer a")) {
    const href = a.getAttribute("href");
    if (href === path || (profile && href === "/people")) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  showCaptcha();
}

function go(href) {
  const samePage = new URL(href, location).pathname === location.pathname;
  if (href !== location.pathname + location.search) history.pushState(null, "", href);
  show();
  if (!samePage || href.includes("edit=")) scrollTo(0, 0);
  if (!samePage) main.focus({ preventScroll: true });
}

addEventListener("popstate", show);

try {
  const [, session] = await Promise.all([reload(), api("GET", "session")]);
  isAdmin = session.admin;
  captchaKey = session.captcha;
  show();
} catch (err) {
  main.innerHTML = html`<h1>Couldn't load the leaderboard</h1><p>${err.message}</p>`;
}
