// POST /functions/v1/create-checkout   (verify_jwt = false: this function checks who is calling itself)
// Makes a Stripe Checkout session and returns { url }. The browser then redirects to Stripe's hosted page.
// Mode follows the Vault key: sk_test_ = test mode, sk_live_ = live mode (see _shared/stripe.ts).
// The amount is NEVER trusted from an applicant: the application fee comes from the database (charge_types APP_FEE).
//   1) kind "application_fee"  (public, no login): { kind, application_ref: "A-12", email }. The email must match the application.
//                              Card only (a bank payment takes days to clear and would hold up the application).
//   2) kind "rent"             (signed-in tenant): { kind, amount, payment_method_choice }  amount in dollars; the lease is the tenant's current lease.
//   3) kind "rent" | "deposit" | "other"  (signed-in staff: admin, manager or finance): { kind, lease_id, amount, description? }
//                              Makes a PENDING payment and returns a link to our own /pay/?link=<id> page. The resident opens it,
//                              chooses bank or card, sees the fee, and only then is the Stripe session made (kind "payment_link").
//   4) kind "payment_link"     (public, the link id is the secret): { kind, action: "quote" | "start", payment_id, payment_method_choice? }
// Processing fees are passed to the payer (Brian, Dec 23, 2026). The payer picks bank or card on OUR page first, because Stripe
// Hosted Checkout cannot change line items after it opens. The fee is a second, clearly labeled line item, and the session is
// locked to the chosen method:
//   bank (ACH): Math.min(500, Math.round(amount_cents * 0.008))            "ACH bank processing fee (0.8%, max $5)"
//   card:       Math.round((amount_cents + 30) / (1 - 0.029)) - amount_cents "Card processing fee (2.9% + $0.30)" (grossed up)
// stripe_payments.amount_cents stays the base amount (rent/deposit/fees). processing_fee_cents holds the fee passed through.
// No card or bank number ever touches our site or database.
import { admin, clientIp, corsHeaders, isPreviewRequest, sha256Hex } from "../_shared/common.ts";
import { stripe, stripeMode } from "../_shared/stripe.ts";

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

