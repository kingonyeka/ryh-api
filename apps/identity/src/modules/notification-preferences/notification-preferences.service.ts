import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notificationPreferences, type IdentitySchema } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import type { AccountService } from '../account/account.service';
import {
  DEFAULT_CHANNELS,
  DEFAULT_QUIET_HOURS,
  NOTIFICATION_CATEGORIES,
  REQUIRED_CATEGORIES,
  type ChannelMatrix,
  type UpdatePreferencesInput,
} from './notification-preferences.schemas';

/**
 * Profile & settings → Notifications. identity stores the choices (they belong to the
 * account); the comms service gets a copy through an event and follows them when sending.
 */
export class NotificationPreferencesService {
  constructor(
    private readonly db: NodePgDatabase<IdentitySchema>,
    private readonly account: AccountService,
  ) {}

  async get(userId: string) {
    const user = await this.account.activeUser(userId);
    const row = await this.db.query.notificationPreferences.findFirst({
      where: eq(notificationPreferences.userId, userId),
    });
    return {
      channels: mergeChannels(row?.channels as Partial<ChannelMatrix> | undefined),
      required: REQUIRED_CATEGORIES,
      quietHours: row
        ? { enabled: row.quietHoursEnabled, start: row.quietHoursStart, end: row.quietHoursEnd }
        : DEFAULT_QUIET_HOURS,
      /** Quiet hours are in this time zone ("9:00 PM to 7:00 AM ET"). */
      timeZone: user.timeZone,
      isDefault: !row,
    };
  }

  async update(userId: string, input: UpdatePreferencesInput) {
    const current = await this.get(userId);
    const channels = mergeChannels({ ...current.channels, ...stripUndefined(input.channels) });
    const quietHours = { ...current.quietHours, ...stripUndefined(input.quietHours) };

    await this.db.transaction(async (tx) => {
      const values = {
        channels,
        quietHoursEnabled: quietHours.enabled,
        quietHoursStart: quietHours.start,
        quietHoursEnd: quietHours.end,
      };
      await tx
        .insert(notificationPreferences)
        .values({ userId, ...values })
        .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });
      await this.announce(tx, userId, channels, quietHours);
    });
    return this.get(userId);
  }

  /** "Reset to default". */
  async reset(userId: string) {
    await this.account.activeUser(userId);
    await this.db.transaction(async (tx) => {
      await tx.delete(notificationPreferences).where(eq(notificationPreferences.userId, userId));
      await this.announce(tx, userId, DEFAULT_CHANNELS, DEFAULT_QUIET_HOURS);
    });
    return this.get(userId);
  }

  private async announce(
    db: Db,
    userId: string,
    channels: ChannelMatrix,
    quietHours: typeof DEFAULT_QUIET_HOURS,
  ) {
    const user = await this.account.activeUser(userId);
    await enqueueEvent(db, IdentityEvents.notificationPreferencesUpdated, {
      userId,
      channels,
      quietHours,
      timeZone: user.timeZone,
    });
  }
}

/** Fills in missing rows with defaults and keeps email on for required ones. */
function mergeChannels(saved: Partial<ChannelMatrix> | undefined): ChannelMatrix {
  const merged = { ...DEFAULT_CHANNELS };
  for (const category of NOTIFICATION_CATEGORIES) {
    const value = saved?.[category];
    if (value) merged[category] = { ...DEFAULT_CHANNELS[category], ...value };
    if (REQUIRED_CATEGORIES.includes(category)) {
      merged[category] = { ...merged[category], email: true };
    }
  }
  return merged;
}

function stripUndefined<T extends object>(value: T | undefined): Partial<T> {
  if (!value) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}
