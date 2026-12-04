import { formatMoney } from './commerce';
import { calendarAttachment, formatVisitTime } from './templates/calendar';
import { firstName, renderEmail } from './templates/layout';
import type { Contact } from '../db/schema';
import { defineNotification } from './types';

/**
 * Booking emails: "You're booked" (members), "You're booked, sign in" (guests who just paid),
 * the sign-in code, and the rare "we need to find you a new time".
 */

interface BookingPayload {
  bookingId: string;
  reference: string;
  userId: string | null;
  guest: boolean;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  timeZone: string;
  visitName: string;
  minutes: number;
  startsAt: string;
  endsAt: string;
  clinician: string;
  orderId: string | null;
  amount: number | null;
  currency: 'USD' | 'NGN' | null;
  reason?: string;
  /** Bumped on every reschedule (calendar invites replace the old one). */
  sequence?: number;
  /** Cancelled: refunded in full. */
  refund?: boolean;
  previousStartsAt?: string;
  when?: 'day' | 'hour';
  runningLateMinutes?: number;
}

const invite = (p: BookingPayload, cancelled = false) =>
  calendarAttachment({
    uid: p.bookingId,
    title: `${p.visitName} with ${p.clinician}`,
    description: `Video call, ${p.minutes} min. Join from your Reclaim dashboard: the waiting room opens 15 minutes before. Booking ${p.reference}.`,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    location: 'Video call (Reclaim dashboard)',
    sequence: (p.sequence ?? 0) + (cancelled ? 1 : 0),
    cancelled,
  });

const member = (p: BookingPayload, contact: Contact | undefined) =>
  p.userId || p.email
    ? {
        userId: p.userId ?? undefined,
        fullName: contact?.fullName || p.fullName || '',
        email: contact?.email ?? p.email,
        phone: contact?.phone ?? p.phone,
      }
    : undefined;

const summaryRows = (p: BookingPayload): [string, string][] => [
  ['Consultation', p.visitName],
  ['When', formatVisitTime(p.startsAt, p.timeZone)],
  ['Where', `Video call · ${p.minutes} min`],
  ...(p.amount !== null && p.currency
    ? ([['Paid', formatMoney(p.amount, p.currency)]] as [string, string][])
    : []),
  ['Booking', p.reference],
];

/** Members who booked while signed in. Guests get the "sign in" version from identity instead. */
export const bookingConfirmed = defineNotification<BookingPayload>({
  key: 'consultation.booking_confirmed',
  eventType: 'consultation.booking.confirmed.v1',
  category: 'visitReminders',
  recipient: (p, contact) =>
    p.guest || !p.userId
      ? undefined
      : {
          userId: p.userId,
          fullName: contact?.fullName || p.fullName || '',
          email: contact?.email ?? p.email,
          phone: contact?.phone ?? p.phone,
        },
  render: (p, r, { appUrl }) => {
    const when = formatVisitTime(p.startsAt, p.timeZone);
    return {
      email: {
        subject: `You're booked: ${when}`,
        ...renderEmail({
          preheader: `${p.visitName} with ${p.clinician}.`,
          heading: `You're booked, ${firstName(r.fullName)}`,
          paragraphs: [
            `Your ${p.visitName} with ${p.clinician} is confirmed. The calendar invite is attached.`,
            'The waiting room opens 15 minutes before the call. Test your camera and mic the day before.',
          ],
          button: {
            label: 'View your consultation',
            url: `${appUrl}/consultations/${p.bookingId}`,
          },
          summary: { title: 'Booking summary', rows: summaryRows(p) },
          footnote: 'Free reschedule up to 24 hours before.',
        }),
        attachments: [invite(p)],
      },
      sms: `Reclaim Your Health: your ${p.visitName} with ${p.clinician} is booked for ${when}.`,
      inApp: {
        title: 'Consultation booked',
        body: `${p.visitName} · ${when}`,
        link: `/consultations/${p.bookingId}`,
      },
    };
  },
});

