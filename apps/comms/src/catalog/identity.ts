import { defineNotification } from './types';
import { firstName, minutesUntil, renderEmail } from './templates/layout';

/**
 * Notifications for identity's events: sign-up, sign-in and account security.
 * All are account messages (category null): always sent, never held by quiet hours.
 */

interface CodePayload {
  fullName: string;
  email: string;
  phone: string;
  code: string;
  expiresAt: string;
}

export const registrationCode = defineNotification<CodePayload>({
  key: 'identity.registration_code',
  eventType: 'identity.registration_code.requested.v1',
  category: null,
  recipient: (p) => ({ fullName: p.fullName, email: p.email, phone: p.phone }),
  render: (p, r) => {
    const minutes = minutesUntil(p.expiresAt);
    return {
      email: {
        subject: `${p.code} is your Reclaim Your Health code`,
        ...renderEmail({
          preheader: `Your code is ${p.code}`,
          heading: 'Confirm your email',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, enter this code to finish creating your account.`,
          ],
          code: p.code,
          footnote: `It expires in ${minutes} minutes. If you didn't sign up, you can ignore this email.`,
        }),
      },
      sms: `${p.code} is your Reclaim Your Health code. It expires in ${minutes} minutes. Don't share it.`,
    };
  },
});

interface WelcomePayload {
  userId: string;
  fullName: string;
  email: string;
  /** "guest_checkout": they just paid; the "You're booked, sign in" email welcomes them instead. */
  source?: string;
}

export const welcome = defineNotification<WelcomePayload>({
  key: 'identity.welcome',
  eventType: 'identity.user.registered.v1',
  category: null,
  recipient: (p, contact) => ({
    userId: p.userId,
    fullName: contact?.fullName ?? p.fullName,
    email: contact?.email ?? p.email,
  }),
  render: (p, r, { appUrl }) => ({
    email:
      p.source === 'guest_checkout'
        ? undefined
        : {
            subject: 'Welcome to Reclaim Your Health',
            ...renderEmail({
              preheader: 'Your account is ready.',
              heading: `Welcome, ${firstName(r.fullName)}`,
              paragraphs: [
                'Your account is ready. Book a consultation, start a program or watch our free videos whenever you like.',
              ],
              button: { label: 'Go to your dashboard', url: `${appUrl}/` },
            }),
          },
    inApp: {
      title: 'Welcome to Reclaim Your Health',
      body: 'Your account is ready. Start with a consultation or a free video.',
      link: '/',
    },
  }),
});

interface LinkPayload {
  userId: string;
  fullName: string;
  email: string;
  link: string;
  expiresAt: string;
}

export const magicLink = defineNotification<LinkPayload>({
  key: 'identity.magic_link',
  eventType: 'identity.magic_link.requested.v1',
  category: null,
  recipient: (p) => ({ userId: p.userId, fullName: p.fullName, email: p.email }),
  render: (p, r) => ({
    email: {
      subject: 'Your sign-in link',
      ...renderEmail({
        preheader: 'Tap to sign in to Reclaim Your Health.',
        heading: 'Sign in to Reclaim Your Health',
        paragraphs: [`Hi ${firstName(r.fullName)}, tap the button to sign in. No password needed.`],
        button: { label: 'Sign in', url: p.link },
        footnote: `The link works once and expires in ${minutesUntil(p.expiresAt)} minutes. If you didn't ask for it, ignore this email.`,
      }),
    },
  }),
});

export const passwordReset = defineNotification<LinkPayload>({
  key: 'identity.password_reset',
  eventType: 'identity.password_reset.requested.v1',
  category: null,
  recipient: (p) => ({ userId: p.userId, fullName: p.fullName, email: p.email }),
  render: (p, r) => ({
    email: {
      subject: 'Reset your password',
      ...renderEmail({
        preheader: 'Choose a new password.',
        heading: 'Reset your password',
        paragraphs: [`Hi ${firstName(r.fullName)}, tap the button to choose a new password.`],
        button: { label: 'Choose a new password', url: p.link },
        footnote: `The link works for ${minutesUntil(p.expiresAt)} minutes. If you didn't ask to reset your password, ignore this email; your password stays the same.`,
      }),
    },
  }),
});

