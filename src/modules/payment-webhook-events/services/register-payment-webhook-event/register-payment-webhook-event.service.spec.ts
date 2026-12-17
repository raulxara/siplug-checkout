import { RegisterPaymentWebhookEventService } from './register-payment-webhook-event.service';
import type { RegisterPaymentWebhookEventDtoIn } from './dtos/register-payment-webhook-event.dto-in';

const input = {
  provider: 'paypal', eventId: 'same', metadata: { apiCredentialId: 'owner' },
} as RegisterPaymentWebhookEventDtoIn;

function collision(code: string, winner: unknown) {
  const error = Object.assign(new Error('database'), { code });
  const repository = {
    findByProviderAndEventId: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(winner),
    create: jest.fn().mockRejectedValue(error),
  };
  const service = new RegisterPaymentWebhookEventService(repository as never);
  return { repository, error, result: service.exec(input) };
}

it('recognizes the committed delivery without another write', async () => {
  const winner = { ...input, _id: 'winner', status: 'processing' };
  const { repository, result } = collision('P2002', winner);
  await expect(result).resolves.toMatchObject({ paymentWebhookEvent: winner, wasAlreadyRegistered: true });
  expect(repository.findByProviderAndEventId).toHaveBeenNthCalledWith(2, { provider: 'paypal', eventId: 'same' });
  expect(repository.create).toHaveBeenCalledTimes(1);
});

it('checks credentials on a contested insert', async () => {
  await expect(collision('P2002', { metadata: { apiCredentialId: 'other' } }).result)
    .rejects.toThrow('Webhook credential mismatch');
});

it.each(['P2002', 'P1001'])('preserves %s without a matching event', async code => {
  const { error, result } = collision(code, null);
  await expect(result).rejects.toBe(error);
});
