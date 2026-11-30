/**
 * Events identity publishes for other services. The comms service turns the *_requested
 * events into emails and SMS through Twilio. Names end in a version so payloads can evolve.
 */
export const IdentityEvents = {
  registrationCodeRequested: 'identity.registration_code.requested.v1',
  userRegistered: 'identity.user.registered.v1',
  magicLinkRequested: 'identity.magic_link.requested.v1',
  passwordResetRequested: 'identity.password_reset.requested.v1',
  passwordChanged: 'identity.password.changed.v1',
} as const;

export type IdentityEventType = (typeof IdentityEvents)[keyof typeof IdentityEvents];
