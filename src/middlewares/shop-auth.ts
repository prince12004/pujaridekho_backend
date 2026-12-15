import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../lib/api-error.js";
import { PanditStoreShopModel } from "../models/pandit-store.model.js";
import { hashShopKey } from "../features/pandit-store/pandit-store.service.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      shop?: { id: string; name: string };
    }
  }
}

/** Partner-shop login: `X-Shop-Key: psk_...` (or `Authorization: Bearer psk_...`). Separate from admin, pandit and customer auth. */
export async function requireShopAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    const key = (req.headers["x-shop-key"] as string | undefined) ?? (header?.startsWith("Bearer ") ? header.slice(7) : undefined);
    if (!key) throw ApiError.unauthorized("Shop key required");
    const shop = await PanditStoreShopModel.findOne({ keyHash: hashShopKey(key), isActive: true });
    if (!shop) throw ApiError.unauthorized("Invalid shop key");
    req.shop = { id: shop._id.toString(), name: shop.name };
    next();
  } catch (err) {
    next(err instanceof ApiError ? err : ApiError.unauthorized("Invalid shop key"));
  }
}
