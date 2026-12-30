// api/sabre-find.js — "is this hotel of ours in Sabre?" One hotel, one answer. Reads only.
//
// SABRE14 (15 Dec 2026), from the re-check (1,192 found, 179 not, 8 unanswered):
//   - "The Ritz-Carlton Budapest" matched "W Budapest": the whole-name-inside-ours rule accepted a name made
//     only of a place word. It now needs a telling word, like every other loose rule.
//   - "Four Seasons At Difc" is our "Four Seasons Hotel Dubai International Financial Centre": initials now count.
//   - the extra tenth-of-a-mile search is gone. It found nothing the half-mile search did not (The Pierre is
//     listed 0.31 mi from its map point) and it added two Sabre calls to every lookup.
//
// SABRE13 (15 Dec 2026), from the full run of all 1,379 hotels (1,183 found, 192 not). Reading
// the 192 showed many are in Sabre and were missed by the matching, not absent:
//   - an apostrophe split a word ("Claridge's" against Sabre's "Claridges", "Brown's", "Itz'ana",
//     "Gorilla's Nest", "Za'abeel"); letters such as the Turkish dotless i were not folded;
//   - Sabre writes One&Only as one word, "Oneandonly";
//   - Sabre lists a shorter or reordered name at the very same spot ("Hotel De Rome", "Eau Resort
//     And Spa", "El Cielo Hotel", "Hotel Casa Real");
//   - a few are listed under a different but unmistakable name (the alias table below);
//   - in a dense city the list of 40 could still leave the hotel out, so the search now starts
//     with a tenth of a mile, where only a handful of hotels can be.
// A hotel that has CHANGED BRAND (The Ritz-Carlton Budapest is now Al Habtoor Palace) is NOT matched
// here: that is a change to our own list, for Tricia to decide.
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
// An apostrophe is read both ways: as a space ("L'Europe" = Sabre's "L Europe"), then, if nothing matched, as nothing ("Claridge's" = "Claridges").
let APOS = " ";
const FOLD = { "\u0131": "i", "\u00df": "ss", "\u00f8": "o", "\u00e6": "ae", "\u0111": "d", "\u0142": "l", "\u0153": "oe" };
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u0131\u00df\u00f8\u00e6\u0111\u0142\u0153]/g, (c) => FOLD[c] || c)
  .replace(/['\u2019\u2018\u02bc`]/g, APOS).replace(/\bone\s*(?:&|and)\s*only\b/g, "oneandonly").replace(/\bbvlgari\b/g, "bulgari").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
// Same hotel, different name in Sabre. Each was read off the coverage run: Sabre's listing at or
// beside our map point, and no doubt it is the same house. Ours -> words Sabre's name must contain.
const ALIAS = {
  "grand hotel des bains kempinski": "kempinski hotel saint moritz",
  "rusacks st andrews": "marine and lawn rusacks",
  "iniala harbour house and residences": "iniala valletta",
  "iniala harbour house": "iniala valletta",
  "sofitel baru calablanca beach resort": "sofitel baru cartagena",
  "andaz peninsula papagayo resort": "andaz papagayo",
  "andaz costa rica resort at peninsula papagayo": "andaz papagayo",
  "four seasons los cabos at costa palmas": "four seasons resort east cape",
  "four seasons resort los cabos at costa palmas": "four seasons resort east cape",
  "explora torres del paine conservation reserve": "explora reserva de conservacion",
  "explora patagonia": "explora torres del paine",
  "our habitas alula": "habitas alula",
  "the cloister at sea island": "sea island resort",
  "pacuare lodge": "pacuare lodge by boena",
  // 16 Dec 2026 (Tricia): where Sabre sells a resort as ONE listing, defer to Sabre's way.
  "encore tower suites": "wynn las vegas and encore",
  "wynn tower suites": "wynn las vegas and encore",
  "the lodge at sea island": "sea island resort",
  "londolozi private granite suites": "londolozi game reserve",
  "six senses southern dunes": "six senses southern dunes",
  "100 princes street": "100 princes st",
};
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
function pick(ourName, list, city) { APOS = " "; let p = pick1(ourName, list, city); if (!p.best) { APOS = ""; const q = pick1(ourName, list, city); APOS = " "; if (q.best) p = q; } return p; }
// SABRE13. Words that say what kind of house it is, not which one. They never decide a match, either way.
const LOOSE = new Set("estate lodge lodges ecolodge house palace grand villa villas suites suite residences residence retreat camp inn club beach golf boutique wellness private island manor castle chateau chateaux palazzo castello mansion mansions relais member collection desert".split(" "));
function oneOff(a, b) { if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return d + (a.length - i) + (b.length - j) <= 1; }
// The same word: equal, a plural, one letter out ("Urubamba" / "Urumbamba"), or cut short at the end of a long Sabre name ("Gran Mel").
const same = (a, b, cut) => a === b || oneOff(a, b) || (a.length >= 4 && b.length >= 4 && Math.abs(a.length - b.length) === 1 && (a.startsWith(b) || b.startsWith(a))) || (!!cut && b === cut && b.length >= 3 && a.startsWith(b));
function pick1(ourName, list, city) {
  const mine = keyWords(ourName), all = new Set(words(ourName));
  const alias = ALIAS[norm(ourName)];
  if (alias) { const hit = list.map((h) => h.HotelInfo || {}).filter((i) => norm(i.HotelName).includes(alias)).map((i) => ({ i, miles: num(i.Distance) })).sort((x, y) => (x.miles == null ? 99 : x.miles) - (y.miles == null ? 99 : y.miles));
    if (hit.length) return { best: hit[0], exact: false, alias: true, seen: hit }; }
  // Place words: the city we were given, and any word that sits in four or more of the names Sabre returned
  // ("Paris", "Santorini"). Sharing only a place word is not a match: Bulgari Hotel Paris is not Four Seasons Hotel Paris.
  const place = new Set(words(city)); const df = {};
  for (const h of list) for (const w of new Set(words((h.HotelInfo || {}).HotelName))) df[w] = (df[w] || 0) + 1;
  if (list.length >= 8) for (const w in df) if (df[w] >= 4 && !STOP.has(w)) place.add(w);
  const tellIn = (pl) => (w) => w.length >= 3 && !STOP.has(w) && !LOOSE.has(w) && !pl.has(w); const tell = tellIn(place);
  const txt = (v) => (v == null ? "" : typeof v === "object" ? String(v.value || v.content || "") : String(v));
  // A name Sabre has prefixed "Zz" is a listing it has closed ("Zz-term-..."): never a match.
  list = list.filter((h) => !/^zz\b/i.test(String((h.HotelInfo || {}).HotelName || "").trim()));
  // Initials of three or more of our words in a row ("Dubai International Financial Centre" = "DIFC").
  const ow = words(ourName), acr = {}; for (let a = 0; a < ow.length; a++) for (let b = a + 3; b <= Math.min(ow.length, a + 6); b++) { const k = ow.slice(a, b).map((w) => w[0]).join(""); (acr[k] = acr[k] || new Set()); ow.slice(a, b).forEach((w) => acr[k].add(w)); }
  const scored = list.map((h) => { const i = h.HotelInfo || {}; const tw = words(i.HotelName); const short = new Set(); tw.forEach((t) => { if (acr[t] && !all.has(t)) acr[t].forEach((w) => short.add(w)); }); const theirs = new Set(tw);
    const cut = String(i.HotelName || "").length >= 28 ? tw[tw.length - 1] : null;
    // Sabre's own city and country for this hotel are place words too ("Taormina", "Grenada"), where it sends them.
    const ad = ((i.LocationInfo || {}).Address) || {}; const pl = new Set([...place, ...words(txt(ad.CityName)), ...words(txt(ad.CountryName))]); const tell = tellIn(pl);
    const hit = mine.filter((w) => theirs.has(w)).length; const shared = [...all].filter((w) => theirs.has(w)).length;
    const loose = mine.filter((w) => short.has(w) || tw.some((t) => same(w, t, cut)));
    // Each side has a telling word the other lacks ("Saint" against "Mystique"): two different hotels.
    const leftOurs = mine.filter((w) => tell(w) && !short.has(w) && !tw.some((t) => same(w, t, cut))), leftTheirs = tw.filter((t) => tell(t) && !(acr[t] && !all.has(t)) && ![...all].some((w) => same(w, t, cut)));
    return { i, hit, shared, need: mine.length, miles: num(i.Distance), soft: loose.length, real: loose.some((w) => !pl.has(w) && !STOP.has(w)), clash: leftOurs.length > 0 && leftTheirs.length > 0, tk: keyWords(i.HotelName), tAll: tw, tells: keyWords(i.HotelName).some(tell) }; });
  const ok = scored.filter((x) => x.hit === x.need && x.need > 0);
  // Not every word: Sabre often drops the city or reorders the brand ("Belmond Hotel Cipriani").
  // Then all but one of our words within 0.15 miles, or at least half of them within 0.08 miles.
  let pool = ok;
  const weak = scored.filter((x) => x.miles != null && !x.clash && x.real);
  if (!pool.length) pool = weak.filter((x) => x.need > 1 && x.soft >= x.need - 1 && x.miles <= 0.15);
  if (!pool.length) pool = weak.filter((x) => x.soft >= 1 && x.soft >= x.need / 2 && x.miles <= 0.08);
  // At the very same spot (a tenth of a mile): Sabre's telling words all sit inside our name,
  // or one name run together sits inside the other ("El Cielo Hotel" in "Elcielo Hotel & Restaurant").
  if (!pool.length) { const mineSq = mine.join(""), allSq = words(ourName).join("");
    pool = scored.filter((x) => { if (x.miles == null || x.miles > 0.1 || !x.tk.some((w) => !STOP.has(w))) return false; const tSq = x.tk.join(""), tAll = x.tAll.join("");
      return (x.tk.some((w) => tell(w)) && x.tk.every((w) => all.has(w))) || (tSq.length >= 5 && allSq.includes(tSq)) || (mineSq.length >= 5 && tAll.includes(mineSq)); });
    if (pool.length > 1) { const d0 = Math.min(...pool.map((x) => x.miles)); pool = pool.filter((x) => x.miles === d0); if (pool.length > 1) pool = []; } }
  // Sabre's whole name sits inside ours, and it is the only such hotel in the list (rural, position a little off).
  // Never on shared filler alone ("Hotel Hotel"), never beyond ten miles, and beyond half a mile it must carry
  // the first telling word of our name ("Rio Perdido", not "The H Dubai" for a Four Seasons).
  if (!pool.length) { const first = mine.find(tell) || mine[0];
    const sub = scored.filter((x) => x.tk.length > 0 && x.tells && x.tk.some((w) => w.length >= 5 && !STOP.has(w)) && x.tk.every((w) => all.has(w)) && (x.miles == null || x.miles <= 10) && (x.miles != null && x.miles <= 0.5 ? true : x.tk.includes(first)));
    if (sub.length === 1) pool = sub; }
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

// SABRE17 (16 Dec 2026): the name search no longer uses the city as its word.
// SABRE15. Last look, by NAME, for when our map point is wrong (the re-check found Pikaia Lodge 52 miles
// from ours, Amanoi 19, COMO Laucala Island 86). Sabre is asked for hotels within 100 miles whose name
// carries our most telling word. It counts as found only when the names agree BOTH ways: every telling word
// of ours is in Sabre's name and every telling word of Sabre's is in ours (or the alias table names it),
// and only one hotel qualifies. Anything looser is reported for a person to read, never matched.
async function byNameLook(tk, name, lat, lng, d1, d2, city) {
  const out = { word: null, status: null, names: [], best: null };
  try {
    for (const ap of [" ", ""]) {
      APOS = ap; const mine = keyWords(name), all = new Set(words(name)); const cw = new Set(words(city)); const word = mine.filter((w) => w.length >= 4 && !LOOSE.has(w) && !cw.has(w)).sort((a, b) => b.length - a.length)[0]; /* SABRE17: never the city itself ("Beijing" brought back every Beijing hotel for Aman Summer Palace) */ const alias = ALIAS[norm(name)]; APOS = " ";
      if (!word || word === out.word) continue; out.word = word;
      const body = { GetHotelAvailRQ: { SearchCriteria: { OffSet: 1, PageSize: 40, SortBy: "DistanceFrom", SortOrder: "ASC", RateDetailsInd: false, GeoSearch: { GeoRef: { Radius: 100, UOM: "MI", GeoCode: { Latitude: lat, Longitude: lng } } }, HotelPref: { HotelName: word }, RateInfoRef: Object.assign(rateRef(d1, d2, 2), { BestOnly: "1", PrepaidQualifier: "IncludePrepaid" }) } } };
      const r = await post("/v5/get/hotelavail", auth(tk), JSON.stringify(body), 12000); out.status = r.status;
      const rs = r.status === 200 && r.json && r.json.GetHotelAvailRS; const got = ((rs && rs.HotelAvailInfos && rs.HotelAvailInfos.HotelAvailInfo) || []).map((h) => h.HotelInfo || {}).filter((i) => !/^zz\b/i.test(String(i.HotelName || "").trim()));
      APOS = ap; const place = new Set(words(city));
      const fit = got.filter((i) => { const tw = words(i.HotelName), ts = new Set(tw); const ad = ((i.LocationInfo || {}).Address) || {}; const tx = (v) => (v == null ? "" : typeof v === "object" ? String(v.value || "") : String(v)); const pl = new Set([...place, ...words(tx(ad.CityName)), ...words(tx(ad.CountryName))]);
        if (alias) return norm(i.HotelName).includes(alias);
        return mine.length > 0 && mine.every((w) => ts.has(w)) && tw.every((t) => t.length < 3 || STOP.has(t) || LOOSE.has(t) || pl.has(t) || all.has(t)); });
      const names = got.filter((i) => words(i.HotelName).some((w) => w.includes(word))).slice(0, 6).map((i) => i.HotelName + (num(i.Distance) != null ? " (" + num(i.Distance) + " mi)" : "")); APOS = " ";
      if (names.length) out.names = names;
      if (fit.length === 1) { out.best = { i: fit[0], miles: num(fit[0].Distance) }; return out; }
    }
  } catch (e) { APOS = " "; }
  return out;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {}; const name = String(q.hotel || "").slice(0, 120).trim(), lat = num(q.lat), lng = num(q.lng);
  if (!name || lat == null || lng == null) return res.status(200).json({ ok: false, reason: "need hotel, lat and lng" });
  const tk = await token(); if (!tk) return res.status(200).json({ ok: false, reason: "sign-in" });
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); const day = /^\d{4}-\d{2}-\d{2}$/.test(String(q.checkIn || "")) && !isNaN(Date.parse(q.checkIn)) ? String(q.checkIn) : null;
  // SABRE21 (30 Dec 2026): &checkIn=YYYY-MM-DD. The look-up asks Sabre about a night sixty days from today, and a
  // seasonal hotel that is shut on that night may not be listed at all (Grand Hotel a Villa Feltrinelli, shut until
  // 16 April, answered not-in-sabre on 30 Dec for a night in late February). A date inside its season settles it.
  const d1 = day || plus(60), d2 = day ? new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10) : plus(61);
  let near = [], err = null;
  for (const [radius, size] of [[0.5, 40], [3, 60], [15, 200]]) {   // SABRE12: a third, wide look (15 miles) before a hotel is called absent
    const r = await around(tk, lat, lng, radius, size, d1, d2);
    if (r.status === 401) { TOKEN = null; return res.status(200).json({ ok: false, reason: "sign-in" }); }
    if (r.status === 429) return res.status(200).json({ ok: false, reason: "busy" });
    if (r.status !== 200) { err = "status " + r.status; continue; }
    let p; try { p = pick(name, r.list, String(q.city || "").slice(0, 80)); } catch (e) { return res.status(200).json({ ok: false, reason: "matching-error: " + String((e && e.message) || e).slice(0, 160) }); }
    near = p.seen.slice().sort((a, b) => (a.miles == null ? 9 : a.miles) - (b.miles == null ? 9 : b.miles)).slice(0, 6).map((x) => x.i.HotelName + (x.miles != null ? " (" + x.miles + " mi)" : ""));
    if (p.best) { const i = p.best.i; return res.status(200).json({ ok: true, sabreName: i.HotelName, chain: i.ChainName || null, miles: p.best.miles, matchedOn: p.exact ? "name and position" : "position and most of the name" }); }
  }
  let byName = null;
  if (!(err && !near.length)) { byName = await byNameLook(tk, name, lat, lng, d1, d2, String(q.city || "").slice(0, 80));
    if (byName.best) { const i = byName.best.i; return res.status(200).json({ ok: true, sabreName: i.HotelName, chain: i.ChainName || null, miles: byName.best.miles, matchedOn: "name only: our map point is " + byName.best.miles + " miles from Sabre's" }); } }
  return res.status(200).json({ ok: false, reason: err && !near.length ? "sabre-error: " + err : "not-in-sabre", near, byName });
}
