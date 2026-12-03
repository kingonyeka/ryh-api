import type { Express } from 'express';
import type { TokenSigner, TokenVerifier } from '@ryh/auth';
import type { Database } from '@ryh/db';
import {
  cors,
  createBaseApp,
  errorHandler,
  healthRouter,
  notFoundHandler,
  requireGatewaySecret,
} from '@ryh/http';
import type { Logger } from '@ryh/logger';
import type { IdentitySchema } from './db/schema';
import { accountRouter } from './modules/account/account.routes';
import { AccountService } from './modules/account/account.service';
import { PasswordChangeService } from './modules/account/password-change.service';
import { PhotoService } from './modules/account/photo.service';
import { contactChangeRouter } from './modules/contact-change/contact-change.routes';
import { ContactChangeService } from './modules/contact-change/contact-change.service';
import { notificationPreferencesRouter } from './modules/notification-preferences/notification-preferences.routes';
import { NotificationPreferencesService } from './modules/notification-preferences/notification-preferences.service';
import { keysRouter } from './modules/keys/keys.routes';
import { loginRouter } from './modules/login/login.routes';
import { oauthRouter } from './modules/oauth/oauth.routes';
import { OAuthService } from './modules/oauth/oauth.service';
import {
  createProviderVerifier,
  PROVIDER_DEFAULTS,
  type ProviderName,
  type ProviderTokenVerifier,
} from './modules/oauth/provider-tokens';
import { guestAccessRouter } from './modules/guest-access/guest-access.routes';
import { SignInLinkService } from './modules/guest-access/sign-in-link.service';
import { magicLinkRouter } from './modules/magic-link/magic-link.routes';
import { MagicLinkService } from './modules/magic-link/magic-link.service';
import { passwordResetRouter } from './modules/password-reset/password-reset.routes';
import { PasswordResetService } from './modules/password-reset/password-reset.service';
import { LoginService } from './modules/login/login.service';
import { registrationRouter } from './modules/registration/registration.routes';
import { RegistrationService } from './modules/registration/registration.service';
import type { CookieSettings } from './modules/sessions/cookies';
import { sessionRouter } from './modules/sessions/session.routes';
import { SessionService } from './modules/sessions/session.service';
import { MemberAdminService } from './modules/staff/member-admin.service';
import { StaffAccountService } from './modules/staff/staff-account.service';
import { StaffAdminService } from './modules/staff/staff-admin.service';
import { adminRouter, staffAccountRouter } from './modules/staff/staff-admin.routes';
import { staffAuthRouter } from './modules/staff/staff-auth.routes';
import { StaffAuthService } from './modules/staff/staff-auth.service';
import { StaffSessionService } from './modules/staff/staff-session.service';
import { StaffTokens } from './modules/staff/staff-tokens';
import { SecretBox } from './modules/staff/totp';
import { createTokenHasher } from './shared/crypto';
import { OneTimeTokens } from './shared/one-time-tokens';
import type { FileStorage } from './storage/file-storage';

export interface AppSettings {
  tokenHashSecret: string;
  /** The client web app, used to build links in emails. */
  appUrl: string;
  /** The admin web app, for staff invite and reset links. */
  adminAppUrl: string;
  corsOrigins: readonly string[];
  /** Kong adds the CORS headers, so identity must not (default false: identity adds them). */
  corsViaGateway?: boolean;
  /** When set, only requests carrying Kong's X-Gateway-Secret are served (health checks excepted). */
  gatewaySecret?: string | undefined;
  cookies: CookieSettings;
  exposeSecretsInLogs: boolean;
  /** Client IDs per provider. A provider with no IDs is switched off. */
  oauthClientIds: Record<ProviderName, readonly string[]>;
  /** Tests point this at fake Google/Apple key servers. */
  oauthFetch?: typeof fetch;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<IdentitySchema>, 'db' | 'ping'>;
  signer: TokenSigner;
  verifier: TokenVerifier;
  /** Where profile photos go: MinIO/S3, Cloudinary, or memory in tests. */
  storage: FileStorage;
  settings: AppSettings;
}

