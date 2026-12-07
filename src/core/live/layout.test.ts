import { describe, expect, it } from 'vitest';
import { playerHtml, readLayout } from './playerHtml';

describe('the remembered layout', () => {
  it('keeps only known fields of the right type', () => {
    expect(readLayout({ summaryH: 120, captionH: null, captionMin: true, x: '</script>' })).toEqual({ summaryH: 120, captionMin: true });
    expect(readLayout(undefined)).toEqual({});
    expect(readLayout({ summaryH: '</script>', captionH: Infinity, captionMin: 'yes' })).toEqual({});
  });

  it('is handed to the page', () => {
    expect(playerHtml('n', 'c', { captionH: 200 })).toContain('var LAYOUT = {"captionH":200};');
  });
});
