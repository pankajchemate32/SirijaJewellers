# Sirija Jewellers — Bullion POS & Inventory

A simple web app to buy, stock, bill and report MMTC gold and silver coins and bars.
Every physical coin/bar is tracked by its certificate / serial number.

Screens: Dashboard · Sales / Billing · Purchases · Inventory · Customers · Suppliers · Reports · Settings

## Run it

Needs Node.js 20.19 or newer (https://nodejs.org, LTS).

```bash
npm install
npm run dev        # opens on http://localhost:3000
```

Works in VS Code: open this folder, then run the two commands above in the
built-in terminal (Terminal → New Terminal).

### Local Mode (no setup)

With no Supabase settings the app runs in **Local Mode**: data is kept in this browser
only and sample data is loaded. Sample logins:

| Role  | Email               | PIN  |
|-------|---------------------|------|
| Owner | owner@sirija.demo   | 1234 |
| Staff | billing@sirija.demo | 0000 |

### Online Mode (Supabase — recommended for real use)

1. Create a free project at supabase.com.
2. Open **SQL Editor**, paste the whole of `supabase/schema.sql`, and run it.
3. Copy `.env.example` to `.env.local` and fill in `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY` (Project Settings → API).
4. Start the app, choose **Create a login**, then **Set up Sirija Jewellers**.
   The first person becomes the **Owner**.
5. Staff: the Owner adds their email in **Settings → Users**; staff then use
   **Create a login** with that email.

Moving from Local Mode: **Settings → Download Backup** in Local Mode, then
**Settings → Restore Backup** after signing in to Online Mode.

## Item photos

- **Add a photo**: Inventory → Product Master → Add / Edit SKU → *Item Photo* (Upload or
  Take photo). For one particular coin/bar, click the photo box next to it in
  Inventory → Serial Stock Units. Photos are optional.
- A stock unit's own photo is used first; otherwise its product (SKU) photo is used.
- Every photo is resized in the browser (longest side 640 px) and saved as a compressed
  WebP (JPEG on older browsers), usually 10–60 KB. Originals are never stored.
- Billing shows the photo when an item / serial is chosen or scanned, and next to each
  bill line. Bills (screen, print, A4 PDF and thermal PDF) include the photo; lines
  without a photo print exactly as before.
- Storage: Online Mode uses the `item_photos` table (loaded only when needed, not with
  the rest of the data). Local Mode uses the browser's IndexedDB. Backups include photos.
- **Existing Supabase projects**: run `supabase/migrations/2026-12-02_item_photos.sql`
  once in the SQL Editor. New projects get it from `supabase/schema.sql`.

## Build for hosting

```bash
npm run build      # static files in dist/ — host on Netlify, Vercel, Cloudflare Pages, etc.
```

### Vercel

Import the GitHub repo in Vercel. `vercel.json` already sets Framework = Vite,
build command `npm run build` and output folder `dist`. To use Online Mode, add
`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` under Project Settings →
Environment Variables, then redeploy. Without them the app runs in Local Mode.

## How data is kept safe

- Each save (a bill, purchase, return, payment…) is written in **one database
  transaction** through `apply_changeset()`: all rows are saved or none are.
- The database itself refuses mistakes, even from two counters at once:
  a serial number can exist only once; a coin can never be sold twice; sold stock
  returns only through a recorded sales return; stock movement history can never be
  edited or deleted; saved bills keep their rates, tax and cost forever; completed
  purchases can only be paid or reversed.
- **Staff** cannot delete completed transactions, reverse purchases, adjust stock,
  change settings or manage users. Only draft purchases can be deleted.
- Gross margin uses the actual purchase cost of each sold serial, and is labelled
  gross margin, not net profit.

## Project layout

```
src/context/StoreContext.tsx   all business actions (sale, purchase, return…)
src/lib/cloud.ts               Supabase connection, load and save
src/lib/changeset.ts           works out which rows changed after an action
src/lib/photos.ts              item photo storage (Supabase table / browser IndexedDB)
src/context/PhotoContext.tsx   loads, caches and saves item photos
src/components/ItemPhoto.tsx   photo upload / camera / thumbnails
src/utils/image.ts             photo resize + compression, PDF image conversion
src/pages/                     the 8 screens
src/utils/excel.ts             MMTC stock import, product import, Excel export
src/utils/pdf.ts               A4 and thermal invoice PDFs, report PDFs
supabase/schema.sql            tables, rules, security (run once in Supabase)
supabase/migrations/           upgrades for existing databases
```
