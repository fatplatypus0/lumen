import { useEffect } from 'react';

/**
 * Set the browser tab title for the current page, so ten open tabs are tellable apart
 * and history/bookmarks are useful. Falsy parts are skipped: `useTitle('Practice', deck?.title)`.
 */
export function useTitle(...parts: (string | null | undefined | false)[]) {
  const title = [...parts.filter(Boolean), 'Lumen'].join(' · ');
  useEffect(() => {
    document.title = title;
  }, [title]);
}
