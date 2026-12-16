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
 * @throws If `NODE_ENV` is `production`, `ALLOW_PLAINTEXT_BACKENDS` is not set,
 *   and either `DB_SSL` or `REDIS_TLS` is off.
 */
export function assertSecureTransport(
  env: Pick<Env, 'NODE_ENV' | 'DB_SSL' | 'REDIS_TLS' | 'ALLOW_PLAINTEXT_BACKENDS'>,
): void {
  if (env.NODE_ENV !== 'production' || env.ALLOW_PLAINTEXT_BACKENDS) return;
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
