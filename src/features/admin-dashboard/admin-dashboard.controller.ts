import type { Request, Response } from "express";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { BookingModel } from "../../models/booking.model.js";
import { CustomerModel } from "../../models/customer.model.js";
import { PanditModel } from "../../models/pandit.model.js";
import { PanditApplicationModel } from "../../models/pandit-application.model.js";
import { PoojaModel } from "../../models/pooja.model.js";
import { AuditLogModel } from "../../models/audit-log.model.js";
import { HomeLeadModel } from "../../models/home-lead.model.js";
import { CrmInquiryModel } from "../../models/crm-inquiry.model.js";
import { PERMISSIONS, roleHasPermission } from "../../lib/permissions.js";

const ACTIVE_BOOKING_STATUSES = [
  "payment_received",
  "booking_confirmed",
  "pandit_assignment_pending",
  "pandit_assigned",
  "pandit_accepted",
  "pandit_on_the_way",
  "pooja_started",
];

export const getDashboardStats = asyncHandler(async (_req: Request, res: Response) => {
  const [
    totalBookings,
    activeBookings,
    completedBookings,
    totalCustomers,
    totalPandits,
    verifiedPandits,
    pendingApplications,
    PublishedPoojas,
    revenueAgg,
    recentBookings,
    recentAuditLogs,
  ] = await Promise.all([
    BookingModel.countDocuments(),
    BookingModel.countDocuments({ status: { $in: ACTIVE_BOOKING_STATUSES } }),
    BookingModel.countDocuments({ status: { $in: ["pooja_completed", "closed"] } }),
    CustomerModel.countDocuments(),
    PanditModel.countDocuments(),
    PanditModel.countDocuments({ verificationStatus: "verified" }),
    PanditApplicationModel.countDocuments({ status: "pending" }),
    PoojaModel.countDocuments({ status: "published" }),
    BookingModel.aggregate([
      { $unwind: "$payments" },
      { $match: { "payments.status": "success" } },
      { $group: { _id: null, total: { $sum: "$payments.amount" } } },
    ]),
    BookingModel.find().sort({ createdAt: -1 }).limit(8).populate("pooja", "name").populate("festival", "name"),
    AuditLogModel.find().sort({ createdAt: -1 }).limit(8),
  ]);

  sendSuccess(res, {
    stats: {
      totalBookings,
      activeBookings,
      completedBookings,
      totalCustomers,
      totalPandits,
      verifiedPandits,
      pendingApplications,
      PublishedPoojas,
      totalRevenue: revenueAgg[0]?.total ?? 0,
    },
    recentBookings,
    recentAuditLogs,
  });
});

// CRM enquiries keep createdAt as a string: new ones end in "Z" (UTC) but older ones have no
// zone ("2026-10-07T14:29:57.821", IST wall clock). So read a day-wide window and compare as real dates.
async function countRecentInquiries(since: Date): Promise<number> {
  const windowStart = new Date(since.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rows = await CrmInquiryModel.find({ createdAt: { $gte: windowStart } }).select("createdAt").lean();
  return rows.filter((r) => {
    const raw = String(r.createdAt);
    const at = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}+05:30`);
    return at.getTime() >= since.getTime();
  }).length;
}

/**
 * Sidebar badges: how many bookings, enquiries and homepage leads arrived in the
 * last 24 hours. A tab the admin has no permission for comes back as null.
 */
export const getSidebarCounts = asyncHandler(async (req: Request, res: Response) => {
  const perms = req.admin!.permissions;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [bookings, enquiries, homeLeads, awaitingPayment] = await Promise.all([
    roleHasPermission(perms, PERMISSIONS.BOOKINGS_VIEW) ? BookingModel.countDocuments({ createdAt: { $gte: since } }) : null,
    roleHasPermission(perms, PERMISSIONS.CRM_VIEW) ? countRecentInquiries(since) : null,
    roleHasPermission(perms, PERMISSIONS.CONSULTATIONS_MANAGE) ? HomeLeadModel.countDocuments({ createdAt: { $gte: since } }) : null,
    // Not limited to 24 hours: every online checkout still waiting for its payment.
    roleHasPermission(perms, PERMISSIONS.BOOKINGS_VIEW) ? BookingModel.countDocuments({ status: "pending_payment", paymentStatus: "unpaid" }) : null,
  ]);
  sendSuccess(res, { since: since.toISOString(), bookings, enquiries, homeLeads, awaitingPayment });
});
