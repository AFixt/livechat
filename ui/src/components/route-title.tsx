import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath, useLocation } from 'react-router-dom';

import { setBaseTitle } from '../services/favicon-badge.js';

/** Route pattern to the `pageTitle.*` i18n key that names the page (WCAG 2.4.2). */
const ROUTE_TITLES: readonly (readonly [pattern: string, key: string])[] = [
  ['/login', 'pageTitle.login'],
  ['/accept-invitation', 'pageTitle.acceptInvitation'],
  ['/forgot-password', 'pageTitle.forgotPassword'],
  ['/reset-password', 'pageTitle.resetPassword'],
  ['/verify-email/:token', 'pageTitle.verifyEmail'],
  ['/settings/availability', 'pageTitle.availability'],
  ['/settings/preferences', 'pageTitle.preferences'],
  ['/admin/tenants', 'pageTitle.adminTenants'],
  ['/admin/users', 'pageTitle.adminUsers'],
  ['/admin/invitations', 'pageTitle.adminInvitations'],
  ['/', 'pageTitle.dashboard'],
];

/**
 * Keep the browser tab title in step with the route, so each page has a title
 * that names it (WCAG 2.4.2, #250). The unread count stays in front of it.
 * Renders nothing; mount it once inside the router.
 * @returns Null.
 */
export function RouteTitle(): null {
  const { pathname } = useLocation();
  const { t } = useTranslation();

  useEffect(() => {
    const match = ROUTE_TITLES.find(([pattern]) =>
      matchPath({ path: pattern, end: true }, pathname),
    );
    if (match !== undefined) {
      setBaseTitle(t('app.pageTitle', { page: t(match[1]) }));
    }
  }, [pathname, t]);

  return null;
}
