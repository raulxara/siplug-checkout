import { ReceiveGatewayWebhookController } from "../use-cases/receive-gateway-webhook/receive-gateway-webhook.controller";
import { createHash, createHmac } from "node:crypto";
import { apiBoundary } from "./api-boundary";
import { ValidateMercadoPagoWebhookService } from "../modules/payment-webhook-gateways/mercado-pago/services/validate-mercado-pago-webhook/validate-mercado-pago-webhook.service";
import { ValidatePayPalWebhookService } from "../modules/payment-webhook-gateways/paypal/services/validate-paypal-webhook/validate-paypal-webhook.service";
import { ValidateStripeWebhookService } from "../modules/payment-webhook-gateways/stripe/services/validate-stripe-webhook/validate-stripe-webhook.service";
import { ValidatePagSeguroWebhookService } from "../modules/payment-webhook-gateways/pagseguro/services/validate-pagseguro-webhook/validate-pagseguro-webhook.service";
import { ReceiveMercadoPagoWebhookDtoIn } from "../use-cases/receive-mercado-pago-webhook/dtos/receive-mercado-pago-webhook.dto-in";
import { PaymentWebhookEventsRepository } from "../modules/payment-webhook-events/repositories/payment-webhook-events.repository";
import { RegisterPaymentWebhookEventService } from "../modules/payment-webhook-events/services/register-payment-webhook-event/register-payment-webhook-event.service";

const secret = "local-test-fixture";
const hmac = (s: string) =>
  createHmac("sha256", secret).update(s).digest("hex");
const ts = Math.floor(Date.now() / 1000);