type Method = "card" | "us_bank_account";
export const FEE_LABEL: Record<Method, string> = {
  us_bank_account: "ACH bank processing fee (0.8%, max $5)",
  card: "Card processing fee (2.9% + $0.30)",
};
export function processingFee(method: Method, baseCents: number): number {
  if (method === "us_bank_account") return Math.min(500, Math.round(baseCents * 0.008));
  return Math.round((baseCents + 30) / (1 - 0.029)) - baseCents;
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

// Make the Stripe session for a saved stripe_payments row, locked to one method, with the fee as a second line item.
async function startSession(
  req: Request, db: Db, base: string, spId: string, kind: string, method: Method, baseCents: number,
  // deno-lint-ignore no-explicit-any
  items: any[], customerEmail: string | undefined, productName: string, livemode: boolean,
) {
  const fee = processingFee(method, baseCents);
  const lineItems = [...items];
  if (fee > 0) lineItems.push({ quantity: 1, price_data: { currency: "usd", unit_amount: fee, product_data: { name: FEE_LABEL[method] } } });
  const meta = { sp_id: spId, kind, base_amount_cents: String(baseCents), processing_fee_cents: String(fee), payment_method_choice: method };
  const r = await stripe(db, "POST", "checkout/sessions", {
    mode: "payment",
    client_reference_id: spId,
    customer_email: customerEmail,
    allowed_payment_method_types: [method], // locks the Stripe page to the method the payer chose (payment_method_types was removed by Stripe)
    wallet_options: { link: { display: "never" } }, // only the method we list; Link would add other options
    line_items: lineItems,
    metadata: meta,
    payment_intent_data: { metadata: meta, description: `${productName}, Stone Creek Apartments` },
    payment_method_options: method === "us_bank_account"
      ? { us_bank_account: { verification_method: "automatic", financial_connections: { permissions: ["payment_method"] } } }
      : undefined,
    success_url: `${base}pay/?s=ok&k=${kind}`,
    cancel_url: `${base}pay/?s=cancel&k=${kind}`,
  }, `${spId}-${method}-${fee}-${crypto.randomUUID().slice(0, 8)}`);
  const offered: unknown = r.json?.payment_method_types;
  const locked = !Array.isArray(offered) || (offered.length === 1 && offered[0] === method);
  if (!r.ok || !r.json?.url || !locked) {
    console.error("checkout session failed", r.status, r.json?.error?.type, r.json?.error?.code, locked ? "" : "method not locked");
    if (r.ok && r.json?.id && !locked) await stripe(db, "POST", `checkout/sessions/${r.json.id}/expire`, {});
    return { error: method === "us_bank_account" ? "Bank (ACH) payment is not available right now. Please choose card or call the office." : "We could not start the payment. Please call the office." };
  }
  const { error } = await db.from("stripe_payments").update({
    stripe_checkout_session_id: r.json.id, processing_fee_cents: fee, payment_method_choice: method, method, livemode,
  }).eq("id", spId);
  if (error) console.error("stripe_payments fee update", error.code);
  return { url: r.json.url as string, fee, total: baseCents + fee };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const mode = await stripeMode(db);
  if (!mode) return out(req, { error: "Payments are not enabled." }, 503);
  const livemode = mode === "live";

  const origin = req.headers.get("origin") ?? "";
  const base = BASES[origin];
  if (!base) return out(req, { error: "This site is not allowed to start a payment." }, 403);

  let b: Record<string, unknown>;
  try { b = JSON.parse(await req.text()); } catch { return out(req, { error: "Bad request" }, 400); }
  const kind = String(b.kind ?? "");

  // ---------- staff payment link: the resident opens /pay/?link=<id>, sees the amount, picks bank or card ----------
  if (kind === "payment_link") {
    const pid = String(b.payment_id ?? "");
    if (!UUID.test(pid)) return out(req, { error: "This payment link is not valid. Please call the office." }, 400);
    const { data: p } = await db.from("stripe_payments")
      .select("id, kind, description, amount_cents, status, initiated_by, created_at, stripe_checkout_session_id, payment_method_choice, processing_fee_cents")
      .eq("id", pid).maybeSingle();
    if (!p || p.initiated_by !== "staff") return out(req, { error: "This payment link is not valid. Please call the office." }, 404);
    if (p.status === "succeeded" || p.status === "processing") return out(req, { error: "This payment was already made. Thank you.", status: p.status }, 409);
    const ageDays = (Date.now() - new Date(p.created_at).getTime()) / 86400_000;
    if (p.status === "expired" || ageDays > LINK_DAYS) return out(req, { error: "This payment link has expired. Please ask the office for a new one.", status: "expired" }, 410);
    const quote = {
      ok: true, payment_kind: p.kind, description: p.description, amount_cents: p.amount_cents, status: p.status,
      fees: { card: processingFee("card", p.amount_cents), us_bank_account: processingFee("us_bank_account", p.amount_cents) },
      labels: FEE_LABEL, livemode,
    };
    if (b.action !== "start") return out(req, quote);
    const method = methodOf(b.payment_method_choice);
    if (!method) return out(req, { error: "Choose bank account (ACH) or card." }, 400);
    // light abuse limit: 20 link starts per IP per hour
    const ipHash = await sha256Hex("paylink:" + clientIp(req) + (Deno.env.get("RATE_SALT") ?? ""));
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("submission_attempts").select("id", { count: "exact", head: true }).eq("kind", "application").eq("ip_hash", ipHash).gte("at", since);
    if ((count ?? 0) >= 20) return out(req, { error: "Too many tries. Please call the office." }, 429);
    await db.from("submission_attempts").insert({ kind: "application", ip_hash: ipHash });
    // If the resident already opened Stripe and came back, reuse that session when the method is the same; otherwise close it.
    if (p.stripe_checkout_session_id) {
      const old = await stripe(db, "GET", `checkout/sessions/${p.stripe_checkout_session_id}`, {});
      if (old.ok && old.json?.status === "complete") return out(req, { error: "This payment was already made. Thank you." }, 409);
      if (old.ok && old.json?.status === "open") {
        if (p.payment_method_choice === method && old.json?.url) {
          return out(req, { ok: true, url: old.json.url, payment_id: p.id, amount_cents: p.amount_cents, processing_fee_cents: p.processing_fee_cents, total_cents: p.amount_cents + (p.processing_fee_cents ?? 0) });
        }
        await stripe(db, "POST", `checkout/sessions/${p.stripe_checkout_session_id}/expire`, {});
      }
    }
    const pname = p.kind === "rent" ? "Rent payment" : p.kind === "deposit" ? "Security deposit" : "Payment";
    const items = [{ quantity: 1, price_data: { currency: "usd", unit_amount: p.amount_cents, product_data: { name: pname, description: "Stone Creek Apartments, 400 Joseph St, Slidell, LA" } } }];
    const s = await startSession(req, db, base, p.id, p.kind, method, p.amount_cents, items, undefined, pname, livemode);
    if ("error" in s) return out(req, { error: s.error }, 502);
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
    // light abuse limit: 10 checkout starts per IP per hour (reuses the application attempts log; counted separately by a marker hash)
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
    // Both apply-time fees in one checkout: $50 application fee + $25 administrative fee (amounts from charge_types).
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
      const { data: lr } = await db.from("lease_residents").select("resident_id, role, residents(full_name)").eq("lease_id", leaseId).order("role");
      const first = (lr ?? [])[0] as unknown as { resident_id: string; residents: { full_name: string } | null } | undefined;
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
    if (isStaff) customerEmail = undefined; // staff email is not the payer's; the payer types their own on the Stripe page
  } else {
    return out(req, { error: "Unknown payment type." }, 400);
  }

  // ---------- save the attempt ----------
  const { data: sp, error: insErr } = await db.from("stripe_payments").insert({ ...row, livemode, is_preview: isPreviewRequest(req) || !!row.is_preview }).select("id").single();
  if (insErr || !sp) { console.error("stripe_payments insert", insErr?.code, insErr?.message); return out(req, { error: "Could not start the payment. Please call the office." }, 500); }

  // Staff: hand back our own page so the resident can choose bank or card and see the fee before Stripe opens.
  if (staffLink) {
    return out(req, { ok: true, url: `${base}pay/?link=${sp.id}&k=${kind}`, payment_id: sp.id, link_page: true });
  }

  const baseCents = Number(row.amount_cents);
  const items = lineItems ?? [{ quantity: 1, price_data: { currency: "usd", unit_amount: baseCents, product_data: { name: productName, description: productDesc } } }];
  const s = await startSession(req, db, base, sp.id, kind, method, baseCents, items, customerEmail, productName, livemode);
  if ("error" in s) {
    await db.from("stripe_payments").update({ status: "failed", failure_message: "Could not create Stripe session" }).eq("id", sp.id);
    return out(req, { error: s.error }, 502);
  }
  return out(req, { ok: true, url: s.url, payment_id: sp.id, amount_cents: baseCents, processing_fee_cents: s.fee, total_cents: s.total });
});
