import { expect, it, vi } from 'vitest';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import { observeMixedWorld } from '../test/mixedWorld';
import { generateJsonResponse } from './aiClient';
import { generateJsonWithAdapter } from './aiGenerationAdapter';

vi.mock('./aiClient', () => ({ generateJsonResponse: vi.fn() }));
vi.mock('./aiGenerationAdapter', () => ({ generateJsonWithAdapter: vi.fn() }));

it('lets a private decision and a legal inspection proceed while the same people wait in other rooms', async () => {
  vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"choice":"plan","text":"我想试试软铅笔。","discuss":false}');
  vi.mocked(generateJsonResponse).mockResolvedValue('{"seat":4}');
  const result = await observeMixedWorld({ ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' });
  expect(result).toBe('plan');
  expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(generateJsonWithAdapter).mock.calls)).not.toMatch(/局内隐情|查验|狼人|进门/);
});
