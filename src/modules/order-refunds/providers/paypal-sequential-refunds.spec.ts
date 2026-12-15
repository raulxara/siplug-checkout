import { PaypalRefundAdapter } from './paypal-refund.adapter';

const time = '2026-12-03T20:25:47Z';
const payment: any = {
  unique_id: 'payment',
  amount: 5000,
  currency: 'BRL',
  external_reference: 'order',
  gateway_transaction_id: 'I-ABC',
  api_credential: { provider: 'paypal' },
  provider_response: {
    latestWebhookPayload: {
      event_type: 'PAYMENT.SALE.REFUNDED',
      resource: { id: 'R123', sale_id: 'S123' },
    },
  },
};
const sale = {
  id: 'S123',
  state: 'partially_refunded',
  billing_agreement_id: 'I-ABC',
  amount: { total: '50.00', currency: 'BRL' },
  update_time: time,
};
const refund = {
  id: 'R123',
  sale_id: 'S123',
  state: 'completed',
  update_time: time,
  amount: { total: '25.00', currency: 'BRL' },
  total_refunded_amount: { value: '25.00', currency: 'BRL' },
};
function setup(patch = {}, salePatch = {}) {
  const h = {
    paypal: jest.fn(async () => ({
      base: 'https://api-m.sandbox.paypal.com',
      headers: {},
    })),
    json: jest
      .fn()
      .mockResolvedValueOnce({ ...sale, ...salePatch })
      .mockResolvedValueOnce({ ...refund, ...patch }),
  };
  return { h, adapter: new PaypalRefundAdapter(h as never) };
}
describe('PayPal sequential subscription refunds', () => {
  it.each([undefined, 'sale:S123'])(
    'verifies the remaining balance after a refund webhook (pinned %s)',
    async (pinned) => {
      const { h, adapter } = setup();
      expect(await adapter.verify(payment, pinned)).toEqual({
        id: 'sale:S123',
        refunded: 2500,
      });
      expect(h.json.mock.calls.map((c) => c[0])).toEqual([
        'https://api-m.sandbox.paypal.com/v1/payments/sale/S123',
        'https://api-m.sandbox.paypal.com/v1/payments/refund/R123',
      ]);
    },
  );
  it.each([
    { sale_id: 'OTHER' },
    { id: 'OTHER' },
    { state: 'pending' },
    { total_refunded_amount: { value: '25.00', currency: 'USD' } },
    { total_refunded_amount: undefined },
    { total_refunded_amount: { value: '51.00', currency: 'BRL' } },
    { total_refunded_amount: { value: '24.00', currency: 'BRL' } },
    { update_time: '2026-12-03T20:24:47Z' },
    { update_time: undefined },
  ])('rejects unconfirmed or mismatched refunded totals %j', async (patch) => {
    const { adapter } = setup(patch);
    await expect(adapter.verify(payment)).rejects.toThrow();
  });
  it('does not trust the amount embedded in a webhook', async () => {
    const { adapter } = setup();
    const p = {
      ...payment,
      provider_response: {
        latestWebhookPayload: {
          ...payment.provider_response.latestWebhookPayload,
          resource: {
            id: 'R123',
            sale_id: 'S123',
            total_refunded_amount: { value: '0.01', currency: 'BRL' },
          },
        },
      },
    };
    expect((await adapter.verify(p)).refunded).toBe(2500);
  });
  it('preserves full-refund detection', async () => {
    const { adapter } = setup({}, { state: 'refunded' });
    expect((await adapter.verify(payment)).refunded).toBe(5000);
  });
  it('rejects a sale belonging to another subscription', async () => {
    const { adapter } = setup({}, { billing_agreement_id: 'I-OTHER' });
    await expect(adapter.verify(payment)).rejects.toThrow(
      'REFUND_PAYMENT_MISMATCH',
    );
  });
});
