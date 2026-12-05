// Generated from tools/generators/flows/flows.py. When you implement a scenario, replace
// its it.todo with a real test here and keep the name, so docs/flows stay in step.
// Flow 3: Sign in — see docs/flows/03-sign-in.md

describe('Flow 3: Sign in (Phase 0 \u00b7 Foundations)', () => {
  it.todo('returns the same 202 response for known and unknown emails');
  it.todo('emails a single-use link that expires after 15 minutes');
  it.todo('rejects a link used a second time with link_expired');
  it.todo('rejects an expired link with link_expired');
  it.todo('sends an SMS code after a valid link and starts the session after a valid code');
  it.todo('rejects a wrong SMS code and locks after 5 attempts');
  it.todo('rate-limits link and code requests per email, phone and IP');
  it.todo('rotates the refresh token on every use and rejects a reused refresh token (revokes the session)');
  it.todo('signs out and revokes the session');
  it.todo('publishes the JWKS and issues RS256 tokens other services accept');
  it.todo('lets an invited staff member sign in with an email code');
  it.todo('locks staff sign-in after 5 wrong codes and alerts the Super admin');
  it.todo('refuses staff sign-in for an email that was never invited');
  it.todo('never logs tokens, codes or email addresses');
});
