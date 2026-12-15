// api/sabre-rates.js — one of OUR hotels, the client's dates: its rooms and rates, from Sabre.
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
// SABRE6 (15 Dec 2026), from the live Gritti Palace answer (a Marriott hotel, priced in euros):
// (1) Sabre groups consecutive nights at the same rate into ONE line (10 to 12 May = two nights),
// so four nights showed as three; each line is now spread over the nights it covers. (2) Marriott
// calls every room "GUEST ROOM" and puts the category in the part before it ("DELUXE", "VENETIAN",
// "GIGLIO PRESTIGE", "LANDMARK GRAND CANAL"), so four different rooms were merged into one; the
// category is now part of the name. (3) The view is read from the description when Sabre's own
// view field is empty. (4) A non-refundable rate no longer carries a cancellation sentence.
// (5) Sabre's own AccessibleRoom flag is used.
//
// SABRE5 (15 Dec 2026), from the first live answer (Faena New York): (1) Sabre lists the nights
// one by one only when the rate CHANGES during the stay; when it is the same every night the list
// was empty, so it is now filled from the before-tax total and marked "same rate each night".
// (2) The room is named from the hotel's own description ("High Line King Room"), not Sabre's
// generic type ("King Bedroom"), and the hearing- and mobility-accessible versions of a room are
// kept as their own entries, flagged accessible, so the site can list them apart.
//
// SABRE4 (15 Dec 2026). Tricia's Sabre line (hotels and cars, through Coastline) went live today.
// The three test files proved, against her live account: the sign-in; that a hotel of ours is found
// by its map position (Faena New York at 0.04 miles, The Gritti Palace at 0.05); and that
// /v5/get/hoteldetails returns that hotel's rooms and rates. This is the real function built on
// exactly those three calls. It READS ONLY: nothing here books, holds or changes anything.
//
// THE RULE (Tricia, 15 Dec 2026): Voyage One's list is the product. This never asks Sabre "what is
// near here?" for a client; it asks about one named hotel of ours and returns nothing else.
//
// GET /api/sabre-rates?hotel=<our name>&lat=<..>&lng=<..>&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD&pax=2
//   &code=<Sabre hotel code>  skips the finding step when the code is already known
//   &debug=1                  adds how the hotel was matched and the first room exactly as Sabre sent it
//
// Answers { ok:true, hotel, checkIn, checkOut, nights, currency:"USD", rooms:[ { room, bed, view,
//   accessible, rates:[ { plan, detail, refundable, cancel, prepaid, breakfast, meal, total, beforeTax, taxes,
//   perNight, nightly:[{date, amount}], nightlyNote, hotelCurrency, hotelTotal, limited } ] } ],
//   from:{ lowest, lowestRefundable } }   or   { ok:false, reason, detail }.
//
// WHAT THE NUMBERS ARE. total = the whole stay with tax, in dollars, as Sabre states it. perNight =
// Sabre's own average per night with tax. nightly = each night's rate BEFORE tax (that is how
// Sabre lists nights), so a client can see one expensive night (Tricia: "in case one night is
// crazy"). Where the hotel prices in another currency, each night is turned into dollars at the
// same rate Sabre used for the total, and nightlyNote says so. Nothing is estimated or invented.
// refundable is Sabre's own flag for that rate; when Sabre does not say, it is null and the site
// must say "ask", never guess.
//
// HONEST LIMITS. Sabre's own rates only (RateSource 100): the wholesaler sources are switched off
// for this agency code. A hotel that does not sell through Sabre answers reason "not-in-sabre" and
// the site keeps the hotel's own link. A rate can change between this answer and a booking.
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

// ── sign-in, kept for as long as Sabre says the token lasts (less an hour) ──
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

// ── A · find our hotel in Sabre. Words every hotel shares are ignored; the distinctive words of
//    OUR name must appear in Sabre's name. Among those that match, most words first, then nearest.
// Only the words every hotel shares are ignored. Brand and city stay: they identify the hotel.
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
const FOUND = {};
async function find(tk, name, lat, lng, d1, d2) {
  const k = norm(name) + "|" + lat.toFixed(3) + "|" + lng.toFixed(3);
  if (FOUND[k]) return FOUND[k];
  let last = null;
  for (const [radius, size] of [[0.5, 40], [3, 60], [15, 200]]) {   // SABRE12: a third, wide look (15 miles) before a hotel is called absent
    const r = await around(tk, lat, lng, radius, size, d1, d2);
    if (r.status !== 200) { last = { error: r.status, said: r.said }; continue; }
    const p = pick(name, r.list);
    last = { radius, seen: p.seen.map((x) => x.i.HotelName + (x.miles != null ? " (" + x.miles + " mi)" : "")).slice(0, 25) };
    if (p.best) { const i = p.best.i; const rec = { code: i.HotelCode, context: i.CodeContext || "GLOBAL", sabreName: i.HotelName, chain: i.ChainName || null, miles: p.best.miles, exact: p.exact, radius }; FOUND[k] = rec; return rec; }
  }
  return { none: true, last };
}

