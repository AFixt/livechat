import type { Env } from './env.js';

/**
 * Refuse to boot in production unless both the database and Redis connections
 * use TLS (#217). Without this, a deploy that forgets `DB_SSL` / `REDIS_TLS`
 * would silently carry credentials, session state and chat metadata in
 * plaintext between the app and its managed backends.
 *
 * Certificates are always verified when TLS is on (`rejectUnauthorized: true`
 * in `createSequelize` / `createRedis`), so "TLS on" means "verified TLS".
 * @param env - Validated env.
 * @throws If `NODE_ENV` is `production` and `DB_SSL` is on with an empty
 *   `DB_SSL_CA`; or if `ALLOW_PLAINTEXT_BACKENDS` is not set and either `DB_SSL`
 *   or `REDIS_TLS` is off.
 */
export function assertSecureTransport(
  env: Pick<Env, 'NODE_ENV' | 'DB_SSL' | 'DB_SSL_CA' | 'REDIS_TLS' | 'ALLOW_PLAINTEXT_BACKENDS'>,
): void {
  if (env.NODE_ENV !== 'production') return;
  // TLS on without a CA accepts any publicly trusted certificate for any host
  // (mysql2 does not check the host name), so it is refused even where the
  // plaintext opt-out is set (CISO-113).
  if (env.DB_SSL && env.DB_SSL_CA === '') {
    throw new Error(
      'Refusing to start in production with DB_SSL=true and no DB_SSL_CA. Set DB_SSL_CA to the provider CA.',
    );
  }
  if (env.ALLOW_PLAINTEXT_BACKENDS) return;
  const missing = [
    ...(env.DB_SSL ? [] : ['DB_SSL=true']),
    ...(env.REDIS_TLS ? [] : ['REDIS_TLS=true']),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Refusing to start in production without verified TLS to the database and Redis. Set ${missing.join(' and ')} (with DB_SSL_CA / REDIS_TLS_CA from the provider).`,
    );
  }
}
