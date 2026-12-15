import { Injectable } from "@nestjs/common";
import type { PaymentTransactionRow } from "../../modules/payment-transactions/entities/payment-transactions-repository.interface";
import { FindPaymentTransactionByGatewayTransactionIdDtoIn } from "../../modules/payment-transactions/services/find-payment-transaction-by-gateway-transaction-id/dtos/find-payment-transaction-by-gateway-transaction-id.dto-in";
import { FindPaymentTransactionByGatewayTransactionIdService } from "../../modules/payment-transactions/services/find-payment-transaction-by-gateway-transaction-id/find-payment-transaction-by-gateway-transaction-id.service";
import { FindPaymentTransactionByUniqueIdDtoIn } from "../../modules/payment-transactions/services/find-payment-transaction-by-unique-id/dtos/find-payment-transaction-by-unique-id.dto-in";
import { FindPaymentTransactionByUniqueIdService } from "../../modules/payment-transactions/services/find-payment-transaction-by-unique-id/find-payment-transaction-by-unique-id.service";
import { ReceiveGatewayWebhookDtoIn } from "./dtos/receive-gateway-webhook.dto-in";
import { ReceiveGatewayWebhookDtoOut } from "./dtos/receive-gateway-webhook.dto-out";
import { ReceiveStripeWebhookDtoIn } from "../receive-stripe-webhook/dtos/receive-stripe-webhook.dto-in";
import { ReceiveStripeWebhookUseCase } from "../receive-stripe-webhook/receive-stripe-webhook.use-case";

@Injectable()
export class ReceiveGatewayWebhookUseCase {
  constructor(
    private readonly stripe: ReceiveStripeWebhookUseCase,
    private readonly findPaymentTransactionByGatewayTransactionIdService: FindPaymentTransactionByGatewayTransactionIdService,
    private readonly findPaymentTransactionByUniqueIdService: FindPaymentTransactionByUniqueIdService,
  ) {}

  async exec(
    dtoIn: ReceiveGatewayWebhookDtoIn,
  ): Promise<ReceiveGatewayWebhookDtoOut> {
    const stripeSignature = dtoIn.headers["stripe-signature"];
    if (
      dtoIn.gatewayProvider.toLowerCase() !== "stripe" ||
      !dtoIn.rawBody ||
      typeof stripeSignature !== "string"
    ) {
      throw new Error("Unsupported or unsigned webhook");
    }
    const eventPayload = dtoIn.payload;
    const eventType = this.toNullableString(eventPayload.type) ?? "unknown";

    const stripeObject = this.extractStripeObject(eventPayload);
    const stripeObjectId = this.toNullableString(stripeObject.id);

    const paymentTransactionIdFromMetadata =
      this.extractStripePaymentTransactionIdFromMetadata(stripeObject);

    const paymentTransaction =
      await this.resolvePaymentTransactionForStripeWebhook({
        stripeObjectId,
        paymentTransactionIdFromMetadata,
      });

    if (paymentTransaction === null) {
      throw new Error("payment transaction not found for stripe webhook");
    }

    if (paymentTransaction.apiCredentialId === null) {
      throw new Error("payment transaction api credential id is required");
    }

    await this.stripe.exec(
      new ReceiveStripeWebhookDtoIn({
        apiCredentialId: paymentTransaction.apiCredentialId,
        payload: dtoIn.payload,
        rawBody: dtoIn.rawBody.toString("utf8"),
        stripeSignature,
        headers: dtoIn.headers,
      }),
    );
    return new ReceiveGatewayWebhookDtoOut(eventType, true, null, null);
  }

  private async resolvePaymentTransactionForStripeWebhook(params: {
    stripeObjectId: string | null;
    paymentTransactionIdFromMetadata: string | null;
  }): Promise<PaymentTransactionRow | null> {
    if (params.stripeObjectId !== null) {
      const byGatewayTransactionId =
        await this.tryFindPaymentTransactionByGatewayTransactionId(
          params.stripeObjectId,
        );

      if (byGatewayTransactionId !== null) {
        return byGatewayTransactionId;
      }
    }

    if (params.paymentTransactionIdFromMetadata !== null) {
      const byUniqueId = await this.tryFindPaymentTransactionByUniqueId(
        params.paymentTransactionIdFromMetadata,
      );

      if (byUniqueId !== null) {
        return byUniqueId;
      }
    }

    return null;
  }

  private async tryFindPaymentTransactionByGatewayTransactionId(
    gatewayTransactionId: string,
  ): Promise<PaymentTransactionRow | null> {
    try {
      const dtoOut =
        await this.findPaymentTransactionByGatewayTransactionIdService.exec(
          new FindPaymentTransactionByGatewayTransactionIdDtoIn(
            gatewayTransactionId,
          ),
        );

      return dtoOut.paymentTransaction;
    } catch {
      return null;
    }
  }

  private async tryFindPaymentTransactionByUniqueId(
    paymentTransactionId: string,
  ): Promise<PaymentTransactionRow | null> {
    try {
      const dtoOut = await this.findPaymentTransactionByUniqueIdService.exec(
        new FindPaymentTransactionByUniqueIdDtoIn(paymentTransactionId),
      );

      return dtoOut.paymentTransaction;
    } catch {
      return null;
    }
  }

  private extractStripeObject(
    eventPayload: Record<string, unknown>,
  ): Record<string, unknown> {
    const data = this.asObject(eventPayload.data);
    return this.asObject(data.object);
  }

  private extractStripePaymentTransactionIdFromMetadata(
    stripeObject: Record<string, unknown>,
  ): string | null {
    const metadata = this.asObject(stripeObject.metadata);

    return (
      this.toNullableString(metadata.paymentTransactionId) ??
      this.toNullableString(metadata.payment_transaction_id)
    );
  }

  private asObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {};
    }

    return value as Record<string, unknown>;
  }

  private toNullableString(value: unknown): string | null {
    if (value === undefined || value === null) {
      return null;
    }

    const stringValue = String(value).trim();

    return stringValue === "" ? null : stringValue;
  }
}
