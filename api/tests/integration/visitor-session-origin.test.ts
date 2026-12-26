import { randomUUID } from 'node:crypto';

import { io as ioClient } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { Chat, ConsentRecord, Tenant, VisitorSession } from '../../src/models/index.js';

import { integrationDbUp, probeLiveHarness } from './setup.js';

import type { Response, Test } from 'supertest';

/** Two customers' sites, each allowed by its own tenant only. */
const SITE_A = 'https://a.example.com';
const SITE_B = 'https://b.example.com';
const UNLISTED_SITE = 'https://unlisted.example.com';

interface Visitor {
  token: string;
  csrf: string;
  /** Null for a visitor who is not tracked. */
  sessionId: string | null;
}

let harness: Awaited<ReturnType<typeof probeLiveHarness>>;

/**
 * Start a visitor session.
 * @param tenantKey - The tenant that the request names.
 * @param options - Request options.
 * @param options.origin - The `Origin` header.
 * @param options.token - A session to present.
 * @param options.tracked - False sends an opt-out, so that no row is made.
 * @returns The response.
 */
async function postSession(
  tenantKey: string,
  options: { origin?: string; token?: string; tracked?: boolean } = {},
): Promise<Response> {
  const req = request(harness!.baseUrl).post('/api/v1/visitor/session').set('x-geo-country', 'US');
  if (options.origin !== undefined) void req.set('origin', options.origin);
  if (options.token !== undefined) void req.set('x-visitor-session', options.token);
  if (options.tracked === false) void req.set('sec-gpc', '1');
  return req.send({ tenantKey });
}

/**
 * Start a session at tenant A, from its own site.
 * @param tracked - Whether the visitor is tracked.
 * @returns The visitor.
 */
async function visitorOfA(tracked = true): Promise<Visitor> {
  const res = await postSession('origin-a', { origin: SITE_A, tracked });
  expect(res.status).toBe(201);
  const { sessionToken, csrfToken, sessionId } = res.body.data;
  expect(sessionId === null).toBe(!tracked);
  return { token: sessionToken, csrf: csrfToken, sessionId };
}

/**
 * Present a visitor's session on a request.
 * @param req - The request.
 * @param visitor - The visitor.
 * @param origin - The `Origin` header, if any.
 * @returns The same request.
 */
function present(req: Test, visitor: Visitor, origin: string | undefined): Test {
  void req.set('x-visitor-session', visitor.token).set('x-xsrf-token', visitor.csrf);
  return origin === undefined ? req : req.set('origin', origin);
}

/** Every `/visitor` route that acts on the presented session. */
const ROUTES: [string, (chatId: string) => Test, number][] = [
  ['GET /chats/current', () => request(harness!.baseUrl).get('/api/v1/visitor/chats/current'), 200],
  [
    'POST /heartbeat',
    () => request(harness!.baseUrl).post('/api/v1/visitor/heartbeat').send({}),
    200,
  ],
  [
    'POST /chats',
    () =>
      request(harness!.baseUrl)
        .post('/api/v1/visitor/chats')
        .send({ customerName: 'Ada', body: 'Hello' }),
    201,
  ],
  [
    'POST /chats/:id/transcript',
    (chatId) =>
      request(harness!.baseUrl)
        .post(`/api/v1/visitor/chats/${chatId}/transcript`)
        .send({ email: 'ada@example.com' }),
    200,
  ],
  [
    'POST /session/forget',
    () => request(harness!.baseUrl).post('/api/v1/visitor/session/forget'),
    200,
  ],
];

/**
 * Try the visitor socket handshake.
 * @param token - The session to present.
 * @param transport - The transport to connect with.
 * @param origin - The `Origin` header, if any.
 * @returns "connected", or the refusal message.
 */
