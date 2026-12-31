const $ = id => document.getElementById(id);
const SRC = { facebook: "فيسبوك", instagram: "انستجرام", google: "جوجل", bing: "بينج", tiktok: "تيك توك", whatsapp: "واتساب" };
const srcName = r => r.referrer_name ? (SRC[String(r.referrer_name).toLowerCase()] || r.referrer_name) : ({ direct: "دخول مباشر", search: "بحث", email: "إيميل", social: "سوشيال" }[r.referrer_source] || r.referrer_source || "غير معروف");
const dayName = d => new Date(d + "T12:00:00").toLocaleDateString("ar-EG", { weekday: "long" }) + " " + (+d.slice(8)) + "/" + (+d.slice(5, 7));

function kpi(label, today, yesterday, fmt = fmtInt, hi = false){
  const c = h("div", "kpi" + (hi ? " hi" : ""));
  if (today == null){ c.append(h("div", "k", label), h("div", "v", "—"), h("div", "d", "مستني تفعيل التحليلات")); return c; } // unknown is not zero
  c.append(h("div", "k", label), h("div", "v", fmt(today)));
  const d = h("div", "d", "امبارح: " + fmt(yesterday) + " ");
  if (yesterday > 0){ const p = Math.round((today - yesterday) / yesterday * 100); d.append(h("b", p >= 0 ? "up" : "down", (p >= 0 ? "▲ " : "▼ ") + Math.abs(p) + "%")); }
  c.append(d); return c;
}
function bars(box, rows){ // rows: [label, value, display]
  const max = Math.max(1, ...rows.map(r => r[1]));
  box.replaceChildren(...(rows.length ? rows.map(([l, v, shown]) => { const b = h("div", "bar"), t = h("div", "t"), s = h("span"); s.style.width = (v / max * 100) + "%"; t.append(s); b.append(h("div", "lab", l), t, h("div", "muted", shown ?? fmtInt(v))); return b; }) : [h("div", "muted", "مفيش بيانات لسه.")]));
}

// orders still waiting for a COD decision (same rule as the confirm page: no Confirmed/Cancelled tag yet)
const OPEN = `{ orders(first: 100, query: "status:open fulfillment_status:unfulfilled") { nodes { tags paymentGatewayNames createdAt } } }`;

