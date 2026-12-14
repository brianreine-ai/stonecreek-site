// POST /functions/v1/lease-office   (staff only: admin or manager; checks the login itself)
// Body: { action, ... }
//   options                      units, approved applications and current residents to start a lease from
//   save    { id?, ...fields }   create or update a DRAFT lease (draft PDF rebuilt)
//   pdf     { id, which }        short-lived link to the draft or signed PDF
//   send    { id, delivery }     make a signing link; delivery "email" sends it ONLY to a test address, "link" returns it to staff
//   countersign { id, name }     office signs after the resident signed; signed PDF rebuilt
//   cancel  { id }               cancel a draft or a lease still out for signing
//   delete  { id }               delete a draft that was never sent
//   audit   { id }               audit trail rows
// Never sends to a real resident: email delivery is refused unless the address is breine+...@mail.grokbot.com or @example.com.
import { admin, isPreviewRequest, looksSensitive } from "../_shared/common.ts";
import { buildLeasePdf, sha256Hex } from "../_shared/leaseform.ts";

const ORIGINS = ["https://www.stonecreekapartmentsslidell.com", "https://stonecreekapartmentsslidell.com", "https://brianreine-ai.github.io"];
const SIGN_BASE: Record<string, string> = {
  "https://brianreine-ai.github.io": "https://brianreine-ai.github.io/stonecreek-preview/lease-sign/",
  "https://www.stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/lease-sign/",
  "https://stonecreekapartmentsslidell.com": "https://www.stonecreekapartmentsslidell.com/lease-sign/",
};
const cors = (req: Request) => { const o = req.headers.get("origin") ?? ""; return { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0], "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" }; };
const out = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isTestAddress = (e: string) => /^breine\+[a-z0-9._-]+@mail\.grokbot\.com$/i.test(e) || /^[^@\s]+@example\.com$/i.test(e);
const ip = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || null;
const ua = (req: Request) => (req.headers.get("user-agent") ?? "").slice(0, 300) || null;
const num = (v: unknown, dflt: number, max = 100000) => { if (v === undefined || v === null || v === "") return dflt; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 100) / 100 : NaN; };

