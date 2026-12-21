import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { recordAuditLog } from "../../lib/audit.js";
import { PANDIT_VERIFICATION_STATUSES } from "../../models/pandit.model.js";
import { PERMISSIONS, roleHasPermission } from "../../lib/permissions.js";
import {
  contactCountsFor,
  convertApplicationToPandit,
  createPandit,
  deletePanditContact,
  deletePanditContacts,
  deletePandit,
  getPanditApplicationById,
  getPanditById,
  listPandits,
  listPanditContacts,
  panditContactsCsv,
  listPanditApplications,
  listPanditBookings,
  setPanditPassword,
  updatePandit,
  updatePanditApplication,
} from "./admin-pandits.service.js";

const bankDetailsSchema = z.object({
  accountHolderName: z.string().optional(),
  accountNumber: z.string().optional(),
  ifsc: z.string().optional(),
});

const panditSchema = z.object({
  photo: z.string().optional(),
  fullName: z.string().min(1),
  mobile: z.string().min(1),
  alternateMobile: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  dob: z.coerce.date().optional(),
  gender: z.enum(["male", "female", "other"]).optional(),
  experienceYears: z.number().min(0).optional(),
  bio: z.string().optional(),
  languages: z.array(z.string()).optional(),
  qualifications: z.array(z.string()).optional(),
  specializations: z.array(z.string()).optional(),
  cities: z.array(z.string()).optional(),
  serviceAreas: z.array(z.string()).optional(),
  address: z.string().optional(),
  idProofUrl: z.string().optional(),
  certificates: z.array(z.string()).optional(),
  bankDetails: bankDetailsSchema.optional(),
  upiId: z.string().optional(),
  commissionPercent: z.number().min(0).max(100).optional(),
  availabilityNotes: z.string().optional(),
  verificationStatus: z.enum(PANDIT_VERIFICATION_STATUSES).optional(),
  accountStatus: z.enum(["active", "inactive"]).optional(),
  featured: z.boolean().optional(),
  isTest: z.boolean().optional(),
  displayOrder: z.number().int().min(1).nullable().optional(),
  adminNotes: z.string().optional(),
  rating: z.number().min(0).max(5).optional(),
  completedPoojas: z.number().min(0).optional(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  search: z.string().optional(),
  city: z.string().optional(),
  verificationStatus: z.string().optional(),
});

export const getPandits = asyncHandler(async (req: Request, res: Response) => {
  const query = listQuerySchema.parse(req.query);
  const result = await listPandits(query);
  // Contact counts only for admins who may see the contacts.
  if (roleHasPermission(req.admin!.permissions, PERMISSIONS.PANDIT_CONTACTS_VIEW)) {
    const counts = await contactCountsFor(result.items.map((p) => p._id));
    return sendSuccess(res, { ...result, items: result.items.map((p) => ({ ...p.toObject(), contactCount: counts.get(String(p._id)) ?? 0 })) });
  }
  sendSuccess(res, result);
});

const contactsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().max(100).optional(),
});

export const getPanditContacts = asyncHandler(async (req: Request, res: Response) => {
  const query = contactsQuerySchema.parse(req.query);
  const result = await listPanditContacts(req.params.id, query);
  // One audit entry when the list is opened (not for every page turn or search keystroke).
  if (!query.search && (query.page ?? 1) === 1) {
    await recordAuditLog(req, req.admin!, {
      action: "view",
      entityType: "PanditContacts",
      entityId: req.params.id,
      description: `Viewed the ${result.totalSaved} uploaded phone contacts of pandit ${req.params.id}`,
    });
  }
  sendSuccess(res, result);
});

