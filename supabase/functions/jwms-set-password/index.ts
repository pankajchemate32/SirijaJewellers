// Supabase Edge Function: jwms-set-password
//
// Lets a person whose email an Admin (or the Super Admin) has added to the
// app set their first password and sign in straight away: no confirmation
// email, and no change to the project's shared "Confirm email" setting.
//
//   POST { email, password }
//   - email not added in the app            → refused
//   - added, and no login with this email exists anywhere in the project
//                                           → login created (already confirmed)
//   - a login with this email already exists (this app or any other app in
//     the same Supabase project)            → refused: sign in with that password.
//     Existing logins are never changed: no password is ever overwritten.
//
// Runs with the service role key, which Supabase provides to Edge Functions
// automatically (it never reaches the browser).
// Deploy: see README → "Password set-up without confirmation email".
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  let email = '';
  let password = '';
  try {
    const body = await req.json();
    email = String(body?.email ?? '').trim().toLowerCase();
    password = String(body?.password ?? '');
  } catch {
    return reply(400, { error: 'Send email and password.' });
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply(400, { error: 'Enter a valid email.' });
  if (password.length < 8) return reply(400, { error: 'Password must be at least 8 characters.' });

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data, error } = await admin.rpc('jwms_password_setup_state', { p_email: email });
  if (error) return reply(500, { error: `Could not check this email: ${error.message}` });
  const state = (data ?? {}) as { state?: string };

  switch (state.state) {
    case 'not_registered':
      return reply(403, { error: 'This email has not been added by your Admin yet, or the account is inactive.' });
    case 'has_password':
      return reply(409, { error: 'This email already has a password. Use Sign in with that password.', code: 'has_password' });
    case 'new': {
      // createUser fails if the email was registered a moment ago; nothing existing is touched.
      const { error: e } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (e) {
        if (/already|registered|exists/i.test(e.message)) {
          return reply(409, { error: 'This email already has a password. Use Sign in with that password.', code: 'has_password' });
        }
        return reply(400, { error: e.message });
      }
      return reply(200, { ok: true });
    }
    default:
      return reply(500, { error: 'Unexpected answer from the database.' });
  }
});
