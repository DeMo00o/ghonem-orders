const SERVER = "Shopify";
const STORE_URL = "https://ghonemgroup.com";
const STATUSES = {
  new:       {label:"جديد",    tag:null},
  sent:      {label:"اتبعتله", tag:"COD-Sent"},
  postponed: {label:"مؤجل",    tag:"COD-Postponed"},
  confirmed: {label:"مؤكد",    tag:"COD-Confirmed"},
  cancelled: {label:"ملغي",    tag:"COD-Cancelled"}
};
const THANKS = { topay: {label:"مستني شكر"}, thanked: {label:"اتبعتله شكر"} };
const THANKS_TAG = "Thanks-Sent";
const CART = { new: {label:"مستني رسالة"}, sent: {label:"اتبعتله"}, won: {label:"رجع واشترى 🎉"} };
const CART_DAYS = 30;
function cartQuery(){
  const since = new Date(Date.now() - CART_DAYS*864e5).toISOString().slice(0,10);
  return `{ abandonedCheckouts(first: 100, sortKey: CREATED_AT, reverse: true, query: "created_at:>=${since}") { nodes { id name createdAt abandonedCheckoutUrl totalPriceSet { shopMoney { amount currencyCode } } customer { id firstName lastName tags defaultPhoneNumber { phoneNumber } lastOrder { createdAt totalPriceSet { shopMoney { amount } } } } shippingAddress { name phone address1 address2 city province } billingAddress { phone } lineItems(first: 20) { nodes { title variantTitle quantity } } } } }`;
}
/* Sent state lives as a tag on the customer (checkouts can't be tagged). */
const cartTag = o => "Cart-Sent-" + short(o.id);
/* Shopify sometimes logs the abandoned checkout a few minutes after the order it became, so allow 1h back. */
const boughtAfter = o => { const t = o.customer?.lastOrder?.createdAt; return !!t && new Date(t) > new Date(o.createdAt) - 36e5; };
function cartOf(o){ return (o.tags || []).includes(cartTag(o)) ? (boughtAfter(o) ? "won" : "sent") : "new"; }
const VIEWS = {
  confirm: {title:"تأكيد أوردرات الدفع عند الاستلام", sub:"الأوردرات المفتوحة اللي لسه ماتشحنتش. ابعت للعميل على واتساب، وسجّل رده هنا."},
  thanks:  {title:"شكر وتقييم", sub:"الأوردرات اللي بوسطة سجّلت إنها وصلت للعميل من يوم 1 ديسمبر وطالع. ابعت للعميل رسالة شكر فيها لينك تقييم المنتج."},
  cart:    {title:"السلات المتروكة", sub:"ناس ضافوا منتجات ووصلوا لصفحة الدفع وماكملوش (آخر 30 يوم). ابعتلهم رسالة فيها لينك سلتهم يكمّلوا منه."}
};
const ALL_COD_TAGS = ["COD-Sent","COD-Postponed","COD-Confirmed","COD-Cancelled"];
const ORDER_FIELDS = `id name createdAt updatedAt closed tags displayFinancialStatus paymentGatewayNames totalPriceSet { shopMoney { amount currencyCode } } customer { firstName lastName } shippingAddress { name phone address1 address2 city province } lineItems(first: 20) { nodes { title variantTitle quantity product { handle } } }`;
const OPEN_QUERY = `{ orders(first: 50, sortKey: CREATED_AT, reverse: true, query: "status:open fulfillment_status:unfulfilled") { nodes { ${ORDER_FIELDS} } } }`;
/* Thank-you messages start with orders paid (delivered) from 1 Dec 2026, Cairo time; earlier customers were already messaged by hand. */
const THANKS_START = new Date("2026-12-01T00:00:00+02:00").getTime();
function paidQuery(){
  return `{ orders(first: 50, sortKey: UPDATED_AT, reverse: true, query: "financial_status:paid updated_at:>=2026-11-30") { nodes { ${ORDER_FIELDS} fulfillments { createdAt displayStatus deliveredAt } transactions(first: 10) { kind status processedAt } } } }`;
}
/* When the customer got it: Bosta's delivered time, else (cash orders only) when the courier's payment landed.
   Money that came before shipping proves nothing, so for those orders only "delivered" counts. 0 = not delivered yet. */
