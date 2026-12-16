// Read-only proxy to the VEX events API (events.vex.com/api/v2) for the Raid Zero scouting site.
// The VEX token lives in the VEX_TOKEN secret and never reaches the browser.
// Callers must send the team code (x-team-code); it is checked against the database.
// ?ws=1 returns this season's high-school World Skills standings, trimmed to
//   {number: [rank, score, driver, auton, teamName, country, eventRegion]}.
// ?wq=1 returns who has a 2027 Worlds spot so far (HS): winners of awards whose qualifications
//   include the World Championship at finished events, double-qualification spots passed down the
//   event's Robot Skills ranking, and teams registered at the Worlds HS event.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const UPSTREAM = "https://events.vex.com/api/v2";
const SEASON = 204;
const WS_URL = `https://events.vex.com/api/seasons/${SEASON}/skills?post_season=0&grade_level=High%20School`;
const ALLOWED = [/^\/teams(\/\d+(\/(events|matches|rankings|skills|awards))?)?$/, /^\/events(\/\d+(\/(teams|skills|awards|divisions\/\d+\/(matches|rankings|finalistRankings)))?)?$/, /^\/seasons(\/\d+(\/events)?)?$/, /^\/programs$/];
const ORIGINS = ["https://pc988.github.io", "http://localhost:8765"];
const cache = new Map<string, { t: number; body: string; status: number }>();
const codes = new Map<string, number>();
const TTL = 90_000;

function cors(req: Request) {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "x-team-code, content-type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
}

async function codeOk(code: string): Promise<boolean> {
  if (!code) return false;
  const until = codes.get(code);
  if (until && until > Date.now()) return true;
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !key) return false;
  const r = await fetch(url + "/rest/v1/rpc/scout_check", { method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  const ok = r.ok && (await r.json()) === true;
  if (ok) codes.set(code, Date.now() + 10 * 60_000);
  return ok;
}

async function upstream(url: string, token: string): Promise<Response> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { headers: { Authorization: "Bearer " + token, Accept: "application/json" } });
    if (r.status !== 429) return r;
    await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
  }
  return new Response(JSON.stringify({ error: "VEX API is rate limiting, try again shortly" }), { status: 429 });
}

// every page of a v2 list endpoint
// deno-lint-ignore no-explicit-any
async function all(path: string, token: string, maxPages = 20): Promise<any[]> {
  const sep = path.includes("?") ? "&" : "?";
  // deno-lint-ignore no-explicit-any
  const out: any[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await upstream(UPSTREAM + path + sep + "per_page=250&page=" + page, token);
    if (!r.ok) throw new Error("VEX " + r.status + " " + path);
    const j = await r.json();
    out.push(...(j.data ?? []));
    if (!j.meta || j.meta.current_page >= j.meta.last_page) break;
  }
  return out;
}

// run fn over items, n at a time
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

const isWorlds = (q: unknown) => /world/i.test(String(q ?? ""));
const isMS = (name: string) => /middle school|\(MS\)/i.test(name) && !/high school|\(HS\)/i.test(name);
const cleanTitle = (s: string) => String(s || "Award").replace(/\s*\([^)]*\)\s*$/, "").trim();

type Spot = { e: number; t: string; how: "award" | "rolldown" | "registered" };
type EvOut = { id: number; sku: string; name: string; start: string; end: string; level: string; country: string; awards: { t: string; w: string[] }[]; slots: number; rolled: string[]; done: boolean };
// finished events whose awards are final do not change: keep them for the life of this instance
const evDone = new Map<number, EvOut>();

