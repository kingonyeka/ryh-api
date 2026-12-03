import { silentLogger } from '@ryh/testing';
import type { CommsConfig } from '../config';
import {
  LogSender,
  parseAddress,
  ProviderError,
  ResendEmailSender,
  SendGridEmailSender,
  TwilioSmsSender,
} from './channels';
import { createChannels } from './create-channels';

/** A fetch that records the request and answers with the given response. */
function fakeFetch(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
    );
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const email = { to: 'tolu@example.com', subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' };
const pdf = { filename: 'profile.pdf', contentType: 'application/pdf', contentBase64: 'JVBERi0=' };

describe('SendGrid', () => {
  it('sends with the API key and returns the message ID', async () => {
    const fetch = fakeFetch(202, '', { 'x-message-id': 'sg-123' });
    const sender = new SendGridEmailSender(
      'SG.key',
      'Reclaim Your Health <hello@ryh.test>',
      fetch.fn,
    );
    expect(await sender.send(email)).toEqual({ providerMessageId: 'sg-123' });

    const { url, init } = fetch.calls[0]!;
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer SG.key');
    expect(JSON.parse(init.body as string)).toMatchObject({
      personalizations: [{ to: [{ email: 'tolu@example.com' }] }],
      from: { email: 'hello@ryh.test', name: 'Reclaim Your Health' },
      subject: 'Hi',
    });
  });

  it('attaches files', async () => {
    const fetch = fakeFetch(202);
    await new SendGridEmailSender('k', 'a@b.co', fetch.fn).send({ ...email, attachments: [pdf] });
    expect(JSON.parse(fetch.calls[0]!.init.body as string).attachments).toEqual([
      {
        content: 'JVBERi0=',
        filename: 'profile.pdf',
        type: 'application/pdf',
        disposition: 'attachment',
      },
    ]);
  });

  it('marks 5xx and 429 as worth retrying, other errors not', async () => {
    const down = new SendGridEmailSender('k', 'a@b.co', fakeFetch(503, 'busy').fn);
    await expect(down.send(email)).rejects.toMatchObject({ retryable: true });
    const bad = new SendGridEmailSender('k', 'a@b.co', fakeFetch(400, 'bad from').fn);
    await expect(bad.send(email)).rejects.toMatchObject({ retryable: false });
    const ok = new SendGridEmailSender('k', 'a@b.co', fakeFetch(202).fn);
    expect(await ok.send(email)).toEqual({ providerMessageId: undefined });
  });
});

describe('Resend', () => {
  it('sends with the API key and returns the email ID', async () => {
    const fetch = fakeFetch(200, { id: 're-123' });
    const sender = new ResendEmailSender(
      're_key',
      'Reclaim Your Health <hello@ryh.test>',
      fetch.fn,
    );
    expect(await sender.send(email)).toEqual({ providerMessageId: 're-123' });

    const { url, init } = fetch.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_key');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'Reclaim Your Health <hello@ryh.test>',
      to: ['tolu@example.com'],
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
  });

  it('attaches files', async () => {
    const fetch = fakeFetch(200, { id: 're-1' });
    await new ResendEmailSender('k', 'a@b.co', fetch.fn).send({ ...email, attachments: [pdf] });
    expect(JSON.parse(fetch.calls[0]!.init.body as string).attachments).toEqual([
      { filename: 'profile.pdf', content: 'JVBERi0=', content_type: 'application/pdf' },
    ]);
  });

  it('marks 5xx and 429 as worth retrying, other errors not', async () => {
    const busy = new ResendEmailSender('k', 'a@b.co', fakeFetch(429, { message: 'slow down' }).fn);
    await expect(busy.send(email)).rejects.toMatchObject({ retryable: true });
    const bad = new ResendEmailSender('k', 'a@b.co', fakeFetch(403, { message: 'domain' }).fn);
    await expect(bad.send(email)).rejects.toThrow(
      new ProviderError('Resend answered 403: domain', false),
    );
  });
});

describe('Twilio', () => {
  it('sends from a number, with basic auth', async () => {
    const fetch = fakeFetch(201, { sid: 'SM123' });
    const sender = new TwilioSmsSender('AC1', 'token', '+15550000000', fetch.fn);
    expect(await sender.send({ to: '+15550142290', body: 'Hi' })).toEqual({
      providerMessageId: 'SM123',
    });
    const { url, init } = fetch.calls[0]!;
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('AC1:token').toString('base64')}`,
    );
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      To: '+15550142290',
      Body: 'Hi',
      From: '+15550000000',
    });
  });

  it('uses a Messaging Service SID when given one, and reports errors', async () => {
    const fetch = fakeFetch(201, { sid: 'SM1' });
    await new TwilioSmsSender('AC1', 't', 'MG999', fetch.fn).send({ to: '+1', body: 'x' });
    expect(
      new URLSearchParams(fetch.calls[0]!.init.body as string).get('MessagingServiceSid'),
    ).toBe('MG999');

    const bad = new TwilioSmsSender('AC1', 't', '+1', fakeFetch(400, { message: 'Invalid To' }).fn);
    await expect(bad.send({ to: 'x', body: 'x' })).rejects.toThrow(
      new ProviderError('Twilio answered 400: Invalid To', false),
    );
    const busy = new TwilioSmsSender('AC1', 't', '+1', fakeFetch(429, 'not json').fn);
    await expect(busy.send({ to: 'x', body: 'x' })).rejects.toMatchObject({ retryable: true });
  });
});

describe('helpers', () => {
  it('prints instead of sending with the log driver', async () => {
    const logger = silentLogger();
    const info = jest.spyOn(logger, 'info');
    await new LogSender(logger, 'email').send(email);
    await new LogSender(logger, 'sms').send({ to: '+1', body: 'Hi' });
    expect(info).toHaveBeenCalledTimes(2);
  });

  it('reads sender addresses', () => {
    expect(parseAddress('Reclaim <hi@ryh.test>')).toEqual({
      email: 'hi@ryh.test',
      name: 'Reclaim',
    });
    expect(parseAddress('"RYH" <hi@ryh.test>')).toEqual({ email: 'hi@ryh.test', name: 'RYH' });
    expect(parseAddress('<hi@ryh.test>')).toEqual({ email: 'hi@ryh.test' });
    expect(parseAddress(' hi@ryh.test ')).toEqual({ email: 'hi@ryh.test' });
  });

  it('picks providers from the settings', () => {
    const base = { EMAIL_FROM: 'a@b.co' } as CommsConfig;
    const logger = silentLogger();
    expect(
      createChannels({ ...base, EMAIL_DRIVER: 'log', SMS_DRIVER: 'log' }, logger),
    ).toMatchObject({
      email: { driver: 'log' },
      sms: { driver: 'log' },
    });
    const real = createChannels(
      {
        ...base,
        EMAIL_DRIVER: 'sendgrid',
        SENDGRID_API_KEY: 'k',
        SMS_DRIVER: 'twilio',
        TWILIO_ACCOUNT_SID: 'AC',
        TWILIO_AUTH_TOKEN: 't',
        TWILIO_FROM: '+1',
      },
      logger,
    );
    expect([real.email.driver, real.sms.driver]).toEqual(['sendgrid', 'twilio']);
    expect(
      createChannels(
        { ...base, EMAIL_DRIVER: 'resend', RESEND_API_KEY: 're_k', SMS_DRIVER: 'log' },
        logger,
      ).email.driver,
    ).toBe('resend');
    expect(
      createChannels(
        { ...base, EMAIL_DRIVER: 'smtp', SMTP_URL: 'smtp://localhost:1025', SMS_DRIVER: 'log' },
        logger,
      ).email.driver,
    ).toBe('smtp');
  });
});
