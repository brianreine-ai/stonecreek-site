// POST /functions/v1/submit-bill   (signed-in staff only: owner, admin, manager, staff_owner_view; checks the login itself)
// Preview "Enter bill" form (Dec 14, 2026). Saves the bill in public.bills_submitted, then delivers it, signed, to the
// office webhook for approval. Nothing posts to QuickBooks.
// Deliveries are HELD (delivery_status stays 'pending') unless bill_webhook_settings.enabled is true, or the
// function env BILL_WEBHOOK_ENABLED is exactly "true".
// Signing secret: function env BILL_WEBHOOK_SECRET, else Vault secret 'bill_webhook_secret' (service role only).
// Header: X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
// QuickBooks codes (Dec 14, 2026): vendor, account, class and terms are QuickBooks Ids picked from the bill_qbo_* lists.
// The server looks each Id up and stores the QuickBooks Id + name; unknown Ids are refused.
// Body: { action: "submit", vendor_id, account_id, class_id?, terms_id?, amount, bill_date, due_date?, property: "stone_creek"|"ost",
//         invoice_number?, memo?, attachment_path?, attachment_name?, attachment_link? }
//    or { action: "deliver", id }  (Brian only: send a held bill once deliveries are enabled)
import { admin, looksSensitive } from "../_shared/common.ts";
import { signBody } from "./sign.ts";

const WEBHOOK_URL = "https://api2.cursor.sh/automations/webhook/90ea2a39-f3ed-53fe-b623-fb67eb0a6bd9";
const SIGNED_URL_SECONDS = 15 * 60;
const OWNER_UID = "5654860c-1ff1-4379-92ea-543f24176b29";
const OWNER_EMAIL = "brian@stonecreekapartmentsslidell.com";
const ORIGINS = ["https://www.stonecreekapartmentsslidell.com", "https://stonecreekapartmentsslidell.com", "https://brianreine-ai.github.io"];
const cors = (req: Request) => { const o = req.headers.get("origin") ?? ""; return { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0], "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" }; };
const out = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROP: Record<string, string> = { stone_creek: "Stone Creek Apartments", ost: "Old Spanish Trail Mini Storage" };

const str = (v: unknown, max: number): string | null => { if (typeof v !== "string") return null; const t = v.trim(); return t === "" ? null : t.slice(0, max); };
const validDate = (s: string) => DATE.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));

// deno-lint-ignore no-explicit-any
async function deliveriesEnabled(db: any): Promise<boolean> {
  if (Deno.env.get("BILL_WEBHOOK_ENABLED") === "true") return true;
  const { data } = await db.from("bill_webhook_settings").select("enabled").eq("id", true).maybeSingle();
  return data?.enabled === true;
}
// deno-lint-ignore no-explicit-any
async function signingSecret(db: any): Promise<string | null> {
  const env = Deno.env.get("BILL_WEBHOOK_SECRET");
  if (env) return env;
  const { data, error } = await db.rpc("get_bill_webhook_secret");
  return error || !data ? null : String(data);
}

