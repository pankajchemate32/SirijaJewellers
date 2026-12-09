/**
 * Username logins.
 *
 * A user logs in with EITHER an email (as before) OR a username. Sign-in
 * (Supabase Auth) always needs an email, so a username-only user gets a hidden
 * login address `<username>@<USERNAME_EMAIL_DOMAIN>`. Nothing is ever mailed to
 * it: the password is set in the app (Edge Function jwms-set-password) and the
 * login is created already confirmed.
 *
 * Usernames are unique across all shops (like emails): the hidden address is
 * the user's login email, and the database allows each login email only once.
 */

const envDomain = (import.meta.env?.VITE_USERNAME_EMAIL_DOMAIN as string | undefined)?.trim().toLowerCase();

/** Domain of the hidden login address. Change with VITE_USERNAME_EMAIL_DOMAIN (before anyone uses usernames). */
export const USERNAME_EMAIL_DOMAIN = envDomain || 'users.jwms.local';

/** 3 to 30 characters: lower-case letters, digits, dot, dash, underscore; starts with a letter or digit. */
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;

export const normalizeUsername = (raw: string) => raw.trim().toLowerCase();

/** Why a username cannot be used, or null when it is fine. */
export function usernameError(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (!u) return 'Enter a username.';
  if (!USERNAME_RE.test(u)) {
    return 'Username: 3 to 30 characters, letters, digits, dot, dash or underscore (no spaces).';
  }
  return null;
}

export const usernameToEmail = (username: string) => `${normalizeUsername(username)}@${USERNAME_EMAIL_DOMAIN}`;

/** True for the hidden login address of a username user. */
export const isUsernameEmail = (email: string | null | undefined) =>
  !!email && email.trim().toLowerCase().endsWith(`@${USERNAME_EMAIL_DOMAIN}`);

/**
 * What the person typed on the login screen ("ravi" or "ravi@shop.com")
 * to the email Supabase signs in with. Emails are kept as they are (lower-cased).
 */
export function loginIdToEmail(loginId: string): string {
  const id = loginId.trim().toLowerCase();
  if (!id || id.includes('@')) return id;
  return usernameToEmail(id);
}

/** What to show for a login: the username for username users, otherwise the email. */
export function displayLogin(email: string | null | undefined, username?: string | null): string {
  if (username) return username;
  if (!email) return '';
  return isUsernameEmail(email) ? email.slice(0, email.lastIndexOf('@')) : email;
}
