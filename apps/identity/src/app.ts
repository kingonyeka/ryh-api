import type { Express } from 'express';
import type { TokenSigner, TokenVerifier } from '@ryh/auth';
import type { Database } from '@ryh/db';
import { cors, createBaseApp, errorHandler, healthRouter, notFoundHandler } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import type { IdentitySchema } from './db/schema';
import { accountRouter } from './modules/account/account.routes';
import { keysRouter } from './modules/keys/keys.routes';
import { registrationRouter } from './modules/registration/registration.routes';
import { RegistrationService } from './modules/registration/registration.service';
import type { CookieSettings } from './modules/sessions/cookies';
import { sessionRouter } from './modules/sessions/session.routes';
import { SessionService } from './modules/sessions/session.service';
import { createTokenHasher } from './shared/crypto';
import { loginRouter } from './modules/login/login.routes';
import { LoginService } from './modules/login/login.service';

export interface AppSettings {
  tokenHashSecret: string;
  corsOrigins: readonly string[];
  cookies: CookieSettings;
  exposeSecretsInLogs: boolean;
}

export interface AppDependencies {
  logger: Logger;
  database: Pick<Database<IdentitySchema>, 'db' | 'ping'>;
  signer: TokenSigner;
  verifier: TokenVerifier;
  settings: AppSettings;
}

/** Builds the identity HTTP app. Kept separate from main.ts so tests can create it directly. */
export function createApp({
  logger,
  database,
  signer,
  verifier,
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

  const app = createBaseApp({ logger });
  app.use(cors({ allowedOrigins: settings.corsOrigins }));

  app.use(healthRouter({ database: () => database.ping() }));
  app.use(keysRouter(signer));
  app.use(registrationRouter(registration, settings.cookies));
  app.use(loginRouter(login, settings.cookies));
  app.use(sessionRouter(sessions, settings.cookies, settings.corsOrigins));
  app.use(accountRouter(db, verifier));

  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
