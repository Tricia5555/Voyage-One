// api/sabre-book.js — SABRE20 (29 Dec 2026). THE BOOKING STEP. This file makes REAL hotel reservations through Sabre.
//
// Tricia, 29 Dec 2026: "let's use Sabre and create a booking". The way two other Coastline sites do it: the client types the card on
// our checkout page (/book.html), it comes to this file, this file puts it in Sabre's booking request, and Sabre gives it to the hotel.
// No other company is involved.
//
// THE CARD. It is in this file's memory for the second the booking takes and nowhere else. It is never written to a database, a log,
// a cache, an e-mail or an error message; anything this file sends back has long runs of digits masked. Only the last four are returned.
// Because the number does pass through this server, card-industry (PCI) rules apply to Voyage One. That is Tricia's decision, made knowingly.
//
// WHAT IS PROVEN AND WHAT IS NOT (as of today):
//   proven on her account, 15 Dec:  the sign-in; /v5/hotel/pricecheck returns a booking key for a rate.
//   NOT yet run on her account:     createBooking, getBooking, cancelBooking. Their request shapes are from Sabre's "Create Booking –
//                                   Examples" page she pasted on 18 Dec, and from Sabre's Booking Management documentation. The first
//                                   real reservation is the test. Every Sabre refusal is passed back in Sabre's own words so it can be fixed.
//   paymentPolicy (DEPOSIT or GUARANTEE) is read from what the price check says the hotel wants; that mapping is unproven too.
//
// SWITCHES (Vercel, Production). Booking is OFF until both are set.
//   BOOKING_CODE     a code of Tricia's choosing (8+ characters). While set, only someone who types it on the checkout page can reserve.
//                    Set it to the single word  open  when the site is ready for clients.
//   AGENCY_ADDRESS   Sabre requires the agency's address on a hotel booking. One line, parts separated by |
//                    name|street|city|state|postal code|country       e.g.  Voyage One LLC|1 Main Street|Anytown|AL|35000|US
//                    Kept here, not in this public file.
//   SABRE_PCC, SABRE_EPR, SABRE_PASSWORD   as already set.
//
// POST /api/sabre-book   body { do: "status" | "check" | "book" | "get" | "cancel", … }
// Not built yet: the confirmation e-mail, the record in the client book, the Four Seasons advisor number on the booking.
import crypto from "node:crypto";
export const config = { maxDuration: 60 };
const HOST = "https://api.platform.sabre.com";
const env = (n) => String(process.env[n] || "").trim();
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const clip = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? Math.round(n * 100) / 100 : null; };
const mask = (s) => String(s == null ? "" : s).replace(/\d[\d -]{11,}\d/g, (m) => (m.replace(/\D/g, "").length >= 13 ? "[number hidden]" : m));

