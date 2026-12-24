import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { initializeI18n } from '@/lib/i18n';

interface LayerProps {
  open: boolean;
  title?: string;
  contentRef?: Ref<HTMLDivElement>;
  children?: ReactNode;
}

function TestDialog({ open, title = 'Comments', contentRef, children }: LayerProps) {
  return (
    <Dialog open={open}>
      <DialogContent ref={contentRef}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Synthetic dialog</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function TestDrawer({ open, title = 'Comments', contentRef, children }: LayerProps) {
  return (
    <Drawer open={open}>
      <DrawerContent ref={contentRef}>
        <DrawerTitle>{title}</DrawerTitle>
        <DrawerDescription>Synthetic drawer</DrawerDescription>
        {children}
      </DrawerContent>
    </Drawer>
  );
}

function CommentForm() {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  return (
    <>
      <input aria-label="Comment" value={text} onChange={(event) => setText(event.target.value)} />
      <button type="button" disabled={!text || sending} onClick={() => setSending(true)}>Send</button>
    </>
  );
}

// Browsers do this to a disabled control. jsdom leaves the focus on it, and only blurs an enabled one.
function dropFocusToPage(control: HTMLButtonElement) {
  control.disabled = false;
  control.blur();
  control.disabled = true;
  expect(document.body).toHaveFocus();
}

describe.each([
  ['a dialog', TestDialog],
  ['a drawer', TestDrawer],
])('useKeepFocusInDialog in %s', (_layer, Layer) => {
  beforeAll(() => initializeI18n({ force: true, languages: ['en-US'] }));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['is still on it', false],
    ['has already dropped to the page', true],
  ])('moves the focus to the dialog when the focused button gets disabled and the focus %s', async (_where, dropped) => {
    const user = userEvent.setup();
    const { rerender } = render(<Layer open={false}><CommentForm /></Layer>);
    rerender(<Layer open><CommentForm /></Layer>);

    screen.getByRole('textbox', { name: 'Comment' }).focus();
    await user.keyboard('Nice loop');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveFocus();
    await user.keyboard('{Enter}');

    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(send).toBeDisabled();
    if (dropped) dropFocusToPage(send);
    vi.advanceTimersToNextFrame();
    expect(screen.getByRole('dialog')).toHaveFocus();
  });

  it('leaves the focus on a button that is enabled again before the next frame', async () => {
    const { rerender } = render(<Layer open><button type="button">Copy</button></Layer>);
    const copy = screen.getByRole('button', { name: 'Copy' });

    copy.focus();
    rerender(<Layer open><button type="button" disabled>Copy</button></Layer>);
    await Promise.resolve();
    rerender(<Layer open><button type="button">Copy</button></Layer>);

    vi.advanceTimersToNextFrame();
    expect(copy).toHaveFocus();
  });

  it('leaves the focus in a field when another control gets disabled', async () => {
    const user = userEvent.setup();
    render(<Layer open><CommentForm /></Layer>);
    const field = screen.getByRole('textbox', { name: 'Comment' });

    field.focus();
    await user.keyboard('a');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    await user.keyboard('{Backspace}');

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    vi.advanceTimersToNextFrame();
    expect(field).toHaveFocus();
  });

  it('leaves the focus to a dialog on top when controls in both get disabled', async () => {
    const user = userEvent.setup();
    function DeleteOverComments({ confirming }: { confirming: boolean }) {
      const [deleting, setDeleting] = useState(false);
      return (
        <Layer open>
          <button type="button" disabled={deleting}>Reply</button>
          <Layer open={confirming} title="Delete comment?">
            <button type="button" disabled={deleting} onClick={() => setDeleting(true)}>Delete</button>
          </Layer>
        </Layer>
      );
    }
    const { rerender } = render(<DeleteOverComments confirming={false} />);
    rerender(<DeleteOverComments confirming />);

    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' });
    confirm.focus();
    await user.keyboard('{Enter}');

    dropFocusToPage(confirm);
    vi.advanceTimersToNextFrame();
    expect(screen.getByRole('dialog', { name: 'Delete comment?' })).toHaveFocus();
  });

  it('still fills a ref passed to the content', () => {
    const objectRef = createRef<HTMLDivElement>();
    const { unmount } = render(<Layer open contentRef={objectRef} />);
    expect(objectRef.current).toBe(screen.getByRole('dialog'));
    unmount();

    const functionRef = vi.fn();
    render(<Layer open contentRef={functionRef} />);
    expect(functionRef).toHaveBeenCalledWith(screen.getByRole('dialog'));
  });
});
