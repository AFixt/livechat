import { render, screen } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { CustomerInitiatedState } from './customer-initiated.js';

describe('CustomerInitiatedState submit button (#247)', () => {
  it('keeps focus on the submit button while the chat is created', async () => {
    let finish: () => void = () => undefined;
    const onSubmit = (): Promise<void> =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    render(<CustomerInitiatedState onSubmit={onSubmit} errorMessage={null} />);

    await userEvent.type(screen.getByLabelText(/your name/i), 'Visitor');
    await userEvent.type(screen.getByLabelText(/how can we help/i), 'Hello');
    const button = screen.getByRole('button', { name: /start chat/i });
    button.focus();
    await userEvent.keyboard('{Enter}');

    const starting = await screen.findByRole('button', { name: /starting/i });
    expect(starting).toHaveFocus();
    // jsdom keeps focus on a disabled button, a browser does not: assert the
    // attribute, not just the focus.
    expect(starting).not.toBeDisabled();
    expect(starting).toHaveAttribute('aria-disabled', 'true');
    finish();
  });
});
