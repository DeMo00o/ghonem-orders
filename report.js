const $ = id => document.getElementById(id);
const r2 = n => Math.round(n * 100) / 100, sum = a => r2(a.reduce((s, x) => s + x, 0));
const DEFAULT_EXPENSES = ["Bosta Fees", "Marketing", "Material", "Factory"]; // same lines as the owner's old monthly sheet

/* ---------- order rules ---------- */
// Bosta updates these on the Shopify shipment. Before the courier picks it up the status is only one of:
const NOT_MOVED = ["FULFILLED", "MARKED_AS_FULFILLED", "CONFIRMED", "SUBMITTED", "LABEL_PRINTED", "LABEL_PURCHASED", "LABEL_VOIDED"];
const isInsta = o => (o.tags || []).includes("Paid-InstaPay");
const isCod = o => (o.paymentGatewayNames || []).some(g => /cash on delivery|cod|الدفع عند الاستلام/i.test(g));
/* delivered | returned | transit | cancelled | unshipped */
function classify(o){
  const f = (o.fulfillments || []).map(x => x.displayStatus).filter(s => s !== "CANCELED");
  if (f.includes("DELIVERED")) return "delivered";
  if (f.includes("NOT_DELIVERED")) return "returned";
  if (o.cancelledAt) return f.some(s => !NOT_MOVED.includes(s)) ? "returned" : "cancelled";
  if (!f.length) return "unshipped";
  // cash landed on a shipped order = the customer paid the courier (InstaPay is paid before shipping, so it proves nothing)
  return isCod(o) && !isInsta(o) && amount(o.totalReceivedSet) > 0 ? "delivered" : "transit";
}
function sourceOf(o){
  const v = o.customerJourneySummary?.firstVisit, u = v?.utmParameters;
  if (!v) return o.sourceName === "web" ? "غير معروف" : "أوردر يدوي";
  const pick = s => /insta|^ig$/i.test(s || "") ? "انستجرام" : /facebook|^fb$/i.test(s || "") ? "فيسبوك" : /google/i.test(s || "") ? "جوجل" : /tiktok/i.test(s || "") ? "تيك توك" : /whatsapp/i.test(s || "") ? "واتساب" : "";
  const name = pick(v.source) || pick(u?.source) || (v.source === "direct" ? "دخول مباشر" : "مصدر تاني");
  return /paid|cpc|ads/i.test(u?.medium || "") ? name + " (إعلان)" : name;
}
function toRow(o){
  const kind = classify(o), refunded = amount(o.totalRefundedSet);
  return {
    kind, name: o.name, day: cairoDay(o.createdAt), customer: o.shippingAddress?.name || o.customer?.displayName || "", phone: o.shippingAddress?.phone || "",
    items: (o.lineItems?.nodes || []).map(i => `${i.title}${i.variantTitle ? " - " + i.variantTitle : ""} x ${i.quantity}`).join(" + "),
    place: o.shippingAddress?.province || "", pay: isInsta(o) ? "InstaPay" : isCod(o) ? "COD" : "Online", source: sourceOf(o),
    // collected = what the customer really paid; a returned order was never paid, so show what it was worth
    amount: r2(kind === "delivered" ? amount(o.totalReceivedSet) - refunded : amount(o.totalPriceSet)), refunded,
  };
}

/* ---------- loading ---------- */
const DAY = 864e5;
const FIELDS = "name createdAt cancelledAt tags sourceName paymentGatewayNames totalPriceSet { shopMoney { amount } } totalReceivedSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } } customer { displayName } shippingAddress { name phone province } lineItems(first: 20) { nodes { title quantity variantTitle } } fulfillments { displayStatus trackingInfo { number } } customerJourneySummary { firstVisit { source utmParameters { source medium } } }";
/* The month's orders plus the 15 days before it: a parcel Bosta got this month can belong to an older order. */
function fetchAround(m){ const [y, mo] = m.split("-").map(Number); return fetchOrders(Date.UTC(y, mo - 1, 1) - 15 * DAY, Date.UTC(y, mo, 1) + DAY, FIELDS); }
const inMonth = (m, t) => cairoDay(t).startsWith(m);

