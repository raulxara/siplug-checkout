import { metric } from './runtime';

it('emits numeric metrics without request or credential fields', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const env = process.env.SIPLUG_METRICS;
  const role = process.env.SIPLUG_ROLE;
  try {
    process.env.SIPLUG_METRICS = '1';
    process.env.SIPLUG_ROLE = 'api';
    metric({ Requests: 1, RequestMs: 7 });
    const entry = JSON.parse(log.mock.calls[0][0]);
    expect(entry.Service).toBe('checkout');
    expect(entry._aws.CloudWatchMetrics[0].Metrics[1].Unit).toBe('Milliseconds');
    expect(Object.keys(entry).sort()).toEqual(['RequestMs', 'Requests', 'Role', 'Service', '_aws']);
  } finally {
    log.mockRestore();
    if (role === undefined) delete process.env.SIPLUG_ROLE;
    else process.env.SIPLUG_ROLE = role;
    if (env === undefined) delete process.env.SIPLUG_METRICS;
    else process.env.SIPLUG_METRICS = env;
  }
});
