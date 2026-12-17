import type { INestApplicationContext } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PagSeguroReconciliationWorker } from '../use-cases/receive-pagseguro-webhook/pagseguro-reconciliation.worker';
import { RestoreCouponRenewalsUseCase } from '../use-cases/hosted-orders/restore-coupon-renewals.use-case';
import { metric } from './runtime';

const lease = 'siplug:checkout:reconciliation:v1';
const renew = "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE',KEYS[1],90000) else return 0 end";

export async function startReconciliation(
  context: INestApplicationContext,
  loadRedis = () => import('redis'),
) {
  const url = process.env.RATE_LIMIT_REDIS_URL;
  if (!url || !url.startsWith('rediss://') || !new URL(url).password)
    throw new Error('Reconciliation requires authenticated TLS Redis');
  const { createClient } = await loadRedis();
  const redis = createClient({ url, disableOfflineQueue: true,
    socket: { connectTimeout: 3000 }, commandsQueueMaxLength: 16 });
  redis.on('error', () => metric({ RedisErrors: 1 }));
  await redis.connect();
  const owner = randomUUID();
  const pagbank = context.get(PagSeguroReconciliationWorker);
  const renewals = context.get(RestoreCouponRenewalsUseCase);
  let last = -Infinity;
  let stopped = false;
  let renewing = false;
  let active: Promise<void> | undefined;
  const held = () => !stopped && redis.isReady && performance.now() - last < 75000;
  const refresh = async () => {
    if (renewing || stopped) return;
    renewing = true;
    const start = performance.now();
    try {
      const extended = await redis.eval(renew, { keys: [lease], arguments: [owner] });
      if (extended === 1 || await redis.set(lease, owner, { NX: true, PX: 90000 })) {
        last = start;
        metric({ Heartbeat: 1 });
      } else last = -Infinity;
    } catch {
      last = -Infinity;
      metric({ RedisErrors: 1 });
    } finally { renewing = false; }
  };
  await refresh();
  const election = setInterval(() => void refresh(), 20000);
  const schedule = setInterval(() => {
    if (active || !held()) return;
    const start = performance.now();
    active = Promise.allSettled([pagbank.tick(held), renewals.exec(held)]).then(results => {
      metric({ JobMs: Math.round(performance.now() - start),
        JobFailed: Number(results.some(r => r.status === 'rejected')) });
    }).finally(() => { active = undefined; });
  }, 60000);
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off('SIGTERM', shutdown);
    process.off('SIGINT', shutdown);
    clearInterval(election);
    clearInterval(schedule);
    await active;
    if (redis.isOpen) redis.destroy();
    await context.close();
  };
  const shutdown = () => void stop();
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return stop;
}