function paidAt(o){
  const f = (o.fulfillments || []).filter(x => x.displayStatus !== "CANCELED");
  const d = f.filter(x => x.deliveredAt).map(x => new Date(x.deliveredAt).getTime());
  if (d.length) return Math.max(...d);
  if (!f.length || (o.tags || []).includes("Paid-InstaPay")) return 0;
  const shipped = Math.min(...f.map(x => new Date(x.createdAt).getTime()));
  const t = (o.transactions || []).filter(x => x.status === "SUCCESS" && (x.kind === "SALE" || x.kind === "CAPTURE")).map(x => new Date(x.processedAt).getTime()).filter(t => t > shipped);
  return t.length ? Math.max(...t) : 0;
}

let mcp = null, view = "confirm", orders = [], paid = [], carts = [], allCarts = [], selfBought = 0, noPhone = 0, loaded = {confirm:false, thanks:false, cart:false};
let filter = {confirm:"new", thanks:"topay", cart:"new"}, busy = {};
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = id => id.split("/").pop();

/* ---------- confirm view helpers ---------- */
function statusOf(o){
  const t = o.tags || [];
  if (t.includes("COD-Cancelled")) return "cancelled";
  if (t.includes("COD-Confirmed")) return "confirmed";
  if (t.includes("COD-Postponed")) return "postponed";
  if (t.includes("COD-Sent")) return "sent";
  return "new";
}
const isPaidOnline = o => o.displayFinancialStatus === "PAID" && (o.tags || []).includes("Paid-InstaPay");
function thanksOf(o){ return (o.tags || []).includes(THANKS_TAG) ? "thanked" : "topay"; }
function postponeDate(o){ const t = (o.tags||[]).find(x => /^Deliver-\d{4}-\d{2}-\d{2}$/.test(x)); return t ? t.slice(8) : ""; }
function isLate(o){ const s = statusOf(o); return (s === "new" || s === "sent") && (Date.now() - new Date(o.createdAt).getTime()) > 864e5; }
function ago(iso){
  const m = Math.round((Date.now() - new Date(iso).getTime())/6e4);
  if (m < 60) return `من ${m} دقيقة`;
  const h = Math.round(m/60); if (h < 48) return `من ${h} ساعة`;
  return `من ${Math.round(h/24)} يوم`;
}
function egPhone(raw){
  if (!raw) return "";
  let d = String(raw).replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g,"");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("01")) d = "2" + d;
  if (d.length === 10 && d.startsWith("1")) d = "20" + d;
  return d;
}
function phoneOf(o){ return o.shippingAddress?.phone || o.billingAddress?.phone || o.customer?.defaultPhoneNumber?.phoneNumber || ""; }
function firstName(o){ return (o.customer?.firstName || o.shippingAddress?.name || "").split(" ")[0]; }
function money(o){ const a = Number(o.totalPriceSet?.shopMoney?.amount || 0); return a.toLocaleString("ar-EG") + " جنيه"; }
function itemsText(o){ return (o.lineItems?.nodes || []).map(i => `• ${i.quantity}× ${i.title}${i.variantTitle ? " (" + i.variantTitle + ")" : ""}`).join("\n"); }
function reviewLink(o){
  const h = (o.lineItems?.nodes || []).map(i => i.product?.handle).find(Boolean);
  return h ? `${STORE_URL}/products/${h}#judgeme_product_reviews` : STORE_URL;
}
function confirmMessage(o){
  const a = o.shippingAddress || {};
  const addr = [a.address1, a.address2, a.city, a.province].filter(Boolean).join("، ");
  return `أهلاً ${firstName(o)} 👋\nمعاك Ghonem Group 🌿 شكرًا إنك طلبت من موقعنا!\n\nتفاصيل أوردر ${o.name}:\n${itemsText(o)}\nالإجمالي: ${money(o)}\nالعنوان: ${addr}\n\nالدفع: كاش عند الاستلام، أو أونلاين بـ InstaPay من هنا 👇\nhttps://ipn.eg/S/adham.ghonem/instapay/6RFilT\n(لو دفعت أونلاين ابعتلنا صورة التحويل)\n\nمن فضلك رد برقم:\n1️⃣ تأكيد الأوردر\n2️⃣ تأجيل التوصيل (قولّنا اليوم المناسب)\n3️⃣ إلغاء الأوردر`;
}
const OFFER_CODE = "WELCOME10";
/* Shopify's /discount/CODE link applies the code, then redirects to the customer's own checkout. */
function withDiscount(url, offer){
  if (!offer.includes(OFFER_CODE)) return url;
  const u = new URL(url);
  return `${STORE_URL}/discount/${OFFER_CODE}?redirect=${encodeURIComponent(u.pathname + u.search)}`;
}
function cartMessage(o){
  const n = firstName(o), offer = ($("#offer").value || "").trim();
  return `أهلاً${n ? " " + n : ""} 👋\nمعاك Ghonem Group 🌿\nلاحظنا إنك اخترت من موقعنا:\n${itemsText(o)}\nوماكملتش الأوردر. سلتك لسه محفوظة، وتقدر تكمّلها في دقيقة من هنا 👇\n${withDiscount(o.abandonedCheckoutUrl, offer)}\n${offer ? "\n" + offer + "\n" : ""}\nوعلشان تطمن معانا:\n✅ الدفع كاش عند الاستلام\n✅ تقدر تعاين الأوردر عند الاستلام\n🚚 التوصيل خلال 2 لـ 3 أيام عمل\n🤝 بنتابع معاك أول بأول، ولو حصلت أي مشكلة في الأوردر بنحلّها لك\n\nولو عندك أي استفسار، رد علينا هنا وهنساعدك 🤍`;
}
function thanksMessage(o){
  return `أهلاً ${firstName(o)} 🤍\nالأوردر ${o.name} وصلك بالسلامة؟ شكرًا إنك اخترت Ghonem Group 🌿\n\nكل قطعة عندنا متشغلة بالإيد، ورأيك بيفرق معانا جدًا.\nلو عجبتك، قيّمها في دقيقة من هنا ⭐\n${reviewLink(o)}\n\nولو حابب تنضم لجروب الواتساب بتاعنا، بينزل عليه كل جديد عندنا والخصومات أول بأول 🎁\nhttps://chat.whatsapp.com/GbgNmNJU82d5PbTVBBPoho?mode=gi_t\n\nولو صوّرتها في بيتك ابعتلنا الصورة، هنفرح بيها جدًا 📸\nوأي استفسار إحنا معاك هنا على الواتساب.`;
}

