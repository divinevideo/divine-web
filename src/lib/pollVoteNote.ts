// ABOUTME: Whether this browser was already told that poll votes are public
// ABOUTME: The note comes before a first vote, so nobody's pick goes public without it

/** Set once the viewer acknowledged that votes are public. */
export const POLL_VOTES_PUBLIC_NOTE_KEY = 'divine.pollVotesPublicNoteShown';

/** Whether the viewer acknowledged in this browser that votes are public. */
export function hasSeenPollVotesPublicNote(): boolean {
  try {
    return localStorage.getItem(POLL_VOTES_PUBLIC_NOTE_KEY) !== null;
  } catch {
    // Storage unavailable (private mode): asking every time beats never.
    return false;
  }
}

/** Remembers that the viewer acknowledged that votes are public. */
export function markPollVotesPublicNoteSeen(): void {
  try {
    localStorage.setItem(POLL_VOTES_PUBLIC_NOTE_KEY, '1');
  } catch {
    // Storage unavailable: the note shows again before the next vote.
  }
}
