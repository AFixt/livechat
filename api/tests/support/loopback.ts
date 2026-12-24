/**
 * @file Makes supertest serve the app on 127.0.0.1. Loaded for every test file
 * through `setupFiles` in `vitest.config.ts`.
 *
 * Handed a bare app, supertest calls `app.listen(0)`, which binds the wildcard
 * address `::`, and then connects to 127.0.0.1. On macOS the port can already
 * be held on 127.0.0.1 by another program, which then answers instead of the app.
 */
import https from 'node:https';

import { Test } from 'supertest';

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type EndCallback = Parameters<Test['end']>[0];
type Pending = Test & { _server?: Server };

// Both are only ever called with `.call`.
const { end, serverAddress } = Test.prototype;

/** Servers asked to listen that have not bound yet. An agent shares one server. */
const binding = new WeakSet<Server>();

/**
 * Listen on 127.0.0.1, unless the server is already listening or about to.
 * @param server - The server supertest made for the app.
 */
function listen(server: Server): void {
  if (server.listening || binding.has(server)) return;
  binding.add(server);
  server.listen(0, '127.0.0.1', () => binding.delete(server));
}

Test.prototype.serverAddress = function (this: Pending, app, path) {
  const server = app as unknown as Server;
  if (server.address() !== null) return serverAddress.call(this, app, path);
  listen(server);
  // supertest closes `_server` when the request ends.
  this._server = server;
  const protocol = server instanceof https.Server ? 'https' : 'http';
  // Binding to a named host is asynchronous: `end` fills in the port.
  return `${protocol}://127.0.0.1:0${path}`;
};

Test.prototype.end = function (this: Pending, fn?: EndCallback) {
  const server = this._server;
  if (server === undefined) return end.call(this, fn);
  const send = (): void => {
    const { port } = server.address() as AddressInfo;
    this.url = this.url.replace('//127.0.0.1:0/', `//127.0.0.1:${port.toString()}/`);
    end.call(this, fn);
  };
  // An earlier request on the same agent may have closed the server.
  listen(server);
  // A test may await something else first, so it may already be listening.
  if (server.listening) send();
  else server.once('listening', send);
  return this;
};
