import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createSequelize } from './mysql.js';

import type { Env } from './env.js';
import type { Logger } from 'pino';
import type { Sequelize } from 'sequelize';

const logger = pino({ level: 'silent' });
const baseEnv: Pick<
  Env,
  | 'DB_HOST'
  | 'DB_PORT'
  | 'DB_NAME'
  | 'DB_USER'
  | 'DB_PASS'
  | 'NODE_ENV'
  | 'ALLOW_PLAINTEXT_BACKENDS'
> = {
  DB_HOST: 'localhost',
  DB_PORT: 3306,
  DB_NAME: 'db',
  DB_USER: 'user',
  DB_PASS: 'pass',
  NODE_ENV: 'test',
  ALLOW_PLAINTEXT_BACKENDS: false,
};

interface Ssl {
  rejectUnauthorized?: boolean;
  ca?: string;
}

/**
 * Read the resolved `dialectOptions.ssl` off a built Sequelize instance.
 * `options` is runtime-only (not in Sequelize 6's public types), so reach it
 * through a narrow cast rather than `any`.
 * @param sequelize - The instance built by createSequelize.
 * @returns The ssl config, or undefined when TLS is off.
 */
function sslOf(sequelize: Sequelize): Ssl | undefined {
  const withOptions = sequelize as unknown as {
    options: { dialectOptions?: { ssl?: Ssl | undefined } };
  };
  return withOptions.options.dialectOptions?.ssl;
}

/**
 * Read the resolved `logging` function off a built Sequelize instance, the
 * same narrow-cast approach as {@link sslOf}.
 * @param sequelize - The instance built by createSequelize.
 * @returns The logging option, either `false` or a `(sql: string) => void`.
 */
function loggingOf(sequelize: Sequelize): false | ((sql: string) => void) {
  const withOptions = sequelize as unknown as {
    options: { logging: false | ((sql: string) => void) };
  };
  return withOptions.options.logging;
}

describe('createSequelize SQL logging', () => {
  it('disables query logging outside development', () => {
    const sequelize = createSequelize({ ...baseEnv, DB_SSL: false, DB_SSL_CA: '' }, logger);
    expect(loggingOf(sequelize)).toBe(false);
  });

  it('logs each query at debug level in development', () => {
    const debugSpy = vi.fn();
    const devLogger = { debug: debugSpy } as unknown as Logger;
    const sequelize = createSequelize(
      { ...baseEnv, NODE_ENV: 'development', DB_SSL: false, DB_SSL_CA: '' },
      devLogger,
    );
    const logging = loggingOf(sequelize);
    expect(typeof logging).toBe('function');
    if (typeof logging === 'function') logging('SELECT 1');
    expect(debugSpy).toHaveBeenCalledExactlyOnceWith({ sql: 'SELECT 1' }, 'sql');
  });
});

describe('createSequelize DB TLS', () => {
  it('omits ssl when DB_SSL is false (local docker-compose stays plaintext)', () => {
    const sequelize = createSequelize({ ...baseEnv, DB_SSL: false, DB_SSL_CA: '' }, logger);
    expect(sslOf(sequelize)).toBeUndefined();
  });

  it('enables verified ssl with the provider CA when DB_SSL is true', () => {
    const sequelize = createSequelize(
      { ...baseEnv, DB_SSL: true, DB_SSL_CA: '-----BEGIN CERTIFICATE-----' },
      logger,
    );
    expect(sslOf(sequelize)).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true,
      ca: '-----BEGIN CERTIFICATE-----',
    });
  });

  it('enables ssl without a ca when DB_SSL is true but no CA is supplied', () => {
    const sequelize = createSequelize({ ...baseEnv, DB_SSL: true, DB_SSL_CA: '' }, logger);
    expect(sslOf(sequelize)).toEqual({ rejectUnauthorized: true, verifyIdentity: true });
  });
});

/**
 * Read `dialectOptions.allowPublicKeyRetrieval` off a built Sequelize instance.
 * @param sequelize - The instance built by createSequelize.
 * @returns The flag, or undefined when it is absent.
 */
function publicKeyOf(sequelize: Sequelize): boolean | undefined {
  const withOptions = sequelize as unknown as {
    options: { dialectOptions?: { allowPublicKeyRetrieval?: boolean } };
  };
  return withOptions.options.dialectOptions?.allowPublicKeyRetrieval;
}

describe('createSequelize allowPublicKeyRetrieval (CISO-113)', () => {
  const build = (extra: Partial<Env>): Sequelize =>
    createSequelize({ ...baseEnv, DB_SSL: false, DB_SSL_CA: '', ...extra }, logger);

  it('sets the flag in development without TLS', () => {
    expect(publicKeyOf(build({ NODE_ENV: 'development' }))).toBe(true);
  });

  it('sets the flag in test without TLS', () => {
    expect(publicKeyOf(build({ NODE_ENV: 'test' }))).toBe(true);
  });

  it('sets the flag in production without TLS only with ALLOW_PLAINTEXT_BACKENDS', () => {
    expect(publicKeyOf(build({ NODE_ENV: 'production', ALLOW_PLAINTEXT_BACKENDS: true }))).toBe(
      true,
    );
  });

  it('omits the flag in production without ALLOW_PLAINTEXT_BACKENDS', () => {
    expect(publicKeyOf(build({ NODE_ENV: 'production' }))).toBeUndefined();
  });

  it.each(['development', 'test', 'production'] as const)(
    'omits the flag when DB_SSL is on (%s), even with ALLOW_PLAINTEXT_BACKENDS',
    (nodeEnv) => {
      const sequelize = build({
        NODE_ENV: nodeEnv,
        DB_SSL: true,
        DB_SSL_CA: '-----BEGIN CERTIFICATE-----',
        ALLOW_PLAINTEXT_BACKENDS: true,
      });
      expect(publicKeyOf(sequelize)).toBeUndefined();
    },
  );
});
