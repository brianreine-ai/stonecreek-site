// Shared by lease-office and lease-sign: audit logging and rebuilding the signed lease PDF.
import { admin } from "./common.ts";
import { buildLeasePdf, sha256Hex, REQUIRED_INITIALS, type InitialRecord } from "./leaseform.ts";

type Db = ReturnType<typeof admin>;
export const ip = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || null;
export const ua = (req: Request) => (req.headers.get("user-agent") ?? "").slice(0, 300) || null;
export async function logEvent(db: Db, draft_id: string, event: string, actor_user: string | null, req: Request, detail?: string) {
  await db.from("lease_draft_events").insert({ draft_id, event, actor: "staff", actor_user, ip: ip(req), user_agent: ua(req), detail: detail?.slice(0, 500) ?? null });
}
// Marks a lease draft saved from the preview site, so its signed copy is rebuilt with the revised lease wording.
export const REVIEW_MARK = "[preview-lease-review]";
export async function upload(db: Db, path: string, bytes: Uint8Array) {
  const up = await db.storage.from("lease-docs").upload(path, bytes, { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error("upload failed: " + up.error.message);
}
// Required tenant initials (preview leases only, Dec 14, 2026). Each initial is one append-only audit event:
// event "tenant_initial", actor "signer", detail JSON { key, label, initials, name }.
export const INITIAL_EVENT = "tenant_initial";
// deno-lint-ignore no-explicit-any
export function isReviewLease(ev: any[] | null | undefined): boolean {
  const lastSave = [...(ev ?? [])].reverse().find((e) => e.event === "draft_created" || e.event === "draft_edited");
  return !!lastSave?.detail?.startsWith(REVIEW_MARK);
}
// deno-lint-ignore no-explicit-any
export function initialsFromEvents(ev: any[] | null | undefined): InitialRecord[] {
  const out: InitialRecord[] = [];
  for (const e of ev ?? []) {
    if (e.event !== INITIAL_EVENT || !e.detail) continue;
    try { const j = JSON.parse(e.detail); if (j && j.key && j.initials) out.push({ key: j.key, label: j.label ?? j.key, initials: j.initials, name: j.name ?? "", at: e.at }); } catch { /* ignore */ }
  }
  return out;
}
// deno-lint-ignore no-explicit-any
export async function rebuildSigned(db: Db, row: any) {
  const { data: ev } = await db.from("lease_draft_events").select("at, event, actor, ip, user_agent, detail").eq("draft_id", row.id).order("at");
  // Latest draft_created/draft_edited decides the wording: preview saves carry REVIEW_MARK; a later live save clears it.
  const lastSave = [...(ev ?? [])].reverse().find((e) => e.event === "draft_created" || e.event === "draft_edited");
  const review = !!lastSave?.detail?.startsWith(REVIEW_MARK);
  const requiredInitials = review ? initialsFromEvents(ev) : null;
  const bytes = await buildLeasePdf(row, { requiredInitials, review, test: row.is_test, docId: row.id, docHash: row.document_sha256, audit: ev ?? [], signature: {
    signature_kind: row.signature_kind, signature_name: row.signature_name, signature_image: row.signature_image, signed_at: row.signed_at,
    signer_ip: row.signer_ip, signer_email: row.signer_email, signer_user_agent: row.signer_user_agent,
    countersign_name: row.countersign_name, countersigned_at: row.countersigned_at } });
  const path = `written-leases/${row.id}/signed.pdf`;
  await upload(db, path, bytes);
  const sha = await sha256Hex(bytes);
  await db.from("lease_drafts").update({ signed_pdf_path: path, signed_pdf_sha256: sha }).eq("id", row.id);
  return { path, sha };
}

