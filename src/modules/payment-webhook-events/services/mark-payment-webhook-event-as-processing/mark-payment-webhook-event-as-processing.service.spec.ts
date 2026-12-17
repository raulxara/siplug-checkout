import { WebhookClaimLost } from '../../entities/payment-webhook-events-repository.interface';
import {
  MarkPaymentWebhookEventAsProcessingService,
  WebhookCompleted,
  WebhookProcessingConflict,
} from './mark-payment-webhook-event-as-processing.service';

function attempt(status: string, code?: string) {
  const row = { status, _id: 'one' };
  const error = code ? Object.assign(new Error('database'), { code }) : new WebhookClaimLost();
  const repo = {
    findByUniqueId: jest.fn().mockResolvedValueOnce({ ...row, status: 'received' }).mockResolvedValue(row),
    updateByUniqueId: jest.fn().mockRejectedValue(error),
  };
  const history = { exec: () => ({ hasChanges: true, changesHistory: [] }) };
  const service = new MarkPaymentWebhookEventAsProcessingService(repo as never, history as never);
  return { error, repo, result: service.exec({ _id: 'one', source: 'test' }) };
}

it('reports a competing owner without changing its status', async () => {
  const { repo, result } = attempt('processing');
  await expect(result).rejects.toBeInstanceOf(WebhookProcessingConflict);
  await expect(result).rejects.toMatchObject({ status: 409 });
  expect(repo.updateByUniqueId).toHaveBeenCalledTimes(1);
});

it('recognizes a winner that completed before the claim', async () => {
  const { result } = attempt('processed');
  await expect(result).rejects.toBeInstanceOf(WebhookCompleted);
  await expect(result).rejects.toMatchObject({ row: { _id: 'one', status: 'processed' } });
});

it('does not hide an unrelated database error', async () => {
  const { result, error } = attempt('processing', 'P1001');
  await expect(result).rejects.toBe(error);
});
