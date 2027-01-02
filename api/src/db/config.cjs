// Sequelize CLI config — intentionally CommonJS so `sequelize-cli` can require it.
// Reads from process.env directly; no envalid here because the CLI is run
// out-of-band (migrations) and may legitimately run with a subset of the
// full app env.

// Load api/.env for local `npm run migrate`/`seed` so a clean clone works
// (#81). dotenv never overrides already-set variables, so CI/production (which
// supply env directly) are unaffected; production never reads the file. `test`
// is excluded to match api/src/config/env.ts, so a stray cwd `.env` cannot leak
// into any sequelize-cli invocation a test might trigger.
if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
  try {
    require('dotenv').config();
  } catch {
    // dotenv is a dependency; this guard only protects an unusual install.
  }
}

/**
 * Read a boolean env var the way the app does (envalid `bool`): t/true/1 and
 * f/false/0, unset or empty meaning off. Anything else is refused, as the app
 * refuses to start on it. A looser test (`=== 'true'`) let DB_SSL=1 turn TLS on
 * for the app and leave it off for migrations.
 * @param {string} name - Variable name.
 * @returns {boolean} The value.
 */
function readBool(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return false;
  if (['t', 'true', '1'].includes(raw)) return true;
  if (['f', 'false', '0'].includes(raw)) return false;
  throw new Error(`${name} must be true or false.`);
}

// TLS is opt-in via DB_SSL so migrations against local docker-compose stay
// plaintext; in production it verifies the server cert against DB_SSL_CA (the
// provider's CA PEM) and that it names the host. Mirrors api/src/config/mysql.ts.
const dbSsl = readBool('DB_SSL');
const allowPlaintextBackends = readBool('ALLOW_PLAINTEXT_BACKENDS');

// Production with TLS on but no CA would accept any publicly trusted
// certificate for any host, so refuse, as assertSecureTransport does for the
// app (CISO-113).
if (process.env.NODE_ENV === 'production' && dbSsl && !process.env.DB_SSL_CA) {
  throw new Error(
    'Refusing to run against the production database with DB_SSL=true and no DB_SSL_CA. Set DB_SSL_CA to the provider CA.',
  );
}

// And production without TLS, unless the plaintext opt-out is set, as the app
// refuses to start.
if (process.env.NODE_ENV === 'production' && !dbSsl && !allowPlaintextBackends) {
  throw new Error(
    'Refusing to run against the production database without verified TLS. Set DB_SSL=true (with DB_SSL_CA from the provider).',
  );
}

const ssl = dbSsl
  ? {
      rejectUnauthorized: true,
      // mysql2 checks the host name only when this is set.
      verifyIdentity: true,
      ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA } : {}),
    }
  : undefined;

// mysql2 3.27 will not fetch the server's RSA public key over a connection
// without TLS unless told to. Allowed only where plaintext is the intended
// choice: TLS off, and either not production or ALLOW_PLAINTEXT_BACKENDS.
// Same rule as api/src/config/mysql.ts; a test compares the two.
const allowPublicKeyRetrieval =
  !dbSsl && (process.env.NODE_ENV !== 'production' || allowPlaintextBackends);

const shared = {
  dialect: 'mysql',
  host: process.env.DB_HOST,
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
  username: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  dialectOptions: { ssl, ...(allowPublicKeyRetrieval ? { allowPublicKeyRetrieval: true } : {}) },
  define: {
    underscored: true,
    timestamps: true,
    paranoid: true,
  },
};

module.exports = {
  development: shared,
  test: shared,
  production: shared,
};
