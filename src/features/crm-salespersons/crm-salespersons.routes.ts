import { CrmInquiryModel } from "../../models/crm-inquiry.model.js";
import { SalesPersonModel } from "../../models/sales-person.model.js";
import { recordAuditLog } from "../../lib/audit.js";
import { ApiError } from "../../lib/api-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { asyncHandler } from "../../lib/async-handler.js";
import { Router } from "express";
import { requireCrmAdmin, requireCrmAuth, requireCrmFullAccess, blockSuperadminMutations } from "../../middlewares/crm-auth.js";
import { getSalesPeople, postSalesPerson, putSalesPerson } from "./crm-salespersons.controller.js";

export const crmSalespersonsRouter = Router();

crmSalespersonsRouter.use(requireCrmAuth, blockSuperadminMutations);

crmSalespersonsRouter.get("/", requireCrmFullAccess, getSalesPeople);
crmSalespersonsRouter.post("/", requireCrmAdmin, postSalesPerson);
crmSalespersonsRouter.put("/:id", requireCrmAdmin, putSalesPerson);
crmSalespersonsRouter.delete(
  "/:id",
  requireCrmAdmin,
  asyncHandler(async (req, res) => {
    const person = await SalesPersonModel.findOne({ id: req.params.id });
    if (!person) throw ApiError.notFound("Salesperson not found");
    const assigned = await CrmInquiryModel.countDocuments({ assignedTo: person.id });
    if (assigned) throw ApiError.conflict(`${person.name} still has ${assigned} enquiries. Reassign them first, or deactivate the account.`);
    await person.deleteOne();
    if (req.crmAdmin) {
      await recordAuditLog(req, req.crmAdmin, { action: "delete", entityType: "salesperson", entityId: person.id, description: `Deleted salesperson ${person.name}` });
    }
    sendSuccess(res, { deleted: true });
  }),
);
