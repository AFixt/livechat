import { render, screen, waitFor } from '@testing-library/preact';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ApiRequestError } from '../services/api.js';

import { EndedState } from './ended.js';

describe('EndedState transcript request (#247)', () => {
  it('shows an announced error when the request fails, keeps the address, and does not finish', async () => {
    const onEmailTranscript = vi.fn().mockRejectedValue(new Error('500'));
    const onDone = vi.fn();
    render(<EndedState onEmailTranscript={onEmailTranscript} onDone={onDone} />);

    await userEvent.type(screen.getByLabelText(/email address/i), 'visitor@example.com');
    await userEvent.click(screen.getByRole('button', { name: /send me the transcript/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not send the transcript/i);
    expect(screen.getByLabelText(/email address/i)).toHaveValue('visitor@example.com');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /send me the transcript/i })).toBeEnabled();
  });

  it('clears the error on the next attempt and finishes when it succeeds', async () => {
    const onEmailTranscript = vi
      .fn()
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce(undefined);
    const onDone = vi.fn();
    render(<EndedState onEmailTranscript={onEmailTranscript} onDone={onDone} />);

    await userEvent.type(screen.getByLabelText(/email address/i), 'visitor@example.com');
    await userEvent.click(screen.getByRole('button', { name: /send me the transcript/i }));
    await screen.findByRole('alert');

    await userEvent.click(screen.getByRole('button', { name: /send me the transcript/i }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps focus on the submit button while the request runs', async () => {
    let finish: () => void = () => undefined;
    const onEmailTranscript = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(<EndedState onEmailTranscript={onEmailTranscript} onDone={() => undefined} />);

    await userEvent.type(screen.getByLabelText(/email address/i), 'visitor@example.com');
    const button = screen.getByRole('button', { name: /send me the transcript/i });
    button.focus();
    await userEvent.keyboard('{Enter}');

    const sending = await screen.findByRole('button', { name: /sending/i });
    expect(sending).toHaveFocus();
    // jsdom keeps focus on a disabled button, a browser does not: assert the
    // attribute, not just the focus.
    expect(sending).not.toBeDisabled();
    expect(sending).toHaveAttribute('aria-disabled', 'true');
    finish();
  });

  it.each([
    [400, /check the email address/i],
    [422, /check the email address/i],
    [401, /try again in a moment/i],
    [403, /try again in a moment/i],
    [404, /try again in a moment/i],
    [500, /try again in a moment/i],
  ])('words a %i failure so that it does not blame the address wrongly', async (status, text) => {
    const onEmailTranscript = vi.fn().mockRejectedValue(new ApiRequestError(status, 'failed'));
    render(<EndedState onEmailTranscript={onEmailTranscript} onDone={() => undefined} />);

    await userEvent.type(screen.getByLabelText(/email address/i), 'visitor@example.com');
    await userEvent.click(screen.getByRole('button', { name: /send me the transcript/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });
});
