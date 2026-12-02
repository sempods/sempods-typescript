// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { countMarkdownBlocks, MarkdownView } from './markdown-view.js';

afterEach(cleanup);

it('renders paragraphs, headings, lists and emphasis', () => {
  const { container } = render(
    <MarkdownView
      source={
        '# Plan\n\nFirst **bold** and *italic*,\nthen a line.\n\n## Steps\n\n- one\n- two\n\n1. first\n2. second'
      }
    />,
  );
  expect(screen.getByRole('heading', { level: 3, name: 'Plan' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 4, name: 'Steps' })).toBeTruthy();
  expect(container.querySelector('strong')?.textContent).toBe('bold');
  expect(container.querySelector('em')?.textContent).toBe('italic');
  // A typed line break shows as one.
  const paragraph = container.querySelector('p');
  expect(paragraph?.querySelectorAll('br')).toHaveLength(1);
  expect(paragraph?.textContent).toContain(',\nthen');
  expect(container.querySelectorAll('ul > li')).toHaveLength(2);
  expect(container.querySelectorAll('ol > li')).toHaveLength(2);
});

it('strikes text through between two tildes, not one', () => {
  const { container } = render(
    <MarkdownView source={'~~gone~~ and ~one~ and \\~~kept~~'} />,
  );
  expect(
    [...container.querySelectorAll('del')].map((d) => d.textContent),
  ).toEqual(['gone']);
  expect(container.textContent).toBe('gone and ~one~ and ~~kept~~');
});

it('shows spaces at a line start, as the writer keeps them', () => {
  const { container } = render(
    <MarkdownView source={'&#32;&#32;&#32;&#32;test\\\n&#32;&#32;next'} />,
  );
  expect(container.querySelector('p')?.textContent).toBe(
    '\u00a0\u00a0\u00a0\u00a0test\n\u00a0\u00a0next',
  );
});

it('shows spaces at a line start inside emphasis', () => {
  const { container } = render(
    <MarkdownView source={'**First\\\n&#32;&#32;Second**'} />,
  );
  expect(container.querySelector('strong')?.textContent).toBe(
    'First\n\u00a0\u00a0Second',
  );
});

it('shows a link over two lines as one link', () => {
  render(<MarkdownView source={'[First\\\nSecond](https://a.b)'} />);
  expect(screen.getAllByRole('link')).toHaveLength(1);
});

it('shows a link over a formatting boundary as one link', () => {
  render(<MarkdownView source="**Visit** [**our** website](https://a.b)" />);
  const links = screen.getAllByRole('link');
  expect(links.map((link) => link.textContent)).toEqual(['our website']);
});

it('shows a hard line break as one break, as a typed one', () => {
  const { container } = render(
    <MarkdownView
      source={'hard  \nbreak\n\nsoft\nbreak\n\nboth\\\nand\nmore'}
    />,
  );
  const breaks = [...container.querySelectorAll('p')].map(
    (p) => p.querySelectorAll('br').length,
  );
  expect(breaks).toEqual([1, 1, 2]);
  for (const p of container.querySelectorAll('p'))
    expect(getComputedStyle(p).whiteSpace).not.toMatch(/pre/);
});

it('starts headings at the given level and stops at h6', () => {
  render(<MarkdownView source={'# One\n\n###### Six'} headingLevel={2} />);
  expect(screen.getByRole('heading', { level: 2, name: 'One' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 6, name: 'Six' })).toBeTruthy();
});

it('links only web addresses, opening them in a new tab', () => {
  const { container } = render(
    <MarkdownView
      source={
        '[web](https://example.org/a) [plain](http://example.org) [script](javascript:alert(1)) [mail](mailto:a@example.org) [here](/relative)'
      }
    />,
  );
  const links = [...container.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual([
    'https://example.org/a',
    'http://example.org',
  ]);
  for (const a of links) {
    expect(a.target).toBe('_blank');
    expect(a.rel).toBe('noopener noreferrer');
  }
  expect(container.textContent).toContain('script');
  expect(container.textContent).toContain('mail');
  expect(container.textContent).toContain('here');
});

it('links an address in angle brackets as the field writes it', () => {
  const { container } = render(
    <MarkdownView source="[page](<https://example.org/a)b>)" />,
  );
  expect(container.querySelector('a')?.getAttribute('href')).toBe(
    'https://example.org/a)b',
  );
});

it('links labels as the field escapes them', () => {
  const { container } = render(
    <MarkdownView
      source={
        '[💰 price \\[USD](https://example.org/a) [C:\\folder\\\\](https://example.org/b)'
      }
    />,
  );
  expect(
    [...container.querySelectorAll('a')].map((a) => a.textContent),
  ).toEqual(['💰 price [USD', 'C:\\folder\\']);
});

it('shows embedded HTML as text and images only as their description', () => {
  const { container } = render(
    <MarkdownView
      source={
        '<img src="https://tracker.example/pixel.gif">\n\n![A cat](https://example.org/cat.png)\n\n<script>alert(1)</script> <b>no</b>'
      }
    />,
  );
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('script')).toBeNull();
  expect(container.querySelector('b')).toBeNull();
  expect(container.textContent).toContain(
    '<img src="https://tracker.example/pixel.gif">',
  );
  expect(container.textContent).toContain('A cat');
  expect(container.textContent).toContain('<b>no</b>');
  expect(container.innerHTML).not.toContain('cat.png');
});

