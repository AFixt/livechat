let baseTitle: string | null = null;
let unreadCount = 0;

/**
 * The title with the unread count in front, when there is one.
 * @param title - The page title without a count.
 * @returns What the tab shows.
 */
function withBadge(title: string): string {
  return unreadCount > 0 ? `(${unreadCount.toString()}) ${title}` : title;
}

/**
 * Set the title of the page now showing, keeping the unread count in front of it.
 * Call it on each route change: the badge restores this title, not the first one.
 * @param title - The full page title, without a count.
 */
export function setBaseTitle(title: string): void {
  baseTitle = title;
  document.title = withBadge(title);
}

/**
 * Increment the unread-message badge in the browser tab title.
 */
export function incrementBadge(): void {
  baseTitle ??= document.title;
  unreadCount += 1;
  document.title = withBadge(baseTitle);
}

/**
 * Clear the unread badge and restore the current page title.
 */
export function clearBadge(): void {
  if (baseTitle !== null) {
    document.title = baseTitle;
  }
  unreadCount = 0;
}
