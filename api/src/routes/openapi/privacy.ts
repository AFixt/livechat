import {
  dataSubjectRequestInputSchema,
  effectiveConsentStateSchema,
  readConsentQuerySchema,
  recordConsentInputSchema,
  withdrawConsentInputSchema,
} from '@livechat/shared';
import { z } from 'zod';

import { openApiRegistry } from '../../config/swagger.js';

import { body, envelope, errors, json, visitorSecurity } from './support.js';

/**
 * These are visitor-facing: the subject is an anonymous, HMAC-derived key tied
 * to the visitor cookie, not a logged-in user. A caller with no cookie is
 * issued one — establishing a subject to attach a decision to is not itself
 * tracking (ADR-0019) — so they are documented as cookie-authenticated with the
 * cookie optional in practice.
 */
const subjectNote =
  'Subject is the anonymous key derived from the visitor cookie. A request ' +
  'without one is issued a fresh cookie so the decision has something to attach to.';

/** How the write routes are guarded, and where a client gets the token. */
const csrfNote =
  'CSRF-protected (#77): send the `csrfToken` from `GET /privacy/consent` as ' +
  '`X-XSRF-TOKEN`. A request with no session needs no token.';

/** Which sessions the two consent writes accept. */
const tenantNote = 'A session of another tenant gets a 403.';

openApiRegistry.registerPath({
  method: 'get',
  path: '/privacy/consent',
  summary: 'The visitor’s effective consent state',
  description:
    `${subjectNote} Side-effect-free: writes no audit row and records no consent. ` +
    'Starts a new session when the presented one belongs to another tenant. ' +
    'Also returns the `csrfToken` that the `/privacy` POST routes require.',
  tags: ['privacy'],
  security: visitorSecurity(),
  request: { query: readConsentQuerySchema },
  responses: {
    200: json(
      'The resolved per-purpose state, jurisdiction, legal basis, and CSRF token.',
      envelope(effectiveConsentStateSchema.extend({ csrfToken: z.string() })),
    ),
    ...errors(400),
  },
});

openApiRegistry.registerPath({
  method: 'post',
  path: '/privacy/consent',
  summary: 'Record a consent decision',
  description: `${subjectNote} Emits a privacy audit event. ${tenantNote} ${csrfNote}`,
  tags: ['privacy'],
  security: visitorSecurity(),
  request: { body: body(recordConsentInputSchema) },
  responses: {
    201: json('The resulting effective state.', envelope(effectiveConsentStateSchema)),
    ...errors(400, 403),
  },
});

openApiRegistry.registerPath({
  method: 'post',
  path: '/privacy/consent/withdraw',
  summary: 'Withdraw consent for every purpose',
  description: `${subjectNote} Recorded with legal basis \`withdrawn\`. ${tenantNote} ${csrfNote}`,
  tags: ['privacy'],
  security: visitorSecurity(),
  request: { body: body(withdrawConsentInputSchema) },
  responses: {
    200: json('The resulting effective state.', envelope(effectiveConsentStateSchema)),
    ...errors(400, 403),
  },
});

openApiRegistry.registerPath({
  method: 'post',
  path: '/privacy/data-request',
  summary: 'Raise a data-subject access or erasure request',
  description:
    `${subjectNote} Fulfilled synchronously (#121): an access request returns ` +
    'the subject’s visitor sessions, chats, messages and consent records; an ' +
    'erasure request disposes of them following the deployment’s configured ' +
    'retention strategy, so on-demand and scheduled disposal behave identically ' +
    '(#57). The audit row survives an erasure — it records that the request ' +
    'happened without retaining what it was about. Covers only the named ' +
    `tenant. ${csrfNote}`,
  tags: ['privacy'],
  security: visitorSecurity(),
  request: { body: body(dataSubjectRequestInputSchema) },
  responses: {
    // 200, not 202: nothing is left outstanding by the time this returns, so
    // "accepted for processing" would overstate it.
    200: json(
      'Request fulfilled.',
      envelope(
        z.object({
          requestId: z.string(),
          type: z.enum(['export', 'delete']),
          status: z.literal('completed'),
        }),
      ),
    ),
    ...errors(400, 403),
  },
});
