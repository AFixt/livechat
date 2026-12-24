import { QueryClient } from '@tanstack/react-query';

import { useAuthStore } from '../store/auth.js';
import { useChatsStore } from '../store/chats.js';

import { disconnectStaffSocket } from './socket.js';

/**
 * Build the React Query client with conservative defaults for a realtime
 * app — short stale time and no auto-refetch on focus (socket events drive
 * the UI).
 *
 * When the signed-in user logs out, is signed out, or changes, everything held
 * in memory for that user is dropped: the query cache, the live chat state and
 * the staff socket that feeds it (#225).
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
    if (previous.user === null || state.user?.id === previous.user.id) return;
    disconnectStaffSocket();
    client.clear();
    useChatsStore.setState(useChatsStore.getInitialState(), true);
  });
  return client;
}
