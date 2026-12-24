import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Answers with the address its server is bound to. */
const app: RequestListener = (req, res) => {
  const { server } = req.socket as unknown as { server: Server };
  res.end((server.address() as AddressInfo).address);
};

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

    expect(res.text).toBe('127.0.0.1');
    expect(serverOf(pending).listening).toBe(false);
  });

  it.each(['', '?a=1'])('serves the path "%s", which has no slash', async (path) => {
    expect((await request(app).get(path)).text).toBe('127.0.0.1');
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
