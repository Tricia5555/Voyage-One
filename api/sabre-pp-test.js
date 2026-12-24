// api/sabre-pp-test.js — SABRE19 (24 Dec 2026). A ONE-PURPOSE TEST PAGE. It reads only: nothing here books, holds or changes anything.
//
// The question it answers: does Sabre give Tricia's sign-in the Four Seasons PREFERRED PARTNER rate, and how must it be asked for?
// On 24 Dec the ordinary request for Four Seasons New York Downtown (Sabre code 100160094) came back with five rate plans —
// Celebrate The Season, Adv Purchase Up To 20pct Off, Room Rate, Bed And Breakfast, Experience More Spend Credit — and no
// Preferred Partner rate. Four Seasons' own programme rules say a booking needs "a Preferred Partner Rate code AND your Four
// Seasons Advisor ID"; our October notes record the code as PP6. This page asks Sabre for the same hotel four ways and prints,
// for each, exactly what Sabre said: (A) as the site asks today; (B) naming the code as a rate plan code; (C) the same, exact
// match only; (D) naming it as a promotion code. The field names in B–D are from Sabre's hotel schema as best understood; they
// have NOT been proven on this account, which is the point of the test. If Sabre rejects one, its own message is printed.
//
// Open:  /api/sabre-pp-test                      (Four Seasons New York Downtown, 10–13 March 2027, code PP6)
//        /api/sabre-pp-test?rate=XXX             (to try another code Coastline or Four Seasons gives)
//        /api/sabre-pp-test?code=<Sabre hotel code>&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD
// Delete this file once the answer is known.
export const config = { maxDuration: 60 };
const HOST = "https://api.platform.sabre.com";
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
async function post(path, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 12000);
  try { const r = await fetch(HOST + path, { method: "POST", headers, body, signal: ctl.signal }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {} return { status: r.status, text, json }; }
  catch (e) { return { status: 0, text: String((e && e.message) || e), json: null }; } finally { clearTimeout(tm); }
}
async function token() {
  const pcc = String(process.env.SABRE_PCC || "").trim().toUpperCase(), epr = String(process.env.SABRE_EPR || "").trim(), pw = String(process.env.SABRE_PASSWORD || "");
  if (!pcc || !epr || !pw) return null;
  const r = await post("/v2/auth/token", { Authorization: "Basic " + b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw)), "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 12000);
  return r.status === 200 && r.json && r.json.access_token ? r.json.access_token : null;
}
// Every message Sabre attached to its answer, in its own words.
function said(j) {
  const out = []; const walk = (o, d) => { if (!o || typeof o !== "object" || d > 6) return; for (const k of Object.keys(o)) { const v = o[k];
    if (/^(Error|Warning|Errors|Warnings|SystemSpecificResults|Message)$/i.test(k)) out.push(k + ": " + JSON.stringify(v).slice(0, 400)); else walk(v, d + 1); } };
  walk(j && (j.GetHotelDetailsRS ? j.GetHotelDetailsRS.ApplicationResults : j), 0); return out;
}
export default async function handler(req, res) {
  res.setHeader("Content-Type", "text/plain; charset=utf-8"); res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const code = /^\d{1,12}$/.test(q.code || "") ? String(q.code) : "100160094";
  const d1 = /^\d{4}-\d{2}-\d{2}$/.test(q.checkIn || "") ? q.checkIn : "2027-03-10", d2 = /^\d{4}-\d{2}-\d{2}$/.test(q.checkOut || "") ? q.checkOut : "2027-03-13";
  const rate = /^[A-Za-z0-9]{2,10}$/.test(q.rate || "") ? String(q.rate).toUpperCase() : "PP6";
  const L = ["SABRE19 · Preferred Partner rate test · reads only", "Hotel code " + code + " · " + d1 + " to " + d2 + " · 2 guests · rate code tried: " + rate, ""];
  const tk = await token(); if (!tk) { L.push("Sabre did not accept the sign-in, or a Sabre setting is missing in Vercel. Nothing was asked."); return res.status(200).send(L.join("\n")); }
  const base = () => ({ RateSource: "100", CurrencyCode: "USD", ConvertedRateInfoOnly: false, StayDateTimeRange: { StartDate: d1, EndDate: d2 }, Rooms: { Room: [{ Index: 1, Adults: 2 }] } });
  const tries = [
    ["A · as the site asks today (no code)", base()],
    ["B · rate plan code " + rate, { ...base(), RatePlanCandidates: { RatePlanCandidate: [{ RatePlanCode: rate }] } }],
    ["C · rate plan code " + rate + ", exact match only", { ...base(), RatePlanCandidates: { ExactMatchOnly: true, RatePlanCandidate: [{ RatePlanCode: rate }] } }],
    ["D · promotion code " + rate, { ...base(), RatePlanCandidates: { RatePlanCandidate: [{ PromotionCode: rate }] } }],
  ];
  let keysShown = false;
  for (const [label, ref] of tries) {
    const r = await post("/v5/get/hoteldetails", { Authorization: "Bearer " + tk, "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify({ GetHotelDetailsRQ: { SearchCriteria: { HotelRefs: { HotelRef: { HotelCode: code, CodeContext: "GLOBAL" } }, RateInfoRef: ref } } }), 13000);
    L.push("== " + label); L.push("Sabre answered: " + (r.status || "no answer (" + r.text.slice(0, 80) + ")"));
    const d = r.json && r.json.GetHotelDetailsRS && r.json.GetHotelDetailsRS.HotelDetailsInfo;
    const rooms = arr(d && d.HotelRateInfo && d.HotelRateInfo.Rooms && d.HotelRateInfo.Rooms.Room);
    const plans = new Map(); let first = null;
    for (const rm of rooms) for (const p of arr(rm.RatePlans && rm.RatePlans.RatePlan)) { if (!first) first = p; const k = [p.RatePlanName || "(no name)", "code " + (p.RatePlanCode || "-"), p.RatePlanType != null ? "type " + p.RatePlanType : "", p.RateSource != null ? "source " + p.RateSource : ""].filter(Boolean).join(" · "); plans.set(k, (plans.get(k) || 0) + 1); }
    for (const m of said(r.json)) L.push("  Sabre said · " + m);
    if (r.status !== 200 && !said(r.json).length) L.push("  Sabre said · " + r.text.slice(0, 500));
    if (d && d.HotelInfo && d.HotelInfo.HotelName) L.push("Hotel: " + d.HotelInfo.HotelName);
    L.push("Rooms returned: " + rooms.length + " · different rate plans: " + plans.size);
    for (const [k, n] of plans) L.push("  - " + k + "  (on " + n + " room" + (n > 1 ? "s" : "") + ")");
    if (first && !keysShown) { keysShown = true; L.push("  (fields Sabre sends with each rate plan: " + Object.keys(first).join(", ") + ")"); }
    L.push("");
  }
  L.push("What to look for: a plan in B, C or D that is not in A, or one with Preferred or PP in its name. Send Claude a photo of this whole page.");
  return res.status(200).send(L.join("\n"));
}