// deno-lint-ignore no-explicit-any
async function scanEvent(e: any, token: string): Promise<EvOut> {
  const hit = evDone.get(e.id);
  if (hit) return hit;
  const L = e.location ?? {};
  const out: EvOut = { id: e.id, sku: e.sku ?? "", name: e.name ?? "", start: (e.start ?? "").slice(0, 10), end: (e.end ?? e.start ?? "").slice(0, 10), level: e.level ?? "", country: L.country ?? "", awards: [], slots: 0, rolled: [], done: false };
  const aw = await all(`/events/${e.id}/awards`, token, 4);
  const winners: string[] = [];
  for (const a of aw) {
    if (!(a.qualifications ?? []).some(isWorlds)) continue;
    // deno-lint-ignore no-explicit-any
    const w = (a.teamWinners ?? []).map((x: any) => x?.team?.name).filter(Boolean) as string[];
    out.awards.push({ t: cleanTitle(a.title), w });
    out.slots += w.length;
    winners.push(...w);
  }
  const holders = new Set(winners);
  const extra = winners.length - holders.size;
  if (extra > 0) {
    // double qualification: the spot goes to the highest team on this event's Robot Skills ranking (GRSF Qualifying Criteria)
    const sk = await all(`/events/${e.id}/skills`, token, 4);
    const best = new Map<string, number>();
    for (const s of sk) { const n = s?.team?.name; if (n && s.rank > 0) best.set(n, Math.min(best.get(n) ?? 1e9, s.rank)); }
    const order = [...best.entries()].sort((a, b) => a[1] - b[1]).map((x) => x[0]);
    for (const n of order) { if (out.rolled.length >= extra) break; if (!holders.has(n)) out.rolled.push(n); }
  }
  out.done = !!e.awards_finalized && out.end < new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  if (out.done) evDone.set(e.id, out);
  return out;
}

async function worldsQual(token: string) {
  const t0 = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const lv = ["Signature", "National", "Regional", "State", "World"].map((l) => "level[]=" + l).join("&");
  const evs = (await all(`/events?season[]=${SEASON}&${lv}`, token)).filter((e) => !isMS(e.name ?? ""));
  const worlds = evs.filter((e) => e.level === "World");
  const finished = evs.filter((e) => e.level !== "World" && (e.end ?? e.start ?? "").slice(0, 10) < today)
    .sort((a, b) => (b.end ?? "").localeCompare(a.end ?? ""));
  const spots = new Map<string, Spot[]>();
  const add = (n: string, s: Spot) => { const l = spots.get(n) ?? []; if (!l.some((x) => x.e === s.e && x.t === s.t)) l.push(s); spots.set(n, l); };
  const events: EvOut[] = [];
  let failed = 0, skipped = 0;
  await pool(finished, 6, async (e) => {
    if (Date.now() - t0 > 90_000) { skipped++; return; }
    try {
      const x = await scanEvent(e, token);
      if (!x.slots) return;
      events.push(x);
      for (const a of x.awards) for (const n of a.w) add(n, { e: x.id, t: a.t, how: "award" });
      for (const n of x.rolled) add(n, { e: x.id, t: "Skills roll-down", how: "rolldown" });
    } catch { failed++; }
  });
  const registered: string[] = [];
  for (const w of worlds) {
    try {
      const tl = await all(`/events/${w.id}/teams`, token);
      for (const tm of tl) if (tm?.number) { registered.push(tm.number); add(tm.number, { e: w.id, t: "Registered at Worlds", how: "registered" }); }
    } catch { failed++; }
  }
  // team details (name, school, country, grade) for everyone holding a spot, 100 numbers a call
  const nums = [...spots.keys()];
  // deno-lint-ignore no-explicit-any
  const info = new Map<string, any>();
  for (let i = 0; i < nums.length; i += 100) {
    const qs = nums.slice(i, i + 100).map((n) => "number[]=" + encodeURIComponent(n)).join("&");
    try { for (const tm of await all(`/teams?${qs}&program[]=1`, token, 2)) info.set(tm.number, tm); } catch { failed++; }
  }
  const teams: Record<string, { name: string; org: string; country: string; grade: string; via: Spot[] }> = {};
  for (const [n, via] of spots) {
    const tm = info.get(n) ?? {};
    if (tm.grade && !/high/i.test(tm.grade)) continue;
    teams[n] = { name: tm.team_name ?? "", org: tm.organization ?? "", country: tm.location?.country ?? "", grade: tm.grade ?? "", via };
  }
  events.sort((a, b) => b.end.localeCompare(a.end));
  return {
    at: new Date().toISOString(), teams, events,
    worlds: worlds.map((w) => ({ id: w.id, sku: w.sku, name: w.name, start: (w.start ?? "").slice(0, 10), end: (w.end ?? "").slice(0, 10), teams: registered.length })),
    scanned: finished.length - skipped, total: finished.length, failed, partial: skipped > 0,
  };
}

