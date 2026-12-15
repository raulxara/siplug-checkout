/** Attribution concerns the first settled charge, never subsequent renewals. */
export type InitialPayment = {
  id: string;
  amountMinor: number;
  currency: string;
  paidAt: string;
  state: 'paid' | 'refunded' | 'cancelled';
  refundedMinor: number;
  environment: 'sandbox' | 'production' | null;
};

export function initialPayment(
  payment: {
    unique_id: string;
    amount: number;
    currency: string;
    paid_at: Date | null;
    status: string;
    metadata?: unknown;
    refunds: { amount: number; status: string; metadata?: unknown }[];
  } | null,
  environment: unknown,
): InitialPayment | null {
  if (
    !payment?.paid_at ||
    ![
      'paid',
      'approved',
      'completed',
      'partially_refunded',
      'refunded',
      'chargeback',
      'canceled',
    ].includes(payment.status)
  )
    return null;
  const succeeded = payment.refunds.filter((r) => r.status === 'succeeded');
  const meta = payment.metadata as {
    paypalRefundedMinor?: number;
    paypalRefundCurrency?: string;
  } | null;
  const providerRefund =
    meta?.paypalRefundCurrency === payment.currency &&
    Number.isSafeInteger(meta.paypalRefundedMinor)
      ? meta.paypalRefundedMinor!
      : 0;
  const refunded = Math.max(
    providerRefund,
    succeeded.reduce((n, r) => n + r.amount, 0),
    ...succeeded.map(
      (r) =>
        Number(
          (r.metadata as { providerRefundedBefore?: number } | null)
            ?.providerRefundedBefore ?? 0,
        ) + r.amount,
    ),
  );
  // A terminal reversal is authoritative even when initiated at the provider.
  const full = ['refunded', 'chargeback', 'canceled'].includes(payment.status);
  return {
    id: payment.unique_id,
    amountMinor: payment.amount,
    currency: payment.currency,
    paidAt: payment.paid_at.toISOString(),
    state:
      payment.status === 'canceled'
        ? 'cancelled'
        : full || refunded > 0
          ? 'refunded'
          : 'paid',
    refundedMinor: full ? payment.amount : Math.min(payment.amount, refunded),
    environment:
      environment === 'sandbox' || environment === 'production'
        ? environment
        : null,
  };
}
