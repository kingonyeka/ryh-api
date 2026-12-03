import nodemailer from 'nodemailer';
import type { Logger } from '@ryh/logger';

/** A file sent with an email, e.g. a profile PDF. */
export interface EmailAttachment {
  filename: string;
  contentType: string;
  /** The file, base64-encoded. */
  contentBase64: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[] | undefined;
}

export interface SmsMessage {
  to: string;
  body: string;
}

/** What a provider returns: its ID for the message, for support and delivery reports. */
export interface SendResult {
  providerMessageId?: string | undefined;
}

export interface EmailSender {
  readonly driver: string;
  send(message: EmailMessage): Promise<SendResult>;
}

export interface SmsSender {
  readonly driver: string;
  send(message: SmsMessage): Promise<SendResult>;
}

/** A provider said no. `retryable` false means trying again won't help (e.g. a bad number). */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** 429 and 5xx are worth retrying; other 4xx are not. */
const retryableStatus = (status: number) => status === 429 || status >= 500;

/** Local development: Mailpit catches every email (http://localhost:8025). */
export class SmtpEmailSender implements EmailSender {
  readonly driver = 'smtp';
  private readonly transport: ReturnType<typeof nodemailer.createTransport>;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }

  async send(message: EmailMessage): Promise<SendResult> {
    const { attachments, ...rest } = message;
    const info = (await this.transport.sendMail({
      from: this.from,
      ...rest,
      ...(attachments?.length
        ? {
            attachments: attachments.map((a) => ({
              filename: a.filename,
              contentType: a.contentType,
              content: Buffer.from(a.contentBase64, 'base64'),
            })),
          }
        : {}),
    })) as {
      messageId?: string;
    };
    return { providerMessageId: info.messageId };
  }
}

/** Twilio SendGrid's v3 Mail Send API (production). */
export class SendGridEmailSender implements EmailSender {
  readonly driver = 'sendgrid';

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<SendResult> {
    const res = await this.fetchFn('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: message.to }] }],
        from: parseAddress(this.from),
        subject: message.subject,
        content: [
          { type: 'text/plain', value: message.text },
          { type: 'text/html', value: message.html },
        ],
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                content: a.contentBase64,
                filename: a.filename,
                type: a.contentType,
                disposition: 'attachment',
              })),
            }
          : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new ProviderError(
        `SendGrid answered ${res.status}: ${(await res.text()).slice(0, 300)}`,
        retryableStatus(res.status),
      );
    }
    return { providerMessageId: res.headers.get('x-message-id') ?? undefined };
  }
}

/** Resend's Emails API (staging). Sends over HTTPS, so it works where SMTP ports are blocked. */
export class ResendEmailSender implements EmailSender {
  readonly driver = 'resend';

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<SendResult> {
    const res = await this.fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                filename: a.filename,
                content: a.contentBase64,
                content_type: a.contentType,
              })),
            }
          : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      throw new ProviderError(
        `Resend answered ${res.status}: ${body.message ?? 'no details'}`,
        retryableStatus(res.status),
      );
    }
    return { providerMessageId: body.id };
  }
}

/** Twilio Programmable Messaging. */
export class TwilioSmsSender implements SmsSender {
  readonly driver = 'twilio';

  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    /** A phone number (+1…) or a Messaging Service SID (MG…). */
    private readonly from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async send(message: SmsMessage): Promise<SendResult> {
    const form = new URLSearchParams({ To: message.to, Body: message.body });
    form.set(this.from.startsWith('MG') ? 'MessagingServiceSid' : 'From', this.from);
    const auth = Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64');

    const res = await this.fetchFn(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    if (!res.ok) {
      throw new ProviderError(
        `Twilio answered ${res.status}: ${body.message ?? 'no details'}`,
        retryableStatus(res.status),
      );
    }
    return { providerMessageId: body.sid };
  }
}

/** Prints instead of sending: SMS locally, or email when no email provider is wanted. */
export class LogSender implements EmailSender, SmsSender {
  readonly driver = 'log';
  constructor(
    private readonly logger: Logger,
    private readonly label: 'email' | 'sms',
  ) {}

  send(message: EmailMessage | SmsMessage): Promise<SendResult> {
    const preview =
      'subject' in message
        ? {
            to: message.to,
            subject: message.subject,
            text: message.text,
            attachments: message.attachments?.map((a) => a.filename),
          }
        : { to: message.to, body: message.body };
    this.logger.info({ [this.label]: preview }, `DEV ONLY: ${this.label} not sent (log driver)`);
    return Promise.resolve({});
  }
}

/** "Reclaim Your Health <hello@x.com>" → { name, email }; a bare address → { email }. */
export function parseAddress(value: string): { email: string; name?: string } {
  const match = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(value);
  if (!match) return { email: value.trim() };
  const name = match[1]!.replace(/^"|"$/g, '');
  return name ? { email: match[2]!, name } : { email: match[2]! };
}
