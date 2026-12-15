import type { SharedCounter } from './shared-rate-limit';
import type { RequestHandler } from 'express';

const signatureHeaders = new Set([
  'authorization',
  'host',
  'x-request-id',
  'x-signature',
  'stripe-signature',
  'paypal-transmission-id',
  'paypal-transmission-time',
  'paypal-transmission-sig',
  'paypal-auth-algo',
  'paypal-cert-url',
  'x-authenticity-token',
  'x-payload-signature',
]);

function limit(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function apiBoundary(
  env: NodeJS.ProcessEnv,
  shared?: SharedCounter,
): RequestHandler {
  const hosts = new Set(
    (env.TRUSTED_HOSTS ?? '')
      .toLowerCase()
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
  const local =
    ['development', 'local', 'test', 'dev'].includes(
      env.APP_ENV || env.NODE_ENV || '',
    ) && env.NODE_ENV !== 'production';
  if (!hosts.size && !local) {
    if (!env.APP_URL)
      throw new Error(
        'Configure TRUSTED_HOSTS or APP_URL before serving traffic',
      );
    hosts.add(new URL(env.APP_URL).hostname);
  }
  const counts = new Map<string, number>();
  let until = 0;
  return async (req, res, next) => {
    res.set({
      'Cache-Control': 'no-store, private',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      ...(!local || !req.path.includes('/dev/')
        ? {
            'Content-Security-Policy':
              "default-src 'none'; frame-ancestors 'none'",
          }
        : {}),
    });
    const reject = (status: number) => {
      res.status(status).json({ message: 'Request rejected' });
    };
    const host = req.headers.host ?? '';
    if (
      !/^(?:[a-z0-9._-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(host) ||
      (hosts.size && !hosts.has(host.toLowerCase().replace(/:\d+$/, '')))
    )
      return reject(400);
    const hook = /^\/(?:api\/v1\/webhooks|w\/p)(?:\/|$)/i.test(req.path);
    const key = (hook ? 'hook:' : 'api:') + req.socket.remoteAddress;
    let count: number, retry: number;
    if (shared) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        [count, retry] = await Promise.race([
          shared(key),
          new Promise<never>((_, fail) => {
            timer = setTimeout(
              () => fail(new Error('Rate limit timeout')),
              1000,
            );
          }),
        ]);
      } catch {
        res.set('Retry-After', '5');
        return reject(503);
      } finally {
        clearTimeout(timer);
      }
    } else {
      const now = Date.now();
      if (now >= until) {
        counts.clear();
        until = now + 60000;
      }
      count = (counts.get(key) ?? 0) + 1;
      if (counts.size >= 50000 && !counts.has(key)) return reject(429);
      counts.set(key, count);
      retry = Math.ceil((until - now) / 1000);
    }
    if (
      count >
      (hook
        ? limit(env.WEBHOOK_REQUESTS_PER_MINUTE, 180)
        : limit(env.API_REQUESTS_PER_MINUTE, 600))
    ) {
      res.set('Retry-After', String(retry));
      return reject(429);
    }
    const seen = new Set<string>();
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i].toLowerCase();
      if (seen.has(name) && signatureHeaders.has(name)) return reject(400);
      seen.add(name);
    }
    if (hook) {
      if (!req.is('application/json')) return reject(415);
      if (
        req.headers['content-encoding'] &&
        req.headers['content-encoding'] !== 'identity'
      )
        return reject(415);
      if (Number(req.headers['content-length']) > 1048576) return reject(413);
      // Refuse incomplete callbacks before resolving credentials or calling a provider.
      const path = req.path.toLowerCase();
      const required = path.startsWith('/api/v1/webhooks/gateways/paypal/')
        ? [
            'paypal-transmission-id',
            'paypal-transmission-time',
            'paypal-transmission-sig',
            'paypal-cert-url',
            'paypal-auth-algo',
          ]
        : /^\/api\/v1\/webhooks\/gateways\/mercado-pago(?:\/|$)/.test(path)
          ? ['x-signature', 'x-request-id']
          : /^\/api\/v1\/webhooks\/(?:gateways\/)?stripe(?:\/|$)/.test(path)
            ? ['stripe-signature']
            : [];
      if (required.some((name) => !req.get(name)?.trim())) return reject(401);
      // Provider callbacks receive an acknowledgement, never the stored transaction or credentials.
      const json = res.json.bind(res);
      res.json = () =>
        json(res.statusCode >= 400 ? { received: false } : { received: true });
    }
    next();
  };
}
