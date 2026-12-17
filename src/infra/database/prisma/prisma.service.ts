import { metric } from '../../../common/runtime';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required');
    }

    const adapter = new PrismaMariaDb(databaseUrl);

    super({
      adapter,
      log: process.env.SIPLUG_METRICS === '1' ? [{ level: 'query', emit: 'event' }] : [],
    });
    if (process.env.SIPLUG_METRICS === '1') {
      this.$on('query' as never, (event: { duration: number }) => {
        if (event.duration >= 200) metric({ SlowQueries: 1, SlowQueryMs: event.duration });
      });
    }
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}