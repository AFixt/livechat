import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initI18n } from '../i18n/index.js';
import { clearBadge, incrementBadge } from '../services/favicon-badge.js';

import { RouteTitle } from './route-title.js';

const i18n = initI18n();
let navigate: ReturnType<typeof useNavigate> = () => undefined;

function Capture(): null {
  navigate = useNavigate();
  return null;
}

function mount(path: string): void {
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[path]}>
        <RouteTitle />
        <Capture />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

describe('RouteTitle (#250, WCAG 2.4.2)', () => {
  beforeEach(() => {
    document.title = 'AFixt livechat — support console';
  });
  afterEach(() => {
    clearBadge();
    document.title = '';
  });

  it.each([
    ['/login', 'Sign in — AFixt livechat'],
    ['/accept-invitation', 'Accept invitation — AFixt livechat'],
    ['/forgot-password', 'Forgot password — AFixt livechat'],
    ['/reset-password', 'Reset password — AFixt livechat'],
    ['/verify-email/abc', 'Verify email — AFixt livechat'],
    ['/', 'Dashboard — AFixt livechat'],
    ['/settings/availability', 'Availability — AFixt livechat'],
    ['/settings/preferences', 'Preferences — AFixt livechat'],
    ['/admin/tenants', 'Tenants — AFixt livechat'],
    ['/admin/users', 'Users — AFixt livechat'],
    ['/admin/invitations', 'Invitations — AFixt livechat'],
  ])('names %s', (path, title) => {
    mount(path);
    expect(document.title).toBe(title);
  });

  it('changes the title on a route change while there are unread messages', async () => {
    mount('/login');
    incrementBadge();
    expect(document.title).toBe('(1) Sign in — AFixt livechat');

    void navigate('/admin/users');
    await vi.waitFor(() => {
      expect(document.title).toBe('(1) Users — AFixt livechat');
    });
    clearBadge();
    expect(document.title).toBe('Users — AFixt livechat');
  });
});
