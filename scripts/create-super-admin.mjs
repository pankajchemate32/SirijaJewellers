#!/usr/bin/env node
/**
 * One-time setup: creates (or promotes) the platform Super Admin in Supabase.
 *
 * Reads everything from environment variables; nothing is stored in code:
 *   SUPABASE_URL                 https://<project>.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY    Project Settings → API → service_role (keep secret, never in the app)
 *   SUPERADMIN_EMAIL             login email of the Super Admin
 *   SUPERADMIN_PASSWORD          at least 12 characters (only needed when the login does not exist yet)
 *
 * PowerShell example:
 *   $env:SUPABASE_URL="https://xyz.supabase.co"; $env:SUPABASE_SERVICE_ROLE_KEY="..."
 *   $env:SUPERADMIN_EMAIL="you@example.com"; $env:SUPERADMIN_PASSWORD="..."
 *   npm run setup:superadmin
 *
 * Safe to run again: an existing login keeps its password and is just
 * (re)listed as Super Admin.
 */
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.SUPERADMIN_PASSWORD ?? '';

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

if (!url || !serviceKey || !email) {
  fail('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPERADMIN_EMAIL (and SUPERADMIN_PASSWORD for a new login).');
}
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('SUPERADMIN_EMAIL is not a valid email.');

const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

async function findUser(target) {
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) fail(`Could not list users: ${error.message}`);
    const hit = data.users.find((u) => (u.email || '').toLowerCase() === target);
    if (hit) return hit;
    if (data.users.length < 1000) return null;
  }
}

const { data: tenantUser, error: tenantErr } = await admin.from('jwms_users').select('tenant_id').ilike('email', email).maybeSingle();
if (tenantErr) fail(`Could not check tenant users (did you run supabase/schema.sql?): ${tenantErr.message}`);
if (tenantUser) fail('This email is already a user of a tenant. Use a separate email for the Super Admin.');

let user = await findUser(email);
if (user) {
  console.log(`• Login ${email} already exists; keeping its password.`);
} else {
  if (password.length < 12) fail('SUPERADMIN_PASSWORD must be at least 12 characters for a new login.');
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) fail(`Could not create the login: ${error.message}`);
  user = data.user;
  console.log(`• Created login ${email}.`);
}

const { error: upsertErr } = await admin.from('jwms_platform_admins').upsert({ user_id: user.id, email }, { onConflict: 'user_id' });
if (upsertErr) fail(`Could not list the login as Super Admin: ${upsertErr.message}`);

console.log(`✓ ${email} is the Super Admin. Sign in to the app with this email to manage tenants.`);
