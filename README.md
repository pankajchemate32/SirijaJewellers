# Jewellery Billing — Bullion POS, URD & Inventory (white-label)

A web app to buy, stock, bill and report gold and silver coins and bars, and to take
in old gold (URD). Every physical coin/bar is tracked by its certificate / serial number.
One installation serves many businesses (**tenants**); each has its own data, users,
branding and invoices.

Screens: Dashboard · Sales / Billing · URD (Old Gold) · Purchases · Inventory · Customers ·
Suppliers · Masters (Stores) · Reports · Settings — plus Tenant Management for the Super Admin.

## Run it

Needs Node.js 20.19 or newer (https://nodejs.org, LTS).

```bash
npm install
npm run dev        # opens on http://localhost:3000
npm test           # unit + database tests (no Supabase needed)
```

### Local Mode (no setup)

With no Supabase settings the app runs in **Local Mode**: data is kept in this browser
only, one store per tenant, and the **Serija** tenant starts with sample data.
Sample logins (Serija):

| Role     | Email                | PIN  | Can use                                  |
|----------|----------------------|------|------------------------------------------|
| Admin    | owner@sirija.demo    | 1234 | everything                               |
| Manager  | manager@sirija.demo  | 2222 | everything except shop settings          |
| Purchase | purchase@sirija.demo | 3333 | purchase bills, suppliers, inventory     |
| Sales    | billing@sirija.demo  | 0000 | sales bills, URD bills, customers        |

Local Super Admin (to try tenant management): set `VITE_SUPERADMIN_EMAIL` and
`VITE_SUPERADMIN_PIN` in `.env.local` and restart `npm run dev`. Nothing is hard-coded;
without these two values there is no Local Super Admin.

### Online Mode (Supabase — for real use, with live updates)

1. Use a new or an existing Supabase project. Everything this app creates is named
   `jwms_...` (tables, functions, indexes), so it never touches another app's tables in the
   same project, including an existing `users` table. The app's own user list is `jwms_users`.
   Logins use the project's Supabase Auth, but only emails listed in `jwms_users` can open
   this app's data. Note: Auth settings (email confirmation, redirect URLs) are shared by the
   whole project.
2. **SQL Editor** → paste the whole of `supabase/schema.sql` → **Run**.
   (Upgrading a project that ran the old single-shop schema? Run
   `supabase/migrations/2026-12-06_multitenant_upgrade.sql` first, then `schema.sql`.
   All existing data moves into the **Serija** tenant; Owner → Admin, Staff → Sales.)
3. Create the Super Admin once, from this folder (PowerShell):
   ```powershell
   $env:SUPABASE_URL="https://<project>.supabase.co"
   $env:SUPABASE_SERVICE_ROLE_KEY="<service_role key>"   # Project Settings → API; never put it in the app
   $env:SUPERADMIN_EMAIL="<your email>"
   $env:SUPERADMIN_PASSWORD="<a strong password, 12+ characters>"
   npm run setup:superadmin
   ```
4. Copy `.env.example` to `.env.local` and fill in `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY` (Project Settings → API). Restart the app.
5. Install the password set-up function (no confirmation emails), once:
   Supabase dashboard → **Edge Functions** → **Deploy a new function** → **Via Editor** →
   name it exactly `jwms-set-password` → replace the sample code with the whole of
   `supabase/functions/jwms-set-password/index.ts` → **Deploy**. Then open the function's
   **Details / Settings** and turn **off** "Verify JWT" (people setting their first password
   are not signed in yet; the function does its own checks).
   (With the Supabase CLI instead: `npx supabase functions deploy jwms-set-password --no-verify-jwt --project-ref <ref>`.)
6. Sign in as the Super Admin → **New Tenant** → **Add Admin** (name + email).
7. The tenant's Admin opens the app, chooses **First time here? Set your password** with that
   email, and is signed in straight away. They then add staff in **Settings → Users** with a
   role; staff do the same "Set your password" step. Anyone who already has a password just
   uses **Sign in**.

### Password set-up without confirmation email

- Only emails an Admin (or the Super Admin) has added, for an active shop, can set a password.
- It only ever **creates** a login for an email that has no login at all in the project. If
  a login with that email already exists (in this app or another app of the same project),
  it is never changed: no password is ever overwritten; the person signs in with it.
- Nothing in the project's shared settings is changed: the "Confirm email" setting and the
  API settings stay as they are for any other app in the same Supabase project. Turning off
  "Verify JWT" applies to this one function only.

### Sharing a Supabase project with another app

- This app only creates and changes `jwms_...` tables and functions. It never reads or
  writes the other app's tables, policies or settings. (The only shared thing it reads is the
  login email, to know who is signed in.)
- Logins (Supabase Auth) are shared by both apps. A login of the other app sees no data of
  this app unless its email is added as a user here. In the other direction, a login created
  for this app is a normal Auth user: if the other app's tables allow *every* signed-in user
  (policies like `to authenticated using (true)`), they would allow these users too. Check:
  `select tablename, policyname, qual from pg_policies where schemaname = 'public' and tablename not like 'jwms\_%';`
