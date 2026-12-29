import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

import type { Env } from './env.js';

/**
 * Build the pino logger configured for the current environment.
 * @param env - Validated env (must contain `NODE_ENV` and `LOG_LEVEL`).
 * @param destination - Where log lines are written. Defaults to stdout; tests
 *   pass a capture stream to assert on the real serialized output.
 * @returns A pino logger instance.
 */
export function createLogger(
  env: Pick<Env, 'NODE_ENV' | 'LOG_LEVEL'>,
  destination?: DestinationStream,
): Logger {
  const options: LoggerOptions = {
    level: env.LOG_LEVEL,
    base: { env: env.NODE_ENV },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-xsrf-token"]',
        'req.headers["x-visitor-session"]',
        'res.headers["set-cookie"]',
        'password',
        'password_hash',
        'token',
        'refreshToken',
        'accessToken',
        // PII backstop (#184): email addresses are never logged. Call sites
        // log an id instead; these catch the common ways one forgets.
        // `err.rejected`, `err.rejectedErrors` and `err.response` are where
        // nodemailer puts the refused recipients and the SMTP reply that
        // quotes them. The backstop is shallow — `*.email` is one level deep
        // and `err.message` is never redacted — so the call site must still
        // narrow what it logs.
        'to',
        'email',
        '*.email',
        'err.rejected',
        'err.rejectedErrors',
        'err.response',
        // Where Sequelize puts the statement and its values, in two copies of
        // the driver error too. `err.message` and the stack stay.
        'err.sql',
        'err.parameters',
        'err.parent',
        'err.original',
        // Where a model error puts the record and the refused values. The
        // serializer repeats `err.errors` as `err.aggregateErrors`, which keeps
        // the type and message of each one.
        'err.errors',
        'err.aggregateErrors[*].instance',
        'err.aggregateErrors[*].value',
        'err.fields',
      ],
      remove: true,
    },
  };

  if (env.NODE_ENV === 'development' && destination === undefined) {
    options.transport = {
      target: 'pino-pretty',
      options: { translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname,env' },
    };
  }

  return destination === undefined ? pino(options) : pino(options, destination);
}
