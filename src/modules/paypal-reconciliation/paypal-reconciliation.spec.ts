import {
  PaypalReconciliationProvider,
  PaypalReconciliationRepository,
  PaypalReconciliationUseCase,
} from './paypal-reconciliation';

const capture = (status = 'COMPLETED') => ({
  id: 'CAPTURE1',
  status,
  custom_id: 'reference',
  update_time: '2026-12-04T12:00:00Z',
  amount: { value: '5.00', currency_code: 'BRL' },
  seller_receivable_breakdown: {
    gross_amount: { value: '5.00', currency_code: 'BRL' },
    paypal_fee: { value: '0.25', currency_code: 'BRL' },
    net_amount: { value: '4.75', currency_code: 'BRL' },
  },
});
const payment = {
  unique_id: 'transaction',
  external_reference: 'reference',
  gateway_transaction_id: 'ORDER1',
  currency: 'BRL',
  provider_response: {},
  refunds: [],
};
const dto = {
  officeId: 'office',
  apiCredentialId: 'credential',
  referenceId: 'reference',
  kind: 'payment',
  environment: 'sandbox',
} as const;
function fixture() {
  const http = {
    paypal: jest
      .fn()
      .mockResolvedValue({
        base: 'https://api-m.sandbox.paypal.com',
        headers: {},
      }),
    json: jest.fn().mockImplementation(async (url: string, method: string) => {
      expect(method).toBe('GET');
      if (url.includes('/checkout/orders/'))
        return {
          id: 'ORDER1',
          status: 'COMPLETED',
          purchase_units: [{ payments: { captures: [{ id: 'CAPTURE1' }] } }],
        };
      return capture();
    }),
  };
  const crypto = {
    exec: jest
      .fn()
      .mockReturnValue({
        apiCredential: { config: { receiver: 'receiver@example.test' } },
      }),
  };
  const provider = new PaypalReconciliationProvider(http as any, crypto as any);
  const auth = { exec: jest.fn().mockResolvedValue({}) },
    identity = {
      exec: jest
        .fn()
        .mockResolvedValue({ officeId: 'office', clientId: 'client' }),
    };
  const repo = {
    credential: jest
      .fn()
      .mockResolvedValue({
        provider: 'paypal',
        config: { environment: 'sandbox' },
      }),
    payments: jest.fn().mockResolvedValue([payment]),
    payout: jest.fn().mockResolvedValue(null),
  };
  return {
    http,
    crypto,
    provider,
    auth,
    identity,
    repo,
    uc: new PaypalReconciliationUseCase(
      auth as any,
      identity as any,
      repo as any,
      provider,
    ),
  };
}
it('reads captures, fees and net without dispatching or updating anything', async () => {
  const f = fixture();
  const r = await f.uc.exec('token', dto);
  expect(r.complete).toBe(true);
  expect(r.records[0]).toMatchObject({
    verified: true,
    grossMinor: '500',
    feeMinor: '25',
    netMinor: '475',
    refundedMinor: '0',
  });
  expect(f.repo.payments).toHaveBeenCalledWith(dto, 'client');
  expect(f.auth.exec.mock.calls[0][0]).toMatchObject({
    requiredEntity: 'payment_transactions',
    requiredAction: 'getPaymentTransactionByUniqueId',
  });
});
it('never calls a provider before office authorization', async () => {
  const f = fixture();
  await expect(
    f.uc.exec('token', { ...dto, officeId: 'other' }),
  ).rejects.toThrow();
  expect(f.repo.credential).not.toHaveBeenCalled();
  expect(f.http.json).not.toHaveBeenCalled();
});
it('rejects production credentials', async () => {
  const f = fixture();
  f.repo.credential.mockResolvedValue({
    provider: 'paypal',
    config: { environment: 'production' },
  });
  await expect(f.uc.exec('token', dto)).rejects.toThrow(
    'RECONCILIATION_SANDBOX_ONLY',
  );
  expect(f.http.json).not.toHaveBeenCalled();
});
it('does not treat missing fees or provider errors as zero', async () => {
  const f = fixture();
  f.http.json.mockResolvedValue({
    ...capture(),
    seller_receivable_breakdown: {},
  });
  const r = await f.uc.exec('token', dto);
  expect(r.complete).toBe(false);
  expect(r.records[0]).toEqual({
    checkoutId: 'transaction',
    checkoutState: undefined,
    verified: false,
    error: 'PROVIDER_CONFIRMATION_UNAVAILABLE',
  });
});
it('reports an incomplete partial refund until its cumulative value is verified', async () => {
  const f = fixture();
  f.http.json.mockImplementation(async (url: string) =>
    url.includes('/orders/')
      ? {
          id: 'ORDER1',
          purchase_units: [{ payments: { captures: [{ id: 'CAPTURE1' }] } }],
        }
      : capture('PARTIALLY_REFUNDED'),
  );
  const r = await f.uc.exec('token', dto);
  expect(r.complete).toBe(false);
  expect(r.records[0].refundedMinor).toBeNull();
});
it('verifies full and partial refund from provider evidence', async () => {
  const f = fixture();
  const p = { ...payment, refunds: [{ gateway_refund_id: 'REFUND1' }] };
  f.http.json.mockImplementation(async (url: string) => {
    if (url.includes('/orders/'))
      return {
        id: 'ORDER1',
        purchase_units: [{ payments: { captures: [{ id: 'CAPTURE1' }] } }],
      };
    if (url.includes('/refunds/'))
      return {
        id: 'REFUND1',
        status: 'COMPLETED',
        update_time: '2026-12-04T12:00:00Z',
        links: [
          {
            rel: 'up',
            href: 'https://api-m.sandbox.paypal.com/v2/payments/captures/CAPTURE1',
          },
        ],
        seller_payable_breakdown: {
          total_refunded_amount: { value: '2.50', currency_code: 'BRL' },
        },
      };
    return capture('PARTIALLY_REFUNDED');
  });
  expect(await f.provider.payment(p, {})).toMatchObject({
    refundedMinor: '250',
  });
  f.http.json.mockImplementation(async (url: string) =>
    url.includes('/orders/')
      ? {
          id: 'ORDER1',
          purchase_units: [{ payments: { captures: [{ id: 'CAPTURE1' }] } }],
        }
      : capture('REFUNDED'),
  );
  expect(await f.provider.payment(p, {})).toMatchObject({
    refundedMinor: '500',
  });
});
it('never dispatches a payout with no batch', async () => {
  const f = fixture();
  expect(
    await f.provider.payout({ gateway_batch_id: null, currency: 'BRL' }, {}),
  ).toMatchObject({ state: 'not_dispatched' });
  expect(f.http.paypal).not.toHaveBeenCalled();
  expect(f.crypto.exec).not.toHaveBeenCalled();
});
it('verifies payout identity, amount, fees and returns', async () => {
  const f = fixture();
  const p = {
    unique_id: 'reference',
    gateway_batch_id: 'BATCH1',
    currency: 'BRL',
    amount_minor: 291,
    receiver_ciphertext: 'encrypted',
  };
  const body = {
    batch_header: {
      payout_batch_id: 'BATCH1',
      sender_batch_header: { sender_batch_id: 'reference' },
    },
    items: [
      {
        transaction_status: 'SUCCESS',
        payout_item_fee: { value: '0.10', currency: 'BRL' },
        payout_item: {
          sender_item_id: 'reference',
          recipient_type: 'EMAIL',
          receiver: 'receiver@example.test',
          amount: { value: '2.91', currency: 'BRL' },
        },
      },
    ],
  };
  f.http.json.mockResolvedValue(body);
  expect(await f.provider.payout(p, {})).toMatchObject({
    state: 'paid',
    grossMinor: '291',
    feeMinor: '10',
    netMinor: '291',
    refundedMinor: '0',
  });
  body.items[0].transaction_status = 'RETURNED';
  expect(await f.provider.payout(p, {})).toMatchObject({
    state: 'returned',
    refundedMinor: '291',
  });
  body.items[0].payout_item.receiver = 'wrong@example.test';
  await expect(f.provider.payout(p, {})).rejects.toThrow();
});
it('queries only references in the credential, client and office scope', async () => {
  const db = {
    paymentTransaction: { findMany: jest.fn() },
    paymentPayout: { findFirst: jest.fn() },
  };
  const r = new PaypalReconciliationRepository(db as any);
  r.payments(dto, 'client');
  r.payout({ ...dto, kind: 'payout' }, 'client');
  expect(db.paymentTransaction.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        office_id: 'office',
        client_id: 'client',
        api_credential_id: 'credential',
        external_reference: 'reference',
      },
      take: 21,
    }),
  );
  expect(db.paymentPayout.findFirst).toHaveBeenCalledWith({
    where: {
      unique_id: 'reference',
      office_id: 'office',
      client_id: 'client',
      api_credential_id: 'credential',
      environment: 'sandbox',
    },
  });
});
