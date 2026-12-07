import { searchPattern } from "../../lib/search-regex.js";
import bcrypt from "bcryptjs";
import { ApiError } from "../../lib/api-error.js";
import { PanditModel } from "../../models/pandit.model.js";
import { PanditApplicationModel } from "../../models/pandit-application.model.js";
import { BookingModel } from "../../models/booking.model.js";
import { PanditContactModel } from "../../models/pandit-contact.model.js";

export interface ListPanditsQuery {
  page?: number;
  limit?: number;
  search?: string;
  city?: string;
  verificationStatus?: string;
}

export async function listPandits(query: ListPanditsQuery) {
  const page = query.page && query.page > 0 ? query.page : 1;
  const limit = query.limit && query.limit > 0 ? query.limit : 20;

  const filter: Record<string, unknown> = {};
  if (query.city) filter.cities = query.city;
  if (query.verificationStatus) filter.verificationStatus = query.verificationStatus;
  if (query.search) filter.fullName = { $regex: searchPattern(query.search), $options: "i" };

  const [items, total] = await Promise.all([
    PanditModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    PanditModel.countDocuments(filter),
  ]);

  return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
}

/** Number of uploaded phone contacts per pandit, for the pandits list. */
export async function contactCountsFor(panditIds: unknown[]) {
  const rows = await PanditContactModel.aggregate([
    { $match: { pandit: { $in: panditIds } } },
    { $group: { _id: "$pandit", n: { $sum: 1 } } },
  ]);
  return new Map<string, number>(rows.map((r) => [String(r._id), r.n as number]));
}

function contactFilter(panditId: string, search?: string) {
  const filter: Record<string, unknown> = { pandit: panditId };
  const term = search?.trim();
  if (term) {
    const digits = term.replace(/\D/g, "");
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [{ name: { $regex: escaped, $options: "i" } }, ...(digits.length >= 3 ? [{ mobile: { $regex: digits } }] : [])];
  }
  return filter;
}

/** Contacts the pandit's app uploaded (name + mobile + when), newest first. */
export async function listPanditContacts(panditId: string, query: { page?: number; limit?: number; search?: string }) {
  await getPanditById(panditId);
  const page = query.page && query.page > 0 ? query.page : 1;
  const limit = Math.min(100, query.limit && query.limit > 0 ? query.limit : 25);
  const filter = contactFilter(panditId, query.search);
  const [rows, total, overall, last] = await Promise.all([
    PanditContactModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PanditContactModel.countDocuments(filter),
    PanditContactModel.countDocuments({ pandit: panditId }),
    PanditContactModel.findOne({ pandit: panditId }).sort({ createdAt: -1 }).select("createdAt").lean(),
  ]);
  return {
    items: rows.map((c) => ({ id: String(c._id), name: c.name, mobile: c.mobile, uploadedAt: (c.createdAt as Date).toISOString() })),
    total,
    totalSaved: overall,
    lastUploadedAt: last ? (last.createdAt as Date).toISOString() : null,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** All of a pandit's contacts as CSV text (Name, Mobile, Uploaded at). */
export async function panditContactsCsv(panditId: string) {
  const rows = await PanditContactModel.find({ pandit: panditId }).sort({ name: 1 }).lean();
  // A leading = + - @ would be run as a formula by Excel / Sheets — neutralise it.
  const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  const lines = ["Name,Mobile,Uploaded at", ...rows.map((c) => [cell(c.name), cell(c.mobile), cell((c.createdAt as Date).toISOString())].join(","))];
  return { csv: lines.join("\r\n") + "\r\n", count: rows.length };
}

export async function deletePanditContact(panditId: string, contactId: string) {
  await getPanditById(panditId);
  const result = await PanditContactModel.deleteOne({ _id: contactId, pandit: panditId });
  if (result.deletedCount === 0) throw ApiError.notFound("Pandit contact not found");
  return { deletedCount: result.deletedCount };
}

export async function deletePanditContacts(panditId: string) {
  await getPanditById(panditId);
  const result = await PanditContactModel.deleteMany({ pandit: panditId });
  return { deletedCount: result.deletedCount };
}

export async function getPanditById(id: string) {
  const pandit = await PanditModel.findById(id);
  if (!pandit) throw ApiError.notFound("Pandit not found");
  return pandit;
}

export async function createPandit(input: Record<string, unknown>) {
  return PanditModel.create(input);
}

export async function updatePandit(id: string, input: Record<string, unknown>) {
  const pandit = await getPanditById(id);
  Object.assign(pandit, input);
  await pandit.save();
  return pandit;
}

export async function deletePandit(id: string) {
  const pandit = await getPanditById(id);
  await pandit.deleteOne();
}

// Bootstraps/resets a pandit's pujaripandit_app login credentials. The
// Pandit model has no self-service signup — an admin sets the initial
// password here (or resets it if the pandit loses access); the app's own
// forgot-password OTP flow (pandit-auth feature) covers self-service resets
// afterward.
export async function setPanditPassword(id: string, password: string) {
  const pandit = await getPanditById(id);
  pandit.passwordHash = await bcrypt.hash(password, 10);
  await pandit.save();
  return pandit;
}

export interface PanditBookingsQuery {
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

// Bookings/refunds don't represent real jobs on a pandit's schedule, so a
// pandit's date-wise "booked jobs" excludes those two statuses; every other
// status (including pending states) is still a real job on their plate.
const PANDIT_SCHEDULE_EXCLUDED_STATUSES = ["cancelled", "refunded"];

export async function listPanditBookings(panditId: string, query: PanditBookingsQuery) {
  await getPanditById(panditId);

  const page = query.page && query.page > 0 ? query.page : 1;
  const limit = query.limit && query.limit > 0 ? query.limit : 50;

  const filter: Record<string, unknown> = {
    pandit: panditId,
    status: { $nin: PANDIT_SCHEDULE_EXCLUDED_STATUSES },
  };
  const dateRange: Record<string, Date> = {};
  if (query.from) dateRange.$gte = new Date(query.from);
  if (query.to) dateRange.$lte = new Date(query.to);
  if (Object.keys(dateRange).length > 0) filter.poojaDate = dateRange;

  const [items, total] = await Promise.all([
    BookingModel.find(filter)
      .populate("customer", "name mobile email")
      .populate("pooja", "name slug")
      .populate("pandit", "fullName mobile")
      .sort({ poojaDate: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    BookingModel.countDocuments(filter),
  ]);

  return { items, total, page, limit, totalPages: Math.ceil(total / limit) };
}

export async function listPanditApplications(status?: string) {
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  return PanditApplicationModel.find(filter).sort({ createdAt: -1 });
}

export async function getPanditApplicationById(id: string) {
  const application = await PanditApplicationModel.findById(id);
  if (!application) throw ApiError.notFound("Pandit application not found");
  return application;
}

export async function updatePanditApplication(id: string, input: Record<string, unknown>) {
  const application = await getPanditApplicationById(id);
  Object.assign(application, input);
  await application.save();
  return application;
}

export async function convertApplicationToPandit(id: string) {
  const application = await getPanditApplicationById(id);
  if (application.convertedPandit) {
    throw ApiError.conflict("This application has already been converted to a pandit profile");
  }

  const pandit = await PanditModel.create({
    fullName: application.fullName,
    mobile: application.mobile,
    email: application.email,
    cities: application.city ? [application.city] : [],
    specializations: application.specialization ? [application.specialization] : [],
    verificationStatus: "documents_pending",
  });

  application.convertedPandit = pandit._id;
  application.status = "approved";
  await application.save();

  return { pandit, application };
}
