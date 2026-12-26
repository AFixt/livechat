import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/config/logger.js';
import { Tenant } from '../../src/models/index.js';
import { createServices } from '../../src/services/index.js';

import { integrationDbUp, probeHarness, waitUntil } from './setup.js';

import type { Express } from 'express';

type Harness = Awaited<ReturnType<typeof probeHarness>>;

describe.skipIf(!integrationDbUp)('request log redaction', () => {
  let harness: Harness;
  let app: Express;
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
    const logger = createLogger(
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
});
