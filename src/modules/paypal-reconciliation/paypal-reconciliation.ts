import {
  Body,
  Controller,
  Headers,
  Injectable,
  Module,
  Post,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { IsIn, IsUUID } from 'class-validator';
import { PrismaService } from '../../infra/database/prisma/prisma.service';
import { PrismaModule } from '../../infra/database/prisma/prisma.module';
import { GetAuthContextModule } from '../../use-cases/get-auth-context/get-auth-context.module';
import { GetAuthContextUseCase } from '../../use-cases/get-auth-context/get-auth-context.use-case';
import { SecurityModule } from '../security/security.module';
import { ResolveActorAuthorizationService } from '../security/services/resolve-actor-authorization/resolve-actor-authorization.service';
import { ResolveActorAuthorizationDtoIn } from '../security/services/resolve-actor-authorization/dtos/resolve-actor-authorization.dto-in';
import { RefundHttpService } from '../order-refunds/providers/refund-http.service';
import { DecryptApiCredentialSecretService } from '../../common/services/crypto/decrypt-api-credential-secret/decrypt-api-credential-secret.service';
import { DecryptApiCredentialSecretDtoIn } from '../../common/services/crypto/decrypt-api-credential-secret/dtos/decrypt-api-credential-secret.dto-in';
import { verifyPayout, minor } from '../payouts/paypal-payout.service';
import { object, safeId } from '../order-refunds/providers/refund-contract';

export class ReconciliationDto {
  @IsUUID() officeId!: string;
  @IsUUID() apiCredentialId!: string;
  @IsUUID() referenceId!: string;
  @IsIn(['payment', 'payout']) kind!: 'payment' | 'payout';
  @IsIn(['sandbox']) environment!: 'sandbox';
}
@Injectable()
export class PaypalReconciliationRepository {
  constructor(private readonly db: PrismaService) {}
  credential(id: string, office: string, client: string) {
    return this.db.apiCredential.findFirst({
      where: {
        unique_id: id,
        office_id: office,
        OR: [{ client_id: client }, { client_id: null }],
        status: 'active',
      },
    });
  }
  payments(d: ReconciliationDto, client: string) {
    return this.db.paymentTransaction.findMany({
      where: {
        office_id: d.officeId,
        client_id: client,
        api_credential_id: d.apiCredentialId,
        external_reference: d.referenceId,
      },
      orderBy: { id: 'asc' },
      take: 21,
      select: {
        unique_id: true, status: true, currency: true, external_reference: true,
        gateway_transaction_id: true, provider_response: true,
        refunds: { select: { gateway_refund_id: true } },
      },
    });
  }
  payout(d: ReconciliationDto, client: string) {
    return this.db.paymentPayout.findFirst({
      where: {
        unique_id: d.referenceId,
        office_id: d.officeId,
        client_id: client,
        api_credential_id: d.apiCredentialId,
        environment: 'sandbox',
      },
    });
  }
}
// Audit-only adapter. OAuth is the only POST sent to PayPal; no payment,
// capture, refund, payout dispatch, local state update or ledger write occurs.
@Injectable()
export class PaypalReconciliationProvider {
  constructor(
    private readonly http: RefundHttpService,
    private readonly crypto: DecryptApiCredentialSecretService,
  ) {}
  async payment(p: any, c: any) {
    const { base, headers } = await this.http.paypal(c);
    const latest = object(object(p.provider_response).latestWebhookPayload);
    let kind = 'capture',
      id: string | undefined;
    if (latest.event_type === 'PAYMENT.SALE.COMPLETED') {
      kind = 'sale';
      id = latest.resource?.id;
    }
    if (latest.event_type === 'PAYMENT.SALE.REFUNDED') {
      kind = 'sale';
      id = latest.resource?.sale_id;
    }
    if (latest.event_type === 'PAYMENT.CAPTURE.COMPLETED')
      id = latest.resource?.id;
    if (!id) {
      const order = await this.http.json(
        base +
          '/v2/checkout/orders/' +
          safeId(p.gateway_transaction_id, /^[a-zA-Z0-9]+$/),
        'GET',
        headers,
      );
      if (order.id !== p.gateway_transaction_id)
        throw new Error('IDENTITY_MISMATCH');
      const captures = (order.purchase_units ?? []).flatMap(
        (u: any) => u.payments?.captures ?? [],
      );
      if (
        captures.length === 0 &&
        [
          'CREATED',
          'SAVED',
          'APPROVED',
          'PAYER_ACTION_REQUIRED',
          'VOIDED',
        ].includes(order.status)
      )
        return {
          providerId: order.id,
          state: order.status === 'VOIDED' ? 'canceled' : 'pending',
          grossMinor: '0',
          feeMinor: '0',
          netMinor: '0',
          refundedMinor: '0',
          currency: p.currency,
        };
      if (captures.length !== 1) throw new Error('CAPTURE_AMBIGUOUS');
      id = captures[0].id;
    }
    id = safeId(id, /^[a-zA-Z0-9]+$/);
    const body = await this.http.json(
      base +
        (kind === 'sale' ? '/v1/payments/sale/' : '/v2/payments/captures/') +
        id,
      'GET',
      headers,
    );
    if (
      body.id !== id ||
      (kind === 'sale' &&
        body.billing_agreement_id !== p.gateway_transaction_id)
    )
      throw new Error('IDENTITY_MISMATCH');
    const reference = body.custom ?? body.custom_id;
    if (reference && ![p.unique_id, p.external_reference].includes(reference))
      throw new Error('IDENTITY_MISMATCH');
    const currency =
      kind === 'sale' ? body.amount?.currency : body.amount?.currency_code;
    const gross = minor(
      kind === 'sale' ? body.amount?.total : body.amount?.value,
    );
    const status = String(body.status ?? body.state).toUpperCase();
    if (!['COMPLETED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(status))
      throw new Error('PAYMENT_NOT_SETTLED');
    const breakdown = body.seller_receivable_breakdown;
    const fee = kind === 'sale' ? body.transaction_fee : breakdown?.paypal_fee;
    if ((fee?.currency_code ?? fee?.currency) !== currency)
      throw new Error('FEE_UNCONFIRMED');
    const feeMinor = minor(fee.value);
    let net = gross - feeMinor;
    if (kind === 'capture') {
      if (
        breakdown?.gross_amount?.currency_code !== currency ||
        minor(breakdown.gross_amount.value) !== gross ||
        breakdown?.net_amount?.currency_code !== currency
      )
        throw new Error('BREAKDOWN_UNCONFIRMED');
      net = minor(breakdown.net_amount.value);
      if (net + feeMinor !== gross) throw new Error('BREAKDOWN_MISMATCH');
    }
    let refunded: number | null =
      status === 'REFUNDED' ? gross : status === 'COMPLETED' ? 0 : null;
    // Partial refunds require a provider-confirmed cumulative amount with the
    // same update timestamp as the parent. A cached local total is not evidence.
    if (refunded === null) {
      const ids = [
        ...new Set(
          [
            latest.event_type?.endsWith('.REFUNDED')
              ? latest.resource?.id
              : null,
            ...p.refunds.map((r: any) => r.gateway_refund_id),
          ].filter(Boolean),
        ),
      ];
      for (const rid of ids.slice(-20)) {
        const r = await this.http.json(
          base +
            (kind === 'sale'
              ? '/v1/payments/refund/'
              : '/v2/payments/refunds/') +
            safeId(rid, /^[a-zA-Z0-9]+$/),
          'GET',
          headers,
        );
        const total =
          kind === 'sale'
            ? r.total_refunded_amount
            : r.seller_payable_breakdown?.total_refunded_amount;
        const parent =
          kind === 'sale'
            ? r.sale_id === id
            : (r.links ?? []).some(
                (l: any) =>
                  l.rel === 'up' &&
                  new URL(l.href).pathname === '/v2/payments/captures/' + id,
              );
        if (
          parent &&
          r.id === rid &&
          String(r.status ?? r.state).toUpperCase() === 'COMPLETED' &&
          (total?.currency_code ?? total?.currency) === currency &&
          Number.isFinite(Date.parse(r.update_time)) &&
          Date.parse(r.update_time) === Date.parse(body.update_time)
        )
          refunded = minor(total.value);
      }
    }
    if (net < 0) throw new Error('BREAKDOWN_MISMATCH');
    if (refunded !== null && (refunded < 0 || refunded > gross))
      throw new Error('REFUND_MISMATCH');
    return {
      providerId: id,
      state: refunded === 0 ? 'paid' : 'refunded',
      currency,
      grossMinor: String(gross),
      feeMinor: String(feeMinor),
      netMinor: String(net),
      refundedMinor: refunded === null ? null : String(refunded),
      refundConfirmed: refunded !== null,
    };
  }
  async payout(p: any, c: any) {
    if (!p.gateway_batch_id)
      return {
        state: 'not_dispatched',
        providerId: null,
        currency: p.currency,
        grossMinor: '0',
        feeMinor: null,
        netMinor: '0',
        refundedMinor: '0',
      };
    const decrypted = this.crypto.exec(
      new DecryptApiCredentialSecretDtoIn({
        apiCredential: { config: { receiver: p.receiver_ciphertext } },
        keysToDecrypt: ['receiver'],
        strict: true,
      }),
    );
    const receiver = object(decrypted.apiCredential.config).receiver;
    const { base, headers } = await this.http.paypal(c);
    const body = await this.http.json(
      base +
        '/v1/payments/payouts/' +
        safeId(p.gateway_batch_id, /^[a-zA-Z0-9]+$/) +
        '?page=1&page_size=10&total_required=true',
      'GET',
      headers,
    );
    const result = verifyPayout(
      body,
      {
        requestId: p.unique_id,
        officeId: p.office_id,
        apiCredentialId: p.api_credential_id,
        receiver,
        currency: p.currency,
        amountMinor: p.amount_minor,
        environment: 'sandbox',
      },
      p.gateway_batch_id,
    );
    return {
      providerId: p.gateway_batch_id,
      state: result.state,
      currency: p.currency,
      grossMinor: String(p.amount_minor),
      feeMinor: body.items[0].payout_item_fee ? String(result.fee) : null,
      netMinor: String(p.amount_minor),
      refundedMinor: result.state === 'returned' ? String(p.amount_minor) : '0',
    };
  }
}
@Injectable()
export class PaypalReconciliationUseCase {
  constructor(
    private readonly auth: ResolveActorAuthorizationService,
    private readonly identity: GetAuthContextUseCase,
    private readonly repo: PaypalReconciliationRepository,
    private readonly provider: PaypalReconciliationProvider,
  ) {}
  async exec(token: string, d: ReconciliationDto) {
    await this.auth.exec(
      new ResolveActorAuthorizationDtoIn({
        token,
        requiredEntity:
          d.kind === 'payment' ? 'payment_transactions' : 'payment_payouts',
        requiredAction:
          d.kind === 'payment'
            ? 'getPaymentTransactionByUniqueId'
            : 'reconcilePaymentPayout',
      }),
    );
    const actor = await this.identity.exec(token);
    if (actor.officeId !== d.officeId) throw new ForbiddenException();
    const c = await this.repo.credential(
      d.apiCredentialId,
      actor.officeId,
      actor.clientId,
    );
    if (
      !c ||
      c.provider?.toLowerCase() !== 'paypal' ||
      (object(c.config).environment ?? c.environment) !== 'sandbox' ||
      d.environment !== 'sandbox'
    )
      throw new ConflictException('RECONCILIATION_SANDBOX_ONLY');
    const rows =
      d.kind === 'payment'
        ? await this.repo.payments(d, actor.clientId)
        : [await this.repo.payout(d, actor.clientId)].filter(Boolean);
    if (!rows.length)
      return {
        environment: 'sandbox',
        checkedAt: new Date().toISOString(),
        records: [],
        complete: true,
      };
    const records: any[] = [];
    for (const row of rows.slice(0, 20)) {
      const common = {
        checkoutId: row!.unique_id,
        checkoutState: (row as any).state ?? (row as any).status,
      };
      try {
        const observation =
          d.kind === 'payment'
            ? await this.provider.payment(row, c)
            : await this.provider.payout(row, c);
        records.push({ ...common, ...observation, verified: true });
      } catch {
        records.push({
          ...common,
          verified: false,
          error: 'PROVIDER_CONFIRMATION_UNAVAILABLE',
        });
      }
    }
    return {
      environment: 'sandbox',
      checkedAt: new Date().toISOString(),
      records,
      complete:
        rows.length <= 20 &&
        records.every((r) => r.verified && r.refundedMinor !== null),
    };
  }
}
@Controller('financial-reconciliation')
export class PaypalReconciliationController {
  constructor(private readonly uc: PaypalReconciliationUseCase) {}
  @Post('observe') async observe(
    @Headers('authorization') auth: string,
    @Body() d: ReconciliationDto,
  ) {
    return {
      data: await this.uc.exec((auth ?? '').replace(/^Bearer\s+/i, ''), d),
    };
  }
}
@Module({
  imports: [PrismaModule, GetAuthContextModule, SecurityModule],
  controllers: [PaypalReconciliationController],
  providers: [
    PaypalReconciliationUseCase,
    PaypalReconciliationRepository,
    PaypalReconciliationProvider,
    RefundHttpService,
    DecryptApiCredentialSecretService,
  ],
})
export class PaypalReconciliationModule {}
