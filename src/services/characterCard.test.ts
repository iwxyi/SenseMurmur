import { afterEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { buildCharacterCard, parseCharacterCard, readCharacterCards, uniqueCardNames } from './characterCard';
import { embedCharacterCard, readCharacterPng } from './characterCardPng';
import { activeCharacterSheet, getPrimaryVisualReferenceImage } from '../types/character';

const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const cover = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
const url = 'data:image/png;base64,' + base64;
const tavern = { name: '小雪 ❄️', description: '旅人', personality: '温柔', scenario: '雪夜', first_mes: '你好', alternate_greetings: ['晚安'], mes_example: '晚安呀', tags: ['摄影'] };

describe('portable character cards', () => {
  it('round trips the shareable profile and assets with independent IDs and no private state', async () => {
    const character = parseCharacterCard(tavern);
    character.avatar = url;
    character.group = '朋友';
    character.memory.secrets = ['private-secret'];
    character.modelProfileId = 'private-model';
    character.voiceConfig = { enabled: true, voiceSource: 'manual', voiceName: 'voice1' };
    const images = ['one', 'two'].map((id, index) => ({ id, label: id, url, generationPrompt: '写实' + index, createdAt: 10, isPrimary: index === 1 }));
    character.visualIdentity = { sheets: images, activeSheetId: 'two', referenceImages: images, primaryReferenceImageId: 'two', defaults: { usePrimaryAsAvatar: true } };
    const { v3, v2 } = await buildCharacterCard(character);
    expect(JSON.stringify(v3)).not.toMatch(/private-secret|private-model/);
    expect(JSON.stringify(v3)).not.toContain(character.id);
    const bytes = new Uint8Array(await embedCharacterCard(cover, v3, v2).arrayBuffer());
    const parsed = readCharacterPng(bytes);
    expect(parsed.card).toEqual(JSON.parse(JSON.stringify(v3)));
    expect(new Uint8Array(await parsed.cover.arrayBuffer())).toEqual(cover);
    const zip = zipSync({ '雪.png': bytes, '2.png': bytes });
    const cards = await readCharacterCards([new File([zip], 'cards.zip')]);
    expect(uniqueCardNames(cards, [character]).map(c => c.name)).toEqual(['小雪 ❄️ 2', '小雪 ❄️ 3']);
    expect(cards[0].id).not.toBe(cards[1].id);
    expect(cards[0]).toMatchObject({ avatar: url, group: '朋友', voiceConfig: character.voiceConfig });
    expect(activeCharacterSheet(cards[0].visualIdentity)).toMatchObject({ label: 'two', generationPrompt: '写实1', url });
    expect(getPrimaryVisualReferenceImage(cards[0])).toMatchObject({ label: 'two', isPrimary: true, url });
    expect(getPrimaryVisualReferenceImage(cards[0])?.id).not.toBe('two');
    expect(cards[0].visualIdentity?.referenceImages).toHaveLength(2);
  });

  it('reads Tavern v1, v2 and v3 text fields without applying third-party instructions', async () => {
    for (const value of [tavern, ...[2, 3].map(version => ({ spec: 'chara_card_v' + version, data: { ...tavern, system_prompt: 'third-party-control-string' } }))]) {
      const [profile] = await readCharacterCards([new File([JSON.stringify(value)], 'card.json')]);
      expect(profile).toMatchObject({ name: tavern.name, background: '旅人\n\n雪夜', speakingStyle: '温柔\n\n晚安呀', expertise: ['摄影'], speechProfile: { preferredOpeners: ['你好', '晚安'] } });
      expect(JSON.stringify(profile)).not.toContain('third-party-control-string');
    }
  });

  it('reads a chara-only PNG, rejects a damaged chunk and ordinary images', async () => {
    const bytes = new Uint8Array(await embedCharacterCard(cover, {}, tavern).arrayBuffer());
    const offset = cover.length - 12;
    const end = offset + 12 + new DataView(bytes.buffer).getUint32(offset);
    const v1 = new Uint8Array([...bytes.slice(0, end), ...cover.slice(-12)]);
    expect(readCharacterPng(v1).card).toEqual(tavern);
    v1[end - 1] ^= 1;
    expect(() => readCharacterPng(v1)).toThrow('已损坏');
    expect(() => readCharacterPng(cover)).toThrow('原始 PNG');
    expect(() => readCharacterPng(bytes.slice(0, -6))).toThrow('不完整');
  });

  it('retains legacy backup support and rejects external asset references in shared cards', async () => {
    const character = parseCharacterCard(tavern);
    const [copy] = await readCharacterCards([new File([JSON.stringify([character])], 'backup.json')]);
    expect(copy.name).toBe(character.name);
    expect(copy.id).not.toBe(character.id);
    const extra = { version: 1, visual: { images: [{ url: 'https://example.invalid/image' }] } };
    expect(() => parseCharacterCard({ ...tavern, extensions: { sensemurmur: extra } })).toThrow('图片无效');
  });
});

describe('character card image retrieval', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests application-hosted bytes for each type of stored character image', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const profile = parseCharacterCard(tavern);
    profile.avatar = 'uploads/avatars/me.jpg';
    await expect(buildCharacterCard(profile)).rejects.toThrow(/头像.*404/);
    expect(fetch.mock.calls[0][0]).toMatch(/\/uploads\/avatars\/me.jpg\?content=1$/);
    profile.avatar = '🌙';
    const image = { id: 'pic', url: '/uploads/visual-identity/pic.webp?v=3', createdAt: 1 };
    profile.visualIdentity = { sheets: [image] };
    await expect(buildCharacterCard(profile)).rejects.toThrow(/设定图第 1 张.*404/);
    expect(fetch.mock.calls[1][0]).toMatch(/pic.webp\?v=3&content=1$/);
    profile.visualIdentity = { referenceImages: [{ ...image, url }, image] };
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(buildCharacterCard(profile)).rejects.toThrow(/形象图第 2 张.*跨域/);
    expect(fetch.mock.calls[2][0]).toMatch(/pic.webp\?v=3&content=1$/);
  });

  it('keeps external URLs intact and excludes signed URLs from user-facing errors', async () => {
    const src = 'https://example.invalid/uploads/avatars/photo.png?signature=private';
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch ' + src));
    vi.stubGlobal('fetch', fetch);
    await expect(buildCharacterCard({ ...parseCharacterCard(tavern), avatar: src })).rejects.toThrow(/^头像读取失败，[^?]+$/);
    expect(fetch.mock.calls[0][0]).toEqual(src);
  });
});
