import { sessionTenantId } from '../middlewares/session-origin.js';
import {
  VISITOR_COOKIE_NAME,
  readVisitorSessionValue,
  visitorCookieOptions,
} from '../middlewares/visitor-request.js';

import type { Env } from '../config/env.js';
import type { ConsentService, VisitorSessionService } from '../services/index.js';
import type { Request, Response } from 'express';

interface SubjectDeps {
  env: Env;
  visitorSession: VisitorSessionService;
}

interface TenantSubjectDeps extends SubjectDeps {
  consent: ConsentService;
}

/**
 * Detect a universal opt-out (GPC) signal from the request. Honors both the
 * `Sec-GPC: 1` request header and an explicit client-detected flag
 * (`navigator.globalPrivacyControl`, sent by the widget).
 * @param req - The Express request.
 * @param clientFlag - The client-detected GPC flag, if any.
 * @returns Whether GPC is present.
 */
export function detectGpc(req: Request, clientFlag: boolean | undefined): boolean {
  return req.header('sec-gpc') === '1' || clientFlag === true;
}

/** A resolved visitor subject: the durable key plus the raw cookie backing it. */
export interface ResolvedSubject {
  subjectKey: string;
  /**
   * The raw signed cookie value — either the one presented or the one just
   * minted. Needed to derive the per-cookie CSRF token (#77).
   */
  cookieValue: string;
}

/**
 * Resolve the visitor's durable subject key from the cookie, minting a fresh
 * cookie handle (and setting it on the response) when none is present. The
 * minted handle creates **no** `visitor_sessions` row — it is a non-tracking
 * identifier so the widget works and consent can be recorded pre-consent.
 * @param deps - Env + visitor-session service.
 * @param req - Request (for the incoming cookie).
 * @param res - Response (to set a new cookie when minted).
 * @returns The subject key and the raw cookie value backing it.
 */
export function resolveSubject(deps: SubjectDeps, req: Request, res: Response): ResolvedSubject {
  // Header first, then cookie (#75): a visitor whose browser blocks the
  // third-party cookie still has a subject, so their consent decision attaches
  // to the session they already have rather than minting a second one.
  const raw: unknown = readVisitorSessionValue(req);
  if (typeof raw === 'string' && raw.length > 0) {
    return { subjectKey: deps.visitorSession.subjectKeyFromCookie(raw), cookieValue: raw };
  }
  return mintSubject(deps, res);
}

/**
 * Mint a fresh subject and set its cookie on the response.
 * @param deps - Env + visitor-session service.
 * @param res - Response (to set the new cookie).
 * @returns The subject key and the raw cookie value backing it.
 */
function mintSubject(deps: SubjectDeps, res: Response): ResolvedSubject {
  const { cookieValue, subjectKey } = deps.visitorSession.mintHandle();
  res.cookie(
    VISITOR_COOKIE_NAME,
    cookieValue,
    visitorCookieOptions(deps.env.NODE_ENV === 'production'),
  );
  return { subjectKey, cookieValue };
}

/**
 * Whether the request presents a session that belongs to a tenant other than
 * the one it acts on. A session with nothing stored belongs to no tenant yet.
 * @param deps - Visitor-session and consent services.
 * @param req - The request.
 * @param subjectKey - The subject key of the presented session.
 * @param tenantId - The tenant that the request acts on.
 * @returns True when the session belongs to another tenant.
 */
export async function isOtherTenantsSession(
  deps: TenantSubjectDeps,
  req: Request,
  subjectKey: string,
  tenantId: string,
): Promise<boolean> {
  // A subject that was just minted has nothing stored, so this saves two lookups.
  if (readVisitorSessionValue(req) === undefined) return false;
  const ownerId = await sessionTenantId(deps, subjectKey);
  return ownerId !== null && ownerId !== tenantId;
}

/**
 * Resolve the subject for a route that starts sessions. A session of another
 * tenant is treated as absent, so a fresh subject is minted.
 * @param deps - Env, visitor-session and consent services.
 * @param req - Request (for the incoming session).
 * @param res - Response (to set a new cookie when minted).
 * @param tenantId - The tenant that the request acts on.
 * @returns The subject key and the raw cookie value backing it.
 */
export async function resolveTenantSubject(
  deps: TenantSubjectDeps,
  req: Request,
  res: Response,
  tenantId: string,
): Promise<ResolvedSubject> {
  const subject = resolveSubject(deps, req, res);
  return (await isOtherTenantsSession(deps, req, subject.subjectKey, tenantId))
    ? mintSubject(deps, res)
    : subject;
}
