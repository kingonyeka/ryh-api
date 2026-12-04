import { firstName, renderEmail } from './templates/layout';
import { defineNotification } from './types';

/** Notifications for consultation's events. */

interface ProfileEmailPayload {
  assessmentId: string;
  userId?: string | null;
  email: string;
  fullName?: string;
  score: number;
  maxScore: number;
  levelTitle: string;
  stage: 'preliminary' | 'complete';
  recommendation: string;
  attachment: { filename: string; contentType: string; contentBase64: string };
}

/**
 * "Email my profile": the member (or a guest) asked for it, so it always goes out (no
 * Notifications-tab row), to the address they chose, with the PDF attached.
 */
export const profileEmail = defineNotification<ProfileEmailPayload>({
  key: 'consultation.profile_email',
  eventType: 'consultation.profile.email_requested.v1',
  category: null,
  recipient: (p, contact) => ({
    userId: p.userId ?? undefined,
    fullName: p.fullName || contact?.fullName || '',
    email: p.email,
  }),
  render: (p, r, { appUrl }) => ({
    email: {
      subject: 'Your Metabolic-Weight Profile',
      ...renderEmail({
        preheader: `${p.levelTitle} · ${p.score} of ${p.maxScore}. Your PDF is attached.`,
        heading: 'Your Metabolic-Weight Profile',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, here is your profile as a PDF, attached to this email.`,
          `Your result: ${p.levelTitle} (${p.score} of ${p.maxScore}). Recommended next step: ${p.recommendation}.`,
          p.stage === 'complete'
            ? 'Dr. Dieter has reviewed it with you.'
            : 'It is based on your answers and has not been reviewed by a doctor yet. Book a consultation and Dr. Dieter will go through it with you.',
        ],
        button: { label: 'See your options', url: `${appUrl}/start` },
        footnote:
          "An educational profile, not a diagnosis. Didn't ask for this? You can ignore this email.",
      }),
      attachments: [p.attachment],
    },
  }),
});

interface ReportPublishedPayload {
  reportId: string;
  bookingId: string;
  userId: string | null;
  email: string | null;
  fullName: string | null;
  visitName: string;
}

/**
 * Dr. Dieter published the visit report. The email never carries its contents (health details
 * stay behind sign-in); it links to the dashboard.
 */
export const reportPublished = defineNotification<ReportPublishedPayload>({
  key: 'consultation.report_published',
  eventType: 'consultation.report.published.v1',
  category: null,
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
      subject: 'Your consultation report is ready',
      ...renderEmail({
        preheader: 'Read it in your Reclaim dashboard.',
        heading: 'Your report is ready',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, Dr. Dieter has written up your ${p.visitName}: what we found, your plan and next steps.`,
          'Sign in to read it or download it as a PDF.',
        ],
        button: { label: 'Read your report', url: `${appUrl}/reports/${p.reportId}` },
      }),
    },
    inApp: {
      title: 'Your report is ready',
      body: p.visitName,
      link: `/reports/${p.reportId}`,
    },
  }),
});

export const consultationNotifications = [profileEmail, reportPublished];
