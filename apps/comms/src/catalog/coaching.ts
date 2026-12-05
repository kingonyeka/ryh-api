import type { Contact } from '../db/schema';
import { calendarInvite, formatVisitTime } from './templates/calendar';
import { firstName, renderEmail } from './templates/layout';
import { defineNotification, type Recipient } from './types';

/**
 * The 12-Week Metabolic Reset (coaching service): "You're in", class reminders, moved or
 * cancelled classes, Dr. Dieter's feedback, a paused or ended place, and the waitlist opening.
 */

interface EnrolmentPayload {
  enrolmentId: string;
  userId: string | null;
  email: string | null;
  fullName: string | null;
  programTitle: string;
  cohortId: string;
  cohortName: string;
  startsOn: string;
  timeZone: string;
  schedule: string | null;
  firstClassAt: string | null;
  welcomeCallAt: string | null;
  classCount: number;
  status?: string;
}

interface ClassPayload {
  userId: string;
  sessionId: string;
  cohortId: string;
  week: number;
  title: string;
  startsAt: string;
  minutes?: number;
  timeZone: string;
  when?: 'day' | 'hour';
  previousStartsAt?: string;
  reason?: string | null;
}

interface ReviewedPayload {
  userId: string;
  enrolmentId: string;
  submissionId: string;
  week: number;
  title: string;
  reviewerName: string;
}

interface WaitlistPayload {
  userId: string;
  email: string | null;
  cohortId: string;
  cohortName: string;
  startsOn: string;
  signupsOpenAt: string;
  priorityEndsAt: string;
}

/** Members by their account; guests (no account yet) by the email they paid with. */
const person = (
  p: { userId: string | null; email?: string | null; fullName?: string | null },
  contact: Contact | undefined,
): Recipient | undefined => {
  const email = contact?.email ?? p.email ?? null;
  if (!p.userId && !email) return undefined;
  return {
    userId: p.userId ?? undefined,
    fullName: contact?.fullName || p.fullName || '',
    email,
    phone: contact?.phone ?? null,
  };
};

const longDate = (isoDate: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T12:00:00Z`));

const classLabel = (p: { week: number; title: string }) =>
  p.week === 0 ? p.title : `Week ${p.week} · ${p.title}`;

const classInvite = (p: ClassPayload, cancelled = false) => {
  const endsAt = new Date(new Date(p.startsAt).getTime() + (p.minutes ?? 60) * 60_000);
  return {
    filename: cancelled ? 'cancelled.ics' : 'class.ics',
    contentType: 'text/calendar; charset=utf-8',
    contentBase64: Buffer.from(
      calendarInvite({
        uid: `class-${p.sessionId}`,
        title: `Live class: ${classLabel(p)}`,
        description: 'Live group class with Dr. Dieter. Join from your Reclaim dashboard.',
        startsAt: p.startsAt,
        endsAt: endsAt.toISOString(),
        location: 'Video call (Reclaim dashboard)',
        sequence: cancelled ? 99 : 1,
        cancelled,
      }),
      'utf8',
    ).toString('base64'),
  };
};

/** "You're in": the start date, the class time, and what happens next. */
export const enrolmentConfirmed = defineNotification<EnrolmentPayload>({
  key: 'coaching.enrolment_confirmed',
  eventType: 'coaching.enrolment.confirmed.v1',
  category: null,
  recipient: person,
  render: (p, r, { appUrl }) => {
    const rows: [string, string][] = [
      ['Program', p.programTitle],
      ['Cohort', p.cohortName],
      ['Starts', longDate(p.startsOn)],
      ...(p.schedule ? ([['Live classes', p.schedule]] as [string, string][]) : []),
      ...(p.welcomeCallAt
        ? ([['Welcome call', formatVisitTime(p.welcomeCallAt, p.timeZone)]] as [string, string][])
        : []),
    ];
    return {
      email: {
        subject: `You're in: ${p.programTitle}, ${p.cohortName}`,
        ...renderEmail({
          preheader: `Your place is confirmed. We start ${longDate(p.startsOn)}.`,
          heading: "You're in",
          paragraphs: [
            `Hi ${firstName(r.fullName)}, your place in the ${p.cohortName} of the ${p.programTitle} is confirmed.`,
            `There are ${p.classCount} live classes with Dr. Dieter. Add them all to your calendar from your dashboard, and we'll remind you the day before and an hour before each one.`,
          ],
          button: { label: 'Go to my program', url: `${appUrl}/coaching` },
          summary: { title: 'Your cohort', rows },
          ...(p.userId ? {} : { footnote: 'Sign in with this email address to see your program.' }),
        }),
      },
      inApp: {
        title: "You're in",
        body: `${p.cohortName} starts ${longDate(p.startsOn)}`,
        link: '/coaching',
      },
    };
  },
});

