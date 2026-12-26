/* Shared client for the GG dashboard pages: one password (same localStorage key as orders.html) + calls to the orders-api function. */
const API_URL = "https://wxsyhovmczuyyqsppxgt.supabase.co/functions/v1/orders-api";
const PASS_KEY = "ordersPass";

function appPassword(){
  let p = localStorage.getItem(PASS_KEY);
  if (!p){ p = (prompt("اكتب باسورد GG dashboard:") || "").trim(); if (p) localStorage.setItem(PASS_KEY, p); }
  return p;
}

/* POST a body to the function. Throws {code, message}: bad_password | not_configured | server | network | rejected. */
async function api(body){
  let r;
  try { r = await fetch(API_URL, { method: "POST", headers: { "content-type": "application/json", "x-app-password": appPassword() }, body: JSON.stringify(body) }); }
  catch { throw { code: "network" }; }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401){ localStorage.removeItem(PASS_KEY); throw { code: "bad_password" }; }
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

function apiErrorText(e){
  switch (e && e.code){
    case "bad_password": return "الباسورد غلط أو اتغيّر. اعمل تحديث للصفحة ودخّله تاني.";
    case "network": return "مفيش اتصال بالنت.";
    case "server": return "السيرفر مش بيرد دلوقتي. جرّب بعد شوية.";
    case "not_configured": return "بوسطة لسه مش متوصلة.";
    default: return "اترفض الطلب: " + ((e && e.message) || "");
  }
}

const fmtMoney = n => Math.round(Number(n) || 0).toLocaleString("en-US") + " ج.م";
const fmtInt = n => (Number(n) || 0).toLocaleString("en-US");
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