async function load(){
  const note = $("note"); note.className = "note"; note.hidden = false; note.textContent = "بيحمّل بيانات النهارده…";
  $("date").textContent = new Date().toLocaleDateString("ar-EG-u-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const DAY = 864e5, now = Date.now();
  const [sess, src, sold, open, bills] = await Promise.allSettled([
    shopifyql("FROM sessions SHOW online_store_visitors, sessions_with_cart_additions, sessions_that_reached_checkout, conversion_rate TIMESERIES day SINCE -6d UNTIL today"),
    shopifyql("FROM sessions SHOW sessions GROUP BY referrer_source, referrer_name DURING today ORDER BY sessions DESC LIMIT 6"),
    fetchOrders(now - 30 * DAY, now + DAY, "createdAt cancelledAt currentTotalPriceSet { shopMoney { amount } } lineItems(first: 20) { nodes { title quantity discountedTotalSet { shopMoney { amount } } } }"),
    shopify(OPEN),
    api({ action: "invoices_list" }),
  ]);
  const errs = [sess, src, sold, open, bills].filter(x => x.status === "rejected").map(x => x.reason);
  if (errs.some(e => e && e.code === "bad_password")){ note.className = "note err"; note.textContent = apiErrorText({ code: "bad_password" }); return; }

  // KPIs: last row = today, the one before = yesterday
  const visits = sess.status === "fulfilled" ? Object.fromEntries(sess.value.map(r => [r.day, r])) : null;
  const live = sold.status === "fulfilled" ? sold.value.filter(o => !o.cancelledAt) : null; // cancelled orders are not sales
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => cairoDay(now - i * DAY)), byDay = {};
  for (const o of live || []){ const d = byDay[cairoDay(o.createdAt)] ??= { orders: 0, sales: 0 }; d.orders++; d.sales += amount(o.currentTotalPriceSet); }
  const V = (d, k) => visits && (+visits[d]?.[k] || 0), O = (d, k) => live && (byDay[d]?.[k] || 0), [td, yd] = days;
  const pct = v => (Number(v) * 100).toFixed(1) + "%";
  $("kpis").replaceChildren(
    kpi("زوار الموقع", V(td, "online_store_visitors"), V(yd, "online_store_visitors"), fmtInt, true),
    kpi("أوردرات", O(td, "orders"), O(yd, "orders")),
    kpi("قيمة الأوردرات", O(td, "sales"), O(yd, "sales"), fmtMoney),
    kpi("ضافوا للسلة", V(td, "sessions_with_cart_additions"), V(yd, "sessions_with_cart_additions")),
    kpi("وصلوا لصفحة الدفع", V(td, "sessions_that_reached_checkout"), V(yd, "sessions_that_reached_checkout")),
    kpi("نسبة التحويل", V(td, "conversion_rate"), V(yd, "conversion_rate"), pct),
  );

  // 7 days, newest first
  const cell = (v, fmt) => h("td", "num", v == null ? "—" : fmt(v));
  $("week").replaceChildren(...days.map((d, i) => {
    const tr = h("tr", i === 0 ? "today" : "");
    tr.append(h("td", null, i === 0 ? "النهارده" : dayName(d)), cell(V(d, "online_store_visitors"), fmtInt), cell(O(d, "orders"), fmtInt), cell(O(d, "sales"), fmtMoney));
    return tr;
  }));

  if (src.status === "fulfilled") bars($("sources"), src.value.map(r => [srcName(r), +r.sessions]));
  else $("sources").replaceChildren(h("div", "muted", "مستني تفعيل التحليلات."));
  const prod = {};
  for (const o of live || []) for (const i of o.lineItems.nodes){ const p = prod[i.title] ??= { n: 0, v: 0 }; p.n += i.quantity; p.v += amount(i.discountedTotalSet); }
  bars($("top"), Object.entries(prod).sort((a, b) => b[1].n - a[1].n || b[1].v - a[1].v).slice(0, 6).map(([name, p]) => [name, p.n, `${fmtInt(p.n)} قطعة · ${fmtMoney(p.v)}`]));

  const todo = $("todo"); todo.textContent = "";
  if (open.status === "fulfilled"){
    const cod = (open.value?.orders?.nodes || []).filter(o => (o.paymentGatewayNames || []).some(g => /cash on delivery|cod|الدفع عند الاستلام/i.test(g)));
    const undecided = cod.filter(o => !(o.tags || []).some(x => x === "COD-Confirmed" || x === "COD-Cancelled"));
    const late = undecided.filter(o => Date.now() - new Date(o.createdAt) > 864e5);
    const row = (n, text, href) => { const d = h("div", "todo"), a = h("a", "btn", "افتح"); a.href = href; d.append(h("span", "n", fmtInt(n)), h("span", null, text), a); return d; };
    todo.append(row(undecided.length, "أوردر كاش لسه ماتأكدش", "orders.html"), row(late.length, "منهم عدّى عليه أكتر من 24 ساعة", "orders.html"));
  } else todo.append(h("div", "muted", apiErrorText(open.reason)));
  if (bills.status === "fulfilled"){
    const owes = bills.value.invoices.filter(v => !v.draft && v.net > v.paid), by = {};
    owes.forEach(v => { by[v.cur] = (by[v.cur] || 0) + v.net - v.paid; });
    const d = h("div", "todo"), a = h("a", "btn", "افتح"); a.href = "invoice.html#saved";
    d.append(h("span", "n", fmtInt(owes.length)), h("span", null, "فاتورة جملة عليها فلوس" + (owes.length ? ": " + Object.entries(by).map(([c, n]) => fmtInt(Math.round(n)) + " " + c).join(" + ") : "")), a); todo.append(d);
  }

  const scopeMissing = errs.some(e => /read_reports|access denied/i.test((e && e.message) || ""));
  if (scopeMissing){ note.className = "note err"; note.textContent = "أرقام الزوار لسه مش متفعّلة: محتاجة موافقتك على صلاحية التقارير في Shopify. الأوردرات والمبيعات شغالة عادي."; }
  else if (errs.length){ note.className = "note err"; note.textContent = "جزء من البيانات ماحمّلش: " + apiErrorText(errs[0]); }
  else note.hidden = true;
}
$("refresh").onclick = load;
$("logout").onclick = () => { if (confirm("تخرج من الجهاز ده؟ هتحتاج الباسورد عشان تدخل تاني.")) logout(); };
load();
