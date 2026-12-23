// POST /functions/v1/stripe-webhook   (verify_jwt = false: Stripe cannot send a Supabase login; the Stripe signature is the proof)
// TEST MODE. Records Checkout results in public.stripe_payments:
//   checkout.session.completed               paid -> succeeded (+ application fee_status = paid_online); unpaid (bank payment) -> processing
//   checkout.session.async_payment_succeeded processing -> succeeded
//   checkout.session.async_payment_failed    -> failed
//   checkout.session.expired                 pending -> expired
//   charge.refunded                          -> refunded / partially_refunded
// Every event is signature-checked (HMAC, 5 minute window) and de-duplicated in stripe_events. Handlers are idempotent.
// Never logs card/bank data (Stripe does not send it) or any key.
import { admin } from "../_shared/common.ts";
import { stripe, stripeSecret, verifyStripeSignature } from "../_shared/stripe.ts";

type Db = ReturnType<typeof admin>;
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });

// Look up what the customer actually paid with, from the PaymentIntent (card or us_bank_account) and its charge id.
async function payInfo(db: Db, piId: string | null): Promise<{ method: string | null; charge: string | null; failure: string | null }> {
  if (!piId) return { method: null, charge: null, failure: null };
  const r = await stripe(db, "GET", `payment_intents/${piId}`, { expand: ["latest_charge"] });
  if (!r.ok) return { method: null, charge: null, failure: null };
  const ch = r.json?.latest_charge;
  const t = ch?.payment_method_details?.type;
  return {
    method: t === "card" || t === "us_bank_account" ? t : null,
    charge: typeof ch?.id === "string" ? ch.id : null,
    failure: ch?.failure_message ? String(ch.failure_message).slice(0, 300) : null,
  };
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
    method: info.method, last_stripe_event_id: eventId, livemode, failure_message: null,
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
