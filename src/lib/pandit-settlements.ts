import { ApiError } from "./api-error.js";
import { BookingModel } from "../models/booking.model.js";
import { PanditDepositModel } from "../models/pandit-deposit.model.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

type DepositState = {
  companyDueAmount?: number;
  settledAmount?: number;
  depositStatus?: string | null;
};

export function onlinePlatformCollectedOf(booking?: { payments?: { status?: string; amount?: number }[] | null }) {
  return Math.max(
    0,
    (booking?.payments ?? [])
      .filter((payment) => payment.status === "success")
      .reduce((sum, payment) => sum + (payment.amount ?? 0), 0),
  );
}

export function settledCompanyAmountOf(execution?: DepositState | null, onlineReceived = 0) {
  if (!execution) return 0;
  const due = Math.max(0, (execution.companyDueAmount ?? 0) - onlineReceived);
  const recorded = Math.max(0, execution.settledAmount ?? 0);
  if (execution.depositStatus === "deposited" && recorded === 0) return due;
  return Math.min(due, recorded);
}

export function remainingCompanyDueOf(execution?: DepositState | null, onlineReceived = 0) {
  if (!execution) return 0;
  const due = Math.max(0, (execution.companyDueAmount ?? 0) - onlineReceived);
  return Math.max(0, due - settledCompanyAmountOf(execution, onlineReceived));
}

export interface RecordPanditSettlementInput {
  panditId: string;
  amount: number;
  method: string;
  transactionRef?: string;
  remarks?: string;
  source: "pandit_app" | "admin";
  recordedBy?: string;
  idempotencyKey?: string;
  settlementDate?: string;
}

function assertSameRequest(
  existing: {
    pandit: unknown;
    amount: number;
    method: string;
    gatewayRef?: string | null;
    remarks?: string;
    source?: string;
    paidAt: Date;
  },
  input: RecordPanditSettlementInput,
) {
  if (
    String(existing.pandit) !== input.panditId ||
    existing.amount !== input.amount ||
    existing.method !== input.method ||
    (existing.gatewayRef ?? "") !== (input.transactionRef ?? "") ||
    (existing.remarks ?? "") !== (input.remarks ?? "") ||
    existing.source !== input.source ||
    (input.settlementDate &&
      new Date(existing.paidAt.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) !== input.settlementDate)
  ) {
    throw ApiError.conflict("This settlement request key has already been used for different payment details.");
  }
}

export async function recordPanditSettlement(input: RecordPanditSettlementInput) {
  const idempotencyKey = input.idempotencyKey?.trim() || undefined;
  if (idempotencyKey) {
    const existing = await PanditDepositModel.findOne({ idempotencyKey });
    if (existing) {
      assertSameRequest(existing, input);
      return existing;
    }
  }
  if (!(input.amount > 0) || !Number.isFinite(input.amount)) {
    throw ApiError.badRequest("Settlement amount must be greater than zero.");
  }
  if (roundMoney(input.amount) !== input.amount) {
    throw ApiError.badRequest("Settlement amount cannot include fractions of a paisa.");
  }

  const session = await BookingModel.db.startSession();
  let settlementId: string | undefined;
  const paidAt = input.settlementDate
    ? new Date(Date.parse(`${input.settlementDate}T00:00:00.000Z`) - IST_OFFSET_MS)
    : new Date();
  try {
    await session.withTransaction(async () => {
      if (idempotencyKey) {
        const existing = await PanditDepositModel.findOne({ idempotencyKey }).session(session);
        if (existing) {
          assertSameRequest(existing, input);
          settlementId = existing._id.toString();
          return;
        }
      }

      const bookings = await BookingModel.find({
        pandit: input.panditId,
        "panditExecution.completedAt": { $ne: null },
        "panditExecution.depositStatus": { $in: ["pending", "partially_deposited"] },
      })
        .sort({ "panditExecution.completedAt": 1, _id: 1 })
        .session(session);

      let outstanding = bookings.reduce(
        (sum, booking) => sum + remainingCompanyDueOf(booking.panditExecution, onlinePlatformCollectedOf(booking)),
        0,
      );
      outstanding = Math.round(outstanding * 100) / 100;
      if (input.amount > outstanding + 0.009) {
        throw ApiError.badRequest(`Settlement amount exceeds the pending balance of ₹${outstanding.toFixed(2)}.`);
      }
      if (outstanding <= 0) throw ApiError.badRequest("This pandit has no pending collections to settle.");

      let amountLeft = Math.round(input.amount * 100) / 100;
      const allocations: { booking: (typeof bookings)[number]["_id"]; amount: number }[] = [];
      for (const booking of bookings) {
        if (amountLeft <= 0) break;
        const execution = booking.panditExecution!;
        const onlineReceived = onlinePlatformCollectedOf(booking);
        const due = Math.round(remainingCompanyDueOf(execution, onlineReceived) * 100) / 100;
        if (due <= 0) continue;

        const allocation = Math.min(due, amountLeft);
        const settledAmount = Math.round((settledCompanyAmountOf(execution, onlineReceived) + allocation) * 100) / 100;
        execution.settledAmount = settledAmount;
        execution.depositStatus =
          settledAmount + 0.009 >= Math.max(0, (execution.companyDueAmount ?? 0) - onlineReceived)
            ? "deposited"
            : "partially_deposited";
        execution.depositedAt = execution.depositStatus === "deposited" ? paidAt : null;
        allocations.push({ booking: booking._id, amount: allocation });
        amountLeft = Math.round((amountLeft - allocation) * 100) / 100;
      }

      if (amountLeft > 0.009) throw ApiError.conflict("Could not allocate the full settlement amount.");
      const deposit = new PanditDepositModel({
        pandit: input.panditId,
        amount: input.amount,
        method: input.method,
        gatewayRef: input.transactionRef?.trim() || null,
        bookings: allocations.map((allocation) => allocation.booking),
        allocations,
        source: input.source,
        recordedBy: input.recordedBy ?? null,
        idempotencyKey: idempotencyKey ?? null,
        remarks: input.remarks?.trim() ?? "",
        paidAt,
      });
      await deposit.save({ session });

      for (const allocation of allocations) {
        const booking = bookings.find((candidate) => candidate._id.equals(allocation.booking));
        if (booking) {
          booking.panditExecution!.depositId = deposit._id;
          await booking.save({ session });
        }
      }
      settlementId = deposit._id.toString();
    });
  } catch (error) {
    if (idempotencyKey && error && typeof error === "object" && "code" in error && error.code === 11000) {
      const existing = await PanditDepositModel.findOne({ idempotencyKey });
      if (existing) {
        assertSameRequest(existing, input);
        return existing;
      }
    }
    throw error;
  } finally {
    await session.endSession();
  }

  if (!settlementId) throw new Error("Settlement transaction completed without a settlement record.");
  const settlement = await PanditDepositModel.findById(settlementId);
  if (!settlement) throw new Error("Settlement record was not found after saving.");
  return settlement;
}
