import type { Logger } from '@ryh/logger';
import type { CommsConfig } from '../config';
import {
  LogSender,
  ResendEmailSender,
  SendGridEmailSender,
  SmtpEmailSender,
  TwilioSmsSender,
  type EmailSender,
  type SmsSender,
} from './channels';

export interface ChannelSenders {
  email: EmailSender;
  sms: SmsSender;
}

/** Picks the email and SMS providers from EMAIL_DRIVER and SMS_DRIVER. */
export function createChannels(config: CommsConfig, logger: Logger): ChannelSenders {
  const email: EmailSender =
    config.EMAIL_DRIVER === 'smtp'
      ? new SmtpEmailSender(config.SMTP_URL!, config.EMAIL_FROM)
      : config.EMAIL_DRIVER === 'sendgrid'
        ? new SendGridEmailSender(config.SENDGRID_API_KEY!, config.EMAIL_FROM)
        : config.EMAIL_DRIVER === 'resend'
          ? new ResendEmailSender(config.RESEND_API_KEY!, config.EMAIL_FROM)
          : new LogSender(logger, 'email');

  const sms: SmsSender =
    config.SMS_DRIVER === 'twilio'
      ? new TwilioSmsSender(
          config.TWILIO_ACCOUNT_SID!,
          config.TWILIO_AUTH_TOKEN!,
          config.TWILIO_FROM!,
        )
      : new LogSender(logger, 'sms');

  return { email, sms };
}
