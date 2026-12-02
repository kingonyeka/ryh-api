import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  DEFAULT_CHANNELS,
  DEFAULT_QUIET_HOURS,
  QUIET_HOURS_EXEMPT,
  REQUIRED_CATEGORIES,
  type Channel,
  type ChannelMatrix,
  type EventEnvelope,
  type QuietHours,
} from '@ryh/events';
import type { Logger } from '@ryh/logger';
import type { NotificationDefinition, RenderContext } from '../../catalog/types';
import { sendTimeAfterQuietHours } from './quiet-hours';
import {
  contacts,
  deliveries,
  notificationSettings,
  notifications,
  processedEvents,
  type CommsSchema,
  type Contact,
} from '../../db/schema';

type Tx = Parameters<Parameters<NodePgDatabase<CommsSchema>['transaction']>[0]>[0];
type Payload = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/**
 * Keeps comms' copy of each member's details and Notifications settings up to date.
 * Runs before any notification for the same event, so a welcome email already has the contact.
 */
const SYNCERS: Record<string, (tx: Tx, p: Payload) => Promise<void>> = {
  'identity.user.registered.v1': async (tx, p) => {
    const row = {
      userId: String(p.userId),
      fullName: text(p.fullName) ?? '',
      email: text(p.email) ?? null,
      phone: text(p.phone) ?? null,
    };
    await tx.insert(contacts).values(row).onConflictDoUpdate({ target: contacts.userId, set: row });
  },
  'identity.user.updated.v1': async (tx, p) => {
    const set: Partial<Contact> = {};
    if (text(p.fullName)) set.fullName = text(p.fullName)!;
    if (text(p.timeZone)) set.timeZone = text(p.timeZone)!;
    const insert = tx.insert(contacts).values({ userId: String(p.userId), fullName: '', ...set });
    await (Object.keys(set).length > 0
      ? insert.onConflictDoUpdate({ target: contacts.userId, set })
      : insert.onConflictDoNothing());
  },
  'identity.contact.changed.v1': async (tx, p) => {
    const set = p.kind === 'email' ? { email: text(p.newValue) } : { phone: text(p.newValue) };
    await tx
      .insert(contacts)
      .values({ userId: String(p.userId), fullName: text(p.fullName) ?? '', ...set })
      .onConflictDoUpdate({ target: contacts.userId, set });
  },
  'identity.notification_preferences.updated.v1': async (tx, p) => {
    const row = {
      userId: String(p.userId),
      channels: p.channels as ChannelMatrix,
      quietHours: p.quietHours as QuietHours,
    };
    await tx
      .insert(notificationSettings)
      .values(row)
      .onConflictDoUpdate({ target: notificationSettings.userId, set: row });
    if (text(p.timeZone)) {
      await tx
        .update(contacts)
        .set({ timeZone: text(p.timeZone)! })
        .where(eq(contacts.userId, row.userId));
    }
  },
};

export type IntakeResult = 'duplicate' | 'no_notification' | 'no_recipient' | 'queued';

/**
 * Turns one event into notifications: who gets it, on which channels (their Notifications
 * settings), and when (quiet hours). Email and SMS become `deliveries` rows that the dispatcher
 * sends; in-app ones go straight into the inbox. All in one transaction with the "already
 * handled" marker, so a repeated event changes nothing.
 */
export class IntakeService {
  constructor(
    private readonly db: NodePgDatabase<CommsSchema>,
    private readonly catalog: Map<string, NotificationDefinition>,
    private readonly context: RenderContext,
    private readonly logger: Logger,
  ) {}

  async handle(event: EventEnvelope): Promise<IntakeResult> {
    return this.db.transaction(async (tx) => {
      const [fresh] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning({ eventId: processedEvents.eventId });
      if (!fresh) return 'duplicate';

      await SYNCERS[event.type]?.(tx, event.payload);

      const definition = this.catalog.get(event.type);
      if (!definition) return 'no_notification';

      const userId = text(event.payload.userId);
      const contact = userId
        ? await tx.query.contacts.findFirst({ where: eq(contacts.userId, userId) })
        : undefined;
      const recipient = definition.recipient(event.payload, contact);
      if (!recipient) return 'no_recipient';

      const settings = recipient.userId
        ? await tx.query.notificationSettings.findFirst({
            where: eq(notificationSettings.userId, recipient.userId),
          })
        : undefined;
      const rendered = definition.render(event.payload, recipient, this.context);
      const category = definition.category;

      const allowed = (channel: Channel) => {
        if (!category) return true; // account and security messages always go out
        if (channel === 'email' && REQUIRED_CATEGORIES.includes(category)) return true;
        return (settings?.channels ?? DEFAULT_CHANNELS)[category]?.[channel] ?? false;
      };
      const quietUntil = () =>
        category && !QUIET_HOURS_EXEMPT.includes(category)
          ? sendTimeAfterQuietHours(
              settings?.quietHours ?? DEFAULT_QUIET_HOURS,
              contact?.timeZone ?? 'America/New_York',
            )
          : new Date();

      const base = { eventId: event.id, notificationKey: definition.key, userId: recipient.userId };

      if (rendered.email && recipient.email) {
        await tx.insert(deliveries).values({
          ...base,
          channel: 'email',
          destination: recipient.email,
          ...(allowed('email')
            ? { content: { kind: 'email' as const, ...rendered.email } }
            : { status: 'skipped' as const }),
        });
      }
      if (rendered.sms && recipient.phone) {
        await tx.insert(deliveries).values({
          ...base,
          channel: 'sms',
          destination: recipient.phone,
          // Quiet hours hold texts until morning; emails don't buzz, so they go now.
          ...(allowed('sms')
            ? { content: { kind: 'sms' as const, body: rendered.sms }, sendAfter: quietUntil() }
            : { status: 'skipped' as const }),
        });
      }
      if (rendered.inApp && recipient.userId && allowed('inApp')) {
        await tx.insert(notifications).values({
          userId: recipient.userId,
          eventId: event.id,
          notificationKey: definition.key,
          category,
          title: rendered.inApp.title,
          body: rendered.inApp.body,
          link: rendered.inApp.link ?? null,
        });
      }

      this.logger.info({ eventId: event.id, notification: definition.key }, 'Notification queued');
      return 'queued';
    });
  }
}
