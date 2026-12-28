// SignWell helpers (TEST MODE ONLY). Shared by send-lease, lease-signing and signwell-webhook.
// The API key and the webhook id are NOT in this repo or in front-end code. They sit in Supabase Vault
// (names signwell_api_key, signwell_webhook_id) and are read with the service role via get_integration_secret().
// This code can only create TEST documents: every create call sends test_mode = true (body AND header) and the
// response is checked; a document that does not come back as test_mode = true is deleted at once and reported as an error.
// Going live is a deliberate code change that needs Brian's approval. Nothing here logs the key.
import { admin } from "./common.ts";

export const SIGNWELL_BASE = "https://www.signwell.com/api/v1";
export const TEST_MODE = true; // do not change without Brian's approval (free API = 25 live docs a month)

type Db = ReturnType<typeof admin>;
const cache = new Map<string, string>();

export async function secret(db: Db, name: "signwell_api_key" | "signwell_webhook_id"): Promise<string | null> {
  const hit = cache.get(name);
  if (hit) return hit;
  const { data, error } = await db.rpc("get_integration_secret", { secret_name: name });
  if (error || !data) return null;
  cache.set(name, data as string);
  return data as string;
}

export interface SwResult { status: number; ok: boolean; json: any; bytes?: Uint8Array; contentType?: string }

export async function sw(db: Db, method: string, path: string, body?: unknown, opts: { binary?: boolean } = {}): Promise<SwResult> {
  const key = await secret(db, "signwell_api_key");
  if (!key) return { status: 500, ok: false, json: { error: "SignWell key is not set up." } };
  const headers: Record<string, string> = { "X-Api-Key": key, "accept": opts.binary ? "application/pdf" : "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" && path === "/documents") headers["X-TestMode-Enabled"] = "true";
  const r = await fetch(SIGNWELL_BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (opts.binary && r.ok) {
    return { status: r.status, ok: true, json: null, bytes: new Uint8Array(await r.arrayBuffer()), contentType: r.headers.get("content-type") ?? "" };
  }
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: r.status, ok: r.ok, json };
}

// Create a TEST document. Throws if SignWell would make anything but a test document.
export async function createTestDocument(db: Db, payload: Record<string, unknown>): Promise<SwResult> {
  const res = await sw(db, "POST", "/documents", { ...payload, test_mode: TEST_MODE });
  if (res.ok && res.json?.test_mode !== true) {
    // should never happen; remove it so it cannot count against the live quota or be used
    if (res.json?.id) await sw(db, "DELETE", `/documents/${res.json.id}`);
    return { status: 500, ok: false, json: { error: "SignWell did not return a test-mode document. It was deleted." } };
  }
  return res;
}

// SignWell status -> our status
export function mapStatus(swStatus: string | undefined): "sent" | "viewed" | "completed" | "declined" | "canceled" | "expired" | "error" | null {
  switch ((swStatus ?? "").toLowerCase()) {
    case "created": case "sending": case "sent": case "pending": case "draft": return "sent";
    case "viewed": return "viewed";
    case "completed": case "manually completed": return "completed";
    case "declined": return "declined";
    case "canceled": case "cancelled": return "canceled";
    case "expired": return "expired";
    case "bounced": case "blocked": case "error": return "error";
    default: return null;
  }
}

const FINAL = ["completed", "declined", "canceled", "expired"];
const RANK: Record<string, number> = { creating: 0, sent: 1, viewed: 2 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Bring one lease_signings row up to date from a SignWell document object (the authoritative source).
// Safe to run twice. Never moves a finished status backwards.
// deno-lint-ignore no-explicit-any
export async function syncSigning(db: Db, row: any, doc: any, source: "webhook" | "status_check", eventAt?: Date): Promise<any> {
  const mapped = mapStatus(doc?.status);
  const now = (eventAt ?? new Date()).toISOString();
  const patch: Record<string, unknown> = { last_checked_at: new Date().toISOString() };
  let next = row.status as string;
  if (mapped && !FINAL.includes(row.status)) {
    if (FINAL.includes(mapped) || mapped === "error") next = mapped;
    else if ((RANK[mapped] ?? 0) > (RANK[row.status] ?? 0)) next = mapped;
  }
  if (next !== row.status) patch.status = next;
  if (next === "sent" && !row.sent_at) patch.sent_at = now;
  if ((next === "viewed" || next === "completed") && !row.viewed_at) patch.viewed_at = now;
  if (next === "completed") { if (!row.signed_at) patch.signed_at = now; if (!row.completed_at) patch.completed_at = now; }
  if (next === "declined" && !row.declined_at) patch.declined_at = now;
  if (next === "error") patch.error_message = String(doc?.error_message ?? doc?.status ?? "SignWell reported an error").slice(0, 500);
  const { data: updated } = await db.from("lease_signings").update(patch).eq("id", row.id).select("*").single();
  const cur = updated ?? { ...row, ...patch };
  if (source === "status_check" && next !== row.status) {
    await db.from("lease_signing_events").upsert({ signing_id: row.id, event_type: `status_${next}`, event_time: now, source }, { onConflict: "signing_id,event_type,event_time", ignoreDuplicates: true });
  }
  if (cur.status === "completed" && cur.signed_pdf_status !== "stored") await storeSignedPdf(db, cur, 4);
  return cur;
}

// Download the signed PDF (server side) and keep it in the private lease-docs bucket.
// SignWell returns 404 for a few seconds after completion; retry, and show "pending" rather than pretending it worked.
// deno-lint-ignore no-explicit-any
export async function storeSignedPdf(db: Db, row: any, tries: number): Promise<void> {
  await db.from("lease_signings").update({ signed_pdf_status: "pending" }).eq("id", row.id).neq("signed_pdf_status", "stored");
  for (let i = 0; i < tries; i++) {
    const r = await sw(db, "GET", `/documents/${row.signwell_document_id}/completed_pdf`, undefined, { binary: true });
    if (r.ok && r.bytes && r.bytes.length > 1000 && new TextDecoder().decode(r.bytes.slice(0, 5)) === "%PDF-") {
      const path = `signed-leases/${row.id}.pdf`;
      const up = await db.storage.from("lease-docs").upload(path, r.bytes, { contentType: "application/pdf", upsert: true });
      if (up.error) { console.error("signed pdf upload", up.error.message); break; }
      await db.from("lease_signings").update({ signed_pdf_status: "stored", signed_pdf_path: path, signed_pdf_at: new Date().toISOString() }).eq("id", row.id);
      return;
    }
    if (r.status !== 404 && !r.ok) console.error("completed_pdf status", r.status);
    if (i < tries - 1) await sleep(5000);
  }
  // leave it "pending": the next status check or webhook retries
}


// ---------- staff-only CORS + login check (admin or manager), used by send-lease and lease-signing ----------

const ORIGINS = [
  "https://www.stonecreekapartmentsslidell.com",
  "https://stonecreekapartmentsslidell.com",
  "https://brianreine-ai.github.io",
];
export function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
export const out = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

export async function requireManager(req: Request, db: ReturnType<typeof admin>): Promise<{ uid: string } | Response> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return out(req, { error: "Sign in first." }, 401);
  const { data: who, error } = await db.auth.getUser(token);
  if (error || !who?.user) return out(req, { error: "Sign in again." }, 401);
  const { data: role } = await db.from("staff_roles").select("role").eq("user_id", who.user.id).maybeSingle();
  if (!role || !["admin", "manager"].includes(role.role)) return out(req, { error: "Only the manager can send leases." }, 403);
  return { uid: who.user.id };
}
