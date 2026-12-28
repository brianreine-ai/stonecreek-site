// POST /functions/v1/lease-signing   (staff only: admin or manager)
// Body: { id, action: "refresh" | "link" | "pdf" | "cancel" }
//   refresh: ask SignWell for the document's current status and save it (use if a webhook was missed)
//   link:    for "embedded" leases, fetch a fresh signing link for the signer
//   cancel:  cancel a lease that is still out for signing (deletes the SignWell test document)
//   pdf:     short-lived download link for the signed PDF (also retries the download if it is still pending)
// Sends nothing to anyone.
import { admin } from "../_shared/common.ts";
import { sw, syncSigning, storeSignedPdf, out, cors, requireManager } from "../_shared/signwell.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const who = await requireManager(req, db);
  if (who instanceof Response) return who;
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return out(req, { error: "Bad request" }, 400); }
  const id = String(b.id ?? ""), action = String(b.action ?? "refresh");
  if (!UUID.test(id)) return out(req, { error: "Bad request" }, 400);
  const { data: row } = await db.from("lease_signings").select("*").eq("id", id).maybeSingle();
  if (!row) return out(req, { error: "Not found." }, 404);
  if (!row.signwell_document_id) return out(req, { error: "This lease never reached SignWell.", status: row.status }, 409);

  const got = await sw(db, "GET", `/documents/${row.signwell_document_id}`);
  if (!got.ok) { console.error("signwell get", got.status); return out(req, { error: `SignWell did not answer (${got.status}).` }, 502); }
  if (got.json?.test_mode !== true) return out(req, { error: "Refusing: that SignWell document is not a test document." }, 409);

  if (action === "cancel") {
    if (["completed", "declined", "canceled", "expired"].includes(row.status)) return out(req, { error: `This lease is already ${row.status}.` }, 409);
    const del = await sw(db, "DELETE", `/documents/${row.signwell_document_id}`);
    if (!del.ok && del.status !== 404) return out(req, { error: `SignWell did not cancel it (${del.status}).` }, 502);
    await db.from("lease_signings").update({ status: "canceled" }).eq("id", id);
    await db.from("lease_signing_events").insert({ signing_id: id, event_type: "canceled_by_staff", event_time: new Date().toISOString(), source: "system" });
    return out(req, { ok: true, status: "canceled" });
  }
  if (action === "link") {
    if (row.delivery !== "embedded") return out(req, { error: "This lease was emailed by SignWell; there is no staff link." }, 409);
    if (["completed", "declined", "canceled", "expired"].includes(row.status)) return out(req, { error: `This lease is ${row.status}.` }, 409);
    return out(req, { ok: true, signing_url: got.json?.recipients?.[0]?.embedded_signing_url ?? null });
  }

  let cur = await syncSigning(db, row, got.json, "status_check");
  if (action === "pdf") {
    if (cur.status !== "completed") return out(req, { error: "Not signed yet." }, 409);
    if (cur.signed_pdf_status !== "stored") { await storeSignedPdf(db, cur, 3); const { data: again } = await db.from("lease_signings").select("*").eq("id", id).single(); cur = again ?? cur; }
    if (cur.signed_pdf_status !== "stored" || !cur.signed_pdf_path) return out(req, { ok: true, status: cur.status, pdf: "pending" });
    const { data: url } = await db.storage.from("lease-docs").createSignedUrl(cur.signed_pdf_path, 300);
    return out(req, { ok: true, status: cur.status, pdf: "ready", url: url?.signedUrl ?? null });
  }
  return out(req, { ok: true, status: cur.status, signed_pdf_status: cur.signed_pdf_status });
});
