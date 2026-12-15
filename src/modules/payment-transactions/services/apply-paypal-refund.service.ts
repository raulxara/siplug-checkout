import { Inject, Injectable } from '@nestjs/common';
import { PAYMENT_TRANSACTIONS_REPOSITORY } from '../tokens/payment-transactions.tokens';
import type { IPaymentTransactionsRepository } from '../entities/payment-transactions-repository.interface';
import { NormalizedPaymentWebhookEventDto } from '../../payment-webhook-events/dtos/normalized-payment-webhook-event.dto';

@Injectable()
export class ApplyPayPalRefundService {
  constructor(
    @Inject(PAYMENT_TRANSACTIONS_REPOSITORY)
    private readonly repository: IPaymentTransactionsRepository,
  ) {}
  async exec(
    paymentId: string,
    credentialId: string,
    event: NormalizedPaymentWebhookEventDto,
  ) {
    return this.repository.applyPayPalRefund(paymentId, credentialId, event);
  }
}
