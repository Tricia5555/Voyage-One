// api/sabre-find.js — "is this hotel of ours in Sabre?" One hotel, one answer. Reads only.
//
// SABRE12 (15 Dec 2026, Tricia): "If it is not covered by Sabre FOR SURE ... we will end up deleting.
// We need to make sure." A hotel is now called absent only after three looks: half a mile, three
// miles, and fifteen miles (for a map position that is well off). In the wide look only a full
// name match, or the single hotel whose whole name sits inside ours, is accepted.
//
// SABRE11 (15 Dec 2026), from the first coverage run (85 of 100 found): two faults in the FINDING.
// (1) In a dense city the search returned the 20 dearest hotels within a mile, not the 20 nearest,
// so The Pierre and The Ritz-Carlton Budapest were never in the list. The search now asks Sabre
// for the NEAREST hotels first (version 5, sorted by distance; the old way remains the fallback).
// (2) A rural hotel whose map position is a little off, listed in Sabre under a shorter name
// ("El Colibri" for "El Colibrí Estancia de Charme", 0.82 miles away), is now accepted when it is
// the only hotel within three miles whose whole name is contained in ours.
//
// SABRE10 (15 Dec 2026). Tricia: "Are they ALL supposed to work all over the world?" The way to
// know is to ask Sabre about every hotel on Voyage One. This does the finding step of
// api/sabre-rates.js (same matching, proven on the Faena and the Gritti) and nothing else: no
// rooms, no rates, no booking. The page sabre-coverage.html calls it for each hotel in turn.
//
// GET /api/sabre-find?hotel=<our name>&lat=<..>&lng=<..>
// Answers { ok:true, sabreName, chain, miles, matchedOn } or { ok:false, reason, near:[names] }.
// Settings in Vercel: SABRE_PCC, SABRE_EPR, SABRE_PASSWORD.

export const config = { maxDuration: 30 };

const HOST = "https://api.platform.sabre.com";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const clip = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + " …" : s; };
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
const money = (v) => { const n = num(v); return n == null ? null : Math.round(n * 100) / 100; };
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const title = (s) => String(s || "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\s+/g, " ").trim();

async function post(path, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 10000);
  try {
    const r = await fetch(HOST + path, { method: "POST", headers, body, signal: ctl.signal });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; }
  finally { clearTimeout(tm); }
}

let TOKEN = null;
async function token() {
  if (TOKEN && TOKEN.until > Date.now()) return TOKEN.value;
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase(), epr = String(process.env.SABRE_EPR || "").trim(), pw = String(process.env.SABRE_PASSWORD || "");
  if (!pcc || !epr || !pw) return null;
  const basic = b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw));
  const r = await post("/v2/auth/token", { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 12000);
  if (r.status !== 200 || !r.json || !r.json.access_token) return null;
  TOKEN = { value: r.json.access_token, until: Date.now() + Math.max(600, (r.json.expires_in || 3600) - 3600) * 1000 };
  return TOKEN.value;
}
const auth = (tk) => ({ Authorization: "Bearer " + tk, "Content-Type": "application/json", Accept: "application/json" });
const rateRef = (d1, d2, pax) => ({ RateSource: "100", CurrencyCode: "USD", ConvertedRateInfoOnly: false, StayDateTimeRange: { StartDate: d1, EndDate: d2 }, Rooms: { Room: [{ Index: 1, Adults: pax }] } });

