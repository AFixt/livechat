import { createServer, type AddressInfo, type Server } from 'node:net';

import nodemailer, { type Transporter } from 'nodemailer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogger } from '../config/logger.js';

import { createEmailService } from './email-service.js';

import type { User } from '../models/index.js';

const RECIPIENT = 'jane.doe@example.org';
// Any email-address-shaped string. The assertion is on the absence of every
// address, not only RECIPIENT, so a reworded SMTP reply can't slip one past.
const ADDRESS = /[\w.+-]+@[\w-]+\.[\w.-]+/;

/**
 * A minimal SMTP server that accepts the session but refuses every recipient
 * with a reply that quotes the address, the way Postfix does. That is the case
 * where nodemailer's error carries the address in `rejected`, `response` and
 * `message` (#184) — a connection error would not exercise it.
 * @returns The listening server.
 */
async function startRejectingSmtpServer(): Promise<Server> {
  const server = createServer((socket) => {
    socket.write('220 test ESMTP\r\n');
    // Carry a partial line over to the next chunk: TCP does not promise that
    // one SMTP command arrives in one `data` event.
    let pending = '';
    socket.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\r\n');
      pending = lines.pop() ?? '';
      for (const line of lines.filter(Boolean)) {
        const rcpt = /^RCPT TO:<([^>]*)>/i.exec(line);
        if (rcpt !== null) {
          socket.write(`550 5.1.1 <${rcpt[1] ?? ''}>: Recipient address rejected\r\n`);
        } else if (/^QUIT/i.test(line)) {
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/**
 * Find a port nothing is listening on, for the connection-refused case.
 * @returns A closed local port.
 */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
  return port;
}

/**
 * A minimal SMTP server that records every command it receives and refuses
 * STARTTLS with a 454, so a test can see whether the client attempted the
 * upgrade without needing a certificate (#216).
 * @param advertiseStartTls - Whether the EHLO reply lists STARTTLS.
 * @param commands - Receives every command verb the client sends.
 * @returns The listening server.
 */
async function startRecordingSmtpServer(
  advertiseStartTls: boolean,
  commands: string[],
): Promise<Server> {
  const ehlo = advertiseStartTls ? '250-test\r\n250 STARTTLS\r\n' : '250 test\r\n';
  const server = createServer((socket) => {
    socket.write('220 test ESMTP\r\n');
    let pending = '';
    let inData = false;
    socket.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\r\n');
      pending = lines.pop() ?? '';
      for (const line of lines.filter(Boolean)) {
        if (inData) {
          // Message body: only the lone dot that ends it gets a reply.
          if (line === '.') {
            inData = false;
            socket.write('250 queued\r\n');
          }
          continue;
        }
        const verb = (/^[A-Z]+/i.exec(line)?.[0] ?? line).toUpperCase();
        commands.push(verb);
        if (verb === 'EHLO') socket.write(ehlo);
        else if (verb === 'STARTTLS') socket.write('454 4.7.0 TLS not available\r\n');
        else if (verb === 'DATA') {
          inData = true;
          socket.write('354 go ahead\r\n');
        } else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/**
 * Build the service against `port` with the production logger config writing
 * into `lines`, so assertions see exactly what an operator would.
 * @param port - SMTP port.
 * @param lines - Receives every serialized log line.
 * @param nodeEnv - The NODE_ENV the service is built for.
 * @returns The email service.
 */
function serviceOn(
  port: number,
  lines: string[],
  nodeEnv: 'development' | 'production' | 'test' = 'test',
) {
  const logger = createLogger(
    { NODE_ENV: 'test', LOG_LEVEL: 'info' },
    { write: (line: string) => lines.push(line) },
  );
  return createEmailService({
    env: {
      NODE_ENV: nodeEnv,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: port,
      SMTP_FROM: 'no-reply@livechat.test',
      APP_URL: 'http://localhost:5173',
    },
    logger,
  });
}

const user = { id: 'user-1', email: RECIPIENT } as User;

let server: Server | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  if (server === undefined) return;
  const closing = server;
  server = undefined;
  await new Promise<void>((resolve) =>
    closing.close(() => {
      resolve();
    }),
  );
});

describe('email-service send failures (#184)', () => {
  it('a rejected recipient is logged by reference, with no address anywhere', async () => {
    server = await startRejectingSmtpServer();
    const lines: string[] = [];
    const email = serviceOn((server.address() as AddressInfo).port, lines);

    await email.sendPasswordResetEmail(user, 'reset-token');

    expect(lines).toHaveLength(1);
    const output = lines.join('');
    expect(output).not.toMatch(ADDRESS);
    expect(JSON.parse(output)).toMatchObject({
      msg: 'email send failed',
      ref: 'user:user-1',
      err: { code: 'EENVELOPE', responseCode: 550 },
    });
  });

  it('the raw nodemailer rejection does carry the address — the route being closed', async () => {
    server = await startRejectingSmtpServer();
    const transporter = nodemailer.createTransport({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      ignoreTLS: true,
    });

    const err: unknown = await transporter
      .sendMail({ from: 'no-reply@livechat.test', to: RECIPIENT, subject: 's', text: 't' })
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(err).toMatchObject({ code: 'EENVELOPE', rejected: [RECIPIENT] });
    expect(JSON.stringify(err)).toContain(RECIPIENT);
  });

  it('a connection failure is logged by reference, with no address anywhere', async () => {
    const lines: string[] = [];
    const email = serviceOn(await closedPort(), lines);

    await email.sendInvitationEmail({
      id: 'inv-1',
      email: RECIPIENT,
      name: 'Jane',
      token: 'invite-token',
    });
    await email.sendTranscriptEmail(RECIPIENT, 'chat-1', []);
    await email.sendVerificationEmail(user, 'verify-token');

    expect(lines).toHaveLength(3);
    expect(lines.join('')).not.toMatch(ADDRESS);
    expect(lines.map((l) => (JSON.parse(l) as { ref: string }).ref)).toEqual([
      'invitation:inv-1',
      'chat:chat-1',
      'user:user-1',
    ]);
  });
});

describe('email-service transport encryption (#216)', () => {
  it('upgrades with STARTTLS whenever the relay offers it', async () => {
    const commands: string[] = [];
    server = await startRecordingSmtpServer(true, commands);
    const email = serviceOn((server.address() as AddressInfo).port, [], 'development');

    await email.sendVerificationEmail(user, 'verify-token');

    expect(commands).toContain('STARTTLS');
  });

  it('production refuses to send when the relay cannot do STARTTLS', async () => {
    const commands: string[] = [];
    server = await startRecordingSmtpServer(false, commands);
    const lines: string[] = [];
    const createTransport = vi.spyOn(nodemailer, 'createTransport');
    const email = serviceOn((server.address() as AddressInfo).port, lines, 'production');

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ tls: { minVersion: 'TLSv1.2' } }),
    );
    await email.sendVerificationEmail(user, 'verify-token');

    expect(commands).toContain('STARTTLS');
    expect(commands).not.toContain('MAIL');
    expect(JSON.parse(lines.join(''))).toMatchObject({ err: { code: 'ETLS' } });
  });

  it('outside production a relay without STARTTLS (MailHog) still receives mail', async () => {
    const commands: string[] = [];
    server = await startRecordingSmtpServer(false, commands);
    const lines: string[] = [];
    const email = serviceOn((server.address() as AddressInfo).port, lines, 'development');

    await email.sendVerificationEmail(user, 'verify-token');

    expect(commands).not.toContain('STARTTLS');
    expect(commands).toContain('MAIL');
    expect(lines).toHaveLength(0);
  });
});

describe('email-service links (ADR-0005)', () => {
  it.each([
    [
      '/reset-password',
      (email: ReturnType<typeof createEmailService>) =>
        email.sendPasswordResetEmail(user, 'link-token'),
    ],
    [
      '/accept-invitation',
      (email: ReturnType<typeof createEmailService>) =>
        email.sendInvitationEmail({
          id: 'inv-1',
          email: RECIPIENT,
          name: null,
          token: 'link-token',
        }),
    ],
  ])('%s has the token in the fragment only', async (path, sendLink) => {
    const sendMail = vi.fn<(mail: { text: string }) => Promise<void>>().mockResolvedValue();
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail } as unknown as Transporter);

    await sendLink(serviceOn(25, []));

    const link = /https?:\/\/\S+/.exec(sendMail.mock.calls[0]?.[0].text ?? '')?.[0] ?? '';
    const url = new URL(link);
    expect(url.pathname).toBe(path);
    expect(url.search).toBe('');
    expect(url.hash).toBe('#link-token');
  });
});

describe('email-service unexpected send failures (#184)', () => {
  it.each([
    ['a non-object rejection', `could not send to ${RECIPIENT}`],
    [
      'an error with mistyped code fields',
      Object.assign(new Error(`rejected ${RECIPIENT}`), { code: 550, responseCode: '550' }),
    ],
  ])('%s is logged as null codes, with no address anywhere', async (_label, rejection) => {
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(rejection),
    } as unknown as Transporter);
    const lines: string[] = [];
    const email = serviceOn(25, lines);

    await email.sendVerificationEmail(user, 'verify-token');

    expect(lines).toHaveLength(1);
    const output = lines.join('');
    expect(output).not.toMatch(ADDRESS);
    expect(JSON.parse(output)).toMatchObject({
      ref: 'user:user-1',
      err: { code: null, responseCode: null },
    });
  });
});

describe('logger PII backstop (#184)', () => {
  it('removes address-bearing fields a call site logs by mistake', () => {
    const lines: string[] = [];
    const logger = createLogger(
      { NODE_ENV: 'test', LOG_LEVEL: 'info' },
      { write: (line: string) => lines.push(line) },
    );

    logger.error(
      {
        to: RECIPIENT,
        email: RECIPIENT,
        user: { id: 'user-1', email: RECIPIENT },
        err: {
          code: 'EENVELOPE',
          rejected: [RECIPIENT],
          rejectedErrors: [{ recipient: RECIPIENT }],
          response: `550 5.1.1 <${RECIPIENT}>: Recipient address rejected`,
        },
      },
      'oops',
    );

    const output = lines.join('');
    expect(output).not.toMatch(ADDRESS);
    expect(JSON.parse(output)).toMatchObject({
      user: { id: 'user-1' },
      err: { code: 'EENVELOPE' },
    });
  });
});
