import { Tenant } from '../models/index.js';
import { ApiError } from '../utils/api-error.js';
import { asyncHandler } from '../utils/async-handler.js';

import { isOriginAllowed } from './origin-allowed.js';
import { readVisitorSessionValue } from './visitor-request.js';

import type { ConsentService, VisitorSessionService } from '../services/index.js';
import type { RequestHandler } from 'express';

interface SessionTenantDeps {
  visitorSession: VisitorSessionService;
  consent: ConsentService;
}

/**
 * The tenant that a visitor session belongs to: the tenant of its row or, for a
 * visitor who is not tracked and so has no row, of the latest consent record.
 * @param deps - Visitor-session and consent services.
 * @param subjectKey - The session's subject key.
 * @returns The tenant id, or null when nothing is stored for the session.
 */
export async function sessionTenantId(
  deps: SessionTenantDeps,
  subjectKey: string,
): Promise<string | null> {
  const session = await deps.visitorSession.findBySubjectKey(subjectKey);
  if (session !== null) return session.tenantId;
  const latest = await deps.consent.latestFor(subjectKey);
  return latest === null ? null : latest.tenantId;
}

/**
 * Accept a visitor session only from its own tenant's allowed origins
 * (ADR-0018). `originAllowed()` checks the tenant that a request names; this
 * checks the tenant of the session that it presents.
 *
 * A session with nothing stored passes, so that the route gives its own answer.
 * @param deps - Visitor-session and consent services.
 * @returns Express middleware that 403s on a mismatch, and 401s on an invalid
 * session value.
 */
export function sessionOriginAllowed(deps: SessionTenantDeps): RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const origin = req.header('origin');
    const value = readVisitorSessionValue(req);
    if (origin !== undefined && value !== undefined) {
      const tenantId = await sessionTenantId(deps, deps.visitorSession.subjectKeyFromCookie(value));
      const tenant =
        tenantId === null
          ? null
          : await Tenant.findByPk(tenantId, { attributes: ['id', 'allowedOrigins'] });
      if (tenant !== null && !isOriginAllowed(origin, tenant.allowedOrigins)) {
        throw ApiError.forbidden('Origin not allowed for this tenant');
      }
    }
    next();
  });
}
