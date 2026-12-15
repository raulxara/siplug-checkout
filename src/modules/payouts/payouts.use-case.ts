import {
  Injectable,
  ForbiddenException,
  ConflictException,
  ServiceUnavailableException,
  HttpException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { GetAuthContextUseCase } from '../../use-cases/get-auth-context/get-auth-context.use-case';
import { ResolveActorAuthorizationService } from '../security/services/resolve-actor-authorization/resolve-actor-authorization.service';
import { ResolveActorAuthorizationDtoIn } from '../security/services/resolve-actor-authorization/dtos/resolve-actor-authorization.dto-in';
import { EncryptApiCredentialSecretService } from '../../common/services/crypto/encrypt-api-credential-secret/encrypt-api-credential-secret.service';
import { EncryptApiCredentialSecretDtoIn } from '../../common/services/crypto/encrypt-api-credential-secret/dtos/encrypt-api-credential-secret.dto-in';
import { PayoutsRepository } from './payouts.repository';
import { PaypalPayoutService } from './paypal-payout.service';
import { PayoutDto } from './payouts.dto';
@Injectable()
export class PayoutsUseCase {
  constructor(
    private readonly identity: GetAuthContextUseCase,
    private readonly auth: ResolveActorAuthorizationService,
    private readonly repo: PayoutsRepository,
    private readonly gateway: PaypalPayoutService,
    private readonly crypto: EncryptApiCredentialSecretService,
  ) {}
  async exec(token: string, d: PayoutDto, create: boolean) {
    await this.auth.exec(
      new ResolveActorAuthorizationDtoIn({
        token,
        requiredEntity: 'payment_payouts',
        requiredAction: create
          ? 'processPaymentPayout'
          : 'reconcilePaymentPayout',
      }),
    );
    const actor = await this.identity.exec(token);
    if (actor.officeId !== d.officeId) throw new ForbiddenException();
    const credential = await this.repo.credential(
      d.apiCredentialId,
      actor.officeId,
      actor.clientId,
    );
    const cfg = (credential?.config ?? {}) as Record<string, unknown>;
    if (
      !credential ||
      credential.provider?.toLowerCase() !== 'paypal' ||
      (cfg.environment ?? credential.environment) !== 'sandbox' ||
      d.environment !== 'sandbox'
    )
      throw new ConflictException('PAYOUT_SANDBOX_CREDENTIAL_REQUIRED');
    // Explicit enablement is per merchant, not a global production switch.
    if (cfg.payoutsEnabled !== true)
      throw new ConflictException('PAYOUTS_NOT_ENABLED');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          actor.officeId,
          actor.clientId,
          d.apiCredentialId,
          cfg.clientId ?? cfg.client_id,
          d.receiver.toLowerCase(),
          d.currency,
          d.amountMinor,
          d.environment,
        ]),
      )
      .digest('hex');
    const encrypted = this.crypto.exec(
      new EncryptApiCredentialSecretDtoIn({
        apiCredential: { config: { receiver: d.receiver.toLowerCase() } },
        keysToEncrypt: ['receiver'],
        strict: true,
      }),
    );
    const ciphertext = (
      encrypted.apiCredential.config as Record<string, string>
    ).receiver;
    let row = await this.repo.request(
      actor.officeId,
      actor.clientId,
      d,
      fingerprint,
      ciphertext,
      create,
      actor.userCustomerId,
    );
    try {
      if (!row.gateway_batch_id && (await this.repo.claim(row.unique_id))) {
        const batch = await this.gateway.send(credential, d);
        row = await this.repo.confirm(row.unique_id, batch, 'pending', 0);
      }
      if (row.gateway_batch_id && row.state !== 'review_required') {
        const result = await this.gateway.status(
          credential,
          d,
          row.gateway_batch_id,
        );
        row = await this.repo.confirm(
          row.unique_id,
          row.gateway_batch_id,
          result.state,
          result.fee,
        );
      } else row = await this.repo.get(row.unique_id);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // Never leak credentials, receiver or provider response bodies.
      throw new ServiceUnavailableException('PAYOUT_CONFIRMATION_PENDING');
    }
    return {
      requestId: row.unique_id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      environment: row.environment,
      state: row.state === 'created' ? 'pending' : row.state,
      providerBatchId: row.gateway_batch_id ?? '',
      feeMinor: row.fee_minor,
    };
  }
}
