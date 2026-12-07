import { recordAuditLog } from "../../lib/audit.js";
import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { ApiError } from "../../lib/api-error.js";
import {
  assignPandit,
  convertInquiry,
  assignPanditToEvent,
  bulkSync,
  createInquiry,
  deleteInquiry,
  getInquiry,
  getPanditSchedule,
  getStats,
  InquiryConflictError,
  listInquiries,
  syncWebsiteBookings,
  updateInquiry,
  getCrmAvailability,
  listCrmPandits,
} from "./crm-inquiries.service.js";

export const getInquiriesList = asyncHandler(async (req: Request, res: Response) => {
  const result = await listInquiries(req);
  sendSuccess(res, result);
});

export const getInquiryById = asyncHandler(async (req: Request, res: Response) => {
  const result = await getInquiry(req, req.params.id);
  sendSuccess(res, result);
});

export const postInquiry = asyncHandler(async (req: Request, res: Response) => {
  const result = await createInquiry(req, req.body as Record<string, unknown>);
  sendSuccess(res, result, undefined, 201);
});

export const putInquiry = asyncHandler(async (req: Request, res: Response) => {
  try {
    const result = await updateInquiry(req, req.params.id, req.body as Record<string, unknown>);
    sendSuccess(res, result);
  } catch (err) {
    if (err instanceof InquiryConflictError) {
      // Flat `current` field (not nested under `data`) to match the
      // original CRM API's 409 body, which the Flutter app's
      // ConflictException expects as-is.
      res.status(409).json({ success: false, message: err.message, current: err.current });
      return;
    }
    throw err;
  }
});

export const deleteInquiryById = asyncHandler(async (req: Request, res: Response) => {
  const removed = await deleteInquiry(req.params.id);
  if (req.crmAdmin) {
    await recordAuditLog(req, req.crmAdmin, {
      action: "delete",
      entityType: "enquiry",
      entityId: req.params.id,
      description: `Deleted enquiry of ${removed.clientName}`,
      before: removed,
    });
  }
  sendSuccess(res, { deleted: true });
});

export const postConvertInquiry = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await convertInquiry(req, req.params.id));
});

const assignPanditSchema = z.object({
  panditId: z.string().min(1, "panditId is required"),
  panditName: z.string().min(1, "panditName is required"),
  // Accepted but ignored — old app builds still send it, the slot system
  // itself is gone (no reservation, no clash-check).
  slot: z.string().optional(),
});

export const postAssignPandit = asyncHandler(async (req: Request, res: Response) => {
  const input = assignPanditSchema.parse(req.body);
  const result = await assignPandit(req, req.params.id, input);
  sendSuccess(res, result);
});

export const postAssignPanditToEvent = asyncHandler(async (req: Request, res: Response) => {
  const input = assignPanditSchema.parse(req.body);
  const result = await assignPanditToEvent(req, req.params.id, req.params.eventId, input);
  sendSuccess(res, result);
});

const statsQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD").optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD").optional(),
});

export const getStatsHandler = asyncHandler(async (req: Request, res: Response) => {
  const range = statsQuerySchema.parse(req.query);
  const result = await getStats(req, range);
  sendSuccess(res, result);
});

export const postBulkSync = asyncHandler(async (req: Request, res: Response) => {
  if (!Array.isArray(req.body)) throw ApiError.badRequest("Expected array");
  const result = await bulkSync(req, req.body as Array<Record<string, unknown>>);
  sendSuccess(res, result);
});

export const getWebsiteBookingsSync = asyncHandler(async (req: Request, res: Response) => {
  const result = await syncWebsiteBookings(req.query.since ? String(req.query.since) : undefined);
  sendSuccess(res, result);
});

export const getInquiryPandits = asyncHandler(async (_req: Request, res: Response) => {
  sendSuccess(res, await listCrmPandits());
});

const dateQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
});

export const getInquiryPanditAvailability = asyncHandler(async (req: Request, res: Response) => {
  const { date } = dateQuerySchema.parse(req.query);
  sendSuccess(res, await getCrmAvailability(date));
});

export const getInquiryPanditSchedule = asyncHandler(async (req: Request, res: Response) => {
  const { date } = dateQuerySchema.parse(req.query);
  sendSuccess(res, await getPanditSchedule(date));
});
