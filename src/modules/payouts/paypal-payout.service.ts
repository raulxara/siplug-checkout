import {
  Injectable,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiCredential } from '@prisma/client';
import { RefundHttpService } from '../order-refunds/providers/refund-http.service';
import { PayoutDto } from './payouts.dto';
export function minor(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,8})\.[0-9]{2}$/.test(value)
  )
    throw new ConflictException('PAYOUT_AMOUNT_INVALID');
  return Number(value.replace('.', ''));
}
export function verifyPayout(body: any, d: PayoutDto, batch: string) {
  const header = body?.batch_header;
  const items = body?.items;
  if (
    header?.payout_batch_id !== batch ||
    header?.sender_batch_header?.sender_batch_id !== d.requestId ||
    !Array.isArray(items) ||
    items.length !== 1
  )
    throw new ConflictException('PAYOUT_CONFIRMATION_MISMATCH');
  const i = items[0],
    item = i.payout_item;
  if (
    item?.sender_item_id !== d.requestId ||
    item?.recipient_type !== 'EMAIL' ||
    item?.receiver?.toLowerCase() !== d.receiver.toLowerCase() ||
    item?.amount?.currency !== d.currency ||
    minor(item?.amount?.value) !== d.amountMinor
  )
    throw new ConflictException('PAYOUT_CONFIRMATION_MISMATCH');
  const states: Record<string, string> = {
    SUCCESS: 'paid',
    PENDING: 'pending',
    PROCESSING: 'pending',
    UNCLAIMED: 'unclaimed',
    FAILED: 'failed',
    DENIED: 'failed',
    RETURNED: 'returned',
    REFUNDED: 'returned',
  };
  const state = states[i.transaction_status] ?? 'review_required';
  const fees = i.payout_item_fee;
  if (fees && fees.currency !== d.currency)
    throw new ConflictException('PAYOUT_FEE_CURRENCY_MISMATCH');
  // A missing fee on a successful payout is not proof that the fee is zero.
  if (state === 'paid' && !fees)
    throw new ConflictException('PAYOUT_FEE_UNCONFIRMED');
  return { state, fee: fees ? minor(fees.value) : 0 };
}
@Injectable()
export class PaypalPayoutService {
  constructor(private readonly http: RefundHttpService) {}
  async send(c: ApiCredential, d: PayoutDto): Promise<string> {
    if (this.http.environment(c) !== 'sandbox')
      throw new ConflictException('PAYOUT_SANDBOX_ONLY');
    const { base, headers } = await this.http.paypal(c);
    const response = await fetch(base + '/v1/payments/payouts', {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        sender_batch_header: {
          sender_batch_id: d.requestId,
          email_subject: 'SharePlug sandbox withdrawal',
        },
        items: [
          {
            recipient_type: 'EMAIL',
            receiver: d.receiver.toLowerCase(),
            sender_item_id: d.requestId,
            amount: {
              currency: d.currency,
              value: (d.amountMinor / 100).toFixed(2),
            },
          },
        ],
      }),
    });
    const body = (await response.json().catch(() => null)) as any;
    if (
      response.ok &&
      typeof body?.batch_header?.payout_batch_id === 'string' &&
      /^[A-Z0-9]+$/i.test(body.batch_header.payout_batch_id)
    )
      return body.batch_header.payout_batch_id;
    if (
      body?.name === 'DUPLICATE_BATCH_ID' ||
      body?.details?.some((x: any) => x.issue === 'DUPLICATE_BATCH_ID')
    ) {
      const links = [
        ...(Array.isArray(body.links) ? body.links : []),
        ...(Array.isArray(body.details)
          ? body.details.flatMap((x: any) =>
              Array.isArray(x.links) ? x.links : [],
            )
          : []),
      ];
      for (const link of links) {
        try {
          const url = new URL(link.href);
          const match = url.pathname.match(
            /^\/v1\/payments\/payouts\/([A-Z0-9]+)$/i,
          );
          if (url.origin === base && match) return match[1];
        } catch {
          /* Untrusted provider links are never fetched. */
        }
      }
    }
    // Even a validation error is not used to release a previously uncertain payout.
    throw new ServiceUnavailableException('PAYOUT_CONFIRMATION_PENDING');
  }
  async status(c: ApiCredential, d: PayoutDto, batch: string) {
    if (this.http.environment(c) !== 'sandbox' || !/^[A-Z0-9]+$/i.test(batch))
      throw new ConflictException('PAYOUT_CONTEXT_INVALID');
    const { base, headers } = await this.http.paypal(c);
    const result = await this.http.json(
      base +
        '/v1/payments/payouts/' +
        batch +
        '?page=1&page_size=10&total_required=true',
      'GET',
      headers,
    );
    return verifyPayout(result, d, batch);
  }
}
