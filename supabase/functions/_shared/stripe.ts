// Stripe helpers. Shared by create-checkout and stripe-webhook.
// Secret keys and webhook signing secrets sit in Supabase Vault (never in this repo or front-end code)
// and are read with the service role via get_stripe_secret().
// Supports split test/live Vault secret names:
//   stripe_live_secret_key / stripe_test_secret_key
//   stripe_live_webhook_secret / stripe_test_webhook_secret
// with seamless fallback to legacy stripe_secret_key / stripe_webhook_secret.
// Nothing here logs a key, a card number, or a bank number.
import { admin } from "./common.ts";

export const TEST_ONLY = false;
export type StripeMode = "test" | "live";
export type SecretName =
  | "stripe_live_secret_key"
  | "stripe_test_secret_key"
  | "stripe_live_webhook_secret"
  | "stripe_test_webhook_secret"
  | "stripe_secret_key"
  | "stripe_webhook_secret";

export function keyMode(key: string): StripeMode | null {
  if (/^(sk|rk)_test_/.test(key)) return "test";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  return null;
}

type Db = ReturnType<typeof admin>;
const cache = new Map<string, string | null>();

export async function stripeSecret(db: Db, name: SecretName): Promise<string | null> {
  if (cache.has(name)) return cache.get(name) ?? null;
  const { data, error } = await db.rpc("get_stripe_secret", { secret_name: name });
  if (error || !data) {
    cache.set(name, null);
    return null;
  }
  const val = String(data);
  if (name === "stripe_live_secret_key" && keyMode(val) !== "live") { cache.set(name, null); return null; }
  if (name === "stripe_test_secret_key" && keyMode(val) !== "test") { cache.set(name, null); return null; }
  if (name === "stripe_secret_key" && !keyMode(val)) { cache.set(name, null); return null; }
  cache.set(name, val);
  return val;
}

export interface StripeConfig {
  mode: StripeMode;
  secretKey: string;
  liveKey: string | null;
  testKey: string | null;
}

export async function resolveStripeConfig(db: Db): Promise<StripeConfig | null> {
  const [liveNamed, testNamed, legacy] = await Promise.all([
    stripeSecret(db, "stripe_live_secret_key"),
    stripeSecret(db, "stripe_test_secret_key"),
    stripeSecret(db, "stripe_secret_key"),
  ]);
  const legacyMode = legacy ? keyMode(legacy) : null;
  const liveKey = liveNamed ?? (legacyMode === "live" ? legacy : null);
  const testKey = testNamed ?? (legacyMode === "test" ? legacy : null);

  if (liveKey) return { mode: "live", secretKey: liveKey, liveKey, testKey };
  if (testKey) return { mode: "test", secretKey: testKey, liveKey, testKey };
  return null;
}

export async function stripeMode(db: Db): Promise<StripeMode | null> {
  const cfg = await resolveStripeConfig(db);
  return cfg ? cfg.mode : null;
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
  db: Db,
  method: "GET" | "POST",
  path: string,
  params: Record<string, unknown> = {},
  idempotencyKey?: string,
  expectedMode?: StripeMode,
): Promise<StripeResult> {
  const cfg = await resolveStripeConfig(db);
  if (!cfg) return { ok: false, status: 500, json: { error: { message: "Stripe key is not set up." } } };
  const key = expectedMode === "live" ? cfg.liveKey : expectedMode === "test" ? cfg.testKey : cfg.secretKey;
  if (!key) return { ok: false, status: 500, json: { error: { message: `Stripe ${expectedMode ?? cfg.mode} key is not set up.` } } };
  if (expectedMode && keyMode(key) !== expectedMode) {
    return { ok: false, status: 500, json: { error: { message: "Stripe key mode mismatch." } } };
  }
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

export async function verifyWebhookForMode(
  db: Db,
  raw: string,
  header: string,
  evLivemode: boolean,
): Promise<{ ok: true; mode: StripeMode } | { ok: false; reason: "not_configured" | "mode_mismatch" | "bad_signature" }> {
  const cfg = await resolveStripeConfig(db);
  if (!cfg) return { ok: false, reason: "not_configured" };
  const targetMode: StripeMode = evLivemode ? "live" : "test";
  // Must have a matching Stripe secret key for the event's livemode
  const hasKeyForMode = targetMode === "live" ? !!cfg.liveKey : !!cfg.testKey;
  if (!hasKeyForMode) return { ok: false, reason: "mode_mismatch" };

  const [liveSec, testSec, legacySec] = await Promise.all([
    stripeSecret(db, "stripe_live_webhook_secret"),
    stripeSecret(db, "stripe_test_webhook_secret"),
    stripeSecret(db, "stripe_webhook_secret"),
  ]);

  const specificSec = targetMode === "live" ? liveSec : testSec;
  if (specificSec) {
    if (await verifyStripeSignature(raw, header, specificSec)) return { ok: true, mode: targetMode };
    return { ok: false, reason: "bad_signature" };
  }

  // Fallback to legacy stripe_webhook_secret ONLY when it matches the active configured key mode
  if (legacySec) {
    if (cfg.mode !== targetMode) return { ok: false, reason: "mode_mismatch" };
    if (await verifyStripeSignature(raw, header, legacySec)) return { ok: true, mode: targetMode };
    return { ok: false, reason: "bad_signature" };
  }

  return { ok: false, reason: "not_configured" };
}
