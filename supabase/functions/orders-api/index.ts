// Shopify proxy for the Ghonem orders page. Gate: APP_PASSWORD. Reads are free; writes are limited to the two tag mutations and order cancel the page uses.
const SHOP = "m0kcbu-ij.myshopify.com";
const API_VERSION = "2025-10";
const ADD = "mutation($id: ID!, $tags: [String!]!){ tagsAdd(id: $id, tags: $tags){ userErrors{ message } } }";
const REMOVE = "mutation($id: ID!, $tags: [String!]!){ tagsRemove(id: $id, tags: $tags){ userErrors{ message } } }";
const CANCEL = "mutation($id: ID!){ orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: \"Refused on COD confirmation (GG Orders)\"){ orderCancelUserErrors{ message } } }";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-app-password",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!(await passwordOk(req.headers.get("x-app-password") ?? ""))) return json({ error: "bad password" }, 401);
  const { query, variables } = await req.json().catch(() => ({}));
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
