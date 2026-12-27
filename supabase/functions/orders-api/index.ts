// Shopify proxy for the Ghonem orders page. Gate: APP_PASSWORD. Reads are free; writes are limited to the two tag mutations and order cancel the page uses.
const SHOP = "m0kcbu-ij.myshopify.com";
const API_VERSION = "2026-10"; // shopifyqlQuery (store analytics) needs a recent version
const ADD = "mutation($id: ID!, $tags: [String!]!){ tagsAdd(id: $id, tags: $tags){ userErrors{ message } } }";
const REMOVE = "mutation($id: ID!, $tags: [String!]!){ tagsRemove(id: $id, tags: $tags){ userErrors{ message } } }";
const CANCEL = "mutation($id: ID!){ orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: \"Refused on COD confirmation (GG Orders)\"){ orderCancelUserErrors{ message } } }";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-app-password",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });

async function sha(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function passwordOk(given: string) {
  const want = Deno.env.get("APP_PASSWORD");
  if (!want || !given) return false;
  const [a, b] = await Promise.all([sha(given), sha(want)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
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

function allowed(query: unknown, variables: any) {
  if (typeof query !== "string" || query.length > 5000) return false;
  if (!/\bmutation\b/.test(query)) return query.trim().startsWith("{"); // plain read query
  if (query === CANCEL) return typeof variables?.id === "string" && variables.id.startsWith("gid://shopify/Order/");
  return (query === ADD || query === REMOVE) &&
    typeof variables?.id === "string" && variables.id.startsWith("gid://shopify/") &&
    Array.isArray(variables.tags) && variables.tags.every((t: unknown) => typeof t === "string" && t.length < 100);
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
    const ok = UUID.test(v.id) && /^\d{1,12}$/.test(v.no) && (v.date === null || /^\d{4}-\d{2}-\d{2}$/.test(v.date)) &&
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

  if (!UUID.test(b.id)) return json({ error: "bad id" }, 400);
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
    return json({ error: "Bosta: " + (e as Error).message }, 502);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!(await passwordOk(req.headers.get("x-app-password") ?? ""))) return json({ error: "bad password" }, 401);
  const body = await req.json().catch(() => ({}));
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
    return json({ error: String((e as Error).message) }, 502);
  }
});
