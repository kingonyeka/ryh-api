import { startServer } from '@ryh/http';
import { createApp } from './app';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';

const config = loadIdentityConfig();
const { logger, database, signer, verifier, settings } = createContainer(config);

if (settings.exposeSecretsInLogs) {
  logger.warn('DEV_LOG_AUTH_SECRETS is on: sign-up codes and links will appear in the logs');
}

const app = createApp({ logger, database, signer, verifier, settings });

startServer({
  app,
  port: config.PORT,
  logger,
  onShutdown: () => database.close(),
});
