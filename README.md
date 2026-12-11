# أوردرات غنيم — شغّال من غير Claude

- **على اللاب:** أيقونة "أوردرات غنيم" على الديسكتوب، بتفتح `index.html` من الفولدر ده مباشرة (لوكال).
- **على الموبايل:** https://demo00o.github.io/ghonem-orders/ ← "Add to Home screen" / "إضافة إلى الشاشة الرئيسية".
- **السيرفر:** Supabase project `ghonem-inbox` ← Edge Function `orders-api` (الكود في `supabase/functions/orders-api/index.ts`).
  - Secrets في Supabase: `APP_PASSWORD`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`.
  - Shopify app: dev.shopify.com ← Ghonem Orders. الصلاحيات: read/write_orders, read/write_customers, read_products.
- **منع الإيقاف:** Windows Task "Ghonem Supabase Keepalive" بيعمل ping كل 3 أيام (`C:\Users\Adham\ghonem-inbox\keepalive-supabase.ps1`، السجل في `keepalive.log`).
- **لو غيّرت الباسورد:** غيّره في Supabase ← Edge Functions ← Secrets، والصفحة هتطلبه تاني تلقائي.
- **لو احتجت ترفع السيرفر تاني:** `npx supabase functions deploy orders-api --no-verify-jwt --project-ref wxsyhovmczuyyqsppxgt`
