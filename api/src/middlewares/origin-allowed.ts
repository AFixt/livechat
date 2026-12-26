import { Tenant } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';

import type { RequestHandler } from 'express';

/**
 * Resolve the slug of the tenant that a request acts on, from the same place as
 * its route: `?tenantKey=...` on a GET or HEAD, `body.tenantKey` on any other
 * method. Falls through to `undefined` when it is not set (let the downstream
 * validator produce the real 400).
 */
function resolveTenantKey(req: Parameters<RequestHandler>[0]): string | undefined {
  const body = req.body as { tenantKey?: unknown } | undefined;
  const tenantKey =
    req.method === 'GET' || req.method === 'HEAD' ? req.query.tenantKey : body?.tenantKey;
  return typeof tenantKey === 'string' ? tenantKey : undefined;
}

/**
 * Whether a request origin may act for a tenant. A request with no `Origin`
 * passes, and so does a tenant with no allowed origins (ADR-0018).
 * @param origin - The `Origin` header value, if any.
 * @param allowedOrigins - The tenant's `allowed_origins`.
 * @returns True when the origin is allowed.
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[] | null | undefined,
): boolean {
  if (origin === undefined) return true;
  const allowed = allowedOrigins ?? [];
  return allowed.length === 0 || allowed.includes(origin);
}

/**
 * Enforce the tenant's `allowed_origins` list for a cross-origin request.
 * No-op when:
 *   - The tenant has no allowedOrigins set (or an empty array), treated as
 *     "no restriction" during development.
 *   - The request has no `Origin` header (same-origin navigations and
 *     curl / server-to-server calls).
 *   - The tenant can't be resolved from the request (a later 400 handles it).
 * @returns Express middleware that 403s on an origin mismatch.
 */
export function originAllowed(): RequestHandler {
  return (req, _res, next) => {
    (async () => {
      const origin = req.header('origin');
      if (origin === undefined) {
        next();
        return;
      }
      const tenantKey = resolveTenantKey(req);
      if (tenantKey === undefined) {
        next();
        return;
      }
      const tenant = await Tenant.findOne({
        where: { slug: tenantKey },
        attributes: ['id', 'allowedOrigins'],
      });
      if (tenant === null) {
        next();
        return;
      }
      if (!isOriginAllowed(origin, tenant.allowedOrigins)) {
        next(ApiError.forbidden('Origin not allowed for this tenant'));
        return;
      }
      next();
    })().catch(next);
  };
}
