// POST /functions/v1/invite-tenant   (staff only: admin or manager)
// Body: { resident_id, lease_id, email }
// Makes a one-time tenant invite link with auth.admin.generateLink. It SENDS NOTHING: no email, no text.
// Staff copy the link and give it to the tenant themselves. The link opens /tenant/ where the tenant sets a password.
// Public sign-up stays closed: the database only allows a new login for an email with a pending invite row.
import { createClient } from "npm:@supabase/supabase-js@2";

const ORIGINS: Record<string, string> = {
  "https://www.stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/tenant/",
  "https://stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/tenant/",
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/tenant/",
};

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS[o] ? o : "https://www.stonecreekapartmentsslidell.com",
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const out = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // who is calling? must be a signed-in admin/manager
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return out(req, { error: "Sign in first." }, 401);
  const { data: who, error: whoErr } = await db.auth.getUser(token);
  if (whoErr || !who?.user) return out(req, { error: "Sign in again." }, 401);
  const { data: role } = await db.from("staff_roles").select("role").eq("user_id", who.user.id).maybeSingle();
  if (!role || !["admin", "manager"].includes(role.role)) return out(req, { error: "Only the manager can invite tenants." }, 403);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return out(req, { error: "Bad request" }, 400); }
  const resident_id = String(b.resident_id ?? ""), lease_id = String(b.lease_id ?? "");
  const email = String(b.email ?? "").trim().toLowerCase();
  if (!UUID.test(resident_id) || !UUID.test(lease_id) || !EMAIL.test(email) || email.length > 200) {
    return out(req, { error: "Pick the resident and type a valid email." }, 400);
  }

  // the resident must be on that lease, and the lease must be current
  const { data: lr } = await db.from("lease_residents").select("lease_id, leases!inner(id, property_id, is_current)")
    .eq("lease_id", lease_id).eq("resident_id", resident_id).maybeSingle();
  // deno-lint-ignore no-explicit-any
  const lease = (lr as any)?.leases;
  if (!lease || !lease.is_current) return out(req, { error: "That resident is not on a current lease." }, 400);

  const redirectTo = ORIGINS[req.headers.get("origin") ?? ""] ?? ORIGINS["https://www.stonecreekapartmentsslidell.com"];

  // Already linked? If they never signed in (lost the first link), make a fresh one-time sign-in link instead.
  const { data: acct } = await db.from("tenant_accounts").select("user_id").eq("resident_id", resident_id).maybeSingle();
  if (acct) {
    const { data: u } = await db.auth.admin.getUserById(acct.user_id);
    if (u?.user?.last_sign_in_at) return out(req, { error: "This resident already uses their login. They can tap Forgot password." }, 409);
    const { data: ml, error: mlErr } = await db.auth.admin.generateLink({ type: "magiclink", email: u!.user!.email!, options: { redirectTo } });
    if (mlErr || !ml?.properties?.action_link) return out(req, { error: "Could not make a new link." }, 500);
    return out(req, { ok: true, resent: true, link: ml.properties.action_link });
  }

  // one pending invite per resident: older pending ones are revoked
  await db.from("tenant_invites").update({ status: "revoked" }).eq("resident_id", resident_id).eq("status", "pending");
  const { data: inv, error: invErr } = await db.from("tenant_invites")
    .insert({ property_id: lease.property_id, resident_id, lease_id, email, created_by: who.user.id })
    .select("id, expires_at").single();
  if (invErr || !inv) { console.error("invite insert", invErr?.code); return out(req, { error: "Could not create the invite." }, 500); }

  const { data: link, error: linkErr } = await db.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
  if (linkErr || !link?.properties?.action_link) {
    await db.from("tenant_invites").update({ status: "revoked" }).eq("id", inv.id);
    const taken = /already|registered|exists/i.test(linkErr?.message ?? "");
    console.error("generateLink", linkErr?.status, linkErr?.message);
    return out(req, { error: taken ? "That email already has a login. Use a different email." : "Could not make the invite link." }, taken ? 409 : 500);
  }
  return out(req, { ok: true, invite_id: inv.id, expires_at: inv.expires_at, link: link.properties.action_link });
});
