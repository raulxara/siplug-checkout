import { ConflictException, Inject, Injectable } from '@nestjs/common';

import { BuildChangesHistoryDtoIn } from '../../../../common/services/changes-history/dtos/build-changes-history.dto-in';
import { BuildChangesHistoryService } from '../../../../common/services/changes-history/build-changes-history.service';
import { WebhookClaimLost } from '../../entities/payment-webhook-events-repository.interface';
import type {
  IPaymentWebhookEventsRepository,
  PaymentWebhookEventRow,
} from '../../entities/payment-webhook-events-repository.interface';
import { PAYMENT_WEBHOOK_EVENTS_REPOSITORY } from '../../tokens/payment-webhook-events.tokens';
import { MarkPaymentWebhookEventAsProcessingDtoIn } from './dtos/mark-payment-webhook-event-as-processing.dto-in';
import { MarkPaymentWebhookEventAsProcessingDtoOut } from './dtos/mark-payment-webhook-event-as-processing.dto-out';

export class WebhookProcessingConflict extends ConflictException {
  constructor() {
    super('Webhook processing in progress');
  }
}

export class WebhookCompleted extends Error {
  constructor(readonly row: PaymentWebhookEventRow) {
    super('Event already processed');
  }
}

@Injectable()
export class MarkPaymentWebhookEventAsProcessingService {
  constructor(
    @Inject(PAYMENT_WEBHOOK_EVENTS_REPOSITORY)
    private readonly repository: IPaymentWebhookEventsRepository,

    private readonly buildChangesHistoryService: BuildChangesHistoryService,
  ) {}

  async exec(
    dtoIn: MarkPaymentWebhookEventAsProcessingDtoIn,
  ): Promise<MarkPaymentWebhookEventAsProcessingDtoOut> {
    const current = await this.repository.findByUniqueId(dtoIn._id);

    if (current === null) {
      throw new Error('payment webhook event not found');
    }

    if (current.status === 'processed') {
      throw new WebhookCompleted(current);
    }

    const newData = {
      status: 'processing',
    };

    const historyDtoOut = this.buildChangesHistoryService.exec(
      new BuildChangesHistoryDtoIn({
        currentChangesHistory: current.changesHistory,
        oldData: this.buildOldData(current),
        newData,
        source: dtoIn.source,
      }),
    );

    let updated: PaymentWebhookEventRow;
    try {
      updated = await this.repository.updateByUniqueId(dtoIn._id, {
        changes_history: historyDtoOut.hasChanges
          ? historyDtoOut.changesHistory
          : current.changesHistory,
        status: 'processing',
      });
    } catch (error) {
      if (!(error instanceof WebhookClaimLost)) throw error;
      const winner = await this.repository.findByUniqueId(dtoIn._id);
      if (winner?.status === 'processed') throw new WebhookCompleted(winner);
      // Acknowledge only completed work. An in-flight owner can still fail.
      if (winner?.status === 'processing') throw new WebhookProcessingConflict();
      throw error;
    }

    return new MarkPaymentWebhookEventAsProcessingDtoOut(
      updated as unknown as Record<string, unknown>,
    );
  }

  private buildOldData(row: PaymentWebhookEventRow): Record<string, unknown> {
    return {
      status: row.status,
    };
  }
}