// deno-lint-ignore no-explicit-any
async function deliver(db: any, row: any): Promise<string> {
  if (!(await deliveriesEnabled(db))) {
    await db.from("bills_submitted").update({ delivery_status: "pending", delivery_error: "held: deliveries not enabled yet", updated_at: new Date().toISOString() }).eq("id", row.id);
    return "pending";
  }
  const secret = await signingSecret(db);
  let attachment_url: string | null = null, attachment_url_expires_at: string | null = null;
  if (row.attachment_path) {
    const { data: s } = await db.storage.from("bill-files").createSignedUrl(row.attachment_path, SIGNED_URL_SECONDS);
    if (s?.signedUrl) { attachment_url = s.signedUrl; attachment_url_expires_at = new Date(Date.now() + SIGNED_URL_SECONDS * 1000).toISOString(); }
  }
  const payload = {
    event: "bill.submitted",
    id: row.id,
    bill_no: row.bill_no,
    vendor: row.vendor,
    qbo_vendor: row.qbo_vendor_id ? { id: row.qbo_vendor_id, name: row.qbo_vendor_name } : null,
    amount: Number(row.amount),
    bill_date: row.bill_date,
    due_date: row.due_date,
    expense_account: row.expense_account,
    qbo_account: row.qbo_account_id ? { id: row.qbo_account_id, name: row.qbo_account_name } : null,
    qbo_class: row.qbo_class_id ? { id: row.qbo_class_id, name: row.qbo_class_name } : null,
    qbo_terms: row.qbo_terms_id ? { id: row.qbo_terms_id, name: row.qbo_terms_name } : null,
    property: row.property,
    property_name: PROP[row.property] ?? row.property,
    invoice_number: row.invoice_number,
    memo: row.memo,
    attachment_url,
    attachment_url_expires_at,
    attachment_name: row.attachment_name,
    attachment_link: row.attachment_link,
    submitted_by: { id: row.submitted_by, email: row.submitted_by_email, name: row.submitted_by_name, role: row.submitted_by_role },
    submitted_at: row.created_at,
    is_preview: row.is_preview,
  };
  const raw = JSON.stringify(payload);
  const attempts = (row.delivery_attempts ?? 0) + 1;
  if (!secret) {
    await db.from("bills_submitted").update({ delivery_status: "failed", delivery_attempts: attempts, delivery_error: "signing secret not set", updated_at: new Date().toISOString() }).eq("id", row.id);
    return "failed";
  }
  let status = "failed", http: number | null = null, err: string | null = null;
  try {
    const sig = await signBody(secret, raw);
    const r = await fetch(WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json", "X-Signature": sig }, body: raw, signal: AbortSignal.timeout(15000) });
    http = r.status;
    if (r.ok) status = "sent"; else err = "webhook answered HTTP " + r.status;
    await r.body?.cancel();
  } catch (e) {
    err = "delivery error: " + String((e as Error)?.name ?? "unknown");
  }
  await db.from("bills_submitted").update({
    delivery_status: status, delivery_attempts: attempts, delivery_http_status: http, delivery_error: err,
    delivered_at: status === "sent" ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
  }).eq("id", row.id);
  return status;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === (Deno.env.get("SUPABASE_ANON_KEY") ?? "#")) return out(req, { error: "Sign in first." }, 401);
  const { data: who, error: authErr } = await db.auth.getUser(token);
  if (authErr || !who?.user) return out(req, { error: "Sign in again." }, 401);
  const uid = who.user.id;
  const email = String(who.user.email ?? "").toLowerCase();
  const isOwner = uid === OWNER_UID && email === OWNER_EMAIL;
  const { data: roleRow } = await db.from("staff_roles").select("role, display_name").eq("user_id", uid).maybeSingle();
  const role: string | null = roleRow?.role ?? null;
  const allowed = isOwner || ["admin", "manager", "staff_owner_view"].includes(role ?? "");
  if (!allowed) return out(req, { error: "You do not have permission to enter bills." }, 403);

  const rawIn = await req.text();
  if (rawIn.length > 10_000) return out(req, { error: "Too large" }, 413);
  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = JSON.parse(rawIn); } catch { return out(req, { error: "Bad request" }, 400); }
  const action = String(b.action ?? "submit");

  if (action === "deliver") {
    if (!isOwner) return out(req, { error: "Only the owner can send held bills." }, 403);
    const id = String(b.id ?? "");
    if (!UUID.test(id)) return out(req, { error: "Bad request" }, 400);
    const { data: row } = await db.from("bills_submitted").select("*").eq("id", id).maybeSingle();
    if (!row) return out(req, { error: "Bill not found." }, 404);
    if (row.delivery_status === "sent") return out(req, { ok: true, delivery_status: "sent" });
    return out(req, { ok: true, delivery_status: await deliver(db, row) });
  }
  if (action !== "submit") return out(req, { error: "Bad request" }, 400);

  const vendor_id = str(b.vendor_id, 40);
  const account_id = str(b.account_id, 40);
  let class_id = str(b.class_id, 40);
  const terms_id = str(b.terms_id, 40);
  const amount = Math.round(Number(b.amount) * 100) / 100;
  const bill_date = String(b.bill_date ?? "");
  const due_date = str(b.due_date, 10);
  const property = String(b.property ?? "");
  const attachment_link = str(b.attachment_link, 1000);
  const attachment_path = str(b.attachment_path, 400);
  if (!PROP[property]) return out(req, { error: "Pick the property." }, 400);
  if (!vendor_id) return out(req, { error: "Pick the vendor from the QuickBooks list." }, 400);
  if (!account_id) return out(req, { error: "Pick the expense account from the QuickBooks list." }, 400);
  const { data: vrow } = await db.from("bill_qbo_vendors").select("id, name").eq("id", vendor_id).maybeSingle();
  if (!vrow) return out(req, { error: "That vendor is not in the QuickBooks list. Pick it from the list." }, 400);
  const { data: arow } = await db.from("bill_qbo_accounts").select("id, name").eq("id", account_id).maybeSingle();
  if (!arow) return out(req, { error: "That account is not in the QuickBooks list. Pick it from the list." }, 400);
  if (!class_id) {
    const { data: dc } = await db.from("bill_qbo_classes").select("id").eq("default_for_property", property).maybeSingle();
    class_id = dc?.id ?? null;
  }
  const { data: crow } = class_id ? await db.from("bill_qbo_classes").select("id, name").eq("id", class_id).maybeSingle() : { data: null };
  if (!crow) return out(req, { error: "Pick the class from the QuickBooks list." }, 400);
  let trow: { id: string; name: string } | null = null;
  if (terms_id) {
    const { data: t } = await db.from("bill_qbo_terms").select("id, name").eq("id", terms_id).maybeSingle();
    if (!t) return out(req, { error: "Pick the terms from the QuickBooks list." }, 400);
    trow = t;
  }
  const vendor: string = vrow.name;
  if (!Number.isFinite(amount) || amount <= 0 || amount >= 100000000) return out(req, { error: "Type the bill amount." }, 400);
  if (!validDate(bill_date)) return out(req, { error: "Pick the bill date." }, 400);
  if (due_date && !validDate(due_date)) return out(req, { error: "The due date is not a date." }, 400);
  if (attachment_link && !/^https?:\/\/[^\s]+$/i.test(attachment_link)) return out(req, { error: "The attachment link must start with http:// or https://." }, 400);
  if (attachment_path) {
    if (!attachment_path.startsWith(uid + "/") || attachment_path.includes("..")) return out(req, { error: "The attachment could not be used." }, 400);
    const parts = attachment_path.split("/");
    const { data: files } = await db.storage.from("bill-files").list(parts.slice(0, -1).join("/"), { search: parts[parts.length - 1] });
    // deno-lint-ignore no-explicit-any
    if (!(files ?? []).some((f: any) => f.name === parts[parts.length - 1])) return out(req, { error: "The attachment did not finish uploading. Try again." }, 400);
  }
  if (looksSensitive([b.invoice_number, b.memo, attachment_link].map((x) => String(x ?? "")).join(" "))) {
    return out(req, { error: "Please remove any Social Security, ID, bank or card numbers. We never ask for them here." }, 400);
  }

  const origin = req.headers.get("origin") ?? "";
  const row = {
    vendor, amount, bill_date, due_date,
    expense_account: arow.name,
    qbo_vendor_id: vrow.id, qbo_vendor_name: vrow.name,
    qbo_account_id: arow.id, qbo_account_name: arow.name,
    qbo_class_id: crow.id, qbo_class_name: crow.name,
    qbo_terms_id: trow?.id ?? null, qbo_terms_name: trow?.name ?? null,
    property,
    invoice_number: str(b.invoice_number, 100),
    memo: str(b.memo, 2000),
    attachment_path,
    attachment_name: attachment_path ? (str(b.attachment_name, 200) ?? attachment_path.split("/").pop()) : null,
    attachment_link,
    submitted_by: uid,
    submitted_by_email: email || null,
    submitted_by_name: roleRow?.display_name ?? null,
    submitted_by_role: isOwner ? "owner" : role,
    is_preview: !/^https:\/\/(www\.)?stonecreekapartmentsslidell\.com$/.test(origin),
  };
  const { data: saved, error } = await db.from("bills_submitted").insert(row).select("*").single();
  if (error || !saved) {
    console.error("bill insert failed", error?.code);
    return out(req, { error: "The bill could not be saved. Try again." }, 500);
  }
  const delivery = await deliver(db, saved);
  return out(req, { ok: true, id: saved.id, bill_no: saved.bill_no, delivery_status: delivery, message: "Sent to the office for approval." });
});
