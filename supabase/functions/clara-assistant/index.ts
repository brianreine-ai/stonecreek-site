// POST /functions/v1/clara-assistant
// Signed-in staff only: owner, admin, manager, finance, staff_owner_view.
// Actions:
//   - "chat":   role-aware Stone Creek Clara AI chat via xAI (grok-3-mini)
//   - "submit": saves to public.clara_submissions + sends signed webhook to Clara
//   - "list":   returns recent submissions (own rows, or all rows for admin/owner)
// Nothing here writes to QuickBooks or modifies live production pages.

import { createClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_WEBHOOK_URL =
  "https://api2.cursor.sh/automations/webhook/ac8811c7-d2f5-5722-a557-3931a1012502";
const OWNER_UID = "5654860c-1ff1-4379-92ea-543f24176b29";
const OWNER_EMAIL = "brian@stonecreekapartmentsslidell.com";
const ORIGINS = [
  "https://www.stonecreekapartmentsslidell.com",
  "https://stonecreekapartmentsslidell.com",
  "https://brianreine-ai.github.io",
];

const enc = new TextEncoder();

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function out(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), "content-type": "application/json" },
  });
}

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t.slice(0, max);
}

// Block SSNs and 15-16 digit card numbers so staff never accidentally submit them.
function looksSensitive(text: string): boolean {
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(text)) return true;
  if (/\b(?:\d[ -]*?){15,16}\b/.test(text)) return true;
  return false;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signBody(
  secret: string,
  rawBody: string,
  t: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${rawBody}`)}`;
}

// deno-lint-ignore no-explicit-any
async function getWebhookSecret(db: any): Promise<string | null> {
  const env = Deno.env.get("CLARA_WEBHOOK_SECRET");
  if (env && env.trim()) return env.trim();
  const { data, error } = await db.rpc("get_clara_webhook_secret");
  return error || !data ? null : String(data).trim();
}

// deno-lint-ignore no-explicit-any
async function getXaiKey(db: any): Promise<string | null> {
  const env = Deno.env.get("XAI_API_KEY");
  if (env && env.trim()) return env.trim();
  const { data, error } = await db.rpc("get_clara_xai_api_key");
  return error || !data ? null : String(data).trim();
}

