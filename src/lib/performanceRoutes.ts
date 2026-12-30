import { matchPath, parsePath } from 'react-router-dom';

const legacyHashtagRoute = '/tag/:tag';
const routes = [
  '/', '/play', '/discovery', '/discovery/play', '/discovery/classics/restored', '/discovery/:tab', '/discovery/:tab/play',
  '/trending', '/trending/play', '/popular', '/popular/play', '/hashtags',
  '/hashtag/:tag', '/hashtag/:tag/play', legacyHashtagRoute, '/category', '/category/:name', '/category/:name/play', '/t/:tag',
  '/profile/:npub/lists', '/profile/:npub', '/profile/:npub/play', '/u/:userId', '/u/:userId/play', '/video/:id', '/v/:legacyVineId',
  '/search', '/search/play', '/leaderboard', '/merch', '/supporters', '/services',
  '/list/:pubkey/:listId', '/list/:pubkey/:listId/play', '/people-lists/:pubkey/:listId', '/series/:pubkey',
  '/event/a/:kind/:pubkey/:identifier', '/event/:eventId',
  '/home', '/home/play', '/notifications', '/messages/:conversationId', '/messages', '/analytics', '/lists',
  '/collabs', '/collabs/:tab', '/settings/moderation', '/settings/linked-accounts', '/settings/relays', '/debug-video',
  '/chat/:communityId/:channelId/thread/:threadId', '/chat/:communityId/:channelId',
  '/chat/invite', '/chat/:communityId', '/chat', '/invite/:code',
  '/archive', '/authenticity', '/privacy', '/privacy-policy', '/terms', '/open-source', '/proofmode', '/human-created',
  '/dmca', '/safety', '/family', '/family/:page', '/age-review', '/kids', '/download',
  '/exit/start', '/exit', '/account-portability', '/delete-account', '/support', '/faq',
  '/get-embed', '/app/callback', '/auth/callback', '/six/:date', '/six/:date', '/__brand-preview', '/:nip19',
];

export function getPerformanceRoute(value: string): string {
  const pathname = value.startsWith('/')
    ? parsePath(value).pathname ?? '/'
    : new URL(value, 'https://divine.video').pathname;
  const route = routes.find(path => matchPath({ path, end: true }, pathname));
  if (route) return route;

  try {
    return matchPath(legacyHashtagRoute, decodeURI(pathname)) ? legacyHashtagRoute : '/:unmatched';
  } catch {
    return '/:unmatched';
  }
}

export function measuresContentReadiness(route: string): boolean {
  return ['/', '/home', '/discovery', '/discovery/classics/restored', '/discovery/:tab', '/trending', '/popular',
    '/search', '/profile/:npub', '/u/:userId', '/video/:id', '/v/:legacyVineId'].includes(route);
}
