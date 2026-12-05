import { type INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ProblemDetailsFilter } from '@ryh/errors';
import helmet from 'helmet';

/**
 * Production middleware, shared by main.ts and the tests so both run the same stack.
 */
export function configureApp(app: INestApplication, { swagger }: { swagger: boolean }): INestApplication {
  app.use(helmet());
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks();

  if (swagger) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Orders & Checkout API')
        .setDescription(
          'Checkout, order state machine, the $149 credit ledger, promo codes, tax, receipts, refund requests and policy, and payment links for bookings made by staff.',
        )
        .setVersion('1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });
  }
  return app;
}
