import { Sequelize, type Options } from 'sequelize';

import type { Env } from './env.js';
import type { Logger } from 'pino';

/**
 * Build the Sequelize instance for the livechat MySQL database.
 * @param env - Validated env containing MySQL connection vars.
 * @param logger - Pino logger; Sequelize SQL queries log at `debug`.
 * @returns A configured (but not yet connected) Sequelize instance.
 */
export function createSequelize(
  env: Pick<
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
  logger: Logger,
): Sequelize {
  // TLS is opt-in (DB_SSL) so local docker-compose stays plaintext. When on,
  // verify the server cert against the provider CA if one was supplied, and that
  // the certificate names the host connected to: mysql2 checks the host name only
  // when `verifyIdentity` is set, so without it any certificate the CA issued is
  // accepted for any host. Keep in step with api/src/db/config.cjs.
  const ssl = env.DB_SSL
    ? {
        rejectUnauthorized: true,
        verifyIdentity: true,
        ...(env.DB_SSL_CA !== '' && { ca: env.DB_SSL_CA }),
      }
    : undefined;
  // mysql2 3.27 will not fetch the server's RSA public key over a connection
  // without TLS unless told to (the key could be swapped on the network path).
  // A first sign-in to MySQL 8 with caching_sha2_password needs it, so allow it
  // only where plaintext is the intended choice: TLS off, and either not
  // production or ALLOW_PLAINTEXT_BACKENDS (the self-hosted stack). With TLS on,
  // or in production without that opt-out, the key is absent. Keep in step with
  // api/src/db/config.cjs; a test compares the two.
  const allowPublicKeyRetrieval =
    !env.DB_SSL && (env.NODE_ENV !== 'production' || env.ALLOW_PLAINTEXT_BACKENDS);
  const options: Options = {
    dialect: 'mysql',
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    username: env.DB_USER,
    password: env.DB_PASS,
    dialectOptions: { ssl, ...(allowPublicKeyRetrieval && { allowPublicKeyRetrieval: true }) },
    logging:
      env.NODE_ENV === 'development'
        ? (sql: string) => {
            logger.debug({ sql }, 'sql');
          }
        : false,
    define: {
      timestamps: true,
      paranoid: true,
      underscored: true,
    },
    pool: {
      max: 10,
      min: 0,
      acquire: 30_000,
      idle: 10_000,
    },
  };

  return new Sequelize(options);
}
