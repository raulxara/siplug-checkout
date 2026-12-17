import { startReconciliation } from './reconciliation';
import { PagSeguroReconciliationWorker } from '../use-cases/receive-pagseguro-webhook/pagseguro-reconciliation.worker';
import { RestoreCouponRenewalsUseCase } from '../use-cases/hosted-orders/restore-coupon-renewals.use-case';

const mockRedis = {
  on: jest.fn(), connect: jest.fn(), eval: jest.fn(), set: jest.fn(),
  isReady: true, isOpen: true, destroy: jest.fn(),
};


const original = process.env;
beforeEach(() => {
  process.env = { ...original, SIPLUG_METRICS: '0' };
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  process.env = original;
});

it.each(['api', 'reconciler'])('avoids per-instance timers in %s', role => {
  process.env.SIPLUG_ROLE = role;
  new PagSeguroReconciliationWorker({} as never, {} as never).onModuleInit();
  new RestoreCouponRenewalsUseCase({} as never, {} as never).onModuleInit();
  expect(jest.getTimerCount()).toBe(0);
});

it('runs only with a lease and stops work on lost ownership', async () => {
  process.env.RATE_LIMIT_REDIS_URL = 'rediss://test:fixture@redis.invalid';
  const tick = jest.fn();
  const exec = jest.fn();
  const close = jest.fn();
  const get = (type: unknown) => type === PagSeguroReconciliationWorker ? { tick } : { exec };
  mockRedis.eval.mockResolvedValue(0);
  mockRedis.set.mockResolvedValue(null);
  const stop = await startReconciliation(
    { get, close } as never,
    async () => ({ createClient: () => mockRedis }) as never,
  );
  try {
    await jest.advanceTimersByTimeAsync(60000);
    expect(tick).not.toHaveBeenCalled();
    mockRedis.set.mockResolvedValueOnce('OK');
    await jest.advanceTimersByTimeAsync(20000);
    mockRedis.eval.mockResolvedValue(1);
    await jest.advanceTimersByTimeAsync(40000);
    expect(tick).toHaveBeenCalledTimes(1);
    const held = tick.mock.calls[0][0];
    expect(held()).toBe(true);
    mockRedis.eval.mockResolvedValue(0);
    await jest.advanceTimersByTimeAsync(60000);
    expect(held()).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  } finally {
    await stop();
  }
  expect(close).toHaveBeenCalledTimes(1);
  expect(mockRedis.destroy).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});