/** Paid after the hold ran out and the time was taken: the care team rebooks or refunds. */
export const bookingConflict = defineNotification<BookingPayload>({
  key: 'consultation.booking_conflict',
  eventType: 'consultation.booking.conflict.v1',
  category: null,
  recipient: (p, contact) =>
    p.email || contact?.email
      ? {
          userId: p.userId ?? undefined,
          fullName: contact?.fullName || p.fullName || '',
          email: contact?.email ?? p.email,
        }
      : undefined,
  render: (p, r) => ({
    email: {
      subject: 'We need to find you a new time',
      ...renderEmail({
        preheader: 'Your payment went through, but that time was taken.',
        heading: 'We need to find you a new time',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, your payment for the ${p.visitName} went through, but the time you picked (${formatVisitTime(p.startsAt, p.timeZone)}) was booked by someone else before it arrived.`,
          "The care team will contact you within 1 business day to pick a new time, or refund you in full if you prefer. You don't need to do anything.",
        ],
        summary: { title: 'Your booking', rows: summaryRows(p) },
      }),
    },
  }),
});

/** A confirmed visit cancelled: by the member (24 h+ before), by staff, or by a refund. */
export const bookingCancelled = defineNotification<BookingPayload>({
  key: 'consultation.booking_cancelled',
  eventType: 'consultation.booking.cancelled.v1',
  category: 'visitReminders',
  recipient: (p, contact) =>
    p.userId || p.email
      ? {
          userId: p.userId ?? undefined,
          fullName: contact?.fullName || p.fullName || '',
          email: contact?.email ?? p.email,
        }
      : undefined,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Your consultation on ${formatVisitTime(p.startsAt, p.timeZone)} is cancelled`,
      ...renderEmail({
        preheader: 'Book again whenever you are ready.',
        heading: 'Your consultation is cancelled',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, your ${p.visitName} on ${formatVisitTime(p.startsAt, p.timeZone)} is cancelled${p.reason === 'refunded' || p.refund ? '. You are refunded in full: it shows on your card in 5–10 business days' : ''}.`,
          'Your reports and plan stay in your dashboard. Book again whenever you are ready.',
        ],
        button: { label: 'Book a new time', url: `${appUrl}/book` },
      }),
      attachments: [invite(p, true)],
    },
    inApp: { title: 'Consultation cancelled', body: p.visitName, link: '/consultations' },
  }),
});

interface GuestProvisionedPayload {
  userId: string;
  fullName: string;
  email: string;
  newAccount: boolean;
  orderId: string;
  orderReference: string | null;
  total: number | null;
  currency: 'USD' | 'NGN' | null;
  lines: { kind: string | null; name: string | null; metadata: Record<string, string> }[];
  link: string;
  expiresAt: string;
}

/**
 * A guest just paid: "You're booked — sign in to your Reclaim dashboard", with the sign-in link
 * (it asks for a code by text), the booking summary and the calendar invite.
 */
export const guestBooked = defineNotification<GuestProvisionedPayload>({
  key: 'identity.guest_booked',
  eventType: 'identity.guest.provisioned.v1',
  category: null,
  recipient: (p, contact) => ({
    userId: p.userId,
    fullName: contact?.fullName || p.fullName,
    email: p.email,
  }),
  render: (p, r) => {
    const visit = p.lines.find((l) => l.kind === 'consultation' && l.metadata.startsAt);
    const paid = p.total !== null && p.currency ? formatMoney(p.total, p.currency) : null;
    const rows: [string, string][] = visit
      ? [
          ['Consultation', visit.name ?? 'Consultation'],
          [
            'When',
            formatVisitTime(
              visit.metadata.startsAt!,
              visit.metadata.timeZone ?? 'America/New_York',
            ),
          ],
          ['Where', `Video call · ${visit.metadata.durationMinutes ?? '30'} min`],
        ]
      : p.lines.map((l) => ['Item', l.name ?? 'Your purchase'] as [string, string]);
    if (paid) rows.push(['Paid', paid]);
    if (p.orderReference) rows.push(['Order', p.orderReference]);
    const startsAt = visit?.metadata.startsAt;
    const minutes = Number(visit?.metadata.durationMinutes ?? 30);
    return {
      email: {
        subject: visit
          ? "You're booked — sign in to your Reclaim dashboard"
          : 'Payment received — sign in to your Reclaim dashboard',
        ...renderEmail({
          preheader: 'Use the button to sign in. No password needed.',
          heading: visit
            ? `You're booked, ${firstName(r.fullName)}`
            : `You're in, ${firstName(r.fullName)}`,
          paragraphs: [
            visit
              ? `Your consultation with ${visit.metadata.clinician ?? 'Dr. Dieter'} is confirmed. Use the button below to sign in — no password needed.`
              : 'Your payment went through. Use the button below to sign in — no password needed.',
          ],
          button: { label: 'Sign in securely', url: p.link },
          summary: { title: visit ? 'Booking summary' : 'Order summary', rows },
          footnote:
            "This link works once and expires in 24 hours. We'll text a 6-digit code to confirm it's you. Didn't book this? You can ignore this email — nothing happens without the link.",
        }),
        attachments:
          visit && startsAt
            ? [
                calendarAttachment({
                  uid: visit.metadata.bookingId ?? p.orderId,
                  title: `${visit.name ?? 'Consultation'} with ${visit.metadata.clinician ?? 'Dr. Dieter'}`,
                  description:
                    'Video call. Join from your Reclaim dashboard: the waiting room opens 15 minutes before.',
                  startsAt,
                  endsAt: new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString(),
                  location: 'Video call (Reclaim dashboard)',
                }),
              ]
            : undefined,
      },
    };
  },
});

interface SignInCodePayload {
  userId: string;
  fullName: string;
  channel: 'sms' | 'email';
  email: string | null;
  phone: string | null;
  code: string;
}

/** "Confirm it's you": the 6-digit code after opening the "You're booked" link. */
export const signInCode = defineNotification<SignInCodePayload>({
  key: 'identity.sign_in_code',
  eventType: 'identity.sign_in_code.requested.v1',
  category: null,
  recipient: (p) => ({
    userId: p.userId,
    fullName: p.fullName,
    email: p.channel === 'email' ? p.email : null,
    phone: p.channel === 'sms' ? p.phone : null,
  }),
  render: (p, r) => ({
    sms: `${p.code} is your Reclaim Your Health sign-in code. It expires in 10 minutes. Never share it.`,
    email: {
      subject: `${p.code} is your Reclaim Your Health sign-in code`,
      ...renderEmail({
        preheader: 'It expires in 10 minutes.',
        heading: "Confirm it's you",
        paragraphs: [`Hi ${firstName(r.fullName)}, enter this code to finish signing in:`],
        code: p.code,
        footnote: "It expires in 10 minutes. Didn't try to sign in? Ignore this email.",
      }),
    },
  }),
});

/** Moved to a new time (member or care team): the updated invite replaces the old one. */
export const bookingRescheduled = defineNotification<BookingPayload>({
  key: 'consultation.booking_rescheduled',
  eventType: 'consultation.booking.rescheduled.v1',
  category: 'visitReminders',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const when = formatVisitTime(p.startsAt, p.timeZone);
    return {
      email: {
        subject: `New time: ${when}`,
        ...renderEmail({
          preheader: `${p.visitName} with ${p.clinician}.`,
          heading: 'Your consultation has a new time',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, your ${p.visitName} with ${p.clinician} is now on ${when}${p.previousStartsAt ? ` (it was ${formatVisitTime(p.previousStartsAt, p.timeZone)})` : ''}.`,
            'The updated calendar invite is attached; it replaces the old one.',
          ],
          button: {
            label: 'View your consultation',
            url: `${appUrl}/consultations/${p.bookingId}`,
          },
          summary: { title: 'Booking summary', rows: summaryRows(p) },
        }),
        attachments: [invite(p)],
      },
      sms: `Reclaim Your Health: your ${p.visitName} is now ${when}.`,
      inApp: {
        title: 'New time',
        body: `${p.visitName} · ${when}`,
        link: `/consultations/${p.bookingId}`,
      },
    };
  },
});

/** The day before and an hour before (email + in-app). */
export const visitReminder = defineNotification<BookingPayload>({
  key: 'consultation.visit_reminder',
  eventType: 'consultation.visit.reminder.v1',
  category: 'visitReminders',
  recipient: member,
  render: (p, r, { appUrl }) => {
    const when = formatVisitTime(p.startsAt, p.timeZone);
    const soon = p.when === 'hour';
    return {
      email: {
        subject: soon ? `Starting soon: ${p.visitName}` : `Tomorrow: ${p.visitName} at ${when}`,
        ...renderEmail({
          preheader: soon
            ? 'The waiting room opens 15 minutes before.'
            : 'Test your camera and mic today.',
          heading: soon ? 'Your consultation starts in an hour' : 'Your consultation is coming up',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, your ${p.visitName} with ${p.clinician} is on ${when}.`,
            soon
              ? 'Find a quiet spot with good light. The waiting room opens 15 minutes before; Dr. Dieter lets you in.'
              : 'Use a phone or computer with a camera, and allow camera and mic when asked. Need to move it? You can until 24 hours before.',
          ],
          button: {
            label: 'Open your consultation',
            url: `${appUrl}/consultations/${p.bookingId}`,
          },
        }),
      },
      inApp: {
        title: soon ? 'Starting in an hour' : 'Consultation tomorrow',
        body: `${p.visitName} · ${when}`,
        link: `/consultations/${p.bookingId}`,
      },
    };
  },
});