/* ---------- rendering ---------- */
function setView(v){
  view = v;
  Object.keys(VIEWS).forEach(k => $("#v-" + k).setAttribute("aria-pressed", String(v === k)));
  $("#title").lastChild.textContent = VIEWS[v].title; // lastChild: keep the logo in the heading
  $("#subtitle").textContent = VIEWS[v].sub;
  $("#legend").hidden = v !== "confirm";
  $("#offerBox").hidden = v !== "cart";
  $("#stats").hidden = true;
  if (!loaded[v]) load(); else render();
}

function renderTabs(){
  const box = $("#tabs"); box.textContent = "";
  const [src, defs, of] = view === "confirm" ? [orders, STATUSES, statusOf] : view === "thanks" ? [paid, THANKS, thanksOf] : [carts, CART, cartOf];
  const counts = Object.fromEntries(Object.keys(defs).map(k => [k, 0]));
  src.forEach(o => counts[of(o)]++);
  const add = (key, label, n) => {
    const b = el("button","tab"); b.type = "button"; b.setAttribute("aria-pressed", String(filter[view] === key));
    b.append(el("span", null, label), el("span","n", String(n)));
    b.onclick = () => { filter[view] = key; render(); };
    box.append(b);
  };
  Object.entries(defs).forEach(([k,v]) => add(k, v.label, counts[k]));
  add("all", "الكل", src.length);
}

