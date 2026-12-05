import type { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/async-handler.js";
import { sendSuccess } from "../../lib/api-response.js";
import { recordAuditLog } from "../../lib/audit.js";
import {
  asCollectionView,
  createCollectionSettlement,
  ensurePanditId,
  exportCollectionReport,
  getCollectionBookings,
  getCollectionOverview,
  getCollectionSettlements,
  getPanditCollectionLedger,
} from "./admin-pandit-collections.service.js";

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Use a real calendar date.")
  .optional();
const baseFiltersSchema = z.object({
  panditId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  panditName: z.string().max(100).optional(),
  pujaName: z.string().max(100).optional(),
  bookingId: z.string().max(100).optional(),
  from: dateSchema,
  to: dateSchema,
  paymentType: z.enum(["all", "online", "offline"]).optional(),
  status: z.enum(["all", "pending", "partially_settled", "settled"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  view: z.enum(["all", "online", "offline", "settlements"]).optional(),
});
const filtersSchema = baseFiltersSchema.refine((filters) => !filters.from || !filters.to || filters.from <= filters.to, {
  path: ["to"],
  message: "End date must be on or after the start date.",
});

export const getOverview = asyncHandler(async (req: Request, res: Response) => {
  const filters = filtersSchema.parse(req.query);
  sendSuccess(res, await getCollectionOverview({ ...filters, view: asCollectionView(filters.view) }));
});

export const getBookings = asyncHandler(async (req: Request, res: Response) => {
  const filters = filtersSchema.parse(req.query);
  sendSuccess(res, await getCollectionBookings({ ...filters, view: asCollectionView(filters.view) }));
});

export const getPanditLedger = asyncHandler(async (req: Request, res: Response) => {
  const filters = filtersSchema.parse(req.query);
  sendSuccess(
    res,
    await getPanditCollectionLedger(ensurePanditId(req.params.panditId), {
      ...filters,
      view: asCollectionView(filters.view),
    }),
  );
});

export const getSettlements = asyncHandler(async (req: Request, res: Response) => {
  const filters = filtersSchema.parse(req.query);
  sendSuccess(res, await getCollectionSettlements(filters));
});

const settlementSchema = z.object({
  panditId: z.string().regex(/^[a-f\d]{24}$/i),
  amount: z.number().positive().finite(),
  method: z.enum(["upi", "cash", "net_banking", "bank_transfer", "card", "other"]),
  transactionRef: z.string().trim().max(120).optional(),
  remarks: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().uuid(),
  settlementDate: dateSchema,
});

export const postSettlement = asyncHandler(async (req: Request, res: Response) => {
  const input = settlementSchema.parse(req.body);
  const settlement = await createCollectionSettlement(input, req.admin!.id);
  await recordAuditLog(req, req.admin!, {
    action: "create",
    entityType: "PanditSettlement",
    entityId: settlement._id.toString(),
    description: `Recorded ₹${settlement.amount.toFixed(2)} settlement for pandit ${input.panditId}`,
    after: settlement,
  });
  sendSuccess(res, settlement, "Settlement recorded", 201);
});

export const getExport = asyncHandler(async (req: Request, res: Response) => {
  const { format, ...query } = baseFiltersSchema
    .extend({ format: z.enum(["xls", "pdf"]) })
    .refine((filters) => !filters.from || !filters.to || filters.from <= filters.to, {
      path: ["to"],
      message: "End date must be on or after the start date.",
    })
    .parse(req.query);
  const report = await exportCollectionReport({ ...query, format, view: asCollectionView(query.view) });
  await recordAuditLog(req, req.admin!, {
    action: "export",
    entityType: "PanditCollections",
    description: `Exported ${format.toUpperCase()} pandit collection report`,
  });
  res.setHeader("Content-Type", report.contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${report.filename}"`);
  res.send(report.body);
});
