import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { ProviderError } from '../../channels/channels';
import { deliveries } from '../../db/schema';
import { createTestContext, migrate } from '../../test/helpers';
import { MAX_DELIVERY_ATTEMPTS, retryDelayMs } from './dispatcher';

const { database, db, dispatcher, fake } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());
// Each test only sees its own rows.
beforeEach(() =>
  db.update(deliveries).set({ status: 'sent' }).where(eq(deliveries.status, 'pending')),
);

async function queue(values: Partial<typeof deliveries.$inferInsert> = {}) {
  const [row] = await db
    .insert(deliveries)
    .values({
      eventId: randomUUID(),
      notificationKey: 'test',
      channel: 'sms',
      destination: '+15550100003',
      content: { kind: 'sms', body: 'Hello' },
      ...values,
    })
    .returning();
  return row!;
}
const reload = async (id: string) =>
  (await db.query.deliveries.findFirst({ where: eq(deliveries.id, id) }))!;

describe('dispatcher', () => {
  it('retries a temporary failure later, keeping the content', async () => {
    const row = await queue();
    fake.failWith(new ProviderError('Twilio answered 503', true));
    await dispatcher.dispatchBatch();
    const after = await reload(row.id);
    expect(after).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'Twilio answered 503',
    });
    expect(after.content).not.toBeNull();
    expect(after.sendAfter.getTime()).toBeGreaterThan(Date.now() + retryDelayMs(1) - 5000);
  });

  it('gives up straight away when retrying cannot help', async () => {
    const row = await queue();
    fake.failWith(new ProviderError('Twilio answered 400: invalid number', false));
    await dispatcher.dispatchBatch();
    expect(await reload(row.id)).toMatchObject({ status: 'failed', content: null });
  });

  it('gives up after the last attempt, and on rows with nothing to send', async () => {
    const tired = await queue({ attempts: MAX_DELIVERY_ATTEMPTS - 1 });
    const empty = await queue({ content: null });
    fake.failWith(new Error('network down'));
    await dispatcher.dispatchBatch();
    expect((await reload(tired.id)).status).toBe('failed');
    expect(await reload(empty.id)).toMatchObject({
      status: 'failed',
      lastError: 'Nothing to send',
    });
  });

  it('waits for messages held until later', async () => {
    const later = await queue({ sendAfter: new Date(Date.now() + 3_600_000) });
    expect(await dispatcher.dispatchBatch()).toBe(0);
    expect((await reload(later.id)).attempts).toBe(0);
  });

  it('sends attachments, then forgets them', async () => {
    const attachment = {
      filename: 'p.pdf',
      contentType: 'application/pdf',
      contentBase64: 'JVBERi0=',
    };
    const row = await queue({
      channel: 'email',
      destination: 'pdf@example.com',
      content: {
        kind: 'email',
        subject: 'S',
        html: '<p>H</p>',
        text: 'H',
        attachments: [attachment],
      },
    });
    await dispatcher.dispatchBatch();
    expect(fake.emails.find((m) => m.to === 'pdf@example.com')?.attachments).toEqual([attachment]);
    expect((await reload(row.id)).content).toBeNull();
  });

  it('runs on a timer until stopped', async () => {
    const row = await queue({
      channel: 'email',
      destination: 'a@example.com',
      content: { kind: 'email', subject: 'S', html: '<p>H</p>', text: 'H' },
    });
    dispatcher.start();
    // Wait until it has been sent (up to 5 s): slow machines need longer than fast ones.
    for (let i = 0; i < 100 && (await reload(row.id)).status !== 'sent'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await dispatcher.stop();
    expect((await reload(row.id)).status).toBe('sent');
  });
});
