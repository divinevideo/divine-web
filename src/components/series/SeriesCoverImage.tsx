// ABOUTME: Draws a series' cover from its chosen or first episode, with that episode's content warnings applied
// ABOUTME: Shows the fallback, holding back the series' own image, while the episode loads, is covered or missing

import { useState, type ReactNode } from 'react';
import { useSeriesCoverImage } from '@/hooks/useSeriesCoverImage';

interface SeriesCoverImageProps {
  /** The cover episode's address, from `getSeriesCoverCoordinate`. */
  coordinate: string;
  /** The series' own image, from `getSeriesCoverListImage`: drawn only once the episode clears. */
  listImage?: string;
  alt?: string;
  className?: string;
  /** Drawn in place of a cover that is loading, covered, missing or broken. */
  fallback?: ReactNode;
}

export function SeriesCoverImage({ coordinate, listImage, alt = '', className, fallback = null }: SeriesCoverImageProps) {
  const imageUrl = useSeriesCoverImage(coordinate, listImage);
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