interface PasswordChangedPayload {
  userId: string;
  fullName?: string;
  email?: string;
}

export const passwordChanged = defineNotification<PasswordChangedPayload>({
  key: 'identity.password_changed',
  eventType: 'identity.password.changed.v1',
  category: null,
  recipient: (p, contact) => ({
    userId: p.userId,
    fullName: p.fullName ?? contact?.fullName ?? '',
    email: p.email ?? contact?.email,
  }),
  render: (_p, r, { appUrl }) => ({
    email: {
      subject: 'Your password was changed',
      ...renderEmail({
        preheader: 'If this was you, there is nothing to do.',
        heading: 'Your password was changed',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, the password for your Reclaim Your Health account was just changed, and your other devices were signed out.`,
          "If this wasn't you, reset your password now and message your consultation team.",
        ],
        button: { label: 'Reset password', url: `${appUrl}/auth/forgot-password` },
      }),
    },
    inApp: {
      title: 'Password updated',
      body: 'Other devices were signed out. If this wasn’t you, reset your password.',
      link: '/settings/security',
    },
  }),
});

interface ContactCodePayload {
  userId: string;
  fullName: string;
  channel: 'email' | 'sms';
  destination: string;
  code: string;
  expiresAt: string;
}

export const contactChangeCode = defineNotification<ContactCodePayload>({
  key: 'identity.contact_change_code',
  eventType: 'identity.contact_change_code.requested.v1',
  category: null,
  // The code goes to the NEW address, which isn't on the account yet.
  recipient: (p) => ({
    userId: p.userId,
    fullName: p.fullName,
    email: p.channel === 'email' ? p.destination : null,
    phone: p.channel === 'sms' ? p.destination : null,
  }),
  render: (p, r) => {
    const minutes = minutesUntil(p.expiresAt);
    return {
      email: {
        subject: `${p.code} is your code to confirm this email`,
        ...renderEmail({
          preheader: `Your code is ${p.code}`,
          heading: 'Confirm your new email',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, enter this code to use this email on your account.`,
          ],
          code: p.code,
          footnote: `It expires in ${minutes} minutes. If you didn't ask for this, ignore this email.`,
        }),
      },
      sms: `${p.code} is your Reclaim Your Health code to confirm this number. It expires in ${minutes} minutes.`,
    };
  },
});

interface ContactChangedPayload {
  userId: string;
  fullName?: string;
  kind: 'email' | 'phone';
  oldValue: string | null;
  newValue: string;
}

export const contactChanged = defineNotification<ContactChangedPayload>({
  key: 'identity.contact_changed',
  eventType: 'identity.contact.changed.v1',
  category: null,
  // Sent to the OLD email when the email changed, so the real owner hears about it.
  recipient: (p, contact) => ({
    userId: p.userId,
    fullName: p.fullName ?? contact?.fullName ?? '',
    email: p.kind === 'email' ? p.oldValue : contact?.email,
  }),
  render: (p, r, { appUrl }) => {
    const what = p.kind === 'email' ? 'email address' : 'mobile number';
    return {
      email: {
        subject: `Your ${what} was changed`,
        ...renderEmail({
          preheader: `Your ${what} on Reclaim Your Health was changed.`,
          heading: `Your ${what} was changed`,
          paragraphs: [
            `Hi ${firstName(r.fullName)}, the ${what} on your Reclaim Your Health account was just changed.`,
            "If this wasn't you, reset your password now and message your consultation team.",
          ],
          button: { label: 'Review your account', url: `${appUrl}/settings` },
        }),
      },
      inApp: {
        title: `${p.kind === 'email' ? 'Email' : 'Mobile number'} updated`,
        body: `Your ${what} was changed.`,
        link: '/settings',
      },
    };
  },
});

export const identityNotifications = [
  registrationCode,
  welcome,
  magicLink,
  passwordReset,
  passwordChanged,
  contactChangeCode,
  contactChanged,
];
