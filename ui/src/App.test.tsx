import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { App } from './App.js';

describe('emailed links (ADR-0005)', () => {
  it.each([
    ['/reset-password', 'Reset password. This form is not available yet.'],
    ['/accept-invitation', 'Accept invitation. This form is not available yet.'],
  ])('%s opens its own page and does not show the token', (path, text) => {
    window.history.pushState(null, '', `${path}#link-token`);

    const { container } = render(<App />);

    expect(screen.getByText(text)).toBeInTheDocument();
    expect(window.location.pathname).toBe(path);
    expect(container).not.toHaveTextContent('link-token');
  });
});
