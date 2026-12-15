import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../infra/database/prisma/prisma.service';
import { PayoutDto } from './payouts.dto';
@Injectable()
export class PayoutsRepository {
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
  async request(
    office: string,
    client: string,
    d: PayoutDto,
    fingerprint: string,
    ciphertext: string,
    create: boolean,
    actor: string,
  ) {
    // Serialize even concurrent first requests before their unique key exists.
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM api_credentials WHERE _id = ${d.apiCredentialId} AND office_id = ${office} FOR UPDATE`;
      const old = await tx.paymentPayout.findUnique({
        where: { unique_id: d.requestId },
      });
      if (old) {
        if (
          old.office_id !== office ||
          old.client_id !== client ||
          old.fingerprint !== fingerprint
        )
          throw new ConflictException('PAYOUT_REQUEST_CONFLICT');
        return old;
      }
      if (!create) throw new NotFoundException('PAYOUT_NOT_CREATED');
      return tx.paymentPayout.create({
        data: {
          unique_id: d.requestId,
          office_id: office,
          client_id: client,
          api_credential_id: d.apiCredentialId,
          fingerprint,
          receiver_ciphertext: ciphertext,
          currency: d.currency,
          amount_minor: d.amountMinor,
          environment: 'sandbox',
          state: 'created',
          changes_history: [
            { state: 'created', actor, at: new Date().toISOString() },
          ],
        },
      });
    });
  }
  get(id: string) {
    return this.db.paymentPayout.findUniqueOrThrow({
      where: { unique_id: id },
    });
  }
  async claim(id: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payment_payouts WHERE _id = ${id} FOR UPDATE`;
      const row = await tx.paymentPayout.findUniqueOrThrow({
        where: { unique_id: id },
      });
      if (
        row.gateway_batch_id ||
        ['failed', 'returned', 'review_required'].includes(row.state) ||
        (row.claimed_at && row.claimed_at.getTime() > Date.now() - 90000)
      )
        return false;
      if (Date.now() - row.created_at.getTime() >= 29 * 86400000) {
        await tx.paymentPayout.update({
          where: { unique_id: id },
          data: {
            state: 'review_required',
            changes_history: [
              ...((row.changes_history as any[]) ?? []),
              {
                state: 'review_required',
                at: new Date().toISOString(),
                reason: 'Idempotency recovery window elapsed',
              },
            ],
          },
        });
        return false;
      }
      await tx.paymentPayout.update({
        where: { unique_id: id },
        data: {
          state: 'pending',
          claimed_at: new Date(),
          changes_history: [
            ...((row.changes_history as any[]) ?? []),
            {
              state: 'pending',
              at: new Date().toISOString(),
              reason: 'Dispatch claimed',
            },
          ],
        },
      });
      return true;
    });
  }
  async confirm(id: string, batch: string, state: string, fee: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payment_payouts WHERE _id = ${id} FOR UPDATE`;
      const row = await tx.paymentPayout.findUniqueOrThrow({
        where: { unique_id: id },
      });
      if (row.gateway_batch_id && row.gateway_batch_id !== batch)
        throw new ConflictException('PAYOUT_BATCH_MISMATCH');
      // Never regress a confirmed success due to an older concurrent poll.
      if (row.state === 'paid' && ['pending', 'unclaimed'].includes(state))
        state = 'paid';
      if (['failed', 'returned'].includes(row.state) && state !== row.state)
        state = 'review_required';
      if (row.state === 'review_required') state = row.state;
      const changed =
        row.state !== state ||
        row.gateway_batch_id !== batch ||
        row.fee_minor !== fee;
      return tx.paymentPayout.update({
        where: { unique_id: id },
        data: {
          gateway_batch_id: batch,
          state,
          fee_minor: fee,
          checked_at: new Date(),
          ...(changed
            ? {
                changes_history: [
                  ...((row.changes_history as any[]) ?? []),
                  { state, batch, feeMinor: fee, at: new Date().toISOString() },
                ],
              }
            : {}),
        },
      });
    });
  }
}