// The words every hotel shares are ignored; brand and city stay. Same rule as api/sabre-rates.js.
const STOP = new Set("the a an and of at by in on de la le les du des di del della el il al hotel hotels resort resorts spa luxury collection autograph curio".split(" "));
const words = (s) => norm(s).split(" ").filter(Boolean);
const keyWords = (s) => { const w = words(s); const k = w.filter((x) => !STOP.has(x) && x.length > 1); return k.length ? k : w.filter((x) => x.length > 2); };
function pick(ourName, list) {
  const mine = keyWords(ourName), all = new Set(words(ourName));
  const scored = list.map((h) => { const i = h.HotelInfo || {}; const theirs = new Set(words(i.HotelName));
    const hit = mine.filter((w) => theirs.has(w)).length; const shared = [...all].filter((w) => theirs.has(w)).length;
    return { i, hit, shared, need: mine.length, miles: num(i.Distance) }; });
  const ok = scored.filter((x) => x.hit === x.need && x.need > 0);
  // Not every word: Sabre often drops the city or reorders the brand ("Belmond Hotel Cipriani").
  // Then all but one of our words within 0.15 miles, or at least half of them within 0.08 miles.
  let pool = ok;
  if (!pool.length) pool = scored.filter((x) => x.need > 1 && x.hit >= x.need - 1 && x.miles != null && x.miles <= 0.15);
  if (!pool.length) pool = scored.filter((x) => x.hit >= 1 && x.hit >= x.need / 2 && x.miles != null && x.miles <= 0.08);
  // Sabre's whole name sits inside ours, and it is the only such hotel in the list (rural, position a little off).
  if (!pool.length) { const sub = scored.filter((x) => { const t = keyWords(x.i.HotelName); return t.length > 0 && t.some((w) => w.length >= 5) && t.every((w) => all.has(w)); }); if (sub.length === 1) pool = sub; }
  pool.sort((a, b) => b.shared - a.shared || (a.miles == null ? 9 : a.miles) - (b.miles == null ? 9 : b.miles));
  return { best: pool[0] || null, exact: !!ok.length, seen: scored };
}

// Ask Sabre for hotels around a point: nearest first (v5), and if that is refused, the proven v4.1 way.
async function around(tk, lat, lng, radius, size, d1, d2) {
  const base = { OffSet: 1, PageSize: size, RateDetailsInd: false, GeoSearch: { GeoRef: { Radius: radius, UOM: "MI", GeoCode: { Latitude: lat, Longitude: lng } } }, RateInfoRef: Object.assign(rateRef(d1, d2, 2), { BestOnly: "1", PrepaidQualifier: "IncludePrepaid" }) };
  const listOf = (r) => { const rs = r.json && r.json.GetHotelAvailRS; return (rs && rs.HotelAvailInfos && rs.HotelAvailInfos.HotelAvailInfo) || []; };
  let r = await post("/v5/get/hotelavail", auth(tk), JSON.stringify({ GetHotelAvailRQ: { SearchCriteria: Object.assign({ SortBy: "DistanceFrom", SortOrder: "ASC" }, base) } }));
  let list = r.status === 200 ? listOf(r) : [];
  if (!list.length && r.status !== 401 && r.status !== 429) { r = await post("/v4.1.0/get/hotelavail", auth(tk), JSON.stringify({ GetHotelAvailRQ: { SearchCriteria: Object.assign({ SortBy: "TotalRate" }, base) } })); list = r.status === 200 ? listOf(r) : []; }
  return { status: r.status, list, said: r.status === 200 ? null : clip(r.json || r.text, 300) };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {}; const name = String(q.hotel || "").slice(0, 120).trim(), lat = num(q.lat), lng = num(q.lng);
  if (!name || lat == null || lng == null) return res.status(200).json({ ok: false, reason: "need hotel, lat and lng" });
  const tk = await token(); if (!tk) return res.status(200).json({ ok: false, reason: "sign-in" });
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); const d1 = plus(60), d2 = plus(61);
  let near = [], err = null;
  for (const [radius, size] of [[0.5, 40], [3, 60], [15, 200]]) {   // SABRE12: a third, wide look (15 miles) before a hotel is called absent
    const r = await around(tk, lat, lng, radius, size, d1, d2);
    if (r.status === 401) { TOKEN = null; return res.status(200).json({ ok: false, reason: "sign-in" }); }
    if (r.status === 429) return res.status(200).json({ ok: false, reason: "busy" });
    if (r.status !== 200) { err = "status " + r.status; continue; }
    const p = pick(name, r.list); near = p.seen.slice().sort((a, b) => (a.miles == null ? 9 : a.miles) - (b.miles == null ? 9 : b.miles)).slice(0, 6).map((x) => x.i.HotelName + (x.miles != null ? " (" + x.miles + " mi)" : ""));
    if (p.best) { const i = p.best.i; return res.status(200).json({ ok: true, sabreName: i.HotelName, chain: i.ChainName || null, miles: p.best.miles, matchedOn: p.exact ? "name and position" : "position and most of the name" }); }
  }
  return res.status(200).json({ ok: false, reason: err && !near.length ? "sabre-error: " + err : "not-in-sabre", near });
}