/** "Dr. Dieter is running about 10 minutes late." */
export const visitRunningLate = defineNotification<BookingPayload>({
  key: 'consultation.visit_running_late',
  eventType: 'consultation.visit.running_late.v1',
  category: null,
  recipient: member,
  render: (p, r, { appUrl }) => ({
    sms: `Reclaim Your Health: ${p.clinician} is running about ${p.runningLateMinutes} minutes late for your ${formatVisitTime(p.startsAt, p.timeZone)} visit. Stay in the waiting room; you'll be let in shortly.`,
    inApp: {
      title: `Running about ${p.runningLateMinutes} min late`,
      body: `${p.clinician} will let you in shortly.`,
      link: `/consultations/${p.bookingId}/waiting-room`,
    },
    email: {
      subject: `${p.clinician} is running about ${p.runningLateMinutes} minutes late`,
      ...renderEmail({
        preheader: "Stay in the waiting room; you'll be let in shortly.",
        heading: `Running about ${p.runningLateMinutes} minutes late`,
        paragraphs: [
          `Hi ${firstName(r.fullName)}, sorry: ${p.clinician} is running about ${p.runningLateMinutes} minutes behind. Your full ${p.minutes} minutes are kept.`,
        ],
        button: {
          label: 'Back to the waiting room',
          url: `${appUrl}/consultations/${p.bookingId}/waiting-room`,
        },
      }),
    },
  }),
});

