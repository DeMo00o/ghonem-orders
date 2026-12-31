const $ = id => document.getElementById(id);
const r2 = n => Math.round(n * 100) / 100;
const money = n => r2(n).toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2}) + " " + $("cur").value;
const newNo = () => String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
const newId = () => crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
let invId = newId(), dirty = false; // dirty = typed something that isn't in the saved list yet
$("c-no").value = newNo();
/* Wholesale price list (products.js). Picking a name fills its price; the price field stays editable. */
let CATALOG = window.PRODUCTS || []; // laptop: local products.js; elsewhere: loaded from the server below

/* Pure money math, so it can be checked on its own. */
function calc(lines, dType, dVal, paid){
  const sub = r2(lines.reduce((s, i) => s + r2(i.qty * i.price), 0));
  const disc = r2(Math.min(sub, Math.max(0, dType === "pct" ? sub * Math.min(dVal, 100) / 100 : dVal)));
  const net = r2(sub - disc);
  const pay = r2(Math.max(0, paid));
  return { sub, disc, net, paid: pay, due: r2(Math.max(0, net - pay)), change: r2(Math.max(0, pay - net)) };
}

function addRow(focus){
  const r = document.createElement("div"); r.className = "row";
  // With the price list: pick from a dropdown (code + price fill in, only quantity is typed). Without it: free text.
  const pick = CATALOG.length
    ? `<select data-k="desc"><option value="">اختار المنتج…</option><option value="__other">✏️ منتج تاني (اكتبه)</option></select>`
    : `<input data-k="desc" placeholder="اسم المنتج">`;
  r.innerHTML = `<label>المنتج${pick}</label><label>الكود<input data-k="sku" placeholder="GG-001"></label><label>الكمية<input data-k="qty" type="number" min="0" inputmode="numeric" value="1"></label><label>سعر القطعة<input data-k="price" type="number" min="0" step="0.01" inputmode="decimal"></label><button type="button" aria-label="حذف المنتج">✕</button>`;
  r.querySelector("button").onclick = () => { r.remove(); render(); };
  if (CATALOG.length) r.querySelector("[data-k=desc]").lastChild.before(...CATALOG.map(p => el("option", null, p.name))); // as text, never as HTML
  const desc = r.querySelector("[data-k=desc]"), price = r.querySelector("[data-k=price]"), qty = r.querySelector("[data-k=qty]");
  desc.addEventListener("change", () => {
    if (desc.value === "__other"){ const t = document.createElement("input"); t.dataset.k = "desc"; t.placeholder = "اسم المنتج"; desc.replaceWith(t); t.focus(); return; }
    const p = CATALOG.find(c => c.name === desc.value);
    if (p){ price.value = p.price; r.querySelector("[data-k=sku]").value = p.sku || ""; qty.focus(); qty.select(); }
    render();
  });
  $("rows").append(r);
  if (focus) desc.focus(); // not on page load: it would steal focus from the customer name
}
function lines(){
  return [...$("rows").children].map(r => {
    const v = k => r.querySelector(`[data-k=${k}]`).value.trim();
    return { desc: v("desc"), sku: v("sku"), qty: Math.max(0, Number(v("qty")) || 0), price: Math.max(0, Number(v("price")) || 0) };
  }).filter(i => i.desc || i.sku || i.price);
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function render(){
  $("p-no").textContent = $("c-no").value;
  $("p-name").textContent = $("c-name").value;
  $("p-phones").textContent = [$("c-phone").value, $("c-phone2").value].filter(Boolean).join(" · ");
  $("p-addr").textContent = $("c-addr").value;
  const [y, m, d] = ($("c-date").value || "").split("-");
  $("p-date").textContent = d ? `${+d}/${+m}/${y}` : "";
  const list = lines();
  $("p-count").textContent = list.reduce((s, i) => s + i.qty, 0);
  $("p-items").replaceChildren(...list.map((i, n) => {
    const tr = el("tr"), name = el("td");
    name.append(i.desc, el("br"), el("span", "sku", i.sku));
    tr.append(el("td", "idx", n + 1), name, el("td", "c", i.qty), el("td", "m", money(i.price)), el("td", "m", money(i.qty * i.price)));
    return tr;
  }));
  const dType = $("d-type").value, dVal = Number($("d-val").value) || 0;
  let t = calc(list, dType, dVal, Number($("paid").value) || 0);
  const status = $("status").value;
  if (status === "paid" && (inFull || t.paid < t.net)){ $("paid").value = t.net; t = calc(list, dType, dVal, t.net); } // paid in full follows the total when products change
  const rows = [["الإجمالي", money(t.sub)]];
  if (t.disc) rows.push([dType === "pct" ? `الخصم (${Math.min(dVal, 100)}%)` : "الخصم", "− " + money(t.disc), "disc"]);
  rows.push(["الصافي", money(t.net), "net"]);
  if (t.paid) rows.push(["المدفوع", money(t.paid)], t.change ? ["باقي للعميل", money(t.change), "due"] : ["المتبقي", money(t.due), "due"]);
  $("p-totals").replaceChildren(...rows.map(([k, v, c]) => { const dv = el("div", c); dv.append(el("span", null, k), el("span", null, v)); return dv; }));
  $("f-net").textContent = money(t.net);
  $("p-status").replaceChildren(el("span", "pill " + status, $("status").selectedOptions[0].text));
  $("p-terms").replaceChildren(...$("terms").value.split("\n").map(s => s.trim()).filter(Boolean).map(s => el("li", null, s)));
  $("p-cust").hidden = !["c-name", "c-phone", "c-phone2", "c-addr"].some(id => $(id).value.trim());
  document.title = fileName(); // also the file name when printing with Ctrl+P
}
document.addEventListener("input", e => { if (e.target.closest("#saved")) return; dirty = true; $("done").textContent = $("rec").textContent = ""; render(); }); // an edited invoice must not leave the old PDF link on screen
document.addEventListener("change", render);
/* The owner picks the status; the paid amount only has to agree with it. A draft stays a draft whatever is typed. */
const netNow = () => calc(lines(), $("d-type").value, Number($("d-val").value) || 0, 0).net, paidNow = () => Number($("paid").value) || 0;
let inFull = false; // picked "paid in full", as opposed to typing an amount that covers it (maybe with change)
$("status").onchange = () => {
  const s = $("status").value, partial = paidNow() > 0 && paidNow() < netNow();
  if (s === "unpaid" || (s === "part" && !partial)) $("paid").value = "";
  if (s === "part" && !partial) $("paid").focus();
  inFull = s === "paid";
};
$("paid").oninput = () => { inFull = false; if ($("status").value !== "draft") $("status").value = !paidNow() ? "unpaid" : paidNow() < netNow() ? "part" : "paid"; };
$("add").onclick = () => { addRow(true); render(); };
// The number changes only here or on page load: phones can fire "afterprint" before the PDF is saved.
const mayLeave = () => !(dirty && lines().length) || confirm("الفاتورة اللي مفتوحة لسه ماتحفظتش. تسيبها؟");
$("fresh").onclick = () => {
  if (!mayLeave()) return;
  ["c-name", "c-phone", "c-phone2", "c-addr", "d-val", "paid"].forEach(id => { $(id).value = ""; });
  $("rows").replaceChildren(); addRow(); invId = newId(); $("c-no").value = newNo(); $("c-date").value = cairoDay(Date.now()); $("status").value = "draft"; inFull = false; dirty = false; $("done").textContent = $("rec").textContent = ""; render(); scrollTo(0, 0);
};
const fileName = () => ["فاتورة", $("c-no").value, $("c-name").value.trim().replace(/[\\/:*?"<>|]/g, " ")].filter(Boolean).join(" ");
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let doneUrl = "";
/* Issued invoices list the cheapest product first; same price keeps the typed order, rows without a price go last. */
function sortRows(){
  const price = r => { const v = r.querySelector("[data-k=price]").value; return v === "" ? 1e12 : Number(v); };
  $("rows").append(...[...$("rows").children].sort((a, b) => price(a) - price(b)));
}
addEventListener("beforeprint", () => { sortRows(); render(); });
async function makePdf(share){
  const done = $("done"), btns = [$("save"), $("share")];
  if (!lines().length){ done.textContent = "اختار منتج واحد على الأقل."; return; }
  if ($("status").value === "part" && !(paidNow() > 0 && paidNow() < netNow())){ done.textContent = "اكتب العميل دفع كام، أو غيّر حالة الدفع."; return; }
  if (!/^\d{1,12}$/.test($("c-no").value)){ done.textContent = "رقم الفاتورة لازم يكون أرقام بس."; return; }
  btns.forEach(b => b.disabled = true); done.textContent = "بيجهّز الفاتورة…"; sortRows(); render();
  record(); // alongside the PDF: waiting for the server first could make the phone refuse the share sheet
  try {
    const file = new File([await invoicePdf()], fileName() + ".pdf", { type: "application/pdf" });
    URL.revokeObjectURL(doneUrl); doneUrl = URL.createObjectURL(file);
    // a link that stays on screen, in case this browser blocks the automatic download
    const a = el("a", null, "افتح الفاتورة"); a.href = doneUrl; a.target = "_blank"; a.style.fontWeight = "700";
    done.replaceChildren("الفاتورة جاهزة ✓ ", a);
    // iPhone home-screen apps can't download: its share sheet has "Save to Files" and WhatsApp
    if ((share || IOS) && navigator.canShare?.({ files: [file] })){
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; } // closed by the user
    }
    const d = el("a"); d.href = doneUrl; d.download = file.name; document.body.append(d); d.click(); d.remove();
    done.replaceChildren("نزلت في التنزيلات (Downloads) ✓ لو مالقيتهاش: ", a);
  } catch (e) { done.textContent = "ماقدرتش أجهّز الملف: " + e.message; }
  finally { btns.forEach(b => b.disabled = false); }
}

/* ---------- saved invoices ---------- */
const fail = e => e.message === "duplicate_no" ? "الرقم ده موجود على فاتورة تانية. غيّر رقم الفاتورة ودوس حفظ تاني." : e.message === "amount_over_due" ? "المبلغ أكبر من المتبقي." : apiErrorText(e);
async function record(){
  const rec = $("rec"), id = invId; rec.className = ""; rec.textContent = "بيسجّلها في الفواتير…";
  const val = k => $(k).value.trim(), pos = k => Math.max(0, Number($(k).value) || 0);
  try {
    const { invoice: v } = await api({ action: "invoice_save", invoice: { id, no: val("c-no"), date: $("c-date").value || null, name: val("c-name"), phone: val("c-phone"), phone2: val("c-phone2"), addr: val("c-addr"), items: lines(), d_type: $("d-type").value, d_val: r2(pos("d-val")), paid: r2(pos("paid")), draft: $("status").value === "draft", cur: $("cur").value, terms: $("terms").value } });
    if (id !== invId) return; // moved on to another invoice
    dirty = false; const due = r2(v.net - v.paid);
    if ($("status").value === "draft"){ rec.textContent = "اتسجلت مسودة ✓ لما العميل يوافق، اعتمدها من المحفوظة."; return; }
    rec.textContent = "اتسجلت في الفواتير المحفوظة ✓" + (due > 0 ? " المتبقي " + money(due) + (val("c-name") ? "" : ". اكتب الاسم عشان تعرف الفلوس على مين.") : "");
  } catch (e) { rec.className = "bad"; rec.textContent = "ماتسجلتش في الفواتير المحفوظة: " + fail(e); }
}
const dueOf = v => Math.max(0, r2(v.net - v.paid)), cash = (n, cur) => r2(n).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " " + cur;
const totalDue = list => { const by = {}; list.forEach(v => { by[v.cur] = (by[v.cur] || 0) + dueOf(v); }); return Object.entries(by).filter(([, n]) => n > 0).map(([c, n]) => cash(n, c)).join(" + ") || cash(0, "ج.م"); };
let saved = [], filter = "owes";
async function showSaved(){
  document.body.classList.add("list"); $("t-new").setAttribute("aria-pressed", "false"); $("t-saved").setAttribute("aria-pressed", "true"); scrollTo(0, 0);
  $("saved").replaceChildren(el("div", "hint", "بيحمّل الفواتير…"));
  try { saved = (await api({ action: "invoices_list" })).invoices;
    if (filter === "owes" && saved.some(v => v.draft) && !saved.some(v => !v.draft && dueOf(v))) filter = "draft"; // nothing owed yet: open on the drafts
    drawSaved(); }
  catch (e) { $("saved").replaceChildren(el("div", "hint", "الفواتير ماحمّلتش: " + fail(e))); }
}
function showForm(){ document.body.classList.remove("list"); $("t-new").setAttribute("aria-pressed", "true"); $("t-saved").setAttribute("aria-pressed", "false"); }
function drawSaved(){
  const real = saved.filter(v => !v.draft), owes = real.filter(v => dueOf(v) > 0), sets = { owes, draft: saved.filter(v => v.draft), paid: real.filter(v => !dueOf(v)), all: saved };
  const top = el("div", "owed", "ليك عند عملاء الجملة"); top.append(el("b", null, totalDue(owes)), el("span", "m", owes.length ? `من ${owes.length} فاتورة` : "مفيش فواتير عليها فلوس"));
  const chips = el("div", "chips"); chips.append(...Object.entries({ owes: "عليها فلوس", draft: "مسودات", paid: "خلص حسابها", all: "الكل" }).map(([k, t]) => { const b = el("button", null, `${t} (${sets[k].length})`); b.type = "button"; b.setAttribute("aria-pressed", String(filter === k)); b.onclick = () => { filter = k; drawSaved(); }; return b; }));
  $("saved").replaceChildren(top, chips, ...sets[filter].map(invCard));
  if (!sets[filter].length) $("saved").append(el("div", "hint", saved.length ? "مفيش فواتير هنا." : "لسه مفيش فواتير محفوظة. أي فاتورة تحفظها أو تبعتها هتظهر هنا."));
}
function invCard(v){
  const due = dueOf(v), c = el("div", "inv" + (v.draft ? " draft" : due ? " owes" : "")), r1 = el("div", "r"), acts = el("div", "actions"), msg = el("div", "m bad");
  r1.append(el("span", "nm", v.name || v.phone || "من غير اسم"), v.draft ? el("span", "m", "مسودة") : el("span", "due" + (due ? "" : " ok"), due ? "باقي " + cash(due, v.cur) : "خلص الحساب ✓"));
  const day = v.date ? v.date.split("-").reverse().map(Number).join("/") : "من غير تاريخ", age = v.date ? Math.floor((Date.now() - new Date(v.date)) / 864e5) : 0;
  c.append(r1, el("div", "m", `رقم ${v.no} · ${day}${due && !v.draft && age > 0 ? ` · من ${age} يوم` : ""}`), el("div", "m", `الإجمالي ${cash(v.net, v.cur)} · المدفوع ${cash(v.paid, v.cur)}`), acts, msg);
  const btn = (t, f, cls) => { const b = el("button", cls, t); b.type = "button"; b.onclick = () => f(b); acts.append(b); };
  const run = async (b, body, then) => { b.disabled = true; msg.textContent = ""; try { then(await api(body)); drawSaved(); } catch (e) { msg.textContent = fail(e); b.disabled = false; } };
  if (v.draft) btn("✅ اعتمدها", b => run(b, { action: "invoice_approve", id: v.id }, () => { v.draft = false; filter = dueOf(v) ? "owes" : "paid"; if (v.id === invId){ $("status").value = !v.paid ? "unpaid" : dueOf(v) ? "part" : "paid"; render(); } }), "main");
  else if (due) btn("💵 سجّل دفعة", b => {
    const p = el("div", "pay"), i = el("input"), ok = el("button", "main", "تأكيد"); b.hidden = true; ok.type = "button";
    i.type = "number"; i.min = "0"; i.step = "0.01"; i.inputMode = "decimal"; i.value = due; i.setAttribute("aria-label", "مبلغ الدفعة");
    ok.onclick = () => run(ok, { action: "invoice_pay", id: v.id, amount: r2(Number(i.value) || 0) }, j => { Object.assign(v, j.invoice); if (v.id === invId){ $("paid").value = v.paid; $("status").value = dueOf(v) ? "part" : "paid"; render(); } });
    p.append(i, ok); c.insertBefore(p, acts); i.focus(); i.select();
  }, "main");
  btn("📄 افتح", () => openInvoice(v));
  btn("🗑️ حذف", b => { if (confirm(`تحذف فاتورة ${v.no}؟`)) run(b, { action: "invoice_delete", id: v.id }, () => { saved = saved.filter(x => x !== v); }); });
  return c;
}
function openInvoice(v){
  if (!mayLeave()) return;
  invId = v.id; inFull = false;
  for (const [id, x] of Object.entries({ "c-no": v.no, "c-name": v.name, "c-phone": v.phone, "c-phone2": v.phone2, "c-addr": v.addr, "c-date": v.date || "", "d-type": v.d_type, "d-val": v.d_val || "", paid: v.paid || "", cur: v.cur, terms: v.terms, status: v.draft ? "draft" : !v.paid ? "unpaid" : dueOf(v) ? "part" : "paid" })) $(id).value = x;
  $("rows").replaceChildren();
  for (const i of v.items){
    addRow(); const r = $("rows").lastChild, f = k => r.querySelector(`[data-k=${k}]`);
    if (f("desc").tagName === "SELECT" && !CATALOG.some(p => p.name === i.desc)){ f("desc").value = "__other"; f("desc").dispatchEvent(new Event("change")); }
    for (const k of ["desc", "sku", "qty", "price"]) f(k).value = i[k]; // the prices agreed on that invoice, not today's list
  }
  dirty = false; $("done").textContent = $("rec").textContent = ""; render(); showForm(); scrollTo(0, 0);
}
$("t-new").onclick = showForm;
$("t-saved").onclick = showSaved;
$("save").onclick = () => makePdf(false);
$("share").onclick = () => makePdf(true);
$("share").hidden = !navigator.canShare?.({ files: [new File(["x"], "x.pdf", { type: "application/pdf" })] });
$("c-date").value = cairoDay(Date.now());
addRow();
render();
// price list from the protected server, so the product dropdown works on the phone and the web link too
api({ action: "products_get" }).then(j => {
  if (!j.products?.length) return;
  CATALOG = j.products.map(p => ({ sku: p.sku, name: p.name, price: Number(p.price) }));
  if (!lines().length){ $("rows").replaceChildren(); addRow(); } // only swap the empty starter row
}).catch(() => {});

if (location.hash === "#saved") showSaved(); // link from the home page

// self-check of the money math
const L = [{qty:2, price:480}, {qty:4, price:490}];
console.assert(calc(L, "pct", 10, 0).net === 2628, "10% off 2920");
console.assert(calc(L, "amt", 500, 1000).due === 1420, "amount discount + partial pay");
console.assert(calc(L, "pct", 150, 0).net === 0, "discount capped at total");
console.assert(calc(L, "amt", 0, 3000).change === 80, "overpay shows change");
console.assert(/^\d{7}$/.test(newNo()), "invoice number is 7 digits");