describe("provider verification", () => {
  afterEach(() => jest.restoreAllMocks());
  it("requires a configured PayPal subscription and all headers regardless of legacy mode", async () => {
    const paypal = new ValidatePayPalWebhookService();
    const send = jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
    const input = {
      authMode: "optional",
      webhookId: null,
      headers: {},
      baseUrl: "https://api-m.sandbox.paypal.com",
      payload: {},
      accessToken: "fixture",
    };
    await expect(paypal.exec(input)).rejects.toThrow();
    await expect(
      paypal.exec({ ...input, webhookId: "fixture" }),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it("requires a positive PayPal verification result and a fresh transmission", async () => {
    const paypal = new ValidatePayPalWebhookService();
    const input = {
      authMode: "required",
      webhookId: "fixture",
      headers: {
        "paypal-transmission-id": "test",
        "paypal-transmission-time": new Date().toISOString(),
        "paypal-transmission-sig": "test",
        "paypal-cert-url": "https://api.paypal.com/test",
        "paypal-auth-algo": "SHA256withRSA",
      },
      baseUrl: "https://api-m.sandbox.paypal.com",
      payload: {},
      accessToken: "fixture",
    };
    const send = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(Response.json({ verification_status: "FAILURE" }))
      .mockResolvedValueOnce(Response.json({ verification_status: "SUCCESS" }));
    await expect(paypal.exec(input)).rejects.toThrow();
    await expect(paypal.exec(input)).resolves.toMatchObject({
      valid: true,
      skipped: false,
    });
    input.headers["paypal-transmission-time"] = new Date(0).toISOString();
    await expect(paypal.exec(input)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("authenticates the original Stripe bytes including whitespace", () => {
    const stripe = new ValidateStripeWebhookService();
    const input = {
      endpointSecret: secret,
      rawBody: "{}",
      toleranceInSeconds: 300,
      stripeSignature: "t=" + ts + ",v1=" + hmac(ts + ".{}"),
    };
    expect(stripe.exec(input).valid).toBe(true);
    expect(() => stripe.exec({ ...input, rawBody: "{} " })).toThrow();
    expect(() =>
      stripe.exec({ ...input, stripeSignature: input.stripeSignature + "z" }),
    ).toThrow();
  });
  it("does not accept an unsigned Mercado Pago notification in development", () => {
    expect(
      () =>
        new ReceiveMercadoPagoWebhookDtoIn({
          apiCredentialId: "example",
          devSkipSignature: true,
        }),
    ).toThrow();
  });
  it("checks the signed resource and timestamp in seconds or milliseconds", () => {
    const mp = new ValidateMercadoPagoWebhookService();
    const signed = (t: number) => ({
      dataId: "abc",
      webhookSecret: secret,
      xRequestId: "request",
      xSignature:
        "ts=" + t + ",v1=" + hmac("id:abc;request-id:request;ts:" + t + ";"),
    });
    expect(mp.exec(signed(ts)).valid).toBe(true);
    expect(mp.exec(signed(ts * 1000)).valid).toBe(true);
    expect(() => mp.exec(signed(ts - 600))).toThrow();
    expect(() => mp.exec(signed(ts + 600))).toThrow();
    expect(() => mp.exec({ ...signed(ts), dataId: "other" })).toThrow();
  });
  it("enforces the complete PagBank digest", () => {
    const bank = new ValidatePagSeguroWebhookService();
    const input = {
      token: secret,
      signatureMode: "optional" as const,
      rawBody: "{}",
      xAuthenticityToken: createHash("sha256")
        .update(secret + "-{}")
        .digest("hex"),
    };
    expect(() => bank.exec(input as any)).not.toThrow();
    expect(() =>
      bank.exec({ ...input, xAuthenticityToken: null } as any),
    ).toThrow();
    expect(() =>
      bank.exec({
        ...input,
        xAuthenticityToken: input.xAuthenticityToken + "!",
      } as any),
    ).toThrow();
  });
  it("does not share registered events between credentials", async () => {
    const register = new RegisterPaymentWebhookEventService({
      findByProviderAndEventId: async () => ({
        metadata: { apiCredentialId: "a" },
      }),
    } as any);
    await expect(
      register.exec({ metadata: { apiCredentialId: "b" } } as any),
    ).rejects.toThrow(/mismatch/);
    await expect(
      register.exec({ metadata: { apiCredentialId: "a" } } as any),
    ).resolves.toMatchObject({ wasAlreadyRegistered: true });
  });
  it("claims the event in the update condition, not just the initial read", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const repo = new PaymentWebhookEventsRepository({
      paymentWebhookEvent: { updateMany },
    } as any);
    await expect(
      repo.updateByUniqueId("id", { status: "processing" }),
    ).rejects.toThrow("Webhook claim lost");
    const where = updateMany.mock.calls[0][0].where;
    expect(where.unique_id).toBe("id");
    expect(where.OR[0].status.in).toEqual(["received", "failed"]);
    expect(where.OR[1].updated_at.lt.getTime()).toBeLessThan(Date.now());
  });
  it("checks the real Host and rate limits by connection, not forwarding headers", () => {
    const run = apiBoundary({
      TRUSTED_HOSTS: "example.test",
      API_REQUESTS_PER_MINUTE: "1",
    });
    const next = jest.fn(),
      res = {
        set: jest.fn(),
        json: jest.fn(),
        status: jest.fn().mockReturnThis(),
      };
    const req = {
      headers: { host: "other.test", "x-forwarded-host": "example.test" },
      rawHeaders: [],
      path: "/api/v1/auth/context",
      socket: { remoteAddress: "127.0.0.1" },
    };
    run(req as any, res as any, next);
    expect(res.status).toHaveBeenCalledWith(400);
    req.headers.host = "example.test";
    run(req as any, res as any, next);
    run(req as any, res as any, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(429);
  });
});

describe("webhook HTTP routing", () => {
  it("reserves the generic gateway controller for Stripe", () => {
    expect(
      Reflect.getMetadata(
        "path",
        ReceiveGatewayWebhookController.prototype.receive,
      ),
    ).toBe("stripe");
  });
  it.each([
    "gateways/paypal/key",
    "gateways/mercado-pago",
    "gateways/mercado-pago/key",
    "stripe/key",
    "gateways/stripe",
  ])("rejects unsigned %s before the provider lookup", (route) => {
    const run = apiBoundary({ TRUSTED_HOSTS: "example.test" });
    const next = jest.fn();
    const res = {
      set: jest.fn(),
      json: jest.fn(),
      status: jest.fn().mockReturnThis(),
    };
    const req = {
      headers: { host: "example.test" },
      rawHeaders: [],
      path: "/api/v1/webhooks/" + route,
      socket: { remoteAddress: "127.0.0.1" },
      is: () => true,
      get: () => undefined,
    };
    run(req as any, res as any, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });
});