/* The month's delivered (45) and returned (46) Bosta shipments, with a day extra on both sides (callers keep the month by Cairo date). */
async function fetchBosta(m, daysAfter = 1){
  const [y, mo] = m.split("-").map(Number), iso = t => new Date(t).toISOString(), seen = new Map();
  for (let page = 1; page <= 40; page++){
    const l = (await api({ action: "bosta_search", params: { stateCodes: ["45", "46"], page, limit: 50, createdAtStart: iso(Date.UTC(y, mo - 1, 1) - DAY), createdAtEnd: iso(Date.UTC(y, mo, 1) + daysAfter * DAY) } })).deliveries;
    const before = seen.size; l.forEach(d => seen.set(d.tracking, d));
    if (seen.size === before) break; // an empty or repeated page: that was all
  }
  return [...seen.values()];
}
/* Rows for the shipments that never were Shopify orders. Bosta doesn't document its paging, so first prove the list is complete:
   it must contain the shipments Shopify already knows were delivered. Otherwise throw instead of showing wrong totals. */
const tracks = o => (o.fulfillments || []).flatMap(f => (f.trackingInfo || []).map(t => t.number)).filter(Boolean);
const ownSale = d => !d.shopify && !/exchange|customer.?return|cash/i.test(d.type); // exchanges and pickups are not sales
function bostaOnly(m, orders, list){
  const got = new Set(list.map(d => d.tracking));
  const known = orders.filter(o => inMonth(m, o.createdAt) && o.fulfillments.some(f => f.displayStatus === "DELIVERED") && tracks(o).length);
  const missing = known.filter(o => !tracks(o).some(t => got.has(t)));
  if (known.length < 3 || missing.length > known.length * .05) throw { code: "bosta_incomplete" };
  const shop = new Set(orders.flatMap(tracks));
  return list.filter(d => inMonth(m, d.createdAt) && !shop.has(d.tracking) && ownSale(d))
    .map(d => ({ kind: d.state === 45 ? "delivered" : "returned", name: "بوسطة " + d.tracking, day: cairoDay(d.createdAt), customer: d.name, phone: d.phone, items: d.items, place: d.city, pay: d.cod > 0 ? "COD" : "Online", source: "بوسطة (برّه Shopify)", amount: r2(d.cod), refunded: 0 }));
}

let month = "", data = [], expenses = [], list = "delivered", ready = false;
const of = kind => data.filter(r => r.kind === kind);
/* What wholesale customers paid on the month's agreed invoices (not drafts), by invoice date. When Bosta collected some of it, that
   shipment is already in the orders list, so it is taken off here: same phone, shipped in the month or up to 31 days after. */
function wholesale(m, invoices, shipped, orders = []){
  const tail = p => String(p || "").replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\D/g, "").slice(-10), pool = {}, shop = new Set(orders.flatMap(tracks));
  for (const d of shipped) if (d.state === 45 && ownSale(d) && !shop.has(d.tracking) && cairoDay(d.createdAt) >= m + "-01" && d.cod > 0 && tail(d.phone)) pool[tail(d.phone)] = (pool[tail(d.phone)] || 0) + d.cod;
  return invoices.filter(v => isBill(m, v)).map(v => {
    let via = 0;
    for (const k of [tail(v.phone), tail(v.phone2)]){ const take = Math.min(v.paid - via, pool[k] || 0); if (k && take > 0){ pool[k] -= take; via += take; } }
    return { ...v, via: r2(via), counted: r2(v.paid - via) };
  });
}
const isBill = (m, v) => !v.draft && v.cur === "ج.م" && (v.date || "").startsWith(m);
let bills = [], drafts = 0;
const billed = () => sum(bills.map(v => v.counted));
const collected = () => sum(of("delivered").map(r => r.amount));
const namedExpenses = () => expenses.filter(e => e.name.trim() || e.amount);
const spent = () => sum(expenses.map(e => e.amount));

