// ABOUTME: Hook for publishing video view events (Kind 22236) to Nostr relays
// ABOUTME: Tracks video watch time and publishes ephemeral analytics events

import { useCallback } from 'react';

import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { publishQueuedViewEvent } from '@/hooks/useViewEventQueueOwner';
import { debugLog } from '@/lib/debug';
import { viewEventPublishQueue } from '@/lib/viewEventQueue';
import {
  SHORT_VIDEO_KIND,
  supportsDivineVideoInteractions,
  VIEW_EVENT_KIND,
  type ParsedVideoData,
} from '@/types/video';

/** Traffic source for video views */
export type ViewTrafficSource =
  | 'home'       // Video viewed from home/following feed
  | 'discovery'  // Video viewed from explore/discovery feed
  | 'profile'    // Video viewed from a user's profile page
  | 'share'      // Video viewed via shared link
  | 'search'     // Video viewed from search results
  | 'hashtag'    // Video viewed from hashtag feed
  | 'trending'   // Video viewed from trending feed
  | 'unknown';   // Unknown/unspecified source

/** Client identifier for analytics */
const CLIENT_ID = 'divine-web/1.0';

interface PublishViewEventParams {
  video: ParsedVideoData;
  /** Elapsed playback seconds in this view event, not positions within the video. */
  startSeconds: number;
  endSeconds: number;
  source?: ViewTrafficSource;
}

interface UseViewEventPublisherResult {
  publishViewEvent: (params: PublishViewEventParams) => Promise<boolean>;
  isAuthenticated: boolean;
}

/**
 * Hook for publishing video view events to Nostr relays.
 *
 * View events are ephemeral (kind 22236) and are processed by analytics
 * services in real-time. They track watch time, traffic sources, and
 * enable creator analytics and recommendation systems.
 */
export function useViewEventPublisher(): UseViewEventPublisherResult {
  const { user } = useCurrentUser();
  const { config } = useAppContext();
  const pubkey = user?.pubkey;

  const publishViewEvent = useCallback(async ({
    video,
    startSeconds,
    endSeconds,
    source = 'unknown',
  }: PublishViewEventParams): Promise<boolean> => {
    if (endSeconds < startSeconds) {
      debugLog('[ViewEventPublisher] Skipping: invalid watch range', { startSeconds, endSeconds });
      return false;
    }

    // Check authentication
    if (!pubkey) {
      debugLog('[ViewEventPublisher] Skipping: user not authenticated');
      return false;
    }

    if (!supportsDivineVideoInteractions(video)) return false;

    // Need vineId for addressable reference
    if (!video.vineId) {
      debugLog('[ViewEventPublisher] Skipping: video has no vineId');
      return false;
    }

    // Build the addressable coordinate (a tag)
    // Format: "34236:author_pubkey:d_tag"
    const aTag = `${SHORT_VIDEO_KIND}:${video.pubkey}:${video.vineId}`;

    // Get relay hint from config
    const relayHint = config.relayUrl || 'wss://relay.divine.video';

    // Build tags
    const tags: string[][] = [
      // Addressable reference (required)
      ['a', aTag, relayHint],
      // Event ID reference (required)
      ['e', video.id, relayHint],
      // Watched segment (required)
      ['viewed', startSeconds.toString(), endSeconds.toString()],
      // Traffic source (optional but recommended)
      ['source', source],
      // Client identifier (optional)
      ['client', CLIENT_ID],
      // Equal segments can flush together. Each send needs its own relay acknowledgement.
      ['view_id', crypto.randomUUID()],
    ];

    return viewEventPublishQueue.enqueue(async (signal) => {
      debugLog('[ViewEventPublisher] Publishing view event', {
        videoId: video.id,
        watchedSeconds: endSeconds - startSeconds,
        source,
      });

      // Create and publish the ephemeral event
      await publishQueuedViewEvent({
        kind: VIEW_EVENT_KIND,
        content: '',
        tags,
        // Queued events can outlive an account switch; never sign them as someone else.
        expectedPubkey: pubkey,
        signal,
      });

      debugLog('[ViewEventPublisher] View event published successfully');
    }, pubkey);
  }, [pubkey, config.relayUrl]);

  return {
    publishViewEvent,
    isAuthenticated: !!pubkey,
  };
}