export const enrolmentPaused = defineNotification<EnrolmentPayload>({
  key: 'coaching.enrolment_paused',
  eventType: 'coaching.enrolment.paused.v1',
  category: null,
  recipient: person,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Your place in the ${p.programTitle} is paused`,
      ...renderEmail({
        preheader: 'An instalment is overdue.',
        heading: 'Your place is paused',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, an instalment for the ${p.programTitle} is overdue, so classes, assignments and quizzes are paused for now.`,
          'Make the payment and everything opens again straight away. Nothing you have done is lost.',
        ],
        button: { label: 'Make the payment', url: `${appUrl}/orders` },
      }),
    },
    inApp: { title: 'Your place is paused', body: 'An instalment is overdue.', link: '/orders' },
  }),
});

export const enrolmentResumed = defineNotification<EnrolmentPayload>({
  key: 'coaching.enrolment_resumed',
  eventType: 'coaching.enrolment.resumed.v1',
  category: null,
  recipient: person,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Welcome back to the ${p.programTitle}`,
      ...renderEmail({
        preheader: 'Your place is active again.',
        heading: 'Welcome back',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, thanks for your payment. Your place in the ${p.cohortName} is active again.`,
        ],
        button: { label: 'Go to my program', url: `${appUrl}/coaching` },
      }),
    },
    inApp: { title: 'Welcome back', body: 'Your place is active again.', link: '/coaching' },
  }),
});

export const enrolmentCancelled = defineNotification<EnrolmentPayload>({
  key: 'coaching.enrolment_cancelled',
  eventType: 'coaching.enrolment.cancelled.v1',
  category: null,
  recipient: person,
  render: (p, r) => ({
    email: {
      subject: `Your place in the ${p.programTitle} has ended`,
      ...renderEmail({
        preheader: `You're no longer in the ${p.cohortName}.`,
        heading: 'Your place has ended',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, your place in the ${p.cohortName} of the ${p.programTitle} has ended${p.status === 'refunded' ? ' and your payment was refunded' : ''}.`,
          'If this is a surprise, reply to this email and we will sort it out.',
        ],
      }),
    },
    inApp: { title: 'Your place has ended', body: p.cohortName },
  }),
});

/** The day before and an hour before each class. */
export const classReminder = defineNotification<ClassPayload>({
  key: 'coaching.class_reminder',
  eventType: 'coaching.class.reminder.v1',
  category: 'courseUpdates',
  recipient: (p, contact) => person(p, contact),
  render: (p, r, { appUrl }) => {
    const when = formatVisitTime(p.startsAt, p.timeZone);
    const soon = p.when === 'hour';
    return {
      email: {
        subject: soon
          ? `Live class in an hour: ${classLabel(p)}`
          : `Live class tomorrow: ${classLabel(p)}`,
        ...renderEmail({
          preheader: when,
          heading: soon ? 'Your live class starts soon' : 'Your live class is tomorrow',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, ${classLabel(p)} with Dr. Dieter is ${when}.`,
            'You can join from 10 minutes before. Bring your questions.',
          ],
          button: { label: 'Open the class', url: `${appUrl}/coaching/classes/${p.sessionId}` },
        }),
      },
      ...(soon
        ? {
            sms: `Reclaim: your live class (${classLabel(p)}) starts in an hour. Join from your dashboard.`,
          }
        : {}),
      inApp: {
        title: soon ? 'Live class in an hour' : 'Live class tomorrow',
        body: `${classLabel(p)} · ${when}`,
        link: `/coaching/classes/${p.sessionId}`,
      },
    };
  },
});

