import { ApiError } from "../../lib/api-error.js";
import { notifyBookingEvent, notifyOrderEvent } from "../../lib/booking-events.js";
import { generatePayURequestHash, generateTxnId, PAYU_BASE_URL, verifyPayUResponseHash } from "../../lib/payu.js";
import { notifyCustomer } from "../../lib/notify-customer.js";
import { env } from "../../config/env.js";
import { BookingModel } from "../../models/booking.model.js";
import { OrderModel } from "../../models/order.model.js";
import { PoojaModel } from "../../models/pooja.model.js";
import { ConsultationModel, CONSULTATION_FEE } from "../../models/consultation.model.js";
import { logger } from "../../config/logger.js";
import { redeemCouponForBooking, releaseCouponForBooking } from "../coupons/coupon-engine.js";
import { clearSiteStatsCache } from "../stats/stats.service.js";
import { applyStorePayuResult, PAYU_ENTITY_TYPE as STORE_ORDER_ENTITY } from "../pandit-store/pandit-store.service.js";

export const ADVANCE_AMOUNT = 99;

export type PaymentEntityType = "booking" | "order" | "consultation";

export interface InitiatePaymentInput {
  entityType: PaymentEntityType;
  entityId: string;
  amount: number;
  name: string;
  email: string;
  phone: string;
}

async function assertValidAmount(entityType: PaymentEntityType, entityId: string, amount: number) {
  let fullAmount: number;
  // Part-payment ("₹99 now, rest later") only exists for bookings that carry the booking fee.
  let advanceAllowed = true;

  if (entityType === "booking") {
    const booking = await BookingModel.findById(entityId);
    if (!booking) throw ApiError.notFound("booking not found");
    fullAmount = booking.pricing?.finalAmount ?? 0;
    // Only a puja that sets its own booking fee to 0 is full-payment only; every other booking keeps the ₹99 part-payment.
    if (booking.pooja) {
      const fee = (await PoojaModel.findById(booking.pooja).select("bookingFee").lean())?.bookingFee;
      advanceAllowed = !(typeof fee === "number" && fee === 0);
    }
  } else if (entityType === "order") {
    const order = await OrderModel.findById(entityId);
    if (!order) throw ApiError.notFound("order not found");
    fullAmount = order.total;
  } else {
    const consultation = await ConsultationModel.findById(entityId);
    if (!consultation) throw ApiError.notFound("consultation not found");
    fullAmount = consultation.fee ?? CONSULTATION_FEE;
  }

  const isAdvance = advanceAllowed && Math.abs(amount - ADVANCE_AMOUNT) < 0.01;
  const isFull = Math.abs(amount - fullAmount) < 0.01;
  if (!isAdvance && !isFull) {
    throw ApiError.badRequest(
      advanceAllowed
        ? `Amount must be either the ₹${ADVANCE_AMOUNT} advance or the full ₹${fullAmount}`
        : `Amount must be the full ₹${fullAmount}`,
    );
  }
}

export async function initiatePayUPayment(input: InitiatePaymentInput) {
  await assertValidAmount(input.entityType, input.entityId, input.amount);

  const txnid = generateTxnId();
  const amount = input.amount.toFixed(2);
  const productinfo =
    input.entityType === "booking"
      ? "PujariDekho Booking"
      : input.entityType === "consultation"
        ? "PujariDekho Consultation"
        : "PujariDekho Order";

  if (input.entityType === "booking") {
    // Record the hand-off before sending the customer to PayU, so a customer
    // who closes the gateway page shows up as "Pending" rather than looking
    // like they never tried to pay.
    await BookingModel.updateOne(
      { _id: input.entityId },
      {
        $push: { paymentAttempts: { txnid, gateway: "payu", amount: input.amount, status: "initiated", initiatedAt: new Date() } },
        $set: { lastPaymentAttemptStatus: "initiated" },
      },
    );
  }

  const hash = generatePayURequestHash({
    txnid,
    amount,
    productinfo,
    firstname: input.name,
    email: input.email,
    udf1: input.entityType,
    udf2: input.entityId,
  });

  return {
    action: PAYU_BASE_URL,
    fields: {
      key: env.PAYU_MERCHANT_KEY,
      txnid,
      amount,
      productinfo,
      firstname: input.name,
      email: input.email,
      phone: input.phone,
      surl: `${env.API_PUBLIC_URL.replace(/\/$/, "")}/api/${env.API_VERSION}/payments/payu/callback`,
      furl: `${env.API_PUBLIC_URL.replace(/\/$/, "")}/api/${env.API_VERSION}/payments/payu/callback`,
      udf1: input.entityType,
      udf2: input.entityId,
      hash,
    },
  };
}

interface PayUCallbackBody {
  status: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  udf1?: string;
  udf2?: string;
  hash: string;
  mihpayid?: string;
}

