import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { requireAdminAuth, requirePermission } from "../../middlewares/admin-auth.js";
import { requireShopAuth } from "../../middlewares/shop-auth.js";
import { simpleRateLimit } from "../../middlewares/simple-rate-limit.js";
import { PERMISSIONS } from "../../lib/permissions.js";
import { upload } from "../../lib/upload.js";
import { ApiError } from "../../lib/api-error.js";
import * as c from "./pandit-store.controller.js";

// Mounted inside the pandit app router, which already requires a pandit login: /api/v1/pandit/store/*
export const panditStoreRouter = Router();
panditStoreRouter.get("/categories", c.getCategories);
panditStoreRouter.get("/products", c.getProducts);
panditStoreRouter.get("/products/:id", c.getProduct);
panditStoreRouter.post("/orders", c.postOrder);
panditStoreRouter.get("/orders", c.getOrders);
panditStoreRouter.get("/orders/:id", c.getOrder);
panditStoreRouter.post("/orders/:id/verify-payment", c.postVerifyPayment);
panditStoreRouter.post("/orders/:id/pay", c.postRetryPayment);
panditStoreRouter.post("/orders/:id/cancel", c.postCancelOrder);

function productImageUpload(req: Request, res: Response, next: NextFunction) {
  upload.single("image")(req, res, (error: unknown) => {
    if (!error) return next();
    const e = error as { code?: string; message?: string };
    next(ApiError.badRequest(e.code === "LIMIT_FILE_SIZE" ? "Image must be 5 MB or smaller." : (e.message ?? "Invalid image upload.")));
  });
}

// /api/v1/admin/store/*
export const adminStoreRouter = Router();
adminStoreRouter.use(requireAdminAuth, requirePermission(PERMISSIONS.ECOMMERCE_MANAGE));
adminStoreRouter.get("/products", c.adminGetProducts);
adminStoreRouter.post("/products", c.adminPostProduct);
adminStoreRouter.put("/products/:id", c.adminPutProduct);
adminStoreRouter.delete("/products/:id", c.adminDeleteProduct);
adminStoreRouter.post("/products/:id/image", productImageUpload, c.adminPostProductImage);
adminStoreRouter.get("/categories", c.adminGetCategories);
adminStoreRouter.post("/categories", c.adminPostCategory);
adminStoreRouter.delete("/categories/:id", c.adminDeleteCategory);
adminStoreRouter.get("/orders", c.adminGetOrders);
adminStoreRouter.patch("/orders/:id", c.adminPatchOrder);
adminStoreRouter.get("/shops", c.adminGetShops);
adminStoreRouter.post("/shops", c.adminPostShop);
adminStoreRouter.post("/shops/:id/rotate-key", c.adminRotateShopKey);
adminStoreRouter.patch("/shops/:id", c.adminPatchShop);

// /api/v1/shop/*  (partner shopkeeper)
export const shopRouter = Router();
shopRouter.use(simpleRateLimit(60, 60_000), requireShopAuth);
shopRouter.post("/redeem", c.shopRedeem);
