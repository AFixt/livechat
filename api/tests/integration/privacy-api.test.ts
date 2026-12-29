import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { AuditLog, Chat, ConsentRecord, Tenant, VisitorSession } from '../../src/models/index.js';

import { addOlderConsentAt, integrationDbUp, probeHarness, visitorCookieOf } from './setup.js';

type Harness = Awaited<ReturnType<typeof probeHarness>>;

let harness: Harness;

/**
 * Create an active tenant.
 * @param slug - Unique slug.
 * @returns The tenant.
 */
async function seedTenant(slug: string): Promise<Tenant> {
  return Tenant.create({
    name: `Privacy ${slug}`,
    slug,
    status: 'active',
    domain: null,
    expiresAt: null,
    settings: null,
  });
}

interface Visitor {
  token: string;
  csrf: string;
}

/** Each `/privacy` write: its name, path, body and success status. */
const WRITES: [string, string, Record<string, unknown>, number][] = [
  ['consent', '/consent', { purposes: { presence: 'denied' } }, 201],
  ['withdraw', '/consent/withdraw', {}, 200],
  ['export', '/data-request', { type: 'export' }, 200],
  ['delete', '/data-request', { type: 'delete' }, 200],
];

/** The two writes that record a consent choice. */
const CONSENT_WRITES = WRITES.slice(0, 2);

/**
 * Create a tenant with a random slug.
 * @returns The tenant.
 */
async function randomTenant(): Promise<Tenant> {
  return seedTenant(`t-${Math.random().toString(36).slice(2, 10)}`);
}

/**
 * Send one of the {@link WRITES}.
 * @param write - The write.
 * @param tenant - The tenant that the request names.
 * @param visitor - The session to present, if any.
 * @returns The response.
 */
async function send(
  write: (typeof WRITES)[number],
  tenant: Tenant,
  visitor?: Visitor,
): Promise<request.Response> {
  const [, path, fields] = write;
  const req = request(harness!.app).post(`/api/v1/privacy${path}`).set('x-geo-country', 'US');
  if (visitor !== undefined) {
    void req.set('x-visitor-session', visitor.token).set('x-xsrf-token', visitor.csrf);
  }
  return req.send({ tenantKey: tenant.slug, ...fields });
}

/**
 * Read the consent state, and with it the session to use for the writes.
 * @param tenant - The tenant that the request names.
 * @param visitor - The session to present, if any.
 * @returns The visitor to go on with, and whether the session is a new one.
 */
async function readConsent(
  tenant: Tenant,
  visitor?: Visitor,
): Promise<{ visitor: Visitor; isNew: boolean }> {
  const req = request(harness!.app).get('/api/v1/privacy/consent').set('x-geo-country', 'US');
  if (visitor !== undefined) void req.set('x-visitor-session', visitor.token);
  const res = await req.query({ tenantKey: tenant.slug });
  expect(res.status).toBe(200);
  const cookie = visitorCookieOf(res);
  const token = cookie === undefined ? visitor!.token : decodeURIComponent(cookie);
  const csrf = res.body.data.csrfToken as string;
  return { visitor: { token, csrf }, isNew: cookie !== undefined };
}

/**
 * Start a visitor session at a tenant.
 * @param tenant - The tenant.
 * @param tracked - False leaves the visitor with a consent record only.
 * @returns The visitor. A tracked one also has a chat.
 */
async function startVisitor(tenant: Tenant, tracked: boolean): Promise<Visitor> {
  const boot = request(harness!.app).post('/api/v1/visitor/session').set('x-geo-country', 'US');
  if (!tracked) void boot.set('sec-gpc', '1');
  const res = await boot.send({ tenantKey: tenant.slug });
  expect(res.status).toBe(201);
  const visitor = { token: res.body.data.sessionToken, csrf: res.body.data.csrfToken };
  if (tracked) {
    await request(harness!.app)
      .post('/api/v1/visitor/chats')
      .set('x-visitor-session', visitor.token)
      .set('x-xsrf-token', visitor.csrf)
      .send({ customerName: 'Ada', body: 'Hello' })
      .expect(201);
  }
  return visitor;
}

/**
 * Read every visitor row of a tenant.
 * @param tenant - The tenant.
 * @returns The session, chat and consent rows, deleted ones included.
 */
async function rowsOf(tenant: Tenant): Promise<Record<string, unknown[]>> {
  const options = { where: { tenantId: tenant.id }, paranoid: false, raw: true };
  return {
    sessions: await VisitorSession.findAll(options),
    chats: await Chat.findAll(options),
    consents: await ConsentRecord.findAll({ ...options, order: ['inc'] }),
  };
}