export const exportPanditContacts = asyncHandler(async (req: Request, res: Response) => {
  const pandit = await getPanditById(req.params.id);
  const { csv, count } = await panditContactsCsv(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "export",
    entityType: "PanditContacts",
    entityId: req.params.id,
    description: `Exported ${count} phone contacts of pandit "${pandit.fullName}" as CSV`,
  });
  const safeName = pandit.fullName.replace(/^pandit\s+/i, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="pandit-${safeName}-contacts.csv"`);
  res.send("\uFEFF" + csv);
});

const contactIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid contact id");

export const removePanditContact = asyncHandler(async (req: Request, res: Response) => {
  const contactId = contactIdSchema.parse(req.params.contactId);
  const result = await deletePanditContact(req.params.id, contactId);
  await recordAuditLog(req, req.admin!, {
    action: "delete",
    entityType: "PanditContact",
    entityId: contactId,
    description: `Deleted an uploaded phone contact for pandit ${req.params.id}`,
  });
  sendSuccess(res, result, "Contact deleted");
});

export const removePanditContacts = asyncHandler(async (req: Request, res: Response) => {
  const result = await deletePanditContacts(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "delete",
    entityType: "PanditContacts",
    entityId: req.params.id,
    description: `Deleted ${result.deletedCount} uploaded phone contacts for pandit ${req.params.id}`,
  });
  sendSuccess(res, result, "Pandit contacts deleted");
});

export const getPandit = asyncHandler(async (req: Request, res: Response) => {
  const pandit = await getPanditById(req.params.id);
  sendSuccess(res, pandit);
});

export const postPandit = asyncHandler(async (req: Request, res: Response) => {
  const input = panditSchema.parse(req.body);
  const pandit = await createPandit(input);
  await recordAuditLog(req, req.admin!, {
    action: "create",
    entityType: "Pandit",
    entityId: pandit._id.toString(),
    description: `Created pandit "${pandit.fullName}"`,
    after: pandit,
  });
  sendSuccess(res, pandit, "Pandit created", 201);
});

export const patchPandit = asyncHandler(async (req: Request, res: Response) => {
  const input = panditSchema.partial().parse(req.body);
  const before = await getPanditById(req.params.id);
  const beforeSnapshot = before.toObject();
  const pandit = await updatePandit(req.params.id, input);
  await recordAuditLog(req, req.admin!, {
    action: "update",
    entityType: "Pandit",
    entityId: pandit._id.toString(),
    description: `Updated pandit "${pandit.fullName}"`,
    before: beforeSnapshot,
    after: pandit,
  });
  sendSuccess(res, pandit, "Pandit updated");
});

export const removePandit = asyncHandler(async (req: Request, res: Response) => {
  const pandit = await getPanditById(req.params.id);
  await deletePandit(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "delete",
    entityType: "Pandit",
    entityId: req.params.id,
    description: `Deleted pandit "${pandit.fullName}"`,
    before: pandit,
  });
  sendSuccess(res, null, "Pandit deleted");
});

const setPasswordSchema = z.object({ password: z.string().min(4) });

export const postPanditPassword = asyncHandler(async (req: Request, res: Response) => {
  const { password } = setPasswordSchema.parse(req.body);
  const pandit = await setPanditPassword(req.params.id, password);
  await recordAuditLog(req, req.admin!, {
    action: "update",
    entityType: "Pandit",
    entityId: pandit._id.toString(),
    description: `Set pujaripandit_app login password for "${pandit.fullName}"`,
  });
  sendSuccess(res, null, "Pandit app password set");
});

const panditBookingsQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

export const getPanditBookings = asyncHandler(async (req: Request, res: Response) => {
  const query = panditBookingsQuerySchema.parse(req.query);
  const result = await listPanditBookings(req.params.panditId, query);
  sendSuccess(res, result);
});

export const getApplications = asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const applications = await listPanditApplications(status);
  sendSuccess(res, applications);
});

export const getApplication = asyncHandler(async (req: Request, res: Response) => {
  const application = await getPanditApplicationById(req.params.id);
  sendSuccess(res, application);
});

const applicationUpdateSchema = z.object({
  status: z.enum(["pending", "under_review", "more_info_requested", "approved", "rejected"]).optional(),
  adminNotes: z.string().optional(),
});

export const patchApplication = asyncHandler(async (req: Request, res: Response) => {
  const input = applicationUpdateSchema.parse(req.body);
  const application = await updatePanditApplication(req.params.id, input);
  await recordAuditLog(req, req.admin!, {
    action: "update",
    entityType: "PanditApplication",
    entityId: application._id.toString(),
    description: `Updated pandit application for "${application.fullName}" to status ${application.status}`,
    after: application,
  });
  sendSuccess(res, application, "Application updated");
});

export const postConvertApplication = asyncHandler(async (req: Request, res: Response) => {
  const result = await convertApplicationToPandit(req.params.id);
  await recordAuditLog(req, req.admin!, {
    action: "convert",
    entityType: "PanditApplication",
    entityId: req.params.id,
    description: `Converted pandit application for "${result.application.fullName}" into a Pandit profile`,
    after: result.pandit,
  });
  sendSuccess(res, result, "Application converted to pandit profile", 201);
});
