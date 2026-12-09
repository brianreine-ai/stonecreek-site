// POST /functions/v1/create-checkout   (verify_jwt = false: this function checks who is calling itself)
// Makes a Stripe Checkout session (TEST MODE) and returns { url }. The browser then redirects to Stripe's hosted page.
// The amount is NEVER trusted from an applicant: the application fee comes from the database (charge_types APP_FEE).
//   1) kind "application_fee"  (public, no login): { kind, application_ref: "A-12", email }. The email must match the application.
//                              Card only (a bank payment takes days to clear and would hold up the application).
//   2) kind "rent"             (signed-in tenant): { kind, amount }  amount in dollars; the lease is the tenant's current lease.
//   3) kind "rent" | "deposit" | "other"  (signed-in staff: admin, manager or finance): { kind, lease_id, amount, description? }
//                              Staff get a link to hand to the tenant themselves. This function sends no email and no text.
// Card and US bank account (ACH) are offered for 2 and 3. No card or bank number ever touches our site or database.
import { admin, clientIp, corsHeaders, isPreviewRequest, sha256Hex } from "../_shared/common.ts";
import { stripe, TEST_ONLY } from "../_shared/stripe.ts";

const BASES: Record<string, string> = {
  "https://www.stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/",
  "https://stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/",
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_TENANT_DOLLARS = 10_000;
const MAX_STAFF_DOLLARS = 20_000;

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  if (!TEST_ONLY) return out(req, { error: "Payments are not enabled." }, 503);

  const origin = req.headers.get("origin") ?? "";
  const base = BASES[origin];
  if (!base) return out(req, { error: "This site is not allowed to start a payment." }, 403);

  let b: Record<string, unknown>;
  try { b = JSON.parse(await req.text()); } catch { return out(req, { error: "Bad request" }, 400); }
  const kind = String(b.kind ?? "");
  const db = admin();

  // ---------- work out who is paying and for what ----------
  let row: Record<string, unknown>;
  let methods = ["card", "us_bank_account"];
  let customerEmail: string | undefined;
  let productName = "Payment";
  let productDesc: string | undefined;
  // deno-lint-ignore no-explicit-any
  let lineItems: any[] | null = null;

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
    methods = ["card"];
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
      row = {
        property_id: lease.property_id, kind, amount_cents: amt, initiated_by: "staff", lease_id: leaseId,
        resident_id: first?.resident_id ?? null, payer_name: first?.residents?.full_name ?? null, created_by: uid,
        description: (kind === "rent" ? "Rent payment" : kind === "deposit" ? "Security deposit" : "Payment") + (note ? `: ${note}` : ""),
      };
    } else {
      if (kind !== "rent") return out(req, { error: "Online payment from your login is for rent. Call the office for other payments." }, 400);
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

  // ---------- save the attempt, then ask Stripe for the session ----------
  const { data: sp, error: insErr } = await db.from("stripe_payments").insert({ ...row, livemode: false, is_preview: isPreviewRequest(req) || !!row.is_preview }).select("id").single();
  if (insErr || !sp) { console.error("stripe_payments insert", insErr?.code, insErr?.message); return out(req, { error: "Could not start the payment. Please call the office." }, 500); }

  const make = (types: string[]) => stripe(db, "POST", "checkout/sessions", {
    mode: "payment",
    client_reference_id: sp.id,
    customer_email: customerEmail,
    allowed_payment_method_types: types,
    wallet_options: { link: { display: "never" } }, // only the methods we list; Link would add bank/Klarna options
    line_items: lineItems ?? [{ quantity: 1, price_data: { currency: "usd", unit_amount: row.amount_cents, product_data: { name: productName, description: productDesc } } }],
    metadata: { sp_id: sp.id, kind },
    payment_intent_data: { metadata: { sp_id: sp.id, kind }, description: `${productName}, Stone Creek Apartments` },
    payment_method_options: types.includes("us_bank_account")
      ? { us_bank_account: { verification_method: "automatic", financial_connections: { permissions: ["payment_method"] } } }
      : undefined,
    success_url: `${base}pay/?s=ok&k=${kind}`,
    cancel_url: `${base}pay/?s=cancel&k=${kind}`,
  }, `${sp.id}-${types.join("")}`);

  let r = await make(methods);
  if (!r.ok && methods.includes("us_bank_account") && /payment_method_type|us_bank_account/i.test(r.json?.error?.message ?? "")) r = await make(["card"]);
  if (!r.ok || !r.json?.url) {
    console.error("checkout session failed", r.status, r.json?.error?.type, r.json?.error?.code);
    await db.from("stripe_payments").update({ status: "failed", failure_message: "Could not create Stripe session" }).eq("id", sp.id);
    return out(req, { error: "We could not start the payment. Please call the office." }, 502);
  }
  await db.from("stripe_payments").update({ stripe_checkout_session_id: r.json.id }).eq("id", sp.id);
  return out(req, { ok: true, url: r.json.url, payment_id: sp.id });
});