/** Let in from the waiting room, in case they switched tabs. */
export const visitAdmitted = defineNotification<BookingPayload>({
  key: 'consultation.visit_admitted',
  eventType: 'consultation.visit.admitted.v1',
  category: null,
  recipient: member,
  render: (p) => ({
    sms: `Reclaim Your Health: ${p.clinician} is ready for you. Join now from your dashboard.`,
    inApp: {
      title: `${p.clinician} is ready for you`,
      body: 'Join the call now.',
      link: `/consultations/${p.bookingId}/waiting-room`,
    },
  }),
});

/** Never came: offer to rebook (the fee isn't refunded inside 24 hours). */
export const visitNoShow = defineNotification<BookingPayload>({
  key: 'consultation.visit_no_show',
  eventType: 'consultation.visit.no_show.v1',
  category: null,
  recipient: member,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: 'We missed you today',
      ...renderEmail({
        preheader: 'Book a new time when you are ready.',
        heading: 'We missed you today',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, we didn't see you for your ${p.visitName} on ${formatVisitTime(p.startsAt, p.timeZone)}.`,
          'If something came up, reply to this email or book a new time. The care team is happy to help.',
        ],
        button: { label: 'Book a new time', url: `${appUrl}/book` },
      }),
    },
    inApp: { title: 'We missed you', body: p.visitName, link: '/consultations' },
  }),
});

/** They waited, but the call didn't happen: our fault, the care team rebooks. */
export const visitMissed = defineNotification<BookingPayload>({
  key: 'consultation.visit_missed',
  eventType: 'consultation.visit.missed.v1',
  category: null,
  recipient: member,
  render: (p, r) => ({
    email: {
      subject: "We're sorry: let's find you a new time",
      ...renderEmail({
        preheader: 'The care team will contact you within 1 business day.',
        heading: "We're sorry",
        paragraphs: [
          `Hi ${firstName(r.fullName)}, your ${p.visitName} on ${formatVisitTime(p.startsAt, p.timeZone)} didn't happen, and that's on us.`,
          "The care team will contact you within 1 business day to book a new time at no cost, or refund you in full if you prefer. You don't need to do anything.",
        ],
      }),
    },
    inApp: {
      title: "We're sorry",
      body: "We'll contact you to book a new time.",
      link: '/consultations',
    },
  }),
});

export const bookingNotifications = [
  bookingConfirmed,
  bookingConflict,
  bookingCancelled,
  bookingRescheduled,
  visitReminder,
  visitRunningLate,
  visitAdmitted,
  visitNoShow,
  visitMissed,
  guestBooked,
  signInCode,
];
