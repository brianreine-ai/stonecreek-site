// POST /functions/v1/lease-sign   (public: the signer has no login; the secret link token is the key; verify_jwt = false)
// Body: { token, action: "view" | "pdf" | "sign" | "decline", ... }
//   view     lease summary + marks it opened
//   pdf      short-lived link to the lease PDF (signed copy once signed)
//   sign     { signature_kind: "typed"|"drawn", signature_name, signature_image? (PNG data URL), consent: true }
//   decline  { reason }
// Records time, IP and browser for every step. Returns only this one lease; no other tenant data.
import { admin, looksSensitive } from "../_shared/common.ts";
import { sha256Hex, REQUIRED_INITIALS } from "../_shared/leaseform.ts";
import { rebuildSigned, isReviewLease, INITIAL_EVENT } from "../_shared/leasebuild.ts";

const ORIGINS = ["https://www.stonecreekapartmentsslidell.com", "https://stonecreekapartmentsslidell.com", "https://brianreine-ai.github.io"];
const cors = (req: Request) => { const o = req.headers.get("origin") ?? ""; return { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0], "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" }; };
const out = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });
const ip = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || null;
const ua = (req: Request) => (req.headers.get("user-agent") ?? "").slice(0, 300) || null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return out(req, { error: "Bad request" }, 400); }
  const token = String(b.token ?? "");
  if (!/^[0-9a-f]{64}$/.test(token)) return out(req, { error: "This signing link is not valid." }, 404);
  const db = admin();
  const { data: row } = await db.from("lease_drafts").select("*").eq("token_hash", await sha256Hex(token)).maybeSingle();
  if (!row) return out(req, { error: "This signing link is not valid or was replaced by a newer one. Please contact the office." }, 404);
  if (row.status === "canceled") return out(req, { error: "This lease was canceled by the office." }, 410);
  if (row.token_expires_at && new Date(row.token_expires_at) < new Date() && row.status !== "signed") return out(req, { error: "This signing link has expired. Please contact the office." }, 410);
  const action = String(b.action ?? "view");
  const log = (event: string, detail?: string) => db.from("lease_draft_events").insert({ draft_id: row.id, event, actor: "signer", ip: ip(req), user_agent: ua(req), detail: detail?.slice(0, 500) ?? null });
  const summary = (r: any) => ({ unit_label: r.unit_label, signer_name: r.signer_name, start_date: r.start_date, end_date: r.end_date, monthly_rent: r.monthly_rent,
    security_deposit: r.security_deposit, status: r.status, is_test: r.is_test, signed_at: r.signed_at, signature_name: r.signature_name, countersigned_at: r.countersigned_at, kind: r.kind });

  // Preview leases (saved from the preview site) need the seven required tenant initials; live leases are unchanged.
  const reviewLease = async () => {
    const { data: ev } = await db.from("lease_draft_events").select("at, event, detail").eq("draft_id", row.id).order("at");
    return isReviewLease(ev);
  };

  if (action === "view") {
    if (row.status === "sent") {
      await db.from("lease_drafts").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", row.id).eq("status", "sent");
      row.status = "viewed";
    }
    await log("opened_by_signer");
    const review = await reviewLease();
    return out(req, { ok: true, lease: summary(row), ...(review ? { review: true, required_initials: REQUIRED_INITIALS } : {}) });
  }
  if (action === "pdf") {
    const path = row.status === "signed" && row.signed_pdf_path ? row.signed_pdf_path : row.draft_pdf_path;
    if (!path) return out(req, { error: "The lease PDF is not ready." }, 404);
    const { data: url } = await db.storage.from("lease-docs").createSignedUrl(path, 300);
    await log(row.status === "signed" ? "signed_copy_opened_by_signer" : "lease_read_by_signer");
    return out(req, { ok: true, url: url?.signedUrl ?? null, signed: row.status === "signed" });
  }
  if (action === "sign") {
    if (row.status === "signed") return out(req, { ok: true, lease: summary(row), already: true });
    if (!["sent", "viewed"].includes(row.status)) return out(req, { error: `This lease cannot be signed (${row.status}).` }, 409);
    if (b.consent !== true) return out(req, { error: "Please tick the box agreeing to sign electronically." }, 400);
    const kind = b.signature_kind === "drawn" ? "drawn" : "typed";
    const name = String(b.signature_name ?? "").trim().slice(0, 120);
    if (name.length < 2) return out(req, { error: "Type your full name." }, 400);
    if (looksSensitive(name)) return out(req, { error: "Please type your name only." }, 400);
    // Preview lease: every required clause must be initialed before the lease can be signed.
    const review = await reviewLease();
    const given: Record<string, string> = {};
    if (review) {
      const ini = (b.initials && typeof b.initials === "object") ? b.initials as Record<string, unknown> : {};
      const missing: string[] = [];
      for (const r of REQUIRED_INITIALS) {
        const v = String(ini[r.key] ?? "").trim().slice(0, 8);
        if (!/^[A-Za-z][A-Za-z.\-]*$/.test(v)) missing.push(r.label); else given[r.key] = v.toUpperCase();
      }
      if (missing.length) return out(req, { error: "Please initial every required clause before signing: " + missing.join("; ") + ".", missing_initials: missing }, 400);
    }
    let image: string | null = null;
    if (kind === "drawn") {
      const img = String(b.signature_image ?? "");
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 400_000) return out(req, { error: "Please draw your signature again." }, 400);
      image = img;
    }
    const signed_at = new Date().toISOString();
    const { data: upd } = await db.from("lease_drafts").update({ status: "signed", signed_at, signature_kind: kind, signature_name: name, signature_image: image, signer_ip: ip(req), signer_user_agent: ua(req) })
      .eq("id", row.id).in("status", ["sent", "viewed"]).select("*").maybeSingle();
    if (!upd) return out(req, { error: "This lease was already signed or changed. Reload the page." }, 409);
    if (review) {
      const rows = REQUIRED_INITIALS.map((r) => ({ draft_id: row.id, at: signed_at, event: INITIAL_EVENT, actor: "signer", ip: ip(req), user_agent: ua(req),
        detail: JSON.stringify({ key: r.key, label: r.label, initials: given[r.key], name }).slice(0, 500) }));
      const { error: iniErr } = await db.from("lease_draft_events").insert(rows);
      if (iniErr) console.error("tenant_initial", iniErr.message);
    }
    await log("signed", `${kind} signature "${name}"; agreed to sign electronically`);
    try { await rebuildSigned(db, upd); } catch (e) { console.error("signed pdf", e instanceof Error ? e.message : e); }
    // keep the signed copy with the unit's lease files so staff can open it from the unit page
    const { data: after } = await db.from("lease_drafts").select("signed_pdf_path").eq("id", row.id).single();
    if (after?.signed_pdf_path && row.unit_id) {
      const { data: cur } = await db.from("leases").select("id").eq("unit_id", row.unit_id).eq("is_current", true).limit(1).maybeSingle();
      const { error: docErr } = await db.from("lease_documents").insert({ property_id: row.property_id, unit_id: row.unit_id, lease_id: row.kind === "renewal" ? cur?.id ?? null : null, kind: "signed_lease",
        storage_path: after.signed_pdf_path, file_name: `${row.is_test ? "TEST " : ""}Signed lease - ${row.unit_label} - ${row.signer_name} (${signed_at.slice(0, 10)}).pdf`,
        });
      if (docErr) console.error("lease_documents", docErr.message);
    }
    await db.from("lease_draft_events").insert({ draft_id: row.id, event: "signed_copy_stored", actor: "system", detail: after?.signed_pdf_path ?? "not stored" });
    return out(req, { ok: true, lease: summary({ ...upd, status: "signed" }) });
  }
  if (action === "decline") {
    if (!["sent", "viewed"].includes(row.status)) return out(req, { error: `This lease cannot be declined (${row.status}).` }, 409);
    const reason = String(b.reason ?? "").trim().slice(0, 300);
    await db.from("lease_drafts").update({ status: "declined", declined_at: new Date().toISOString(), decline_reason: reason || null }).eq("id", row.id);
    await log("declined", reason);
    return out(req, { ok: true });
  }
  return out(req, { error: "Unknown action" }, 400);
});
