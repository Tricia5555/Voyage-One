// Voyage One — "is there a nonstop?" from published airline schedules (FlightAware AeroAPI).
//
// Why schedules and not fares: Duffel cannot see Delta, and from Atlanta nearly every Caribbean
// nonstop IS Delta — so the ideas screen said "0 of 16 have a nonstop" to the whole Caribbean.
// Amadeus's self-service API, the obvious fare source, was decommissioned on 17 July 2026. The
// question the ideas screen asks is a schedule question — who flies it, what time — and the
// airlines' published schedules answer it for every carrier. Fares come from Duffel today and
// Sabre when it arrives. Added 29 Oct 2026 (M1017). M1018: the live answer carried no carrier
// field, only "DL1944" — so the airline is read from the flight number when the field is missing.
//
// Runs on Vercel with AEROAPI_KEY (never in the browser).
//
// Query params:
//   from, to   IATA codes, or "City (CODE)" — the app sends codes from its own airport table
//   date       YYYY-MM-DD (local departure day)
//
// Answer: { ok, from, to, date, nonstop: true|false, count, flights: [{ airline, code, flightNo,
//           depart, arrive, minutes, aircraft }], source: "FlightAware" }
//   flights is the nonstop list for that day, earliest departure first, one row per operated
//   flight (codeshares collapse onto the airline actually flying).
//
// M1136 (2 Dec 2026) — three faults found by loading the live answer for JFK to Zurich:
//   1. TIMES WERE UTC, SHOWN AS LOCAL. SWISS LX15 leaves JFK at 8:30 pm and came back as "00:30".
//      FlightAware's schedule times are UTC. Each airport's time zone is now read from FlightAware
//      (/airports/CODE, remembered) and every time is given in the airport's own clock, with
//      dayOffset when the flight lands on a later day. If a zone cannot be read the times are left
//      out (timesLocal: false) — never a wrong time.
//   2. THE DAY WAS THE UTC DAY. An evening departure from America is already "tomorrow" in UTC, so
//      it was listed under the wrong date. The day asked for is now the LOCAL day at the origin.
//   3. NEW YORK IS THREE AIRPORTS. The app knows New York as "NYC"; schedules are per airport. A
//      city code is now asked airport by airport and the answers merged; each flight says which
//      airport it uses (from, to).

const HOST = "https://aeroapi.flightaware.com/aeroapi";
const AIRLINES = {
  DL: "Delta", AA: "American Airlines", UA: "United", B6: "JetBlue", WN: "Southwest", AS: "Alaska Airlines",
  NK: "Spirit", F9: "Frontier", HA: "Hawaiian Airlines", AC: "Air Canada", WS: "WestJet", BA: "British Airways",
  VS: "Virgin Atlantic", LH: "Lufthansa", AF: "Air France", KL: "KLM", IB: "Iberia", LX: "Swiss", OS: "Austrian",
  EK: "Emirates", QR: "Qatar Airways", EY: "Etihad", TK: "Turkish Airlines", SQ: "Singapore Airlines", CX: "Cathay Pacific",
  JL: "Japan Airlines", NH: "ANA", QF: "Qantas", NZ: "Air New Zealand", AZ: "ITA Airways", TP: "TAP Air Portugal", EI: "Aer Lingus",
  AM: "Aeromexico", LA: "LATAM", CM: "Copa", AV: "Avianca", BW: "Caribbean Airlines", KX: "Cayman Airways", UP: "Bahamasair",
  JY: "interCaribbean", "3M": "Silver Airways", FI: "Icelandair", SK: "SAS", AY: "Finnair", ET: "Ethiopian", KQ: "Kenya Airways",
  SA: "South African", MS: "EgyptAir", RJ: "Royal Jordanian", SV: "Saudia", GF: "Gulf Air", WY: "Oman Air", MH: "Malaysia Airlines",
  TG: "Thai Airways", GA: "Garuda", VN: "Vietnam Airlines", PR: "Philippine Airlines", KE: "Korean Air", OZ: "Asiana", CI: "China Airlines",
  BR: "EVA Air", CA: "Air China", MU: "China Eastern", CZ: "China Southern", AI: "Air India", UL: "SriLankan", FJ: "Fiji Airways", TN: "Air Tahiti Nui",
};

