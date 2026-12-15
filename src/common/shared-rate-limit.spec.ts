import { apiBoundary } from './api-boundary';
import {
  connectRateLimiter,
  redisCounter,
  SharedCounter,
} from './shared-rate-limit';

describe('shared checkout request limits', () => {
  it('requires a protected shared store in production', async () => {
    for (const config of [
      {},
      { RATE_LIMIT_STORE: 'memory' },
      { RATE_LIMIT_REDIS_URL: 'redis://localhost' },
      { RATE_LIMIT_REDIS_URL: 'rediss://localhost' },
    ]) {
      await expect(
        connectRateLimiter({ NODE_ENV: 'production', ...config }),
      ).rejects.toThrow();
    }
    await expect(
      connectRateLimiter({ NODE_ENV: 'test' }),
    ).resolves.toBeUndefined();
  });
  const attempt = async (counter: SharedCounter) => {
    const handler = apiBoundary(
      { TRUSTED_HOSTS: 'example.test', API_REQUESTS_PER_MINUTE: '1' },
      counter,
    );
    const res = {
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();
    await handler(
      {
        headers: { host: 'example.test' },
        path: '/api/v1/health',
        rawHeaders: [],
        socket: { remoteAddress: '192.0.2.14' },
      } as any,
      res as any,
      next,
    );
    return { res, next };
  };
  it('shares the budget across instances without storing raw IPs', async () => {
    const evaluate = jest
      .fn()
      .mockResolvedValueOnce([1, 60])
      .mockResolvedValueOnce([2, 41]);
    const counter = redisCounter({ isReady: true, eval: evaluate });
    expect((await attempt(counter)).next).toHaveBeenCalled();
    const second = await attempt(counter);
    expect(second.next).not.toHaveBeenCalled();
    expect(second.res.status).toHaveBeenCalledWith(429);
    expect(second.res.set).toHaveBeenCalledWith('Retry-After', '41');
    expect(evaluate.mock.calls[0][1].keys[0]).not.toContain('192.0.2.14');
    expect(evaluate.mock.calls[0][1].keys).toEqual(
      evaluate.mock.calls[1][1].keys,
    );
  });
  it('never falls back to a new local allowance on error', async () => {
    for (const counter of [
      redisCounter({ isReady: false, eval: jest.fn() }),
      redisCounter({ isReady: true, eval: jest.fn().mockResolvedValue(null) }),
    ]) {
      const result = await attempt(counter);
      expect(result.next).not.toHaveBeenCalled();
      expect(result.res.status).toHaveBeenCalledWith(503);
    }
  });
});
