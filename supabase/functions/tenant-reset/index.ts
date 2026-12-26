// POST /functions/v1/tenant-reset  { email }   (verify_jwt = false: used by "Forgot password?" on /tenant/)
// Emails a password-reset link from rent@ (same Gmail sender as staff-reset), because Supabase's built-in
// mail only reaches Supabase team members. The link opens /tenant/ with a one-time token_hash, so it does
// not depend on the Supabase redirect allow list.
// Always answers { ok: true } so nobody can learn whether an address has a login. Only an active
// tenant_accounts login gets an email. Limits: 3 per address and 10 per IP per hour.
import { admin, ALLOWED_ORIGINS, clientIp, corsHeaders, json, sha256Hex, str } from "../_shared/common.ts";

const LIVE = "https://www.stonecreekapartmentsslidell.com/tenant/";
const REDIRECTS: Record<string, string> = {
  "https://www.stonecreekapartmentsslidell.com": LIVE,
  "https://stonecreekapartmentsslidell.com": LIVE,
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/tenant/",
};

async function allowed(db: ReturnType<typeof admin>, kind: string, hash: string, limit: number): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from("submission_attempts").select("id", { count: "exact", head: true })
    .eq("kind", kind).eq("ip_hash", hash).gte("at", since);
  if ((count ?? 0) >= limit) return false;
  await db.from("submission_attempts").insert({ kind, ip_hash: hash });
  return true;
}

async function activeTenantEmail(db: ReturnType<typeof admin>, email: string): Promise<boolean> {
  const { data: accts } = await db.from("tenant_accounts").select("user_id").eq("status", "active");
  if (!accts || !accts.length) return false;
  const ids = new Set(accts.map((a: { user_id: string }) => a.user_id));
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) return false;
    for (const u of data.users) {
      if ((u.email || "").toLowerCase() === email && ids.has(u.id)) return true;
    }
    if (data.users.length < 200) return false;
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  const origin = req.headers.get("origin") ?? "";
  if (!ALLOWED_ORIGINS.includes(origin)) return json(req, { ok: true });

  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return json(req, { ok: true }); }
  const email = (str(b?.email, 200) ?? "").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(req, { ok: true });

  const db = admin();
  const salt = Deno.env.get("RATE_SALT") ?? "";
  const ipOk = await allowed(db, "tenant_reset_ip", await sha256Hex(salt + clientIp(req)), 10);
  const emOk = await allowed(db, "tenant_reset_email", await sha256Hex(salt + email), 3);
  if (!ipOk || !emOk) return json(req, { ok: true });

  try {
    if (!(await activeTenantEmail(db, email))) {
      console.log("tenant-reset: no active tenant login for that address (nothing sent)");
      return json(req, { ok: true });
    }

    const redirectTo = REDIRECTS[origin] ?? LIVE;
    const { data, error } = await db.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
    const th = data?.properties?.hashed_token;
    const link = th ? `${redirectTo}?token_hash=${encodeURIComponent(th)}&type=recovery` : undefined;
    if (error || !link) { console.error("tenant-reset: generateLink failed", error?.message); return json(req, { ok: true }); }

    const user = Deno.env.get("ALERT_SMTP_USER"), pass = Deno.env.get("ALERT_SMTP_PASS");
    if (!user || !pass) { console.error("tenant-reset: SMTP secrets missing"); return json(req, { ok: true }); }
    const { SMTPClient } = await import("https://deno.land/x/denomailer@1.6.0/mod.ts");
    const client = new SMTPClient({
      connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: pass } },
    });
    const text = "We received a request to reset your password for the Stone Creek Apartments resident portal.\n\n" +
      "Tap this link to choose a new one (it works for 1 hour):\n" + link + "\n\n" +
      "If you didn't request this, you can safely ignore this email.\n\nStone Creek Apartments\n(985) 781-0149\n";
    const html = `<p>We received a request to reset your password for the Stone Creek Apartments resident portal.</p>` +
      `<p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#1d4f91;color:#fff;text-decoration:none;border-radius:6px">Reset password</a></p>` +
      `<p>The link works for 1 hour. If the button doesn't work, copy this address into your browser:<br>${link}</p>` +
      `<p>If you didn't request this, you can safely ignore this email.</p><p>Stone Creek Apartments<br>(985) 781-0149</p>`;
    const send = client.send({ from: `Stone Creek Apartments <${user}>`, to: email, subject: "Reset your resident portal password", content: text, html });
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("SMTP timeout after 15s")), 15000));
    await Promise.race([send, timeout]);
    try { await client.close(); } catch { /* ignore */ }
    console.log("tenant-reset: reset email sent");
  } catch (e) {
    console.error("tenant-reset: failed", e instanceof Error ? e.message : "unknown");
  }
  return json(req, { ok: true });
});
