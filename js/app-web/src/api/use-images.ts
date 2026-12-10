/**
 * Pictures for a component's life (M8 spec §6.1): fetched once through the app's client and shown through `blob:`
 * URLs, revoked when the component goes. The cache is made on first use and made again after a dispose, so React's
 * StrictMode, which runs every cleanup once after mounting (`main.tsx`), doesn't leave a disposed one behind (review
 * I4).
 */
import { type ApiClient, ImageCache } from '@open-scheduler/core';
import { useCallback, useEffect, useRef } from 'react';

export function useImages(library: ApiClient): (file: string) => Promise<string | null> {
  const cache = useRef<{ library: ApiClient; images: ImageCache } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new client disposes the old one's pictures
  useEffect(
    () => () => {
      cache.current?.images.dispose();
      cache.current = null;
    },
    [library],
  );
  return useCallback(
    (file: string) => {
      if (cache.current?.library !== library) {
        cache.current?.images.dispose();
        cache.current = { library, images: new ImageCache(library) };
      }
      return cache.current.images.url(file);
    },
    [library],
  );
}
