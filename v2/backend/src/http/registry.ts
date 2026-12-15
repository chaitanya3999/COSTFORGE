/**
 * Gate 3, 4 & 7: Typed Route Registry with Zod Validation, Per-Role Allowlist Response Schemas,
 * Role Metadata & Automatic OpenAPI 3.1 Generation.
 */

import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import type { ZodTypeAny } from "zod";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export interface RouteContract {
  method: HttpMethod;
  path: string;
  summary: string;
  tags: string[];
  /** Explicit roles allowed, or "public" for unauthenticated endpoints. */
  roles: "public" | string[];
  params?: ZodTypeAny;
  query?: ZodTypeAny;
  body?: ZodTypeAny;
  /** Per-role allowlist response schemas (Gate 4: replaces denylist redaction). */
  responses: Record<string, ZodTypeAny>;
  handler: RequestHandler;
}

const _registry: RouteContract[] = [];

export function getRegisteredRoutes(): readonly RouteContract[] {
  return _registry;
}

export function resetRegistryForTests(): void {
  _registry.length = 0;
}

export function registerRoute(
  app: Express,
  contract: RouteContract,
  ...middleware: RequestHandler[]
): void {
  if (!contract.responses || Object.keys(contract.responses).length === 0) {
    throw new Error(`Route ${contract.method.toUpperCase()} ${contract.path} must declare allowlist response schemas`);
  }
  if (contract.roles !== "public" && contract.roles.length === 0) {
    throw new Error(`Route ${contract.method.toUpperCase()} ${contract.path} must declare explicit roles`);
  }

  _registry.push(contract);

  const validateAndRun: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if (contract.params) {
      const parsed = contract.params.safeParse(req.params);
      if (!parsed.success) {
        res.status(400).json({ detail: "Invalid route parameters", issues: parsed.error.issues });
        return;
      }
    }
    if (contract.query) {
      const parsed = contract.query.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ detail: "Invalid query parameters", issues: parsed.error.issues });
        return;
      }
    }
    if (contract.body) {
      const parsed = contract.body.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ detail: "Invalid request body", issues: parsed.error.issues });
        return;
      }
      req.body = parsed.data;
    }
    contract.handler(req, res, next);
  };

  app[contract.method](contract.path, ...middleware, validateAndRun);
}

/** Generate OpenAPI 3.1 JSON directly from the registered route contracts. */
export function generateOpenApiSpec(title = "CostForge v2 API", version = "2.0.0"): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of _registry) {
    const oasPath = r.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    paths[oasPath] = paths[oasPath] ?? {};
    paths[oasPath]![r.method] = {
      summary: r.summary,
      tags: r.tags,
      "x-allowed-roles": r.roles,
      responses: Object.fromEntries(
        Object.keys(r.responses).map((key) => [
          key === "default" ? "200" : key,
          { description: `Allowlist response schema (${key})` },
        ]),
      ),
    };
  }
  return {
    openapi: "3.1.0",
    info: { title, version },
    paths,
  };
}
