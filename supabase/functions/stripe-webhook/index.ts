// POST /functions/v1/stripe-webhook   (verify_jwt = false: Stripe cannot send a Supabase login; the Stripe signature is the proof)
// TEST MODE. Records Checkout results in public.stripe_payments:
//   checkout.session.completed               paid -> succeeded (+ application fee_status = paid_online); unpaid (bank payment) -> processing
//   checkout.session.async_payment_succeeded processing -> succeeded
//   checkout.session.async_payment_failed    -> failed
//   checkout.session.expired                 pending -> expired
//   charge.refunded                          -> refunded / partially_refunded
//   payout.paid / payout.reconciliation_completed -> payout_id + payout_arrival_date on each payment in the payout
// The charge's balance transaction (Stripe fee, net) is saved when a payment is marked paid (Dec 26, 2026, QuickBooks export).
// Every event is signature-checked (HMAC, 5 minute window) and de-duplicated in stripe_events. Handlers are idempotent.
// Never logs card/bank data (Stripe does not send it) or any key.
import { admin } from "../_shared/common.ts";
import { stripe, stripeSecret, verifyStripeSignature } from "../_shared/stripe.ts";

type Db = ReturnType<typeof admin>;
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });

// Look up what the customer actually paid with, from the PaymentIntent (card or us_bank_account) and its charge id.
type PayInfo = { method: string | null; charge: string | null; failure: string | null; bt: string | null; fee: number | null; net: number | null };

async function payInfo(db: Db, piId: string | null): Promise<PayInfo> {
  const none: PayInfo = { method: null, charge: null, failure: null, bt: null, fee: null, net: null };
  if (!piId) return none;
  const r = await stripe(db, "GET", `payment_intents/${piId}`, { expand: ["latest_charge.balance_transaction"] });
  if (!r.ok) return none;
  const ch = r.json?.latest_charge;
  const t = ch?.payment_method_details?.type;
  // Balance transaction = Stripe's settlement record: fee taken and net amount. It can be missing for a moment
  // (or while a bank payment is still processing); then the fee columns stay null and are filled later if possible.
  let bt = ch?.balance_transaction;
  if (typeof bt === "string" && /^txn_[A-Za-z0-9_]+$/.test(bt)) {
    const b = await stripe(db, "GET", `balance_transactions/${bt}`);
    bt = b.ok ? b.json : { id: bt };
  }
  return {
    method: t === "card" || t === "us_bank_account" ? t : null,
    charge: typeof ch?.id === "string" ? ch.id : null,
    failure: ch?.failure_message ? String(ch.failure_message).slice(0, 300) : null,
    bt: typeof bt?.id === "string" && /^txn_[A-Za-z0-9_]+$/.test(bt.id) ? bt.id : null,
    fee: Number.isInteger(bt?.fee) && bt.fee >= 0 ? bt.fee : null,
    net: Number.isInteger(bt?.net) ? bt.net : null,
  };
}

// Settlement fields for an update; only the ones Stripe actually returned, so an earlier value is never blanked.
function settlement(info: PayInfo): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (info.bt) out.stripe_balance_transaction_id = info.bt;
  if (info.fee !== null) out.stripe_fee_cents = info.fee;
  if (info.net !== null) out.stripe_net_cents = info.net;
  return out;
}

// payout.paid / payout.reconciliation_completed: tag each payment in the payout with the payout id and arrival date,
// so the QuickBooks deposit summary makes one journal entry per bank deposit. Read-only calls to Stripe.
async function tagPayout(db: Db, payout: any) {
  const po = typeof payout?.id === "string" ? payout.id : null;
  if (!po || !/^po_[A-Za-z0-9_]+$/.test(po)) return;
  if (payout?.automatic === false) return; // manual payouts have no listable transactions
  const arrival = Number.isInteger(payout?.arrival_date) ? new Date(payout.arrival_date * 1000).toISOString().slice(0, 10) : null;
  let startingAfter: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await stripe(db, "GET", "balance_transactions", { payout: po, limit: 100, starting_after: startingAfter });
    if (!r.ok) throw new Error("list payout transactions " + r.status);
    const list: any[] = Array.isArray(r.json?.data) ? r.json.data : [];
    const txns = list.map((b) => b?.id).filter((id) => typeof id === "string" && /^txn_[A-Za-z0-9_]+$/.test(id));
    const sources = list.map((b) => (typeof b?.source === "string" ? b.source : b?.source?.id)).filter((id) => typeof id === "string" && /^(ch|py)_[A-Za-z0-9_]+$/.test(id));
    const patch = { payout_id: po, payout_arrival_date: arrival };
    if (txns.length) {
      const { error } = await db.from("stripe_payments").update(patch).in("stripe_balance_transaction_id", txns);
      if (error) throw new Error("tag payout by txn " + error.code);
    }
    if (sources.length) {
      const { error } = await db.from("stripe_payments").update(patch).in("stripe_charge_id", sources).is("payout_id", null);
      if (error) throw new Error("tag payout by charge " + error.code);
    }
    // Charges whose balance transaction was not recorded yet: fill fee/net from the payout's transactions.
    for (const b of list) {
      const src = typeof b?.source === "string" ? b.source : b?.source?.id;
      if (typeof src !== "string" || !/^(ch|py)_[A-Za-z0-9_]+$/.test(src) || typeof b?.id !== "string") continue;
      if (b?.type !== "charge" && b?.type !== "payment") continue;
      await db.from("stripe_payments").update({
        stripe_balance_transaction_id: b.id,
        ...(Number.isInteger(b.fee) && b.fee >= 0 ? { stripe_fee_cents: b.fee } : {}),
        ...(Number.isInteger(b.net) ? { stripe_net_cents: b.net } : {}),
      }).eq("stripe_charge_id", src).is("stripe_balance_transaction_id", null);
    }
    if (!r.json?.has_more || !list.length) break;
    startingAfter = list[list.length - 1]?.id;
  }
}

