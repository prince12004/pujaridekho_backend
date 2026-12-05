import { Router } from "express";
import { PERMISSIONS } from "../../lib/permissions.js";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import {
  getBookings,
  getExport,
  getOverview,
  getPanditLedger,
  getSettlements,
  postSettlement,
} from "./admin-pandit-collections.controller.js";

export const adminPanditCollectionsRouter = Router();

adminPanditCollectionsRouter.use(requireAdminAuth);
adminPanditCollectionsRouter.get("/overview", requirePermission(PERMISSIONS.FINANCE_VIEW), getOverview);
adminPanditCollectionsRouter.get("/bookings", requirePermission(PERMISSIONS.FINANCE_VIEW), getBookings);
adminPanditCollectionsRouter.get("/settlements", requirePermission(PERMISSIONS.FINANCE_VIEW), getSettlements);
adminPanditCollectionsRouter.get("/export", requirePermission(PERMISSIONS.FINANCE_VIEW), getExport);
adminPanditCollectionsRouter.post("/settlements", requirePermission(PERMISSIONS.FINANCE_MANAGE), postSettlement);
adminPanditCollectionsRouter.get("/:panditId", requirePermission(PERMISSIONS.FINANCE_VIEW), getPanditLedger);