function render(){
  renderTabs(); renderStats();
  const list = $("#list"); list.textContent = "";
  const f = filter[view];
  if (view === "cart"){
    const rows = f === "all" ? carts : carts.filter(o => cartOf(o) === f);
    if (!rows.length){ list.append(el("div","notice", f === "new" ? "مفيش سلات مستنية رسالة دلوقتي. 🎉" : "مفيش سلات في الحالة دي.")); return; }
    rows.forEach(o => list.append(cartCard(o)));
    return;
  }
  if (view === "confirm"){
    let rows = f === "all" ? orders : orders.filter(o => statusOf(o) === f);
    rows = rows.slice().sort((a,b) => (isLate(b) - isLate(a)) || (new Date(b.createdAt) - new Date(a.createdAt)));
    if (!rows.length){ list.append(el("div","notice", f === "new" ? "مفيش أوردرات جديدة محتاجة تأكيد دلوقتي. 🎉" : "مفيش أوردرات في الحالة دي.")); return; }
    rows.forEach(o => list.append(confirmCard(o)));
  } else {
    const rows = f === "all" ? paid : paid.filter(o => thanksOf(o) === f);
    if (!rows.length){ list.append(el("div","notice", f === "topay" ? "مفيش عملاء مستنيين رسالة شكر دلوقتي. 🎉" : "مفيش أوردرات في الحالة دي.")); return; }
    rows.forEach(o => list.append(thanksCard(o)));
  }
}

function infoBlock(o, pills, when){
  const info = el("div","info");
  const top = el("div","top");
  top.append(el("span","oname", o.name), ...pills, el("span","meta", when));
  info.append(top);
  const nm = [o.customer?.firstName, o.customer?.lastName].filter(Boolean).join(" ") || o.shippingAddress?.name || "عميل";
  const who = el("div"); who.append(el("strong", null, nm), document.createTextNode(" · "), el("span","phone", phoneOf(o) || "مفيش رقم"));
  info.append(who);
  const a = o.shippingAddress || {};
  info.append(el("div","meta", [a.city, a.province].filter(Boolean).join("، ")));
  const ul = el("ul","items");
  (o.lineItems?.nodes || []).forEach(i => ul.append(el("li", null, `${i.quantity}× ${i.title}${i.variantTitle ? " — " + i.variantTitle : ""}`)));
  info.append(ul, el("div","total", money(o)));
  return info;
}

function waButton(o, label, text, onSend){
  const phone = egPhone(phoneOf(o));
  const wa = el("a","btn wa", label);
  if (phone){
    wa.href = "https://wa.me/" + phone + "?text=" + encodeURIComponent(text);
    wa.target = "_blank"; wa.rel = "noopener";
    if (onSend) wa.addEventListener("click", onSend);
  } else { wa.setAttribute("aria-disabled","true"); wa.style.opacity = ".5"; }
  return wa;
}
function copyButton(c, text){
  const copy = el("button","btn","نسخ الرسالة"); copy.type = "button";
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(text); copy.textContent = "اتنسخت ✓"; }
    catch { if (!c.querySelector(".msgbox")) c.append(el("div","msgbox", text)); copy.textContent = "حدّد الرسالة وانسخها"; }
    setTimeout(() => copy.textContent = "نسخ الرسالة", 2500);
  };
  return copy;
}

