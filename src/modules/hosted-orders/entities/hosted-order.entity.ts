import type { InitialPayment } from '../services/initial-payment';
export type HostedOrderResult = {
  initialPayment?: InitialPayment | null;
  paymentSteps?: { kind: string; amount: number; status: string }[];
  nextPaymentType?: string | null;
  checkoutSessionId: string;
  transactionId: string | null;
  subscriptionId: string | null;
  status: string;
  amount: number;
  currency: string;
  checkoutUrl: string | null;
  paidAt: string | null;
  validUntil: string | null;
  subscriptionStatus: string | null;
  renewalId: string | null;
};
