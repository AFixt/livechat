/**
 * @file Makes supertest listen on 127.0.0.1. Loaded for every test file through
 * `setupFiles` in `vitest.config.ts`.
 *
 * Handed a bare app, supertest calls `app.listen(0)`, which binds the wildcard
 * address `::`, and then connects to 127.0.0.1. On macOS the port can already
 * be held on 127.0.0.1 by another program, which then answers instead of the app.
 */
import { Test } from 'supertest';

import type { AddressInfo, Server } from 'node:net';

/** `net.Server`'s synchronous listen: address, port, IP version. */
type SyncListen = (address: string, port: number, addressType: 4) => void;

Test.prototype.serverAddress = function (this: { _server?: Server }, app, path) {
  const server = app as unknown as Server & { _listen2: SyncListen };
  if (server.address() === null) {
    // supertest reads the port before returning, and `listen(0, '127.0.0.1')`
    // does not bind until a later tick. `_listen2` is Node's internal
    // synchronous form; `tests/unit/loopback.test.ts` fails if it goes away.
    server._listen2('127.0.0.1', 0, 4);
    // supertest closes `_server` when the request ends.
    this._server = server;
  }
  return `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}${path}`;
};
