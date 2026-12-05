import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';

import { CORRELATION_HEADER, resolveCorrelationId } from './correlation';
import { buildPinoOptions } from './create-logger';

export interface RyhLoggerModuleOptions {
  service: string;
  level?: string;
}

@Module({})
export class RyhLoggerModule {
  static forRoot({ service, level = 'info' }: RyhLoggerModuleOptions): DynamicModule {
    return {
      module: RyhLoggerModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            ...buildPinoOptions(service, level),
            genReqId: (req, res) => {
              const id = resolveCorrelationId(req);
              res.setHeader(CORRELATION_HEADER, id);
              return id;
            },
            customProps: (req) => ({ correlationId: req.id }),
            // Health probes are hit every few seconds; keep them out of the logs.
            autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({
                id: req.id,
                method: req.method,
                url: req.url,
              }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },
          },
        }),
      ],
      exports: [LoggerModule],
    };
  }
}
