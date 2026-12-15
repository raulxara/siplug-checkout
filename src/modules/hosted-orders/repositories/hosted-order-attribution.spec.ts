import { HostedOrdersRepository } from './hosted-orders.repository';

describe('hosted order attribution', () => {
  function fixture(refunded = false) {
    const first = { unique_id: 'first-charge', amount: 5900, currency: 'BRL', paid_at: new Date('2026-12-03T12:00:00Z'), status: refunded ? 'refunded' : 'paid', refunds: [] };
    const latest = { unique_id: 'renewal-charge', status: 'paid', paid_at: new Date('2027-01-03T12:00:00Z') };
    const db = {
      checkoutSession: { findFirst: jest.fn().mockResolvedValue({ unique_id: 'session', amount: 5900, currency: 'BRL', config: { environment: 'sandbox' } }) },
      subscription: { findFirst: jest.fn().mockResolvedValue({ unique_id: 'subscription', status: 'active' }) },
      subscriptionCycle: { findFirst: jest.fn().mockResolvedValue({ unique_id: 'cycle-2', period_end: new Date('2027-02-03T12:00:00Z') }) },
      subscriptionInvoice: { findFirst: jest.fn().mockImplementation(({ where }) => where.status === 'paid'
        ? { unique_id: 'invoice-2', payment_transaction_id: 'renewal-charge', paid_at: latest.paid_at }
        : { unique_id: 'invoice-1', payment_transaction_id: 'first-charge', paid_at: first.paid_at }) },
      paymentTransaction: { findFirst: jest.fn().mockImplementation(({ where }) => where.unique_id ? first : latest) },
    };
    return { db, repo: new HostedOrdersRepository(db as never) };
  }
  it('attributes only the earliest settled invoice while preserving current subscription status', async () => {
    const { db, repo } = fixture();
    const result = await repo.result('office', 'client', 'order');
    expect(result.renewalId).toBe('cycle-2');
    expect(result.initialPayment).toMatchObject({ id: 'first-charge', state: 'paid', amountMinor: 5900, environment: 'sandbox', paidAt: '2026-12-03T12:00:00.000Z' });
    expect(db.subscriptionInvoice.findFirst).toHaveBeenCalledWith({where: {subscription_id: 'subscription', paid_at: {not: null}}, orderBy: [{paid_at: 'asc'}, {id: 'asc'}]});
    expect(db.paymentTransaction.findFirst).toHaveBeenCalledWith({where: {unique_id: 'first-charge', office_id: 'office', client_id: 'client'}, include: {refunds: true}});
  });
  it('reports a reversed first charge even if a later renewal is paid', async () => {
    const { repo } = fixture(true);
    expect((await repo.result('office', 'client', 'order')).initialPayment).toMatchObject({id: 'first-charge', state: 'refunded', refundedMinor: 5900});
  });
  it('does not invent a settled payment from an active subscription with no paid invoice', async () => {
    const { db, repo } = fixture();
    db.subscriptionInvoice.findFirst.mockResolvedValue(null);
    expect((await repo.result('office', 'client', 'order')).initialPayment).toBeNull();
  });
});
