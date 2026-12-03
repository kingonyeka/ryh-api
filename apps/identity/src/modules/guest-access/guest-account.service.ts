import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isUniqueViolation } from '@ryh/db';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { processedEvents, users, type IdentitySchema, type User } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import type { OneTimeTokens } from '../../shared/one-time-tokens';
import { enqueueEvent, type Db } from '../../shared/outbox';

/** "This link works once and expires in 24 hours." */
export const GUEST_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** Events identity reacts to (queue identity.events). */
export const IdentityConsumedEvents = {
  orderConfirmed: 'commerce.order.confirmed.v1',
} as const;

interface OrderConfirmed {
  orderId: string;
  reference?: string;
  userId: string | null;
  email: string;
  guest?: { fullName?: string | null; phone?: string | null } | null;
  total?: number;
  currency?: string;
  lines?: {
    kind?: string;
    refId?: string | null;
    name?: string;
    metadata?: Record<string, string>;
  }[];
}

export interface GuestAccountDeps {
  db: NodePgDatabase<IdentitySchema>;
  tokens: OneTimeTokens;
  logger: Logger;
  appUrl: string;
  exposeSecretsInLogs: boolean;
}

const isZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || !value.includes('/')) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/**
 * Guest checkout, second half: someone paid without an account (commerce.order.confirmed.v1
 * with no userId). Their account is created from the details they gave at checkout (or found,
 * if that email already has one), and a 24-hour sign-in link is made for the "You're booked"
 * email. Opening it asks for a 6-digit code (SignInLinkService), then signs them in.
 */
export class GuestAccountService {
  constructor(private readonly deps: GuestAccountDeps) {}

  async handle(event: EventEnvelope): Promise<'duplicate' | 'handled' | 'ignored'> {
    const { db } = this.deps;
    return db.transaction(async (tx) => {
      const [fresh] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning({ eventId: processedEvents.eventId });
      if (!fresh) return 'duplicate';
      const order = event.payload as unknown as OrderConfirmed;
      if (event.type !== IdentityConsumedEvents.orderConfirmed || order.userId || !order.email) {
        return 'ignored';
      }
      await this.provision(tx, order);
      return 'handled';
    });
  }

  private async provision(tx: Db, order: OrderConfirmed) {
    const email = order.email.trim().toLowerCase();
    let user: User | undefined = await tx.query.users.findFirst({ where: eq(users.email, email) });
    const newAccount = !user;
    if (!user) {
      const phone = order.guest?.phone ?? null;
      const zone = order.lines?.map((l) => l.metadata?.timeZone).find(isZone);
      const values = {
        fullName: order.guest?.fullName?.trim() || email.split('@')[0]!,
        email,
        phone,
        ...(zone ? { timeZone: zone } : {}),
      };
      // A phone number already used by another account can't be reused: create it without.
      const taken = phone
        ? await tx.query.users.findFirst({ where: eq(users.phone, phone), columns: { id: true } })
        : undefined;
      try {
        [user] = await tx
          .insert(users)
          .values(taken ? { ...values, phone: null } : values)
          .returning();
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        user = await tx.query.users.findFirst({ where: eq(users.email, email) });
      }
      await enqueueEvent(tx, IdentityEvents.userRegistered, {
        userId: user!.id,
        fullName: user!.fullName,
        email: user!.email,
        phone: user!.phone,
        // comms skips the welcome email: "You're booked" says it all.
        source: 'guest_checkout',
      });
    }
    if (user!.status !== 'active') {
      this.deps.logger.warn(
        { userId: user!.id, orderId: order.orderId },
        'Guest paid with a disabled account',
      );
      return;
    }
    const issued = await this.deps.tokens.issue(tx, {
      userId: user!.id,
      purpose: 'guest_sign_in',
      ttlMs: GUEST_LINK_TTL_MS,
      persistentSession: true,
    });
    const link = `${this.deps.appUrl}/auth/booking-link?token=${issued.token}`;
    await enqueueEvent(tx, IdentityEvents.guestProvisioned, {
      userId: user!.id,
      fullName: user!.fullName,
      email: user!.email,
      newAccount,
      orderId: order.orderId,
      orderReference: order.reference ?? null,
      total: order.total ?? null,
      currency: order.currency ?? null,
      lines: (order.lines ?? []).map((l) => ({
        kind: l.kind ?? null,
        name: l.name ?? null,
        metadata: l.metadata ?? {},
      })),
      link,
      expiresAt: issued.row.expiresAt.toISOString(),
    });
    if (this.deps.exposeSecretsInLogs) {
      this.deps.logger.info(
        { devPreview: { email: user!.email, link } },
        'DEV ONLY: booking sign-in link',
      );
    }
  }
}