async function post(path, headers, body, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms || 15000);
  try { const r = await fetch(HOST + path, { method: "POST", headers, body, signal: ctl.signal }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) {} return { status: r.status, text, json }; }
  catch (e) { return { status: 0, text: String((e && e.name) || "error"), json: null }; } finally { clearTimeout(tm); }
}
let TOKEN = null;
async function token() {
  if (TOKEN && TOKEN.until > Date.now()) return TOKEN.value;
  const pcc = env("SABRE_PCC").toUpperCase(), epr = env("SABRE_EPR"), pw = String(process.env.SABRE_PASSWORD || ""); if (!pcc || !epr || !pw) return null;
  const r = await post("/v2/auth/token", { Authorization: "Basic " + b64(b64("V1:" + epr + ":" + pcc + ":AA") + ":" + b64(pw)), "Content-Type": "application/x-www-form-urlencoded", Accept: "*/*" }, "grant_type=client_credentials", 12000);
  if (r.status !== 200 || !r.json || !r.json.access_token) return null;
  TOKEN = { value: r.json.access_token, until: Date.now() + Math.max(600, (r.json.expires_in || 3600) - 3600) * 1000 }; return TOKEN.value;
}
const H = (tk) => ({ Authorization: "Bearer " + tk, "Content-Type": "application/json", Accept: "application/json" });
// Sabre's own explanation of a refusal, whatever shape it came in, with any digits masked.
function sabreSaid(r) {
  const j = r.json || {}; const out = [];
  for (const e of arr(j.errors)) out.push([e.category, e.type, e.description, e.fieldPath || e.fieldName, e.fieldValue ? "(value hidden)" : ""].filter(Boolean).join(" · "));
  if (j.message) out.push(String(j.message)); if (j.errorCode) out.push(String(j.errorCode));
  const walk = (o, d) => { if (!o || typeof o !== "object" || d > 7) return; for (const k of Object.keys(o)) { const v = o[k]; if (/^(Error|Warning)$/.test(k)) out.push(k + ": " + JSON.stringify(v).slice(0, 500)); else walk(v, d + 1); } };
  walk(j.HotelPriceCheckRS && j.HotelPriceCheckRS.ApplicationResults, 0);
  if (!out.length && r.status !== 200) out.push(r.status ? "Sabre answered " + r.status + ": " + String(r.text).slice(0, 400) : "Sabre did not answer in time.");
  return mask(out.join("  |  ").slice(0, 1500));
}
function cancelText(cp) {
  if (!cp) return null; const d = cp.Deadline || {};
  const said = arr(cp.PenaltyDescription && cp.PenaltyDescription.Text).concat(arr(cp.Text)).filter((x) => typeof x === "string").join(" ").trim();
  if (d.AbsoluteDeadline) return "Free cancellation until " + String(d.AbsoluteDeadline).replace("T", " at ").slice(0, 19) + " (hotel's time)";
  if (d.OffsetUnitMultiplier != null && d.OffsetTimeUnit) { const n = Number(d.OffsetUnitMultiplier), u = String(d.OffsetTimeUnit).toLowerCase(); return "Cancel up to " + n + " " + (n === 1 ? u.replace(/s$/, "") : u.replace(/s?$/, "s")) + " " + (/after/i.test(d.OffsetDropTime || "") ? "after booking" : "before arrival"); }
  return said || null;
}
function agency() { const p = env("AGENCY_ADDRESS").split("|").map((x) => x.trim()); if (p.length < 6 || p.slice(0, 6).some((x) => !x)) return null; return { name: p[0], street: p[1], city: p[2], stateProvince: p[3], postalCode: p[4], countryCode: p[5].toUpperCase().slice(0, 2) }; }
const gate = () => { const c = env("BOOKING_CODE"); return { on: c.length >= 8 || c.toLowerCase() === "open", open: c.toLowerCase() === "open", code: c }; };
function codeOk(given) { const g = gate(); if (!g.on) return false; if (g.open) return true; const a = crypto.createHash("sha256").update(String(given || "")).digest(), b = crypto.createHash("sha256").update(g.code).digest(); return crypto.timingSafeEqual(a, b); }

// ── the card: checked here before Sabre ever sees it ──
function luhn(n) { let s = 0, d = false; for (let i = n.length - 1; i >= 0; i--) { let x = n.charCodeAt(i) - 48; if (d) { x *= 2; if (x > 9) x -= 9; } s += x; d = !d; } return s % 10 === 0; }
function brand(n) { if (/^4/.test(n)) return ["VI"]; if (/^3[47]/.test(n)) return ["AX"]; if (/^(5[1-5]|2(2[2-9]|[3-6]|7[01]|720))/.test(n)) return ["CA", "MC", "IK"]; if (/^(6011|65|64[4-9])/.test(n)) return ["DS"]; if (/^35/.test(n)) return ["JC", "JCB"]; if (/^3(0[0-5]|[68])/.test(n)) return ["DC"]; return []; }
const BRAND_NAME = { VI: "Visa", AX: "American Express", CA: "Mastercard", MC: "Mastercard", IK: "Mastercard", DS: "Discover", JC: "JCB", JCB: "JCB", DC: "Diners Club" };

