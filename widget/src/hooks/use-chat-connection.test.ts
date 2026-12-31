import { renderHook } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatConnection } from './use-chat-connection.js';

type Handler = (...args: unknown[]) => void;

/** A stand-in for the socket.io client: records listeners, lets a test fire events. */
class FakeSocket {
  connected = false;
  active = true;
  readonly emitted: [string, unknown][] = [];
  private readonly handlers = new Map<string, Set<Handler>>();

  on(event: string, handler: Handler): this {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.handlers.set(event, set);
    return this;
  }

  off(event: string, handler: Handler): this {
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  emit(event: string, payload: unknown): this {
    this.emitted.push([event, payload]);
    return this;
  }

  fire(event: string): void {
    for (const handler of this.handlers.get(event) ?? []) handler();
  }
}

const socket = new FakeSocket();
const announce = vi.fn();

vi.mock('../services/socket.js', () => ({ getVisitorSocket: () => socket }));
vi.mock('../services/live-region.js', () => ({
  announceLiveMessage: (message: string): void => {
    announce(message);
  },
}));
vi.mock('../services/audio.js', () => ({ playAlert: vi.fn() }));
vi.mock('../services/api.js', () => ({
  fetchCurrentChat: vi.fn().mockResolvedValue({ chat: null, messages: [] }),
}));

describe('useChatConnection connection status (#248)', () => {
  beforeEach(() => {
    announce.mockClear();
    socket.connected = false;
    socket.active = true;
    socket.emitted.length = 0;
  });

  function mount(): ReturnType<typeof vi.fn> {
    const setConnection = vi.fn();
    renderHook(() => {
      useChatConnection('chat-1', vi.fn(), setConnection);
    });
    return setConnection;
  }

  it('says it is not connected, and what to do, when the first handshake is refused', () => {
    const setConnection = mount();
    socket.active = false;
    socket.fire('connect_error');

    expect(setConnection).toHaveBeenLastCalledWith('failed');
    expect(announce).toHaveBeenCalledWith('Not connected to chat. Reload this page to try again.');
  });

  it('says it is not connected when the handshake was refused before the chat mounted', () => {
    socket.active = false;
    const setConnection = mount();

    expect(setConnection).toHaveBeenLastCalledWith('failed');
    expect(announce).toHaveBeenCalledWith('Not connected to chat. Reload this page to try again.');
  });

  it('shows nothing when the socket is still connecting as the chat mounts', () => {
    socket.active = true;
    const setConnection = mount();

    expect(setConnection).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('says it is not connected when a reconnect is refused after a drop', () => {
    const setConnection = mount();
    socket.connected = true;
    socket.fire('connect');
    socket.connected = false;
    socket.fire('disconnect');
    expect(setConnection).toHaveBeenLastCalledWith('reconnecting');

    socket.active = false;
    socket.fire('connect_error');
    expect(setConnection).toHaveBeenLastCalledWith('failed');
    expect(announce).toHaveBeenLastCalledWith(
      'Not connected to chat. Reload this page to try again.',
    );
  });

  it('shows reconnecting, and announces it once, while socket.io is still retrying', () => {
    const setConnection = mount();
    socket.fire('connect_error');
    socket.fire('connect_error');
    socket.fire('connect_error');

    expect(setConnection).toHaveBeenLastCalledWith('reconnecting');
    expect(
      announce.mock.calls.filter(([m]) => m === 'Connection lost. Reconnecting…'),
    ).toHaveLength(1);
  });

  it('says it is not connected when the server closes the connection', () => {
    const setConnection = mount();
    socket.connected = true;
    socket.fire('connect');
    socket.connected = false;
    socket.active = false;
    socket.fire('disconnect');

    expect(setConnection).toHaveBeenLastCalledWith('failed');
  });

  it('clears the status and announces when the socket connects again', () => {
    const setConnection = mount();
    socket.fire('connect_error');
    socket.connected = true;
    socket.fire('connect');

    expect(setConnection).toHaveBeenLastCalledWith('ok');
    expect(announce).toHaveBeenLastCalledWith('Reconnected.');
  });
});
