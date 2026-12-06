// ABOUTME: Horizontal scrollable row of classic Vine creators
// ABOUTME: Uses static preloaded data for instant rendering, no API calls needed

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SmartLink } from '@/components/SmartLink';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Star } from '@phosphor-icons/react';
import { CLASSIC_VINERS, type StaticViner } from '@/data/classicViners';
import { getSafeProfileImage } from '@/lib/imageUtils';
import { buildProfileLinkPath } from '@/lib/profileLinks';

const EAGER_AVATAR_COUNT = 8;
// Chromium's horizontal lazy-load margin eagerly fetches dozens of off-screen
// avatars inside a 57-item scroller, competing with the first video on
// media.divine.video. Mount enough items to fill the visible strip + scroll
// overflow initially, then reveal the rest on interaction or idle.
const INITIAL_RENDER_COUNT = 10;

/**
 * Single viner avatar item.
 * Uses a native <img> instead of Radix AvatarImage so browser-native
 * loading="lazy" actually defers off-screen avatars in the horizontal scroller
 * (Radix AvatarImage eagerly creates new window.Image() in useLayoutEffect).
 */
function VinerItem({ viner, eager }: { viner: StaticViner; eager: boolean }) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayName = viner.name;
  const picture = getSafeProfileImage(viner.picture) || '/user-avatar.png';

  const profilePath = buildProfileLinkPath({ pubkey: viner.pubkey });

  return (
    <SmartLink
      to={profilePath}
      ownerPubkey={viner.pubkey}
      className="flex flex-col items-center gap-1.5 min-w-[72px] group"
    >
      <Avatar size="xl" className="ring-2 ring-brand-light-green transition-all group-hover:ring-brand-green dark:ring-brand-dark-green dark:group-hover:ring-brand-green">
        {!imgFailed ? (
          <img
            src={picture}
            alt={displayName}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            className="aspect-square h-full w-full object-cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <AvatarFallback className="text-xs">
            {displayName.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        )}
      </Avatar>
      <span className="text-xs text-muted-foreground truncate max-w-[70px] group-hover:text-foreground transition-colors">
        {displayName}
      </span>
    </SmartLink>
  );
}

/**
 * ClassicVinersRow - Horizontal scrollable row of popular Vine creators
 *
 * Uses static precomputed data bundled with the app for instant rendering.
 * No API calls needed - data is from CLASSIC_VINERS constant.
 */
export function ClassicVinersRow() {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);

  const revealAll = useCallback(() => {
    setShowAll(true);
  }, []);

  useEffect(() => {
    if (showAll || typeof window === 'undefined') return;
    let idleId: number | undefined;
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(() => setShowAll(true), { timeout: 2000 });
      } else {
        setShowAll(true);
      }
    }, 2500);
    return () => {
      window.clearTimeout(timer);
      if (idleId !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [showAll]);

  const visibleViners = showAll
    ? CLASSIC_VINERS
    : CLASSIC_VINERS.slice(0, INITIAL_RENDER_COUNT);

  return (
    <div className="mb-6">
      {/* Header */}
      <div className="flex items-center gap-2 mb-3">
        <Star className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-medium">{t('discovery.classicViners')}</h3>
      </div>

      {/* Scrollable row */}
      <div className="relative group">
        {/* Scrollable container */}
        <div
          className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide -mx-1 px-1"
          onScroll={revealAll}
          onPointerEnter={revealAll}
          onTouchStart={revealAll}
        >
          {visibleViners.map((viner, index) => (
            <VinerItem key={viner.pubkey} viner={viner} eager={index < EAGER_AVATAR_COUNT} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default ClassicVinersRow;
