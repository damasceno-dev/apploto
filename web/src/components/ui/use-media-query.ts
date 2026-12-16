'use client';

import { useSyncExternalStore } from 'react';
import { breakpointTokens } from '@/theme/tokens.generated';

/** Live result of a media query; `false` during server rendering. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () =>
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(query).matches
        : false,
    () => false,
  );
}

void breakpointTokens;
/**
 * Below `breakpoint.medium` (40em, so enlarged text switches earlier): the compact arrangement,
 * where pickers and filter panels open as bottom sheets.
 */
export const compactQuery = '(width < 40em)';

export function useCompact(): boolean {
  return useMediaQuery(compactQuery);
}

/**
 * At or above `breakpoint.wide` (64em): the arrangement where queue groups are tables; below it
 * they are grouped lists.
 */
export const wideQuery = '(width >= 64em)';

export function useWide(): boolean {
  return useMediaQuery(wideQuery);
}
