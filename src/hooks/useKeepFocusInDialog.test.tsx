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
    vi.restoreAllMocks();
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

  describe('when a disabled button is enabled again', () => {
    function LoadMore({ open = true, loading, children }: { open?: boolean; loading: boolean; children?: ReactNode }) {
      return (
        <Layer open={open}>
          <input aria-label="Comment" />
          <button type="button" disabled={loading}>Load more</button>
          {children}
        </Layer>
      );
    }

    async function nextFrame() {
      await Promise.resolve();
      vi.advanceTimersToNextFrame();
    }

    async function startLoading(rerender: (ui: ReactNode) => void) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Load more' });
      button.focus();
      rerender(<LoadMore loading />);
      await Promise.resolve();
      dropFocusToPage(button);
      await nextFrame();
      expect(screen.getByRole('dialog')).toHaveFocus();
    }

    // jsdom runs no animations, so Radix would remove a closed dialog at once.
    function animateClosing() {
      const { getComputedStyle } = window;
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => (
        new Proxy(getComputedStyle(element, pseudo), {
          get: (style, key) => (
            key === 'animationName' ? `dialog-${element.getAttribute('data-state')}` : Reflect.get(style, key, style)
          ),
        })
      ));
    }

    it('gives the focus back each time', async () => {
      const { rerender } = render(<LoadMore loading={false} />);

      for (let page = 0; page < 2; page += 1) {
        await startLoading(rerender);
        rerender(<LoadMore loading={false} />);
        await nextFrame();
        expect(screen.getByRole('button', { name: 'Load more' })).toHaveFocus();
      }
    });

    it('still gives the focus back when another control changed in the meantime', async () => {
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);
      rerender(<LoadMore loading><button type="button">Save</button></LoadMore>);
      rerender(<LoadMore loading><button type="button" disabled>Save</button></LoadMore>);
      await nextFrame();
      expect(screen.getByRole('dialog')).toHaveFocus();

      rerender(<LoadMore loading={false} />);
      await nextFrame();
      expect(screen.getByRole('button', { name: 'Load more' })).toHaveFocus();
    });

    it('leaves the focus in a field the person has moved to', async () => {
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);
      const field = screen.getByRole('textbox', { name: 'Comment' });

      field.focus();
      rerender(<LoadMore loading={false} />);
      await nextFrame();
      expect(field).toHaveFocus();
    });

    it('does not give the focus back later, once the person has moved on', async () => {
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);
      screen.getByRole('textbox', { name: 'Comment' }).focus();
      rerender(<LoadMore loading={false}><button type="button">Save</button></LoadMore>);
      await nextFrame();

      const dialog = screen.getByRole('dialog');
      dialog.focus();
      rerender(<LoadMore loading={false}><button type="button" disabled>Save</button></LoadMore>);
      await nextFrame();
      expect(dialog).toHaveFocus();
    });

    it('leaves the focus to a dialog that has opened on top', async () => {
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);

      rerender(<LoadMore loading><Layer open title="Delete comment?" /></LoadMore>);
      const onTop = screen.getByRole('dialog', { name: 'Delete comment?' });
      onTop.focus();
      rerender(<LoadMore loading={false}><Layer open title="Delete comment?" /></LoadMore>);
      await nextFrame();
      expect(onTop).toHaveFocus();
    });

    // The closing animation keeps the button on screen. Enter would then pay for a second zap.
    it.each([
      ['closes in the same step', false],
      ['starts to close right after', true],
    ])('keeps the focus off the button when the dialog %s', async (_when, enabledFirst) => {
      animateClosing();
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);
      const dialog = screen.getByRole('dialog');
      const button = screen.getByRole('button', { name: 'Load more' });

      if (enabledFirst) {
        rerender(<LoadMore loading={false} />);
        await Promise.resolve();
      }
      rerender(<LoadMore open={false} loading={false} />);
      await nextFrame();

      expect(dialog).toBeInTheDocument();
      expect(button).toBeEnabled();
      expect(button).not.toHaveFocus();
    });

    it('leaves the focus where it is when the dialog closes from elsewhere', async () => {
      animateClosing();
      const { rerender } = render(<LoadMore loading={false} />);
      await startLoading(rerender);
      rerender(<LoadMore loading={false} />);
      await nextFrame();
      const field = screen.getByRole('textbox', { name: 'Comment' });

      field.focus();
      rerender(<LoadMore open={false} loading={false} />);
      await nextFrame();
      expect(field).toBeInTheDocument();
      expect(field).toHaveFocus();
    });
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
