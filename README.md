# GG dashboard — شغّال من غير Claude

- **على اللاب:** أيقونة "GG Orders" على الديسكتوب، بتفتح `index.html` من الفولدر ده مباشرة (لوكال).
- **على الموبايل:** https://demo00o.github.io/ghonem-orders/ ← "Add to Home screen" / "إضافة إلى الشاشة الرئيسية".
- **الصفحات:** `index.html` الرئيسية والتحليلات · `orders.html` تأكيد/شكر/سلات · `invoice.html` فاتورة جملة · `report.html` تقرير الشهر وExcel · `links.html` الصفحة اللي بيفتحها QR الفاتورة.
- **أسعار الجملة:** في Supabase ← Table Editor ← `wholesale_products` (عدّل السعر هناك ويتغير في الفاتورة على كل الأجهزة). `products.js` نسخة على اللاب بس للشغل من غير نت.
- **مصاريف الشهر:** في جدول `monthly_expenses`.
- **فواتير الجملة المحفوظة:** في جدول `wholesale_invoices`. الحذف من التطبيق بيخفيها بس: عشان ترجّعها امسح قيمة `deleted_at`.
- **السيرفر:** Supabase project `ghonem-inbox` ← Edge Function `orders-api` (الكود في `supabase/functions/orders-api/index.ts`).
  - Secrets في Supabase: `APP_PASSWORD`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`، و`BOSTA_API_KEY` (لما تتوصل بوسطة).
  - Shopify app: dev.shopify.com ← Ghonem Orders. الصلاحيات: read/write_orders, read/write_customers, read_products, read_reports.
- **منع الإيقاف:** Windows Task "Ghonem Supabase Keepalive" بيعمل ping كل 3 أيام على اللاب.
- **الدخول:** الباسورد بيتكتب مرة، والجهاز بياخد جلسة 30 يوم (الباسورد نفسه مش بيتحفظ). زرار 🚪 في الرئيسية بيخرّج الجهاز ده. 8 محاولات غلط من نفس المكان = استنى ربع ساعة.
- **لو غيّرت الباسورد:** غيّره في Supabase ← Edge Functions ← Secrets، وكل الأجهزة هتخرج وتطلبه تاني. ده كمان اللي تعمله لو موبايل ضاع.
- **لو احتجت ترفع السيرفر تاني:** `npx supabase functions deploy orders-api --no-verify-jwt --project-ref wxsyhovmczuyyqsppxgt`

- **الأمان:** قواعد السيرفر في `supabase/functions/orders-api/guard.ts`. لو صفحة محتاجة معلومة جديدة من Shopify، ضيف اسمها في `FIELDS` هناك. الاختبارات: `node --test tests/*.test.ts`. كود الصفحات في ملفات `.js` لوحدها، وممنوع `<script>` جوه الـ HTML (الـ CSP هيوقفه).
- **ترتيب الرفع:** السيرفر الأول وبعده الصفحات.
- **لو عدّلت أي ملف `.js`:** زوّد رقمه (`?v=`) في كل صفحة بتستخدمه، عشان الموبايل ياخد النسخة الجديدة على طول.