// ── B · that hotel's rooms and rates ──
function cancelText(cp) {
  if (!cp) return null;
  const said = arr(cp.PenaltyDescription && cp.PenaltyDescription.Text).concat(arr(cp.Text)).filter((x) => typeof x === "string").join(" ").trim();
  const d = cp.Deadline || {};
  if (d.AbsoluteDeadline) return "Free cancellation until " + String(d.AbsoluteDeadline).replace("T", " at ").slice(0, 19);
  if (d.OffsetUnitMultiplier != null && d.OffsetTimeUnit) { const n = Number(d.OffsetUnitMultiplier), u = String(d.OffsetTimeUnit).toLowerCase(); const when = /after/i.test(d.OffsetDropTime || "") ? "after booking" : "before arrival"; return "Cancel up to " + n + " " + (n === 1 ? u.replace(/s$/, "") : u.replace(/s?$/, "s")) + " " + when; }
  return said || null;
}
// The hotel's own name for the room sits somewhere in its description line, which differs by chain:
// Accor leads with it ("CLASSIC KING ROOM, 400 SF…"), Marriott leads with the rate ("PREPAY
// NON-REFUNDABLE…, VENETIAN, GUEST ROOM, 1 QUEEN"). So: the first comma-part that names a kind of
// room and is not about the rate. Nothing found → Sabre's generic room type.
const ROOMISH = /\b(room|suite|king|queen|twin|double|villa|studio|apartment|bedroom|loft|penthouse|residence|cottage|bungalow|cabana|pavilion|chalet|tent|casita)\b/i;
const RATEISH = /\b(prepay|prepaid|refund|nonref|rate|change|changes|breakfast|member|advance|pay|deposit|cancel|saver|flexible|package|offer|stay)\b/i;
const ACCESS = /\b(a\s?ccessible|accessib\w*|mobility|hearing|roll\W?i\s?n|ada)\b/i;
const GENERIC = /^(guest\s+)?rooms?$|^suite$|^\d+\s+bedroom(\s+suite)?$|^(king|queen|twin|double)(\s+room)?$/i;
function roomName(text, fallback) {
  const parts = String(text || "").split(",").map((x) => x.trim()).filter(Boolean);
  const k = parts.findIndex((p) => ROOMISH.test(p) && !RATEISH.test(p) && !/^\d/.test(p));
  let raw = k >= 0 ? parts[k] : (fallback || "Room");
  // "DELUXE, GUEST ROOM" → "Deluxe Guest Room": a bare "guest room" takes the category before it.
  if (k > 0 && GENERIC.test(parts[k]) && !RATEISH.test(parts[k - 1]) && !/\d/.test(parts[k - 1]) && parts[k - 1].split(" ").length <= 4) raw = parts[k - 1] + " " + parts[k];
  const clean = raw.replace(/\b(mobility|hearing|and|a\s?ccessible|accessible)\b/gi, " ").replace(/\s+/g, " ").trim();
  return title(clean || raw);
}
const viewFrom = (text) => { const p = String(text || "").split(",").map((x) => x.trim()).find((x) => /\bviews?$/i.test(x) && !ROOMISH.test(x.replace(/\bviews?$/i, ""))); return p ? title(p) : null; };
// One Sabre line can cover several nights at the same rate: spread it over each night it covers.
function nightsOf(list, factor) {
  const out = [];
  for (const n of list) {
    const amt = num(n.AmountBeforeTax) != null ? num(n.AmountBeforeTax) : num(n.AmountAfterTax); if (amt == null || !DAY.test(n.StartDate || "")) continue;
    const a = Date.parse(n.StartDate), b = DAY.test(n.EndDate || "") ? Date.parse(n.EndDate) : a + 86400000; const span = Math.max(1, Math.round((b - a) / 86400000));
    for (let k = 0; k < Math.min(span, 60); k++) out.push({ date: new Date(a + k * 86400000).toISOString().slice(0, 10), amount: money(amt * factor) });
  }
  return out;
}
function shape(json, d1, nightsN) {
  const d = json && json.GetHotelDetailsRS && json.GetHotelDetailsRS.HotelDetailsInfo; if (!d) return null;
  const rr = arr(d.HotelRateInfo && d.HotelRateInfo.Rooms && d.HotelRateInfo.Rooms.Room);
  const groups = new Map();
  for (const r of rr) {
    const bed = arr(r.BedTypeOptions && r.BedTypeOptions.BedTypes).flatMap((b) => arr(b.BedType)).map((b) => (b.Count > 1 ? b.Count + " " : "") + (b.Description || "")).filter(Boolean).join(", ") || null;
    const text = arr(r.RoomDescription && r.RoomDescription.Text).join(" ").trim();
    for (const p of arr(r.RatePlans && r.RatePlans.RatePlan)) {
      const nat = p.RateInfo || {}, conv = p.ConvertedRateInfo || nat; const cps = arr((conv.CancelPenalties || nat.CancelPenalties || {}).CancelPenalty); const cp = cps[0];
      const total = money(conv.AmountAfterTax), before = money(conv.AmountBeforeTax);
      if (total == null && before == null) continue;
      const differs = nat.CurrencyCode && conv.CurrencyCode && nat.CurrencyCode !== conv.CurrencyCode;
      const convNights = arr(conv.Rates && conv.Rates.Rate), natNights = arr(nat.Rates && nat.Rates.Rate);
      const useConv = conv !== nat && convNights.length > 0;   // Sabre's own dollar nights, when it sends them
      const f = differs && num(nat.AmountBeforeTax) ? num(conv.AmountBeforeTax) / num(nat.AmountBeforeTax) : 1;
      const src = useConv ? convNights : natNights;
      let nightly = nightsOf(src, useConv ? 1 : f);
      let sameEachNight = false;
      if (!nightly.length && before != null && nightsN > 0) { sameEachNight = true; const each = money(before / nightsN); nightly = Array.from({ length: nightsN }, (_, k) => ({ date: new Date(Date.parse(d1) + k * 86400000).toISOString().slice(0, 10), amount: each })); }
      const meals = p.MealsIncluded || {};
      const accessible = r.AccessibleRoom === true || ACCESS.test(text);
      const view = r.RoomViewDescription || viewFrom(text);
      const name = roomName(text, r.RoomType || (r.RoomDescription && r.RoomDescription.Name));
      const key = norm(name) + "|" + norm(bed) + "|" + (accessible ? "a" : "");
      if (!groups.has(key)) groups.set(key, { room: name, sabreType: title(r.RoomType || ""), bed, view, accessible, rates: [] });
      const g0 = groups.get(key); if (!g0.view && view) g0.view = view;
      const dup = g0.rates.find((x) => x.plan === title(p.RatePlanName || "") && x.total === total); if (dup) continue;
      groups.get(key).rates.push({ plan: title(p.RatePlanName || (r.RoomDescription && r.RoomDescription.Name) || "Rate"), detail: text ? title(text) : null,
        refundable: cp && typeof cp.Refundable === "boolean" ? cp.Refundable : null, cancel: cp && cp.Refundable === false ? null : cancelText(cp), prepaid: typeof p.PrepaidIndicator === "boolean" ? p.PrepaidIndicator : null,
        breakfast: typeof meals.Breakfast === "boolean" ? meals.Breakfast : null, meal: meals.MealPlanDescription || null,
        total, beforeTax: before, taxes: money(conv.Taxes && conv.Taxes.Amount), perNight: money(conv.AverageNightlyRate),
        nightly, sameEachNight, nightlyNote: nightly.length ? (sameEachNight || (nightly.length > 1 && nightly.every((n) => n.amount === nightly[0].amount)) ? "Same rate each night, before tax" : "Each night before tax") + (differs && !useConv ? "; the hotel prices in " + nat.CurrencyCode + ", shown in dollars at Sabre's rate for this stay" : "") : null,
        hotelCurrency: differs ? nat.CurrencyCode : null, hotelTotal: differs ? money(nat.AmountAfterTax) : null, limited: String(p.LimitedAvailability) === "true" });
    }
  }
  const rooms = [...groups.values()].filter((g) => g.rates.length);
  for (const g of rooms) g.rates.sort((a, b) => (a.total || 1e12) - (b.total || 1e12));
  rooms.sort((a, b) => (a.accessible ? 1 : 0) - (b.accessible ? 1 : 0) || (a.rates[0].total || 1e12) - (b.rates[0].total || 1e12));
  const all = rooms.filter((g) => !g.accessible).concat(rooms.every((g) => g.accessible) ? rooms : []).flatMap((g) => g.rates.map((x) => ({ room: g.room, plan: x.plan, total: x.total, perNight: x.perNight, refundable: x.refundable }))).sort((a, b) => (a.total || 1e12) - (b.total || 1e12));
  return { info: d.HotelInfo || {}, rooms, from: { lowest: all[0] || null, lowestRefundable: all.find((x) => x.refundable === true) || null }, raw: rr[0], texts: rr.slice(0, 14).map((r) => arr(r.RoomDescription && r.RoomDescription.Text)) };
}

