import { HomeLeadModel } from "../../models/home-lead.model.js";
import { adminDeleteHandler } from "../../lib/admin-delete.js";
import { Router } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import { getHomeLeads } from "./admin-leads.controller.js";

export const adminLeadsRouter = Router();

adminLeadsRouter.use(requireAdminAuth, requirePermission(PERMISSIONS.CONSULTATIONS_MANAGE));

adminLeadsRouter.get("/", getHomeLeads);
adminLeadsRouter.delete(
  "/:id",
  adminDeleteHandler({ model: HomeLeadModel, entityType: "website lead", label: (d) => `of ${d.name} (${d.mobile})` }),
);
