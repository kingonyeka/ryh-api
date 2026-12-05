import { bookingNotifications } from './booking';
import { coachingNotifications } from './coaching';
import { commerceNotifications } from './commerce';
import { consultationNotifications } from './consultation';
import { identityNotifications } from './identity';
import { staffNotifications } from './staff';
import { videoNotifications } from './video';
import type { NotificationDefinition } from './types';

/**
 * Every notification comms knows, by event type. Add new services' lists here, e.g.
 * ...consultationNotifications, ...videoNotifications.
 */
export function buildCatalog(
  definitions: NotificationDefinition[] = [
    ...identityNotifications,
    ...staffNotifications,
    ...commerceNotifications,
    ...consultationNotifications,
    ...bookingNotifications,
    ...videoNotifications,
    ...coachingNotifications,
  ],
): Map<string, NotificationDefinition> {
  const catalog = new Map<string, NotificationDefinition>();
  for (const definition of definitions) {
    if (catalog.has(definition.eventType)) {
      throw new Error(`Two notifications for ${definition.eventType}`);
    }
    catalog.set(definition.eventType, definition);
  }
  return catalog;
}

/** The event types comms listens to: every service's events (one queue, comms.events). */
export const SUBSCRIBED_EVENTS = [
  'identity.#',
  'consultation.#',
  'commerce.#',
  'coaching.#',
  'video.#',
  'platform.#',
] as const;