async function load(){
  const m = month = $("month").value, note = $("note");
  data = []; expenses = []; ready = false; bills = []; drafts = 0; $("xlsx").disabled = true; $("saved").textContent = "";
  note.hidden = false; note.className = "note"; note.textContent = "بيجمّع أوردرات الشهر من Shopify…"; render();
  try {
    const [orders, exp, { invoices }] = await Promise.all([fetchAround(m), api({ action: "expenses_get", month: m }), api({ action: "invoices_list" })]);
    if (m !== month) return; // another month was picked meanwhile
    data = orders.filter(o => inMonth(m, o.createdAt)).map(toRow);
    expenses = exp.items.length ? exp.items : DEFAULT_EXPENSES.map(name => ({ name, amount: 0 }));
    ready = true; note.textContent = "بيجيب شحنات بوسطة…"; render(); renderExpenses();
    let msg, bad = false;
    try {
      const shipped = await fetchBosta(m, invoices.some(v => isBill(m, v)) ? 31 : 1), extra = bostaOnly(m, orders, shipped);
      if (m !== month) return;
      bills = wholesale(m, invoices, shipped, orders);
      data = [...data, ...extra].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
      msg = `أوردرات Shopify وبوسطة مع بعض. منهم ${extra.length} من بوسطة مش موجودين على Shopify.`;
    } catch (e) {
      if (m !== month) return;
      bad = e.code !== "not_configured"; bills = wholesale(m, invoices, []); // no Bosta rows in the list either, so nothing is counted twice
      msg = "الأرقام دي لأوردرات Shopify بس. " + (!bad ? "الأوردرات اللي اتشحنت من بوسطة على طول هتظهر هنا لما تتوصل بوسطة."
        : e.code === "bosta_incomplete" ? "قايمة بوسطة طلعت ناقصة، فماضفتهاش عشان الإجمالي مايبقاش غلط." : "شحنات بوسطة ماحمّلتش: " + apiErrorText(e));
    }
    drafts = invoices.filter(v => v.draft && (v.date || "").startsWith(m)).length;
    const via = sum(bills.map(v => v.via)), foreign = invoices.filter(v => !v.draft && v.cur !== "ج.م" && (v.date || "").startsWith(m)).length;
    if (via) msg += ` ${fmtMoney(via)} من فواتير الجملة حصّلتها بوسطة، ومحسوبة مرة واحدة مع أوردراتها.`;
    if (foreign) msg += ` ${foreign} فاتورة جملة بعملة غير الجنيه مش داخلة في الحساب.`;
    const limit = cairoDay(Date.now() - 60 * DAY); // Shopify's cut-off for apps
    if (limit > m + "-01"){ bad = true; msg = `الشهر ده ناقص: الأوردرات اللي قبل ${shortDay(limit)} مش ظاهرة، لأن Shopify بيدّي آخر 60 يوم بس. ` + msg; }
    $("xlsx").disabled = false; note.className = "note" + (bad ? " err" : ""); note.textContent = msg;
  } catch (e) {
    if (m !== month) return;
    note.className = "note err"; note.textContent = apiErrorText(e);
  }
  render(); renderExpenses();
}

/* ---------- expenses: saved on every change ---------- */
let saving = Promise.resolve();
function saveExpenses(){
  if (!ready) return;
  const m = month, items = expenses.filter(e => e.name.trim() || e.amount).map(e => ({ name: e.name.trim() || "مصروف", amount: e.amount })), s = $("saved");
  s.textContent = "بيحفظ…";
  // one after the other, so an older save can't land on top of a newer one
  saving = saving.then(() => api({ action: "expenses_set", month: m, items })).then(() => { s.textContent = "اتحفظ ✓"; }, e => { s.textContent = "ماتحفظش: " + apiErrorText(e); });
}
function renderExpenses(){
  $("addExp").disabled = !ready;
  $("exps").replaceChildren(...expenses.map(e => {
    const d = h("div", "exp"), n = h("input"), a = h("input"), x = h("button", "btn", "✕");
    n.value = e.name; n.placeholder = "اسم المصروف"; n.maxLength = 80; n.setAttribute("aria-label", "اسم المصروف");
    a.type = "number"; a.min = "0"; a.step = "0.01"; a.inputMode = "decimal"; a.placeholder = "0"; a.value = e.amount || ""; a.setAttribute("aria-label", "المبلغ");
    x.type = "button"; x.setAttribute("aria-label", "حذف المصروف");
    n.oninput = () => { e.name = n.value; };
    a.oninput = () => { e.amount = r2(Math.max(0, Number(a.value) || 0)); render(); };
    n.onchange = a.onchange = saveExpenses;
    x.onclick = () => { expenses.splice(expenses.indexOf(e), 1); render(); renderExpenses(); saveExpenses(); };
    d.append(n, a, x); return d;
  }));
}

