import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Stub dotenv so no test ever reads a real `.env` off disk. The README tells
// contributors to `cp api/.env.example api/.env`; without this stub, that file
// would repopulate vars a test just cleared (and inject its PORT), making the
// suite pass or fail based on an untracked file. See loadEnv's guard (#81).
vi.mock('dotenv', () => ({ config: vi.fn() }));

const REQUIRED_ENV: Record<string, string> = {
  DB_HOST: 'localhost',
  DB_NAME: 'livechat',
  DB_USER: 'livechat_user',
  DB_PASS: 'livechat_pass',
  REDIS_HOST: 'localhost',
  JWT_ACCESS_SECRET: 'access-secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  COOKIE_SECRET: 'cookie-secret',
  APP_URL: 'http://localhost:3000',
  API_URL: 'http://localhost:3001',
  WIDGET_URL: 'http://localhost:3002',
  SMTP_HOST: 'localhost',
  // S3_* are intentionally absent: attachments are deferred (#80) and the vars
  // are optional. Their optionality is asserted separately below.
};

const REQUIRED_KEYS = Object.keys(REQUIRED_ENV);
const TRANSPORT_KEYS = ['DB_SSL', 'DB_SSL_CA', 'REDIS_TLS', 'ALLOW_PLAINTEXT_BACKENDS'];

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const key of [...REQUIRED_KEYS, ...TRANSPORT_KEYS]) savedEnv[key] = process.env[key];
  savedEnv['NODE_ENV'] = process.env['NODE_ENV'];
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

describe('loadEnv', () => {
  it('accepts a fully-populated, valid environment', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    process.env['NODE_ENV'] = 'test';

    const { loadEnv } = await import('./env.js');
    const env = loadEnv();

    expect(env.DB_HOST).toBe('localhost');
    expect(env.NODE_ENV).toBe('test');
    // Defaulted values prove the schema actually ran rather than passing
    // through untouched input.
    expect(env.PORT).toBe(3000);
    expect(env.DB_SSL).toBe(false);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('exits the process (via the envalid default reporter) when required vars are missing', async () => {
    for (const key of REQUIRED_KEYS) Reflect.deleteProperty(process.env, key);
    process.env['NODE_ENV'] = 'test';

    // envalid's default reporter binds `console.error` once, at module load
    // (`var defaultLogger = console.error.bind(console)`), before this test
    // gets a chance to spy on it — so only `process.exit` is observable here.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    const { loadEnv } = await import('./env.js');
    loadEnv();

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('boots without S3_* vars — attachments are deferred (#80), so they are optional', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    process.env['NODE_ENV'] = 'production';
    // Production refuses to boot without TLS to DB + Redis (#217).
    process.env['DB_SSL'] = 'true';
    process.env['DB_SSL_CA'] = '-----BEGIN CERTIFICATE-----';
    process.env['REDIS_TLS'] = 'true';
    // Explicitly ensure the S3 credentials are absent from the environment.
    for (const key of ['S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET', 'S3_ENDPOINT']) {
      Reflect.deleteProperty(process.env, key);
    }

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    const { loadEnv } = await import('./env.js');
    const env = loadEnv();

    // Missing S3 vars must NOT trigger the envalid failure reporter/exit.
    expect(exitSpy).not.toHaveBeenCalled();
    // They fall back to their documented defaults instead of being required.
    expect(env.S3_ACCESS_KEY).toBe('');
    expect(env.S3_SECRET_KEY).toBe('');
    expect(env.S3_BUCKET).toBe('');
    expect(env.S3_ENDPOINT).toBe('');
    expect(env.S3_REGION).toBe('us-east-1');
  });

  it.each([
    ['DB_SSL', { REDIS_TLS: 'true' }, ['DB_SSL=true']],
    ['REDIS_TLS', { DB_SSL: 'true', DB_SSL_CA: '-----BEGIN CERTIFICATE-----' }, ['REDIS_TLS=true']],
    ['both', {}, ['DB_SSL=true', 'REDIS_TLS=true']],
  ])('refuses to boot in production when %s is not enabled (#217)', async (_name, tls, named) => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    for (const key of TRANSPORT_KEYS) {
      Reflect.deleteProperty(process.env, key);
    }
    Object.assign(process.env, tls);
    process.env['NODE_ENV'] = 'production';

    const { loadEnv } = await import('./env.js');
    expect(() => loadEnv()).toThrow(/Refusing to start in production/);
    for (const token of named) expect(() => loadEnv()).toThrow(token);
  });

  it.each([
    ['without the plaintext opt-out', {}],
    ['with the plaintext opt-out', { ALLOW_PLAINTEXT_BACKENDS: 'true' }],
  ])(
    'refuses to boot in production with DB_SSL=true and no DB_SSL_CA, %s (CISO-113)',
    async (_name, extra) => {
      for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
      for (const key of TRANSPORT_KEYS) Reflect.deleteProperty(process.env, key);
      Object.assign(process.env, { DB_SSL: 'true', REDIS_TLS: 'true', ...extra });
      process.env['NODE_ENV'] = 'production';

      const { loadEnv } = await import('./env.js');
      expect(() => loadEnv()).toThrow(/DB_SSL=true and no DB_SSL_CA/);
    },
  );

  it('boots in production with DB_SSL=true and a DB_SSL_CA (CISO-113)', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    for (const key of TRANSPORT_KEYS) Reflect.deleteProperty(process.env, key);
    Object.assign(process.env, {
      DB_SSL: 'true',
      DB_SSL_CA: '-----BEGIN CERTIFICATE-----',
      REDIS_TLS: 'true',
    });
    process.env['NODE_ENV'] = 'production';

    const { loadEnv } = await import('./env.js');
    expect(() => loadEnv()).not.toThrow();
  });

  it('allows plaintext backends in production only with the explicit opt-out (#217)', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    for (const key of ['DB_SSL', 'REDIS_TLS']) Reflect.deleteProperty(process.env, key);
    process.env['NODE_ENV'] = 'production';
    process.env['ALLOW_PLAINTEXT_BACKENDS'] = 'true';

    const { loadEnv } = await import('./env.js');
    expect(() => loadEnv()).not.toThrow();
  });

  it('does not require TLS outside production (#217)', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    for (const key of ['DB_SSL', 'REDIS_TLS']) Reflect.deleteProperty(process.env, key);
    process.env['NODE_ENV'] = 'development';

    const { loadEnv } = await import('./env.js');
    expect(() => loadEnv()).not.toThrow();
  });

  it('loads a local .env in development but never under test', async () => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) process.env[key] = value;
    const { config } = await import('dotenv');
    vi.mocked(config).mockClear();

    // test: the suite owns process.env, so a stray cwd `.env` must be ignored.
    process.env['NODE_ENV'] = 'test';
    const { loadEnv } = await import('./env.js');
    loadEnv();
    expect(config).not.toHaveBeenCalled();

    // development: `npm run dev` relies on dotenv to load api/.env.
    process.env['NODE_ENV'] = 'development';
    loadEnv();
    expect(config).toHaveBeenCalledOnce();
  });
});
