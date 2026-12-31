/* Shared client for the GG dashboard pages: one login per device (a signed session that lasts 30 days) + calls to the orders-api function. */
if (top !== self) { document.documentElement.hidden = true; throw new Error("framed"); } // never run inside someone else's page
const API_URL = "https://wxsyhovmczuyyqsppxgt.supabase.co/functions/v1/orders-api";
const SESSION_KEY = "ggSession", OLD_PASS_KEY = "ordersPass"; // the old key held the password itself; it is swapped for a session once, then deleted

async function post(body, headers = {}){
  let r;
  try { r = await fetch(API_URL, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }); }
  catch { throw { code: "network" }; }
  return { r, j: await r.json().catch(() => ({})) };
}

/* Password box instead of prompt(): the letters are hidden and the browser's password manager can fill it. "" = cancelled. */
function askPassword(){
  return new Promise(done => {
    const d = document.createElement("dialog"), f = document.createElement("form"), l = document.createElement("label"), i = document.createElement("input"), b = document.createElement("button");
    d.dir = "rtl"; d.style.cssText = "border:0;border-radius:14px;padding:20px;width:min(340px,90vw);background:#1B1B2C;color:#fff;font:16px \"IBM Plex Sans Arabic\",Tahoma,sans-serif";
    f.style.cssText = "display:grid;gap:12px"; l.style.cssText = "display:grid;gap:8px"; l.textContent = "اكتب باسورد GG dashboard";
    i.type = "password"; i.autocomplete = "current-password"; i.required = true; i.dir = "ltr"; i.style.cssText = "font:inherit;padding:10px;border-radius:8px;border:1px solid #A3A3B5;background:#fff;color:#12121F";
    b.textContent = "دخول"; b.style.cssText = "font:inherit;font-weight:700;padding:11px;border:0;border-radius:8px;background:#F28E31;color:#12121F;cursor:pointer";
    l.append(i); f.append(l, b); d.append(f); document.body.append(d);
    f.onsubmit = e => { e.preventDefault(); d.close(i.value.trim()); };
    d.onclose = () => { d.remove(); done(d.returnValue); };
    d.showModal();
  });
}

let loggingIn = null; // pages start several calls at once: they all wait for the same login
function session(){
  const [token, expires] = (localStorage.getItem(SESSION_KEY) || "").split("|");
  if (token && Number(expires) > Date.now()) return Promise.resolve(token);
  return loggingIn ??= login().finally(() => { loggingIn = null; });
}
async function login(){
  const old = localStorage.getItem(OLD_PASS_KEY), password = old || await askPassword();
  if (!password) throw { code: "bad_password" };
  const { r, j } = await post({ action: "login", password });
  if (r.status === 401){ localStorage.removeItem(OLD_PASS_KEY); throw { code: "bad_password" }; }
  if (r.status === 429) throw { code: "too_many" };
  if (!r.ok || !j.session) throw { code: "server", message: j.error };
  localStorage.setItem(SESSION_KEY, j.session + "|" + j.expires); localStorage.removeItem(OLD_PASS_KEY);
  return j.session;
}
function logout(){ localStorage.removeItem(SESSION_KEY); localStorage.removeItem(OLD_PASS_KEY); location.reload(); }

/* POST a body to the function. Throws {code, message}: bad_password | too_many | not_configured | server | network | rejected. */
async function api(body){
  const token = await session(), { r, j } = await post(body, { "x-app-session": token });
  if (r.status === 401){ if ((localStorage.getItem(SESSION_KEY) || "").startsWith(token)) localStorage.removeItem(SESSION_KEY); throw { code: "bad_password" }; }
  if (j.error === "bosta_not_configured") throw { code: "not_configured" };
  if (r.status >= 500) throw { code: "server", message: j.error };
  if (!r.ok) throw { code: "rejected", message: j.error || String(r.status) };
  return j;
}

/* Shopify read query -> data */
async function shopify(query, variables){ const j = await api({ query, variables }); return j.data; }

/* ShopifyQL -> array of row objects (throws rejected with the parse error) */
async function shopifyql(q){
  const d = await shopify(`{ r: shopifyqlQuery(query: ${JSON.stringify(q)}) { parseErrors tableData { rows } } }`);
  const r = d && d.r;
  if (r && r.parseErrors && r.parseErrors.length) throw { code: "rejected", message: r.parseErrors[0] };
  return (r && r.tableData && r.tableData.rows) || [];
}

const cairoDay = t => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t)); // 2026-11-30
const amount = m => Number(m?.shopMoney?.amount || 0);

/* Every order created between two dates (Date or ms), oldest first. Shopify gives apps the last 60 days only. */
async function fetchOrders(from, to, fields){
  const all = [], iso = t => new Date(t).toISOString();
  for (let after = "", page = 0; page < 40; page++){
    const c = (await shopify(`{ orders(first: 50${after ? ", after: " + JSON.stringify(after) : ""}, sortKey: CREATED_AT, query: "created_at:>='${iso(from)}' created_at:<'${iso(to)}'") { pageInfo { hasNextPage endCursor } nodes { ${fields} } } }`)).orders;
    all.push(...c.nodes);
    if (!c.pageInfo.hasNextPage) return all;
    after = c.pageInfo.endCursor;
  }
  throw { code: "rejected", message: "الأوردرات أكتر من 2000، الأرقام مش هتبقى كاملة." };
}

function apiErrorText(e){
  switch (e && e.code){
    case "bad_password": return "محتاج تدخل تاني: الباسورد غلط أو الجلسة انتهت. اعمل تحديث للصفحة ودخّله.";
    case "too_many": return "محاولات دخول غلط كتير. استنى ربع ساعة وجرّب تاني.";
    case "network": return "مفيش اتصال بالنت.";
    case "server": return "السيرفر مش بيرد دلوقتي. جرّب بعد شوية.";
    case "not_configured": return "بوسطة لسه مش متوصلة.";
    default: return "اترفض الطلب: " + ((e && e.message) || "");
  }
}

const fmtMoney = n => Math.round(Number(n) || 0).toLocaleString("en-US") + " ج.م";
const fmtInt = n => (Number(n) || 0).toLocaleString("en-US");
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
