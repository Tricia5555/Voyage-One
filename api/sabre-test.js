// api/sabre-test.js — "can this Sabre login go one step past looking: confirm a rate for booking?"
//
// SABRE7 (15 Dec 2026). A DIAGNOSTIC ONLY. IT BOOKS NOTHING. It does the step that comes just
// before a booking, Sabre's "Hotel Price Check": it takes one live rate and asks Sabre to confirm
// the price and hand back the key a booking would use. No reservation is created, nothing is held,
// no card is involved, and nothing has to be cancelled afterwards.
//
// What it does, in order: sign in → find the hotel by map position → read its rooms and rates
// (the same three calls api/sabre-rates.js makes, proven live today) → pick the lowest REFUNDABLE
// rate → Hotel Price Check on that rate, asked the ways Sabre has published → print what came back:
// whether Sabre confirmed the price, whether it issued a booking key (shown only as "received"),
// how the hotel wants the room guaranteed, which cards it takes, and its cancellation rule.
//
// GET /api/sabre-test                → Faena New York, two nights about 60 days out, 2 guests
// GET /api/sabre-test?key=gritti&lat=45.4318&lng=12.3333&in=2027-05-10&out=2027-05-12
// Vercel settings: SABRE_PCC, SABRE_EPR, SABRE_PASSWORD. Never prints the password or the token.
// Delete this file when booking is built.

export const config = { maxDuration: 60 };

const HOST = "https://api.platform.sabre.com";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const clip = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + " …" : s; };
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };

