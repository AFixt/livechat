import { useState } from 'preact/hooks';

import { ApiRequestError } from '../services/api.js';

interface EndedProps {
  onEmailTranscript: (email: string) => Promise<void>;
  onDone: () => void;
}

/**
 * State 7 (§5.1.7) — chat ended (support-initiated end). Offer to email a
 * transcript; either path returns the widget to its initial state.
 * @param props - Submit + done callbacks.
 * @returns The chat-ended panel.
 */
export function EndedState(props: EndedProps): preact.JSX.Element {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = (e: Event): void => {
    e.preventDefault();
    if (email.trim() === '' || sending) return;
    setSending(true);
    setError(null);
    void (async () => {
      try {
        await props.onEmailTranscript(email.trim());
        props.onDone();
      } catch (err) {
        // The typed address stays in the field, so submitting again is the
        // retry. Shown in a `role="alert"`, which announces it (#247). Only a
        // rejected address (400/422) blames the address; any other failure
        // (401, 403, 404, 5xx, network) says to try again.
        setError(
          err instanceof ApiRequestError && (err.status === 400 || err.status === 422)
            ? 'We could not send the transcript. Check the email address and try again.'
            : 'We could not send the transcript. Try again in a moment.',
        );
      } finally {
        setSending(false);
      }
    })();
  };

  return (
    <div>
      <p>Chat ended. Would you like an email copy of this conversation?</p>
      <form class="stack" onSubmit={onSubmit}>
        {error !== null && (
          <div class="alert" role="alert">
            {error}
          </div>
        )}
        <label class="field">
          <span>Email address (optional)</span>
          <input
            type="email"
            autoComplete="email"
            value={email}
            onInput={(e) => {
              setEmail(e.currentTarget.value);
            }}
          />
        </label>
        {/* aria-disabled, not disabled: the focused button must keep focus while
            the request runs (#247). onSubmit already ignores a second submit. */}
        <button type="submit" class="primary" aria-disabled={sending}>
          {sending ? 'Sending…' : 'Send me the transcript'}
        </button>
        <button type="button" onClick={props.onDone}>
          No thanks
        </button>
      </form>
    </div>
  );
}
