import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { scrubUrl, type Logger } from '@ryh/logger';
import { requestId } from './request-id';

export interface BaseAppOptions {
  logger: Logger;
  /** Max JSON body size. Keep it small; file uploads go straight to object storage. */
  bodyLimit?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The exact bytes of a JSON body, for checking webhook signatures. */
      rawBody?: Buffer;
    }
  }
}

/**
 * The same starting point for every service: security headers, request IDs, request logs and
 * JSON parsing. Each service adds its routes, then notFoundHandler() and errorHandler().
 */
export function createBaseApp({ logger, bodyLimit = '100kb' }: BaseAppOptions): Express {
  const app = express();

  app.disable('x-powered-by');
  // Exactly one proxy (Kong) sits in front of every service, so req.ip is the real client IP.
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
      // Never log the private calendar link or search terms (often emails).
      serializers: {
        req: (req: { url?: unknown }) =>
          typeof req.url === 'string' ? Object.assign(req, { url: scrubUrl(req.url) }) : req,
      },
    }),
  );
  // The raw bytes are kept too: payment providers sign the exact body they send.
  app.use(
    express.json({
      limit: bodyLimit,
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  return app;
}
