import { PanditApplicationModel } from "../../models/pandit-application.model.js";
import { adminDeleteHandler } from "../../lib/admin-delete.js";
import { Router } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import {
  getPandits,
  getPanditContacts,
  exportPanditContacts,
  removePanditContact,
  removePanditContacts,
  getPandit,
  postPandit,
  patchPandit,
  removePandit,
  getApplications,
  getApplication,
  patchApplication,
  postConvertApplication,
  getPanditBookings,
  postPanditPassword,
} from "./admin-pandits.controller.js";

export const adminPanditsRouter = Router();

adminPanditsRouter.use(requireAdminAuth);

adminPanditsRouter.get("/applications", requirePermission(PERMISSIONS.PANDIT_APPLICATIONS_MANAGE), getApplications);
adminPanditsRouter.get("/applications/:id", requirePermission(PERMISSIONS.PANDIT_APPLICATIONS_MANAGE), getApplication);
adminPanditsRouter.delete(
  "/applications/:id",
  requirePermission(PERMISSIONS.PANDIT_APPLICATIONS_MANAGE),
  adminDeleteHandler({ model: PanditApplicationModel, entityType: "pandit application", label: (d) => `of ${d.fullName}` }),
);
adminPanditsRouter.patch("/applications/:id", requirePermission(PERMISSIONS.PANDIT_APPLICATIONS_MANAGE), patchApplication);
adminPanditsRouter.post(
  "/applications/:id/convert",
  requirePermission(PERMISSIONS.PANDIT_APPLICATIONS_MANAGE),
  postConvertApplication,
);

adminPanditsRouter.get("/", requirePermission(PERMISSIONS.PANDITS_VIEW), getPandits);
adminPanditsRouter.get("/:id/contacts", requirePermission(PERMISSIONS.PANDIT_CONTACTS_VIEW), getPanditContacts);
adminPanditsRouter.get("/:id/contacts/export", requirePermission(PERMISSIONS.PANDIT_CONTACTS_VIEW), exportPanditContacts);
adminPanditsRouter.delete("/:id/contacts/:contactId", requirePermission(PERMISSIONS.PANDITS_MANAGE), removePanditContact);
adminPanditsRouter.delete("/:id/contacts", requirePermission(PERMISSIONS.PANDITS_MANAGE), removePanditContacts);
adminPanditsRouter.get("/:panditId/bookings", requirePermission(PERMISSIONS.PANDITS_VIEW), getPanditBookings);
adminPanditsRouter.get("/:id", requirePermission(PERMISSIONS.PANDITS_VIEW), getPandit);
adminPanditsRouter.post("/", requirePermission(PERMISSIONS.PANDITS_MANAGE), postPandit);
adminPanditsRouter.patch("/:id", requirePermission(PERMISSIONS.PANDITS_MANAGE), patchPandit);
adminPanditsRouter.delete("/:id", requirePermission(PERMISSIONS.PANDITS_MANAGE), removePandit);
adminPanditsRouter.post("/:id/password", requirePermission(PERMISSIONS.PANDITS_MANAGE), postPanditPassword);
