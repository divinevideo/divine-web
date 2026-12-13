// ABOUTME: Comprehensive search page with debounced input, filter tabs, infinite scroll, and sort modes
// ABOUTME: Supports searching videos, users, hashtags with NIP-50 full-text search

import { usePageContentReady } from '@/hooks/usePageContentReady';
import { useState, useEffect, useRef, useMemo, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useNostr } from '@nostrify/react';
import { useSubdomainNavigate } from '@/hooks/useSubdomainNavigate';
import { useSeoMeta } from '@unhead/react';
import { ArrowRight, MagnifyingGlass as Search, Hash, Play, Users, VideoCamera as Video, CircleNotch as Loader2 } from '@phosphor-icons/react';
import { trackSearch } from '@/lib/analytics';
import { looksLikeSecretKey } from '@/lib/searchUtils';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { VideoCardWithMetrics } from '@/components/VideoCardWithMetrics';
import { SecretKeySearchWarning } from '@/components/SecretKeySearchWarning';
import { AgeRestrictedPreferenceCard } from '@/components/AgeRestrictedPreferenceCard';
import InfiniteScroll from 'react-infinite-scroll-component';
import { useInfiniteSearchVideos } from '@/hooks/useInfiniteSearchVideos';
import { useAgeRestrictedPreference } from '@/hooks/useAgeRestrictedPreference';
import { useCompilationFullscreen } from '@/hooks/useCompilationFullscreen';
import { useSearchUsers } from '@/hooks/useSearchUsers';
import { useSearchHashtags, type HashtagResult } from '@/hooks/useSearchHashtags';
import { getFunnelcakeBaseUrl } from '@/config/api';
import { genUserName } from '@/lib/genUserName';
import { resolveDisplayName } from '@/lib/resolveDisplayName';
import { getSafeProfileImage } from '@/lib/imageUtils';
import type { SortMode } from '@/types/nostr';
import { SEARCH_SORT_MODES as SORT_MODES } from '@/lib/constants/sortModes';
import { useAppContext } from '@/hooks/useAppContext';
import { getFunnelcakeUrl } from '@/config/relays';
import { fetchVideoById } from '@/lib/funnelcakeClient';
import { fetchEventById } from '@/lib/eventLookup';
import { buildResolvedEventRoute, buildVideoPath } from '@/lib/eventRouting';
import type { VideoNavigationContext } from '@/hooks/useVideoNavigation';
import {
  buildProfilePath,
  getDirectSearchTarget,
  isHexIdentifier,
  isLikelyOpaqueVideoIdentifier,
  normalizeDirectSearchInput,
} from '@/lib/directSearch';
import {
  buildCompilationPlaybackUrl,
  parseCompilationPlaybackParams,
} from '@/lib/compilationPlayback';
import { toFriendlyPath } from '@/lib/profileLinks';
import { getDivineNip05Info } from '@/lib/nip05Utils';
import { useNip05Validation } from '@/hooks/useNip05Validation';
import { useValidatedProfileLinkPath } from '@/hooks/useValidatedProfileLinkPath';

type SearchFilter = 'all' | 'videos' | 'users' | 'hashtags';

function getValidSearchSortMode(sortParam: string | null): SortMode | 'relevance' {
  return SORT_MODES.some(mode => mode.value === sortParam)
    ? (sortParam as SortMode | 'relevance')
    : 'hot';
}

