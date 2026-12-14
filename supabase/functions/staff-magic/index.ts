// POST /functions/v1/staff-magic  { email }   (verify_jwt = false: used by "Email me a sign-in link" on /staff/)
// Emails a one-time sign-in link from rent@ (same Gmail sender as the staff alerts), because Supabase's built-in
// mail only reaches Supabase team members. The link is a normal Supabase magic link made with generateLink;
// it signs the person in on /staff/ with no password.
// Always answers { ok: true } so nobody can learn whether an address has a login. Only addresses that have a
// staff_roles row actually get an email. Limits: 3 per address and 10 per IP per hour (hashed, in submission_attempts).
import { admin, ALLOWED_ORIGINS, clientIp, corsHeaders, json, sha256Hex, str } from "../_shared/common.ts";

const LIVE = "https://www.stonecreekapartmentsslidell.com/staff/";
const REDIRECTS: Record<string, string> = {
  "https://www.stonecreekapartmentsslidell.com": LIVE,
  "https://stonecreekapartmentsslidell.com": LIVE,
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/staff/",
};

async function allowed(db: ReturnType<typeof admin>, kind: string, hash: string, limit: number): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from("submission_attempts").select("id", { count: "exact", head: true })
    .eq("kind", kind).eq("ip_hash", hash).gte("at", since);
  if ((count ?? 0) >= limit) return false;
  await db.from("submission_attempts").insert({ kind, ip_hash: hash });
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  const origin = req.headers.get("origin") ?? "";
  if (!ALLOWED_ORIGINS.includes(origin)) return json(req, { ok: true }); // not from our pages: do nothing

  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return json(req, { ok: true }); }
  const email = (str(b?.email, 200) ?? "").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(req, { ok: true });

  const db = admin();
  const salt = Deno.env.get("RATE_SALT") ?? "";
  const ipOk = await allowed(db, "staff_magic_ip", await sha256Hex(salt + clientIp(req)), 10);
  const emOk = await allowed(db, "staff_magic_email", await sha256Hex(salt + email), 3);
  if (!ipOk || !emOk) return json(req, { ok: true });

  try {
    // Only staff logins get an email.
    const { data: lookup } = await db.rpc("staff_login_exists", { p_email: email });
    if (lookup !== true) { console.log("staff-magic: no staff login for that address (nothing sent)"); return json(req, { ok: true }); }

    const redirectTo = REDIRECTS[origin] ?? LIVE;
    const { data, error } = await db.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo } });
    // Link straight to our staff page with the one-time token hash. Supabase's own action link redirects to the
    // Site URL unless the address is on the redirect allow list, and the preview address is not on it.
    const th = data?.properties?.hashed_token;
    const link = th ? `${redirectTo}?token_hash=${encodeURIComponent(th)}&type=magiclink` : undefined;
    if (error || !link) { console.error("staff-magic: generateLink failed", error?.message); return json(req, { ok: true }); }

    const user = Deno.env.get("ALERT_SMTP_USER"), pass = Deno.env.get("ALERT_SMTP_PASS");
    if (!user || !pass) { console.error("staff-magic: SMTP secrets missing"); return json(req, { ok: true }); }
    const { SMTPClient } = await import("https://deno.land/x/denomailer@1.6.0/mod.ts");
    const client = new SMTPClient({
      connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: pass } },
    });
    const text = "Here is your sign-in link for the Stone Creek Apartments staff site.\n\n" +
      "Tap this link to sign in (no password needed; it works once, for 1 hour):\n" + link + "\n\n" +
      "If you didn't request this, you can safely ignore this email.\n\nStone Creek Apartments\n(985) 781-0149\n";
    const html = `<p>Here is your sign-in link for the Stone Creek Apartments staff site.</p>` +
      `<p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#1f4e3d;color:#fff;text-decoration:none;border-radius:6px">Sign in</a></p>` +
      `<p>No password is needed. The link works once, for 1 hour. If the button doesn't work, copy this address into your browser:<br>${link}</p>` +
      `<p>If you didn't request this, you can safely ignore this email.</p><p>Stone Creek Apartments<br>(985) 781-0149</p>`;
    const send = client.send({ from: `Stone Creek Apartments <${user}>`, to: email, subject: "Your Stone Creek staff site sign-in link", content: text, html });
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("SMTP timeout after 15s")), 15000));
    await Promise.race([send, timeout]);
    try { await client.close(); } catch { /* ignore */ }
    console.log("staff-magic: sign-in link sent");
  } catch (e) {
    console.error("staff-magic: failed", e instanceof Error ? e.message : "unknown");
  }
  return json(req, { ok: true });
});