/* ---------- screen ---------- */
function render(){
  const D = of("delivered"), R = of("returned"), net = r2(collected() + billed() - spent());
  const kpi = (k, v, d, cls) => { const c = h("div", "kpi " + (cls || "")); c.append(h("div", "k", k), h("div", "v", v), h("div", "d", d)); return c; };
  $("kpis").replaceChildren(
    kpi("صافي الربح", fmtMoney(net), "اللي اتجمع + الجملة − المصاريف", "hi" + (net < 0 ? " neg" : "")),
    kpi("اتجمع من العملاء", fmtMoney(collected()), fmtInt(D.length) + " أوردر وصل"),
    kpi("فواتير الجملة", fmtMoney(billed()), (bills.length ? `مدفوع من ${bills.length} فاتورة · باقي ${fmtMoney(sum(bills.map(v => Math.max(0, v.net - v.paid))))}` : "مفيش فواتير معتمدة") + (drafts ? ` · ${drafts} مسودة مش محسوبة` : "")),
    kpi("المصاريف", fmtMoney(spent()), "اللي كتبتها تحت"),
    kpi("المرتجعات", fmtInt(R.length), "قيمتها " + fmtMoney(sum(R.map(r => r.amount)))));
  $("rest").textContent = data.length ? `إجمالي أوردرات الشهر ${data.length}: وصل ${D.length} · مرتجع ${R.length} · لسه في الطريق ${of("transit").length} · اتلغى قبل الشحن ${of("cancelled").length} · لسه ماتشحنش ${of("unshipped").length}` : "";

  const src = Object.entries(D.reduce((m, r) => { const s = m[r.source] ??= { n: 0, v: 0 }; s.n++; s.v += r.amount; return m; }, {})).sort((a, b) => b[1].v - a[1].v);
  $("sources").replaceChildren(...src.map(([name, s]) => { const b = h("div", "bar"), t = h("div", "t"), i = h("span"); i.style.width = (src[0][1].v ? s.v / src[0][1].v * 100 : 0) + "%"; t.append(i); b.append(h("span", null, name), h("span", "muted", `${s.n} أوردر · ${fmtMoney(s.v)}`), t); return b; }));
  if (!src.length) $("sources").append(h("div", "muted", "مفيش بيانات."));

  const line = (k, v, cls) => { const d = h("div", "line " + (cls || "")); d.append(h("span", null, k), h("span", "v", v)); return d; };
  $("sum").replaceChildren(line("إجمالي الأوردرات", fmtMoney(collected()), "ok"), ...(billed() ? [line("مدفوع من فواتير الجملة", fmtMoney(billed()), "ok")] : []),
    line("صافي الربح", fmtMoney(net), "net " + (net < 0 ? "bad" : "ok")), h("h2", "bad", "المصاريف"),
    ...namedExpenses().map(e => line(e.name || "مصروف", fmtMoney(e.amount))), line("إجمالي المصاريف", fmtMoney(spent()), "net bad"));

  $("s-delivered").textContent = `✅ وصلت (${D.length})`; $("s-returned").textContent = `↩️ مرتجعات (${R.length})`;
  for (const k of ["delivered", "returned"]) $("s-" + k).setAttribute("aria-pressed", String(list === k));
  const show = of(list);
  $("rows").replaceChildren(...show.map(r => {
    const tr = h("tr");
    tr.append(h("td", "no", `${r.name} · ${shortDay(r.day)}`), h("td", "nm", r.customer), h("td", "amt", r.amount ? fmtMoney(r.amount) : "—"), h("td", "it", r.items), h("td", "ph", r.phone), h("td", "wh", r.place), h("td", "pay", r.pay + (r.refunded ? " · رجعله " + fmtMoney(r.refunded) : "")), h("td", "src", r.source));
    return tr;
  }));
  if (!show.length){ const tr = h("tr"), td = h("td", "muted no", ready ? "مفيش أوردرات هنا الشهر ده." : "—"); td.colSpan = 8; tr.append(td); $("rows").append(tr); }
}
const shortDay = d => +d.slice(8) + "/" + +d.slice(5, 7);

/* ---------- Excel ---------- */
/* The owner's own monthly sheet, same columns, colours and order: delivered orders, then Total, Net Profit, Expenses line by line and their Total.
   Wholesale gets its own line only when some was paid. Both sums include the empty row before them, so rows added there are counted. */
