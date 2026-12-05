import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@ryh/logger';

import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { readConfig } from './config';

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await NestFactory.create(AppModule.forRoot(config), { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));
  configureApp(app, { swagger: config.NODE_ENV !== 'production' });
  await app.listen(config.PORT, '0.0.0.0');
}

void bootstrap();
