import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { CLASSIC_VINERS } from '@/data/classicViners';
import { ClassicVinersRow } from './ClassicVinersRow';

describe('ClassicVinersRow', () => {
  it('mounts only the initial visible slice before interaction, then expands on scroll', () => {
    const { container } = render(
      <MemoryRouter>
        <ClassicVinersRow />
      </MemoryRouter>
    );

    expect(screen.getAllByRole('link')).toHaveLength(10);

    // Every initial avatar yields bandwidth to Video #1 via lazy loading + low fetch priority
    const initialImages = container.querySelectorAll('img');
    expect(initialImages).toHaveLength(10);
    initialImages.forEach((img) => {
      expect(img).toHaveAttribute('loading', 'lazy');
      expect(img).toHaveAttribute('fetchpriority', 'low');
    });

    const scroller = container.querySelector('.overflow-x-auto');
    expect(scroller).not.toBeNull();
    fireEvent.scroll(scroller!);

    expect(screen.getAllByRole('link')).toHaveLength(CLASSIC_VINERS.length);
  });
});
