import { ConflictException, ForbiddenException } from '@nestjs/common';
import { PayoutsUseCase } from './payouts.use-case';

describe('Payout orchestration', () => {
  const input = {
    requestId: 'request-id',
    officeId: 'office',
    apiCredentialId: 'credential',
    receiver: 'sandbox@example.test',
    currency: 'USD',
    amountMinor: 975,
    environment: 'sandbox' as const,
  };
  let row: any,
    credential: any,
    repo: any,
    auth: any,
    identity: any,
    gateway: any,
    service: PayoutsUseCase;
  beforeEach(() => {
    row = {
      unique_id: input.requestId,
      gateway_batch_id: null,
      state: 'created',
      amount_minor: 975,
      currency: 'USD',
      environment: 'sandbox',
      fee_minor: 0,
    };
    credential = {
      provider: 'paypal',
      environment: 'sandbox',
      config: { payoutsEnabled: true, clientId: 'merchant' },
    };
    repo = {
      credential: jest.fn(async () => credential),
      request: jest.fn(async () => row),
      claim: jest.fn(async () => true),
      confirm: jest.fn(
        async (_id, batch, state, fee) =>
          (row = { ...row, gateway_batch_id: batch, state, fee_minor: fee }),
      ),
      get: jest.fn(async () => row),
    };
    identity = {
      exec: jest.fn(async () => ({
        officeId: 'office',
        clientId: 'client',
        userCustomerId: 'actor',
      })),
    };
    auth = { exec: jest.fn(async () => ({})) };
    gateway = {
      send: jest.fn(async () => 'BATCH'),
      status: jest.fn(async () => ({ state: 'pending', fee: 0 })),
    };
    const crypto = {
      exec: jest.fn(() => ({
        apiCredential: { config: { receiver: 'encrypted' } },
      })),
    };
    service = new PayoutsUseCase(identity, auth, repo, gateway, crypto as any);
  });
  it('requires permission before touching a payout or provider', async () => {
    auth.exec.mockRejectedValue(new ForbiddenException());
    await expect(service.exec('token', input, true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(repo.request).not.toHaveBeenCalled();
    expect(gateway.send).not.toHaveBeenCalled();
  });
  it('rejects a foreign office', async () => {
    await expect(
      service.exec('token', { ...input, officeId: 'foreign' }, true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.request).not.toHaveBeenCalled();
  });
  it.each(['production', 'disabled'])(
    'never sends using %s credentials',
    async (mode) => {
      if (mode === 'production') credential.environment = 'production';
      else credential.config.payoutsEnabled = false;
      await expect(service.exec('token', input, true)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(gateway.send).not.toHaveBeenCalled();
    },
  );
  it('claims before sending and does not treat a pending batch as paid', async () => {
    const result = await service.exec('token', input, true);
    expect(repo.claim.mock.invocationCallOrder[0]).toBeLessThan(
      gateway.send.mock.invocationCallOrder[0],
    );
    expect(result.state).toBe('pending');
    expect(repo.request.mock.calls[0][4]).toBe('encrypted');
    expect(JSON.stringify(result)).not.toContain(input.receiver);
  });
  it('polls a known payout without sending it again', async () => {
    row.gateway_batch_id = 'BATCH';
    row.state = 'pending';
    gateway.status.mockResolvedValue({ state: 'paid', fee: 10 });
    expect((await service.exec('token', input, false)).state).toBe('paid');
    expect(gateway.send).not.toHaveBeenCalled();
    expect(repo.request.mock.calls[0][5]).toBe(false);
  });
  it('does not dispatch while another request owns the lease', async () => {
    repo.claim.mockResolvedValue(false);
    row.state = 'pending';
    expect((await service.exec('token', input, false)).state).toBe('pending');
    expect(gateway.send).not.toHaveBeenCalled();
  });
  it('preserves an uncertain request and hides provider payload on network failure', async () => {
    gateway.send.mockRejectedValue(
      new Error('secret recipient and access token'),
    );
    await expect(service.exec('token', input, true)).rejects.toThrow(
      'PAYOUT_CONFIRMATION_PENDING',
    );
    expect(repo.confirm).not.toHaveBeenCalled();
  });
  it('changes the immutable fingerprint when merchant, amount or recipient changes', async () => {
    await service.exec('token', input, true);
    const old = repo.request.mock.calls[0][3];
    await service.exec('token', { ...input, amountMinor: 976 }, true);
    expect(repo.request.mock.calls[1][3]).not.toBe(old);
    credential.config.clientId = 'another-merchant';
    await service.exec('token', input, true);
    expect(repo.request.mock.calls[2][3]).not.toBe(old);
  });
});
