// Stripe helpers (TEST MODE ONLY). Shared by create-checkout and stripe-webhook.
// The secret key and the webhook signing secret are NOT in this repo or in front-end code. They sit in Supabase Vault
// (names stripe_secret_key, stripe_webhook_secret) and are read with the service role via get_stripe_secret().
// This code refuses to run with a live key (sk_live_...). Going live is a deliberate code change that needs Brian's approval.
// Nothing here logs a key, a card number or a bank number.
import { admin } from "./common.ts";

export const TEST_ONLY = true; // do not change without Brian's approval
type Db = ReturnType<typeof admin>;
const cache = new Map<string, string>();

export async function stripeSecret(db: Db, name: "stripe_secret_key" | "stripe_webhook_secret"): Promise<string | null> {
  const hit = cache.get(name);
  if (hit) return hit;
  const { data, error } = await db.rpc("get_stripe_secret", { secret_name: name });
  if (error || !data) return null;
  if (name === "stripe_secret_key" && TEST_ONLY && !String(data).startsWith("sk_test_")) return null; // live keys are refused
  cache.set(name, data as string);
  return data as string;
}

// Stripe wants form-encoded bodies with bracket notation: a[b][0][c]=1
export function encode(params: Record<string, unknown>, prefix = "", out: [string, string][] = []): [string, string][] {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item !== null && typeof item === "object") encode(item as Record<string, unknown>, `${key}[${i}]`, out);
        else out.push([`${key}[${i}]`, String(item)]);
      });
    } else if (typeof v === "object") encode(v as Record<string, unknown>, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

export interface StripeResult { ok: boolean; status: number; json: any }

export async function stripe(
  db: Db, method: "GET" | "POST", path: string, params: Record<string, unknown> = {}, idempotencyKey?: string,
): Promise<StripeResult> {
  const key = await stripeSecret(db, "stripe_secret_key");
  if (!key) return { ok: false, status: 500, json: { error: { message: "Stripe test key is not set up." } } };
  const headers: Record<string, string> = { authorization: `Bearer ${key}` };
  let url = `https://api.stripe.com/v1/${path}`;
  const pairs = encode(params);
  let body: string | undefined;
  if (method === "GET") {
    if (pairs.length) url += "?" + new URLSearchParams(pairs).toString();
  } else {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(pairs).toString();
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  }
  const r = await fetch(url, { method, headers, body });
  const json = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json };
}

// ---- webhook signature check (Stripe-Signature: t=...,v1=...) ----
function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
export async function verifyStripeSignature(raw: string, header: string, secret: string, toleranceSec = 300): Promise<boolean> {
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find((p) => p[0] === "t")?.[1];
  const sigs = parts.filter((p) => p[0] === "v1").map((p) => p[1]);
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`)));
  return sigs.some((s) => safeEqual(s, mac));
}
