// Security rules of orders-api, kept free of Deno and network calls so tests/guard.test.ts can run them on Node.

/* ---------- which origins may call from a browser ---------- */
// "null" is what browsers send for the laptop copy opened straight from its folder (file://).
export const ORIGINS = ["https://demo00o.github.io", "null"];
export function corsFor(origin: string | null): Record<string, string> {
  const base = { Vary: "Origin", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  return origin && ORIGINS.includes(origin)
    ? { ...base, "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "content-type, x-app-password, x-app-session",
        "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "86400" }
    : base;
}

/* ---------- which Shopify calls may pass ---------- */
export const ADD = "mutation($id: ID!, $tags: [String!]!){ tagsAdd(id: $id, tags: $tags){ userErrors{ message } } }";
export const REMOVE = "mutation($id: ID!, $tags: [String!]!){ tagsRemove(id: $id, tags: $tags){ userErrors{ message } } }";
export const CANCEL = "mutation($id: ID!){ orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: \"Refused on COD confirmation (GG Orders)\"){ orderCancelUserErrors{ message } } }";
export const MARK_PAID = "mutation($id: ID!){ orderMarkAsPaid(input: {id: $id}){ userErrors{ message } } }";
const TAG = /^(COD-(Sent|Postponed|Confirmed|Cancelled)|Paid-InstaPay|Thanks-Sent|Cart-Sent-\d{1,20}|Deliver-[\d-]{1,20})$/;
const TARGET = /^gid:\/\/shopify\/(Order|Customer)\/\d+$/, ORDER = /^gid:\/\/shopify\/Order\/\d+$/;

// A page that needs a new Shopify field must have it added here, otherwise the server answers "query not allowed".
const ROOTS = new Set(["orders", "abandonedCheckouts", "shopifyqlQuery"]);
const FIELDS = new Set(`nodes pageInfo hasNextPage endCursor
  id name createdAt updatedAt cancelledAt closed tags displayFinancialStatus sourceName paymentGatewayNames abandonedCheckoutUrl
  totalPriceSet currentTotalPriceSet totalReceivedSet totalRefundedSet discountedTotalSet shopMoney amount currencyCode
  customer displayName firstName lastName defaultPhoneNumber phoneNumber lastOrder
  shippingAddress billingAddress phone address1 address2 city province
  lineItems title variantTitle quantity product handle
  fulfillments displayStatus deliveredAt trackingInfo number transactions kind status processedAt
  customerJourneySummary firstVisit source utmParameters medium
  parseErrors tableData rows`.split(/\s+/));

/* Read queries: one plain `{ ... }` with only the root and nested fields the pages use. No fragments, directives, comments or variables. */
export function readAllowed(query: string): boolean {
  const strings: string[] = [];
  if (query.includes('"""')) return false;
  const bare = query.replace(/"(?:[^"\\\n]|\\.)*"/g, (s) => { strings.push(s); return " 0 "; });
  if (/["#@$]|\.\.\./.test(bare)) return false;
  const tokens = bare.match(/[A-Za-z_]\w*|[{}():]|[^\s\w{}():]+|\d+/g) ?? [];
  if (tokens[0] !== "{") return false;
  let depth = 0, args = 0, analytics = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "(") args++;
    else if (t === ")") { if (--args < 0) return false; }
    else if (args) continue; // argument names and values: Shopify checks them
    else if (t === "{") depth++;
    else if (t === "}") { if (--depth < 0 || (depth === 0 && i !== tokens.length - 1)) return false; }
    else if (t === ":") continue;
    else if (tokens[i + 1] === ":") continue; // an alias; the real field comes next
    else if (depth === 1) { if (!ROOTS.has(t)) return false; analytics ||= t === "shopifyqlQuery"; }
    else if (!FIELDS.has(t)) return false;
  }
  if (depth !== 0 || args !== 0) return false;
  return !analytics || strings.every((s) => /^"FROM sessions /.test(s)); // visitor numbers only
}

export function allowed(query: unknown, variables: any): boolean {
  if (typeof query !== "string" || query.length > 5000) return false;
  const id = variables?.id;
  if (query === CANCEL || query === MARK_PAID) return typeof id === "string" && ORDER.test(id);
  if (query === ADD || query === REMOVE) {
    return typeof id === "string" && TARGET.test(id) && Array.isArray(variables.tags) && variables.tags.length > 0 && variables.tags.length <= 20 &&
      variables.tags.every((t: unknown) => typeof t === "string" && TAG.test(t));
  }
  return readAllowed(query);
}

/* ---------- password and signed sessions ---------- */
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function hmac(secret: string, text: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
export function same(a: string, b: string) { // constant time for equal lengths (both sides are always hashes)
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export const SESSION_DAYS = 30;
/* "<expiry ms>.<random>.<signature>". The secret includes the app password, so changing the password ends every session. */
export async function newSession(secret: string, now = Date.now()) {
  const body = `${now + SESSION_DAYS * 864e5}.${crypto.randomUUID()}`;
  return { session: `${body}.${await hmac(secret, "session:" + body)}`, expires: now + SESSION_DAYS * 864e5 };
}
export async function sessionOk(secret: string, token: string, now = Date.now()) {
  const m = /^(\d{13})\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(token);
  return !!m && Number(m[1]) > now && same(m[3], await hmac(secret, `session:${m[1]}.${m[2]}`));
}

/* ---------- failed logins ---------- */
export const WINDOW_MS = 15 * 60e3, MAX_PER_CALLER = 8, MAX_TOTAL = 60;
export function tooMany(recentCallers: string[], caller: string) {
  return recentCallers.length >= MAX_TOTAL || recentCallers.filter((c) => c === caller).length >= MAX_PER_CALLER;
}
