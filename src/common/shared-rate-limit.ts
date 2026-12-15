import { createHash } from 'node:crypto';

export type SharedCounter = (key: string) => Promise<[number, number]>;

// One operation sets the expiry and returns the time left for all replicas.
export const incrementScript = `
local current = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], 60)
  ttl = 60
end
return {current, ttl}
`;

interface LimitClient {
  isReady: boolean;
  eval(script: string, options: { keys: string[] }): Promise<unknown>;
}

export function redisCounter(client: LimitClient): SharedCounter {
  return async (key) => {
    if (!client.isReady) throw new Error('Rate limiter unavailable');
    const digest = createHash('sha256').update(key).digest('hex');
    const result = await client.eval(incrementScript, {
      keys: ['siplug:checkout:limits:v1:' + digest],
    });
    if (
      !Array.isArray(result) ||
      result.length !== 2 ||
      !result.every(Number.isSafeInteger) ||
      result[0] < 1 ||
      result[1] < 0
    )
      throw new Error('Invalid counter result');
    return [result[0], Math.max(1, result[1])];
  };
}

export async function connectRateLimiter(
  env: NodeJS.ProcessEnv,
): Promise<SharedCounter | undefined> {
  const production =
    env.NODE_ENV === 'production' || env.APP_ENV === 'production';
  const mode =
    env.RATE_LIMIT_STORE ||
    (production || env.RATE_LIMIT_REDIS_URL ? 'redis' : 'memory');
  if (mode === 'memory' && !production) return;
  const url = env.RATE_LIMIT_REDIS_URL;
  if (mode !== 'redis' || !url)
    throw new Error('Configure RATE_LIMIT_REDIS_URL for shared limits');
  let endpoint: URL;
  try {
    endpoint = new URL(url);
  } catch {
    throw new Error('Invalid rate limiter configuration');
  }
  if (
    !['rediss:', 'redis:'].includes(endpoint.protocol) ||
    (production && (endpoint.protocol !== 'rediss:' || !endpoint.password))
  ) {
    throw new Error('Production requires authenticated Redis with TLS');
  }
  // Load only when configured so local development can use the in-process store.
  const { createClient } = await import('redis');
  const client = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 2000,
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: (retries) => Math.min(200 * (retries + 1), 5000),
    },
  });
  client.on('error', () => {
    /* never log connection details, affected requests fail closed */
  });
  client.on('reconnecting', () => {
    console.warn('Rate limiter reconnecting');
  });
  // Bind the HTTP listener even during an outage so health probes see a 503.
  void client.connect().catch(() => {
    console.error('Rate limiter unavailable');
  });
  return redisCounter(client);
}
