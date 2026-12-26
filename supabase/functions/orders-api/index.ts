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

/* Read-only list of Bosta shipments. Only these filter keys pass through, and only the fields the report uses come back.
   data.deliveries and the field names are from Bosta's own WooCommerce plugin; pageNumber/pageLimit are from their PHP SDK. */
async function bostaSearch(p: any) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) return json({ error: "bosta_not_configured" }, 400);
  const out: Record<string, unknown> = {};
  if (Array.isArray(p?.stateCodes) && p.stateCodes.every((s: unknown) => /^\d{2,3}$/.test(String(s)))) out.stateCodes = p.stateCodes.map(String);
  for (const k of ["pageNumber", "pageLimit"]) if (Number.isInteger(p?.[k]) && p[k] >= 0 && p[k] <= 500) out[k] = p[k];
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
    if (!out.pageNumber) console.log("bosta ok", list.length, "data keys:", Object.keys(j.data).join(","), "| item keys:", Object.keys(list[0] ?? {}).join(","));
    return json({ deliveries: list.map((d: any) => ({
      tracking: String(d.trackingNumber ?? ""), reference: String(d.businessReference ?? ""), createdAt: d.createdAt ?? null,
      state: Number(d.state?.code ?? d.state) || 0, type: String(d.type?.value ?? d.type ?? ""), cod: Number(d.cod) || 0, fees: Number(d.shipmentFees) || 0,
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
