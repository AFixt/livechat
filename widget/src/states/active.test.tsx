import { render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ActiveState } from './active.js';

function renderActive(onSend: (body: string) => boolean): void {
  render(
    <ActiveState
      messages={[]}
      onSend={onSend}
      onEnd={() => undefined}
      onTyping={() => undefined}
      peerTyping={false}
    />,
  );
}

describe('ActiveState send (#248)', () => {
  it('clears the compose box when the message was sent', async () => {
    const onSend = vi.fn().mockReturnValue(true);
    renderActive(onSend);

    await userEvent.type(screen.getByLabelText('Message'), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledWith('hello');
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });

  it('keeps the text, and the focus, when the message was not sent', async () => {
    const onSend = vi.fn().mockReturnValue(false);
    renderActive(onSend);

    await userEvent.type(screen.getByLabelText('Message'), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledWith('hello');
    expect(screen.getByLabelText('Message')).toHaveValue('hello');
    expect(screen.getByLabelText('Message')).toHaveFocus();
  });
});
