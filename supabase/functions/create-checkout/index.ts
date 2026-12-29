// POST /functions/v1/create-checkout   (verify_jwt = false: this function checks who is calling itself)
// Makes a Stripe Checkout session and returns { url }. The browser then redirects to Stripe's hosted page.
// Security & compliance hardening (Dec 26, 2026):
//   - Preview checkout is disabled whenever live Stripe is active (sk_live_/rk_live_).
//   - Split test/live Vault keys supported; mode mismatches are rejected on saved links and applications.
//   - Deterministic attempt_id reused as Stripe Idempotency-Key; DB write errors and session expiration errors are never ignored.
//   - Exact ACH fee recovery: Math.min(500, Math.round(baseCents / 124)) ($500 -> $4.03, $1,000 -> $5.00).
//   - Card surcharge disabled ($0) until debit/prepaid vs credit detection and Visa <=3% disclosures are in place.
// No card or bank number ever touches our site or database.
import { admin, clientIp, corsHeaders, isPreviewRequest, sha256Hex } from "../_shared/common.ts";
import { resolveStripeConfig, stripe, type StripeMode } from "../_shared/stripe.ts";

const BASES: Record<string, string> = {
  "https://www.stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/",
  "https://stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/",
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_TENANT_DOLLARS = 10_000;
const MAX_STAFF_DOLLARS = 20_000;
const LINK_DAYS = 7; // a staff payment link not paid within 7 days can no longer be used
const PREVIEW_BLOCK_MSG = "Preview checkout is disabled while live Stripe is active. Use the live site for real payments or switch to test mode.";

type Method = "card" | "us_bank_account";
export const FEE_LABEL: Record<Method, string> = {
  us_bank_account: "ACH bank processing fee (0.8%, max $5)",
  card: "Card processing fee ($0)",
};
export function processingFee(method: Method, baseCents: number): number {
  if (method === "us_bank_account") return Math.min(500, Math.round(baseCents / 124));
  return 0; // Card surcharges disabled for Visa debit/prepaid & 3% cap compliance
}
function methodOf(v: unknown): Method | null {
  return v === "card" || v === "us_bank_account" ? v : null;
}

function cors(req: Request): Record<string, string> {
  return { ...corsHeaders(req), "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info" };
}
const out = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

function cents(v: unknown, max: number): number | null {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 1 || n > max) return null;
  return Math.round(n * 100);
}

type Db = ReturnType<typeof admin>;

