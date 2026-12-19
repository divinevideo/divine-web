// ABOUTME: Draws a series' cover from its chosen or first episode, with that episode's content warnings applied
// ABOUTME: Shows the fallback while the episode loads, when it is covered, and when the image fails

import { useState, type ReactNode } from 'react';
import { useSeriesCoverImage } from '@/hooks/useSeriesCoverImage';

interface SeriesCoverImageProps {
  /** The cover episode's address, from `getSeriesCoverCoordinate`. */
  coordinate: string;
  alt?: string;
  className?: string;
  /** Drawn in place of a cover that is loading, covered, missing or broken. */
  fallback?: ReactNode;
}

export function SeriesCoverImage({ coordinate, alt = '', className, fallback = null }: SeriesCoverImageProps) {
  const imageUrl = useSeriesCoverImage(coordinate);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!imageUrl || failedUrl === imageUrl) return <>{fallback}</>;

  return (
    <img
      src={imageUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={className}
      data-testid="series-cover-image"
      onError={() => setFailedUrl(imageUrl)}
    />
  );
}