async function findRow(db: Db, session: any): Promise<{ id: string; status: string; application_id: string | null; kind: string; stripe_checkout_session_id: string | null } | null> {
  const spId = session?.metadata?.sp_id ?? session?.client_reference_id;
  if (spId) {
    const { data } = await db.from("stripe_payments").select("id, status, application_id, kind, stripe_checkout_session_id").eq("id", spId).maybeSingle();
    if (data) return data;
  }
  if (session?.id) {
    const { data } = await db.from("stripe_payments").select("id, status, application_id, kind, stripe_checkout_session_id").eq("stripe_checkout_session_id", session.id).maybeSingle();
    if (data) return data;
  }
  return null;
}

async function markPaid(db: Db, row: { id: string; application_id: string | null; kind: string }, session: any, eventId: string, livemode: boolean) {
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : null;
  const info = await payInfo(db, pi);
  const { error } = await db.from("stripe_payments").update({
    status: "succeeded", paid_at: new Date().toISOString(), stripe_payment_intent_id: pi, stripe_charge_id: info.charge,
    method: info.method, last_stripe_event_id: eventId, livemode, failure_message: null, ...settlement(info),
    payer_email: session.customer_details?.email ? String(session.customer_details.email).slice(0, 200) : undefined,
  }).eq("id", row.id);
  if (error) throw new Error("update paid " + error.code);
  if (row.kind === "application_fee" && row.application_id) {
    await db.from("applications").update({ fee_status: "paid_online" }).eq("id", row.application_id).eq("fee_status", "unpaid");
  }
}

async function handle(db: Db, ev: any) {
  const o = ev.data?.object ?? {};
  switch (ev.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const row = await findRow(db, o);
      if (!row) { console.error("no payment row for session", o.id); return; }
      if (o.payment_status === "paid") { await markPaid(db, row, o, ev.id, !!ev.livemode); return; }
      // bank (ACH) payment: money is on its way, not yet paid
      const pi = typeof o.payment_intent === "string" ? o.payment_intent : null;
      const info = await payInfo(db, pi);
      if (row.status !== "succeeded") {
        await db.from("stripe_payments").update({
          status: "processing", stripe_payment_intent_id: pi, method: info.method, last_stripe_event_id: ev.id, livemode: !!ev.livemode,
          payer_email: o.customer_details?.email ? String(o.customer_details.email).slice(0, 200) : undefined,
        }).eq("id", row.id);
      }
      return;
    }
    case "checkout.session.async_payment_failed": {
      const row = await findRow(db, o);
      if (!row || row.status === "succeeded") return;
      const pi = typeof o.payment_intent === "string" ? o.payment_intent : null;
      const info = await payInfo(db, pi);
      await db.from("stripe_payments").update({
        status: "failed", stripe_payment_intent_id: pi, last_stripe_event_id: ev.id, failure_message: info.failure ?? "Bank payment failed",
      }).eq("id", row.id);
      return;
    }
    case "checkout.session.expired": {
      const row = await findRow(db, o);
      if (!row || row.status !== "pending") return;
      // A staff payment link can replace its Stripe session when the resident switches bank/card. Expiring the OLD session
      // must not expire the payment itself.
      if (row.stripe_checkout_session_id && o.id && row.stripe_checkout_session_id !== o.id) return;
      await db.from("stripe_payments").update({ status: "expired", last_stripe_event_id: ev.id }).eq("id", row.id);
      return;
    }
    case "charge.refunded": {
      const pi = typeof o.payment_intent === "string" ? o.payment_intent : null;
      if (!pi) return;
      const { data: row } = await db.from("stripe_payments").select("id, amount_cents").eq("stripe_payment_intent_id", pi).maybeSingle();
      if (!row) { console.error("no payment row for refunded charge"); return; }
      const refunded = Number(o.amount_refunded ?? 0);
      await db.from("stripe_payments").update({
        amount_refunded_cents: refunded, last_stripe_event_id: ev.id,
        status: refunded >= row.amount_cents ? "refunded" : "partially_refunded",
      }).eq("id", row.id);
      return;
    }
    case "payout.paid":
    case "payout.reconciliation_completed": {
      await tagPayout(db, o);
      return;
    }
    default:
      return; // not an event we asked for
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return text("Method not allowed", 405);
  const raw = await req.text();
  if (raw.length > 500_000) return text("Too large", 413);
  const db = admin();
  const secret = await stripeSecret(db, "stripe_webhook_secret");
  if (!secret) return text("Webhook is not set up", 500);
  if (!(await verifyStripeSignature(raw, req.headers.get("stripe-signature") ?? "", secret))) return text("Bad signature", 400);

  let ev: any;
  try { ev = JSON.parse(raw); } catch { return text("Bad request", 400); }
  if (typeof ev?.id !== "string" || typeof ev?.type !== "string") return text("Bad request", 400);

  const { data: seen } = await db.from("stripe_events").select("id").eq("id", ev.id).maybeSingle();
  if (seen) return text("Already processed");
  try {
    await handle(db, ev);
  } catch (e) {
    console.error("webhook handler failed", ev.type, e instanceof Error ? e.message : "unknown");
    return text("Handler error", 500); // Stripe retries
  }
  await db.from("stripe_events").upsert({ id: ev.id, type: ev.type, livemode: !!ev.livemode });
  return text("ok");
});
