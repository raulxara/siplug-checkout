import type { RequestHandler } from 'express';

export function metric(values: Record<string, number>) {
  if (process.env.SIPLUG_METRICS !== '1') return;
  const Metrics = Object.keys(values).map(Name => ({
    Name, Unit: Name.endsWith('Ms') ? 'Milliseconds' : 'Count',
  }));
  console.log(JSON.stringify({
    _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{
      Namespace: 'Siplug/Runtime', Dimensions: [['Service', 'Role']], Metrics,
    }] },
    Service: 'checkout', Role: process.env.SIPLUG_ROLE, ...values,
  }));
}

export const observeHttp: RequestHandler = (_req, res, next) => {
  const start = performance.now();
  res.once('finish', () => metric({
    Requests: 1, RequestMs: Math.round(performance.now() - start),
    Errors5xx: Number(res.statusCode >= 500), Throttled: Number(res.statusCode === 429),
  }));
  next();
};