export function SearchPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const compilationRequest = useMemo(
    () => parseCompilationPlaybackParams(searchParams, { pathname: location.pathname, hash: location.hash }),
    [location.hash, location.pathname, searchParams]
  );
  const { nostr } = useNostr();
  const navigate = useSubdomainNavigate();
  const { config } = useAppContext();
  // A repeated ?q= hides a key behind an earlier value, so start from the key.
  const [searchQuery, setSearchQuery] = useState(
    () => searchParams.getAll('q').find(looksLikeSecretKey) ?? searchParams.get('q') ?? ''
  );
  // Secret-key-looking input is not looked up, tracked, or put in the address or
  // title, and the page shows a warning instead of results. The search hooks
  // below get the raw input and skip it themselves.
  const isSecretKeyQuery = looksLikeSecretKey(searchQuery);
  const searchableQuery = isSecretKeyQuery ? '' : searchQuery;
  const [sortMode, setSortMode] = useState<SortMode | 'relevance'>(() =>
    getValidSearchSortMode(searchParams.get('sort'))
  );
  const [activeFilter, setActiveFilter] = useState<SearchFilter>(
    (searchParams.get('filter') as SearchFilter) || 'all'
  );
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suggestionsBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const directLookupAbortRef = useRef<AbortController | null>(null);
  const pastedLookupQueryRef = useRef<string | null>(null);

  const clearSuggestionsBlurTimer = () => {
    if (!suggestionsBlurTimerRef.current) return;

    clearTimeout(suggestionsBlurTimerRef.current);
    suggestionsBlurTimerRef.current = null;
  };

  // Video search with infinite scroll and NIP-50
  const {
    data: videoData,
    fetchNextPage: fetchNextVideos,
    hasNextPage: hasNextVideos,
    isLoading: isLoadingVideos,
    isFetchingNextPage: isFetchingNextVideos,
    error: videoError,
    fetchedCount: fetchedVideoCount,
  } = useInfiniteSearchVideos({
    query: searchQuery,
    sortMode,
    pageSize: 12,
  });

  // Deduplicate videos by ID (React Strict Mode can cause duplicate fetches)
  const { shouldHideVideo } = useAgeRestrictedPreference();
  const allVideoResults = useMemo(() => {
    const videos = videoData?.pages.flatMap(page => page.videos) ?? [];
    const seen = new Set<string>();
    return videos.filter(video => {
      if (seen.has(video.id)) return false;
      seen.add(video.id);
      return true;
    });
  }, [videoData]);
  const videoResults = useMemo(() => allVideoResults.filter(video => !shouldHideVideo(video)), [allVideoResults, shouldHideVideo]);
  const videoIndices = useMemo(() => new Map(allVideoResults.map((video, index) => [video.id, index])), [allVideoResults]);
  const allVideosHidden = allVideoResults.length > 0 && videoResults.length === 0;

  const {
    data: userResults = [],
    isLoading: isLoadingUsers,
    error: userError,
  } = useSearchUsers({
    query: searchQuery,
    limit: 20,
  });

  const {
    data: hashtagResults = [],
    isLoading: isLoadingHashtags,
    error: hashtagError,
  } = useSearchHashtags({
    query: searchQuery,
    limit: 20,
  });

  // Popular hashtags for suggestions
  const {
    data: popularHashtags = [],
  } = useSearchHashtags({
    query: '',
    limit: 10,
  });

  useSeoMeta({
    title: searchableQuery ? `Search: ${searchableQuery} - Divine Web` : 'Search - Divine Web',
    description: 'Search for videos, users, and hashtags on Divine Web',
  });

  // Debounced URL update - only update URL after user stops typing for 500ms
  // This prevents analytics from firing on every keystroke
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analyticsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTrackedSearchRef = useRef<string | null>(null);

  useEffect(() => {
    // Clear any existing timer
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    // Set new timer to update URL after 500ms of no typing, or at once when
    // secret-key-looking input needs to come back out of the address
    debounceTimerRef.current = setTimeout(() => {
      const params = new URLSearchParams();
      if (searchableQuery) params.set('q', searchableQuery);
      if (sortMode !== 'hot') params.set('sort', sortMode);
      if (activeFilter !== 'all') params.set('filter', activeFilter);
      if (compilationRequest.play && !compilationRequest.isPlayPath) {
        params.set('play', 'compilation');
        if (compilationRequest.videoId) {
          params.set('video', compilationRequest.videoId);
        } else if (compilationRequest.start !== undefined) {
          params.set('start', String(compilationRequest.start));
        }
      }

      if (params.toString() !== searchParams.toString()) {
        if (compilationRequest.isPlayPath) {
          const query = params.toString();
          navigate(
            `${location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
            { replace: true },
          );
        } else {
          setSearchParams(params, { replace: true });
        }
      }
    }, isSecretKeyQuery ? 0 : 500);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [
    activeFilter,
    compilationRequest.isPlayPath,
    compilationRequest.play,
    compilationRequest.start,
    compilationRequest.videoId,
    isSecretKeyQuery,
    location.pathname,
    navigate,
    searchParams,
    searchableQuery,
    setSearchParams,
    sortMode,
  ]);

  useEffect(() => {
    if (analyticsTimerRef.current) {
      clearTimeout(analyticsTimerRef.current);
    }

    const trimmedQuery = searchableQuery.trim();
    if (!trimmedQuery) {
      lastTrackedSearchRef.current = null;
      return;
    }

    if (isLoadingVideos || isLoadingUsers || isLoadingHashtags) {
      return;
    }

    const trackingKey = JSON.stringify([trimmedQuery, activeFilter]);
    if (lastTrackedSearchRef.current === trackingKey) {
      return;
    }

    analyticsTimerRef.current = setTimeout(() => {
      const totalResults = allVideoResults.length + userResults.length + hashtagResults.length;
      trackSearch(searchableQuery, activeFilter, totalResults);
      lastTrackedSearchRef.current = trackingKey;
    }, 500);

    return () => {
      if (analyticsTimerRef.current) {
        clearTimeout(analyticsTimerRef.current);
      }
    };
  }, [
    activeFilter,
    hashtagResults.length,
    isLoadingHashtags,
    isLoadingUsers,
    isLoadingVideos,
    searchableQuery,
    userResults.length,
    allVideoResults.length,
  ]);

  useEffect(() => {
    return () => {
      clearSuggestionsBlurTimer();
      directLookupAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const normalized = normalizeDirectSearchInput(searchableQuery);
    const allowShortTokens = pastedLookupQueryRef.current === normalized;

    if (!isLikelyOpaqueVideoIdentifier(normalized, allowShortTokens)) {
      if (pastedLookupQueryRef.current !== normalized) {
        pastedLookupQueryRef.current = null;
      }
      directLookupAbortRef.current?.abort();
      return;
    }

    const timer = setTimeout(() => {
      directLookupAbortRef.current?.abort();
      const controller = new AbortController();
      directLookupAbortRef.current = controller;
      const funnelcakeUrl = getFunnelcakeUrl(config.relayUrl) || getFunnelcakeBaseUrl();
      const configuredRelayUrls = config.relayUrls || [config.relayUrl];

      if (isHexIdentifier(normalized)) {
        void fetchEventById(nostr, normalized, controller.signal, {
          relayUrls: configuredRelayUrls,
        })
          .then(event => {
            if (controller.signal.aborted) {
              return;
            }

            if (event) {
              navigate(buildResolvedEventRoute(event));
              return;
            }

            navigate(buildProfilePath(normalized));
          })
          .catch(() => {
            // Fall through to normal search results when identifier lookup fails.
          });
      } else {
        void fetchVideoById(funnelcakeUrl, normalized, undefined, controller.signal)
          .then(video => {
            if (controller.signal.aborted || !video) {
              return;
            }

            navigate(buildVideoPath(normalized));
          })
          .catch(() => {
            // Fall through to normal search results when identifier lookup fails.
          });
      }

      if (pastedLookupQueryRef.current === normalized) {
        pastedLookupQueryRef.current = null;
      }
    }, allowShortTokens ? 0 : 500);

    return () => {
      clearTimeout(timer);
      directLookupAbortRef.current?.abort();
    };
  }, [config.relayUrl, config.relayUrls, navigate, nostr, searchableQuery]);

  // Handle search input changes
  const handleSearchChange = (value: string) => {
    const directTarget = looksLikeSecretKey(value) ? null : getDirectSearchTarget(value);
    if (directTarget) {
      navigate(directTarget.path);
      return;
    }

    if (normalizeDirectSearchInput(value) !== pastedLookupQueryRef.current) {
      pastedLookupQueryRef.current = null;
    }

    setSearchQuery(value);
    setShowSuggestions(false);
  };

  const handleSearchPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pastedValue = event.clipboardData.getData('text');
    const directTarget = looksLikeSecretKey(pastedValue) ? null : getDirectSearchTarget(pastedValue);
    if (directTarget) {
      navigate(directTarget.path);
      return;
    }

    pastedLookupQueryRef.current = normalizeDirectSearchInput(pastedValue) || null;
  };

  const handleHashtagClick = (hashtag: string) => {
    const normalizedHashtag = hashtag.trim().replace(/^#+/, '').toLowerCase();
    if (!normalizedHashtag) return;

    setShowSuggestions(false);
    navigate(`/hashtag/${encodeURIComponent(normalizedHashtag)}`);
  };

  // Handle filter tab change
  const handleFilterChange = (filter: SearchFilter) => {
    setActiveFilter(filter);
  };

  const handleSortRadioKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const lastIndex = SORT_MODES.length - 1;
    const nextIndexByKey: Partial<Record<string, number>> = {
      ArrowRight: index === lastIndex ? 0 : index + 1,
      ArrowDown: index === lastIndex ? 0 : index + 1,
      ArrowLeft: index === 0 ? lastIndex : index - 1,
      ArrowUp: index === 0 ? lastIndex : index - 1,
      Home: 0,
      End: lastIndex,
    };
    const nextIndex = nextIndexByKey[event.key];

    if (nextIndex === undefined) return;

    event.preventDefault();
    setSortMode(SORT_MODES[nextIndex].value);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      .item(nextIndex)
      ?.focus();
  };

  // Loading state based on active filter
  const isLoading = (() => {
    switch (activeFilter) {
      case 'videos':
        return isLoadingVideos;
      case 'users':
        return isLoadingUsers;
      case 'hashtags':
        return isLoadingHashtags;
      default:
        return isLoadingVideos || isLoadingUsers || isLoadingHashtags;
    }
  })();

  // Error state based on active filter
  const error = (() => {
    switch (activeFilter) {
      case 'videos':
        return videoError;
      case 'users':
        return userError;
      case 'hashtags':
        return hashtagError;
      default:
        return videoError || userError || hashtagError;
    }
  })();

  // Results count based on active filter
  const totalResultsCount = videoResults.length + userResults.length + hashtagResults.length;
  const resultsCount = (() => {
    switch (activeFilter) {
      case 'videos':
        return videoResults.length;
      case 'users':
        return userResults.length;
      case 'hashtags':
        return hashtagResults.length;
      default:
        return totalResultsCount;
    }
  })();

  usePageContentReady(isLoading ? null : error || isSecretKeyQuery ? 'error' : resultsCount || !searchableQuery.trim() ? 'ready' : 'empty');

  const showCompilationButton =
    searchableQuery.trim().length > 0 &&
    videoResults.length > 0 &&
    (activeFilter === 'all' || activeFilter === 'videos');
  const compilationReturnPath = useMemo(() => {
    const params = new URLSearchParams();
    const trimmedQuery = searchableQuery.trim();

    if (trimmedQuery) params.set('q', trimmedQuery);
    if (sortMode !== 'hot') params.set('sort', sortMode);
    if (activeFilter !== 'all') params.set('filter', activeFilter);

    const query = params.toString();
    return query ? `/search?${query}` : '/search';
  }, [activeFilter, searchableQuery, sortMode]);
  const compilationUrl = showCompilationButton
    ? buildCompilationPlaybackUrl(compilationReturnPath, {
        start: 0,
      })
    : null;

  const searchNavigationContext = useMemo<VideoNavigationContext | undefined>(() => {
    const trimmedQuery = searchableQuery.trim();
    if (!trimmedQuery) return undefined;

    return {
      source: 'search',
      query: trimmedQuery,
      sortMode,
    };
  }, [searchableQuery, sortMode]);

  useCompilationFullscreen({
    videos: videoResults,
    fetchNextPage: fetchNextVideos,
    hasNextPage: hasNextVideos ?? false,
    isFetchingNextPage: isFetchingNextVideos,
    pageProgress: videoData?.pages.length,
    enabled: activeFilter === 'all' || activeFilter === 'videos',
  });

  const hiddenVideoResults = (
    <div className="space-y-4">
      <AgeRestrictedPreferenceCard />
      {hasNextVideos && (
        <Button type="button" variant="outline" disabled={isFetchingNextVideos} onClick={() => void fetchNextVideos({ cancelRefetch: false })}>
          {t('uiPagination.goToNext')}
        </Button>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-background">
      {/* Main content */}
      <main className="container py-6">
        {/* Search bar with sort selector */}
        <div className="mb-6 flex-1 max-w-2xl mx-auto space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground h-4 w-4" />
            <Input
              ref={searchInputRef}
              type="text"
              placeholder="Search — or paste an npub, note, nevent, naddr, or d tag..."
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              onPaste={handleSearchPaste}
              onFocus={() => {
                clearSuggestionsBlurTimer();
                setShowSuggestions(!searchQuery.trim());
              }}
              onBlur={() => {
                clearSuggestionsBlurTimer();
                suggestionsBlurTimerRef.current = setTimeout(() => {
                  suggestionsBlurTimerRef.current = null;
                  setShowSuggestions(false);
                }, 200);
              }}
              className="pl-10 pr-4"
              autoFocus
            />
          </div>

          {isSecretKeyQuery && <SecretKeySearchWarning />}

          {/* Sort mode selector for video results */}
          {(activeFilter === 'all' || activeFilter === 'videos') && searchableQuery.trim() && (
            <div
              role="radiogroup"
              aria-label="Sort search results"
              data-testid="search-sort-pills"
              className="flex flex-wrap gap-2"
            >
              {SORT_MODES.map((mode, index) => {
                const ModeIcon = mode.icon;
                const isSelected = sortMode === mode.value;
                return (
                  <button
                    key={mode.value}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    data-testid={`search-sort-${mode.value}`}
                    onClick={() => setSortMode(mode.value)}
                    onKeyDown={(event) => handleSortRadioKeyDown(event, index)}
                    className={`
                      flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all
                      ${isSelected
                        ? 'bg-primary text-primary-foreground shadow-md'
                        : 'bg-brand-light-green dark:bg-brand-dark-green hover:bg-muted text-muted-foreground hover:text-foreground'
                      }
                    `}
                  >
                    <ModeIcon className="h-4 w-4" />
                    <span>{mode.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Search suggestions dropdown */}
          {showSuggestions && popularHashtags.length > 0 && (
            <Card className="absolute top-full mt-1 w-full z-50 max-h-64 overflow-y-auto">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  Popular Hashtags
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <div className="flex flex-wrap gap-2">
                  {popularHashtags.slice(0, 8).map((hashtag) => (
                    <Button
                      key={hashtag.hashtag}
                      variant="ghost"
                      size="sm"
                      onClick={() => handleHashtagClick(hashtag.hashtag)}
                      className="h-auto px-2 py-1 text-xs"
                    >
                      #{hashtag.hashtag}
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Search tabs */}
        <Tabs value={activeFilter} onValueChange={handleFilterChange} className="w-full">
          <TabsList className="grid w-full max-w-md mx-auto grid-cols-4 mb-6">
            <TabsTrigger value="all" className="gap-2">
              <Search className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">All</span>
            </TabsTrigger>
            <TabsTrigger value="videos" className="gap-2">
              <Video className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Videos</span>
            </TabsTrigger>
            <TabsTrigger value="users" className="gap-2">
              <Users className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Users</span>
            </TabsTrigger>
            <TabsTrigger value="hashtags" className="gap-2">
              <Hash className="h-4 w-4 flex-shrink-0" />
              <span className="hidden sm:inline">Hashtags</span>
            </TabsTrigger>
          </TabsList>

          {/* Status message */}
          {searchableQuery.trim() && (
            <div className="mb-4 flex flex-col items-center gap-3">
              {isLoading ? (
                <p className="text-muted-foreground">Searching...</p>
              ) : error ? (
                <p className="text-destructive">Search error occurred</p>
              ) : resultsCount === 0 && !(allVideosHidden && (activeFilter === 'all' || activeFilter === 'videos')) ? (
                <p className="text-muted-foreground">Nada. Try something different?</p>
              ) : null}
              {compilationUrl && !isLoading && !error && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => navigate(compilationUrl)}
                  className="gap-2"
                >
                  <Play className="h-4 w-4" />
                  {t('common.playAll')}
                </Button>
              )}
            </div>
          )}

          {/* All results tab */}
          <TabsContent value="all" className="mt-0">
            {!searchableQuery.trim() ? (
              <EmptySearchState />
            ) : isLoading ? (
              <LoadingState />
            ) : error ? (
              <ErrorState />
            ) : totalResultsCount === 0 ? (
              allVideosHidden ? hiddenVideoResults : <NoResultsState />
            ) : (
              <div className="space-y-8">
                {/* Videos section with infinite scroll */}
                {(videoResults.length > 0 || allVideosHidden) && (
                  <section>
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-lg font-semibold flex items-center gap-2">
                        <Video className="h-5 w-5" />
                        Videos
                      </h2>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setActiveFilter('videos')}
                      >
                        View all
                      </Button>
                    </div>
                    {allVideosHidden ? hiddenVideoResults : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {videoResults.slice(0, 6).map((video, index) => (
                        <VideoCardWithMetrics
                          key={video.id}
                          video={video}
                          index={index}
                          navigationIndex={videoIndices.get(video.id)}
                          mode="thumbnail"
                          showComments={false}
                          onOpenComments={() => undefined}
                          onCloseComments={() => undefined}
                          navigationContext={searchNavigationContext}
                        />
                      ))}
                    </div>}
                  </section>
                )}

                {/* Users section */}
                {userResults.length > 0 && (
                  <section>
                    <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
                      <Users className="h-5 w-5" />
                      Users
                    </h2>
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {userResults.slice(0, 6).map((user) => (
                        <UserCard key={user.pubkey} user={user} />
                      ))}
                    </div>
                    {userResults.length > 6 && (
                      <div className="text-center mt-4">
                        <Button
                          variant="outline"
                          onClick={() => setActiveFilter('users')}
                        >
                          View all users
                        </Button>
                      </div>
                    )}
                  </section>
                )}

                {/* Hashtags section */}
                {hashtagResults.length > 0 && (
                  <section>
                    <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
                      <Hash className="h-5 w-5" />
                      Hashtags
                    </h2>
                    <HashtagResultsList
                      hashtags={hashtagResults.slice(0, 12)}
                      onHashtagClick={handleHashtagClick}
                      variant="preview"
                    />
                    {hashtagResults.length > 12 && (
                      <div className="text-center mt-4">
                        <Button
                          variant="outline"
                          onClick={() => setActiveFilter('hashtags')}
                        >
                          View all hashtags
                        </Button>
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}
          </TabsContent>

          {/* Videos only tab with infinite scroll */}
          <TabsContent value="videos" className="mt-0">
            {!searchableQuery.trim() ? (
              <EmptySearchState />
            ) : isLoadingVideos ? (
              <LoadingState />
            ) : videoError ? (
              <ErrorState />
            ) : videoResults.length === 0 ? (
              allVideosHidden ? hiddenVideoResults : <NoResultsState />
            ) : (
              <InfiniteScroll
                dataLength={fetchedVideoCount}
                next={fetchNextVideos}
                hasMore={hasNextVideos ?? false}
                loader={
                  <div className="py-8 text-center">
                    <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto" />
                  </div>
                }
                endMessage={
                  videoResults.length > 10 ? (
                    <div className="py-8 text-center text-sm text-muted-foreground">
                      <p>That's the whole haul.</p>
                    </div>
                  ) : null
                }
              >
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {videoResults.map((video, index) => (
                    <VideoCardWithMetrics
                      key={video.id}
                      video={video}
                      index={index}
                      navigationIndex={videoIndices.get(video.id)}
                      mode="thumbnail"
                      showComments={false}
                      onOpenComments={() => undefined}
                      onCloseComments={() => undefined}
                      navigationContext={searchNavigationContext}
                    />
                  ))}
                </div>
              </InfiniteScroll>
            )}
          </TabsContent>

          {/* Users only tab */}
          <TabsContent value="users" className="mt-0">
            {!searchableQuery.trim() ? (
              <EmptySearchState />
            ) : isLoadingUsers ? (
              <LoadingState />
            ) : userError ? (
              <ErrorState />
            ) : userResults.length === 0 ? (
              <NoResultsState />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {userResults.map((user) => (
                  <UserCard key={user.pubkey} user={user} />
                ))}
              </div>
            )}
          </TabsContent>

          {/* Hashtags only tab */}
          <TabsContent value="hashtags" className="mt-0">
            {!searchableQuery.trim() ? (
              <EmptySearchState />
            ) : isLoadingHashtags ? (
              <LoadingState />
            ) : hashtagError ? (
              <ErrorState />
            ) : hashtagResults.length === 0 ? (
              <NoResultsState />
            ) : (
              <HashtagResultsList
                hashtags={hashtagResults}
                onHashtagClick={handleHashtagClick}
                query={searchableQuery}
                variant="full"
              />
            )}
          </TabsContent>
        </Tabs>
        {Boolean(searchableQuery.trim()) && videoResults.length > 0 && videoResults.length < allVideoResults.length && hasNextVideos &&
          (activeFilter === 'videos' || (activeFilter === 'all' && videoResults.length < 6)) && (
          <Button type="button" variant="outline" disabled={isFetchingNextVideos} aria-busy={isFetchingNextVideos}
            onClick={() => void fetchNextVideos({ cancelRefetch: false })}>
            {isFetchingNextVideos ? t('profilePage.loadingMore') : t('uiPagination.goToNext')}
          </Button>
        )}
      </main>
    </div>
  );
}

interface UserCardMetadata {
  display_name?: string;
  name?: string;
  about?: string;
  picture?: string;
  nip05?: string;
}

// User card component
function UserCard({ user }: { user: { pubkey: string; metadata?: UserCardMetadata } }) {
  const navigate = useSubdomainNavigate();
  const displayName = resolveDisplayName(user.metadata, user.pubkey);
  const username = user.metadata?.name || genUserName(user.pubkey);
  const nip05 = user.metadata?.nip05;
  const { state: nip05State } = useNip05Validation(nip05, user.pubkey);
  // Only show NIP-05 as the user-visible identifier when it's validated.
  // Unvalidated NIP-05s could be spoofed by anyone claiming a handle.
  const nip05Display = nip05 && nip05State === 'valid'
    ? (getDivineNip05Info(nip05)?.displayName ?? `@${toFriendlyPath(nip05) ?? nip05}`)
    : null;
  const about = user.metadata?.about;
  const picture = getSafeProfileImage(user.metadata?.picture);
  const profilePath = useValidatedProfileLinkPath({
    pubkey: user.pubkey,
    nip05,
  });

  const handleClick = () => {
    navigate(profilePath);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleClick();
    }
  };

  return (
    <Card
      className="hover:shadow-md transition-shadow cursor-pointer"
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      role="button"
      aria-label={`View profile of ${displayName}`}
    >
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <Avatar size="lg">
            <AvatarImage src={picture} alt={displayName} />
            <AvatarFallback>{displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <h3 className="font-semibold truncate">{displayName}</h3>
            {nip05Display ? (
              <p className="text-sm text-muted-foreground truncate">{nip05Display}</p>
            ) : (
              <p className="text-sm text-muted-foreground truncate">@{username}</p>
            )}
            {about && (
              <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                {about}
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function formatVideoCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'video' : 'videos'}`;
}

function HashtagResultsList({
  hashtags,
  onHashtagClick,
  query,
  variant,
}: {
  hashtags: HashtagResult[];
  onHashtagClick: (hashtag: string) => void;
  query?: string;
  variant: 'preview' | 'full';
}) {
  const [featuredHashtag, ...remainingHashtags] = hashtags;
  const isFull = variant === 'full';
  const trimmedQuery = query?.trim();

  if (!featuredHashtag) return null;

  return (
    <section className="mx-auto w-full max-w-5xl space-y-4" aria-label="Hashtag search results">
      {isFull && (
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Hash className="h-5 w-5" />
              Hashtags
            </h2>
            <p className="text-sm text-muted-foreground">
              {hashtags.length.toLocaleString()} matches for {trimmedQuery ? `"${trimmedQuery}"` : 'this search'}
            </p>
          </div>
        </div>
      )}

      {isFull && (
        <HashtagResultCard
          hashtag={featuredHashtag}
          onClick={() => onHashtagClick(featuredHashtag.hashtag)}
          featured
        />
      )}

      <div className={`grid gap-3 ${isFull ? 'sm:grid-cols-2 xl:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-3'}`}>
        {(isFull ? remainingHashtags : hashtags).map((hashtag) => (
          <HashtagResultCard
            key={hashtag.hashtag}
            hashtag={hashtag}
            onClick={() => onHashtagClick(hashtag.hashtag)}
          />
        ))}
      </div>
    </section>
  );
}

function HashtagResultCard({
  hashtag,
  onClick,
  featured = false,
}: {
  hashtag: HashtagResult;
  onClick: () => void;
  featured?: boolean;
}) {
  const countLabel = formatVideoCount(hashtag.video_count);
  const thumbnailSizeClass = featured ? 'h-16 w-16 sm:h-20 sm:w-20' : 'h-14 w-14';
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const thumbnail = thumbnailFailed ? undefined : hashtag.thumbnail;
  const thumbnailClass = `${thumbnailSizeClass} flex-shrink-0 rounded-md object-cover`;

  return (
    <button
      type="button"
      className={
        featured
          ? 'group flex w-full items-center justify-between gap-4 rounded-lg border-2 border-brand-dark-green bg-brand-dark-green p-4 text-left text-background shadow-md transition-all hover:-translate-y-0.5 hover:shadow-lg dark:border-brand-light-green/30 dark:text-card-foreground sm:p-5'
          : 'group flex min-h-[92px] w-full items-center justify-between gap-3 rounded-lg border border-brand-dark-green/20 bg-card p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary hover:bg-brand-light-green/60 hover:shadow-md dark:border-brand-light-green/20 dark:hover:bg-brand-dark-green'
      }
      onClick={onClick}
      aria-label={`Search hashtag #${hashtag.hashtag}, ${countLabel}`}
    >
      {thumbnail ? (
        <img
          src={thumbnail}
          alt={`Preview for #${hashtag.hashtag}`}
          loading="lazy"
          onError={() => setThumbnailFailed(true)}
          className={thumbnailClass}
        />
      ) : (
        <span
          className={`${thumbnailSizeClass} flex flex-shrink-0 items-center justify-center rounded-md ${
            featured
              ? 'bg-background/10 text-background/80 dark:bg-card/60 dark:text-card-foreground'
              : 'bg-brand-light-green text-brand-dark-green'
          }`}
          aria-hidden="true"
        >
          <Hash className={featured ? 'h-8 w-8' : 'h-6 w-6'} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={featured ? 'block truncate text-2xl font-bold' : 'block truncate text-lg font-semibold'}>
          #{hashtag.hashtag}
        </span>
        <span className={featured ? 'mt-1 block text-sm text-background/75 dark:text-muted-foreground' : 'mt-1 block text-sm text-muted-foreground'}>
          {countLabel}
        </span>
      </span>
      <span
        className={
          featured
            ? 'flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-transform group-hover:translate-x-1'
            : 'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-brand-light-green text-brand-dark-green transition-transform group-hover:translate-x-1'
        }
        aria-hidden="true"
      >
        <ArrowRight className={featured ? 'h-5 w-5' : 'h-4 w-4'} />
      </span>
    </button>
  );
}

// Loading state component
function LoadingState() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }).map((_, i) => (
        <Card key={i}>
          <CardContent className="p-4">
            <div className="space-y-3">
              <Skeleton className="h-32 w-full rounded" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// Empty search state
function EmptySearchState() {
  return (
    <div className="text-center py-12">
      <Search className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
      <h3 className="text-lg font-semibold mb-2">Hunt for something.</h3>
      <p className="text-muted-foreground mb-4">
        Loops, people, hashtags — it's all searchable.
      </p>
      <p className="text-sm text-muted-foreground">
        Try #dance, #music, or a creator's name.
      </p>
    </div>
  );
}

// No results state
function NoResultsState() {
  return (
    <div className="col-span-full">
      <Card className="border-dashed">
        <CardContent className="py-12 px-8 text-center">
          <div className="max-w-sm mx-auto space-y-6">
            <Search className="h-12 w-12 text-muted-foreground mx-auto" />
            <div>
              <h3 className="text-lg font-semibold mb-2">Nada.</h3>
              <p className="text-muted-foreground mb-4">
                Try different keywords.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// Error state
function ErrorState() {
  return (
    <div className="col-span-full">
      <Card className="border-destructive/50">
        <CardContent className="py-12 px-8 text-center">
          <div className="max-w-sm mx-auto space-y-6">
            <div className="text-destructive">
              <Search className="h-12 w-12 mx-auto mb-4" />
              <h3 className="text-lg font-semibold mb-2">Search Error</h3>
              <p className="text-sm">
                Something went wrong while searching. Please try again.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default SearchPage;
