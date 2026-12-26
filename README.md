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
- **منع الإيقاف:** Windows Task "Ghonem Supabase Keepalive" بيعمل ping كل 3 أيام (`C:\Users\Adham\ghonem-inbox\keepalive-supabase.ps1`، السجل في `keepalive.log`).
- **لو غيّرت الباسورد:** غيّره في Supabase ← Edge Functions ← Secrets، والصفحة هتطلبه تاني تلقائي.
- **لو احتجت ترفع السيرفر تاني:** `npx supabase functions deploy orders-api --no-verify-jwt --project-ref wxsyhovmczuyyqsppxgt`

- **لو عدّلت `api.js` أو `nav.js` أو `xlsx.js`:** زوّد الرقم في `?v=3` في الصفحات الأربعة، عشان الموبايل ياخد النسخة الجديدة على طول.
