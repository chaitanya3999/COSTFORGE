import crypto from "node:crypto";

import argon2 from "argon2";
import jwt from "jsonwebtoken";

import { config } from "../config.ts";

export interface AccessTokenPayload {
  sub: string;
  cid: string | null;
  role: string;
  type: "access";
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function createAccessToken(payload: Omit<AccessTokenPayload, "type">): string {
  return jwt.sign({ ...payload, type: "access" }, config.JWT_SECRET_KEY, {
    algorithm: "HS256",
    expiresIn: `${config.ACCESS_TOKEN_EXPIRE_MINUTES}m`,
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, config.JWT_SECRET_KEY, {
    algorithms: ["HS256"],
  }) as Partial<AccessTokenPayload>;
  if (!decoded.sub || !decoded.role || decoded.type !== "access") {
    throw new Error("Invalid access token payload");
  }
  return decoded as AccessTokenPayload;
}

export function generateRefreshToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(48).toString("base64url");
  return { raw, hash: hashRefreshToken(raw) };
}

export function hashRefreshToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(windowSeconds = 60) {
    this.windowMs = windowSeconds * 1000;
  }

  allow(key: string, maxRequests: number): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const list = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (list.length >= maxRequests) {
      this.buckets.set(key, list);
      return false;
    }
    list.push(now);
    this.buckets.set(key, list);
    return true;
  }
}

export const loginRateLimiter = new SlidingWindowRateLimiter(60);