async function post(path, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 10000);
  try { const r = await fetch(HOST + path, { method: "POST", headers, body, signal: ctl.signal }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {} return { status: r.status, text, json }; }
  catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; }
  finally { clearTimeout(tm); }
}
const rateRef = (d1, d2) => ({ RateSource: "100", CurrencyCode: "USD", ConvertedRateInfoOnly: false, StayDateTimeRange: { StartDate: d1, EndDate: d2 }, Rooms: { Room: [{ Index: 1, Adults: 2 }] } });

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase(), epr = String(process.env.SABRE_EPR || "").trim(), pw = String(process.env.SABRE_PASSWORD || "");
  const out = { ok: false, build: "SABRE7", booksAnything: false };
  if (!pcc || !epr || !pw) { out.next = "A Sabre setting is missing in Vercel."; return res.status(200).json(out); }
  const t = await post("/v2/auth/token", { Authorization: "Basic " + b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw)), "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 12000);
  const token = t.status === 200 && t.json && t.json.access_token;
  if (!token) { out.signIn = { status: t.status, said: clip((t.json && (t.json.error_description || t.json.error)) || t.text, 300) }; return res.status(200).json(out); }
  const H = { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" };
  const q = req.query || {}; const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const d1 = DAY.test(q.in || "") ? q.in : plus(60), d2 = DAY.test(q.out || "") ? q.out : plus(62);
  const custom = q.key && num(q.lat) != null && num(q.lng) != null;
  const h = custom ? { key: String(q.key).slice(0, 40), lat: num(q.lat), lng: num(q.lng) } : { key: "faena", lat: 40.7447, lng: -74.0079 };
  out.signIn = "ACCEPTED"; out.asked = { hotel: h.key, checkIn: d1, checkOut: d2, guests: 2 };

  // 1 · find the hotel
  const sc = { OffSet: 1, SortBy: "TotalRate", PageSize: 20, RateDetailsInd: false, GeoSearch: { GeoRef: { Radius: 1, UOM: "MI", GeoCode: { Latitude: h.lat, Longitude: h.lng } } }, RateInfoRef: Object.assign(rateRef(d1, d2), { BestOnly: "1", PrepaidQualifier: "IncludePrepaid" }) };
  const a = await post("/v4.1.0/get/hotelavail", H, JSON.stringify({ GetHotelAvailRQ: { SearchCriteria: sc } }));
  const list = ((a.json && a.json.GetHotelAvailRS && a.json.GetHotelAvailRS.HotelAvailInfos) || {}).HotelAvailInfo || [];
  const hit = list.map((x) => x.HotelInfo || {}).find((i) => norm(i.HotelName).includes(norm(h.key)));
  if (!hit) { out.step1_find = { status: a.status, said: clip(a.json || a.text, 400) }; out.next = "The hotel was not found. Send Claude this page."; return res.status(200).json(out); }
  out.step1_find = { found: hit.HotelName, code: hit.HotelCode };

  // 2 · its rooms and rates; choose the lowest refundable rate
  const d = await post("/v5/get/hoteldetails", H, JSON.stringify({ GetHotelDetailsRQ: { SearchCriteria: { HotelRefs: { HotelRef: { HotelCode: String(hit.HotelCode), CodeContext: hit.CodeContext || "GLOBAL" } }, RateInfoRef: rateRef(d1, d2) } } }), 15000);
  const rooms = arr((((d.json || {}).GetHotelDetailsRS || {}).HotelDetailsInfo || {}).HotelRateInfo && d.json.GetHotelDetailsRS.HotelDetailsInfo.HotelRateInfo.Rooms && d.json.GetHotelDetailsRS.HotelDetailsInfo.HotelRateInfo.Rooms.Room);
  const cands = [];
  for (const r of rooms) for (const p of arr(r.RatePlans && r.RatePlans.RatePlan)) { const c = p.ConvertedRateInfo || p.RateInfo || {}; const cp = arr((c.CancelPenalties || (p.RateInfo || {}).CancelPenalties || {}).CancelPenalty)[0];
    if (p.RateKey && num(c.AmountAfterTax) != null) cands.push({ room: arr(r.RoomDescription && r.RoomDescription.Text).join(" ").slice(0, 80), plan: p.RatePlanName, total: num(c.AmountAfterTax), currency: c.CurrencyCode, refundable: cp ? cp.Refundable : null, key: p.RateKey }); }
  cands.sort((x, y) => x.total - y.total);
  const pick = cands.find((x) => x.refundable === true) || cands[0];
  if (!pick) { out.step2_rates = { status: d.status, said: clip(d.json || d.text, 400) }; out.next = "No rate came back for these dates. Try other dates with ?in=&out=."; return res.status(200).json(out); }
  out.step2_rates = { ratesFound: cands.length, chosen: { room: pick.room, plan: pick.plan, total: pick.total + " " + pick.currency, refundable: pick.refundable } };

  // 3 · Hotel Price Check: confirm that rate. This creates nothing.
  out.step3_priceCheck = [];
  const tries = [["/v5/hotel/pricecheck", null], ["/v5/hotel/pricecheck", "5.0.0"], ["/v4.1.0/hotel/pricecheck", null], ["/v4.0.0/hotel/pricecheck", "4.0.0"], ["/v4.0.0/hotel/pricecheck", null]];
  for (const [path, version] of tries) {
    const rq = { RateInfoRef: { RateKey: pick.key } }; if (version) rq.version = version;
    const r = await post(path, H, JSON.stringify({ HotelPriceCheckRQ: rq }), 15000);
    const info = r.json && r.json.HotelPriceCheckRS && r.json.HotelPriceCheckRS.PriceCheckInfo;
    if (r.status === 200 && info) {
      const plan = arr(arr(info.HotelRateInfo && info.HotelRateInfo.Rooms && info.HotelRateInfo.Rooms.Room)[0] && arr(info.HotelRateInfo.Rooms.Room)[0].RatePlans && arr(info.HotelRateInfo.Rooms.Room)[0].RatePlans.RatePlan)[0] || {};
      const ri = plan.RateInfo || {}, g = ri.Guarantee || {};
      out.step3_priceCheck.push({ path, version: version || "none in body", status: 200, CONFIRMED: true,
        bookingKey: info.BookingKey ? "received (" + String(info.BookingKey).length + " characters; not shown)" : "NOT RETURNED",
        priceChanged: info.PriceChange, priceDifference: info.PriceDifference, currency: info.CurrencyCode,
        total: ri.AmountAfterTax ? ri.AmountAfterTax + " " + (ri.CurrencyCode || "") : null,
        guaranteeType: g.GuaranteeType || null,
        guaranteesAccepted: arr(g.GuaranteesAccepted && g.GuaranteesAccepted.GuaranteeAccepted).map((x) => (x.GuaranteeTypeDescription || x.GuaranteeTypeCode) + (x.PaymentCards ? ": " + arr(x.PaymentCards.PaymentCard).map((c) => c.CardCode).join(",") : "")),
        cancel: clip(ri.CancelPenalties, 400), commission: clip(arr(info.HotelRateInfo && info.HotelRateInfo.RateInfos && info.HotelRateInfo.RateInfos.RateInfo)[0] && arr(info.HotelRateInfo.RateInfos.RateInfo)[0].Commission, 200),
        topLevelFields: Object.keys(info) });
      out.ok = true; out.priceCheckWorks = true; out.priceCheckPath = path; break;
    }
    out.step3_priceCheck.push({ path, version: version || "none in body", status: r.status, said: clip(r.json || r.text, 600) });
  }
  out.next = out.priceCheckWorks ? "Sabre confirmed the rate and issued a booking key. Nothing was booked. Send Claude this page." : "Sabre did not confirm the rate. The answers above say why. Send Claude this page.";
  return res.status(200).json(out);
}
