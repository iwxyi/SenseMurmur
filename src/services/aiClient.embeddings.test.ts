import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { generateEmbeddings, listAvailableModels, testConnection } from './aiClient';
import { isEmbeddingModelInfo, getProvidersForType } from '../constants/aiModelCatalog';
import { normalizeAIProfiles, getPreferredAIProfile } from '../types/settings';

const config = { provider: 'custom', baseUrl: 'https://example.test/v1', model: 'text-embedding-3-small', apiKey: 'fixture' };
const vector = { data: [{ index: 0, embedding: [0.1, -0.2, 0.3] }], usage: { prompt_tokens: 2, total_tokens: 2 } };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('embedding profiles', () => {
  it('preserves serialized profiles and keeps their default independent of chat', () => {
    const profiles = normalizeAIProfiles(JSON.parse(JSON.stringify([
      { ...config, type: 'embedding', id: 'vector', name: 'Vector', isDefault: false },
      { ...config, type: 'text', id: 'chat', name: 'Chat', isDefault: true },
    ])));
    expect(getPreferredAIProfile(profiles, 'embedding')).toMatchObject({ id: 'vector', isDefault: true, type: 'embedding', inputCapabilities: undefined });
    expect(getPreferredAIProfile(profiles, 'text')?.id).toBe('chat');
    expect(getProvidersForType('embedding').map((item) => item.key)).toEqual(['openai', 'custom']);
  });

  it.each([
    [{ id: 'text-embedding-3-small' }, true], [{ id: 'bge-m3' }, true], [{ id: 'vendor/e5-large' }, true],
    [{ id: 'opaque', raw: { family: 'embeddings' } }, true], [{ id: 'opaque', raw: { aceModality: 'embedding' } }, true],
    [{ id: 'gpt-4o' }, false], [{ id: 'embedding-looking-chat', raw: { family: 'chat' } }, false],
  ])('filters vectors using metadata first and then model names: %j', (model, expected) => {
    expect(isEmbeddingModelInfo(model)).toBe(expected);
  });
});

describe('embedding requests', () => {
  it('uses the embeddings endpoint and sorts batch vectors by index', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ data: [{ index: 1, embedding: [2, 3] }, { index: 0, embedding: [0, 1] }] }));
    vi.stubGlobal('fetch', fetch);
    expect(await generateEmbeddings(config, ['one', 'two'])).toMatchObject({ embeddings: [[0, 1], [2, 3]] });
    expect(fetch).toHaveBeenCalledWith('https://example.test/v1/embeddings', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer fixture' }) }));
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body).toEqual({ model: config.model, input: ['one', 'two'], encoding_format: 'float' });
    expect(body).not.toHaveProperty('messages');
  });

  it('uses login authentication and an explicit provider for official embeddings', async () => {
    const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValue(Response.json(vector));
    await generateEmbeddings({ ...config, provider: 'official-acedata', baseUrl: '/api/ai', apiKey: '' }, 'test');
    expect(fetch).toHaveBeenCalledWith('/api/ai/v1/embeddings', expect.objectContaining({ body: expect.stringContaining('"provider":"official-acedata"') }));
    expect(fetch.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
  });

  it('tests actual vectors instead of testing a chat endpoint', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(vector));
    vi.stubGlobal('fetch', fetch);
    expect(await testConnection({ ...config, type: 'embedding' })).toEqual({ success: true, embeddingDimensions: 3 });
    expect(fetch.mock.calls[0][0]).toBe('https://example.test/v1/embeddings');
  });

  it('loads only the embeddings family from official model lists', async () => {
    const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValue(Response.json({ items: [{ id: 'embed', family: 'embeddings' }] }));
    expect(await listAvailableModels({ ...config, provider: 'official-acedata', baseUrl: '/api/ai' }, 'embedding')).toHaveLength(1);
    expect(String(fetch.mock.calls[0][0])).toContain('family=embeddings');
  });

  it.each([
    { data: [] }, { data: [{ index: 0, embedding: [] }] }, { data: [{ index: 0, embedding: ['1'] }] },
    { data: [{ index: 2, embedding: [1] }] }, { data: [{ index: 0, embedding: [null] }] },
  ])('rejects invalid vectors rather than reporting a successful connection: %j', async (payload) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)));
    await expect(generateEmbeddings(config, 'test')).rejects.toThrow('向量接口');
  });

  it('does not send empty inputs', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await expect(generateEmbeddings(config, [])).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('surfaces upstream failures instead of returning an empty vector', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { message: 'unavailable' } }, { status: 403 })));
    await expect(generateEmbeddings(config, 'test')).rejects.toThrow();
  });
});
