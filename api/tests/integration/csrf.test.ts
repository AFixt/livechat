import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ConsentRecord, Tenant, VisitorSession } from '../../src/models/index.js';

import { integrationDbUp, probeHarness } from './setup.js';

type Harness = Awaited<ReturnType<typeof probeHarness>>;

/**
 * Bootstrap a visitor session and return its cookie + CSRF token.
 * @param app - The app under test.
 * @param tenantKey - Tenant slug.
 * @returns The visitor cookie value, the issued CSRF token and the session id.
 */
async function bootstrapVisitor(
  app: NonNullable<Harness>['app'],
  tenantKey: string,
): Promise<{ cookie: string; csrfToken: string; sessionId: string }> {
  // x-geo-country: US (trusted edge header) -> opt-out jurisdiction, so the consent gate creates a tracked
  // session. These tests are about CSRF, not the gate: the heartbeat route
  // needs a real session behind the cookie to reach its 200 path at all.
  const res = await request(app)
    .post('/api/v1/visitor/session')
    .set('x-geo-country', 'US')
    .send({ tenantKey });
  expect(res.status).toBe(201);
  const setCookie = res.headers['set-cookie'] as unknown as string[] | string | undefined;
  const cookies = Array.isArray(setCookie) ? setCookie : setCookie === undefined ? [] : [setCookie];
  const raw = cookies.find((c) => c.startsWith('livechat_visitor='));
  const cookie = raw?.split(';')[0]?.replace('livechat_visitor=', '') ?? '';
  return {
    cookie,
    csrfToken: res.body.data.csrfToken as string,
    sessionId: res.body.data.sessionId as string,
  };
}

describe.skipIf(!integrationDbUp)('CSRF protection on visitor write routes (#77)', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await probeHarness();
    if (harness === null) {
      console.warn('[integration] MySQL or Redis not reachable — skipping');
      return;
    }
    await Tenant.create({
      name: 'Tenant-csrf',
      slug: 'csrf-t',
      status: 'active',
      domain: null,
      expiresAt: null,
      settings: null,
      allowedOrigins: null,
    });
  }, 60_000);

  afterAll(async () => {
    if (harness !== null) await harness.cleanup();
  });

  test('the bootstrap issues a CSRF token', async () => {
    if (harness === null) return;
    const { csrfToken } = await bootstrapVisitor(harness.app, 'csrf-t');
    expect(typeof csrfToken).toBe('string');
    expect(csrfToken.length).toBeGreaterThan(0);
  });

  test('a cookie-authenticated POST without the token is rejected (403)', async () => {
    if (harness === null) return;
    const { cookie } = await bootstrapVisitor(harness.app, 'csrf-t');

    const res = await request(harness.app)
      .post('/api/v1/visitor/chats')
      .set('cookie', `livechat_visitor=${cookie}`)
      .send({ customerName: 'No Token', body: 'hi' });

    expect(res.status).toBe(403);
  });

  test('a POST with a wrong token is rejected (403)', async () => {
    if (harness === null) return;
    const { cookie } = await bootstrapVisitor(harness.app, 'csrf-t');

    const res = await request(harness.app)
      .post('/api/v1/visitor/chats')
      .set('cookie', `livechat_visitor=${cookie}`)
      .set('X-XSRF-TOKEN', 'not-the-real-token')
      .send({ customerName: 'Wrong Token', body: 'hi' });

    expect(res.status).toBe(403);
  });

  test('a POST with the matching token succeeds', async () => {
    if (harness === null) return;
    const { cookie, csrfToken } = await bootstrapVisitor(harness.app, 'csrf-t');

    const res = await request(harness.app)
      .post('/api/v1/visitor/chats')
      .set('cookie', `livechat_visitor=${cookie}`)
      .set('X-XSRF-TOKEN', csrfToken)
      .send({ customerName: 'Good Token', body: 'hi' });

    expect(res.status).toBe(201);
  });

  test('the heartbeat route is protected too — no token is rejected (403)', async () => {
    if (harness === null) return;
    const { cookie } = await bootstrapVisitor(harness.app, 'csrf-t');

    const res = await request(harness.app)
      .post('/api/v1/visitor/heartbeat')
      .set('cookie', `livechat_visitor=${cookie}`)
      .send({ currentUrl: 'https://example.com/no-token' });

    expect(res.status).toBe(403);
  });

  test('the heartbeat route accepts the matching token (200)', async () => {
    if (harness === null) return;
    const { cookie, csrfToken } = await bootstrapVisitor(harness.app, 'csrf-t');

    const res = await request(harness.app)
      .post('/api/v1/visitor/heartbeat')
      .set('cookie', `livechat_visitor=${cookie}`)
      .set('X-XSRF-TOKEN', csrfToken)
      .send({ currentUrl: 'https://example.com/with-token' });

    expect(res.status).toBe(200);
  });

  test.each([
    ['no token', undefined],
    ['a wrong token', 'not-the-real-token'],
  ])('"forget me" with %s is rejected (403) and keeps the session', async (_label, token) => {
    if (harness === null) return;
    const { cookie, sessionId } = await bootstrapVisitor(harness.app, 'csrf-t');
    expect(await VisitorSession.findByPk(sessionId)).not.toBeNull();

    const req = request(harness.app)
      .post('/api/v1/visitor/session/forget')
      .set('cookie', `livechat_visitor=${cookie}`);
    if (token !== undefined) req.set('X-XSRF-TOKEN', token);
    const res = await req;

    expect(res.status).toBe(403);
    expect(await VisitorSession.findByPk(sessionId)).not.toBeNull();
  });

  test.each([
    ['refusing consent', '/consent', { purposes: { presence: 'denied' } }, undefined],
    ['refusing consent', '/consent', { purposes: { presence: 'denied' } }, 'not-the-real-token'],
    ['withdrawing consent', '/consent/withdraw', {}, undefined],
    ['withdrawing consent', '/consent/withdraw', {}, 'not-the-real-token'],
  ])('%s (%s) without the right token is rejected (403) and changes nothing', async (...args) => {
    if (harness === null) return;
    const [, path, payload, token] = args;
    const { cookie, sessionId } = await bootstrapVisitor(harness.app, 'csrf-t');
    const session = await VisitorSession.findByPk(sessionId);
    expect(session).not.toBeNull();
    const where = { subjectKey: session!.sessionCookieHash };
    const recordsBefore = await ConsentRecord.count({ where });
    expect(recordsBefore).toBeGreaterThan(0);

    const req = request(harness.app)
      .post(`/api/v1/privacy${path}`)
      .set('cookie', `livechat_visitor=${cookie}`)
      .set('x-geo-country', 'US');
    if (token !== undefined) req.set('X-XSRF-TOKEN', token);
    const res = await req.send({ tenantKey: 'csrf-t', ...payload });

    expect(res.status).toBe(403);
    expect(await VisitorSession.findByPk(sessionId)).not.toBeNull();
    expect(await ConsentRecord.count({ where })).toBe(recordsBefore);
  });

  test('"forget me" without any session needs no token (200)', async () => {
    if (harness === null) return;
    const res = await request(harness.app).post('/api/v1/visitor/session/forget');

    expect(res.status).toBe(200);
  });
});
