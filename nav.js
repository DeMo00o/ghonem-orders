/* Phone-only bottom tab bar, shared by index, orders, invoice and report. Hidden on wide screens and when printing. */
(function(){
  const TABS = [
    ["index.html", "🏠", "الرئيسية"],
    ["orders.html#confirm", "📦", "تأكيد"],
    ["orders.html#thanks", "⭐", "شكر"],
    ["orders.html#cart", "🛒", "السلات"],
    ["invoice.html", "🧾", "فاتورة"],
    ["report.html", "📊", "التقرير"],
  ];
  const css = document.createElement("style");
  css.textContent = `
.tabbar{display:none}
@media screen and (max-width:700px){
  .wide-only{display:none!important}
  body{padding-bottom:calc(68px + env(safe-area-inset-bottom,0px))}
  .tabbar{display:grid;grid-template-columns:repeat(6,1fr);position:fixed;inset:auto 0 0 0;z-index:20;background:#1B1B2C;border-top:1px solid #2C2C40;padding-bottom:env(safe-area-inset-bottom,0px);font-family:"IBM Plex Sans Arabic",Tahoma,sans-serif;direction:rtl}
  .tabbar a{display:grid;justify-items:center;align-content:center;gap:1px;min-height:60px;color:#A3A3B5;text-decoration:none;font-size:12px;font-weight:500;border-top:3px solid transparent}
  .tabbar a span{font-size:20px;line-height:1.25}
  .tabbar a[aria-current]{color:#F28E31;font-weight:700;border-top-color:#F28E31}
  .tabbar a:focus-visible{outline:2px solid #F28E31;outline-offset:-3px}
}`;
  document.head.append(css);

  const bar = document.createElement("nav");
  bar.className = "tabbar"; bar.setAttribute("aria-label", "التنقل");
  for (const [href, icon, label] of TABS){
    const a = document.createElement("a"), i = document.createElement("span");
    a.href = href; i.textContent = icon; i.setAttribute("aria-hidden", "true"); a.append(i, label); bar.append(a);
  }
  document.body.append(bar);

  function mark(){
    const page = location.pathname.split("/").pop() || "index.html";
    const here = page === "orders.html" ? page + (location.hash || "#confirm") : page;
    bar.querySelectorAll("a").forEach(a => a.getAttribute("href") === here ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  }
  addEventListener("hashchange", mark);
  mark();

  /* A page left open on the phone keeps running old code after an update. On open and on coming back to it, compare with the
     published copy and reload once; with an unsaved invoice on screen (dirty), ask instead. */
  async function update(){
    if (!location.protocol.startsWith("http")) return;
    const r = await fetch(location.pathname, { method: "HEAD", cache: "no-store" }).catch(() => null), published = r && r.ok ? r.headers.get("last-modified") : null;
    if (!published || Date.parse(published) <= Date.parse(document.lastModified) + 1000 || sessionStorage.getItem("tried") === published) return;
    const go = async () => { sessionStorage.setItem("tried", published); await fetch(location.pathname, { cache: "reload" }).catch(() => {}); location.reload(); };
    if (!(typeof dirty !== "undefined" && dirty)) return go();
    if (document.getElementById("newer")) return;
    const b = document.createElement("button"); b.id = "newer"; b.type = "button"; b.textContent = "في نسخة أحدث من الصفحة. احفظ الفاتورة وبعدها دوس هنا للتحديث";
    b.style.cssText = "display:block;width:100%;border:0;border-radius:0;padding:12px;background:#F28E31;color:#12121F;font:700 15px Tahoma,sans-serif;cursor:pointer";
    b.onclick = go; document.body.prepend(b);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) update(); });
  update();
})();
