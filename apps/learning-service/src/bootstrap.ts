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
        .setTitle('Learning API')
        .setDescription(
          'Programs and courses, modules and lessons, free previews, enrolments and lifetime access, Monday unlocks, progress, quizzes, points, streaks, badges, habits, daily cards, private notes, Q&A, announcements, assignments, certificates, curriculum builder and clinical review before publishing.',
        )
        .setVersion('1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });
  }
  return app;
}