describe('an excerpt of the first blocks', () => {
  const note =
    'Read [the guide][guide] **first**.\n\n- step [one](https://a.b/1)\n- step two\n\n> Later [quote][guide]\n\n[guide]: https://example.org/guide';

  it('resolves a reference whose definition ends the text', () => {
    const { container } = render(<MarkdownView source={note} maxBlocks={1} />);
    const link = screen.getByRole('link', { name: 'the guide' });
    expect(link.getAttribute('href')).toBe('https://example.org/guide');
    expect(container.querySelector('strong')?.textContent).toBe('first');
    // A cut source would show the reference as its text instead.
    expect(container.textContent).toBe('Read the guide first.');
  });

  it('renders no later block, so none of its links is reachable', () => {
    const { container } = render(<MarkdownView source={note} maxBlocks={1} />);
    const view = container.querySelector('[data-slot=markdown-view]');
    expect(view?.children).toHaveLength(1);
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('counts a whole list and a quote as one block each', () => {
    const { container } = render(<MarkdownView source={note} maxBlocks={2} />);
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelector('blockquote')).toBeNull();
    expect(countMarkdownBlocks(note)).toBe(3);
  });

  it('resolves a definition inside a left-out quote or list', () => {
    render(
      <MarkdownView
        source={
          'Read [guide] and [more].\n\n> [guide]: https://example.org/quote\n\n- item\n\n  [more]: https://example.org/list\n\n[guide]: https://example.org/later'
        }
        maxBlocks={1}
      />,
    );
    // The first definition of a label wins, as in the whole text.
    expect(
      screen.getByRole('link', { name: 'guide' }).getAttribute('href'),
    ).toBe('https://example.org/quote');
    expect(
      screen.getByRole('link', { name: 'more' }).getAttribute('href'),
    ).toBe('https://example.org/list');
    expect(screen.queryByText('item')).toBeNull();
  });

  it('skips a definition at the start', () => {
    const source =
      '[guide]: https://example.org/guide\n\n# Plan\n\nSee [guide].';
    const { container } = render(
      <MarkdownView source={source} maxBlocks={1} />,
    );
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeTruthy();
    expect(container.querySelector('p')).toBeNull();
    expect(countMarkdownBlocks(source)).toBe(2);
  });

  it('shows everything when the text has no more blocks', () => {
    const whole = render(<MarkdownView source={note} />).container.innerHTML;
    cleanup();
    const { container } = render(<MarkdownView source={note} maxBlocks={9} />);
    expect(container.innerHTML).toBe(whole);
  });

  it('shows at least the first block', () => {
    for (const maxBlocks of [0, -3, -Infinity, 1.9]) {
      const { container } = render(
        <MarkdownView source={note} maxBlocks={maxBlocks} />,
      );
      expect(
        container.querySelector('[data-slot=markdown-view]')?.children,
      ).toHaveLength(1);
      cleanup();
    }
  });

  it('parses again for a new limit', () => {
    const { container, rerender } = render(
      <MarkdownView source={note} maxBlocks={1} />,
    );
    expect(container.querySelector('ul')).toBeNull();
    rerender(<MarkdownView source={note} maxBlocks={2} />);
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    rerender(<MarkdownView source={note} />);
    expect(container.querySelector('blockquote')).toBeTruthy();
  });

  it('cuts after embedded HTML, a rule or code as after any block', () => {
    const source = '<b>bold</b>\n\n---\n\n    code\n\nLast';
    const shown = (maxBlocks: number) => {
      const { container } = render(
        <MarkdownView source={source} maxBlocks={maxBlocks} />,
      );
      const result = {
        text: container.textContent,
        rule: container.querySelector('hr') !== null,
        code: container.querySelector('pre') !== null,
      };
      cleanup();
      return result;
    };
    expect(shown(1)).toEqual({ text: '<b>bold</b>', rule: false, code: false });
    expect(shown(2)).toMatchObject({ rule: true, code: false });
    expect(shown(3)).toMatchObject({ rule: true, code: true });
    expect(shown(3).text).not.toContain('Last');
    expect(countMarkdownBlocks(source)).toBe(4);
  });

  it('counts an empty text as no block', () => {
    expect(countMarkdownBlocks('')).toBe(0);
    expect(countMarkdownBlocks('  \n\n')).toBe(0);
    expect(countMarkdownBlocks('One\nline\n\nTwo')).toBe(2);
  });
});