function confirmCard(o){
  const s = statusOf(o);
  const c = el("article", `card s-${s}${isLate(o) ? " late" : ""}`);
  const pills = [el("span",`pill p-${s}`, STATUSES[s].label)];
  if (s === "postponed" && postponeDate(o)) pills.push(el("span","pill p-postponed", "التوصيل: " + postponeDate(o)));
  if (isLate(o)) pills.push(el("span","pill p-late","عدّى 24 ساعة"));
  const paidOnline = isPaidOnline(o);
  if (paidOnline) pills.push(el("span","pill p-confirmed","💳 مدفوع InstaPay"));
  c.append(infoBlock(o, pills, ago(o.createdAt)));

  const act = el("div","actions");
  act.append(waButton(o, "📲 ابعت تأكيد واتساب", confirmMessage(o), () => { if (s === "new") setTags(o, "sent"); }));
  act.append(copyButton(c, confirmMessage(o)));
  act.append(el("div","small","رد العميل:"));
  const row = el("div","row");
  const bOk = el("button","btn ok","✅ تأكيد"); bOk.type = "button"; bOk.onclick = () => setTags(o, "confirmed");
  const bNo = el("button","btn bad","❌ إلغاء"); bNo.type = "button"; bNo.onclick = () => armCancel(o, bNo);
  row.append(bOk, bNo); act.append(row);
  if (!paidOnline){ const bPay = el("button","btn ok","💳 دفع أونلاين"); bPay.type = "button"; bPay.onclick = () => armPaid(o, bPay); act.append(bPay); }
  const pp = el("div","pp");
  const inp = el("input"); inp.type = "date"; inp.id = "d-" + short(o.id); inp.setAttribute("aria-label","يوم التوصيل الجديد");
  inp.min = new Date().toISOString().slice(0,10); inp.value = postponeDate(o);
  const bPp = el("button","btn wait","⏳ تأجيل"); bPp.type = "button";
  bPp.onclick = () => setTags(o, "postponed", inp.value);
  pp.append(inp, bPp); act.append(pp);
  if (s !== "new"){ const r = el("button","btn","↺ رجّعه جديد"); r.type = "button"; r.onclick = () => setTags(o, "new"); act.append(r); }
  const st = el("div","status"); st.id = "st-" + short(o.id); act.append(st);
  if (busy[o.id]) act.querySelectorAll("button").forEach(b => b.disabled = true);
  c.append(act);
  return c;
}

function thanksCard(o){
  const s = thanksOf(o);
  const c = el("article", `card s-${s}`);
  c.append(infoBlock(o, [el("span",`pill p-${s}`, THANKS[s].label)], "وصل " + ago(new Date(paidAt(o)).toISOString())));
  const act = el("div","actions");
  act.append(waButton(o, "💌 ابعت شكر وتقييم", thanksMessage(o), () => { if (s === "topay") setThanks(o, true); }));
  act.append(copyButton(c, thanksMessage(o)));
  if (s === "topay"){ const d = el("button","btn ok","✓ اتبعتله"); d.type = "button"; d.onclick = () => setThanks(o, true); act.append(d); }
  else { const r = el("button","btn","↺ رجّعه"); r.type = "button"; r.onclick = () => setThanks(o, false); act.append(r); }
  const st = el("div","status"); st.id = "st-" + short(o.id); act.append(st);
  if (busy[o.id]) act.querySelectorAll("button").forEach(b => b.disabled = true);
  c.append(act);
  return c;
}

function renderStats(){
  const box = $("#stats");
  box.hidden = !(view === "cart" && loaded.cart);
  if (box.hidden) return;
  box.textContent = "";
  const amt = o => Number(o.totalPriceSet?.shopMoney?.amount || 0);
  const fmt = n => Math.round(n).toLocaleString("ar-EG");
  const sent = carts.filter(o => cartOf(o) !== "new"), won = carts.filter(o => cartOf(o) === "won");
  const wonMoney = won.reduce((t,o) => t + amt(o.customer.lastOrder), 0);
  [[fmt(allCarts.length), "سلة متروكة (آخر 30 يوم)"], [fmt(allCarts.reduce((t,o) => t + amt(o), 0)) + " ج", "قيمتها"],
   [fmt(sent.length), "اتبعتلهم رسالة"], [fmt(won.length), "رجعوا واشتروا بعد الرسالة"],
   [sent.length ? Math.round(won.length / sent.length * 100) + "%" : "—", "نسبة الرجوع"], [fmt(wonMoney) + " ج", "مبيعات رجعت"],
   [fmt(selfBought), "رجعوا اشتروا لوحدهم"], [fmt(noPhone), "من غير رقم (بيوصلهم إيميل)"]]
   .forEach(([v, l]) => { const s = el("div","stat"); s.append(el("b", null, v), el("span", null, l)); box.append(s); });
}

