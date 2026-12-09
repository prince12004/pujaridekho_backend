import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../lib/api-error.js";

/** A small per-process limiter keyed by customer (or IP): `max` requests per `windowMs`. */
export function simpleRateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    const key = req.customer?.id ?? req.ip ?? "unknown";
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (++entry.count > max) return next(new ApiError(429, "Too many attempts. Please wait a minute and try again."));
    next();
  };
}
