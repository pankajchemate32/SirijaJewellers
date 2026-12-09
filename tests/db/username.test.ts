import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { applyAs, as, failure, installSchema, newDb, seedTenants } from './harness';
import { usernameToEmail } from '../../src/lib/username';

/** Username logins: the hidden login email works like any email; usernames are unique across shops. */

let db: PGlite;
let users: Awaited<ReturnType<typeof seedTenants>>['users'];
const now = new Date().toISOString();
const user = (id: string, username: string | null, email: string) => ({
  id, name: id, email, ...(username ? { username } : {}), role: 'sales', pin: '', active: true, created_at: now, updated_at: now,
});

beforeAll(async () => {
  db = await newDb();
  await installSchema(db);
  ({ users } = await seedTenants(db));
}, 120_000);

describe('username users', () => {
  it('an Admin adds a user with a username only; that login can then set a password and sign in', async () => {
    await applyAs(db, users.alphaAdmin, { upserts: { users: [user('usr_ravi', 'ravi', usernameToEmail('ravi'))] }, deletes: {} });
    const s = await db.query<{ s: { state: string } }>('select public.jwms_password_setup_state($1) s', [usernameToEmail('ravi')]);
    expect(s.rows[0].s.state).toBe('new');
    // Signed in with the hidden address, the user gets the shop and role like an email user.
    const who = await as(db, { email: usernameToEmail('ravi') }, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() as w'));
    expect(who.rows[0].w).toMatchObject({ role: 'sales' });
  });

  it('a username is unique across shops, with a clear message', async () => {
    const err = await failure(applyAs(db, users.betaAdmin, { upserts: { users: [user('usr_r2', 'ravi', usernameToEmail('ravi'))] }, deletes: {} }));
    expect(err.message).toMatch(/username is already used/);
    const err2 = await failure(applyAs(db, users.betaAdmin, { upserts: { users: [user('usr_m', null, 'manager@alpha.test')] }, deletes: {} }));
    expect(err2.message).toMatch(/email is already used/);
  });

  it('usernames must be simple: lower-case letters, digits, . - _', async () => {
    const err = await failure(applyAs(db, users.alphaAdmin, { upserts: { users: [user('usr_bad', 'Ravi Kumar', 'x@users.jwms.local')] }, deletes: {} }));
    expect(err.message).toMatch(/users_username_format/);
  });

  it('existing email users keep working, and a user can be saved again (deactivate) without a clash', async () => {
    await applyAs(db, users.alphaAdmin, {
      upserts: { users: [{ ...user('usr_ravi', 'ravi', usernameToEmail('ravi')), active: false }] }, deletes: {},
    });
    const who = await as(db, users.alphaSales, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() as w'));
    expect(who.rows[0].w).toMatchObject({ role: 'sales' });
  });
});