export async function handlePayUCallback(body: PayUCallbackBody) {
  const isValid = verifyPayUResponseHash(body);
  if (!isValid) throw ApiError.badRequest("Payment signature verification failed");

  const entityType = body.udf1 as PaymentEntityType | undefined;
  const entityId = body.udf2;
  const succeeded = body.status === "success";

  if (entityType === "booking" && entityId) {
    const booking = await BookingModel.findById(entityId);
    const alreadyProcessed = booking?.paymentAttempts.some((a) => a.txnid === body.txnid && a.status !== "initiated");
    if (booking && alreadyProcessed) {
      // PayU can deliver the same callback more than once — don't record the
      // money twice.
      return { succeeded, entityType, entityId };
    }
    if (booking) {
      booking.payments.push({
        amount: Number(body.amount),
        method: "payu",
        status: succeeded ? "success" : "failed",
        transactionRef: body.mihpayid ?? body.txnid,
        notes: "PayU gateway payment",
        recordedAt: new Date(),
      });
      const attemptStatus = succeeded ? "success" : "failed";
      const attempt = booking.paymentAttempts.find((a) => a.txnid === body.txnid);
      if (attempt) {
        attempt.status = attemptStatus;
        attempt.gatewayRef = body.mihpayid;
        attempt.completedAt = new Date();
      } else {
        booking.paymentAttempts.push({
          txnid: body.txnid,
          gateway: "payu",
          amount: Number(body.amount),
          status: attemptStatus,
          gatewayRef: body.mihpayid,
          initiatedAt: new Date(),
          completedAt: new Date(),
        });
      }
      booking.lastPaymentAttemptStatus = attemptStatus;
      booking.timeline.push({
        status: booking.status,
        note: `PayU payment of ₹${Number(body.amount).toLocaleString("en-IN")} ${succeeded ? "succeeded" : "failed"}`,
        changedAt: new Date(),
      });
      if (succeeded) {
        const totalPaid = booking.payments.filter((p) => p.status !== "failed").reduce((sum, p) => sum + p.amount, 0);
        const finalAmount = booking.pricing?.finalAmount ?? 0;
        booking.paymentStatus = totalPaid >= finalAmount && finalAmount > 0 ? "paid" : "partially_paid";
        if (booking.status === "pending_payment") booking.status = "payment_received";

        const tokenCovered = Math.min(totalPaid, ADVANCE_AMOUNT);
        booking.pricing!.advanceAmount = Math.max(booking.pricing?.advanceAmount ?? 0, tokenCovered);
        if (booking.pricing!.advanceAmount >= ADVANCE_AMOUNT) booking.pricing!.tokenStatus = "received";
        if (finalAmount > 0 && totalPaid >= finalAmount) booking.pricing!.totalAmountStatus = "received";
      }
      await booking.save();
      if (succeeded) clearSiteStatsCache();
      // The coupon is only really used once money has arrived; a failed attempt lets it go.
      await (succeeded ? redeemCouponForBooking(booking._id) : releaseCouponForBooking(booking._id, "payment_failed")).catch((err) =>
        logger.error("Coupon update after payment failed", { message: err instanceof Error ? err.message : err }),
      );

      await notifyBookingEvent(booking, succeeded ? "payment_received" : "payment_failed", { amount: Number(body.amount) });
    }
  } else if (entityType === "order" && entityId) {
    const order = await OrderModel.findById(entityId);
    if (order) {
      order.paymentGateway = "payu";
      order.gatewayTransactionId = body.mihpayid ?? body.txnid;
      if (succeeded) {
        order.paymentStatus = "paid";
        if (order.status === "pending") order.status = "confirmed";
      }
      order.timeline.push({ status: order.status, note: `PayU payment ${succeeded ? "succeeded" : "failed"}`, changedAt: new Date() });
      await order.save();

      if (succeeded) await notifyOrderEvent(order, "confirmed");
    }
  } else if ((entityType as string) === STORE_ORDER_ENTITY && entityId) {
    // Pandit Store order (paid from the pandit app).
    await applyStorePayuResult(body);
  } else if (entityType === "consultation" && entityId) {
    const consultation = await ConsultationModel.findById(entityId);
    if (consultation) {
      consultation.paymentGateway = "payu";
      consultation.gatewayTransactionId = body.mihpayid ?? body.txnid;
      if (succeeded) {
        const amountPaid = (consultation.amountPaid ?? 0) + Number(body.amount);
        consultation.amountPaid = amountPaid;
        const fee = consultation.fee ?? CONSULTATION_FEE;
        consultation.paymentStatus = amountPaid >= fee ? "paid" : "partially_paid";
      }
      await consultation.save();

      if (succeeded && consultation.customer) {
        await notifyCustomer({
          customer: consultation.customer.toString(),
          type: "payment",
          title: "Payment successful",
          message: `₹${Number(body.amount).toLocaleString("en-IN")} received for your consultation request.`,
          link: `/account/consultations/${consultation._id}`,
        });
      }
    }
  }

  return { succeeded, entityType, entityId };
}
