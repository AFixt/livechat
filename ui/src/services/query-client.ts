import { QueryClient } from '@tanstack/react-query';

import { useAuthStore } from '../store/auth.js';
import { useAvailabilityStore } from '../store/availability.js';
import { useChatsStore } from '../store/chats.js';
import { useConnectionStore } from '../store/connection.js';

import { clearBadge } from './favicon-badge.js';
import { disconnectStaffSocket } from './socket.js';

/**
 * Build the React Query client with conservative defaults for a realtime
 * app — short stale time and no auto-refetch on focus (socket events drive
 * the UI).
 *
 * When the signed-in user logs out, is signed out, or changes, everything held
 * in memory for that user is dropped: the query cache, the live chat,
 * availability and connection state, the unread badge in the tab title, and the
 * staff socket that feeds them (#225).
 *
 * The same cleanup runs on sign-in, because work still pending at sign-out (a
 * typing timer) can open a socket that has no token.
 * @returns A new QueryClient.
 */
export function buildQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30 * 1000,
        refetchOnWindowFocus: false,
        retry: 1,
      },
    },
  });
  useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return;
    disconnectStaffSocket();
    client.clear();
    clearBadge();
    useChatsStore.setState(useChatsStore.getInitialState(), true);
    useAvailabilityStore.setState(useAvailabilityStore.getInitialState(), true);
    // After the disconnect, which reports "reconnecting" to a mounted console.
    useConnectionStore.setState(useConnectionStore.getInitialState(), true);
  });
  return client;
}
