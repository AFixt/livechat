import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../store/auth.js';
import { useAvailabilityStore } from '../store/availability.js';
import { useChatsStore } from '../store/chats.js';
import { useConnectionStore } from '../store/connection.js';

import { buildQueryClient } from './query-client.js';
import { disconnectStaffSocket } from './socket.js';

import type { UserSafe } from '@livechat/shared';

vi.mock('./socket.js', () => ({ disconnectStaffSocket: vi.fn() }));

const signIn = (id: string): void => {
  useAuthStore.getState().setSession({
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    user: { id } as unknown as UserSafe,
  });
};

/** Sign in as user A and leave that user's data in memory. */
const seed = () => {
  const client = buildQueryClient();
  signIn('a');
  client.setQueryData(['users', null], [{ id: 'private-to-a' }]);
  useChatsStore.getState().upsertChat({ id: 'chat-of-a' });
  useAvailabilityStore.getState().setStatus('away');
  return client;
};

describe('buildQueryClient session isolation', () => {
  beforeEach(() => {
    useAuthStore.getState().clear();
    // A real disconnect fires the mounted console's `disconnect` listener at once.
    vi.mocked(disconnectStaffSocket)
      .mockReset()
      .mockImplementation(() => {
        useConnectionStore.getState().setStatus('reconnecting');
      });
  });

  it.each([
    [
      'logout',
      () => {
        useAuthStore.getState().clear();
      },
    ],
    [
      'account switch',
      () => {
        signIn('b');
      },
    ],
  ])('drops the previous user data on %s', (_name, change) => {
    const client = seed();

    change();

    expect(client.getQueryData(['users', null])).toBeUndefined();
    expect(useChatsStore.getState().chats).toEqual({});
    expect(useAvailabilityStore.getState().status).toBe('unknown');
    expect(useConnectionStore.getState().status).toBe('connected');
    expect(disconnectStaffSocket).toHaveBeenCalled();
  });

  it('keeps data while the same user rotates tokens', () => {
    const client = seed();

    useAuthStore.getState().setAccessToken('rotated');

    expect(client.getQueryData(['users', null])).toEqual([{ id: 'private-to-a' }]);
    expect(Object.keys(useChatsStore.getState().chats)).toEqual(['chat-of-a']);
    expect(disconnectStaffSocket).not.toHaveBeenCalled();
  });
});