function cartCard(o){
  const s = cartOf(o);
  const c = el("article", `card s-${s === "new" ? "new" : s}`);
  const pills = [el("span", `pill p-${s}`, CART[s].label)];
  if (s === "won") pills.push(el("span","pill p-won", "اشترى بـ " + money(o.customer.lastOrder)));
  c.append(infoBlock(o, pills, ago(o.createdAt)));
  const act = el("div","actions");
  act.append(waButton(o, "🛒 ابعت رسالة السلة", cartMessage(o), () => { if (s === "new") setCart(o, true); }));
  act.append(copyButton(c, cartMessage(o)));
  if (!o.tagTarget) act.append(el("div","small","مفيش حساب عميل، فمش هيتسجّل إنه اتبعتله."));
  else if (s === "new"){ const d = el("button","btn ok","✓ اتبعتله"); d.type = "button"; d.onclick = () => setCart(o, true); act.append(d); }
  else if (s === "sent"){ const r = el("button","btn","↺ رجّعه"); r.type = "button"; r.onclick = () => setCart(o, false); act.append(r); }
  const st = el("div","status"); st.id = "st-" + short(o.id); act.append(st);
  if (busy[o.id]) act.querySelectorAll("button").forEach(b => b.disabled = true);
  c.append(act);
  return c;
}
function setCart(o, on){ if (o.tagTarget) changeTags(o, on ? [] : [cartTag(o)], on ? [cartTag(o)] : []); }

function armCancel(o, btn){
  if (btn.dataset.armed){ setTags(o, "cancelled").then(() => cancelInShopify(o)); return; }
  btn.dataset.armed = "1"; btn.textContent = "متأكد؟ اضغط تاني";
  setTimeout(() => { if (btn.isConnected){ delete btn.dataset.armed; btn.textContent = "❌ إلغاء"; } }, 4000);
}

function armPaid(o, btn){
  if (btn.dataset.armed){ markPaidOnline(o); return; }
  btn.dataset.armed = "1"; btn.textContent = "متأكد إنه حوّل؟ اضغط تاني";
  setTimeout(() => { if (btn.isConnected){ delete btn.dataset.armed; btn.textContent = "💳 دفع أونلاين"; } }, 4000);
}

