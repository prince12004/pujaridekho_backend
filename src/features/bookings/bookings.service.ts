import { isValidObjectId } from "mongoose";
import { ApiError } from "../../lib/api-error.js";
import { createNotification } from "../../lib/notify.js";
import { notifyBookingEvent } from "../../lib/booking-events.js";
import { PoojaModel } from "../../models/pooja.model.js";
import { FestivalModel } from "../../models/festival.model.js";
import { MuhuratModel } from "../../models/muhurat.model.js";
import type { SamagriTemplateDocument } from "../../models/samagri-template.model.js";
import { ADVANCE_AMOUNT } from "../payments/payments.service.js";
import { resolvePackagePrice } from "../../lib/pooja-pricing.js";
import { generateReachedOtp } from "../../lib/otp.js";
import { createBookingWithUniqueId } from "../../lib/booking-id.js";
import { BookingModel } from "../../models/booking.model.js";
import type { CouponPlatform } from "../../models/coupon.model.js";
import { evaluateCoupon, reserveCoupon } from "../coupons/coupon-engine.js";
import { logger } from "../../config/logger.js";
import { markCheckoutLeadConverted } from "../leads/leads.service.js";

export interface CreatePublicBookingInput {
  customer: { name: string; mobile: string; email?: string };
  serviceType?: "pooja" | "festival";
  poojaSlug: string;
  city: string;
  address: string;
  poojaDate: Date;
  poojaTime?: string;
  muhuratSlotId?: string;
  selectedSamagri?: { name: string }[];
  // Name of the package the customer picked on the pooja/festival detail
  // page (e.g. "Rudrabhishek (2 Pandits)") — its price is re-resolved here
  // server-side (with the city override applied) rather than trusting
  // whatever price the client last saw, since that's the only way the
  // charge can't be tampered with in the browser.
  packageName?: string;
  // HomeLead id returned by POST /leads/checkout — captured when the
  // customer pressed "Book Now", before login. Linked here so the capture is
  // marked converted and no longer listed as an incomplete checkout.
  checkoutLeadId?: string;
  couponCode?: string;
}

