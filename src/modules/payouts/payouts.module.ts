import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infra/database/prisma/prisma.module';
import { GetAuthContextModule } from '../../use-cases/get-auth-context/get-auth-context.module';
import { SecurityModule } from '../security/security.module';
import { RefundHttpService } from '../order-refunds/providers/refund-http.service';
import { DecryptApiCredentialSecretService } from '../../common/services/crypto/decrypt-api-credential-secret/decrypt-api-credential-secret.service';
import { EncryptApiCredentialSecretService } from '../../common/services/crypto/encrypt-api-credential-secret/encrypt-api-credential-secret.service';
import { PayoutsController } from './payouts.controller';
import { PayoutsUseCase } from './payouts.use-case';
import { PayoutsRepository } from './payouts.repository';
import { PaypalPayoutService } from './paypal-payout.service';
@Module({
  imports: [PrismaModule, GetAuthContextModule, SecurityModule],
  controllers: [PayoutsController],
  providers: [
    PayoutsUseCase,
    PayoutsRepository,
    PaypalPayoutService,
    RefundHttpService,
    DecryptApiCredentialSecretService,
    EncryptApiCredentialSecretService,
  ],
})
export class PayoutsModule {}