function buildSystemPrompt(role: string, displayName: string): string {
  const who = displayName ? `${displayName} (role: ${role})` : `a staff member (role: ${role})`;
  const base = [
    "You are Clara, the Stone Creek Apartments staff portal assistant.",
    `You are helping ${who} inside the private /staff/clara/ portal.`,
    "Speak plainly, warmly, and concisely. Keep answers practical and short.",
    "Never mention internal tools, API keys, webhooks, environment variables, or backend secrets.",
    "Never ask for or accept Social Security numbers, bank account numbers, routing numbers, or payment card numbers.",
    "If the user wants an actual change staged on the website or wants a formal request/variance sent to Clara's queue, tell them to use the 'Send Request Straight to Clara' form right below the chat so it is logged and delivered.",
  ];

  if (role === "finance") {
    base.push(
      "FINANCE SCOPE (Mary / Accounting):",
      "- Help with strictly read-only reconciliation comparing Stone Creek / PropertyBoss rent and deposit reports against the Cypress QuickBooks snapshot in /staff/accounting/.",
      "- QuickBooks is strictly read-only here: NEVER suggest creating, editing, or posting anything to QuickBooks from this portal.",
      "- NEVER discuss or expose bank account balances, QBO open-bills lists, owner cash-pickup notes, or owner-only pages.",
      "- For any cash, deposit, or rent variances, instruct them to submit it using the 'Flag a deposit or rent variance' category in the form below so it routes privately to Brian, Chief Camille Duval, and CFO Mei Chen.",
    );
  } else if (role === "manager") {
    base.push(
      "MANAGER SCOPE (Brandie / Operations):",
      "- Help draft and organize staged website updates: vacancies, specials, pricing, floor plan copy, photos, flyers, and preview fixes.",
      "- All website edits go to preview first and NEVER go live on www.stonecreekapartmentsslidell.com without Brian's approval.",
      "- PropertyBoss remains the primary operating system through at least January 1, 2027, and bill-pay features remain in test mode (bills stay in QuickBooks).",
      "- NEVER discuss or expose bank account balances, owner cash-pickup notes, or owner-only pages.",
    );
  } else {
    base.push(
      "ADMIN SCOPE (Brian / Admin):",
      "- Help with both staged Stone Creek website updates (vacancies, specials, pricing, photos, copy) and read-only PropertyBoss vs. Cypress QuickBooks reconciliation questions.",
      "- Remind that live production deploys to main require explicit approval and nothing in this portal writes to QuickBooks.",
    );
  }

  return base.join("\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors(req) });
  }
  if (req.method !== "POST") {
    return out(req, { error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return out(req, { error: "Server configuration incomplete." }, 500);
  }

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || token === (Deno.env.get("SUPABASE_ANON_KEY") ?? "#")) {
    return out(req, { error: "Sign in first." }, 401);
  }

  const { data: who, error: authErr } = await db.auth.getUser(token);
  if (authErr || !who?.user) {
    return out(req, { error: "Sign in again." }, 401);
  }

  const uid = who.user.id;
  const email = String(who.user.email ?? "").toLowerCase();
  const isOwner = uid === OWNER_UID && email === OWNER_EMAIL;

  const { data: roleRow } = await db
    .from("staff_roles")
    .select("role, display_name")
    .eq("user_id", uid)
    .maybeSingle();

  const rawRole: string | null = roleRow?.role ?? null;
  const allowed =
    isOwner || ["admin", "manager", "finance", "staff_owner_view"].includes(rawRole ?? "");
  if (!allowed) {
    return out(req, { error: "You do not have access to Clara AI." }, 403);
  }

  const effectiveRole =
    isOwner || rawRole === "staff_owner_view" ? "admin" : (rawRole ?? "manager");
  const isAdmin = effectiveRole === "admin";
  const displayName = String(roleRow?.display_name ?? email ?? "Staff");

  const rawIn = await req.text();
  if (rawIn.length > 30_000) {
    return out(req, { error: "Request too large." }, 413);
  }

  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = JSON.parse(rawIn);
  } catch {
    return out(req, { error: "Invalid JSON." }, 400);
  }

  const action = String(body?.action ?? "");

  if (action === "list") {
    let q = db
      .from("clara_submissions")
      .select("id, created_at, user_email, user_role, category, message, page_url, status, webhook_sent")
      .order("created_at", { ascending: false })
      .limit(25);
    if (!isAdmin) {
      q = q.eq("user_id", uid);
    }
    const { data, error } = await q;
    if (error) {
      console.error("clara list error", error.code);
      return out(req, { error: "Could not load recent requests." }, 500);
    }
    return out(req, { ok: true, submissions: data ?? [] });
  }

  if (action === "chat") {
    const rawMsgs = Array.isArray(body?.messages) ? body.messages : [];
    const singleMsg = str(body?.message, 2000);
    const cleaned: { role: "user" | "assistant"; content: string }[] = [];

    for (const m of rawMsgs.slice(-12)) {
      const r = m?.role === "assistant" ? "assistant" : m?.role === "user" ? "user" : null;
      const c = str(m?.content, 2000);
      if (r && c) cleaned.push({ role: r, content: c });
    }
    if (singleMsg && (cleaned.length === 0 || cleaned[cleaned.length - 1].content !== singleMsg)) {
      cleaned.push({ role: "user", content: singleMsg });
    }
    if (cleaned.length === 0) {
      return out(req, { error: "Type or dictate a message first." }, 400);
    }

    const joined = cleaned.map((m) => m.content).join(" ");
    if (looksSensitive(joined)) {
      return out(
        req,
        { error: "Please remove any Social Security or payment card numbers. Never enter those here." },
        400,
      );
    }

    const xaiKey = await getXaiKey(db);
    if (!xaiKey) {
      return out(
        req,
        { error: "Clara chat is not connected yet (API key pending). You can still use the form below to send a request." },
        503,
      );
    }

    try {
      const xaiRes = await fetch("https://api.x.ai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${xaiKey}`,
        },
        body: JSON.stringify({
          model: "grok-3-mini",
          temperature: 0.3,
          max_tokens: 800,
          messages: [
            { role: "system", content: buildSystemPrompt(effectiveRole, displayName) },
            ...cleaned,
          ],
        }),
        signal: AbortSignal.timeout(25_000),
      });

      if (!xaiRes.ok) {
        await xaiRes.body?.cancel();
        return out(req, { error: "Clara could not reply right now. Please try again in a moment." }, 502);
      }

      const data = await xaiRes.json();
      const reply = str(data?.choices?.[0]?.message?.content, 4000);
      if (!reply) {
        return out(req, { error: "Clara returned an empty reply. Please try again." }, 502);
      }
      return out(req, { ok: true, reply });
    } catch {
      return out(req, { error: "Clara timed out. Please try again." }, 504);
    }
  }

  if (action === "submit") {
    const category = str(body?.category, 80);
    const message = str(body?.message, 4000);
    const page_url = str(body?.page_url, 1000);

    if (!category) return out(req, { error: "Pick a category." }, 400);
    if (!message) return out(req, { error: "Enter a message before sending." }, 400);
    if (looksSensitive([category, message, page_url ?? ""].join(" "))) {
      return out(
        req,
        { error: "Please remove any Social Security or payment card numbers. Never enter those here." },
        400,
      );
    }

    const { data: saved, error: insErr } = await db
      .from("clara_submissions")
      .insert({
        user_id: uid,
        user_email: email || null,
        user_role: effectiveRole,
        category,
        message,
        page_url,
        status: "received",
        webhook_sent: false,
      })
      .select("id, created_at, user_email, user_role, category, message, page_url, status, webhook_sent")
      .single();

    if (insErr || !saved) {
      console.error("clara insert failed", insErr?.code);
      return out(req, { error: "Could not save your request. Please try again." }, 500);
    }

    let webhookSent = false;
    const webhookUrl = (Deno.env.get("CLARA_WEBHOOK_URL") ?? "").trim() || DEFAULT_WEBHOOK_URL;
    const secret = await getWebhookSecret(db);

    if (webhookUrl && secret) {
      const payload = {
        source: "stonecreek-staff-clara",
        submission_id: saved.id,
        submitted_at: saved.created_at,
        email: email || null,
        display_name: displayName,
        role: effectiveRole,
        category,
        message,
        page_url: page_url ?? null,
      };
      const rawBody = JSON.stringify(payload);
      try {
        const sig = await signBody(secret, rawBody);
        const r = await fetch(webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Clara-Signature": sig,
          },
          body: rawBody,
          signal: AbortSignal.timeout(15_000),
        });
        if (r.ok) {
          webhookSent = true;
        }
        await r.body?.cancel();
      } catch (e) {
        console.error("clara webhook delivery error", String((e as Error)?.name ?? "unknown"));
      }

      if (webhookSent) {
        await db
          .from("clara_submissions")
          .update({ webhook_sent: true })
          .eq("id", saved.id);
        saved.webhook_sent = true;
      }
    }

    return out(req, {
      ok: true,
      submission: saved,
      webhook_sent: webhookSent,
      message: webhookSent
        ? "Sent directly to Clara."
        : "Saved in the portal. Clara webhook delivery is pending setup.",
    });
  }

  return out(req, { error: "Unknown action." }, 400);
});
