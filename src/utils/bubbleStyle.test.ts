import { describe, expect, it } from 'vitest';
import { buildBubblePreview, buildCharacterBubblePreview, resolveBubbleStyle } from './bubbleStyle';

describe('default character bubble colors', () => {
  const classic = resolveBubbleStyle(null);

  it('adapts saved classic, compact and missing character bubbles without changing the preset', () => {
    for (const preview of [
      buildCharacterBubblePreview({ ...classic }, 'dark'),
      buildCharacterBubblePreview(classic, 'dark', true),
      buildCharacterBubblePreview(null, 'dark'),
    ]) {
      expect(preview).toMatchObject({ background: '#24282F', color: '#E9EDF3' });
    }
    expect(buildCharacterBubblePreview(classic, 'light').background).toBe('#ffffff');
  });

  it('preserves explicit styles even when their background is white', () => {
    const custom = { ...classic, id: 'custom-white', isBuiltIn: false };
    for (const style of [custom, resolveBubbleStyle('built-in-gradient-ocean')]) {
      expect(buildCharacterBubblePreview(style, 'dark')).toEqual(buildBubblePreview(style));
    }
  });
});
