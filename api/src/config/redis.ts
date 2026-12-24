import Redis, { type Redis as RedisClient } from 'ioredis';

import type { Env } from './env.js';
import type { Logger } from 'pino';

/**
 * Build an ioredis client for the livechat Redis.
 * @param env - Validated env containing Redis connection vars.
 * @param logger - Pino logger; connection errors log at `error`.
 * @returns A connected (lazy) ioredis client.
 */
export function createRedis(
  env: Pick<Env, 'REDIS_HOST' | 'REDIS_PORT' | 'REDIS_TLS' | 'REDIS_TLS_CA'>,
  logger: Logger,
): RedisClient {
  // TLS is opt-in (REDIS_TLS) so local docker-compose stays plaintext. When on,
  // always verify the server cert (against the provider CA if one was supplied).
  const tls = env.REDIS_TLS
    ? {
        rejectUnauthorized: true,
        // Verify against the host we dialled, not an IP the provider resolved.
        servername: env.REDIS_HOST,
        ...(env.REDIS_TLS_CA !== '' && { ca: env.REDIS_TLS_CA }),
      }
    : undefined;
  const client = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(tls && { tls }),
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  });

  client.on('error', (error: Error) => {
    logger.error({ err: error }, 'redis error');
  });

  return client;
}
