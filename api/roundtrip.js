// api/roundtrip.js — "what do these two flights cost as ONE round-trip ticket?"
//
// M1137 (2 Dec 2026). Tricia: "One thing we have never handled up front is if the client wants a
// round trip ticket ... it is most of the time a bit cheaper to do a round trip." The trip builder
// prices every flight as a one-way (api/flights.js). This endpoint takes the outbound and the flight
// home the client has ALREADY chosen and asks Duffel for them together, as one request with two
// slices — which is how an airline prices a round trip (and an open jaw: out to one city, home
// from another).
//
// GET /api/roundtrip?from=EWR&to=ZRH&out=2027-06-15&outNo=LX0019&outDep=21:45
//                   &backFrom=ZRH&backTo=JFK&back=2027-06-21&backNo=LX0014&backDep=13:05&cabin=business
//
// Answers { ok:true, match, alt, found }:
//   match — the cheapest offer that is EXACTLY those two flights (same flight number and departure
//           time on the first leg of each direction, same number of stops), or null when the two are
//           not sold together (different airlines, usually).
//   alt   — the cheapest offer that keeps the SAME OUTBOUND and returns on any flight; only sent when
//           it is cheaper than match (or there is no match). Information, not a recommendation.
//   found — how many round-trip offers came back at all.
// Prices are per adult, like api/flights.js. Nothing here books or holds anything.
//
// HONEST LIMITS. Duffel does not sell Delta or United. A fare can change between this answer and the
// airline's own checkout. The match is made on the first flight of each direction; a connection is
// matched on its first leg and its number of stops.

const AIRPORT = /^[A-Z]{3}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const up = (v) => String(v || "").trim().toUpperCase();
const normNo = (v) => { const m = /^([A-Z0-9]{2})\s*0*(\d+)[A-Z]?$/.exec(up(v)); return m ? m[1] + m[2] : up(v); };
const timeOf = (iso) => { const m = /T(\d{2}:\d{2})/.exec(iso || ""); return m ? m[1] : ""; };
const normTime = (v) => { const s = String(v || "").trim(); let m = /^(\d{1,2}):(\d{2})$/.exec(s); if (m) return m[1].padStart(2, "0") + ":" + m[2];
  m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(s); if (!m) return ""; let h = parseInt(m[1], 10) % 12; if (/p/i.test(m[3])) h += 12; return String(h).padStart(2, "0") + ":" + m[2]; };

function sliceInfo(sl) {
  const segs = (sl && sl.segments) || []; const a = segs[0] || {}, z = segs[segs.length - 1] || {};
  const mk = a.marketing_carrier || {};
  return { flightNo: `${mk.iata_code || ""}${a.marketing_carrier_flight_number || ""}`, airline: mk.name || "", depart: timeOf(a.departing_at), arrive: timeOf(z.arriving_at),
    depAirport: (a.origin && a.origin.iata_code) || "", arrAirport: (z.destination && z.destination.iata_code) || "", stops: Math.max(0, segs.length - 1) };
}

export default async function handler(req, res) {
  const token = process.env.DUFFEL_TOKEN;
  if (!token) return res.status(200).json({ ok: false, reason: "no-token" });
  const q = req.query || {};
  const from = up(q.from), to = up(q.to), backFrom = up(q.backFrom || q.to), backTo = up(q.backTo || q.from);
  const out = String(q.out || "").trim(), back = String(q.back || "").trim();
  const cabin = ["economy", "premium_economy", "business", "first"].includes(String(q.cabin || "").toLowerCase()) ? String(q.cabin).toLowerCase() : "economy";
  if (![from, to, backFrom, backTo].every((c) => AIRPORT.test(c))) return res.status(200).json({ ok: false, reason: "need-airports" });
  if (!DAY.test(out) || !DAY.test(back) || back < out) return res.status(200).json({ ok: false, reason: "need-dates" });
  const outNo = normNo(q.outNo), backNo = normNo(q.backNo), outDep = normTime(q.outDep), backDep = normTime(q.backDep);
  const outStops = q.outStops != null && q.outStops !== "" ? Number(q.outStops) : null, backStops = q.backStops != null && q.backStops !== "" ? Number(q.backStops) : null;
  if (!outNo || !backNo) return res.status(200).json({ ok: false, reason: "need-flights" });

  try {
    const r = await fetch("https://api.duffel.com/air/offer_requests?return_offers=true&supplier_timeout=20000", {
      method: "POST",
      headers: { "Accept": "application/json", "Content-Type": "application/json", "Duffel-Version": "v2", "Authorization": `Bearer ${token}` },
      body: JSON.stringify({ data: { slices: [{ origin: from, destination: to, departure_date: out }, { origin: backFrom, destination: backTo, departure_date: back }], passengers: [{ type: "adult" }], cabin_class: cabin } }),
    });
    if (!r.ok) { const detail = await r.text(); return res.status(200).json({ ok: false, reason: "duffel-error", status: r.status, detail: detail.slice(0, 300) }); }
    const data = await r.json();
    const offers = ((data.data && data.data.offers) || []).filter((o) => o && Array.isArray(o.slices) && o.slices.length === 2 && o.total_amount);
    const same = (info, no, dep, stops) => normNo(info.flightNo) === no && (!dep || info.depart === dep) && (stops == null || !Number.isFinite(stops) || info.stops === stops);
    const shape = (o) => { const a = sliceInfo(o.slices[0]), b = sliceInfo(o.slices[1]); return { price: Math.round(parseFloat(o.total_amount)), currency: o.total_currency || "USD", soldBy: (o.owner && o.owner.name) || null, out: a, back: b, offerId: o.id }; };
    let match = null, alt = null;
    for (const o of offers) {
      const a = sliceInfo(o.slices[0]); if (!same(a, outNo, outDep, outStops)) continue;
      const s = shape(o);
      if (same(s.back, backNo, backDep, backStops)) { if (!match || s.price < match.price) match = s; }
      else if (!alt || s.price < alt.price) alt = s;
    }
    if (alt && match && alt.price >= match.price) alt = null;
    res.setHeader("Cache-Control", "s-maxage=600");
    return res.status(200).json({ ok: true, cabin, from, to, backFrom, backTo, out, back, found: offers.length, match, alt });
  } catch (e) {
    return res.status(200).json({ ok: false, reason: "fetch-failed", detail: String(e).slice(0, 200) });
  }
}
