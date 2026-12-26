import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/config/logger.js';
import { Invitation, Tenant, User } from '../../src/models/index.js';
import { createServices } from '../../src/services/index.js';

import { integrationDbUp, probeHarness, waitUntil } from './setup.js';

import type { Express } from 'express';
import type { Logger } from 'pino';

type Harness = Awaited<ReturnType<typeof probeHarness>>;

const ADMIN = { email: 'log-admin@example.com', password: 'Admin!Password1' };

describe.skipIf(!integrationDbUp)('request log redaction', () => {
  let harness: Harness;
  let app: Express;
  let logger: Logger;
  /** Every line the app logged, as written. */
  const lines: string[] = [];

  beforeAll(async () => {
    harness = await probeHarness();
    if (harness === null) {
      console.warn('[integration] MySQL or Redis not reachable — skipping');
      return;
    }
    const { env, redis } = harness;
    // The real logger and the real app wiring, with the output captured.
    logger = createLogger(
      { NODE_ENV: 'test', LOG_LEVEL: 'trace' },
      { write: (line: string) => void lines.push(line) },
    );
    app = createApp({
      env,
      logger,
      redis,
      services: createServices({ env, logger, redis }),
      skipRateLimit: true,
    });
    await Tenant.create({
      name: 'Tenant-log',
      slug: 'log-t',
      status: 'active',
      domain: null,
      expiresAt: null,
      settings: null,
      allowedOrigins: null,
    });
    await User.create({
      email: ADMIN.email,
      passwordHash: ADMIN.password,
      firstName: 'Log',
      lastName: 'Admin',
      role: 'super_admin',
      tenantId: null,
      status: 'active',
      emailVerified: true,
      emailVerificationToken: null,
      emailVerificationExpires: null,
      passwordResetToken: null,
      passwordResetExpires: null,
      lockedUntil: null,
      lastLoginAt: null,
      phone: null,
      timezone: null,
      avatarUrl: null,
      preferences: null,
    });
  }, 60_000);

  afterAll(async () => {
    if (harness !== null) await harness.cleanup();
  });

  /**
   * Wait for the request line, so that an empty log cannot pass.
   * @param correlationId - The id the request was sent with.
   */
  async function waitForRequestLine(correlationId: string): Promise<void> {
    await waitUntil(
      () => lines.some((l) => l.includes(correlationId) && l.includes('request completed')),
      `the request line for ${correlationId} was not logged`,
    );
  }

  /**
   * Start a visitor session.
   * @param correlationId - Id to find the request line by.
   * @returns The visitor cookie value, as sent by the server.
   */
  async function startSession(correlationId: string): Promise<string> {
    const res = await request(app)
      .post('/api/v1/visitor/session')
      .set('x-geo-country', 'US')
      .set('x-correlation-id', correlationId)
      .send({ tenantKey: 'log-t' });
    expect(res.status).toBe(201);
    const value = /livechat_visitor=([^;]+)/.exec(String(res.headers['set-cookie']))?.[1];
    if (value === undefined) throw new Error('no visitor cookie in the response');
    await waitForRequestLine(correlationId);
    return value;
  }

  /**
   * Assert that no logged line holds the visitor session value in any form.
   * @param value - The cookie value, URL-encoded.
   */
  function expectNotLogged(value: string): void {
    const log = lines.join('');
    expect(log).not.toContain(value);
    expect(log).not.toContain(decodeURIComponent(value));
  }

  test('leaves out the Set-Cookie response header', async () => {
    if (harness === null) return;
    lines.length = 0;

    expectNotLogged(await startSession('log-set-cookie'));
  });

  test('leaves out the X-Visitor-Session request header', async () => {
    if (harness === null) return;
    const value = decodeURIComponent(await startSession('log-header-setup'));
    lines.length = 0;

    // The chat lookup reads the header: 401 would mean it was not accepted.
    const res = await request(app)
      .get('/api/v1/visitor/chats/current')
      .set('X-Visitor-Session', value)
      .set('x-correlation-id', 'log-header');
    expect(res.status).toBe(200);
    await waitForRequestLine('log-header');

    expectNotLogged(encodeURIComponent(value));
  });

  /** The form of every reset and invitation token. */
  const TOKEN = /[0-9a-f]{64}/;

  /**
   * Log in as the admin.
   * @returns The access token.
   */
  async function adminToken(): Promise<string> {
    const login = await request(app).post('/api/v1/auth/login').send(ADMIN);
    return login.body.data.accessToken as string;
  }

  /**
   * Read the error that the last request logged.
   * @returns The logged error.
   */
  function loggedError(): Record<string, unknown> {
    const line = lines.find((l) => l.includes('unhandled error'));
    expect(line).toBeDefined();
    return (JSON.parse(line!) as { err: Record<string, unknown> }).err;
  }

  describe('a model error', () => {
    const NEW_USER = { email: 'new-user@example.com', password: 'Typed!Password1', lastName: 'B' };

    afterEach(async () => {
      if (harness === null) return;
      await Invitation.destroy({ where: { email: NEW_USER.email }, force: true });
      await User.update({ passwordResetToken: null }, { where: { email: ADMIN.email } });
    });

    /** Assert that the log holds no secret and no email address. */
    function expectNoRecord(): void {
      const log = lines.join('');
      expect(log).not.toMatch(TOKEN);
      expect(log).not.toMatch(/\$2[aby]\$/);
      expect(log).not.toContain(NEW_USER.password);
      expect(log).not.toContain('@example.com');
    }

    /**
     * Register the new user with a fresh invitation.
     * @param firstName - The first name to send.
     * @returns The response status.
     */
    async function register(firstName: string): Promise<number> {
      const invited = await request(app)
        .post('/api/v1/invitations')
        .set('Authorization', `Bearer ${await adminToken()}`)
        .send({ email: NEW_USER.email, role: 'admin' });
      expect(invited.status).toBe(201);
      const invitation = await Invitation.findOne({ where: { email: NEW_USER.email } });
      lines.length = 0;
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({ ...NEW_USER, firstName, token: invitation!.token });
      return res.status;
    }

    const REFUSED_NAME = {
      type: 'ValidationError',
      message: expect.stringContaining('firstName'),
      aggregateErrors: [{ message: expect.stringContaining('firstName') }],
    };

    test('leaves the record out of a refused user update', async () => {
      if (harness === null) return;
      const authorization = `Bearer ${await adminToken()}`;
      const admin = await User.findOne({ where: { email: ADMIN.email } });
      await admin!.update({ passwordResetToken: 'cd'.repeat(32) });
      lines.length = 0;

      const res = await request(app)
        .patch(`/api/v1/users/${admin!.id}`)
        .set('Authorization', authorization)
        .send({ firstName: ' ' });

      expect(res.status).toBe(500);
      expect(loggedError()).toMatchObject(REFUSED_NAME);
      expectNoRecord();
    });

    test('leaves the record out of a refused registration', async () => {
      if (harness === null) return;
      expect(await register(' ')).toBe(500);
      expect(loggedError()).toMatchObject(REFUSED_NAME);
      expectNoRecord();
    });

    test('leaves the record and its values out of a duplicate', async () => {
      if (harness === null) return;
      const { sequelize } = harness;
      await sequelize.query('ALTER TABLE users ADD UNIQUE INDEX refuse_name (first_name)');
      try {
        expect(await register('Log')).toBe(500);
      } finally {
        await sequelize.query('ALTER TABLE users DROP INDEX refuse_name');
      }
      const err = loggedError();
      expect(err).toMatchObject({ type: 'UniqueConstraintError', stack: expect.any(String) });
      expect(err).not.toHaveProperty('fields');
      expect(err).toHaveProperty('aggregateErrors.0.message');
      expect(err).not.toHaveProperty('aggregateErrors.0.value');
      expectNoRecord();
    });

    test('keeps the detail of a grouped connection error', () => {
      if (harness === null) return;
      lines.length = 0;
      const refused = { code: 'ECONNREFUSED', address: '127.0.0.1', port: 3306 };
      const cause = Object.assign(new Error('connect ECONNREFUSED'), refused);
      logger.error({ err: new AggregateError([cause]) }, 'unhandled error');
      expect(loggedError()).toMatchObject({ aggregateErrors: [refused] });
    });
  });

  describe('a failed query', () => {
    const token = 'ab'.repeat(32);

    /**
     * Send a request while the schema is changed so that its query fails, and
     * assert that the error is logged without a token.
     * @param change - Statement that makes the query fail.
     * @param undo - Statement that restores the schema.
     * @param send - Sends the request.
     */
    async function expectFailureWithoutToken(
      change: string,
      undo: string,
      send: () => request.Test,
    ): Promise<void> {
      const { sequelize } = harness!;
      lines.length = 0;
      await sequelize.query(change);
      try {
        expect((await send()).status).toBe(500);
      } finally {
        await sequelize.query(undo);
      }
      expect(loggedError()).toMatchObject({
        type: 'DatabaseError',
        message: expect.any(String),
        stack: expect.any(String),
      });
      expect(lines.join('')).not.toMatch(TOKEN);
    }

    test.each([
      [
        'reset token',
        'users',
        'password_reset_token',
        () =>
          request(app)
            .post('/api/v1/auth/reset-password')
            .send({ token, password: 'BrandNew!Pass1' }),
      ],
      [
        'invitation token',
        'invitations',
        'token',
        () =>
          request(app)
            .post('/api/v1/auth/register')
            .send({ ...ADMIN, token, firstName: 'A', lastName: 'B' }),
      ],
    ])('leaves the %s out of a failed lookup', async (_name, table, column, send) => {
      if (harness === null) return;
      await expectFailureWithoutToken(
        `ALTER TABLE ${table} RENAME COLUMN ${column} TO renamed`,
        `ALTER TABLE ${table} RENAME COLUMN renamed TO ${column}`,
        send,
      );
    });

    test('leaves a new reset token out of a failed write', async () => {
      if (harness === null) return;
      await expectFailureWithoutToken(
        'ALTER TABLE users ADD CONSTRAINT refuse_token CHECK (password_reset_token IS NULL)',
        'ALTER TABLE users DROP CHECK refuse_token',
        () => request(app).post('/api/v1/auth/forgot-password').send({ email: ADMIN.email }),
      );
    });

    test('leaves a new invitation token out of a failed write', async () => {
      if (harness === null) return;
      const accessToken = await adminToken();
      await expectFailureWithoutToken(
        "ALTER TABLE invitations ADD CONSTRAINT refuse_token CHECK (token = '')",
        'ALTER TABLE invitations DROP CHECK refuse_token',
        () =>
          request(app)
            .post('/api/v1/invitations')
            .set('Authorization', `Bearer ${accessToken}`)
            .send({ email: 'invitee@example.com', role: 'admin' }),
      );
    });
  });
});
