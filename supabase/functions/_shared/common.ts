// Shared helpers for the Stage 1 Edge Functions.
// Secrets (set in Supabase, never in this repo):
//   TURNSTILE_SECRET   Cloudflare Turnstile secret key
//   RATE_SALT          random string used to hash IPs
//   Alerts (all optional; alerts stay OFF unless ALERTS_ENABLED is exactly "true"):
//     ALERTS_ENABLED   "true" to turn on the staff alert email
//     ALERT_SMTP_USER  Gmail/Workspace mailbox that sends the alert (e.g. rent@stonecreekapartmentsslidell.com)
//     ALERT_SMTP_PASS  16-character Google app password for that mailbox
//     ALERT_TO         where application alerts go (default rent@stonecreekapartmentsslidell.com); tour and application alerts also go to BRIAN_ALERT_COPY
//     ALERT_TO_MAINTENANCE  where maintenance alerts go (default maintenance@stonecreekapartmentsslidell.com, a Google Group)
//     ALERT_TO_TOURS   where showing (tour) alerts go (default ALERT_TO, then rent@stonecreekapartmentsslidell.com)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (provided by Supabase automatically)
import { createClient } from "npm:@supabase/supabase-js@2";

export const ALLOWED_ORIGINS = [
  "https://www.stonecreekapartmentsslidell.com",
  "https://stonecreekapartmentsslidell.com",
  "https://brianreine-ai.github.io",
];

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "content-type": "application/json" },
  });
}

export function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
  if (!token) return false;
  const body = new URLSearchParams({
    secret: Deno.env.get("TURNSTILE_SECRET") ?? "",
    response: token,
    remoteip: ip,
  });
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const data = await r.json().catch(() => ({}));
  return data.success === true;
}

// Same idea as the database guard: refuse SSN-like or card-like numbers early, with a friendly message.
export function looksSensitive(text: string): boolean {
  return (
    /(^|[^0-9])[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}([^0-9]|$)/.test(text) ||
    /(^|[^0-9])[0-9]{9}([^0-9]|$)/.test(text) ||
    /(^|[^0-9])[0-9]{13,19}([^0-9]|$)/.test(text) ||
    /(^|[^0-9])[0-9]{4}[ -][0-9]{4}[ -][0-9]{4}[ -][0-9]{1,7}([^0-9]|$)/.test(text) ||
    /(^|[^0-9])[0-9]{4}[ -][0-9]{6}[ -][0-9]{5}([^0-9]|$)/.test(text)
  );
}

export function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t.slice(0, max);
}

export function num(v: unknown, max: number): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

// Allow at most `limit` attempts per IP hash per hour. Returns true when allowed.
export async function rateLimitOk(
  db: ReturnType<typeof admin>,
  kind: "application" | "maintenance",
  ipHash: string,
  limit: number,
): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db
    .from("submission_attempts")
    .select("id", { count: "exact", head: true })
    .eq("kind", kind)
    .eq("ip_hash", ipHash)
    .gte("at", since);
  if ((count ?? 0) >= limit) return false;
  await db.from("submission_attempts").insert({ kind, ip_hash: ipHash });
  return true;
}

// ---------- staff alert email (OFF until ALERTS_ENABLED=true and SMTP creds are set) ----------
// Short, no description text, never any SSN/card/DOB data (we never collect them).
// Failures are logged and swallowed: an alert problem must never fail a submission.
function oneLine(v: string): string {
  return v.replace(/[\r\n]+/g, " ").slice(0, 120);
}

export function alertsEnabled(): boolean {
  return Deno.env.get("ALERTS_ENABLED") === "true" &&
    !!Deno.env.get("ALERT_SMTP_USER") && !!Deno.env.get("ALERT_SMTP_PASS");
}

export const BRIAN_ALERT_COPY = "brian@stonecreekapartmentsslidell.com";

// True when the request comes from the preview site (brianreine-ai.github.io), decided server-side from the Origin header.
export function isPreviewRequest(req: Request): boolean {
  const o = req.headers.get("origin") ?? "";
  return o !== "" && !o.includes("stonecreekapartmentsslidell.com");
}

// Sends one alert email and writes one alert_log row per recipient (status sent / failed / skipped, with the error).
// Awaited by the caller (not fire-and-forget) so the result is always recorded. Never throws: an alert problem must not fail a submission.
export async function sendAlert(
  kind: "tour" | "application" | "maintenance",
  ref: string,
  subject: string,
  fields: [string, string][],
  to: string | string[],
  preview = false,
): Promise<boolean> {
  const rcpts = [...new Set((Array.isArray(to) ? to : [to]).map((x) => x.trim().toLowerCase()).filter(Boolean))];
  let status: "sent" | "failed" | "skipped" = "sent";
  let error: string | null = null;
  if (!alertsEnabled()) {
    status = "skipped"; error = "alerts disabled (ALERTS_ENABLED not true or SMTP secrets missing)";
  } else {
    try {
      const { SMTPClient } = await import("https://deno.land/x/denomailer@1.6.0/mod.ts");
      const user = Deno.env.get("ALERT_SMTP_USER")!;
      const when = new Date().toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }) + " Central";
      const body = (preview ? "PREVIEW SITE submission (not a real inquiry)\n" : "") +
        fields.map(([k, v]) => `${k}: ${oneLine(v)}`).join("\n") +
        `\nReceived: ${when}\n\nSee the staff screen for details.\n`;
      const client = new SMTPClient({
        connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: Deno.env.get("ALERT_SMTP_PASS")! } },
      });
      const send = client.send({ from: `Stone Creek Alerts <${user}>`, to: rcpts, subject: (preview ? "[PREVIEW] " : "") + oneLine(subject), content: body });
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("SMTP timeout after 15s")), 15000));
      await Promise.race([send, timeout]);
      try { await client.close(); } catch { /* ignore */ }
    } catch (e) {
      status = "failed"; error = (e instanceof Error ? e.message : "unknown").slice(0, 300);
    }
  }
  console.log(`alert ${status} ${kind} ${ref} to=${rcpts.join(",")}${error ? " error=" + error : ""}`);
  try {
    await admin().from("alert_log").insert(rcpts.map((r) => ({ kind, ref, to_addr: r, status, error, is_preview: preview })));
  } catch (e) {
    console.error("alert_log insert failed", e instanceof Error ? e.message : "unknown");
  }
  return status === "sent";
}

// Run in the background after the response when the platform allows it.
export function background(p: Promise<unknown>): void {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p); else p.catch(() => {});
}
