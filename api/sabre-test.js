// api/sabre-test.js — "can we find OUR hotels in Sabre, and what rooms and rates come back?"
//
// SABRE3 (15 Dec 2026). A DIAGNOSTIC ONLY. It books nothing, holds nothing, changes nothing.
// SABRE1 proved the sign-in (live system). SABRE2 proved hotels and rates come back from
// /v4.1.0/get/hotelavail. This one does the two things the site actually needs:
//   A · FIND one named hotel of ours in Sabre (by map position, by name, or by the nearest airport)
//       and read its Sabre hotel code;
//   B · ask for that one hotel's ROOMS AND RATES on the dates (Get Hotel Details).
// Sabre's exact wording for both is not something Claude could read in Sabre's own reference, so
// each is asked several ways and every answer is printed. Delete this file when the real code is live.
//
// Vercel settings used (never in this file): SABRE_PCC, SABRE_EPR, SABRE_PASSWORD.
//
// GET /api/sabre-test                 → Faena New York and The Gritti Palace, ~60 days out
// GET /api/sabre-test?key=aman&lat=45.4368&lng=12.3320&near=VCE&in=2027-03-10&out=2027-03-13
//     key = a word that must appear in the hotel's name · lat/lng = its map position · near = airport
// It never prints the password or the sign-in token.

export const config = { maxDuration: 60 };

const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const HOST = "https://api.platform.sabre.com";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + " …" : s; };
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

async function post(url, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 6000);
  try {
    const r = await fetch(url, { method: "POST", headers, body, signal: ctl.signal });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; }
  finally { clearTimeout(tm); }
}

const rateRef = (d1, d2) => ({ RateSource: "100", CurrencyCode: "USD", ConvertedRateInfoOnly: false, StayDateTimeRange: { StartDate: d1, EndDate: d2 }, Rooms: { Room: [{ Index: 1, Adults: 2 }] } });

// A · the ways of finding one hotel
function findBody(way, h, d1, d2) {
  const sc = { OffSet: 1, SortBy: "TotalRate", PageSize: way === "airport, 100 hotels" ? 100 : 20, RateDetailsInd: false, RateInfoRef: Object.assign(rateRef(d1, d2), { BestOnly: "1", PrepaidQualifier: "IncludePrepaid" }) };
  if (way === "map position (GeoCode)") sc.GeoSearch = { GeoRef: { Radius: 1, UOM: "MI", GeoCode: { Latitude: h.lat, Longitude: h.lng } } };
  if (way === "map position (RefPoint GEO)") sc.GeoSearch = { GeoRef: { Radius: 1, UOM: "MI", RefPoint: { Value: h.lat + "," + h.lng, ValueContext: "GEO", RefPointType: "3" } } };
  if (way === "airport + name") { sc.GeoSearch = { GeoRef: { Radius: 30, UOM: "MI", RefPoint: { Value: h.near, ValueContext: "CODE", RefPointType: "6" } } }; sc.HotelPref = { HotelName: h.key }; }
  if (way === "airport, 100 hotels") sc.GeoSearch = { GeoRef: { Radius: 30, UOM: "MI", RefPoint: { Value: h.near, ValueContext: "CODE", RefPointType: "6" } } };
  return JSON.stringify({ GetHotelAvailRQ: { SearchCriteria: sc } });
}
const WAYS = ["map position (GeoCode)", "map position (RefPoint GEO)", "airport + name", "airport, 100 hotels"];

function listOf(json) { const rs = json && json.GetHotelAvailRS; return (rs && rs.HotelAvailInfos && rs.HotelAvailInfos.HotelAvailInfo) || null; }
function notes(json) { const rs = json && (json.GetHotelAvailRS || json.GetHotelDetailsRS); const a = rs && rs.ApplicationResults; const e = a && (a.Error || a.Warning); return e ? clip(e, 400) : undefined; }

// B · one hotel's rooms and rates
function detailsBody(code, ctx, d1, d2, shape) {
  const ref = { HotelCode: String(code), CodeContext: ctx };
  return JSON.stringify({ GetHotelDetailsRQ: { SearchCriteria: { HotelRefs: { HotelRef: shape === "list" ? [ref] : ref }, RateInfoRef: rateRef(d1, d2) } } });
}
function rooms(json) {
  const d = json && json.GetHotelDetailsRS && json.GetHotelDetailsRS.HotelDetailsInfo; if (!d) return null;
  const rr = (d.HotelRateInfo && d.HotelRateInfo.Rooms && d.HotelRateInfo.Rooms.Room) || [];
  const out = [];
  for (const r of rr) for (const p of ((r.RatePlans && r.RatePlans.RatePlan) || [])) {
    const c = p.ConvertedRateInfo || p.RateInfo || {}; const cp = (c.CancelPenalties && c.CancelPenalties.CancelPenalty) || [];
    out.push({ room: (r.RoomDescription && r.RoomDescription.Name) || r.RoomType, plan: p.RatePlanName, total: c.AmountAfterTax != null ? c.AmountAfterTax + " " + (c.CurrencyCode || "") : null, nightly: c.AverageNightlyRate, refundable: cp.length ? cp[0].Refundable : undefined, prepaid: p.PrepaidIndicator });
  }
  return { hotel: d.HotelInfo && d.HotelInfo.HotelName, roomTypes: rr.length, rates: out.length, first12: out.slice(0, 12), rawFirstRoom: rr[0] ? clip(rr[0], 1800) : undefined };
}

