// POST /functions/v1/signwell-webhook   (called by SignWell; verify_jwt = false, protected by the event hash)
// SignWell posts document events (created, sent, viewed, signed, completed, declined...). We
//   1. verify the hash: HMAC-SHA256("{type}@{time}") keyed with the webhook id (kept in Supabase Vault),
//   2. ignore documents we did not create and anything that is not a TEST document,
//   3. record the event (the same event twice is harmless),
//   4. answer 200 quickly, then in the background re-read the document from SignWell (the trusted source),
//      save its status on the lease_signings row, and download + store the signed PDF when it is completed.
import { admin, background } from "../_shared/common.ts";
import { secret, sw, syncSigning } from "../_shared/signwell.ts";

const ok = (body: unknown = { ok: true }, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function hmacHex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok({ error: "Method not allowed" }, 405);
  const raw = await req.text();
  if (raw.length > 400_000) return ok({ error: "Too large" }, 413);
  // deno-lint-ignore no-explicit-any
  let p: any;
  try { p = JSON.parse(raw); } catch { return ok({ error: "Bad request" }, 400); }
  const ev = p?.event;
  if (!ev || typeof ev.type !== "string" || ev.time == null || typeof ev.hash !== "string") return ok({ error: "Bad request" }, 400);

  const db = admin();
  const webhookId = await secret(db, "signwell_webhook_id");
  if (!webhookId) { console.error("webhook id not set up"); return ok({ error: "Not ready" }, 503); }
  const expected = await hmacHex(webhookId, `${ev.type}@${ev.time}`);
  if (!same(expected, ev.hash)) return ok({ error: "Bad signature" }, 401);

  const docId = p?.data?.object?.id;
  if (typeof docId !== "string") return ok({ ok: true, ignored: "no document" });
  const { data: row } = await db.from("lease_signings").select("*").eq("signwell_document_id", docId).maybeSingle();
  if (!row) return ok({ ok: true, ignored: "not ours" });

  const when = new Date(Number(ev.time) * 1000);
  const at = isNaN(when.getTime()) ? new Date() : when;
  await db.from("lease_signing_events").upsert(
    { signing_id: row.id, event_type: String(ev.type).slice(0, 60), event_time: at.toISOString(), source: "webhook", signer_email: ev.related_signer?.email ? String(ev.related_signer.email).slice(0, 200) : null },
    { onConflict: "signing_id,event_type,event_time", ignoreDuplicates: true },
  );

  background((async () => {
    try {
      const got = await sw(db, "GET", `/documents/${docId}`);
      if (!got.ok || got.json?.test_mode !== true) { console.error("webhook refetch", got.status); return; }
      await syncSigning(db, row, got.json, "webhook", at);
    } catch (e) { console.error("webhook sync failed", e instanceof Error ? e.message : "unknown"); }
  })());
  return ok();
});