async function connect(
  token: string,
  transport: 'polling' | 'websocket',
  origin: string | undefined,
): Promise<string> {
  const socket = ioClient(`${harness!.baseUrl}/visitor`, {
    path: '/api/socket.io',
    auth: { cookie: token },
    transports: [transport],
    reconnection: false,
    forceNew: true,
    ...(origin !== undefined && { extraHeaders: { origin } }),
  });
  try {
    return await new Promise<string>((resolve) => {
      socket.once('connect', () => {
        resolve('connected');
      });
      socket.once('connect_error', (err) => {
        resolve(err.message);
      });
    });
  } finally {
    socket.disconnect();
  }
}

describe.skipIf(!integrationDbUp)('visitor session and tenant origin (ADR-0018)', () => {
  beforeAll(async () => {
    harness = await probeLiveHarness();
    if (harness === null) return;
    for (const [slug, origin] of [
      ['origin-a', SITE_A],
      ['origin-b', SITE_B],
    ] as const) {
      await Tenant.create({
        name: slug,
        slug,
        status: 'active',
        domain: null,
        expiresAt: null,
        settings: null,
        allowedOrigins: [origin],
      });
    }
  }, 60_000);

  afterAll(async () => {
    if (harness !== null) await harness.cleanup();
  });

  beforeEach((ctx) => {
    if (harness === null) ctx.skip();
  });

  test.each(ROUTES)('%s refuses a session of another tenant', async (_name, send) => {
    const visitor = await visitorOfA();
    const chatId = await startChat(visitor);
    const chats = await Chat.count();

    const res = await present(send(chatId), visitor, SITE_B);

    expect(res.status).toBe(403);
    expect(res.body.data).toBeUndefined();
    expect(await Chat.count()).toBe(chats);
    expect(await VisitorSession.findByPk(visitor.sessionId!)).not.toBeNull();
  });

  test.each(ROUTES)('%s accepts its own origin, and no origin', async (_name, send, status) => {
    for (const origin of [SITE_A, undefined]) {
      const visitor = await visitorOfA();
      const chatId = await startChat(visitor);
      expect((await present(send(chatId), visitor, origin)).status).toBe(status);
    }
  });

  test('refuses the session of a visitor who is not tracked', async () => {
    const visitor = await visitorOfA(false);
    const [, sendChat] = ROUTES[2]!;

    expect((await present(sendChat(''), visitor, SITE_B)).status).toBe(403);
    expect((await present(sendChat(''), visitor, SITE_A)).status).toBe(201);
  });

  test.each(ROUTES)('%s does not refuse a session with nothing stored', async (_name, send) => {
    const read = await request(harness!.baseUrl)
      .get('/api/v1/privacy/consent?tenantKey=origin-a')
      .set('origin', SITE_A);
    const token = /livechat_visitor=([^;]+)/.exec(String(read.headers['set-cookie']))?.[1];
    const visitor: Visitor = {
      token: decodeURIComponent(token!),
      csrf: read.body.data.csrfToken as string,
      sessionId: null,
    };

    const res = await present(send(randomUUID()), visitor, SITE_A);
    expect(res.status).not.toBe(403);
    expect(res.status).toBeLessThan(500);
  });

  test('refuses it also when the request names the other tenant', async () => {
    const visitor = await visitorOfA();
    const req = request(harness!.baseUrl).get('/api/v1/visitor/chats/current?tenantKey=origin-b');

    expect((await present(req, visitor, SITE_B)).status).toBe(403);
  });

  test('answers 401 for an invalid or expired session', async () => {
    const [, sendCurrent] = ROUTES[0]!;
    const visitor = await visitorOfA();

    const invalid = await present(sendCurrent(''), { ...visitor, token: 'not.valid' }, SITE_A);
    expect(invalid.status).toBe(401);

    await VisitorSession.update(
      { firstSeenAt: new Date(0), lastSeenAt: new Date(0) },
      { where: { id: visitor.sessionId! } },
    );
    expect((await present(sendCurrent(''), visitor, SITE_A)).status).toBe(401);
  });

  test.each([true, false])(
    'POST /session starts a new session at the other tenant (tracked: %s)',
    async (tracked) => {
      const visitor = await visitorOfA(tracked);
      const rowOfA = async (): Promise<unknown> =>
        tracked ? (await VisitorSession.findByPk(visitor.sessionId!))?.toJSON() : null;
      const before = await rowOfA();

      const res = await postSession('origin-b', { origin: SITE_B, token: visitor.token });

      expect(res.status).toBe(201);
      expect(res.body.data.sessionToken).not.toBe(visitor.token);
      expect(String(res.headers['set-cookie'])).toContain(res.body.data.sessionToken);
      const tenantB = await Tenant.findOne({ where: { slug: 'origin-b' } });
      const rowOfB = await VisitorSession.findByPk(res.body.data.sessionId as string);
      expect(rowOfB?.tenantId).toBe(tenantB?.id);
      expect(await rowOfA()).toEqual(before);
    },
  );

  test('POST /session keeps the session at its own tenant', async () => {
    const visitor = await visitorOfA();
    const res = await postSession('origin-a', { origin: SITE_A, token: visitor.token });

    expect(res.body.data.sessionToken).toBe(visitor.token);
    expect(res.body.data.sessionId).toBe(visitor.sessionId);
  });

  test.each([
    ['POST /visitor/session', {}],
    ['POST /privacy/consent', { purposes: { presence: 'denied' } }],
    ['POST /privacy/consent/withdraw', {}],
    ['POST /privacy/data-request', { type: 'delete' }],
  ])('%s checks the origin against the tenant that it acts on', async (route, fields) => {
    const visitor = await visitorOfA();
    const send = (query: string, type: string): Test =>
      present(
        request(harness!.baseUrl)
          .post(`/api/v1${route.slice('POST '.length)}${query}`)
          .type(type),
        visitor,
        SITE_B,
      ).send({ tenantKey: 'origin-a', ...fields });
    const consents = await ConsentRecord.count();
    const before = (await VisitorSession.findByPk(visitor.sessionId!))?.toJSON();

    for (const query of ['', '?tenantKey=origin-b', '?tenantKey=unknown']) {
      for (const type of ['json', 'form']) {
        const res = await send(query, type);
        expect([query, type, res.status]).toEqual([query, type, 403]);
        expect(JSON.stringify(res.body)).not.toContain(visitor.token);
      }
    }
    expect(await ConsentRecord.count()).toBe(consents);
    expect((await VisitorSession.findByPk(visitor.sessionId!))?.toJSON()).toEqual(before);
  });

  test('POST /visitor/session ignores a tenant in the query', async () => {
    const visitor = await visitorOfA();
    const res = await present(
      request(harness!.baseUrl).post('/api/v1/visitor/session?tenantKey=origin-a'),
      visitor,
      SITE_B,
    ).send({ tenantKey: 'origin-b' });

    expect(res.status).toBe(201);
    expect(res.body.data.sessionToken).not.toBe(visitor.token);
  });

  test.each(['websocket', 'polling'] as const)(
    'the %s handshake accepts only its own tenant’s origin',
    async (transport) => {
      const { token } = await visitorOfA();

      expect(await connect(token, transport, SITE_A)).toBe('connected');
      expect(await connect(token, transport, undefined)).toBe('connected');
      for (const origin of [SITE_B, UNLISTED_SITE]) {
        expect(await connect(token, transport, origin)).toBe('Origin not allowed for this tenant');
      }
    },
  );
});

/**
 * Start a chat, so that the transcript route has one to send.
 * @param visitor - The visitor.
 * @returns The chat id.
 */
async function startChat(visitor: Visitor): Promise<string> {
  const [, sendChat] = ROUTES[2]!;
  const res = await present(sendChat(''), visitor, undefined);
  expect(res.status).toBe(201);
  return res.body.data.chat.id as string;
}
