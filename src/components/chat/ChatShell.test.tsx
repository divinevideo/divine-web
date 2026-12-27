/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
 * If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventTimeMs, messageRumor, type Rumor } from '@/lib/chat/protocol';
import { ChatShell } from './ChatShell';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ChatShell', () => {
  it('sends a message bound to the channel binding, stamped from a single clock read', () => {
    const onSendLive = vi.fn<(rumor: Rumor) => void>();
    const channelId = 'dd'.repeat(32);
    render(
      <MemoryRouter>
        <ChatShell communityId="demo-community" channelId="general" authorPubkey={'a'.repeat(64)}
          binding={{ channelId, epoch: 1 }} liveMessages={[]} onSendLive={onSendLive} />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } });

    // The clock alternates across a second boundary, so two reads can never agree.
    const reads = [1700000000999, 1700000001000];
    let call = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => reads[call++ % 2]);
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(onSendLive).toHaveBeenCalledTimes(1);
    const rumor = onSendLive.mock.calls[0][0];
    expect(rumor.tags).toContainEqual(['channel', channelId]);
    expect(rumor.tags).toContainEqual(['epoch', '1']);
    expect(reads).toContain(eventTimeMs(rumor));
  });
});

describe('author labels', () => {
  it('keeps a very long name on one line', () => {
    const name = 'N'.repeat(5000);
    const message = messageRumor({ author: 'a'.repeat(64), channelId: 'general', epoch: 0, body: 'Hello', createdAt: 1, ms: 0 });
    render(<MemoryRouter><ChatShell channelId="general" authorName={() => name} liveMessages={[message]} /></MemoryRouter>);
    // jsdom has no layout, so check the class that keeps the label to one line.
    expect(screen.getByText(`${name}:`)).toHaveClass('truncate');
  });
});

describe('acknowledged chat sends', () => {
  it('keeps the draft when the relay refuses the message', async () => {
    const rejected = async () => { throw new Error('Relay refused'); };
    render(<MemoryRouter><ChatShell channelId="general" onSendLive={rejected} /></MemoryRouter>);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Message was not sent. Your draft is still here.')).toBeInTheDocument();
    expect(input).toHaveValue('keep this draft');
  });
});
