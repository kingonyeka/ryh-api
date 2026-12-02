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
  /** Name, photo, time zone, address or emergency contact changed. */
  userUpdated: 'identity.user.updated.v1',
  /** Code for a new email or phone; comms sends it to the NEW address. */
  contactChangeCodeRequested: 'identity.contact_change_code.requested.v1',
  /** Email or phone changed; comms tells the OLD address, in case it wasn't them. */
  contactChanged: 'identity.contact.changed.v1',
  /** The full new preferences, so comms keeps its own copy. */
  notificationPreferencesUpdated: 'identity.notification_preferences.updated.v1',
} as const;

export type IdentityEventType = (typeof IdentityEvents)[keyof typeof IdentityEvents];
