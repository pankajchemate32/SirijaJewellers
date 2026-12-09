import { describe, expect, it } from 'vitest';
import { displayLogin, isUsernameEmail, loginIdToEmail, USERNAME_EMAIL_DOMAIN, usernameError, usernameToEmail } from '../../src/lib/username';

describe('username logins', () => {
  it('a username becomes its hidden login address; emails stay as they are', () => {
    expect(loginIdToEmail('  Ravi ')).toBe(`ravi@${USERNAME_EMAIL_DOMAIN}`);
    expect(loginIdToEmail('Staff@Shop.in')).toBe('staff@shop.in');
    expect(isUsernameEmail(usernameToEmail('ravi'))).toBe(true);
    expect(isUsernameEmail('staff@shop.in')).toBe(false);
  });
  it('shows the username, never the hidden address', () => {
    expect(displayLogin(usernameToEmail('ravi'))).toBe('ravi');
    expect(displayLogin('staff@shop.in')).toBe('staff@shop.in');
    expect(displayLogin('x', 'ravi')).toBe('ravi');
  });
  it('validates usernames', () => {
    expect(usernameError('ravi')).toBeNull();
    expect(usernameError('ravi.k_2')).toBeNull();
    expect(usernameError('ra')).not.toBeNull();
    expect(usernameError('ravi kumar')).not.toBeNull();
    expect(usernameError('.ravi')).not.toBeNull();
  });
});
