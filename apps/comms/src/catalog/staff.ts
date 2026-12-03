import { defineNotification } from './types';
import { firstName, minutesUntil, renderEmail } from './templates/layout';

/**
 * Emails to staff (the admin app). Staff aren't members: events carry staffId and the email
 * address, never userId, so they never touch members' contacts, settings or in-app inbox.
 * All are account messages: always sent, never delayed.
 */

interface InvitePayload {
  staffId: string;
  fullName: string;
  email: string;
  invitedByName: string;
  roles: string[];
  link: string;
  expiresAt: string;
}

const hoursUntil = (iso: string) => Math.max(Math.round(minutesUntil(iso) / 60), 1);

export const staffInvite = defineNotification<InvitePayload>({
  key: 'identity.staff_invite',
  eventType: 'identity.staff.invited.v1',
  category: null,
  recipient: (p) => ({ fullName: p.fullName, email: p.email }),
  render: (p, r) => ({
    email: {
      subject: "You're invited to the Reclaim Your Health admin",
      ...renderEmail({
        preheader: `${p.invitedByName} invited you to the admin team.`,
        heading: `Hi ${firstName(r.fullName)}, you're invited`,
        paragraphs: [
          `${p.invitedByName} added you to the Reclaim Your Health admin team${
            p.roles.length ? ` as ${p.roles.join(', ')}` : ''
          }.`,
          "Set a password, then add an authenticator app (Google Authenticator, Microsoft Authenticator or similar). You'll use a code from it each time you log in.",
        ],
        button: { label: 'Set up your account', url: p.link },
        footnote: `The link works once and expires in ${hoursUntil(p.expiresAt)} hours. If you weren't expecting this, ignore this email.`,
      }),
    },
  }),
});

interface StaffLinkPayload {
  staffId: string;
  fullName: string;
  email: string;
  link: string;
  expiresAt: string;
}

export const staffPasswordReset = defineNotification<StaffLinkPayload>({
  key: 'identity.staff_password_reset',
  eventType: 'identity.staff_password_reset.requested.v1',
  category: null,
  recipient: (p) => ({ fullName: p.fullName, email: p.email }),
  render: (p, r) => ({
    email: {
      subject: 'Reset your admin password',
      ...renderEmail({
        preheader: 'Choose a new password for the admin app.',
        heading: 'Reset your admin password',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, tap the button to choose a new password. You'll still need your authenticator code to log in.`,
        ],
        button: { label: 'Choose a new password', url: p.link },
        footnote: `The link works for ${minutesUntil(p.expiresAt)} minutes. If you didn't ask for this, ignore this email; your password stays the same.`,
      }),
    },
  }),
});

interface StaffNoticePayload {
  staffId: string;
  fullName: string;
  email: string;
  byName?: string;
}

export const staffPasswordChanged = defineNotification<StaffNoticePayload>({
  key: 'identity.staff_password_changed',
  eventType: 'identity.staff.password_changed.v1',
  category: null,
  recipient: (p) => ({ fullName: p.fullName, email: p.email }),
  render: (_p, r) => ({
    email: {
      subject: 'Your admin password was changed',
      ...renderEmail({
        preheader: 'If this was you, there is nothing to do.',
        heading: 'Your admin password was changed',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, the password for your Reclaim Your Health admin account was just changed, and your other sessions were signed out.`,
          "If this wasn't you, tell a super admin right away.",
        ],
      }),
    },
  }),
});

export const staffMfaReset = defineNotification<StaffNoticePayload>({
  key: 'identity.staff_mfa_reset',
  eventType: 'identity.staff.mfa_reset.v1',
  category: null,
  recipient: (p) => ({ fullName: p.fullName, email: p.email }),
  render: (p, r) => ({
    email: {
      subject: 'Your two-step verification was reset',
      ...renderEmail({
        preheader: "You'll set up your authenticator app again at your next log-in.",
        heading: 'Two-step verification was reset',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, ${p.byName ?? 'an admin'} removed the authenticator app from your admin account, and you were signed out.`,
          "Next time you log in, you'll scan a new QR code. If you didn't ask for this, tell a super admin right away.",
        ],
      }),
    },
  }),
});

export const staffNotifications = [
  staffInvite,
  staffPasswordReset,
  staffPasswordChanged,
  staffMfaReset,
];