Deno.serve(async (req) => {
  const h = { ...cors(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  if (req.method !== "GET") return new Response('{"error":"GET only"}', { status: 405, headers: h });
  if (!(await codeOk(req.headers.get("x-team-code") ?? ""))) return new Response('{"error":"bad team code"}', { status: 403, headers: h });
  const token = Deno.env.get("VEX_TOKEN");
  if (!token) return new Response('{"error":"VEX_TOKEN secret is not set"}', { status: 503, headers: h });
  const u = new URL(req.url);

  if (u.searchParams.get("ws") === "1") {
    const hit = cache.get("WS");
    if (hit && Date.now() - hit.t < 30 * 60_000) return new Response(hit.body, { headers: { ...h, "Cache-Control": "public, max-age=600", "X-Cache": "hit" } });
    const r = await upstream(WS_URL, token);
    if (!r.ok) return new Response(JSON.stringify({ error: "world skills unavailable" }), { status: r.status, headers: h });
    const list = await r.json();
    const out: Record<string, (number | string)[]> = {};
    for (const x of Array.isArray(list) ? list : []) {
      const tm = x?.team ?? {}, n = tm.team, s = x?.scores ?? {};
      if (n && !(n in out)) out[n] = [x.rank, s.score ?? 0, s.driver ?? 0, s.programming ?? 0, tm.teamName ?? "", tm.country ?? "", tm.eventRegion ?? tm.region ?? ""];
    }
    const body = JSON.stringify({ at: new Date().toISOString(), total: Object.keys(out).length, t: out });
    cache.set("WS", { t: Date.now(), body, status: 200 });
    return new Response(body, { headers: { ...h, "Cache-Control": "public, max-age=600" } });
  }

  if (u.searchParams.get("wq") === "1") {
    const hit = cache.get("WQ");
    if (hit && Date.now() - hit.t < 3 * 3600_000) return new Response(hit.body, { headers: { ...h, "Cache-Control": "public, max-age=900", "X-Cache": "hit" } });
    try {
      const data = await worldsQual(token);
      const body = JSON.stringify(data);
      // a partial scan is kept for 5 minutes only, so the next call picks up where this one stopped
      cache.set("WQ", { t: data.partial ? Date.now() - 3 * 3600_000 + 5 * 60_000 : Date.now(), body, status: 200 });
      return new Response(body, { headers: { ...h, "Cache-Control": "public, max-age=300" } });
    } catch (err) {
      if (hit) return new Response(hit.body, { headers: { ...h, "X-Cache": "stale" } });
      return new Response(JSON.stringify({ error: "worlds data unavailable: " + String((err as Error)?.message ?? err) }), { status: 502, headers: h });
    }
  }

  const p = u.searchParams.get("p") ?? "";
  const [path, qs = ""] = p.split("?");
  if (!ALLOWED.some((re) => re.test(path)) || qs.length > 600) return new Response('{"error":"path not allowed"}', { status: 400, headers: h });
  const isAll = u.searchParams.get("all") === "1";
  const key = (isAll ? "A" : "1") + p;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return new Response(hit.body, { status: hit.status, headers: { ...h, "Cache-Control": "public, max-age=60", "X-Cache": "hit" } });

  const sep = qs ? "?" + qs + "&" : "?";
  let body: string | undefined, status = 200;
  if (!isAll) {
    const r = await upstream(UPSTREAM + path + sep + "per_page=250", token);
    status = r.status; body = await r.text();
  } else {
    const out: unknown[] = [];
    for (let page = 1; page <= 12; page++) {
      const r = await upstream(UPSTREAM + path + sep + "per_page=250&page=" + page, token);
      if (!r.ok) { status = r.status; body = await r.text(); break; }
      const j = await r.json();
      out.push(...(j.data ?? []));
      if (!j.meta || j.meta.current_page >= j.meta.last_page) break;
    }
    body ??= JSON.stringify({ data: out });
  }
  if (status === 200) cache.set(key, { t: Date.now(), body: body!, status });
  return new Response(body!, { status, headers: { ...h, "Cache-Control": status === 200 ? "public, max-age=60" : "no-store" } });
});