/** Builds the identity HTTP app. Kept separate from main.ts so tests can create it directly. */
export function createApp({
  logger,
  database,
  signer,
  verifier,
  storage,
  settings,
}: AppDependencies): Express {
  const { db } = database;
  const hashToken = createTokenHasher(settings.tokenHashSecret);

  const sessions = new SessionService(db, signer, hashToken);
  const registration = new RegistrationService({
    db,
    sessions,
    hashToken,
    logger,
    exposeSecretsInLogs: settings.exposeSecretsInLogs,
  });

  const login = new LoginService(db, sessions);
  const tokens = new OneTimeTokens(db, hashToken);
  const linkDeps = {
    db,
    tokens,
    sessions,
    logger,
    appUrl: settings.appUrl,
    exposeSecretsInLogs: settings.exposeSecretsInLogs,
  };
  const magicLinks = new MagicLinkService(linkDeps);
  const passwordResets = new PasswordResetService(linkDeps);
  const bookingLinks = new SignInLinkService({
    db,
    tokens,
    sessions,
    hashToken,
    logger,
    exposeSecretsInLogs: settings.exposeSecretsInLogs,
  });

  const verifiers: Partial<Record<ProviderName, ProviderTokenVerifier>> = {};
  for (const provider of ['google', 'apple'] as const) {
    const clientIds = settings.oauthClientIds[provider];
    if (clientIds.length > 0) {
      verifiers[provider] = createProviderVerifier(
        { ...PROVIDER_DEFAULTS[provider], clientIds },
        settings.oauthFetch,
      );
    }
  }
  const oauth = new OAuthService(db, sessions, verifiers);

  const account = new AccountService(db, storage);
  const photos = new PhotoService(db, storage, account, logger);
  const passwords = new PasswordChangeService(db, account);
  const contactChanges = new ContactChangeService({
    db,
    account,
    hashToken,
    logger,
    exposeSecretsInLogs: settings.exposeSecretsInLogs,
  });
  const notificationPreferences = new NotificationPreferencesService(db, account);

  // Staff (admin app): sign-in with 2FA, the team, roles, and member administration.
  const staffSessions = new StaffSessionService(db, signer, hashToken);
  const staffTokens = new StaffTokens(db, hashToken);
  const staffDeps = {
    db,
    sessions: staffSessions,
    tokens: staffTokens,
    logger,
    adminAppUrl: settings.adminAppUrl,
    exposeSecretsInLogs: settings.exposeSecretsInLogs,
  };
  const staffAuth = new StaffAuthService({
    ...staffDeps,
    hashToken,
    secrets: new SecretBox(settings.tokenHashSecret),
  });
  const staffRouters = {
    db,
    verifier,
    account: new StaffAccountService(db, staffSessions, staffAuth),
    admin: new StaffAdminService(staffDeps),
    members: new MemberAdminService(db, sessions, storage),
  };

  const app = createBaseApp({ logger });
  // Lets every sign-in response include the photo URL (see sendSession).
  app.locals.photoUrl = (key: string) => storage.publicUrl(key);
  if (!settings.corsViaGateway) app.use(cors({ allowedOrigins: settings.corsOrigins }));

  if (settings.gatewaySecret) {
    // Health checks, and the public keys other services fetch to check tokens (they're public).
    app.use(
      requireGatewaySecret({
        secret: settings.gatewaySecret,
        exemptPaths: ['/health', '/.well-known/jwks.json'],
      }),
    );
  }

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(keysRouter(signer));
  app.use(registrationRouter(registration, settings.cookies));
  app.use(loginRouter(login, settings.cookies));
  app.use(magicLinkRouter(magicLinks, settings.cookies));
  app.use(passwordResetRouter(passwordResets));
  app.use(guestAccessRouter(bookingLinks, settings.cookies));
  app.use(oauthRouter(oauth, settings.cookies));
  app.use(sessionRouter(sessions, settings.cookies, settings.corsOrigins));
  app.use(accountRouter({ account, photos, passwords, verifier }));
  app.use(contactChangeRouter(contactChanges, verifier));
  app.use(notificationPreferencesRouter(notificationPreferences, verifier));
  app.use(
    staffAuthRouter({
      db,
      auth: staffAuth,
      sessions: staffSessions,
      cookies: settings.cookies,
      allowedOrigins: settings.corsOrigins,
    }),
  );
  app.use(staffAccountRouter(staffRouters));
  app.use(adminRouter(staffRouters));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