describe.skipIf(!integrationDbUp)('privacy API (integration)', () => {
  beforeAll(async () => {
    harness = await probeHarness();
    if (harness === null) console.warn('[integration] MySQL or Redis not reachable — skipping');
  }, 60_000);

  afterAll(async () => {
    if (harness !== null) await harness.cleanup();
  });

  test('GET /privacy/consent returns strict opt-in state for an unknown location', async () => {
    if (harness === null) return;
    const { app } = harness;
    const tenant = await seedTenant(`read-${Math.random().toString(36).slice(2, 8)}`);

    const res = await request(app).get('/api/v1/privacy/consent').query({ tenantKey: tenant.slug });
    expect(res.status).toBe(200);
    expect(res.body.data.jurisdiction).toBe('UNKNOWN');
    expect(res.body.data.purposes.functional).toBe('granted');
    expect(res.body.data.purposes.presence).toBe('denied');
    expect(res.body.data.requiresOptIn).toEqual(['presence', 'analytics']);
    // A read is audit-side-effect-free, but it does establish a subject session
    // by setting a fresh signed cookie when the request carries none.
    expect(visitorCookieOf(res)).toBeDefined();
  });

  test('POST /privacy/consent records a banner grant and flips the effective state', async () => {
    if (harness === null) return;
    const { app } = harness;
    const tenant = await seedTenant(`grant-${Math.random().toString(36).slice(2, 8)}`);

    const res = await request(app)
      .post('/api/v1/privacy/consent')
      .set('x-geo-country', 'DE')
      .send({ tenantKey: tenant.slug, purposes: { presence: 'granted' } });
    expect(res.status).toBe(201);
    expect(res.body.data.jurisdiction).toBe('EU');
    expect(res.body.data.purposes.presence).toBe('granted');
    expect(res.body.data.purposes.analytics).toBe('denied');
    expect(res.body.data.legalBasis).toBe('consent');

    const rows = await ConsentRecord.findAll({ where: { tenantId: tenant.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe('banner');
    expect(rows[0]?.ipHash).not.toBeNull();
    // Raw IP is never persisted — only the HMAC.
    expect(rows[0]?.ipHash).not.toContain('.');

    const applied = await AuditLog.findOne({ where: { action: 'privacy.rule_applied' } });
    expect(applied?.resourceId).toBe(rows[0]?.id);
    const recorded = await AuditLog.findOne({ where: { action: 'privacy.consent_recorded' } });
    expect(recorded).not.toBeNull();
  });

  test('the same cookie makes a banner grant persist across reads', async () => {
    if (harness === null) return;
    const { app } = harness;
    const agent = request.agent(app);
    const tenant = await seedTenant(`persist-${Math.random().toString(36).slice(2, 8)}`);

    const grant = await agent
      .post('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .send({ tenantKey: tenant.slug, purposes: { presence: 'denied' } });
    expect(grant.status).toBe(201);
    expect(grant.body.data.purposes.presence).toBe('denied');

    const read = await agent
      .get('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .query({ tenantKey: tenant.slug });
    // The prior explicit opt-out must survive the next decision.
    expect(read.body.data.purposes.presence).toBe('denied');
    expect(read.body.data.purposes.analytics).toBe('granted');
  });

  test('a default-granted purpose under an opt-out regime is not treated as explicit consent when re-evaluated under opt-in', async () => {
    if (harness === null) return;
    const { app } = harness;
    const agent = request.agent(app);
    const tenant = await seedTenant(`crossjur-${Math.random().toString(36).slice(2, 8)}`);

    // Opt-out regime (US): the visitor only denies analytics. `presence` is
    // granted purely by the jurisdiction default — never an explicit choice.
    const optOut = await agent
      .post('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .send({ tenantKey: tenant.slug, purposes: { analytics: 'denied' } });
    expect(optOut.status).toBe(201);
    expect(optOut.body.data.jurisdiction).toBe('US');
    expect(optOut.body.data.purposes.presence).toBe('granted'); // default-granted, not explicit
    expect(optOut.body.data.purposes.analytics).toBe('denied');

    // The persisted record must keep the raw explicit choices separate from the
    // effective purposes: presence was never explicitly set.
    const row = await ConsentRecord.findOne({
      where: { tenantId: tenant.id },
      order: [['created_at', 'DESC']],
    });
    expect(row?.purposes.presence).toBe('granted');
    expect(row?.explicitPurposes?.presence).toBeUndefined();
    expect(row?.explicitPurposes?.analytics).toBe('denied');

    // Same subject re-evaluated under an opt-in regime (EU): the default-granted
    // presence must NOT carry over as consent — there was no real grant.
    const optIn = await agent
      .get('/api/v1/privacy/consent')
      .set('x-geo-country', 'DE')
      .query({ tenantKey: tenant.slug });
    expect(optIn.status).toBe(200);
    expect(optIn.body.data.jurisdiction).toBe('EU');
    expect(optIn.body.data.purposes.presence).toBe('denied');
    expect(optIn.body.data.purposes.analytics).toBe('denied');
    expect(optIn.body.data.requiresOptIn).toContain('presence');
  });

  test('POST /privacy/consent/withdraw suppresses non-essential purposes', async () => {
    if (harness === null) return;
    const { app } = harness;
    const agent = request.agent(app);
    const tenant = await seedTenant(`withdraw-${Math.random().toString(36).slice(2, 8)}`);

    await agent
      .post('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .send({ tenantKey: tenant.slug, purposes: { presence: 'granted' } });
    const read = await agent.get('/api/v1/privacy/consent').query({ tenantKey: tenant.slug });
    const res = await agent
      .post('/api/v1/privacy/consent/withdraw')
      .set('x-geo-country', 'US')
      .set('X-XSRF-TOKEN', read.body.data.csrfToken as string)
      .send({ tenantKey: tenant.slug });
    expect(res.status).toBe(200);
    expect(res.body.data.purposes.presence).toBe('denied');
    expect(res.body.data.purposes.analytics).toBe('denied');
    expect(res.body.data.legalBasis).toBe('withdrawn');

    const withdrawn = await AuditLog.findOne({ where: { action: 'privacy.consent_withdrawn' } });
    expect(withdrawn).not.toBeNull();
  });

  test('a visitor can read, grant and withdraw without a tracked session', async () => {
    if (harness === null) return;
    const agent = request.agent(harness.app);
    const tenant = await seedTenant(`first-${Math.random().toString(36).slice(2, 8)}`);
    const where = { tenantId: tenant.id };

    // US: presence is allowed by default, so anything that tracks would show.
    const read = await agent
      .get('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .query({ tenantKey: tenant.slug });
    expect(read.status).toBe(200);
    const csrfToken = read.body.data.csrfToken as string;
    expect(await VisitorSession.count({ where })).toBe(0);
    expect(await ConsentRecord.count({ where })).toBe(0);

    const grant = await agent
      .post('/api/v1/privacy/consent')
      .set('x-geo-country', 'US')
      .set('X-XSRF-TOKEN', csrfToken)
      .send({ tenantKey: tenant.slug, purposes: { presence: 'granted' } });
    expect(grant.status).toBe(201);

    const withdraw = await agent
      .post('/api/v1/privacy/consent/withdraw')
      .set('x-geo-country', 'US')
      .set('X-XSRF-TOKEN', csrfToken)
      .send({ tenantKey: tenant.slug });
    expect(withdraw.status).toBe(200);
    expect(withdraw.body.data.purposes.presence).toBe('denied');
    expect(await VisitorSession.count({ where })).toBe(0);
    expect(await ConsentRecord.count({ where })).toBe(2);
  });

  test('Sec-GPC header suppresses non-essential tracking in an opt-out state', async () => {
    if (harness === null) return;
    const { app } = harness;
    const tenant = await seedTenant(`gpc-${Math.random().toString(36).slice(2, 8)}`);

    const res = await request(app)
      .get('/api/v1/privacy/consent')
      .set('Sec-GPC', '1')
      .set('x-geo-country', 'US')
      .query({ tenantKey: tenant.slug });
    expect(res.status).toBe(200);
    expect(res.body.data.gpc).toBe(true);
    expect(res.body.data.purposes.presence).toBe('denied');
    expect(res.body.data.purposes.analytics).toBe('denied');
  });

  test('POST /privacy/data-request fulfils and audits the request', async () => {
    if (harness === null) return;
    const { app } = harness;
    const tenant = await seedTenant(`dsr-${Math.random().toString(36).slice(2, 8)}`);

    const res = await request(app)
      .post('/api/v1/privacy/data-request')
      .send({ tenantKey: tenant.slug, type: 'delete' });
    // 200 rather than the former 202: the request is fulfilled inline now
    // (#121), so nothing is left outstanding to accept.
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('completed');
    expect(typeof res.body.data.requestId).toBe('string');

    const row = await AuditLog.findOne({
      where: { action: 'privacy.data_request', resourceId: res.body.data.requestId as string },
    });
    expect(row?.metadata).toMatchObject({ type: 'delete' });
  });

  test('an unknown tenant is rejected', async () => {
    if (harness === null) return;
    const { app } = harness;
    const res = await request(app)
      .post('/api/v1/privacy/consent')
      .send({ tenantKey: 'does-not-exist', purposes: { presence: 'granted' } });
    expect(res.status).toBe(400);
  });

  describe.each([true, false])('the tenant of the session (tracked: %s)', (tracked) => {
    test.each(CONSENT_WRITES)('%s refuses a session of another tenant', async (...write) => {
      if (harness === null) return;
      const [a, b] = [await randomTenant(), await randomTenant()];
      const visitor = await startVisitor(a, tracked);
      const before = [await rowsOf(a), await rowsOf(b)];
      expect(before[0]!.sessions).toHaveLength(tracked ? 1 : 0);
      expect(before[0]!.consents).toHaveLength(1);

      const res = await send(write, b, visitor);

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Visitor session is for another tenant');
      expect([await rowsOf(a), await rowsOf(b)]).toEqual(before);
      // The refusal leaves the session usable at its own tenant.
      expect((await send(WRITES[1]!, a, visitor)).status).toBe(200);
    });

    test.each(WRITES)('%s works at another tenant after the GET', async (...write) => {
      if (harness === null) return;
      const [a, b] = [await randomTenant(), await randomTenant()];
      const visitor = await startVisitor(a, tracked);
      const before = await rowsOf(a);

      const atB = await readConsent(b, visitor);
      expect(atB.isNew).toBe(true);
      expect(atB.visitor.token).not.toBe(visitor.token);

      expect((await send(write, b, atB.visitor)).status).toBe(write[3]);
      expect(await rowsOf(a)).toEqual(before);
    });

    test('every write works at its own tenant, and again after an erasure', async () => {
      if (harness === null) return;
      const tenant = await randomTenant();
      const visitor = await startVisitor(tenant, tracked);
      expect(await readConsent(tenant, visitor)).toEqual({ visitor, isNew: false });

      for (const write of [...WRITES, WRITES[1]!, WRITES[1]!]) {
        expect([write[0], (await send(write, tenant, visitor)).status]).toEqual([
          write[0],
          write[3],
        ]);
      }
    });
  });

  test('forgetting a subject removes only the row of the named tenant', async () => {
    if (harness === null) return;
    const [a, b] = [await randomTenant(), await randomTenant()];
    await startVisitor(a, true);
    const row = await VisitorSession.findOne({ where: { tenantId: a.id } });
    const { forgetBySubjectKey } = harness.services.visitorSession;

    await forgetBySubjectKey(row!.sessionCookieHash, b.id);
    expect(await VisitorSession.count({ where: { tenantId: a.id } })).toBe(1);

    await forgetBySubjectKey(row!.sessionCookieHash, a.id);
    expect(await VisitorSession.count({ where: { tenantId: a.id }, paranoid: false })).toBe(0);
  });

  test('the latest record decides the tenant of a visitor who is not tracked', async () => {
    if (harness === null) return;
    const [a, b] = [await randomTenant(), await randomTenant()];
    const visitor = await startVisitor(a, false);
    const record = await ConsentRecord.findOne({ where: { tenantId: a.id } });
    await addOlderConsentAt(record!, b.id);

    expect((await send(WRITES[1]!, b, visitor)).status).toBe(403);
    expect((await send(WRITES[1]!, a, visitor)).status).toBe(200);
  });

  test.each(WRITES)('%s works at its own tenant with an expired session', async (...write) => {
    if (harness === null) return;
    const tenant = await randomTenant();
    const visitor = await startVisitor(tenant, true);
    await VisitorSession.update(
      { firstSeenAt: new Date(0), lastSeenAt: new Date(0) },
      { where: { tenantId: tenant.id } },
    );
    expect(await readConsent(tenant, visitor)).toEqual({ visitor, isNew: false });
    expect((await send(write, tenant, visitor)).status).toBe(write[3]);
  });

  test.each(WRITES)('%s works with nothing stored, and with no session', async (...write) => {
    if (harness === null) return;
    const tenant = await randomTenant();
    const { visitor } = await readConsent(tenant);
    expect(await rowsOf(tenant)).toEqual({ sessions: [], chats: [], consents: [] });

    expect((await send(write, tenant, visitor)).status).toBe(write[3]);
    expect((await send(write, tenant)).status).toBe(write[3]);
  });

  test('GET /privacy/consent rejects an unknown tenant', async () => {
    if (harness === null) return;
    const res = await request(harness.app)
      .get('/api/v1/privacy/consent')
      .query({ tenantKey: 'does-not-exist' });
    expect(res.status).toBe(400);
  });
});
