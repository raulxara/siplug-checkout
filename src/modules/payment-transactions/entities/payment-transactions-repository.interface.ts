import type { NormalizedPaymentWebhookEventDto } from '../../payment-webhook-events/dtos/normalized-payment-webhook-event.dto';
import type { PaymentTransactionEntity } from './payment-transaction.entity';

export type PaymentTransactionRow = {
  id: number;
  _id: string;

  officeId: string;
  clientId: string;
  checkoutSessionId: string | null;
  paymentCustomerId: string | null;

  gatewayId: string;
  apiCredentialId: string | null;

  gatewayTransactionId: string | null;
  externalReference: string | null;
  idempotencyKey: string | null;

  paymentType: string;
  paymentMethod: string;

  amount: number;
  currency: string;

  installments: number | null;
  installmentAmount: number | null;
  interestAmount: number | null;
  interestType: string | null;

  gatewayStatus: string | null;
  status: string;
  processStatus: string;
  processMessage: string | null;

  providerPayload: Record<string, unknown> | null;
  providerResponse: Record<string, unknown> | null;
  gatewayResponse: Record<string, unknown> | null;

  qrCode: string | null;
  qrCodeBase64: string | null;
  boletoUrl: string | null;
  checkoutUrl: string | null;

  splitRequired: boolean;
  hasSplit: boolean;

  paidAt: string | null;
  authorizedAt: string | null;
  canceledAt: string | null;
  failedAt: string | null;
  refundedAt: string | null;
  expiresAt: string | null;

  metadata: Record<string, unknown> | null;
  config: Record<string, unknown> | null;
  changesHistory: Array<Record<string, unknown>> | null;

  createdAt: string | null;
  updatedAt: string | null;
};

export interface IPaymentTransactionsRepository {
  applyPayPalRefund(
    paymentId: string,
    credentialId: string,
    event: NormalizedPaymentWebhookEventDto,
  ): Promise<PaymentTransactionRow>;
  create(entity: PaymentTransactionEntity): Promise<PaymentTransactionEntity>;

  updateByUniqueId(
    _id: string,
    data: Record<string, unknown>,
  ): Promise<PaymentTransactionRow>;

  findByUniqueId(_id: string): Promise<PaymentTransactionRow | null>;

  findByGatewayTransactionId(
    gatewayTransactionId: string,
  ): Promise<PaymentTransactionRow | null>;

  getAll(): Promise<PaymentTransactionRow[]>;

  getAllByOfficeId(officeId: string): Promise<PaymentTransactionRow[]>;

  getAllByCheckoutSessionId(
    checkoutSessionId: string,
  ): Promise<PaymentTransactionRow[]>;
}