import { logEvent, rebuildSigned, upload, REVIEW_MARK } from "../_shared/leasebuild.ts";
async function sendMail(to: string, subject: string, text: string, html: string) {
  const user = Deno.env.get("ALERT_SMTP_USER"), pass = Deno.env.get("ALERT_SMTP_PASS");
  if (!user || !pass) throw new Error("mail sender not set up");
  const { SMTPClient } = await import("https://deno.land/x/denomailer@1.6.0/mod.ts");
  const client = new SMTPClient({ connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: pass } } });
  const send = client.send({ from: `Stone Creek Apartments <${user}>`, to, subject, content: text, html });
  await Promise.race([send, new Promise((_, rej) => setTimeout(() => rej(new Error("SMTP timeout")), 20000))]);
  try { await client.close(); } catch { /* ignore */ }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return out(req, { error: "Sign in first." }, 401);
  const { data: who, error: authErr } = await db.auth.getUser(token);
  if (authErr || !who?.user) return out(req, { error: "Sign in again." }, 401);
  const uid = who.user.id;
  const { data: role } = await db.from("staff_roles").select("role, display_name").eq("user_id", uid).maybeSingle();
  if (!role || !["admin", "manager", "staff_owner_view"].includes(role.role)) return out(req, { error: "Only the office manager and admins can write leases." }, 403);
  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return out(req, { error: "Bad request" }, 400); }
  const action = String(b.action ?? "");
  const origin = req.headers.get("origin") ?? "";

  if (action === "options") {
    const [units, apps, res] = await Promise.all([
      db.from("units").select("id, building, unit_number, floor_plan, market_rent, status, property_id").order("building").order("unit_number").limit(400),
      db.from("applications").select("id, application_no, full_name, email, move_in_date, offered_unit_id, status").in("status", ["approved", "screening", "in_review", "new"]).order("created_at", { ascending: false }).limit(100),
      db.from("lease_residents").select("resident_id, role, residents(full_name, resident_contacts(kind, value)), leases!inner(id, unit_id, lease_rent, deposit_held, end_date, is_current)").eq("leases.is_current", true).eq("role", "primary").limit(500),
    ]);
    return out(req, { ok: true, units: units.data ?? [], applications: apps.data ?? [], residents: (res.data ?? []).map((x: any) => ({ resident_id: x.resident_id, name: x.residents?.full_name ?? "", email: ((x.residents?.resident_contacts ?? []).find((c: any) => c.kind === "email") ?? {}).value ?? "", unit_id: x.leases?.unit_id, rent: x.leases?.lease_rent, deposit: x.leases?.deposit_held, end_date: x.leases?.end_date, lease_id: x.leases?.id })) });
  }

  if (action === "save") {
    const id = b.id ? String(b.id) : null;
    if (id && !UUID.test(id)) return out(req, { error: "Bad request" }, 400);
    const unit_id = String(b.unit_id ?? "");
    if (!UUID.test(unit_id)) return out(req, { error: "Pick the apartment." }, 400);
    const signer_name = String(b.signer_name ?? "").trim().slice(0, 120);
    const signer_email = String(b.signer_email ?? "").trim().toLowerCase();
    if (signer_name.length < 2) return out(req, { error: "Type the resident's name." }, 400);
    if (!EMAIL.test(signer_email)) return out(req, { error: "Type a valid email for the signer." }, 400);
    const start = String(b.start_date ?? ""), end = String(b.end_date ?? ""), lease_date = String(b.lease_date ?? "") || new Date().toISOString().slice(0, 10);
    if (!DATE.test(start) || !DATE.test(end) || end <= start) return out(req, { error: "Check the start and end dates." }, 400);
    if (!DATE.test(lease_date)) return out(req, { error: "Check the lease date." }, 400);
    const monthly_rent = num(b.monthly_rent, NaN), security_deposit = num(b.security_deposit, 0);
    const nonrefundable_deposit = num(b.nonrefundable_deposit, 200), prorate_amount = num(b.prorate_amount, 0), termination_fee = num(b.termination_fee, 1750);
    if (!(monthly_rent > 0) || [security_deposit, nonrefundable_deposit, prorate_amount, termination_fee].some((x) => Number.isNaN(x))) return out(req, { error: "Check the rent and deposit amounts." }, 400);
    const occupants = (Array.isArray(b.occupants) ? b.occupants : []).slice(0, 12).map((o: any) => ({ name: String(o?.name ?? "").trim().slice(0, 80), relationship: String(o?.relationship ?? "").trim().slice(0, 40) })).filter((o: any) => o.name);
    const max_occupants = b.max_occupants ? Math.min(20, Math.max(1, Number(b.max_occupants) || 1)) : Math.max(1, occupants.length);
    const allText = [signer_name, signer_email, ...occupants.map((o: any) => o.name + " " + o.relationship)].join(" ");
    if (looksSensitive(allText)) return out(req, { error: "Please remove any Social Security, ID, bank or card numbers. We never ask for them." }, 400);
    const { data: unit } = await db.from("units").select("id, building, unit_number, property_id").eq("id", unit_id).maybeSingle();
    if (!unit) return out(req, { error: "Apartment not found." }, 404);
    // Whole-house properties (Cold Water Creek, Frank Pichon, Sawmill Road, Sugarmill) store the name as the unit number.
    // Same rule as SC.unitLabel on the staff pages: 3-digit buildings with 2-digit unit numbers show as 404-05, others as the unit number.
    const bld = String(unit.building), un = String(unit.unit_number);
    const whole = !/^\d+$/.test(un);
    const bm = /^(\d{3}) /.exec(bld);
    const unit_label = (whole ? bld : (bm && /^\d{1,2}$/.test(un)) ? `${bm[1]}-${un}` : un).slice(0, 60);
    const premises = (whole ? bld : /^Building 10$/i.test(bld) ? `${un} Joseph Street` : `${bld}, #${un}`).slice(0, 120);
    const bldg = String(unit.building).replace(/ Joseph Street$/, "").slice(0, 30), unit_no = String(unit.unit_number).slice(0, 30);
    const application_id = b.application_id && UUID.test(String(b.application_id)) ? String(b.application_id) : null;
    const resident_id = b.resident_id && UUID.test(String(b.resident_id)) ? String(b.resident_id) : null;
    const fields = { property_id: unit.property_id, unit_id, application_id, resident_id, kind: b.kind === "renewal" ? "renewal" : "new", unit_label, premises, bldg, unit_no,
      signer_name, signer_email, lease_date, start_date: start, end_date: end, monthly_rent, security_deposit, nonrefundable_deposit, prorate_amount, termination_fee, occupants, max_occupants,
      is_test: isTestAddress(signer_email) };
    let row: any;
    if (id) {
      const { data: cur } = await db.from("lease_drafts").select("id, status").eq("id", id).maybeSingle();
      if (!cur) return out(req, { error: "Lease not found." }, 404);
      if (cur.status !== "draft") return out(req, { error: "Only a draft can be edited. Cancel it and write a new one." }, 409);
      const { data, error } = await db.from("lease_drafts").update(fields).eq("id", id).select("*").single();
      if (error) { console.error("draft update", error.message); return out(req, { error: "Could not save the draft." }, 500); }
      row = data;
    } else {
      const { data, error } = await db.from("lease_drafts").insert({ ...fields, created_by: uid }).select("*").single();
      if (error) { console.error("draft insert", error.message); return out(req, { error: "Could not save the draft." }, 500); }
      row = data;
    }
    // Preview site only (Dec 14, 2026 lease review): drafts saved from the preview get the revised wording. Live keeps the office form.
    const review = isPreviewRequest(req);
    const bytes = await buildLeasePdf(row, { test: row.is_test, docId: row.id, review });
    const path = `written-leases/${row.id}/draft.pdf`;
    await upload(db, path, bytes);
    const document_sha256 = await sha256Hex(bytes);
    await db.from("lease_drafts").update({ draft_pdf_path: path, document_sha256 }).eq("id", row.id);
    await logEvent(db, row.id, id ? "draft_edited" : "draft_created", uid, req, `${review ? REVIEW_MARK + " " : ""}${row.unit_label} - ${row.signer_name}`);
    return out(req, { ok: true, id: row.id, is_test: row.is_test });
  }

  const id = String(b.id ?? "");
  if (!UUID.test(id)) return out(req, { error: "Bad request" }, 400);
  const { data: row } = await db.from("lease_drafts").select("*").eq("id", id).maybeSingle();
  if (!row) return out(req, { error: "Lease not found." }, 404);

  if (action === "pdf") {
    const path = b.which === "signed" ? row.signed_pdf_path : (row.signed_pdf_path && b.which !== "draft" ? row.signed_pdf_path : row.draft_pdf_path);
    if (!path) return out(req, { error: "No PDF yet." }, 404);
    const { data: url } = await db.storage.from("lease-docs").createSignedUrl(path, 300);
    await logEvent(db, id, "pdf_opened_by_staff", uid, req, path.endsWith("signed.pdf") ? "signed copy" : "draft");
    return out(req, { ok: true, url: url?.signedUrl ?? null });
  }
  if (action === "audit") {
    const { data } = await db.from("lease_draft_events").select("at, event, actor, ip, user_agent, detail").eq("draft_id", id).order("at");
    return out(req, { ok: true, events: data ?? [] });
  }
  if (action === "send") {
    if (!["draft", "sent", "viewed"].includes(row.status)) return out(req, { error: `This lease is ${row.status}.` }, 409);
    const delivery = b.delivery === "email" ? "email" : "link";
    if (delivery === "email" && !isTestAddress(row.signer_email)) return out(req, { error: "Emailing leases is limited to test addresses (breine+...@mail.grokbot.com) until Brian approves sending to residents. Use 'Get signing link' instead." }, 403);
    const raw = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const token_hash = await sha256Hex(raw);
    const expires = new Date(Date.now() + 14 * 86400_000).toISOString();
    const link = (SIGN_BASE[origin] ?? SIGN_BASE["https://brianreine-ai.github.io"]) + "?t=" + raw;
    await db.from("lease_drafts").update({ token_hash, token_expires_at: expires, status: row.status === "draft" ? "sent" : row.status, sent_at: new Date().toISOString(), sent_count: (row.sent_count ?? 0) + 1 }).eq("id", id);
    if (delivery === "email") {
      const subj = `${row.is_test ? "TEST: " : ""}Your Stone Creek Apartments lease for ${row.unit_label} is ready to sign`;
      const text = `Hello ${row.signer_name},\n\nYour lease for ${row.unit_label}, Stone Creek Apartments, is ready for you to review and sign online.\n\nOpen your lease: ${link}\n\nThe link works for 14 days.${row.is_test ? "\n\nThis is a TEST with a dummy tenant. It is not a binding lease." : ""}\n\nStone Creek Apartments\n400 Joseph St, Slidell, LA 70458\n(985) 781-0149\n`;
      const html = `<p>Hello ${row.signer_name.replace(/</g, "")},</p><p>Your lease for ${row.unit_label}, Stone Creek Apartments, is ready for you to review and sign online.</p><p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#1d4f91;color:#fff;text-decoration:none;border-radius:6px">Review and sign your lease</a></p><p>The link works for 14 days.</p>${row.is_test ? "<p><strong>This is a TEST with a dummy tenant. It is not a binding lease.</strong></p>" : ""}<p>Stone Creek Apartments<br>400 Joseph St, Slidell, LA 70458<br>(985) 781-0149</p>`;
      try { await sendMail(row.signer_email, subj, text, html); }
      catch (e) { await logEvent(db, id, "email_failed", uid, req, e instanceof Error ? e.message : "unknown"); return out(req, { error: "The signing link was made, but the email could not be sent. Use 'Get signing link'.", signing_url: link }, 502); }
      await logEvent(db, id, row.sent_count ? "resent_by_email" : "sent_by_email", uid, req, `to ${row.signer_email}`);
      return out(req, { ok: true, delivery, emailed: row.signer_email, signing_url: link });
    }
    await logEvent(db, id, row.sent_count ? "new_signing_link" : "sent_by_link", uid, req, "link given to staff; no email sent");
    return out(req, { ok: true, delivery, signing_url: link });
  }
  if (action === "countersign") {
    if (row.status !== "signed") return out(req, { error: "The resident has not signed yet." }, 409);
    const name = String(b.name ?? role.display_name ?? "").trim().slice(0, 80);
    if (name.length < 2) return out(req, { error: "Type the office signer's name." }, 400);
    await db.from("lease_drafts").update({ countersigned_at: new Date().toISOString(), countersigned_by: uid, countersign_name: name }).eq("id", id);
    await logEvent(db, id, "countersigned", uid, req, name);
    const { data: again } = await db.from("lease_drafts").select("*").eq("id", id).single();
    await rebuildSigned(db, again);
    return out(req, { ok: true });
  }
  if (action === "cancel") {
    if (!["draft", "sent", "viewed"].includes(row.status)) return out(req, { error: `This lease is ${row.status}.` }, 409);
    await db.from("lease_drafts").update({ status: "canceled", token_hash: null }).eq("id", id);
    await logEvent(db, id, "canceled", uid, req);
    return out(req, { ok: true });
  }
  if (action === "delete") {
    if (row.status !== "draft") return out(req, { error: "Only a draft that was never sent can be deleted." }, 409);
    if (row.draft_pdf_path) await db.storage.from("lease-docs").remove([row.draft_pdf_path]);
    await db.from("lease_drafts").delete().eq("id", id);
    return out(req, { ok: true });
  }
  return out(req, { error: "Unknown action" }, 400);
});
