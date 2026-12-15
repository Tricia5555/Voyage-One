// api/sabre-test.js — "does our Sabre login work, and what does Sabre send back for hotels?"
//
// SABRE1 (15 Dec 2026). A DIAGNOSTIC ONLY. It signs in to Sabre with the three settings in Vercel
// and asks for hotels near one airport on one pair of dates. It books nothing, holds nothing and
// changes nothing. Delete this file once the real hotel code is live.
//
// Vercel → Settings → Environment Variables (never in this file, never in chat):
//   SABRE_PCC        the agency's pseudo city code
//   SABRE_EPR        the agent sign-in (EPR / Agent ID)
//   SABRE_PASSWORD   the permanent password
//
// GET /api/sabre-test                         → sign-in test, then hotels near JFK ~60 days out
// GET /api/sabre-test?near=VCE&in=2027-05-10&out=2027-05-14
//
// What it prints: which Sabre system accepted the login (live or test), and for each hotel request
// it tried, the HTTP status and either a short summary of the hotels or the start of Sabre's error.
// It NEVER prints the password or the sign-in token.
//
// HONEST LIMITS. The sign-in format is Sabre's documented one (developer.sabre.com, "Get a Token").
// The hotel request is modelled on Sabre's own published sample for Get Hotel Avail; which version
// this PCC is allowed to call is exactly what this file is here to find out, so it tries several
// and reports every answer.

export const config = { maxDuration: 60 };

const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const HOSTS = [
  { name: "live (PROD)", url: "https://api.platform.sabre.com" },
  { name: "test (CERT)", url: "https://api.cert.platform.sabre.com" },
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + " …" : s; };

async function post(url, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 20000);
  try {
    const r = await fetch(url, { method: "POST", headers, body, signal: ctl.signal });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; }
  finally { clearTimeout(tm); }
}

function hotelBody(pcc, near, d1, d2, shape) {
  const stay = { StartDate: d1, EndDate: d2 };
  const rate = { ConvertedRateInfoOnly: false, CurrencyCode: "USD", BestOnly: "2", PrepaidQualifier: "IncludePrepaid",
    Rooms: { Room: [{ Index: 1, Adults: 2, Children: 0 }] }, InfoSource: "100,110,112,113" };
  if (shape === "StayDateTimeRange") rate.StayDateTimeRange = stay; else rate.StayDateRange = stay;
  const rq = { SearchCriteria: { OffSet: 1, SortBy: "TotalRate", SortOrder: "DESC", PageSize: 10, TierLabels: false,
    GeoSearch: { GeoRef: { Radius: 20, UOM: "MI", RefPoint: { Value: near, ValueContext: "CODE", RefPointType: "6" } } },
    RateInfoRef: rate } };
  if (pcc) rq.POS = { Source: { PseudoCityCode: pcc } };
  return JSON.stringify({ GetHotelAvailRQ: rq });
}

function summarise(json) {
  const rs = json && json.GetHotelAvailRS; if (!rs) return null;
  const infos = (rs.HotelAvailInfos && rs.HotelAvailInfos.HotelAvailInfo) || [];
  const errs = rs.ApplicationResults && (rs.ApplicationResults.Error || rs.ApplicationResults.Warning);
  return { hotels: infos.length,
    first: infos.slice(0, 5).map((h) => { const i = h.HotelInfo || {}; const rates = (h.HotelRateInfo && h.HotelRateInfo.RateInfos && h.HotelRateInfo.RateInfos.RateInfo) || [];
      const r0 = rates[0] || {}; return { name: i.HotelName, code: i.HotelCode, chain: i.ChainName, rates: rates.length, sampleRate: r0.AmountAfterTax != null ? r0.AmountAfterTax + " " + (r0.CurrencyCode || "") + " total after tax" : null }; }),
    notes: errs ? clip(errs, 500) : undefined };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase();
  const epr = String(process.env.SABRE_EPR || "").trim();
  const pw = String(process.env.SABRE_PASSWORD || "");
  const out = { ok: false, build: "SABRE1", settings: { SABRE_PCC: pcc ? "set (" + pcc.length + " characters)" : "MISSING", SABRE_EPR: epr ? "set (" + epr.length + " characters)" : "MISSING", SABRE_PASSWORD: pw ? "set (" + pw.length + " characters)" : "MISSING" } };
  if (!pcc || !epr || !pw) { out.next = "Add the missing settings in Vercel, then Redeploy, then open this link again."; return res.status(200).json(out); }

  // 1 · sign in. Sabre's format: base64( base64("V1:EPR:PCC:AA") + ":" + base64(password) ).
  const basic = b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw));
  out.signIn = []; let host = null, token = null;
  for (const h of HOSTS) {
    const r = await post(h.url + "/v2/auth/token", { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 15000);
    const good = r.status === 200 && r.json && r.json.access_token;
    out.signIn.push({ system: h.name, status: r.status, result: good ? "ACCEPTED · token good for " + Math.round((r.json.expires_in || 0) / 3600) + " hours" : clip((r.json && (r.json.error_description || r.json.error || r.json.message)) || r.text, 300) });
    if (good) { host = h; token = r.json.access_token; break; }
  }
  if (!token) { out.next = "The sign-in did not go through on either system (status 0 means Sabre could not be reached at all). Send Claude this whole page; it contains no password."; return res.status(200).json(out); }
  out.ok = true; out.system = host.name;

  // 2 · one hotel question, asked the ways Sabre has published, until one answers.
  const q = req.query || {};
  const near = /^[A-Za-z]{3}$/.test(q.near || "") ? String(q.near).toUpperCase() : "JFK";
  const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const d1 = DAY.test(q.in || "") ? q.in : plus(60), d2 = DAY.test(q.out || "") ? q.out : plus(62);
  out.hotelQuestion = { near, checkIn: d1, checkOut: d2, guests: 2 };
  out.hotelTries = [];
  const tries = [["/v5/get/hotelavail", "StayDateTimeRange"], ["/v5/get/hotelavail", "StayDateRange"], ["/v4.1.0/get/hotelavail", "StayDateTimeRange"], ["/v4.0.0/get/hotelavail", "StayDateTimeRange"], ["/v3.0.0/get/hotelavail", "StayDateRange"], ["/v2.1.0/get/hotelavail", "StayDateRange"]];
  for (const [path, shape] of tries) {
    const r = await post(host.url + path, { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" }, hotelBody(pcc, near, d1, d2, shape), 25000);
    const sum = r.status === 200 ? summarise(r.json) : null;
    out.hotelTries.push({ path, dates: shape, status: r.status, result: sum || clip(r.json || r.text, 700) });
    if (sum && sum.hotels > 0) { out.hotelsWork = true; out.hotelPath = path; out.rawFirstHotel = clip(((r.json.GetHotelAvailRS.HotelAvailInfos || {}).HotelAvailInfo || [])[0], 2500); break; }
  }
  out.next = out.hotelsWork ? "Sign-in works and hotels came back. Send Claude this whole page." : "Sign-in works. No hotel request answered with hotels yet. Send Claude this whole page; the errors above say why.";
  return res.status(200).json(out);
}