function monthSheet(D, E){
  const [y, mo] = month.split("-"), n = D.length, c = (v, st) => ({ v, st }), rows = [], heights = [];
  const put = (height, ...cells) => { rows.push(cells.length ? [null, null, ...cells] : []); heights.push(height); };
  const line = (height, look, label, money) => put(height, null, null, c(label, look), null, money);
  put(34, c(`${y} Orders ${+mo}`, "title"));
  put(20, ...["Number", "Date", "Name", "Mobile", "Cart", "Balance", "Location", "Paid by", "Done"].map(t => c(t, "head")));
  for (let i = 0; i <= n; i++){ // one spare row at the end
    const r = D[i], b = i % 2 ? "2" : "", day = r && (Date.UTC(...r.day.split("-").map((x, k) => x - (k === 1))) - Date.UTC(1899, 11, 30)) / DAY;
    put(r ? Math.max(26, 14 * Math.ceil(r.items.length / 28)) : 26, ...(r ? [c(i + 1, "no" + b), c(day, "date" + b), c(r.customer, "name" + b), c(r.phone, "phone" + b), c(r.items, "text" + b), c(r.amount, "money" + b), c(r.place, "text" + b), c(r.pay === "COD" ? "COD" : "Online", "text" + b), c("✔", "done" + b)]
      : ["no", "date", "name", "phone", "text", "money", "text", "text", "done"].map(k => ({ st: k + b }))));
  }
  const W = billed() ? n + 8 : 0, T = n + 6, N = (W || T) + 2, first = N + 6, X = first + E.length + 1;
  put(15); put(15);
  line(21, "label", "Total", { f: `SUM(H3:H${n + 3})`, v: collected(), st: "total" }); put(15);
  if (W){ line(21, "label", "Wholesale", { f: `'الجملة'!K${bills.length + 2}`, v: billed(), st: "total" }); put(15); }
  line(21, "label", "Net Profit", { f: `G${T}${W ? "+G" + W : ""}-G${X}`, v: r2(collected() + billed() - spent()), st: "total" }); put(15); put(15);
  put(21, null, null, c("Expenses", "exp"), { st: "exp" }, { st: "exp" }); put(15); put(15);
  E.forEach((e, i) => line(22, i % 2 ? "item2" : "item", e.name, { v: e.amount, st: i % 2 ? "cost2" : "cost" })); put(15);
  line(21, "label", "Total", { f: `SUM(G${first}:G${X - 1})`, v: spent(), st: "cost" });
  return { name: `Orders ${+mo}`, rows, heights, widths: [3.3, 0.9, 9.7, 14.7, 30.7, 17.7, 30.7, 13.7, 15.7, 11.7, 8.7], plain: true, freeze: 2 };
}
function sheets(){
  const head = ["م", "رقم الأوردر", "التاريخ", "الاسم", "الموبايل", "المنتجات", "المبلغ", "المحافظة", "الدفع", "المصدر"], widths = [5, 13, 12, 24, 18, 60, 13, 16, 11, 22];
  const table = rows => {
    const n = rows.length;
    return [head, ...rows.map((r, i) => [{ v: i + 1, int: true }, r.name, r.day, r.customer, r.phone, r.items, r.amount, r.place, r.pay, r.source]),
      [null, null, null, null, null, { v: "الإجمالي", bold: true }, n ? { f: `SUM(G2:G${n + 1})`, v: sum(rows.map(r => r.amount)), bold: true, fill: true } : { v: 0, bold: true, fill: true }]];
  };
  const D = of("delivered"), R = of("returned"), E = namedExpenses();
  const n = bills.length, B = (k, f) => n ? { f, v: k, bold: true } : { v: 0, bold: true };
  const trade = [["م", "رقم الفاتورة", "التاريخ", "العميل", "الموبايل", "المنتجات", "الإجمالي", "المدفوع", "الباقي", "منها مع بوسطة", "داخل الحساب"],
    ...bills.map((v, i) => [{ v: i + 1, int: true }, v.no, v.date, v.name, v.phone, v.items.map(x => `${x.desc} x ${x.qty}`).join(" + "), v.net, v.paid, { f: `G${i + 2}-H${i + 2}`, v: r2(v.net - v.paid) }, v.via, { f: `H${i + 2}-J${i + 2}`, v: v.counted }]),
    [null, null, null, null, null, { v: "الإجمالي", bold: true }, ...["net", "paid", null, "via", "counted"].map((k, c) => B(sum(bills.map(v => k ? v[k] : v.net - v.paid)), `SUM(${"GHIJK"[c]}2:${"GHIJK"[c]}${n + 1})`))]];
  return [monthSheet(D, E), { name: "مرتجعات", rows: table(R), widths, rtl: true }, { name: "الجملة", rows: trade, widths: [5, 14, 12, 24, 18, 60, 13, 13, 13, 15, 14], rtl: true }];
}
$("xlsx").onclick = () => {
  const a = h("a"); a.href = URL.createObjectURL(makeXlsx(sheets())); a.download = `Ghonem Group Orders - ${month}.xlsx`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};

