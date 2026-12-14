import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HootLogo } from '../HootLogo';

describe('HootLogo', () => {
  it('is hidden from assistive tech when no title is given', () => {
    const html = renderToStaticMarkup(createElement(HootLogo));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
    expect(html).toContain('stroke="currentColor"');
  });

  it('exposes an accessible name when titled', () => {
    const html = renderToStaticMarkup(createElement(HootLogo, { title: 'HuliHoot', size: 32 }));
    expect(html).toContain('role="img"');
    expect(html).toContain('<title>HuliHoot</title>');
    expect(html).toContain('width="32"');
  });
});
