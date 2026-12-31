/** How the visitor's chat socket is doing. */
export type ConnectionStatus = 'ok' | 'reconnecting' | 'failed';

interface ReconnectBannerProps {
  /** `reconnecting` while the socket retries; `failed` when it will not retry (#248). */
  status: ConnectionStatus;
}

/**
 * Visible connection indicator shown while the widget's socket is down
 * (issue #69, #248). The spoken announcement is handled separately by the
 * global live region (`announceLiveMessage`), so this carries the visual cue
 * only and deliberately has NO live-region role of its own — a `role="status"`
 * here would make a screen reader announce the same text twice (once from this
 * element, once from the global region). Rendered as its own component so its
 * conditional stays out of the root component's complexity budget.
 * @param props - The connection status.
 * @returns The banner when the socket is not connected, otherwise nothing.
 */
export function ReconnectBanner(props: ReconnectBannerProps): preact.JSX.Element | null {
  if (props.status === 'ok') return null;
  return (
    <p class="reconnecting-banner">
      {props.status === 'failed'
        ? 'Not connected to chat. Reload this page to try again.'
        : 'Connection lost. Reconnecting…'}
    </p>
  );
}
