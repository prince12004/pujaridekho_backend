import { WILDCARD_PERMISSION } from "../../lib/permissions.js";
import { OrderModel } from "../../models/order.model.js";
import { BookingModel } from "../../models/booking.model.js";
import { CustomerModel } from "../../models/customer.model.js";
import { adminDeleteHandler } from "../../lib/admin-delete.js";
import { Router } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import { getCustomers, getCustomer, postCustomer, patchCustomer } from "./admin-customers.controller.js";

export const adminCustomersRouter = Router();

adminCustomersRouter.use(requireAdminAuth, requirePermission(PERMISSIONS.CUSTOMERS_VIEW));

adminCustomersRouter.get("/", getCustomers);
adminCustomersRouter.get("/:id", getCustomer);
adminCustomersRouter.post("/", postCustomer);
adminCustomersRouter.patch("/:id", patchCustomer);
// Super Admin only, and never a customer who has history with us.
adminCustomersRouter.delete(
  "/:id",
  requirePermission(WILDCARD_PERMISSION),
  adminDeleteHandler({
    model: CustomerModel,
    entityType: "customer",
    label: (d) => `${d.name} (${d.mobile})`,
    blockedBy: async (d) => {
      const [bookings, orders] = await Promise.all([BookingModel.countDocuments({ customer: d._id }), OrderModel.countDocuments({ customer: d._id })]);
      if (!bookings && !orders) return null;
      return `${d.name} has ${bookings} booking(s) and ${orders} order(s), so the customer is kept for the records. Block them instead.`;
    },
  }),
);
