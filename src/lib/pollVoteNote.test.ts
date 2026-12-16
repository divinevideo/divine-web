// ABOUTME: Tests that the note that poll votes are public shows until acknowledged, then not again
// ABOUTME: in this browser, and that storage the browser refuses means asking every time

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasSeenPollVotesPublicNote, markPollVotesPublicNoteSeen } from './pollVoteNote';

describe('pollVoteNote', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is unseen until acknowledged, then seen until the browser forgets it', () => {
    expect(hasSeenPollVotesPublicNote()).toBe(false);

    markPollVotesPublicNoteSeen();
    expect(hasSeenPollVotesPublicNote()).toBe(true);

    localStorage.clear();
    expect(hasSeenPollVotesPublicNote()).toBe(false);
  });

  it('asks every time when the browser refuses storage', () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    expect(() => markPollVotesPublicNoteSeen()).not.toThrow();
    expect(hasSeenPollVotesPublicNote()).toBe(false);
  });
});