function codeOf(s) {
  const t = String(s || "").trim();
  const m = /\(([A-Z]{3})\)\s*$/.exec(t);
  if (m) return m[1];
  return /^[A-Za-z]{3}$/.test(t) ? t.toUpperCase() : null;
}
// City codes that stand for several airports. Anything not here is asked as the airport it is.
const METRO = {
  NYC: ["JFK", "EWR", "LGA"], LON: ["LHR", "LGW", "LCY"], PAR: ["CDG", "ORY"], TYO: ["HND", "NRT"], MIL: ["MXP", "LIN"],
  WAS: ["IAD", "DCA"], CHI: ["ORD", "MDW"], ROM: ["FCO", "CIA"], SAO: ["GRU", "CGH"], BUE: ["EZE", "AEP"], OSA: ["KIX", "ITM"], SEL: ["ICN", "GMP"],
};
const airportsOf = (code) => METRO[code] || [code];
const shiftDay = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// An airport's time zone, from FlightAware, remembered while this function stays warm.
const TZ = new Map();
async function zoneOf(code, key) {
  if (TZ.has(code)) return TZ.get(code);
  try {
    const r = await fetch(`${HOST}/airports/${code}`, { headers: { "x-apikey": key, "Accept": "application/json" } });
    if (r.ok) {
      const j = await r.json(); const z = j && (j.timezone || j.tz);
      if (z) { try { new Intl.DateTimeFormat("en-US", { timeZone: z }); TZ.set(code, z); return z; } catch (e) { /* not a zone Node knows */ } }
    }
  } catch (e) { /* fall through */ }
  return null;
}
// "2027-06-16T00:30:00Z" in America/New_York → { day: "2027-06-15", time: "20:30" }
function localOf(iso, zone) {
  const d = new Date(iso); if (isNaN(d) || !zone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
    const g = (t) => (parts.find((x) => x.type === t) || {}).value;
    return { day: `${g("year")}-${g("month")}-${g("day")}`, time: `${g("hour")}:${g("minute")}` };
  } catch (e) { return null; }
}
const utcTime = (iso) => { const m = /T(\d{2}:\d{2})/.exec(iso || ""); return m ? m[1] : null; };
const dayGap = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000);

// One airport pair. Three UTC days around the day asked for, so the local day is covered whatever
// the zone; codeshares left out at the source so the pages are not spent on them.
async function pairFlights(o, d, date, key, zo, zd) {
  const base = `${HOST}/schedules/${shiftDay(date, -1)}/${shiftDay(date, 2)}?origin=${o}&destination=${d}&max_pages=5`;
  const hdr = { headers: { "x-apikey": key, "Accept": "application/json" } };
  let r = await fetch(base + "&include_codeshares=false", hdr);
  if (!r.ok && r.status === 400) r = await fetch(base, hdr);            // if the filter is refused, ask without it
  if (!r.ok) { const detail = await r.text(); return { error: { status: r.status, detail: detail.slice(0, 300) } }; }
  const j = await r.json();
  const rows = [];
  for (const f of (j.scheduled || [])) {
    if (f.actual_ident) continue;                       // a codeshare: the operating flight is listed on its own
    const out = f.scheduled_out || "", inn = f.scheduled_in || "";
    const lo = localOf(out, zo), li = localOf(inn, zd);
    if (zo) { if (!lo || lo.day !== date) continue; }   // the LOCAL day at the origin
    else if (out.slice(0, 10) !== date) continue;        // zone unknown: the old behaviour, the UTC day
    const flightNo = f.ident_iata || f.ident || `${f.operator_iata || ""}${f.flight_number || ""}`;
    const fromNo = (/^([A-Z0-9]{2})\d/.exec(String(flightNo).toUpperCase()) || [])[1] || "";
    const code = (f.operator_iata || fromNo || f.operator || "").toUpperCase();
    const mins = (out && inn) ? Math.round((new Date(inn) - new Date(out)) / 60000) : null;
    rows.push({
      key: `${flightNo}|${out}`,
      airline: AIRLINES[code] || code, code, flightNo, from: o, to: d,
      depart: lo ? lo.time : null, arrive: li ? li.time : null,
      dayOffset: lo && li ? dayGap(lo.day, li.day) : null,
      minutes: Number.isFinite(mins) && mins > 0 ? mins : null,
      aircraft: f.aircraft_type || null,
      sortAt: out,
    });
  }
  return { rows, partial: !!(j.links && j.links.next) };
}

export default async function handler(req, res) {
  const key = process.env.AEROAPI_KEY;
  const from = codeOf(req.query.from), to = codeOf(req.query.to);
  const date = String(req.query.date || "").trim();

  if (!key) return res.status(200).json({ ok: false, reason: "no-token" });
  if (!from || !to) return res.status(200).json({ ok: false, reason: "need-codes", from: req.query.from, to: req.query.to });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(200).json({ ok: false, reason: "need-date" });

  try {
    const origins = airportsOf(from), dests = airportsOf(to);
    const zones = {};
    await Promise.all([...new Set(origins.concat(dests))].map(async (c) => { zones[c] = await zoneOf(c, key); }));
    const pairs = []; for (const o of origins) for (const d of dests) pairs.push([o, d]);
    const got = await Promise.all(pairs.map(([o, d]) => pairFlights(o, d, date, key, zones[o], zones[d]).catch((e) => ({ error: { status: 0, detail: String(e).slice(0, 200) } }))));
    const good = got.filter((g) => g && g.rows);
    if (!good.length) { const e = (got.find((g) => g && g.error) || {}).error || {}; return res.status(200).json({ ok: false, reason: "aeroapi-error", status: e.status, detail: e.detail }); }
    const seen = new Map();
    for (const g of good) for (const f of g.rows) if (!seen.has(f.key)) seen.set(f.key, f);
    const flights = Array.from(seen.values()).sort((a, b) => String(a.sortAt).localeCompare(String(b.sortAt))).map(({ key: _k, sortAt: _s, ...f }) => f);
    const timesLocal = flights.every((f) => f.depart && f.arrive);
    res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=86400");
    return res.status(200).json({ ok: true, from, to, date, nonstop: flights.length > 0, count: flights.length, flights, timesLocal,
      airports: { from: origins, to: dests }, zones, partial: good.some((g) => g.partial), source: "FlightAware" });
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "fetch-failed", detail: String(e).slice(0, 200) });
  }
}
