import { NormalizedPaymentWebhookEventDto } from '../../payment-webhook-events/dtos/normalized-payment-webhook-event.dto';

export function isPayPalRefund(
  event: NormalizedPaymentWebhookEventDto,
): boolean {
  return (
    event.provider === 'paypal' &&
    [
      'PAYMENT.SALE.REFUNDED',
      'PAYMENT.CAPTURE.REFUNDED',
      'PAYMENT.CAPTURE.PARTIALLY_REFUNDED',
    ].includes(event.eventType ?? '')
  );
}

/** Only a verified webhook may call this. A refund amount is not the sale total. */
export function paypalRefundTotal(
  event: NormalizedPaymentWebhookEventDto,
  payment: { amount: number; currency: string },
): number {
  const resource = event.rawPayload.resource as Record<string, any> | undefined;
  const total =
    resource?.total_refunded_amount ??
    resource?.seller_payable_breakdown?.total_refunded_amount;
  const value = total?.value ?? total?.total;
  const currency = total?.currency_code ?? total?.currency;
  if (
    !resource?.id ||
    !['completed', 'COMPLETED'].includes(resource.state ?? resource.status) ||
    typeof value !== 'string' ||
    !/^\d+(\.\d{1,2})?$/.test(value) ||
    currency !== payment.currency ||
    event.currency !== payment.currency ||
    !Number.isSafeInteger(event.amount) ||
    event.amount! <= 0
  ) {
    throw new Error('PAYPAL_REFUND_TOTAL_UNCONFIRMED');
  }
  const minor = Math.round(Number(value) * 100);
  if (
    !Number.isSafeInteger(minor) ||
    minor < event.amount! ||
    minor > payment.amount
  ) {
    throw new Error('PAYPAL_REFUND_TOTAL_INVALID');
  }
  return minor;
}
