import type { Contact } from '../db/schema';
import { firstName, renderEmail } from './templates/layout';
import { defineNotification } from './types';

interface VideoAccessPayload {
  userId: string;
  videoId: string;
  slug: string;
  title: string;
  source: 'purchase' | 'grant';
}

/** A premium video was bought (or given by the care team): "Your video is ready". */
export const videoAccessGranted = defineNotification<VideoAccessPayload>({
  key: 'video.access_granted',
  eventType: 'video.access.granted.v1',
  category: null,
  recipient: (p, contact: Contact | undefined) =>
    contact?.email
      ? { userId: p.userId, fullName: contact.fullName, email: contact.email }
      : undefined,
  render: (p, r, { appUrl }) => ({
    email: {
      subject: `Your video is ready: ${p.title}`,
      ...renderEmail({
        preheader: 'Watch it any time from your dashboard.',
        heading: 'Your video is ready',
        paragraphs: [
          `Hi ${firstName(r.fullName)}, ${p.source === 'grant' ? 'the care team has added' : 'thanks for your purchase:'} "${p.title}" ${p.source === 'grant' ? 'to your videos' : 'is yours'}.`,
          'Watch it whenever you like, as often as you like. It picks up where you stopped.',
        ],
        button: { label: 'Watch now', url: `${appUrl}/videos/${p.slug}` },
      }),
    },
    inApp: { title: 'Your video is ready', body: p.title, link: `/videos/${p.slug}` },
  }),
});

export const videoNotifications = [videoAccessGranted];