/* ---------- Shopify calls ---------- */
async function gql(tool, query, variables){
  const res = await mcp.callTool(SERVER, tool, variables ? {query, variables} : {query, first: 50}, {cache:false});
  let p = res.payload;
  if (typeof p === "string"){ try { p = JSON.parse(p); } catch {} }
  return p && p.data ? p.data : p;
}
const MARK_PAID = "mutation($id: ID!){ orderMarkAsPaid(input: {id: $id}){ userErrors{ message } } }";
const ADD = "mutation($id: ID!, $tags: [String!]!){ tagsAdd(id: $id, tags: $tags){ userErrors{ message } } }";
const CANCEL = "mutation($id: ID!){ orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: \"Refused on COD confirmation (GG Orders)\"){ orderCancelUserErrors{ message } } }";
/* Refused/cancelled by the customer: after the tag is saved, cancel the order itself in Shopify (restock, no customer email). */
async function cancelInShopify(o){
  if (!(o.tags || []).includes("COD-Cancelled") || !/^gid:\/\/shopify\/Order\//.test(o.id)) return; // tagging failed: error already shown
  busy[o.id] = true; render(); flash(o, "بيلغي الأوردر على Shopify…");
  try { await gql("graphql_mutation", CANCEL, {id: o.id}); busy[o.id] = false; render(); flash(o, "اتلغى على Shopify ✓ (والمنتجات رجعت المخزن)"); }
  catch (e) { busy[o.id] = false; render(); flash(o, errText(e) + " — الأوردر متعلّم ملغي هنا بس ما اتلغاش على Shopify، الغيه من Shopify بإيدك.", true); }
}
const REMOVE = "mutation($id: ID!, $tags: [String!]!){ tagsRemove(id: $id, tags: $tags){ userErrors{ message } } }";

async function changeTags(o, remove, add){
  if (busy[o.id]) return;
  busy[o.id] = true; render(); flash(o, "بيحفظ…");
  try {
    const target = o.tagTarget || o.id;
    if (remove.length) await gql("graphql_mutation", REMOVE, {id: target, tags: remove});
    if (add.length) await gql("graphql_mutation", ADD, {id: target, tags: add});
    o.tags = (o.tags || []).filter(t => !remove.includes(t)).concat(add);
    busy[o.id] = false; render(); flash(o, "اتحفظ ✓");
  } catch (e) {
    busy[o.id] = false; render();
    flash(o, errText(e) + " ممكن يكون اتحفظ جزئيًا، اضغط تحديث تتأكد.", true);
  }
}
function setTags(o, key, date){
  if (key === "postponed" && !date){ flash(o, "اختار يوم التوصيل الجديد الأول.", true); return; }
  const remove = (o.tags || []).filter(t => ALL_COD_TAGS.includes(t) || /^Deliver-/.test(t));
  const add = [];
  if (STATUSES[key].tag) add.push(STATUSES[key].tag);
  if (key === "postponed") add.push("Deliver-" + date);
  return changeTags(o, remove, add);
}
/* Record the payment on Shopify first: Bosta takes the amount to collect from the order when it ships. Tags come second,
   so a failure leaves the button there to press again, and an order already recorded isn't paid twice. */
async function markPaidOnline(o){
  if (busy[o.id]) return;
  if (o.displayFinancialStatus !== "PAID"){
    busy[o.id] = true; render(); flash(o, "بيسجّل الدفع على Shopify…");
    try { await gql("graphql_mutation", MARK_PAID, {id: o.id}); o.displayFinancialStatus = "PAID"; }
    catch (e) { busy[o.id] = false; render(); flash(o, errText(e) + " الدفع مش متأكد إنه اتسجّل: دوس ↻ تحديث وشوف قبل ما تشحن.", true); return; }
    busy[o.id] = false;
  }
  const remove = (o.tags || []).filter(t => ALL_COD_TAGS.includes(t) || /^Deliver-/.test(t));
  await changeTags(o, remove, ["COD-Confirmed", "Paid-InstaPay"]);
  if (isPaidOnline(o)) flash(o, "اتسجّل مدفوع على Shopify ✓ اشحنه عادي، هيروح لبوسطة من غير تحصيل.");
}
function setThanks(o, on){ changeTags(o, on ? [] : [THANKS_TAG], on ? [THANKS_TAG] : []); }
function flash(o, text, isErr){ const s = document.getElementById("st-" + short(o.id)); if (s){ s.textContent = text; s.className = "status" + (isErr ? " e" : ""); } }

function errText(e){
  switch (e && e.code){
    case "bad_password": return "محتاج تدخل تاني: الباسورد غلط أو الجلسة انتهت. دوس ↻ تحديث ودخّله.";
    case "too_many": return apiErrorText(e);
    case "server_unavailable": return "Shopify مش بيرد دلوقتي. جرّب بعد شوية.";
    case "tool_error": return "Shopify رفض الطلب: " + (e.message || "");
    default: return "حصلت مشكلة في الاتصال. اتأكد من النت وجرّب تاني.";
  }
}

/* Backend: the shared client in api.js; same callTool shape the page used inside Claude. */
mcp = { async callTool(_server, _tool, args){
  let j;
  try { j = await api({ query: args.query, variables: args.variables }); }
  catch (e) {
    if (e.code === "network") throw { ...e, retryable: true };
    if (e.code === "server") throw { code: "server_unavailable", message: e.message, retryable: true };
    if (e.code === "rejected") throw { code: "tool_error", message: e.message };
    throw e;
  }
  const bad = Object.values(j.data || {}).flatMap(v => (v && (v.userErrors || v.orderCancelUserErrors)) || [])[0];
  if (bad) throw { code: "tool_error", message: bad.message };
  return { payload: j };
} };

async function load(){
  const note = $("#note");
  const v = view;
  note.className = "notice"; note.hidden = false; note.textContent = "بيحمّل الأوردرات من Shopify…";
  $("#list").textContent = "";
  $("#refresh").disabled = true;
  try {
    if (v === "confirm"){
      const data = await gql("graphql_query", OPEN_QUERY);
      orders = (data?.orders?.nodes || []).filter(o => (o.paymentGatewayNames || []).some(g => /cash on delivery|cod|الدفع عند الاستلام/i.test(g)));
    } else if (v === "cart"){
      const data = await gql("graphql_query", cartQuery());
      const seen = new Set(); allCarts = [];
      // newest first, so each customer keeps only their latest abandoned checkout
      for (const c of data?.abandonedCheckouts?.nodes || []){
        const k = c.customer?.id || egPhone(phoneOf(c)) || c.id;
        if (seen.has(k)) continue;
        seen.add(k); c.tags = c.customer?.tags || []; c.tagTarget = c.customer?.id; allCarts.push(c);
      }
      const open = allCarts.filter(c => !(boughtAfter(c) && !c.tags.includes(cartTag(c))));
      selfBought = allCarts.length - open.length;
      // no phone = can't WhatsApp them; they're reached by Shopify's recovery email instead
      carts = open.filter(c => egPhone(phoneOf(c)));
      noPhone = open.length - carts.length;
    } else {
      const data = await gql("graphql_query", paidQuery());
      paid = (data?.orders?.nodes || []).filter(o => paidAt(o) >= THANKS_START).sort((a,b) => paidAt(b) - paidAt(a));
    }
    loaded[v] = true;
    note.hidden = true;
    if (view === v) render();
  } catch (e) {
    note.className = "notice err"; note.textContent = errText(e);
    if (e && e.retryable) setTimeout(() => { if (!loaded[v]) load(); }, (e.retryAfterMs || 2000) + Math.random()*1000);
  } finally { $("#refresh").disabled = false; }
}

$("#refresh").onclick = () => { loaded[view] = false; load(); };
// the hash is the current section, so the bottom bar, the buttons and a page refresh all agree
Object.keys(VIEWS).forEach(k => $("#v-" + k).onclick = () => { location.hash = k; });
addEventListener("hashchange", () => { const k = location.hash.slice(1) || "confirm"; if (VIEWS[k] && k !== view) setView(k); });
/* Default offer is built into the page so every device gets it; a device's own edit (even clearing it) overrides. */
const DEFAULT_OFFER = "🎁 وهدية ترحيب مخصوص ليك: خصم 10% على أوردرك، وهيتطبّق لوحده أول ما تفتح اللينك اللي فوق 👆\nولو احتجته، ده الكود:\n*WELCOME10*\nالعرض لفترة محدودة، فمتفوّتهوش 😉";
/* v2 key: the old one-line offer saved on devices would hide the new default */
$("#offer").value = localStorage.getItem("cartOffer2") ?? DEFAULT_OFFER;
$("#offer").oninput = () => { localStorage.setItem("cartOffer2", $("#offer").value); if (view === "cart") render(); };
// the dashboard links straight to a section: orders.html#thanks / #cart
const startView = location.hash.slice(1);
if (VIEWS[startView] && startView !== view) setView(startView); else { renderTabs(); load(); }
