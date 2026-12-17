import { Inject, Injectable } from '@nestjs/common';

import { PaymentWebhookEventEntity } from '../../entities/payment-webhook-event.entity';
import type { IPaymentWebhookEventsRepository, PaymentWebhookEventRow } from '../../entities/payment-webhook-events-repository.interface';
import { PAYMENT_WEBHOOK_EVENTS_REPOSITORY } from '../../tokens/payment-webhook-events.tokens';
import { RegisterPaymentWebhookEventDtoIn } from './dtos/register-payment-webhook-event.dto-in';
import { RegisterPaymentWebhookEventDtoOut } from './dtos/register-payment-webhook-event.dto-out';

@Injectable()
export class RegisterPaymentWebhookEventService {
  constructor(
    @Inject(PAYMENT_WEBHOOK_EVENTS_REPOSITORY)
    private readonly repository: IPaymentWebhookEventsRepository,
  ) {}

  async exec(
    dtoIn: RegisterPaymentWebhookEventDtoIn,
  ): Promise<RegisterPaymentWebhookEventDtoOut> {
    const key = { provider: dtoIn.provider, eventId: dtoIn.eventId };
    const current = await this.repository.findByProviderAndEventId(key);
    if (current !== null) return this.replay(current, dtoIn);

    const entity = new PaymentWebhookEventEntity(this.repository, {
      provider: dtoIn.provider,
      eventId: dtoIn.eventId,
      eventType: dtoIn.eventType,
      eventAction: dtoIn.eventAction,
      canonicalStatus: dtoIn.canonicalStatus,

      gatewayTransactionId: dtoIn.gatewayTransactionId,
      gatewayPaymentIntentId: dtoIn.gatewayPaymentIntentId,
      gatewayChargeId: dtoIn.gatewayChargeId,
      gatewaySubscriptionId: dtoIn.gatewaySubscriptionId,
      gatewayInvoiceId: dtoIn.gatewayInvoiceId,

      paymentTransactionId: dtoIn.paymentTransactionId,
      checkoutSessionId: dtoIn.checkoutSessionId,
      subscriptionId: dtoIn.subscriptionId,
      subscriptionInvoiceId: dtoIn.subscriptionInvoiceId,
      externalReference: dtoIn.externalReference,

      amount: dtoIn.amount,
      currency: dtoIn.currency,

      // Never persist replayable signatures, cookies or authorization headers.
      headers: Object.fromEntries(Object.entries(dtoIn.headers ?? {}).filter(
        ([name]) => ['content-type', 'x-request-id', 'paypal-transmission-id', 'paypal-transmission-time'].includes(name.toLowerCase()),
      )),
      payload: dtoIn.payload,
      normalizedPayload: dtoIn.normalizedPayload,
      processingResult: null,

      errorMessage: null,

      receivedAt: new Date().toISOString(),
      processedAt: null,

      metadata: dtoIn.metadata,
      config: dtoIn.config,
      changesHistory: [
        {
          action: 'created',
          source: 'RegisterPaymentWebhookEventService',
          createdAt: new Date().toISOString(),
        },
      ],

      status: 'received',
    });

    try {
      const created = await entity.create();
      return new RegisterPaymentWebhookEventDtoOut(
        created as unknown as Record<string, unknown>,
        false,
      );
    } catch (error) {
      // Another request may have committed after our initial read.
      if ((error as { code?: string } | null)?.code !== 'P2002') throw error;
      const winner = await this.repository.findByProviderAndEventId(key);
      if (!winner) throw error;
      return this.replay(winner, dtoIn);
    }
  }

  private replay(
    current: PaymentWebhookEventRow,
    dtoIn: RegisterPaymentWebhookEventDtoIn,
  ): RegisterPaymentWebhookEventDtoOut {
    if (current.metadata?.apiCredentialId !== dtoIn.metadata?.apiCredentialId) {
      throw new Error('Webhook credential mismatch');
    }
    return new RegisterPaymentWebhookEventDtoOut(
      current as unknown as Record<string, unknown>,
      true,
    );
  }
}
