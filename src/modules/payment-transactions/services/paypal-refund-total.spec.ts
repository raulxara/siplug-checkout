import { NormalizedPaymentWebhookEventDto } from '../../payment-webhook-events/dtos/normalized-payment-webhook-event.dto';
import { PaymentTransactionsRepository } from '../repositories/payment-transactions.repository';
import { BuildChangesHistoryService } from '../../../common/services/changes-history/build-changes-history.service';
import { initialPayment } from '../../hosted-orders/services/initial-payment';
import { paypalRefundTotal } from './paypal-refund-total';
import { ProcessPaymentWebhookEventUseCase } from '../../../use-cases/process-payment-webhook-event/process-payment-webhook-event.use-case';

function event(total = '25.00', overrides: Record<string, any> = {}) {
  return new NormalizedPaymentWebhookEventDto({
    provider: 'paypal',
    eventId: 'event-' + total,
    eventType: 'PAYMENT.SALE.REFUNDED',
    canonicalStatus: 'refunded',
    amount: 2500,
    currency: 'BRL',
    rawPayload: {
      resource: {
        id: 'refund1',
        sale_id: 'sale1',
        state: 'completed',
        amount: { total: '25.00', currency: 'BRL' },
        total_refunded_amount: { value: total, currency: 'BRL' },
        ...overrides,
      },
    },
  });
}
const payment = { amount: 5000, currency: 'BRL' };
describe('PayPal cumulative refund projection', () => {
  it('distinguishes the current refund from the accumulated total', () => {
    expect(paypalRefundTotal(event(), payment)).toBe(2500);
    expect(paypalRefundTotal(event('50.00'), payment)).toBe(5000);
  });
  it.each([
    { total_refunded_amount: undefined },
    { total_refunded_amount: { value: '25.00', currency: 'USD' } },
    { total_refunded_amount: { value: '25.001', currency: 'BRL' } },
    { total_refunded_amount: { value: 'NaN', currency: 'BRL' } },
    { total_refunded_amount: { value: '-1.00', currency: 'BRL' } },
    { total_refunded_amount: { value: '20.00', currency: 'BRL' } },
    { total_refunded_amount: { value: '51.00', currency: 'BRL' } },
    { state: 'pending' },
    { id: null },
  ])('rejects an unconfirmed or inconsistent refund %#', (overrides) => {
    expect(() =>
      paypalRefundTotal(event('25.00', overrides), payment),
    ).toThrow();
  });
  it('checks payment currency and current refund amount', () => {
    expect(() =>
      paypalRefundTotal(event(), { ...payment, currency: 'USD' }),
    ).toThrow();
    expect(() =>
      paypalRefundTotal(
        new NormalizedPaymentWebhookEventDto({ ...event(), amount: 0 }),
        payment,
      ),
    ).toThrow();
  });
  function setup() {
    let row: any = {
      ...payment,
      unique_id: 'payment1',
      status: 'paid',
      api_credential_id: 'credential1',
      paid_at: new Date(),
      refunded_at: null,
      metadata: {},
      changes_history: [],
      provider_response: {},
      refunds: [],
    };
    const tx = {
      $queryRaw: jest.fn(),
      paymentTransaction: {
        findUnique: jest.fn(async () => row),
        update: jest.fn(async ({ data }) => {
          row = { ...row, ...data };
          return row;
        }),
      },
    };
    const db = { $transaction: jest.fn(async (f) => f(tx)) };
    return {
      repo: new PaymentTransactionsRepository(
        db as any,
        new BuildChangesHistoryService(),
      ),
      tx,
      row: () => row,
    };
  }
  it('projects partial, replay, total and out-of-order callbacks without doubling or regressing', async () => {
    const s = setup();
    await s.repo.applyPayPalRefund('payment1', 'credential1', event());
    expect(s.row().status).toBe('partially_refunded');
    expect(s.row().refunded_at).toBeNull();
    expect(initialPayment(s.row(), 'sandbox')).toMatchObject({
      refundedMinor: 2500,
      state: 'refunded',
    });
    await s.repo.applyPayPalRefund('payment1', 'credential1', event());
    expect(s.tx.paymentTransaction.update).toHaveBeenCalledTimes(1);
    await s.repo.applyPayPalRefund('payment1', 'credential1', event('50.00'));
    expect(initialPayment(s.row(), 'sandbox')).toMatchObject({
      refundedMinor: 5000,
      id: 'payment1',
    });
    await s.repo.applyPayPalRefund('payment1', 'credential1', event());
    expect(s.tx.paymentTransaction.update).toHaveBeenCalledTimes(2);
    expect(s.row().status).toBe('refunded');
    expect(s.row().metadata.paypalRefundedMinor).toBe(5000);
    expect(s.row().changes_history).toHaveLength(2);
    expect(s.tx.$queryRaw).toHaveBeenCalledTimes(4);
  });
  it('does not double-count a local refund also notified by PayPal', async () => {
    const s = setup();
    s.row().refunds = [{ status: 'succeeded', amount: 2500 }];
    await s.repo.applyPayPalRefund('payment1', 'credential1', event());
    expect(initialPayment(s.row(), 'sandbox')?.refundedMinor).toBe(2500);
  });
  it('rejects another credential without changing payment', async () => {
    const s = setup();
    await expect(
      s.repo.applyPayPalRefund('payment1', 'another', event()),
    ).rejects.toThrow();
    expect(s.tx.paymentTransaction.update).not.toHaveBeenCalled();
  });
  it('does not downgrade a confirmed full refund or chargeback', async () => {
    for (const status of ['refunded', 'chargeback']) {
      const s = setup();
      s.row().status = status;
      await s.repo.applyPayPalRefund('payment1', 'credential1', event());
      expect(s.row().status).toBe(status);
      expect(initialPayment(s.row(), 'sandbox')?.refundedMinor).toBe(5000);
    }
  });
  it('ignores delayed settlement after a refund', () => {
    const processor = Object.create(
      ProcessPaymentWebhookEventUseCase.prototype,
    ) as any;
    for (const status of ['partially_refunded', 'refunded', 'chargeback']) {
      for (const canonicalStatus of [
        'paid',
        'invoice_paid',
        'pending',
        'authorized',
      ]) {
        expect(
          processor.resolveTransactionStatusUpdate({
            paymentTransaction: { status },
            event: { canonicalStatus },
          }),
        ).toBeNull();
      }
    }
  });
});
