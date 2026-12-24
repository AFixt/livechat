import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { RequestListener, Server } from 'node:http';

const app: RequestListener = (req, res) => res.end(req.socket.localAddress);

/** The server supertest opened for a request. */
const serverOf = (pending: request.Test): Server =>
  (pending as unknown as { _server: Server })._server;

describe('supertest server', () => {
  it.each([
    ['at once', () => Promise.resolve()],
    ['after the server is listening', () => new Promise((resolve) => setTimeout(resolve, 20))],
  ])('serves a request sent %s on 127.0.0.1, then closes', async (_when, wait) => {
    const pending = request(app).get('/');
    await wait();

    const res = await pending;

    // A wildcard bind reports the same connection as `::ffff:127.0.0.1`.
    expect(res.text).toBe('127.0.0.1');
    expect(serverOf(pending).listening).toBe(false);
  });

  it('serves two requests made together on one agent, which shares a server', async () => {
    const agent = request.agent(app);
    const first = agent.get('/');
    const second = agent.get('/');

    expect((await first).text).toBe('127.0.0.1');
    expect((await second).text).toBe('127.0.0.1');
    expect(serverOf(second).listening).toBe(false);
  });
});
