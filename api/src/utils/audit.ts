import { truncateIp } from './pii-minimize.js';

import type { AuditService } from '../services/audit-service.js';
import type { Request } from 'express';

/** The parts of an audit entry a call site has to supply itself. */
export interface AuditDetails {
  action: string;
  resourceType?: string;
  resourceId?: string;
  /** Overrides the actor's tenant — e.g. the tenant a request acted upon. */
  tenantId?: string | null;
  metadata?: Record<string, unknown>;
  /** Overrides the actor — for events where `req.user` is not yet set. */
  userId?: string | null;
}

/**
 * Record an audit entry, filling actor and request context from the request.
 *
 * `AuditService.record` never throws (a failed audit write logs and continues),
 * so awaiting this cannot break the calling flow. It is awaited rather than
 * fired-and-forgotten so the row is durable before the response goes out —
 * auth and admin actions are low-volume enough that the extra insert does not
 * matter, and an audit trail that races the response is not much of a trail.
 *
 * A record with no signed-in user stores a shortened IP address, like a visitor
 * session. A signed-in user's record keeps the full address (ADR-0020).
 * @param audit - The audit service.
 * @param req - The request being audited.
 * @param details - Action-specific fields.
 */
export async function recordAudit(
  audit: AuditService,
  req: Request,
  details: AuditDetails,
): Promise<void> {
  const userId = details.userId ?? req.user?.id ?? null;
  await audit.record({
    userId,
    tenantId: details.tenantId ?? req.user?.tenantId ?? null,
    action: details.action,
    resourceType: details.resourceType,
    resourceId: details.resourceId,
    ipAddress: userId === null ? truncateIp(req.ip) : (req.ip ?? null),
    userAgent: req.header('user-agent') ?? null,
    metadata: details.metadata,
  });
}
