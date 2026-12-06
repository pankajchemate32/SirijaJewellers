import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

/**
 * Test database: real PostgreSQL (PGlite, in-process) with the bits of
 * Supabase the schema needs: the auth.jwt() / auth.uid() helpers and the
 * anon / authenticated roles. Requests run as `authenticated` with the
 * signed-in user's JWT claims, just like the Supabase API does.
 */
export const root = fileURLToPath(new URL('../../', import.meta.url));
export const readSql = (rel: string) => readFileSync(root + rel, 'utf8');

export const SUPABASE_STUBS = `
  do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
  create schema if not exists auth;
  create table if not exists auth.users (
    id uuid primary key default gen_random_uuid(), email text,
    email_confirmed_at timestamptz, last_sign_in_at timestamptz
  );
  do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
  create or replace function auth.jwt() returns jsonb language sql stable as $f$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $f$;
  create or replace function auth.uid() returns uuid language sql stable as $f$
    select nullif(auth.jwt() ->> 'sub', '')::uuid
  $f$;
  grant usage on schema auth to anon, authenticated;
  grant usage on schema public to anon, authenticated;
  grant execute on all functions in schema auth to anon, authenticated;
  -- Like Supabase: new tables are granted to the API roles; RLS and revokes then decide.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

export async function newDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  return db;
}

export async function installSchema(db: PGlite): Promise<void> {
  await db.exec(readSql('supabase/schema.sql'));
}

export interface Who {
  email: string;
  sub?: string;
}

/** Runs fn as a signed-in API user (role authenticated + JWT claims), in its own transaction. */
export async function as<T>(db: PGlite, who: Who | null, fn: (tx: Pick<PGlite, 'query' | 'exec'>) => Promise<T>): Promise<T> {
  const claims = who ? JSON.stringify({ email: who.email, sub: who.sub ?? '00000000-0000-0000-0000-000000000000', role: 'authenticated' }) : '';
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
    await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
    return fn(tx as unknown as Pick<PGlite, 'query' | 'exec'>);
  });
}

/** Calls apply_changeset as the given user. */
export async function applyAs(db: PGlite, who: Who, changes: unknown): Promise<void> {
  await as(db, who, (tx) => tx.query(`select public.jwms_apply_changeset($1::jsonb)`, [JSON.stringify(changes)]));
}

/** Captures the error (message + SQLSTATE) of a promise that should fail. */
export async function failure(p: Promise<unknown>): Promise<{ message: string; code: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string };
    return { message: err.message, code: err.code ?? '' };
  }
  throw new Error('Expected the call to fail, but it succeeded.');
}

export const SUPER = { email: 'platform@example.test', sub: '11111111-1111-1111-1111-111111111111' };

/** Two tenants with one user per role, created the way the Super Admin does it. */
export async function seedTenants(db: PGlite) {
  await db.query(`insert into public.jwms_platform_admins (user_id, email) values ($1, $2)`, [SUPER.sub, SUPER.email]);
  const ids: Record<string, string> = {};
  await as(db, SUPER, async (tx) => {
    for (const [code, name] of [['ALPHA', 'Alpha Jewellers'], ['BETA', 'Beta Bullion']]) {
      const r = await tx.query<{ id: string }>(`select public.jwms_sa_save_tenant(null, $1, $2, true) as id`, [code, name]);
      ids[code] = r.rows[0].id;
      await tx.query(`select public.jwms_sa_add_tenant_admin($1, $2, $3)`, [ids[code], `${name} Admin`, `admin@${code.toLowerCase()}.test`]);
    }
  });
  const users = {
    alphaAdmin: { email: 'admin@alpha.test' },
    alphaManager: { email: 'manager@alpha.test' },
    alphaPurchase: { email: 'purchase@alpha.test' },
    alphaSales: { email: 'sales@alpha.test' },
    betaAdmin: { email: 'admin@beta.test' },
  };
  const now = new Date().toISOString();
  await applyAs(db, users.alphaAdmin, {
    upserts: {
      users: (['manager', 'purchase', 'sales'] as const).map((role) => ({
        id: `usr_${role}`, name: role, email: `${role}@alpha.test`, role, pin: '', active: true, created_at: now, updated_at: now,
      })),
    },
    deletes: {},
  });
  return { tenants: ids, users };
}
