import { initialPayment } from './initial-payment';

describe('initial payment attribution', () => {
  const payment = { unique_id: 'charge-1', amount: 5900, currency: 'BRL', paid_at: new Date('2026-12-03T12:00:00Z'), status: 'paid', refunds: [] };
  it('requires a settled payment and preserves sandbox provenance', () => {
    expect(initialPayment({ ...payment, paid_at: null }, 'sandbox')).toBeNull();
    expect(initialPayment(payment, 'sandbox')).toMatchObject({ state: 'paid', refundedMinor: 0, environment: 'sandbox' });
    expect(initialPayment(payment, undefined)?.environment).toBeNull();
  });
  it('counts only confirmed cumulative refunds, including earlier provider refunds', () => {
    expect(initialPayment({ ...payment, refunds: [
      { amount: 1000, status: 'succeeded' },
      { amount: 500, status: 'succeeded', metadata: { providerRefundedBefore: 2000 } },
      { amount: 3000, status: 'pending' },
    ] }, 'sandbox')).toMatchObject({ state: 'refunded', refundedMinor: 2500 });
  });
  it('reports full refunds and chargebacks without inventing a new payment', () => {
    for (const status of ['refunded', 'chargeback']) {
      expect(initialPayment({ ...payment, status }, 'sandbox')).toMatchObject({ id: 'charge-1', state: 'refunded', refundedMinor: 5900 });
    }
  });
});