- If the other app runs something whenever a new login is created (a trigger on `auth.users`,
  e.g. to create a profile row), it also runs for this app's new users. Check:
  `select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal;`
- Never run `supabase/migrations/2026-12-06_multitenant_upgrade.sql` in a shared project;
  it is only for an old single-shop database and refuses to run anywhere else.
- Trade-off: without an email check, whoever first uses a newly added email sets its
  password. Add a person only when they are ready to set it, and have them do it right away.

Live updates: the schema adds the tables to Supabase Realtime, so a bill saved at one
counter appears at the other counters of the same tenant within a second.

Moving from Local Mode: **Settings → Download Backup** in Local Mode, then
**Settings → Restore Backup** after signing in to Online Mode as the tenant's Admin.

## Features

- **Payment modes**: Cash, Pine Labs Machine, Bank Transfer and URD (Old Gold). A bill can
  be split across modes; each line is saved as its own payment (with an optional slip /
  UTR number) and shown in *Reports → Sales Payments by Mode*.
- **URD (Old Gold)**: URD menu → New URD Bill (customer, date, items with gross / net
  weight, purity, rate, amount; number URD-YYYY-0001 …). List with search, status and
  date filters; view and print. The customer's unused URD balance shows on the sales bill
  and can be applied fully or partly. Each use links the URD bill(s) and the sales bill
  both ways, and can never exceed the balance (checked in the app and in the database).
- **Stores**: Masters → Stores (create, edit, deactivate). Inventory shows each unit's
  store with a store filter; move one unit or a selection; every move is in
  *Inventory → Store Transfer History*.
- **Purchase serial numbers**: Settings → Serial Number Rules. Supplier names containing
  `ABC` (any case) get ABC-000001, ABC-000002 … (past 999999 it continues ABC-1000000).
  A rule with a blank match text is the default prefix for other suppliers; with no rule
  the serial is typed by hand. Numbers are handed out by the database per tenant, so two
  counters never get the same one.
- **Roles**: Admin, Manager, Purchase, Sales. Pages a role cannot use are hidden; opening
  them by address shows *403 Not allowed*, and the database refuses those tables with 403 too.
- **Branding per tenant**: shop name, logo (Settings → Shop), address and GSTIN on screens,
  printed bills and PDFs.

## Item photos

- Inventory → Product Master → Add / Edit SKU → *Item Photo*, or the photo box of one
  serial in Inventory → Serial Stock Units. A unit's own photo wins over its SKU photo.
- Photos are resized in the browser (640 px) and saved compressed (10–60 KB).
- Online Mode stores them in the `jwms_item_photos` table (per tenant); Local Mode in IndexedDB.

## Build for hosting

```bash
npm run build      # static files in dist/ — Netlify, Vercel, Cloudflare Pages, etc.
```

Vercel: `vercel.json` sets Vite / `npm run build` / `dist`. Add `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` as Environment Variables, then redeploy. Never add the
service_role key or the Super Admin password to the hosting settings.

## How data is kept safe

- **Tenants are separated in the database.** Every row carries `tenant_id`; keys and
  references include it; row level security shows a user only their tenant's rows; and
  `jwms_apply_changeset()` sets `tenant_id` from the signed-in user, ignoring what the app sends.
- **Roles are checked in the database** for every table and row (e.g. Sales cannot save a
  purchase, a Manager cannot create an Admin, only an Admin changes shop settings).
- Each save is **one transaction**: all rows are saved or none are.
- The database refuses mistakes even from two counters at once: a serial number exists
  once per tenant; a coin is never sold twice; sold stock returns only through a sales
  return; stock, store-transfer, payment and URD-use history cannot be edited or deleted;
  saved bills keep their rates and tax; URD use never exceeds the URD bill's value; a
  used URD bill cannot be cancelled.
- The Super Admin manages tenants only and cannot see any tenant's business data.

## Tests

`npm test` runs:
- `tests/unit/` — serial rules, URD balance allocation, role permissions.
- `tests/db/` — the real `supabase/schema.sql` on an in-process PostgreSQL (PGlite):
  tenant isolation (same ids in two tenants, forged `tenant_id`, cross-tenant
  references, per-tenant reset), role permissions and 403s, URD balance adjustment,
  serial generation (ABC rule, per-tenant counters, past 999999, no repeats), and the
  upgrade from the old single-shop schema.

## Project layout

```
src/context/StoreContext.tsx   all business actions (sale, purchase, URD, stores, return…)
src/lib/permissions.ts         roles: pages, actions and tables each role may use
src/lib/urd.ts                 URD balances and allocation
src/lib/serials.ts             purchase serial number rules
src/lib/localTenants.ts        Local Mode tenants (one browser store per tenant)
src/lib/cloud.ts               Supabase: sign-in, load, save, realtime, tenant management
src/lib/changeset.ts           works out which rows changed after an action
src/pages/                     the screens (UrdPage, MastersPage, SuperAdminPage …)
src/utils/pdf.ts               A4 and thermal invoice PDFs, report PDFs
supabase/schema.sql            tables, rules, security, realtime (run in Supabase)
supabase/migrations/           upgrades for existing databases
scripts/create-super-admin.mjs one-time Super Admin setup (reads environment variables)
tests/                         unit and database tests
```