async function priceCheck(tk, key) {
  const r = await post("/v5/hotel/pricecheck", H(tk), JSON.stringify({ HotelPriceCheckRQ: { RateInfoRef: { RateKey: key } } }), 20000);
  const info = r.json && r.json.HotelPriceCheckRS && r.json.HotelPriceCheckRS.PriceCheckInfo;
  if (r.status !== 200 || !info || !info.BookingKey) return { fail: sabreSaid(r) || "Sabre did not confirm this rate." };
  const room = arr(info.HotelRateInfo && info.HotelRateInfo.Rooms && info.HotelRateInfo.Rooms.Room)[0] || {};
  const plan = arr(room.RatePlans && room.RatePlans.RatePlan)[0] || {}; const ri = plan.ConvertedRateInfo || plan.RateInfo || {}, nat = plan.RateInfo || {}; const g = nat.Guarantee || ri.Guarantee || {};
  const cp = arr((ri.CancelPenalties || nat.CancelPenalties || {}).CancelPenalty)[0];
  const cards = []; for (const a of arr(g.GuaranteesAccepted && g.GuaranteesAccepted.GuaranteeAccepted)) for (const c of arr(a.PaymentCards && a.PaymentCards.PaymentCard)) if (c && c.CardCode && !cards.includes(c.CardCode)) cards.push(String(c.CardCode).toUpperCase());
  const gt = String(g.GuaranteeType || "");
  return { bookingKey: info.BookingKey, total: num(ri.AmountAfterTax), beforeTax: num(ri.AmountBeforeTax), currency: ri.CurrencyCode || info.CurrencyCode || null, priceChanged: info.PriceChange === true,
    hotelTotal: nat.CurrencyCode && ri.CurrencyCode && nat.CurrencyCode !== ri.CurrencyCode ? num(nat.AmountAfterTax) : null, hotelCurrency: nat.CurrencyCode && ri.CurrencyCode && nat.CurrencyCode !== ri.CurrencyCode ? nat.CurrencyCode : null,
    guaranteeType: gt || null, policy: /dep|prepa|pre-pa/i.test(gt) ? "DEPOSIT" : "GUARANTEE", cards, cardNames: cards.map((c) => BRAND_NAME[c] || c).filter((v, i, a) => a.indexOf(v) === i),
    refundable: cp && typeof cp.Refundable === "boolean" ? cp.Refundable : null, cancel: cp && cp.Refundable === false ? null : cancelText(cp),
    hotel: (info.HotelInfo && info.HotelInfo.HotelName) || null, checkIn: ri.StartDate || nat.StartDate || null, checkOut: ri.EndDate || nat.EndDate || null, plan: plan.RatePlanName || null };
}
async function getBooking(tk, id) {
  const r = await post("/v1/trip/orders/getBooking", H(tk), JSON.stringify({ confirmationId: id }), 20000); const j = r.json || {};
  if (r.status !== 200 || arr(j.errors).length && !j.hotels) return { fail: sabreSaid(r) };
  const h = arr(j.hotels)[0] || {}; const tr = arr(j.travelers)[0] || {};
  return { hotelConfirmation: h.confirmationId || null, hotelName: h.hotelName || null, status: h.hotelStatusName || h.hotelStatusCode || null, checkIn: h.checkInDate || null, checkOut: h.checkOutDate || null, surname: tr.surname || null, hotels: arr(j.hotels).length, isCancelable: typeof j.isCancelable === "boolean" ? j.isCancelable : null };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const out = (o) => res.status(200).json(o);
  let b = req.body; if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
  const what = String(b.do || (req.query && req.query.do) || "status");
  const g = gate(), ag = agency();
  if (what === "status") return out({ ok: true, on: g.on && !!ag, needsCode: g.on && !g.open, missing: [g.on ? null : "BOOKING_CODE", ag ? null : "AGENCY_ADDRESS"].filter(Boolean) });
  if (req.method !== "POST") return out({ ok: false, reason: "Not available." });
  if (!g.on || !ag) return out({ ok: false, reason: "Reservations are not switched on yet." });
  const tk = await token(); if (!tk) return out({ ok: false, reason: "Sabre did not accept the sign-in. Nothing was reserved." });

  if (what === "check") {
    const key = clip(b.key, 4000); if (key.length < 20) return out({ ok: false, reason: "No rate was sent to confirm." });
    const p = await priceCheck(tk, key); if (p.fail) return out({ ok: false, expired: true, reason: p.fail });
    return out({ ok: true, ...p });
  }

  if (what === "book") {
    if (!codeOk(req.headers["x-booking-code"])) return out({ ok: false, field: "code", reason: "That is not the booking code." });
    const t = b.guest || {}, c = b.card || {}, a = c.address || {};
    const guest = { givenName: clip(t.first, 40), surname: clip(t.last, 40) }; const email = clip(t.email, 120), phone = clip(t.phone, 25).replace(/[^\d+]/g, "");
    if (!guest.givenName || !guest.surname) return out({ ok: false, field: "guest", reason: "Please give the guest's first and last name." });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return out({ ok: false, field: "email", reason: "Please give an e-mail address for the confirmation." });
    if (phone.replace(/\D/g, "").length < 7) return out({ ok: false, field: "phone", reason: "Please give a phone number the hotel can reach you on." });
    const n = String(c.number || "").replace(/\D/g, ""), cvv = String(c.cvv || "").replace(/\D/g, ""), mm = parseInt(c.month, 10), yy = parseInt(c.year, 10);
    if (n.length < 13 || n.length > 19 || !luhn(n)) return out({ ok: false, field: "number", reason: "That card number does not look right. Please check it." });
    const br = brand(n); if (!br.length) return out({ ok: false, field: "number", reason: "We could not tell what kind of card that is." });
    if (!(mm >= 1 && mm <= 12) || !(yy >= 2000 && yy <= 2099)) return out({ ok: false, field: "expiry", reason: "Please give the card's expiry month and four-digit year." });
    const now = new Date(); if (yy < now.getUTCFullYear() || (yy === now.getUTCFullYear() && mm < now.getUTCMonth() + 1)) return out({ ok: false, field: "expiry", reason: "That card has expired." });
    if (cvv.length !== (br[0] === "AX" ? 4 : 3)) return out({ ok: false, field: "cvv", reason: "The security code is " + (br[0] === "AX" ? "four" : "three") + " digits." });
    const holder = { givenName: clip(c.first, 40) || guest.givenName, surname: clip(c.last, 40) || guest.surname };
    const addr = { street: clip(a.street, 60), city: clip(a.city, 40), stateProvince: clip(a.state, 20), postalCode: clip(a.zip, 12), countryCode: clip(a.country, 2).toUpperCase() };
    if (!addr.street || !addr.city || !addr.postalCode || addr.countryCode.length !== 2) return out({ ok: false, field: "address", reason: "Please give the card's billing address, with a two-letter country (US, GB, FR)." });
    const bookingKey = clip(b.bookingKey, 4000); if (bookingKey.length < 10) return out({ ok: false, expired: true, reason: "The confirmed rate is missing. Go back and choose the rate again." });
    const accepted = arr(b.cards).map((x) => String(x).toUpperCase()); const code = br.find((x) => accepted.includes(x)) || br[0];
    if (accepted.length && !br.some((x) => accepted.includes(x))) return out({ ok: false, field: "number", reason: "This hotel does not take " + (BRAND_NAME[br[0]] || "that card") + ". It takes " + accepted.map((x) => BRAND_NAME[x] || x).filter((v, i, s) => s.indexOf(v) === i).join(", ") + "." });
    const policy = b.policy === "DEPOSIT" ? "DEPOSIT" : "GUARANTEE";
    const body = JSON.stringify({ agency: { address: ag }, travelers: [{ givenName: guest.givenName, surname: guest.surname, passengerCode: "ADT" }], contactInfo: { emails: [email], phones: [phone] },
      hotel: { bookingKey, rooms: [{ travelerIndices: [1] }], paymentPolicy: policy, formOfPayment: 1 },
      payment: { formsOfPayment: [{ type: "PAYMENTCARD", cardTypeCode: code, cardNumber: n, cardSecurityCode: cvv, expiryDate: yy + "-" + String(mm).padStart(2, "0"), cardHolder: { givenName: holder.givenName, surname: holder.surname, email, phone, address: addr } }] } });
    const r = await post("/v1/trip/orders/createBooking", H(tk), body, 45000);
    const j = r.json || {}; const id = j.confirmationId || (j.booking && j.booking.bookingId) || null;
    if (r.status === 0) return out({ ok: false, unknown: true, reason: "Sabre did not answer in time, so we cannot tell whether the room was reserved. Please do NOT try again. Voyage One will check and write to you." });
    if (!id) return out({ ok: false, reason: sabreSaid(r) || "Sabre did not make the reservation.", status: r.status });
    const gb = await getBooking(tk, id);
    return out({ ok: true, confirmationId: id, hotelConfirmation: gb.hotelConfirmation || null, hotelName: gb.hotelName || null, hotelStatus: gb.status || null, lastFour: n.slice(-4), card: BRAND_NAME[code] || code, notes: arr(j.errors).length ? sabreSaid(r) : null, lookup: gb.fail || null });
  }

  if (what === "get" || what === "cancel") {
    const id = clip(b.confirmationId, 12).toUpperCase(), last = clip(b.last, 40).toLowerCase(); if (!/^[A-Z0-9]{5,10}$/.test(id) || !last) return out({ ok: false, reason: "Give the reservation code and the guest's last name." });
    const gb = await getBooking(tk, id); if (gb.fail) return out({ ok: false, reason: "We could not find that reservation. " + gb.fail });
    if (!gb.surname || gb.surname.toLowerCase() !== last) return out({ ok: false, reason: "That last name does not match the reservation." });
    if (what === "get") return out({ ok: true, ...gb, surname: undefined });
    const r = await post("/v1/trip/orders/cancelBooking", H(tk), JSON.stringify({ confirmationId: id, retrieveBooking: true, cancelAll: true }), 45000);
    if (r.status === 0) return out({ ok: false, unknown: true, reason: "Sabre did not answer in time, so we cannot tell whether it was cancelled. Please do not assume it was." });
    const errs = arr((r.json || {}).errors); if (r.status !== 200 || errs.length) return out({ ok: false, reason: sabreSaid(r) || "Sabre did not cancel the reservation." });
    const after = await getBooking(tk, id);
    return out({ ok: true, cancelled: true, hotelStatus: after.status || null, hotelsLeft: after.fail ? null : after.hotels });
  }
  return out({ ok: false, reason: "Unknown request." });
}