/* ---------- start ---------- */
{ // newest first, back to the last month Shopify still shows part of
  const [y, m] = cairoDay(Date.now()).split("-").map(Number), oldest = cairoDay(Date.now() - 60 * DAY).slice(0, 7);
  for (let i = 0; i < 4; i++){ const d = new Date(Date.UTC(y, m - 1 - i, 1)); if (d.toISOString().slice(0, 7) < oldest) break; const o = h("option", null, d.toLocaleDateString("ar-EG-u-nu-latn", { month: "long", year: "numeric", timeZone: "UTC" })); o.value = d.toISOString().slice(0, 7); $("month").append(o); }
}
$("month").onchange = load;
$("addExp").onclick = () => { expenses.push({ name: "", amount: 0 }); renderExpenses(); $("exps").lastChild.querySelector("input").focus(); };
for (const k of ["delivered", "returned"]) $("s-" + k).onclick = () => { list = k; render(); };
load();

// self-check: wholesale money collected by Bosta is counted once, drafts and other months are left out
{ const v = (x) => ({ draft: false, cur: "ج.م", date: "2026-11-10", phone: "+20 100 111 2222", phone2: "", net: 1000, paid: 1000, ...x }), s = (cod, x) => ({ state: 45, shopify: false, type: "Send", createdAt: "2026-12-05T10:00:00Z", tracking: "", cod, phone: "01001112222", ...x });
  const t = (inv, ship) => wholesale("2026-11", inv, ship).map(b => b.counted).join();
  [[t([v()], []), "1000"], [t([v()], [s(800)]), "200"], [t([v(), v()], [s(1500)]), "0,500"], [t([v({ paid: 0 })], [s(800)]), "0"], [t([v()], [s(800, { shopify: true }), s(800, { state: 46 }), s(800, { phone: "0109" }), s(800, { type: "Exchange" }), s(800, { createdAt: "2026-10-31T10:00:00Z" })]), "1000"], [t([v({ draft: true }), v({ date: "2026-12-01" }), v({ cur: "ر.س" })], []), ""], [t([v({ phone: "" })], [s(800, { phone: "" })]), "1000"]].forEach(([got, want], i) => console.assert(got === want, "wholesale rule " + i + ": " + got + " != " + want)); }
// self-check of the order rules
{ const o = (st, x) => ({ paymentGatewayNames: ["Cash on Delivery (COD)"], fulfillments: st.map(s => ({ displayStatus: s })), totalReceivedSet: { shopMoney: { amount: "0" } }, ...x }), paid = { totalReceivedSet: { shopMoney: { amount: "1070" } } }, c = { cancelledAt: "x" };
  const t = [[o(["DELIVERED", "CANCELED"]), "delivered"], [o(["FULFILLED"], paid), "delivered"], [o(["FULFILLED"], { ...paid, tags: ["Paid-InstaPay"] }), "transit"], [o(["NOT_DELIVERED"], c), "returned"], [o(["NOT_DELIVERED"]), "returned"], [o(["FULFILLED"], c), "cancelled"], [o(["IN_TRANSIT"], c), "returned"], [o([], c), "cancelled"], [o([]), "unshipped"], [o(["OUT_FOR_DELIVERY"]), "transit"]];
  t.forEach(([x, want], i) => console.assert(classify(x) === want, "order rule " + i + ": " + classify(x) + " != " + want)); }
