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
  /** A member account was disabled or re-enabled by staff. */
  userDisabled: 'identity.user.disabled.v1',
  userEnabled: 'identity.user.enabled.v1',
  /**
   * A guest paid (commerce): their account was created (or found by email), with a sign-in link.
   * comms sends "You're booked, sign in"; commerce and consultation move the order to the account.
   */
  guestProvisioned: 'identity.guest.provisioned.v1',
  /** "Confirm it's you": the 6-digit code after opening that link, by SMS or email. */
  signInCodeRequested: 'identity.sign_in_code.requested.v1',

  // Staff (admin app). Payloads use staffId, never userId: staff aren't members.
  /** Invite email with the "Set up your account" link (also sent by `staff:create`). */
  staffInvited: 'identity.staff.invited.v1',
  staffPasswordResetRequested: 'identity.staff_password_reset.requested.v1',
  staffPasswordChanged: 'identity.staff.password_changed.v1',
  /** An admin removed someone's authenticator; they set up a new one at next log-in. */
  staffMfaReset: 'identity.staff.mfa_reset.v1',
  /** Roles, name or status changed (for the audit log). */
  staffUpdated: 'identity.staff.updated.v1',
  roleChanged: 'identity.role.changed.v1',
} as const;

export type IdentityEventType = (typeof IdentityEvents)[keyof typeof IdentityEvents];
