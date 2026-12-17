import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infra/database/prisma/prisma.service';
@Injectable()
export class CouponRenewalsRepository {
  constructor(private readonly db: PrismaService) {}
  pending() {
    return this.db.checkoutSession.findMany({
      where: {
        config: { path: '$.couponAdjustmentStatus', equals: 'pending' },
      },
      orderBy: { updated_at: 'asc' },
      take: 100,
      select: {
        unique_id: true, config: true, external_reference: true, amount: true,
        currency: true, office_id: true, client_id: true,
        gateway: { select: { provider: true } },
        api_credential: { select: { token: true } },
      },
    });
  }
  subscription(officeId: string, clientId: string, reference: string) {
    return this.db.subscription.findFirst({
      where: {
        office_id: officeId,
        client_id: clientId,
        external_reference: reference,
      },
      select: {
        unique_id: true, gateway_subscription_id: true, status: true,
        invoices: {
          select: { amount: true, currency: true },
          where: { status: 'paid' },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
    });
  }
  async touched(id: string) {
    await this.db.checkoutSession.update({
      where: { unique_id: id },
      data: { updated_at: new Date() },
    });
  }
  async complete(sessionId: string, subscriptionId: string, amount: number) {
    await this.db.$transaction(async (tx) => {
      const session = await tx.checkoutSession.findUniqueOrThrow({
        where: { unique_id: sessionId },
      });
      const sub = await tx.subscription.findFirstOrThrow({
        where: {
          unique_id: subscriptionId,
          office_id: session.office_id,
          client_id: session.client_id,
        },
      });
      await tx.subscription.update({
        where: { unique_id: sub.unique_id },
        data: { amount },
      });
      if (sub.subscription_plan_id)
        await tx.subscriptionPlan.update({
          where: { unique_id: sub.subscription_plan_id },
          data: { amount },
        });
      await tx.checkoutSession.update({
        where: { unique_id: sessionId },
        data: {
          config: {
            ...(session.config as Record<string, unknown>),
            couponAdjustmentStatus: 'completed',
            couponAdjustedAt: new Date().toISOString(),
          } as never,
        },
      });
    });
  }
}
