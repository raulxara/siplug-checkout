import {
  verifyPayout,
  minor,
  PaypalPayoutService,
} from './paypal-payout.service';
const request = {
  requestId: 'request',
  officeId: 'office',
  apiCredentialId: 'credential',
  receiver: 'sandbox@example.test',
  currency: 'BRL',
  amountMinor: 5000,
  environment: 'sandbox' as const,
};
const body = (state = 'SUCCESS') => ({
  batch_header: {
    payout_batch_id: 'BATCH',
    sender_batch_header: { sender_batch_id: 'request' },
  },
  items: [
    {
      transaction_status: state,
      payout_item: {
        sender_item_id: 'request',
        recipient_type: 'EMAIL',
        receiver: request.receiver,
        amount: { currency: 'BRL', value: '50.00' },
      },
      payout_item_fee: { currency: 'BRL', value: '1.25' },
    },
  ],
});
describe('PayPal payout confirmation', () => {
  it('requires item SUCCESS, not only batch SUCCESS', () => {
    expect(verifyPayout(body('PENDING'), request, 'BATCH')).toEqual({
      state: 'pending',
      fee: 125,
    });
    expect(verifyPayout(body(), request, 'BATCH').state).toBe('paid');
  });
  it.each(['sender_item_id', 'receiver', 'recipient_type'])(
    'rejects changed %s',
    (key) => {
      const b = body();
      (b.items[0].payout_item as any)[key] = 'other';
      expect(() => verifyPayout(b, request, 'BATCH')).toThrow();
    },
  );
  it('requires original batch and exact currency and amount', () => {
    expect(() => verifyPayout(body(), request, 'OTHER')).toThrow();
    for (const change of [{ currency: 'USD' }, { amountMinor: 5001 }])
      expect(() =>
        verifyPayout(body(), { ...request, ...change }, 'BATCH'),
      ).toThrow();
  });
  it('does not treat missing fees as zero for a success', () => {
    const b = body();
    delete (b.items[0] as any).payout_item_fee;
    expect(() => verifyPayout(b, request, 'BATCH')).toThrow();
  });
  it('recognizes returned/unclaimed and refuses to infer blocked payouts', () => {
    expect(verifyPayout(body('RETURNED'), request, 'BATCH').state).toBe(
      'returned',
    );
    expect(verifyPayout(body('UNCLAIMED'), request, 'BATCH').state).toBe(
      'unclaimed',
    );
    expect(verifyPayout(body('BLOCKED'), request, 'BATCH').state).toBe(
      'review_required',
    );
  });
  it.each(['1.001', '-1.00', 'NaN', '1e2', '01.00'])(
    'rejects non-exact minor units %s',
    (value) => expect(() => minor(value)).toThrow(),
  );
  it('never sends production payouts', async () => {
    const service = new PaypalPayoutService({
      environment: () => 'production',
    } as any);
    await expect(service.send({} as any, request)).rejects.toThrow(
      'PAYOUT_SANDBOX_ONLY',
    );
  });
});