function formatSlotTimeRange(startTime: string, endTime: string): string {
  const format = (time: string) => {
    const [h, m] = time.split(":").map(Number);
    const period = h >= 12 ? "PM" : "AM";
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${hour12}:${m.toString().padStart(2, "0")} ${period}`;
  };
  return `${format(startTime)} - ${format(endTime)}`;
}

async function reserveMuhuratSlot(poojaId: unknown, poojaDate: Date, slotId: string) {
  const dayStart = new Date(poojaDate);
  dayStart.setHours(0, 0, 0, 0);

  const muhurat = await MuhuratModel.findOne({ pooja: poojaId, date: dayStart, isActive: true });
  if (!muhurat) throw ApiError.badRequest("No Muhurat schedule is available for this pooja on this date");

  const slot = muhurat.slots.find((s) => s._id?.toString() === slotId);
  if (!slot || !slot.isActive) throw ApiError.badRequest("This Muhurat slot is not available");

  const elemMatch: Record<string, unknown> = { _id: slot._id };
  if (slot.capacity != null) elemMatch.bookedCount = { $lt: slot.capacity };

  const result = await MuhuratModel.updateOne(
    { _id: muhurat._id, slots: { $elemMatch: elemMatch } },
    { $inc: { "slots.$[slot].bookedCount": 1 } },
    { arrayFilters: [{ "slot._id": slot._id }] },
  );
  if (result.modifiedCount === 0) throw ApiError.badRequest("This Muhurat slot is fully booked. Please choose another slot.");

  return { muhuratId: muhurat._id, slotId: slot._id, timeRange: formatSlotTimeRange(slot.startTime, slot.endTime) };
}

export type PricingInput = Pick<CreatePublicBookingInput, "serviceType" | "poojaSlug" | "city" | "selectedSamagri" | "packageName">;

/** Prices a booking from the database. Nothing the browser sends is trusted for money. */
export async function priceBooking(input: PricingInput) {
  const serviceType = input.serviceType ?? "pooja";

  const service =
    serviceType === "festival"
      ? await FestivalModel.findOne({ slug: input.poojaSlug, status: "published" })
      : await PoojaModel.findOne({ slug: input.poojaSlug, status: "published" }).populate<{
          samagriTemplate: SamagriTemplateDocument | null;
        }>("samagriTemplate");
  if (!service) throw ApiError.badRequest(`Selected ${serviceType} is not available`);

  const samagriCatalogue: { name: string; price: number; forPackages?: string[] | null }[] =
    serviceType === "festival"
      ? (service as { samagri: { name: string; price: number }[] }).samagri.map((item) => ({
          name: item.name,
          price: item.price,
        }))
      : ((service as { samagriTemplate: SamagriTemplateDocument | null }).samagriTemplate?.includedItems ?? []).map(
          (item) => ({ name: item.itemName, price: item.estimatedPrice, forPackages: item.forPackages }),
        );

  const requestedNames = new Set((input.selectedSamagri ?? []).map((item) => item.name));
  // Items tied to specific packages (e.g. Havan items) only count when that package is chosen.
  const selectedSamagri = samagriCatalogue
    .filter((item) => requestedNames.has(item.name))
    .filter((item) => !item.forPackages?.length || (input.packageName ? item.forPackages.includes(input.packageName) : false))
    .map(({ name, price }) => ({ name, price }));
  const samagriCharges = selectedSamagri.reduce((sum, item) => sum + item.price, 0);

  const packages = (service as { packages?: { name: string; price: number; salePrice?: number; samagriIncluded?: boolean; dakshinaIncluded?: boolean; cityPrices?: { city: string; price: number }[] }[] }).packages ?? [];
  const selectedPackage = input.packageName ? packages.find((p) => p.name === input.packageName) : undefined;
  const packagePrice = selectedPackage ? resolvePackagePrice(selectedPackage, input.city) : service.startingPrice;

  // Most pujas carry the standard booking fee; a puja can set its own (0 = none).
  const ownFee = (service as { bookingFee?: number | null }).bookingFee;
  const platformFee = typeof ownFee === "number" ? ownFee : ADVANCE_AMOUNT;

  const category = (service as { category?: { toString(): string } | null }).category;
  return {
    service,
    serviceType,
    selectedSamagri,
    selectedPackage,
    packagePrice,
    samagriCharges,
    platformFee,
    categoryId: category ? category.toString() : null,
  };
}

export async function createPublicBooking(
  input: CreatePublicBookingInput,
  customerId: string,
  context: { platform: CouponPlatform; deviceHash?: string | null } = { platform: "website" },
) {
  const { service, serviceType, selectedSamagri, selectedPackage, packagePrice, samagriCharges, platformFee, categoryId } = await priceBooking(input);

  // The coupon is worked out here, from the database, whatever the browser claims.
  const evaluation = input.couponCode
    ? await evaluateCoupon({
        code: input.couponCode,
        platform: context.platform,
        parts: { pandit: packagePrice, samagri: samagriCharges, fee: platformFee },
        customerId,
        deviceHash: context.deviceHash,
        categoryId,
      })
    : null;
  const couponDiscount = evaluation?.discount ?? 0;
  const finalAmount = packagePrice + samagriCharges + platformFee - couponDiscount;

  let poojaTime = input.poojaTime;
  let muhuratSlot: { muhurat: unknown; slotId: unknown } | undefined;
  if (serviceType === "pooja" && input.muhuratSlotId) {
    const reserved = await reserveMuhuratSlot(service._id, input.poojaDate, input.muhuratSlotId);
    poojaTime = reserved.timeRange;
    muhuratSlot = { muhurat: reserved.muhuratId, slotId: reserved.slotId };
  }

  const reachedOtp = await generateReachedOtp();

  let booking;
  try {
    booking = await createBookingWithUniqueId({
      customer: customerId,
      customerSnapshot: { name: input.customer.name, mobile: input.customer.mobile, email: input.customer.email },
      serviceType,
      pooja: serviceType === "pooja" ? service._id : undefined,
      festival: serviceType === "festival" ? service._id : undefined,
      package: selectedPackage
        ? {
            name: selectedPackage.name,
            price: packagePrice,
            salePrice: selectedPackage.salePrice,
            samagriIncluded: selectedPackage.samagriIncluded,
            dakshinaIncluded: selectedPackage.dakshinaIncluded,
          }
        : undefined,
      city: input.city,
      address: input.address,
      poojaDate: input.poojaDate,
      poojaTime,
      muhuratSlot,
      status: "pending_payment",
      selectedSamagri,
      pricing: {
        packagePrice,
        marketPrice: service.marketPrice,
        samagriCharges,
        additionalCharges: platformFee,
        ...(evaluation ? { couponCode: evaluation.code, couponDiscount, discountComponent: evaluation.component } : {}),
        finalAmount,
      },
      paymentStatus: "unpaid",
      bookingChannel: "online",
      bookingSource: "website",
      bookingPlatform: context.platform,
      checkoutLead: input.checkoutLeadId && isValidObjectId(input.checkoutLeadId) ? input.checkoutLeadId : null,
      timeline: [{ status: "pending_payment", note: "Booking created by customer on website" }],
      panditExecution: { reachedOtpHash: reachedOtp.hash, reachedOtpPlain: reachedOtp.plain },
    });
  } catch (err) {
    // The Muhurat seat was taken above — give it back if the booking itself
    // couldn't be saved, or the slot leaks capacity.
    if (muhuratSlot) {
      await MuhuratModel.updateOne(
        { _id: muhuratSlot.muhurat },
        { $inc: { "slots.$[slot].bookedCount": -1 } },
        { arrayFilters: [{ "slot._id": muhuratSlot.slotId }] },
      ).catch(() => undefined);
    }
    throw err;
  }

  if (evaluation) {
    try {
      await reserveCoupon({ evaluation, bookingId: booking._id, customerId, platform: context.platform, deviceHash: context.deviceHash });
    } catch (err) {
      // Someone else took the last use a moment ago: undo this booking rather than charge the full price.
      await BookingModel.deleteOne({ _id: booking._id });
      if (muhuratSlot) {
        await MuhuratModel.updateOne(
          { _id: muhuratSlot.muhurat },
          { $inc: { "slots.$[slot].bookedCount": -1 } },
          { arrayFilters: [{ "slot._id": muhuratSlot.slotId }] },
        ).catch(() => undefined);
      }
      throw err;
    }
  }

  if (input.checkoutLeadId) {
    await markCheckoutLeadConverted(input.checkoutLeadId, booking).catch((err) => {
      logger.error("Failed to link checkout lead to booking", { message: err instanceof Error ? err.message : err });
    });
  }

  await createNotification({
    type: "booking",
    title: "New booking created",
    message: `${input.customer.name} booked "${service.name}" for ₹${finalAmount.toLocaleString("en-IN")}`,
    link: `/admin/bookings/${booking._id}`,
  });

  await notifyBookingEvent(booking, "created");

  return booking;
}
