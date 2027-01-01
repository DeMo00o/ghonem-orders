// Security tests of orders-api. No network, no real secrets: Shopify and the database are faked.  Run: node --test tests/*.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const env: Record<string, string> = { APP_PASSWORD: "correct horse battery", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-key", SHOPIFY_ADMIN_TOKEN: "shop-token" };
let handler: (r: Request) => Promise<Response>, calls: string[] = [], failures: { caller: string }[] = [], tableExists = true;
(globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
globalThis.fetch = (async (url: any, init: any = {}) => {
  url = String(url);
  if (url.includes("/login_failures")) {
    if (!tableExists) return new Response("{}", { status: 404 });
    if (init.method === "POST") { failures.push(JSON.parse(init.body)); return new Response(null, { status: 201 }); }
    return Response.json(init.method === "DELETE" ? [] : failures);
  }
  calls.push(url);
  return Response.json(url.includes("graphql") ? { data: { orders: { nodes: [] } } } : []);
}) as any;
console.warn = () => {};
await import("../supabase/functions/orders-api/index.ts");
const { newSession, sessionOk, allowed, ADD, CANCEL, MARK_PAID, MAX_PER_CALLER, SESSION_DAYS } = await import("../supabase/functions/orders-api/guard.ts");

let ip = 0; // a new address per test, so the in-memory counter of one test can't affect another
beforeEach(() => { ip++; calls = []; failures = []; tableExists = true; });
const send = async (body: unknown, headers: Record<string, string> = {}, method = "POST") => {
  const r = await handler(new Request("https://fn.test/orders-api", { method, headers: { "cf-connecting-ip": "10.0.0." + ip, origin: "https://demo00o.github.io", ...headers }, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }));
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};
const login = async () => (await send({ action: "login", password: env.APP_PASSWORD })).body.session as string;
const ACTIONS = [
  { query: "{ orders(first: 1) { nodes { id } } }" }, { query: CANCEL, variables: { id: "gid://shopify/Order/1" } }, { query: MARK_PAID, variables: { id: "gid://shopify/Order/1" } }, { query: ADD, variables: { id: "gid://shopify/Order/1", tags: ["COD-Sent"] } },
  { action: "expenses_get", month: "2026-12" }, { action: "expenses_set", month: "2026-12", items: [] }, { action: "products_get" }, { action: "bosta_search", params: {} },
  ...["invoices_list", "invoice_save", "invoice_approve", "invoice_pay", "invoice_delete"].map((action) => ({ action, id: "00000000-0000-4000-8000-000000000000", amount: 1 })),
];

test("without a login every endpoint answers 401 and touches nothing", async () => {
  for (const a of ACTIONS) assert.equal((await send(a)).status, 401, JSON.stringify(a));
  for (const a of ACTIONS) assert.equal((await send(a, { "x-app-session": "1999999999999.00000000-0000-4000-8000-000000000000." + "0".repeat(64) })).status, 401);
  assert.deepEqual(calls, []);
});
test("a session works; an altered, expired or old-password session does not", async () => {
  const s = await login();
  assert.equal((await send(ACTIONS[0], { "x-app-session": s })).status, 200);
  const later = String(Number(s.slice(0, 13)) + 1) + s.slice(13);
  assert.equal((await send(ACTIONS[0], { "x-app-session": later })).status, 401);
  const old = env.APP_PASSWORD; env.APP_PASSWORD = "changed";
  assert.equal((await send(ACTIONS[0], { "x-app-session": s })).status, 401); env.APP_PASSWORD = old;
  const t = (await newSession("k", 1e12)).session;
  assert.equal(await sessionOk("k", t, 1e12 + SESSION_DAYS * 864e5 - 1), true);
  assert.equal(await sessionOk("k", t, 1e12 + SESSION_DAYS * 864e5 + 1), false);
});
for (const db of [true, false]) test(`password guessing is stopped (${db ? "with" : "without"} the table), even with the right password`, async () => {
  tableExists = db;
  const s = await login();
  for (let i = 0; i < MAX_PER_CALLER; i++) assert.equal((await send({ action: "login", password: "guess" + i })).status, 401);
  assert.equal((await send({ action: "login", password: env.APP_PASSWORD })).status, 429);
  assert.equal((await send(ACTIONS[0], { "x-app-password": env.APP_PASSWORD })).status, 429);
  assert.equal((await send(ACTIONS[0], { "x-app-session": s })).status, 200, "a device already logged in keeps working");
  assert.ok(!JSON.stringify(failures).includes("10.0.0."), "the address itself is not stored");
});
test("the old laptop copy (password in the header, file:// page) still works", async () => {
  const r = await send(ACTIONS[0], { "x-app-password": env.APP_PASSWORD, origin: "null" });
  assert.equal(r.status, 200); assert.equal(r.headers.get("access-control-allow-origin"), "null");
});
test("other websites are refused", async () => {
  const r = await send(ACTIONS[0], { origin: "https://evil.example", "x-app-session": await login() });
  assert.equal(r.status, 403); assert.equal(r.headers.get("access-control-allow-origin"), null);
});
test("bad bodies get a clean 400 or 413", async () => {
  const h = { "x-app-session": await login() };
  for (const b of ["null", "[]", "{", '"x"']) assert.equal((await send(b, h)).status, 400);
  assert.equal((await send("x".repeat(300_001), h)).status, 413);
  assert.equal((await send({ action: "invoice_pay", id: ["00000000-0000-4000-8000-000000000000"], amount: 1 }, h)).status, 400);
});
test("only the pages' own Shopify reads and writes pass", () => {
  const no = ["{ customers(first: 50) { nodes { id } } }", "{ shop { name } }", "{ orders(first: 1) { nodes { id customer { email } } } }", "{ orders(first: 1) { nodes { id } } customers(first: 9) { nodes { id } } }",
    "{ orders: customers(first: 9) { nodes { id } } }", "{ orders(first: 1) { nodes { name: email } } }", "{ orders(first: 1) { nodes { ...F } } } fragment F on Order { email }", "query { orders(first:1) { nodes { id } } }",
    "{ orders(first: 1) { nodes { id } } } mutation { x }", "mutation { orderDelete(orderId: 1) { deletedId } }", "{ orders(first: 1) { nodes { id } } # \"\n customers }", '{ orders(first: 1, query: "a\\") { nodes { id } } }',
    '{ orders(first: 1, query: """x""") { nodes { id } } }', '{ r: shopifyqlQuery(query: "FROM customers SHOW x") { parseErrors } }', "{ orders(first: 1) { nodes { id } }"];
  for (const q of no) assert.equal(allowed(q, {}), false, q);
  assert.equal(allowed('{ orders(first: 5, after: "ab\\"c}", query: "a:>=\'1\'") { nodes { id } } }', {}), true);
  assert.equal(allowed(CANCEL, { id: "gid://shopify/Customer/1" }), false);
  assert.equal(allowed(MARK_PAID, { id: "gid://shopify/Order/1" }), true);
  assert.equal(allowed(MARK_PAID, { id: "gid://shopify/Customer/1" }), false);
  assert.equal(allowed(ADD, { id: "gid://shopify/Product/1", tags: ["COD-Sent"] }), false);
  assert.equal(allowed(ADD, { id: "gid://shopify/Order/1", tags: ["VIP"] }), false);
});
