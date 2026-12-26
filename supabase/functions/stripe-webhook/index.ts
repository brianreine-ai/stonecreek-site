// POST /functions/v1/stripe-webhook   (verify_jwt = false: Stripe signature is the proof)
// Hardened Dec 26, 2026:
//   - Split test/live webhook secret verification + strict livemode check.
//   - Atomic Postgres transaction RPCs (process_stripe_webhook_event, apply_stripe_payout_reconciliation):
//     stripe_events insert + stripe_payments update + applications update commit or roll back together.
//   - Returns HTTP 500 on any DB/write failure so Stripe retries (never acknowledges a failed write).
//   - Verifies session ID and amount; prevents late/out-of-order events from reverting terminal states.
//   - Compares refunds against total charged including processing fees.
import { admin } from "../_shared/common.ts";
import { stripe, verifyWebhookForMode, type StripeMode } from "../_shared/stripe.ts";

type Db = ReturnType<typeof admin>;
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PayInfo = { method: string | null; charge: string | null; failure: string | null; bt: string | null; fee: number | null; net: number | null };

async function payInfo(db: Db, piId: string | null, mode: StripeMode): Promise<PayInfo> {
  const none: PayInfo = { method: null, charge: null, failure: null, bt: null, fee: null, net: null };
  if (!piId) return none;
  const r = await stripe(db, "GET", `payment_intents/${piId}`, { expand: ["latest_charge.balance_transaction"] }, undefined, mode);
  if (!r.ok) return none;
  const ch = r.json?.latest_charge;
  const t = ch?.payment_method_details?.type;
  let bt = ch?.balance_transaction;
  if (typeof bt === "string" && /^txn_[A-Za-z0-9_]+$/.test(bt)) {
    const b = await stripe(db, "GET", `balance_transactions/${bt}`, {}, undefined, mode);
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

async function collectPayoutItems(db: Db, payoutId: string, mode: StripeMode) {
  const items: { id: string; source: string | null; type: string; fee: number | null; net: number | null }[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < 50; page++) {
    const r = await stripe(db, "GET", "balance_transactions", { payout: payoutId, limit: 100, starting_after: startingAfter }, undefined, mode);
    if (!r.ok) throw new Error("list payout transactions " + r.status);
    const list: any[] = Array.isArray(r.json?.data) ? r.json.data : [];
    for (const b of list) {
      if (typeof b?.id !== "string" || !/^txn_[A-Za-z0-9_]+$/.test(b.id)) continue;
      const src = typeof b?.source === "string" ? b.source : typeof b?.source?.id === "string" ? b.source.id : null;
      items.push({
        id: b.id,
        source: src && /^(ch|py)_[A-Za-z0-9_]+$/.test(src) ? src : null,
        type: String(b?.type ?? ""),
        fee: Number.isInteger(b?.fee) && b.fee >= 0 ? b.fee : null,
        net: Number.isInteger(b?.net) ? b.net : null,
      });
    }
    if (!r.json?.has_more || !list.length) break;
    startingAfter = list[list.length - 1]?.id;
  }
  return items;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return text("Method not allowed", 405);
  const raw = await req.text();
  if (raw.length > 500_000) return text("Too large", 413);

  let ev: any;
  try { ev = JSON.parse(raw); } catch { return text("Bad request", 400); }
  if (typeof ev?.id !== "string" || typeof ev?.type !== "string" || typeof ev?.livemode !== "boolean") {
    return text("Bad request", 400);
  }

  const db = admin();
  const ver = await verifyWebhookForMode(db, raw, req.headers.get("stripe-signature") ?? "", ev.livemode);
  if (!ver.ok) {
    if (ver.reason === "not_configured") return text("Webhook is not set up", 500);
    if (ver.reason === "mode_mismatch") return text("Mode mismatch", 400);
    return text("Bad signature", 400);
  }
  const mode: StripeMode = ver.mode;
  const o = ev.data?.object ?? {};

  try {
    if (ev.type === "payout.paid" || ev.type === "payout.reconciliation_completed") {
      const po = typeof o?.id === "string" && /^po_[A-Za-z0-9_]+$/.test(o.id) ? o.id : null;
      if (!po || o?.automatic === false) {
        const { error } = await db.rpc("process_stripe_webhook_event", {
          p_event_id: ev.id, p_event_type: ev.type, p_livemode: ev.livemode, p_action: "record_only",
        });
        if (error) throw new Error(error.message);
        return text("ok");
      }
      const arrival = Number.isInteger(o?.arrival_date) ? new Date(o.arrival_date * 1000).toISOString().slice(0, 10) : null;
      const items = await collectPayoutItems(db, po, mode);
      const { error } = await db.rpc("apply_stripe_payout_reconciliation", {
        p_event_id: ev.id,
        p_event_type: ev.type,
        p_livemode: ev.livemode,
        p_payout_id: po,
        p_arrival_date: arrival,
        p_payout_amount_cents: Number.isInteger(o?.amount) ? o.amount : null,
        p_payout_status: typeof o?.status === "string" ? o.status : null,
        p_reconciled: ev.type === "payout.reconciliation_completed" || o?.reconciliation_status === "completed",
        p_items: items,
      });
      if (error) throw new Error(error.message);
      return text("ok");
    }

    const spIdRaw = o?.metadata?.sp_id ?? o?.client_reference_id;
    const spId = typeof spIdRaw === "string" && UUID.test(spIdRaw) ? spIdRaw : null;
    const sessionId = typeof o?.id === "string" && o.id.startsWith("cs_") ? o.id : null;
    const piId = typeof o?.payment_intent === "string" ? o.payment_intent : null;
    const amountTotal = Number.isInteger(o?.amount_total) ? o.amount_total : null;
    const email = o?.customer_details?.email ? String(o.customer_details.email).slice(0, 200) : null;

    let action = "record_only";
    let info: PayInfo = { method: null, charge: null, failure: null, bt: null, fee: null, net: null };
    let amountRefunded: number | null = null;

    switch (ev.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        info = await payInfo(db, piId, mode);
        action = o?.payment_status === "paid" ? "mark_paid" : "mark_processing";
        break;
      case "checkout.session.async_payment_failed":
        info = await payInfo(db, piId, mode);
        action = "mark_failed";
        break;
      case "checkout.session.expired":
        action = "mark_expired";
        break;
      case "charge.refunded":
        action = piId ? "mark_refunded" : "record_only";
        amountRefunded = Number.isInteger(o?.amount_refunded) ? o.amount_refunded : Number(o?.amount_refunded ?? 0);
        break;
      default:
        action = "record_only";
        break;
    }

    const { error } = await db.rpc("process_stripe_webhook_event", {
      p_event_id: ev.id,
      p_event_type: ev.type,
      p_livemode: ev.livemode,
      p_action: action,
      p_payment_id: spId,
      p_session_id: sessionId,
      p_expected_amount_cents: amountTotal,
      p_payment_intent_id: piId,
      p_charge_id: info.charge,
      p_method: info.method,
      p_payer_email: email,
      p_failure_message: info.failure,
      p_balance_txn_id: info.bt,
      p_stripe_fee_cents: info.fee,
      p_stripe_net_cents: info.net,
      p_amount_refunded_cents: amountRefunded,
    });
    if (error) throw new Error(error.message);
    return text("ok");
  } catch (e) {
    console.error("webhook handler failed", ev.type, e instanceof Error ? e.message : "unknown");
    return text("Handler error", 500);
  }
});
