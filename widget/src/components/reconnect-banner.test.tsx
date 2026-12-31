import { render, screen } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';

import { ReconnectBanner } from './reconnect-banner.js';

describe('ReconnectBanner (#248)', () => {
  it('shows nothing while connected', () => {
    const { container } = render(<ReconnectBanner status="ok" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says it is reconnecting while socket.io retries', () => {
    render(<ReconnectBanner status="reconnecting" />);
    expect(screen.getByText('Connection lost. Reconnecting…')).toBeInTheDocument();
  });

  it('says to reload when the connection was refused', () => {
    render(<ReconnectBanner status="failed" />);
    expect(
      screen.getByText('Not connected to chat. Reload this page to try again.'),
    ).toBeInTheDocument();
  });
});