export const classRescheduled = defineNotification<ClassPayload>({
  key: 'coaching.class_rescheduled',
  eventType: 'coaching.class.rescheduled.v1',
  category: 'courseUpdates',
  recipient: (p, contact) => person(p, contact),
  render: (p, r, { appUrl }) => {
    const when = formatVisitTime(p.startsAt, p.timeZone);
    return {
      email: {
        subject: `New time for your live class: ${classLabel(p)}`,
        attachments: [classInvite(p)],
        ...renderEmail({
          preheader: when,
          heading: 'Your live class has moved',
          paragraphs: [
            `Hi ${firstName(r.fullName)}, ${classLabel(p)} has moved${p.previousStartsAt ? ` from ${formatVisitTime(p.previousStartsAt, p.timeZone)}` : ''} to ${when}.`,
            'Your calendar link updates on its own. The invite attached replaces the old one.',
          ],
          button: { label: 'See the schedule', url: `${appUrl}/coaching/schedule` },
        }),
      },
      inApp: {
        title: 'Live class moved',
        body: `${classLabel(p)} · ${when}`,
        link: '/coaching/schedule',
      },
    };
  },
});

export const classCancelled = defineNotification<ClassPayload>({
  key: 'coaching.class_cancelled',
  eventType: 'coaching.class.cancelled.v1',
  category: 'courseUpdates',
  recipient: (p, contact) => person(p, contact),
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Live class cancelled: ${classLabel(p)}`,
      attachments: [classInvite(p, true)],
      ...renderEmail({
        preheader: formatVisitTime(p.startsAt, p.timeZone),
        heading: 'A live class was cancelled',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, ${classLabel(p)} on ${formatVisitTime(p.startsAt, p.timeZone)} is cancelled${p.reason ? `: ${p.reason}` : '.'}`,
          "We'll let you know when it's back on the schedule.",
        ],
        button: { label: 'See the schedule', url: `${appUrl}/coaching/schedule` },
      }),
    },
    inApp: { title: 'Live class cancelled', body: classLabel(p), link: '/coaching/schedule' },
  }),
});

/** "Feedback from Dr. Dieter" on a submitted assignment. */
export const assignmentReviewed = defineNotification<ReviewedPayload>({
  key: 'coaching.assignment_reviewed',
  eventType: 'coaching.assignment.reviewed.v1',
  category: 'courseUpdates',
  recipient: (p, contact) => person(p, contact),
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `${p.reviewerName} reviewed your Week ${p.week} assignment`,
      ...renderEmail({
        preheader: p.title,
        heading: 'You have feedback',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, ${p.reviewerName} has read your Week ${p.week} assignment, "${p.title}", and left feedback.`,
        ],
        button: { label: 'Read the feedback', url: `${appUrl}/coaching/assignments/${p.week}` },
      }),
    },
    inApp: {
      title: 'Feedback from ' + p.reviewerName,
      body: p.title,
      link: `/coaching/assignments/${p.week}`,
    },
  }),
});

/** Sign-ups opened: people on the waitlist choose first for 48 hours. */
export const waitlistOpened = defineNotification<WaitlistPayload>({
  key: 'coaching.waitlist_opened',
  eventType: 'coaching.waitlist.opened.v1',
  category: 'courseUpdates',
  recipient: (p, contact) => person(p, contact),
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Sign-ups are open: ${p.cohortName}`,
      ...renderEmail({
        preheader: 'You choose first, for 48 hours.',
        heading: 'Sign-ups are open',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, sign-ups for the ${p.cohortName} (starts ${longDate(p.startsOn)}) are open.`,
          `As you're on the waitlist, you can pick your place before everyone else until ${formatVisitTime(p.priorityEndsAt, 'America/New_York')}. There are only 15 places.`,
        ],
        button: { label: 'Choose my place', url: `${appUrl}/coaching/join` },
      }),
    },
    inApp: {
      title: 'Sign-ups are open',
      body: `${p.cohortName}: you choose first`,
      link: '/coaching/join',
    },
  }),
});

export const coachingNotifications = [
  enrolmentConfirmed,
  enrolmentPaused,
  enrolmentResumed,
  enrolmentCancelled,
  classReminder,
  classRescheduled,
  classCancelled,
  assignmentReviewed,
  waitlistOpened,
];