// Make the Stripe session for a saved stripe_payments row, locked to one method, using deterministic attempt_id as Idempotency-Key.
async function startSession(
  db: Db, base: string, spId: string, attemptId: string, kind: string, method: Method, baseCents: number,
  // deno-lint-ignore no-explicit-any
  items: any[], customerEmail: string | undefined, productName: string, mode: StripeMode,
): Promise<{ url: string; fee: number; total: number } | { error: string; status?: number }> {
  const livemode = mode === "live";
  const fee = processingFee(method, baseCents);
  const lineItems = [...items];
  if (fee > 0) lineItems.push({ quantity: 1, price_data: { currency: "usd", unit_amount: fee, product_data: { name: FEE_LABEL[method] } } });
  const meta = { sp_id: spId, attempt_id: attemptId, kind, base_amount_cents: String(baseCents), processing_fee_cents: String(fee), payment_method_choice: method };
  const r = await stripe(db, "POST", "checkout/sessions", {
    mode: "payment",
    client_reference_id: spId,
    customer_email: customerEmail,
    allowed_payment_method_types: [method],
    wallet_options: { link: { display: "never" } },
    line_items: lineItems,
    metadata: meta,
    payment_intent_data: { metadata: meta, description: `${productName}, Stone Creek Apartments` },
    payment_method_options: method === "us_bank_account"
      ? { us_bank_account: { verification_method: "automatic", financial_connections: { permissions: ["payment_method"] } } }
      : undefined,
    success_url: `${base}pay/?s=ok&k=${kind}`,
    cancel_url: `${base}pay/?s=cancel&k=${kind}`,
  }, `sp-${attemptId}-${method}-${fee}`, mode);

  const offered: unknown = r.json?.payment_method_types;
  const locked = !Array.isArray(offered) || (offered.length === 1 && offered[0] === method);
  if (!r.ok || !r.json?.url || !r.json?.id || !locked) {
    console.error("checkout session failed", r.status, r.json?.error?.type, r.json?.error?.code, locked ? "" : "method not locked");
    if (r.ok && r.json?.id && !locked) {
      const exp = await stripe(db, "POST", `checkout/sessions/${r.json.id}/expire`, {}, undefined, mode);
      if (!exp.ok) console.error("failed expiring unlocked session", r.json.id, exp.status);
    }
    return {
      status: 502,
      error: method === "us_bank_account"
        ? "Bank (ACH) payment is not available right now. Please choose card or call the office."
        : "We could not start the payment. Please call the office.",
    };
  }

  const { error } = await db.from("stripe_payments").update({
    stripe_checkout_session_id: r.json.id,
    processing_fee_cents: fee,
    payment_method_choice: method,
    method,
    livemode,
  }).eq("id", spId).eq("attempt_id", attemptId);

  if (error) {
    console.error("stripe_payments session save failed", error.code, error.message);
    await stripe(db, "POST", `checkout/sessions/${r.json.id}/expire`, {}, undefined, mode);
    return { status: 500, error: "Could not save the payment session. Please try again or call the office." };
  }

  return { url: r.json.url as string, fee, total: baseCents + fee };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const cfg = await resolveStripeConfig(db);
  if (!cfg) return out(req, { error: "Payments are not enabled." }, 503);
  const mode: StripeMode = cfg.mode;
  const livemode = mode === "live";

  const origin = req.headers.get("origin") ?? "";
  const base = BASES[origin];
  if (!base) return out(req, { error: "This site is not allowed to start a payment." }, 403);

  let b: Record<string, unknown>;
  try { b = JSON.parse(await req.text()); } catch { return out(req, { error: "Bad request" }, 400); }

  const previewReq = isPreviewRequest(req) || origin === "https://brianreine-ai.github.io" || b.is_preview === true;
  if (livemode && previewReq) {
    return out(req, { error: PREVIEW_BLOCK_MSG }, 403);
  }

  const kind = String(b.kind ?? "");

  // ---------- staff payment link: /pay/?link=<id> ----------
  if (kind === "payment_link") {
    const pid = String(b.payment_id ?? "");
    if (!UUID.test(pid)) return out(req, { error: "This payment link is not valid. Please call the office." }, 400);
    const { data: p, error: pErr } = await db.from("stripe_payments")
      .select("id, kind, description, amount_cents, status, initiated_by, created_at, stripe_checkout_session_id, payment_method_choice, processing_fee_cents, livemode, is_preview, attempt_id")
      .eq("id", pid).maybeSingle();
    if (pErr) return out(req, { error: "Could not load payment link. Please try again." }, 500);
    if (!p || p.initiated_by !== "staff") return out(req, { error: "This payment link is not valid. Please call the office." }, 404);
    if (livemode && p.is_preview) return out(req, { error: PREVIEW_BLOCK_MSG }, 403);
    if (Boolean(p.livemode) !== livemode) {
      return out(req, { error: "This payment link was created in a different Stripe mode and cannot be used here." }, 409);
    }
    if (p.status === "succeeded" || p.status === "processing") {
      return out(req, { error: "This payment was already made. Thank you.", status: p.status }, 409);
    }
    const ageDays = (Date.now() - new Date(p.created_at).getTime()) / 86400_000;
    if (p.status === "expired" || ageDays > LINK_DAYS) {
      return out(req, { error: "This payment link has expired. Please ask the office for a new one.", status: "expired" }, 410);
    }

    const quote = {
      ok: true, payment_kind: p.kind, description: p.description, amount_cents: p.amount_cents, status: p.status,
      fees: { card: processingFee("card", p.amount_cents), us_bank_account: processingFee("us_bank_account", p.amount_cents) },
      labels: FEE_LABEL, livemode,
    };
    if (b.action !== "start") return out(req, quote);

    const method = methodOf(b.payment_method_choice);
    if (!method) return out(req, { error: "Choose bank account (ACH) or card." }, 400);

    const ipHash = await sha256Hex("paylink:" + clientIp(req) + (Deno.env.get("RATE_SALT") ?? ""));
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("submission_attempts").select("id", { count: "exact", head: true }).eq("kind", "application").eq("ip_hash", ipHash).gte("at", since);
    if ((count ?? 0) >= 20) return out(req, { error: "Too many tries. Please call the office." }, 429);
    await db.from("submission_attempts").insert({ kind: "application", ip_hash: ipHash });

    let currentAttemptId: string = p.attempt_id;
    if (p.stripe_checkout_session_id) {
      const old = await stripe(db, "GET", `checkout/sessions/${p.stripe_checkout_session_id}`, {}, undefined, mode);
      if (!old.ok) {
        console.error("failed fetching existing session", p.stripe_checkout_session_id, old.status);
        return out(req, { error: "Could not check the existing payment session. Please try again." }, 502);
      }
      if (old.json?.status === "complete" || old.json?.payment_status === "paid") {
        return out(req, { error: "This payment was already made. Thank you." }, 409);
      }
      if (old.json?.status === "open") {
        if (p.payment_method_choice === method && old.json?.url) {
          return out(req, {
            ok: true, url: old.json.url, payment_id: p.id, amount_cents: p.amount_cents,
            processing_fee_cents: p.processing_fee_cents, total_cents: p.amount_cents + (p.processing_fee_cents ?? 0),
          });
        }
        const exp = await stripe(db, "POST", `checkout/sessions/${p.stripe_checkout_session_id}/expire`, {}, undefined, mode);
        if (!exp.ok || exp.json?.status !== "expired") {
          console.error("failed expiring previous session", p.stripe_checkout_session_id, exp.status, exp.json?.status);
          return out(req, { error: "Could not close the previous payment session. Please refresh and try again." }, 409);
        }
      } else if (old.json?.status !== "expired") {
        return out(req, { error: "Previous payment session is in an unexpected state. Please call the office." }, 409);
      }

      // Previous session confirmed expired/closed: rotate attempt_id before creating replacement session
      const nextAttemptId = crypto.randomUUID();
      const { error: rotErr } = await db.from("stripe_payments")
        .update({ attempt_id: nextAttemptId, stripe_checkout_session_id: null })
        .eq("id", p.id)
        .eq("attempt_id", p.attempt_id);
      if (rotErr) {
        console.error("attempt_id rotation failed", rotErr.code);
        return out(req, { error: "Could not reset the payment session. Please try again." }, 500);
      }
      currentAttemptId = nextAttemptId;
    }

    const pname = p.kind === "rent" ? "Rent payment" : p.kind === "deposit" ? "Security deposit" : "Payment";
    const items = [{ quantity: 1, price_data: { currency: "usd", unit_amount: p.amount_cents, product_data: { name: pname, description: "Stone Creek Apartments, 400 Joseph St, Slidell, LA" } } }];
    const s = await startSession(db, base, p.id, currentAttemptId, p.kind, method, p.amount_cents, items, undefined, pname, mode);
    if ("error" in s) return out(req, { error: s.error }, s.status ?? 502);
    return out(req, { ok: true, url: s.url, payment_id: p.id, amount_cents: p.amount_cents, processing_fee_cents: s.fee, total_cents: s.total });
  }

  // ---------- work out who is paying and for what ----------
  let row: Record<string, unknown>;
  let method: Method = "card";
  let customerEmail: string | undefined;
  let productName = "Payment";
  let productDesc: string | undefined;
  // deno-lint-ignore no-explicit-any
  let lineItems: any[] | null = null;
  let staffLink = false;

  if (kind === "application_fee") {
    const ipHash = await sha256Hex("pay:" + clientIp(req) + (Deno.env.get("RATE_SALT") ?? ""));
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("submission_attempts").select("id", { count: "exact", head: true }).eq("kind", "application").eq("ip_hash", ipHash).gte("at", since);
    if ((count ?? 0) >= 10) return out(req, { error: "Too many tries. Please call the office." }, 429);
    await db.from("submission_attempts").insert({ kind: "application", ip_hash: ipHash });

    const m = /^A-?(\d{1,9})$/i.exec(String(b.application_ref ?? "").trim());
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!m || !EMAIL.test(email)) return out(req, { error: "Type your reference number (like A-12) and the email on your application." }, 400);
    const { data: app } = await db.from("applications").select("id, property_id, full_name, email, fee_status, is_preview").eq("application_no", Number(m[1])).maybeSingle();
    if (!app || String(app.email ?? "").trim().toLowerCase() !== email) {
      return out(req, { error: "We could not match that reference number and email. Please check them or call the office." }, 404);
    }
    if (livemode && app.is_preview) return out(req, { error: PREVIEW_BLOCK_MSG }, 403);
    if (app.fee_status !== "unpaid") return out(req, { error: "The application fee is already marked as paid or waived. Thank you." }, 409);
    const { data: done } = await db.from("stripe_payments").select("id").eq("application_id", app.id).eq("kind", "application_fee").in("status", ["succeeded", "processing"]).limit(1);
    if (done && done.length) return out(req, { error: "The application fee was already paid. Thank you." }, 409);
    const { data: fee } = await db.rpc("public_app_fee");
    const feeCents = Number((fee as { cents?: number } | null)?.cents ?? 0);
    const adminCents = Number((fee as { admin_cents?: number } | null)?.admin_cents ?? 0);
    if (!feeCents) return out(req, { error: "The application fee is not set up yet. Please call the office." }, 503);
    method = "card";
    customerEmail = email;
    productName = "Rental application fee";
    productDesc = `Application A-${m[1]}, Stone Creek Apartments, 400 Joseph St, Slidell, LA`;
    lineItems = [{ quantity: 1, price_data: { currency: "usd", unit_amount: feeCents, product_data: { name: productName, description: productDesc } } }];
    if (adminCents > 0) {
      lineItems.push({ quantity: 1, price_data: { currency: "usd", unit_amount: adminCents, product_data: { name: "Administrative fee", description: `Due with application A-${m[1]}, Stone Creek Apartments` } } });
    }
    row = {
      property_id: app.property_id, kind, amount_cents: feeCents + adminCents, initiated_by: "applicant", application_id: app.id, is_preview: !!app.is_preview,
      payer_name: app.full_name, payer_email: email,
      description: adminCents > 0 ? `Application fee + administrative fee, A-${m[1]}` : `Application fee, A-${m[1]}`,
    };
  } else if (kind === "rent" || kind === "deposit" || kind === "other") {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return out(req, { error: "Sign in first." }, 401);
    const { data: who, error: whoErr } = await db.auth.getUser(token);
    if (whoErr || !who?.user) return out(req, { error: "Sign in again." }, 401);
    const uid = who.user.id;
    const { data: srole } = await db.from("staff_roles").select("role").eq("user_id", uid).maybeSingle();
    const isStaff = !!srole && ["admin", "manager", "finance"].includes(srole.role);

    if (isStaff) {
      const leaseId = String(b.lease_id ?? "");
      if (!UUID.test(leaseId)) return out(req, { error: "Pick a lease." }, 400);
      const amt = cents(b.amount, MAX_STAFF_DOLLARS);
      if (!amt) return out(req, { error: "Type an amount between $1 and $20,000." }, 400);
      const { data: lease } = await db.from("leases").select("id, property_id, is_current").eq("id", leaseId).maybeSingle();
      if (!lease) return out(req, { error: "Lease not found." }, 404);
      // Prefer the primary resident. Ordering by role puts "co_tenant" before "primary",
      // which labeled the Dec 29, 2026 unit 400-01 staff link as the co-tenant.
      const { data: lr } = await db.from("lease_residents").select("resident_id, role, residents(full_name)").eq("lease_id", leaseId).eq("role", "primary").limit(1);
      let first = (lr ?? [])[0] as unknown as { resident_id: string; residents: { full_name: string } | null } | undefined;
      if (!first) {
        const { data: anyLr } = await db.from("lease_residents").select("resident_id, role, residents(full_name)").eq("lease_id", leaseId).order("role").limit(1);
        first = (anyLr ?? [])[0] as unknown as { resident_id: string; residents: { full_name: string } | null } | undefined;
      }
      const note = typeof b.description === "string" ? b.description.trim().slice(0, 120) : "";
      staffLink = true;
      row = {
        property_id: lease.property_id, kind, amount_cents: amt, initiated_by: "staff", lease_id: leaseId,
        resident_id: first?.resident_id ?? null, payer_name: first?.residents?.full_name ?? null, created_by: uid,
        description: (kind === "rent" ? "Rent payment" : kind === "deposit" ? "Security deposit" : "Payment") + (note ? `: ${note}` : ""),
      };
    } else {
      if (kind !== "rent") return out(req, { error: "Online payment from your login is for rent. Call the office for other payments." }, 400);
      const choice = methodOf(b.payment_method_choice);
      if (!choice) return out(req, { error: "Choose bank account (ACH) or card." }, 400);
      method = choice;
      const { data: acct } = await db.from("tenant_accounts").select("resident_id, property_id, status").eq("user_id", uid).maybeSingle();
      if (!acct || acct.status !== "active") return out(req, { error: "This login is not linked to a lease. Please call the office." }, 403);
      const { data: ls } = await db.from("lease_residents").select("lease_id, leases!inner(id, is_current, property_id, lease_rent)").eq("resident_id", acct.resident_id).eq("leases.is_current", true);
      const leases = (ls ?? []) as unknown as { lease_id: string; leases: { property_id: string } }[];
      if (leases.length !== 1) return out(req, { error: "We could not tell which lease to apply this to. Please call the office." }, 409);
      const amt = cents(b.amount, MAX_TENANT_DOLLARS);
      if (!amt) return out(req, { error: "Type an amount between $1 and $10,000." }, 400);
      const { data: res } = await db.from("residents").select("full_name").eq("id", acct.resident_id).maybeSingle();
      row = {
        property_id: leases[0].leases.property_id, kind: "rent", amount_cents: amt, initiated_by: "tenant", lease_id: leases[0].lease_id,
        resident_id: acct.resident_id, payer_user_id: uid, payer_name: res?.full_name ?? null, description: "Rent payment",
      };
    }
    customerEmail = who.user.email ?? undefined;
    productName = kind === "rent" ? "Rent payment" : kind === "deposit" ? "Security deposit" : "Payment";
    productDesc = "Stone Creek Apartments, 400 Joseph St, Slidell, LA";
    if (isStaff) customerEmail = undefined;
  } else {
    return out(req, { error: "Unknown payment type." }, 400);
  }

  // ---------- save the attempt with deterministic attempt_id ----------
  const attemptId = crypto.randomUUID();
  const isPreviewRow = previewReq || !!row.is_preview;
  if (livemode && isPreviewRow) return out(req, { error: PREVIEW_BLOCK_MSG }, 403);

  const { data: sp, error: insErr } = await db.from("stripe_payments")
    .insert({ ...row, livemode, is_preview: isPreviewRow, attempt_id: attemptId })
    .select("id, attempt_id")
    .single();
  if (insErr || !sp) {
    console.error("stripe_payments insert", insErr?.code, insErr?.message);
    return out(req, { error: "Could not start the payment. Please call the office." }, 500);
  }

  if (staffLink) {
    return out(req, { ok: true, url: `${base}pay/?link=${sp.id}&k=${kind}`, payment_id: sp.id, link_page: true });
  }

  const baseCents = Number(row.amount_cents);
  const items = lineItems ?? [{ quantity: 1, price_data: { currency: "usd", unit_amount: baseCents, product_data: { name: productName, description: productDesc } } }];
  const s = await startSession(db, base, sp.id, sp.attempt_id, kind, method, baseCents, items, customerEmail, productName, mode);
  if ("error" in s) {
    const { error: failErr } = await db.from("stripe_payments").update({ status: "failed", failure_message: "Could not create Stripe session" }).eq("id", sp.id);
    if (failErr) console.error("failed marking attempt failed", sp.id, failErr.code);
    return out(req, { error: s.error }, s.status ?? 502);
  }
  return out(req, { ok: true, url: s.url, payment_id: sp.id, amount_cents: baseCents, processing_fee_cents: s.fee, total_cents: s.total });
});
