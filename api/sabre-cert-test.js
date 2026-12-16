// SABRE18 (16 Dec 2026, Tricia): does our Sabre sign-in work on Sabre's TEST system?
//
// Sabre runs two systems: the live one (api.platform.sabre.com), which the site already uses for
// rooms and rates, and a test one (api.cert.platform.sabre.com) where a reservation is not real and
// Sabre's own test card numbers can be used. If our sign-in works there, the whole book-and-cancel
// flow can be built and proven before a real card or a real hotel is involved.
//
// This page only signs in to the TEST system and asks it for hotels near Times Square. It books
// nothing, reads nothing from the live system, and prints no sign-in details.
//
//   Open:  /api/sabre-cert-test
//
// Needs the same three Vercel settings the live connection uses: SABRE_PCC, SABRE_EPR, SABRE_PASSWORD.
export const config = { maxDuration: 30 };

const CERT = "https://api.cert.platform.sabre.com";
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const esc = (s) => String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const clip = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + " …" : s || ""; };

async function post(path, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 12000);
  try {
    const r = await fetch(CERT + path, { method: "POST", headers, body, signal: ctl.signal });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
    return { status: r.status, text, json };
  } catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; }
  finally { clearTimeout(tm); }
}

export default async function handler(req, res) {
  const steps = []; let verdict = "";
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase(), epr = String(process.env.SABRE_EPR || "").trim(), pw = String(process.env.SABRE_PASSWORD || "");
  if (!pcc || !epr || !pw) { verdict = "The Sabre settings are missing in Vercel."; }
  else {
    const basic = b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw));
    const t = await post("/v2/auth/token", { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials");
    const tk = t.status === 200 && t.json && t.json.access_token;
    // Sabre's refusal text names no password; it is safe to show. The token itself is never printed.
    steps.push(["1. Sign in to Sabre's TEST system", tk ? "Signed in." : "Refused. Sabre answered " + t.status + ": " + clip(t.json ? { error: t.json.error, error_description: t.json.error_description } : t.text, 300)]);
    if (!tk) verdict = "Our sign-in does NOT work on Sabre's test system as it stands. That is common: the test system often has its own password, or has to be switched on for an agency. It is a question for Coastline or Sabre, and nothing is wrong with the live connection.";
    else {
      const d = new Date(Date.now() + 60 * 86400000), d1 = d.toISOString().slice(0, 10), d2 = new Date(d.getTime() + 2 * 86400000).toISOString().slice(0, 10);
      const body = { GetHotelAvailRQ: { SearchCriteria: { OffSet: 1, SortBy: "TotalRate", PageSize: 20, RateDetailsInd: false, GeoSearch: { GeoRef: { Radius: 1, UOM: "MI", GeoCode: { Latitude: 40.758, Longitude: -73.9855 } } }, RateInfoRef: { RateSource: "100", CurrencyCode: "USD", ConvertedRateInfoOnly: false, StayDateTimeRange: { StartDate: d1, EndDate: d2 }, Rooms: { Room: [{ Index: 1, Adults: 2 }] }, BestOnly: "1", PrepaidQualifier: "IncludePrepaid" } } } };
      const r = await post("/v4.1.0/get/hotelavail", { Authorization: "Bearer " + tk, "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify(body), 15000);
      const rs = r.status === 200 && r.json && r.json.GetHotelAvailRS; const list = (rs && rs.HotelAvailInfos && rs.HotelAvailInfos.HotelAvailInfo) || [];
      steps.push(["2. Ask the TEST system for hotels near Times Square, " + d1 + " to " + d2, list.length ? list.length + " hotels came back, for example: " + list.slice(0, 4).map((h) => (h.HotelInfo || {}).HotelName).join("; ") : "No hotels. Sabre answered " + r.status + ": " + clip(r.json || r.text, 400)]);
      verdict = list.length ? "Our sign-in works on Sabre's test system and it answers hotel searches. A test reservation with Sabre's own test card can be built and tried there, with no real card and no real booking." : "We can sign in to Sabre's test system, but it did not return hotels. The answer above says why.";
    }
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store");
  res.status(200).send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sabre test system</title>
<body style="font-family:-apple-system,system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 18px;color:#221d19;line-height:1.5">
<h1 style="font-size:24px">Sabre's test system (SABRE18)</h1>
<p style="font-size:17px;font-weight:600">${esc(verdict)}</p>
${steps.map((s) => `<div style="border-top:1px solid #ddd;padding:12px 0"><div style="font-weight:700">${esc(s[0])}</div><div style="font-size:15px;word-break:break-word">${esc(s[1])}</div></div>`).join("")}
<p style="font-size:13px;color:#777">Nothing was booked. The live system was not touched.</p></body>`);
}
