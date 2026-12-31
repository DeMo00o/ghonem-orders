// Shopify proxy for the GG dashboard pages. Gate: APP_PASSWORD once (action "login"), then a signed 30-day session.
// Which Shopify reads and writes may pass, and the login rules, are in guard.ts.
import { allowed, corsFor, hmac, newSession, same, sessionOk, tooMany, WINDOW_MS } from "./guard.ts";

const SHOP = "m0kcbu-ij.myshopify.com";
const API_VERSION = "2026-10"; // shopifyqlQuery (store analytics) needs a recent version
const MAX_BODY = 300_000; // characters; the biggest invoice (200 lines) fits
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/* ---------- login ---------- */
const appPassword = () => Deno.env.get("APP_PASSWORD") ?? "";
const secret = () => `${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}|${appPassword()}`;
async function passwordOk(given: string) {
  if (!appPassword() || !given || given.length > 500) return false;
  return same(await hmac("compare", given), await hmac("compare", appPassword()));
}

/* Failed logins live in public.login_failures. If the table can't be reached, this instance's memory still limits guessing. */
let memory: { caller: string; at: number }[] = [];
const failuresDb = (query: string, init: any = {}) => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/login_failures?${query}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json", Prefer: "return=minimal" } });
};
// the address is stored as a keyed hash: enough to count and compare, not to identify anyone
const callerOf = (req: Request) =>
  hmac(secret(), "caller:" + (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown")).then((h) => h.slice(0, 32));
async function blocked(caller: string) {
  const since = Date.now() - WINDOW_MS;
  memory = memory.filter((f) => f.at > since);
  if (tooMany(memory.map((f) => f.caller), caller)) return true;
  const r = await failuresDb(`select=caller&at=gt.${new Date(since).toISOString()}&order=at.desc&limit=200`).catch(() => null);
  const rows = r?.ok ? await r.json().catch(() => []) : [];
  return tooMany(rows.map((x: any) => x.caller), caller);
}
async function recordFailure(caller: string) {
  memory.push({ caller, at: Date.now() });
  console.warn("login failed", caller.slice(0, 8)); // never the password
  await failuresDb("", { method: "POST", body: JSON.stringify({ caller }) }).catch(() => {});
  await failuresDb(`at=lt.${new Date(Date.now() - 30 * 864e5).toISOString()}`, { method: "DELETE" }).catch(() => {}); // keep 30 days
}
/* null = the password is right; otherwise the answer to send back */
async function checkPassword(req: Request, given: string) {
  const caller = await callerOf(req);
  if (await blocked(caller)) { console.warn("login blocked", caller.slice(0, 8)); return json({ error: "too_many_attempts" }, 429); }
  if (await passwordOk(given)) return null;
  if (given) await recordFailure(caller);
  return json({ error: "bad password" }, 401);
}

// Either a fixed admin token (shpat_...) or a Dev Dashboard app's client credentials (token lasts ~24h).
let cached = { token: "", exp: 0 };
async function shopifyToken() {
  const fixed = Deno.env.get("SHOPIFY_ADMIN_TOKEN");
  if (fixed) return fixed;
  if (cached.exp > Date.now()) return cached.token;
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: Deno.env.get("SHOPIFY_CLIENT_ID") ?? "",
      client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET") ?? "",
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Shopify login failed: " + r.status);
  cached = { token: j.access_token, exp: Date.now() + ((j.expires_in ?? 3600) - 300) * 1000 };
  return cached.token;
}

/* Monthly expenses for the dashboard report, stored in public.monthly_expenses via PostgREST (service role). */
async function expenses(b: any) {
  if (typeof b.month !== "string" || !/^\d{4}-\d{2}$/.test(b.month)) return json({ error: "bad month" }, 400);
  const base = `${Deno.env.get("SUPABASE_URL")}/rest/v1/monthly_expenses`, key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const h = { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" };
  if (b.action === "expenses_get") {
    const r = await fetch(`${base}?month=eq.${b.month}&select=items,updated_at`, { headers: h });
    const rows = await r.json().catch(() => []);
    return r.ok ? json({ items: rows[0]?.items ?? [], updated_at: rows[0]?.updated_at ?? null }) : json({ error: "db " + r.status }, 502);
  }
  const items = Array.isArray(b.items) ? b.items : null;
  if (!items || items.length > 50 || !items.every((i: any) => typeof i?.name === "string" && i.name.length <= 80 && Number.isFinite(i?.amount) && Math.abs(i.amount) < 1e9))
    return json({ error: "bad items" }, 400);
  const clean = items.map((i: any) => ({ name: i.name.trim(), amount: Math.round(i.amount * 100) / 100 }));
  const r = await fetch(base, { method: "POST", headers: { ...h, Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ month: b.month, items: clean, updated_at: new Date().toISOString() }) });
  return r.ok ? json({ ok: true }) : json({ error: "db " + r.status }, 502);
}

/* Wholesale price list for invoice.html (public.wholesale_products). */
async function productsGet() {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/wholesale_products?select=sku,name,price&order=sort`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  return r.ok ? json({ products: await r.json() }) : json({ error: "db " + r.status }, 502);
}

/* Saved wholesale invoices (public.wholesale_invoices): list, save, approve a draft, add a payment, hide. */
async function invoices(b: any) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const db = (query: string, init: any = {}) => fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/wholesale_invoices?${query}`, {
    ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json", Prefer: init.prefer ?? "return=representation" } });
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const str = (s: unknown, max: number) => typeof s === "string" && s.length <= max;
  const num = (n: unknown, max: number) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
  const COLS = "id,no,date,name,phone,phone2,addr,items,d_type,d_val,cur,terms,net,paid,draft";

  if (b.action === "invoices_list") { // shortcut: newest 1000, add paging when there are more
    const r = await db(`select=${COLS}&deleted_at=is.null&order=date.desc.nullslast,created_at.desc&limit=1000`);
    return r.ok ? json({ invoices: await r.json() }) : json({ error: "db " + r.status }, 502);
  }

  if (b.action === "invoice_save") {
    const v = b.invoice ?? {};
    const ok = str(v.id, 36) && UUID.test(v.id) && str(v.no, 12) && /^\d{1,12}$/.test(v.no) && (v.date === null || str(v.date, 10) && /^\d{4}-\d{2}-\d{2}$/.test(v.date)) &&
      str(v.name, 200) && str(v.phone, 40) && str(v.phone2, 40) && str(v.addr, 300) && str(v.terms, 4000) && str(v.cur, 10) &&
      (v.d_type === "pct" || v.d_type === "amt") && num(v.d_val, 1e9) && num(v.paid, 1e9) &&
      Array.isArray(v.items) && v.items.length > 0 && v.items.length <= 200 && v.items.every((i: any) => str(i?.desc, 200) && str(i?.sku, 60) && num(i?.qty, 1e6) && num(i?.price, 1e7));
    if (!ok) return json({ error: "bad invoice" }, 400);
    // same math as calc() in invoice.html, so the saved balance never depends on what the browser sent
    const sub = r2(v.items.reduce((s: number, i: any) => s + r2(i.qty * i.price), 0));
    const net = r2(sub - r2(Math.min(sub, v.d_type === "pct" ? sub * Math.min(v.d_val, 100) / 100 : v.d_val)));
    const row = { id: v.id, no: v.no, date: v.date, name: v.name.trim(), phone: v.phone.trim(), phone2: v.phone2.trim(), addr: v.addr.trim(),
      items: v.items.map((i: any) => ({ desc: i.desc, sku: i.sku, qty: i.qty, price: i.price })), d_type: v.d_type, d_val: v.d_val, cur: v.cur, terms: v.terms,
      net, paid: r2(v.paid), updated_at: new Date().toISOString(), deleted_at: null,
      ...(typeof v.draft === "boolean" ? { draft: v.draft } : {}) }; // a page opened before drafts existed doesn't send it: keep what is saved
    const r = await db("on_conflict=id&select=net,paid", { method: "POST", prefer: "resolution=merge-duplicates,return=representation", body: JSON.stringify(row) });
    if (r.status === 409) return json({ error: "duplicate_no" }, 409); // another invoice already has this number
    return r.ok ? json({ invoice: (await r.json())[0] }) : json({ error: "db " + r.status }, 502);
  }

  if (!str(b.id, 36) || !UUID.test(b.id)) return json({ error: "bad id" }, 400);
  if (b.action === "invoice_delete") {
    const r = await db(`id=eq.${b.id}&select=id`, { method: "PATCH", body: JSON.stringify({ deleted_at: new Date().toISOString() }) });
    return r.ok ? json({ ok: true }) : json({ error: "db " + r.status }, 502);
  }
  if (b.action === "invoice_approve") {
    const r = await db(`id=eq.${b.id}&select=draft`, { method: "PATCH", body: JSON.stringify({ draft: false, updated_at: new Date().toISOString() }) });
    const [now] = r.ok ? await r.json() : [];
    return now ? json({ invoice: now }) : json({ error: "invoice not found" }, 404);
  }
  // invoice_pay: add to what was already paid
  if (!num(b.amount, 1e9) || b.amount <= 0) return json({ error: "bad amount" }, 400);
  const got = await db(`id=eq.${b.id}&deleted_at=is.null&select=net,paid`);
  const [old] = got.ok ? await got.json() : [];
  if (!old) return json({ error: "invoice not found" }, 404);
  if (r2(old.paid + b.amount) > old.net) return json({ error: "amount_over_due" }, 400);
  // only if nobody changed it meanwhile, so two taps can't count one payment twice
  const r = await db(`id=eq.${b.id}&paid=eq.${old.paid}&select=net,paid`, { method: "PATCH", body: JSON.stringify({ paid: r2(old.paid + b.amount), updated_at: new Date().toISOString() }) });
  const [now] = r.ok ? await r.json() : [];
  return now ? json({ invoice: now }) : json({ error: "changed meanwhile, reload" }, 409);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* Read-only list of Bosta shipments. Only these filter keys pass through, and only the fields the report uses come back.
   The names are what Bosta's own dashboard sends; their public docs leave out paging and dates, and unknown names are ignored (you get the newest 50). */
async function bostaSearch(p: any) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) return json({ error: "bosta_not_configured" }, 400);
  const out: Record<string, unknown> = {};
  if (Array.isArray(p?.stateCodes) && p.stateCodes.every((s: unknown) => /^\d{2,3}$/.test(String(s)))) out.stateCodes = p.stateCodes.map(String);
  for (const k of ["page", "limit"]) if (Number.isInteger(p?.[k]) && p[k] > 0 && p[k] <= 500) out[k] = p[k];
  for (const k of ["createdAtStart", "createdAtEnd"]) if (typeof p?.[k] === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(p[k])) out[k] = p[k];
  try {
    const r = await fetch("https://app.bosta.co/api/v2/deliveries/search", {
      method: "POST", headers: { Authorization: key, "content-type": "application/json" }, body: JSON.stringify(out),
    });
    const j = await r.json().catch(() => ({}));
    const list = j.data?.deliveries;
    if (!r.ok || !Array.isArray(list)) {
      // key names only: the values are customers' personal data
      console.error("bosta error", r.status, String(j.message ?? "").slice(0, 200), "data keys:", Object.keys(j.data ?? {}).join(","));
      return json({ error: "Bosta: " + (j.message ?? r.status) }, r.status >= 500 ? 502 : 400);
    }
    if (out.page === 1) console.log("bosta ok", list.length, "data keys:", Object.keys(j.data).join(","), "| item keys:", Object.keys(list[0] ?? {}).join(","));
    return json({ deliveries: list.map((d: any) => ({
      tracking: String(d.trackingNumber ?? ""), reference: String(d.businessReference ?? ""), createdAt: d.createdAt ?? null,
      state: Number(d.state?.code ?? d.state) || 0, type: String(d.type?.value ?? d.type ?? ""), cod: Number(d.cod) || 0,
      shopify: Boolean(d.shopifyInfo),
      name: d.receiver?.fullName ?? [d.receiver?.firstName, d.receiver?.lastName].filter(Boolean).join(" "), phone: d.receiver?.phone ?? "",
      city: d.dropOffAddress?.city?.name ?? "", items: d.specs?.packageDetails?.description ?? "",
    })) });
  } catch (e) {
    console.error("bosta error", (e as Error).message);
    return json({ error: "Bosta is not reachable" }, 502);
  }
}

async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY * 4) return json({ error: "too large" }, 413);

  const token = req.headers.get("x-app-session");
  if (token !== null) {
    if (!appPassword() || !(await sessionOk(secret(), token))) return json({ error: "session expired" }, 401);
  }
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: "too large" }, 413);
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "bad request" }, 400);

  if (body.action === "login") {
    const refused = await checkPassword(req, typeof body.password === "string" ? body.password : "");
    return refused ?? json(await newSession(secret()));
  }
  if (token === null) { // pages from before sessions existed (the laptop copy) still send the password itself
    const refused = await checkPassword(req, req.headers.get("x-app-password") ?? "");
    if (refused) return refused;
  }

  if (body.action === "expenses_get" || body.action === "expenses_set") return expenses(body);
  if (body.action === "bosta_search") return bostaSearch(body.params);
  if (body.action === "products_get") return productsGet();
  if (["invoices_list", "invoice_save", "invoice_approve", "invoice_pay", "invoice_delete"].includes(body.action)) return invoices(body);
  const { query, variables } = body;
  if (!allowed(query, variables)) return json({ error: "query not allowed" }, 400);
  try {
    const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": await shopifyToken() },
      body: JSON.stringify({ query, variables }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.errors) {
      console.error("shopify error", r.status, JSON.stringify(j.errors ?? j).slice(0, 500), query.slice(0, 60));
      // GraphQL errors (e.g. a missing scope) won't fix themselves, so 400 = page shows it and doesn't retry.
      return json({ error: j.errors?.[0]?.message ?? "Shopify HTTP " + r.status }, j.errors ? 400 : 502);
    }
    return json(j);
  } catch (e) {
    console.error("proxy error", (e as Error).message);
    return json({ error: "Shopify is not reachable" }, 502);
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin"), cors = corsFor(origin);
  let res: Response;
  if (origin && !cors["Access-Control-Allow-Origin"]) res = json({ error: "origin not allowed" }, 403);
  else if (req.method === "OPTIONS") res = new Response(null);
  else {
    try { res = await handle(req); }
    catch (e) { console.error("unexpected error", (e as Error).message); res = json({ error: "server error" }, 500); }
  }
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
});
