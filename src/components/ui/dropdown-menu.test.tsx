import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './dropdown-menu';

describe('DropdownMenuContent', () => {
  // jsdom lays nothing out, so this pins the rule and a browser run confirms the result:
  // at 1280x720 the account menu ran 142px off the top of the window before this.
  it('is capped to the room beside its trigger and scrolls past that', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>synthetic item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const menu = screen.getByRole('menu');
    expect(menu).toHaveClass('max-h-[var(--radix-dropdown-menu-content-available-height)]', 'overflow-y-auto');
    expect(menu).not.toHaveClass('overflow-hidden');
  });
});
