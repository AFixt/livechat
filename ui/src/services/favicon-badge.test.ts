import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('favicon badge title', () => {
  beforeEach(() => {
    vi.resetModules();
    document.title = 'Start';
  });

  it('puts the count in front of a title set after the first badge update (#250)', async () => {
    const badge = await import('./favicon-badge.js');
    badge.setBaseTitle('Sign in — AFixt livechat');
    badge.incrementBadge();
    expect(document.title).toBe('(1) Sign in — AFixt livechat');

    badge.setBaseTitle('Dashboard — AFixt livechat');
    expect(document.title).toBe('(1) Dashboard — AFixt livechat');

    badge.incrementBadge();
    expect(document.title).toBe('(2) Dashboard — AFixt livechat');
  });

  it('restores the current page title, not the first one, when the badge clears', async () => {
    const badge = await import('./favicon-badge.js');
    badge.incrementBadge();
    badge.setBaseTitle('Users — AFixt livechat');
    badge.clearBadge();
    expect(document.title).toBe('Users — AFixt livechat');
  });

  it('shows no count when there are no unread messages', async () => {
    const badge = await import('./favicon-badge.js');
    badge.setBaseTitle('Tenants — AFixt livechat');
    expect(document.title).toBe('Tenants — AFixt livechat');
  });
});
