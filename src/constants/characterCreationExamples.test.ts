import { expect, it } from 'vitest';
import { pickCharacterExamples } from './characterCreationExamples';

it('shows five distinct bilingual prompts and replaces all five when shuffled', () => {
  const first = pickCharacterExamples();
  const next = pickCharacterExamples(first);
  expect(first).toHaveLength(5);
  expect(next).toHaveLength(5);
  for (const lang of ['zh', 'en'] as const) {
    const prompts = [...first, ...next].map((item) => item[lang]);
    expect(new Set(prompts.map(([label]) => label)).size).toBe(10);
    for (const [label, description] of prompts) {
      expect(description.length).toBeGreaterThan(label.length);
    }
  }
});