const CACHE = {};
export default async function handler(req, res) {
  const q = req.query || {};
  const name = String(q.hotel || "").slice(0, 120).trim(), lat = num(q.lat), lng = num(q.lng), d1 = String(q.checkIn || ""), d2 = String(q.checkOut || "");
  const pax = Math.min(4, Math.max(1, parseInt(q.pax, 10) || 2)), debug = q.debug === "1";
  const no = (reason, detail, extra) => { res.setHeader("Cache-Control", "no-store"); return res.status(200).json(Object.assign({ ok: false, reason, detail: detail || null }, extra || {})); };
  if (!name) return no("no-hotel", "Send hotel=<the hotel's name>.");
  if (!DAY.test(d1) || !DAY.test(d2) || d2 <= d1) return no("no-dates", "Send checkIn and checkOut as YYYY-MM-DD, checkOut after checkIn.");
  const nights = Math.round((Date.parse(d2) - Date.parse(d1)) / 86400000);
  if (d1 < new Date().toISOString().slice(0, 10)) return no("past", "Check-in is in the past.");
  const code0 = /^\d{1,12}$/.test(q.code || "") ? String(q.code) : null;
  if (!code0 && (lat == null || lng == null)) return no("no-position", "Send lat and lng (the hotel's map position), or code.");
  const ck = [norm(name), code0 || lat.toFixed(4) + "," + lng.toFixed(4), d1, d2, pax].join("|");
  if (!debug && CACHE[ck] && CACHE[ck].until > Date.now()) { res.setHeader("Cache-Control", "no-store"); return res.status(200).json(CACHE[ck].body); }

  const tk = await token();
  if (!tk) return no("sign-in", "Sabre did not accept the sign-in, or a Sabre setting is missing in Vercel.");
  let f = code0 ? { code: code0, context: "GLOBAL", sabreName: null, miles: null, exact: true } : await find(tk, name, lat, lng, d1, d2);
  if (f.none) return no("not-in-sabre", "No Sabre hotel near that position carries this name.", debug ? { looked: f.last } : null);

  const body = JSON.stringify({ GetHotelDetailsRQ: { SearchCriteria: { HotelRefs: { HotelRef: { HotelCode: String(f.code), CodeContext: f.context } }, RateInfoRef: rateRef(d1, d2, pax) } } });
  const r = await post("/v5/get/hoteldetails", auth(tk), body, 15000);
  if (r.status === 401) { TOKEN = null; return no("sign-in", "Sabre asked for a fresh sign-in; try again."); }
  const s = r.status === 200 ? shape(r.json, d1, nights) : null;
  const app = r.json && r.json.GetHotelDetailsRS && r.json.GetHotelDetailsRS.ApplicationResults; const said = app && (app.Error || app.Warning) ? clip(app.Error || app.Warning, 400) : null;
  const hotel = { asked: name, sabreName: (s && s.info.HotelName) || f.sabreName, code: String(f.code), chain: (s && s.info.ChainName) || f.chain || null, miles: f.miles, matchedOn: code0 ? "code" : f.exact ? "name and position" : "position and most of the name" };
  if (!s) return no("sabre-error", "Sabre did not return this hotel's rooms (status " + r.status + ").", { hotel, said: clip(r.json || r.text, 500) });
  if (!s.rooms.length) return no("no-rates", "Sabre lists this hotel but returned no rate for these dates and guests. That can mean sold out, a minimum stay, or dates not yet on sale.", { hotel, said });
  const out = { ok: true, source: "sabre", hotel, checkIn: d1, checkOut: d2, nights, guests: pax, currency: "USD", from: s.from, rooms: s.rooms, asOf: new Date().toISOString() };
  if (debug) { out.debug = { said, descriptionLines: s.texts, rawFirstRoom: clip(s.raw, 5000) }; }
  else CACHE[ck] = { until: Date.now() + 5 * 60000, body: out };
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json(out);
}
