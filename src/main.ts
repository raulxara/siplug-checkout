import { connectRateLimiter } from './common/shared-rate-limit';
import { apiBoundary } from './common/api-boundary';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RequestMethod } from '@nestjs/common';

import { observeHttp } from './common/runtime';
import { startReconciliation } from './common/reconciliation';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const role = process.env.SIPLUG_ROLE;
  if (role === 'reconciler') {
    const context = await NestFactory.createApplicationContext(AppModule);
    await startReconciliation(context);
    return;
  }
  if (role && role !== 'api') throw new Error('Unknown checkout role');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  app.enableShutdownHooks();
  app.use(observeHttp);
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(apiBoundary(process.env, await connectRateLimiter(process.env)));
  app.useBodyParser('json', { limit: '1mb', inflate: false, type: (request) =>
    /^\/(?:api\/v1\/webhooks|w\/p)(?:\/|$)/i.test(request.url ?? '') });

  app.setGlobalPrefix('api/v1', {
    exclude: [
      {
        path: 'w/p/:apiCredentialId',
        method: RequestMethod.POST,
      },
    ],
  });

  app.useBodyParser('json', {
    limit: '10mb',
  });

  app.useBodyParser('urlencoded', {
    extended: true,
    limit: '10mb',
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  const configService = app.get(ConfigService);
  const port = Number(configService.get<string>('APP_PORT') ?? 3000);

  await app.listen(port);
}

void bootstrap();
