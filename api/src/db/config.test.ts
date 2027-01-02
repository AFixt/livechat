import { createRequire } from 'node:module';

import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSequelize } from '../config/mysql.js';

import type { Env } from '../config/env.js';
import type { Sequelize } from 'sequelize';

/**
 * The Sequelize CLI config (CommonJS, reads process.env) and the app config
 * (createSequelize, takes the validated env) decide TLS and the public-key flag
 * separately. This test loads both over the whole matrix and checks they agree
 * (CISO-113), so a change to one cannot leave the other behind.
 */
const require = createRequire(import.meta.url);
const CONFIG_PATH = require.resolve('./config.cjs');
const CA = '-----BEGIN CERTIFICATE-----';

interface DialectOptions {
  ssl?: unknown;
  allowPublicKeyRetrieval?: boolean;
}

interface Scenario {
  nodeEnv: 'development' | 'test' | 'production';
  dbSsl: boolean;
  allowPlaintext: boolean;
}

const matrix: Scenario[] = (['development', 'test', 'production'] as const).flatMap((nodeEnv) =>
  [false, true].flatMap((dbSsl) =>
    [false, true].map((allowPlaintext) => ({ nodeEnv, dbSsl, allowPlaintext })),
  ),
);

/**
 * Load the CLI config for one environment, fresh.
 * @param s - The scenario.
 * @returns The CLI config's dialectOptions for that NODE_ENV.
 */
function cliOptions(s: Scenario): DialectOptions {
  vi.stubEnv('NODE_ENV', s.nodeEnv);
  vi.stubEnv('DB_SSL', s.dbSsl ? 'true' : 'false');
  vi.stubEnv('DB_SSL_CA', s.dbSsl ? CA : '');
  vi.stubEnv('ALLOW_PLAINTEXT_BACKENDS', s.allowPlaintext ? 'true' : 'false');
  Reflect.deleteProperty(require.cache, CONFIG_PATH);
  const config = require(CONFIG_PATH) as Record<string, { dialectOptions: DialectOptions }>;
  return config[s.nodeEnv]!.dialectOptions;
}

/**
 * Build the app's Sequelize for the same scenario.
 * @param s - The scenario.
 * @returns The app's dialectOptions.
 */
function appOptions(s: Scenario): DialectOptions {
  const sequelize: Sequelize = createSequelize(
    {
      DB_HOST: 'h',
      DB_PORT: 3306,
      DB_NAME: 'd',
      DB_USER: 'u',
      DB_PASS: 'p',
      DB_SSL: s.dbSsl,
      DB_SSL_CA: s.dbSsl ? CA : '',
      NODE_ENV: s.nodeEnv,
      ALLOW_PLAINTEXT_BACKENDS: s.allowPlaintext,
    } satisfies Pick<
      Env,
      | 'DB_HOST'
      | 'DB_PORT'
      | 'DB_NAME'
      | 'DB_USER'
      | 'DB_PASS'
      | 'DB_SSL'
      | 'DB_SSL_CA'
      | 'NODE_ENV'
      | 'ALLOW_PLAINTEXT_BACKENDS'
    >,
    pino({ level: 'silent' }),
  );
  return (sequelize as unknown as { options: { dialectOptions: DialectOptions } }).options
    .dialectOptions;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Sequelize CLI config vs createSequelize (CISO-113)', () => {
  // The CLI refuses to load in production without TLS or the opt-out, so that
  // one scenario has no options to compare (its refusal is tested below).
  const loadable = matrix.filter(
    (s) => !(s.nodeEnv === 'production' && !s.dbSsl && !s.allowPlaintext),
  );

  it.each(loadable)('agree on ssl and allowPublicKeyRetrieval: %o', (scenario) => {
    const cli = cliOptions(scenario);
    const app = appOptions(scenario);
    expect(cli.allowPublicKeyRetrieval).toBe(app.allowPublicKeyRetrieval);
    expect(cli.ssl).toEqual(app.ssl);
  });

  it('checks the host name whenever TLS is on, in the app and the CLI', () => {
    const withTls = loadable.filter((s) => s.dbSsl);
    expect(withTls.length).toBeGreaterThan(0);
    for (const s of withTls) {
      expect((cliOptions(s).ssl as { verifyIdentity?: boolean }).verifyIdentity).toBe(true);
      expect((appOptions(s).ssl as { verifyIdentity?: boolean }).verifyIdentity).toBe(true);
    }
  });

  it('sets the flag in exactly the plaintext-by-choice cases', () => {
    const flagged = loadable.filter((s) => cliOptions(s).allowPublicKeyRetrieval === true);
    expect(flagged).toEqual(
      loadable.filter((s) => !s.dbSsl && (s.nodeEnv !== 'production' || s.allowPlaintext)),
    );
    // development x2 (allowPlaintext on/off), test x2, production with the opt-out.
    expect(flagged).toHaveLength(5);
  });

  it('refuses to load in production with DB_SSL=true and no DB_SSL_CA', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DB_SSL', 'true');
    vi.stubEnv('DB_SSL_CA', '');
    Reflect.deleteProperty(require.cache, CONFIG_PATH);
    expect(() => require(CONFIG_PATH)).toThrow(/DB_SSL=true and no DB_SSL_CA/);
  });

  it('reads DB_SSL as the app does: 1 turns TLS on for migrations too', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DB_SSL', '1');
    vi.stubEnv('DB_SSL_CA', CA);
    Reflect.deleteProperty(require.cache, CONFIG_PATH);
    const config = require(CONFIG_PATH) as Record<string, { dialectOptions: DialectOptions }>;
    expect(config['production']!.dialectOptions.ssl).toMatchObject({ rejectUnauthorized: true });
  });

  it('refuses a DB_SSL value the app would refuse', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('DB_SSL', 'yes');
    Reflect.deleteProperty(require.cache, CONFIG_PATH);
    expect(() => require(CONFIG_PATH)).toThrow(/DB_SSL must be true or false/);
  });

  it('refuses to load in production without TLS, unless plaintext is opted into', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DB_SSL', 'false');
    vi.stubEnv('ALLOW_PLAINTEXT_BACKENDS', 'false');
    Reflect.deleteProperty(require.cache, CONFIG_PATH);
    expect(() => require(CONFIG_PATH)).toThrow(/without verified TLS/);
  });
});