async function oneHotel(h, token, d1, d2) {
  const H = { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" };
  const o = { looking_for: h.key, map: h.lat + "," + h.lng, airport: h.near, find: [] }; let hit = null;
  for (const way of WAYS) {
    const r = await post(HOST + "/v4.1.0/get/hotelavail", H, findBody(way, h, d1, d2));
    const list = r.status === 200 ? listOf(r.json) : null;
    const names = (list || []).map((x) => x.HotelInfo || {});
    const m = names.filter((i) => norm(i.HotelName).includes(norm(h.key)));
    o.find.push({ way, status: r.status, hotels: list ? list.length : undefined, matched: m.map((i) => ({ name: i.HotelName, code: i.HotelCode, context: i.CodeContext, sabreCode: i.SabreHotelCode, chain: i.ChainName, miles: i.Distance })), firstNames: list && !m.length ? names.slice(0, 8).map((i) => i.HotelName) : undefined, said: list ? notes(r.json) : clip(r.json || r.text, 450) });
    if (m.length && !hit) { hit = m[0]; break; }
  }
  if (!hit) { o.result = "NOT FOUND by any of the four ways. The answers above say why."; return o; }
  o.found = { name: hit.HotelName, code: hit.HotelCode, context: hit.CodeContext, sabreCode: hit.SabreHotelCode };
  o.rooms = [];
  const asks = [["/v4.1.0/get/hoteldetails", "one"], ["/v4.1.0/get/hoteldetails", "list"], ["/v5/get/hoteldetails", "one"], ["/v4.0.0/get/hoteldetails", "one"], ["/v3.0.0/get/hoteldetails", "one"]];
  for (const [path, shape] of asks) {
    const r = await post(HOST + path, H, detailsBody(hit.HotelCode, hit.CodeContext || "GLOBAL", d1, d2, shape));
    const got = r.status === 200 ? rooms(r.json) : null;
    o.rooms.push({ path, hotelRef: shape, status: r.status, result: got || clip(r.json || r.text, 500), said: got ? notes(r.json) : undefined });
    if (got) { o.roomsWork = got.rates > 0; o.roomsPath = path; if (!got.rates) o.rawAnswer = clip(r.json, 1500); break; }
  }
  return o;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase(), epr = String(process.env.SABRE_EPR || "").trim(), pw = String(process.env.SABRE_PASSWORD || "");
  const out = { ok: false, build: "SABRE3" };
  if (!pcc || !epr || !pw) { out.next = "A Sabre setting is missing in Vercel."; return res.status(200).json(out); }
  const basic = b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw));
  const t = await post(HOST + "/v2/auth/token", { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 15000);
  const token = t.status === 200 && t.json && t.json.access_token;
  if (!token) { out.signIn = { status: t.status, said: clip((t.json && (t.json.error_description || t.json.error)) || t.text, 300) }; out.next = "The sign-in did not go through. Send Claude this page."; return res.status(200).json(out); }
  out.ok = true; out.signIn = "ACCEPTED";
  const q = req.query || {};
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const d1 = DAY.test(q.in || "") ? q.in : plus(60), d2 = DAY.test(q.out || "") ? q.out : plus(62);
  out.dates = { checkIn: d1, checkOut: d2, guests: 2 };
  const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
  const custom = q.key && num(q.lat) != null && num(q.lng) != null && /^[A-Za-z]{3}$/.test(q.near || "");
  const list = custom ? [{ key: String(q.key).slice(0, 40), lat: num(q.lat), lng: num(q.lng), near: String(q.near).toUpperCase() }]
    : [{ key: "faena", lat: 40.7447, lng: -74.0079, near: "JFK" }, { key: "gritti", lat: 45.4318, lng: 12.3333, near: "VCE" }];
  out.hotels = await Promise.all(list.map((h) => oneHotel(h, token, d1, d2)));
  out.next = "Send Claude this whole page (copy and paste the text if it runs past one screen).";
  return res.status(200).json(out);
}
