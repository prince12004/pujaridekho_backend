import type { Request, Response } from "express";
import { isValidObjectId, type Model } from "mongoose";
import { ApiError } from "./api-error.js";
import { asyncHandler } from "./async-handler.js";
import { sendSuccess } from "./api-response.js";
import { recordAuditLog } from "./audit.js";

type Doc = Record<string, unknown>;

/**
 * Permanent delete for a simple admin record: optional safeguard, then a copy
 * of the record is kept in the audit log.
 */
export function adminDeleteHandler(options: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model: Model<any>;
  entityType: string;
  label: (doc: Doc) => string;
  /** Return why the record must be kept, or null if it may go. */
  blockedBy?: (doc: Doc) => Promise<string | null> | string | null;
}) {
  return asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const found = isValidObjectId(id) ? await options.model.findById(id).lean() : null;
    if (!found) throw ApiError.notFound(`${options.entityType} not found`);
    const doc = found as Doc;
    const reason = await options.blockedBy?.(doc);
    if (reason) throw ApiError.conflict(reason);
    await options.model.deleteOne({ _id: id });
    const before = { ...doc };
    delete before.passwordHash;
    await recordAuditLog(req, req.admin!, {
      action: "delete",
      entityType: options.entityType,
      entityId: id,
      description: `Deleted ${options.entityType} ${options.label(doc)}`,
      before,
    });
    sendSuccess(res, { deleted: true });
  });
}
