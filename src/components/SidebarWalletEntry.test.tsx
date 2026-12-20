import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeI18n } from '@/lib/i18n';

// What the error boundary reports to: heavy to load afresh for every test, and not under test.
vi.mock('@/lib/moduleLoadRecovery', () => ({ reloadAfterModuleLoadFailure: vi.fn() }));
vi.mock('@/lib/analytics', () => ({ trackError: vi.fn() }));
vi.mock('@/lib/sentry', () => ({ captureException: vi.fn() }));

// Each test loads the component afresh, which is slow on a busy runner.
const SLOW = { timeout: 10_000 };

const panelCode = {
  /** The panel's code arrives once this settles. */
  gate: Promise.resolve() as Promise<void>,
  arrive: () => {},
  /** Every fetch of the code fails, as after a deploy replaced its chunk. */
  fails: false,
  /** The panel throws while rendering, as on wallet data it does not expect. */
  crashes: false,
  /** How many times the panel's module has been asked for. */
  fetches: 0,
};

// The panel's code arrives only when a test says so, as a slow or failed chunk download would.
function holdPanelCode() {
  panelCode.fails = false;
  panelCode.crashes = false;
  panelCode.fetches = 0;
  panelCode.gate = new Promise<void>((resolve) => { panelCode.arrive = resolve; });
  vi.doMock('@/components/WalletModal', async () => {
    panelCode.fetches += 1;
    await panelCode.gate;
    if (panelCode.fails) {
      throw new TypeError('Failed to fetch dynamically imported module: https://synthetic.example/assets/WalletModal-abc123.js');
    }
    const { Dialog, DialogContent, DialogTitle, DialogTrigger } = await import('@/components/ui/dialog');
    return {
      WalletModal: ({ children, defaultOpen }: { children?: React.ReactNode; defaultOpen?: boolean }) => {
        if (panelCode.crashes) throw new Error('synthetic panel crash');
        return (
          <Dialog defaultOpen={defaultOpen}>
            <DialogTrigger asChild>{children}</DialogTrigger>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>synthetic wallet panel</DialogTitle>
            </DialogContent>
          </Dialog>
        );
      },
    };
  });
}

async function renderEntry() {
  const { SidebarWalletEntry } = await import('./SidebarWalletEntry');
  render(<SidebarWalletEntry className="synthetic-class">Wallet</SidebarWalletEntry>);
  return screen.getByRole('button', { name: 'Wallet' });
}

describe('SidebarWalletEntry', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    vi.resetModules();
    holdPanelCode();
    await initializeI18n({ force: true, languages: ['en-US'] });
  });

  // Here, not at the end of a test: a failed assertion would skip that line and leave
  // console.error silenced for every later test in the file. Only this spy: restoreAllMocks
  // would also strip the shared setup's mocks, such as indexedDB.open, of their implementations.
  afterEach(() => {
    if (vi.isMockFunction(console.error)) vi.mocked(console.error).mockRestore();
  });

  it("fetches the panel's code only when it is asked for", async () => {
    const entry = await renderEntry();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panelCode.fetches).toBe(0);

    fireEvent.click(entry);
    await waitFor(() => expect(panelCode.fetches).toBe(1), SLOW);
  });

  it('says the panel is loading, then opens it once its code arrives', async () => {
    fireEvent.click(await renderEntry());
    expect(await screen.findByText('Loading…', undefined, SLOW)).toBeVisible();

    panelCode.arrive();

    expect(await screen.findByText('synthetic wallet panel', undefined, SLOW)).toBeVisible();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('leaves the panel closed when the loading notice was dismissed, and opens it on the next click', async () => {
    fireEvent.click(await renderEntry());
    fireEvent.keyDown(await screen.findByRole('dialog', undefined, SLOW), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument(), SLOW);

    panelCode.arrive();
    // `hidden`: the closing notice may still be keeping the rest of the page out of the accessibility tree.
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Wallet', hidden: true })).not.toHaveAttribute('aria-busy'),
      SLOW,
    );
    expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Wallet', hidden: true }));
    expect(await screen.findByText('synthetic wallet panel', undefined, SLOW)).toBeVisible();
  });

  it('hands keyboard focus back to the wallet button when the loading notice is dismissed', async () => {
    const entry = await renderEntry();
    entry.focus();
    fireEvent.click(entry);
    fireEvent.keyDown(await screen.findByRole('dialog', undefined, SLOW), { key: 'Escape' });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Wallet', hidden: true })).toHaveFocus(), SLOW);
  });

  it('does not reload the page when the code fails after the loading notice was dismissed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { reloadAfterModuleLoadFailure } = await import('@/lib/moduleLoadRecovery');
    // The mock outlives resetModules, so a failure in an earlier test would count here too.
    vi.mocked(reloadAfterModuleLoadFailure).mockClear();
    fireEvent.click(await renderEntry());
    fireEvent.keyDown(await screen.findByRole('dialog', undefined, SLOW), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument(), SLOW);

    // The person has moved on to something else by the time the download fails.
    panelCode.fails = true;
    panelCode.arrive();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reloadAfterModuleLoadFailure).not.toHaveBeenCalled();

    // The next click still finds out, and offers the reload itself.
    fireEvent.click(screen.getByRole('button', { name: 'Wallet', hidden: true }));
    expect(await screen.findByText("This didn't load.", undefined, SLOW)).toBeVisible();
  });

  it('tries the panel again on the next click after it crashed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    panelCode.crashes = true;
    fireEvent.click(await renderEntry());
    panelCode.arrive();
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Wallet', hidden: true })).toHaveAttribute('aria-busy', 'false'),
      SLOW,
    );
    expect(screen.queryByText('synthetic wallet panel')).not.toBeInTheDocument();

    panelCode.crashes = false;
    fireEvent.click(screen.getByRole('button', { name: 'Wallet', hidden: true }));
    expect(await screen.findByText('synthetic wallet panel', undefined, SLOW)).toBeVisible();
  });

  it('offers a reload when the code cannot be fetched, and keeps the button', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fireEvent.click(await renderEntry());
    await screen.findByText('Loading…', undefined, SLOW);

    panelCode.fails = true;
    panelCode.arrive();

    expect(await screen.findByText("This didn't load.", undefined, SLOW)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Wallet', hidden: true })).toHaveClass('synthetic-class');
  });
});
