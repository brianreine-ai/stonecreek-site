// Shared helpers for the Stage 1 Edge Functions. DRAFT: not deployed.
// Secrets (set in Supabase, never in this repo):
//   TURNSTILE_SECRET   Cloudflare Turnstile secret key
//   RATE_SALT          random string used to hash IPs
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
