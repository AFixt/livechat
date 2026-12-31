import { useEffect } from 'preact/hooks';

import { fetchCurrentChat } from '../services/api.js';
import { playAlert } from '../services/audio.js';
import { announceLiveMessage } from '../services/live-region.js';
import { getVisitorSocket } from '../services/socket.js';

import type { ConnectionStatus } from '../components/reconnect-banner.js';
import type { WidgetAction } from '../state-machine.js';
import type { WidgetMessage } from '../types.js';

/** A `chat:message` socket payload. */
interface SocketMessageEvent {
  chatId: string;
  messageId: string;
  senderKind: 'visitor' | 'user' | 'system';
  body: string;
  deliveredAt: string;
}

/**
 * Backfill the transcript after a reconnect: the server list is authoritative,
 * and `messages_synced` reconciles it against any optimistic local sends.
 * @param chatId - The chat to reconcile.
 * @param dispatch - The widget reducer dispatch.
 */
async function syncTranscript(
  chatId: string,
  dispatch: (action: WidgetAction) => void,
): Promise<void> {
  try {
    const current = await fetchCurrentChat();
    if (current.chat !== null && current.chat.id === chatId) {
      dispatch({ type: 'messages_synced', messages: current.messages });
    }
  } catch {
    // Transient; the next live message re-syncs the transcript.
  }
}

/**
 * Own the visitor socket subscription for the active chat: join the room,
 * stream inbound messages/ends, and — critically — re-join and backfill on
 * every reconnect so the chat is not silently dead after a socket drop (#69).
 * Kept out of the root component so its branching does not inflate that
 * component's complexity.
 * @param chatId - The active chat id, or null when there is no chat.
 * @param dispatch - The widget reducer dispatch.
 * @param setConnection - Setter for the connection status the banner shows.
 */
export function useChatConnection(
  chatId: string | null,
  dispatch: (action: WidgetAction) => void,
  setConnection: (value: ConnectionStatus) => void,
): void {
  useEffect(() => {
    if (chatId === null) return;
    const socket = getVisitorSocket();
    // Whether we have dropped since joining, so the first connect (initial
    // join) does not trigger a redundant backfill.
    let droppedSinceJoin = false;
    // Join now only if the socket is already up; otherwise `onConnect` fires on
    // the first connect and joins there — so we never emit `chat:join` twice on
    // that first connection (harmless server-side, but avoidable).
    if (socket.connected) socket.emit('chat:join', { chatId });

    const onMessage = (msg: SocketMessageEvent): void => {
      if (msg.chatId !== chatId || msg.senderKind === 'visitor') return;
      const message: WidgetMessage = {
        id: msg.messageId,
        body: msg.body,
        senderKind: msg.senderKind,
        deliveredAt: msg.deliveredAt,
      };
      dispatch({ type: 'message_received', message });
      announceLiveMessage('New message from support');
      playAlert();
    };
    const onEnded = (p: { chatId: string; endedBy: 'customer' | 'support' }): void => {
      if (p.chatId !== chatId) return;
      dispatch({
        type: p.endedBy === 'support' ? 'chat_ended_by_support' : 'chat_ended_by_customer',
      });
    };
    // Whether the socket is down, so the "lost" notice is spoken once per outage.
    let down = false;
    // The socket is down. If socket.io will retry (`socket.active`), say so; if
    // it will not (the server refused the handshake or closed the connection),
    // say that and what to do: socket.io never retries on its own then (#248).
    const markDown = (): void => {
      droppedSinceJoin = true;
      if (socket.active) {
        setConnection('reconnecting');
        if (!down) announceLiveMessage('Connection lost. Reconnecting…');
      } else {
        setConnection('failed');
        announceLiveMessage('Not connected to chat. Reload this page to try again.');
      }
      down = true;
    };
    const onConnect = (): void => {
      // Room membership does not survive a new socket, so re-enter on every
      // (re)connect; backfill only when we had actually dropped.
      socket.emit('chat:join', { chatId });
      down = false;
      if (!droppedSinceJoin) return;
      droppedSinceJoin = false;
      setConnection('ok');
      announceLiveMessage('Reconnected.');
      void syncTranscript(chatId, dispatch);
    };

    // A handshake refused before this effect ran (the presence socket opens at
    // widget load, ahead of any chat) emitted its `connect_error` to no one:
    // read the state the socket is in now. Not connected and not retrying means
    // it was refused (#248).
    if (!socket.connected && !socket.active) markDown();

    socket.on('chat:message', onMessage);
    socket.on('chat:ended', onEnded);
    socket.on('disconnect', markDown);
    socket.on('connect_error', markDown);
    socket.on('connect', onConnect);
    return () => {
      socket.off('chat:message', onMessage);
      socket.off('chat:ended', onEnded);
      socket.off('disconnect', markDown);
      socket.off('connect_error', markDown);
      socket.off('connect', onConnect);
    };
  }, [chatId, dispatch, setConnection]);
}
