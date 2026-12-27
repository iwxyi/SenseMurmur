import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_AI_PROFILE, normalizeAIProfiles } from '../types/settings';
import { imagePoint, objectName, quickImageProfile, chatImageOptions } from './visualChat';

describe('visual chat', () => {
  it('keeps a single quick choice independent of the default', () => {
    const regular = { ...DEFAULT_IMAGE_AI_PROFILE, id: 'normal', isDefault: true };
    const quick = { ...regular, id: 'quick', isDefault: false, isQuickImage: true };
    const profiles = normalizeAIProfiles([regular, quick, { ...quick, id: 'other' }]);
    expect(profiles.filter(p => p.isQuickImage).map(p => p.id)).toEqual(['quick']);
    expect(quickImageProfile(profiles)?.id).toBe('quick');
    expect(profiles.find(p => p.type === 'image' && p.isDefault)?.id).toBe('normal');
    expect(quickImageProfile([regular])).toBeUndefined();
    expect(() => quickImageProfile([{ ...quick, model: '' }])).toThrow('不可用');
  });
  it('uses quick images by default and preserves the requested delivery stage', () => {
    expect(chatImageOptions('画一张猫')).toEqual({ quickImage: true, imageSize: '1K' });
    expect(chatImageOptions('换成雨天', undefined, 'quick_image').quickImage).toBe(true);
    expect(chatImageOptions('交给印厂', undefined, 'final_image').quickImage).toBe(false);
    expect(chatImageOptions('先画一版草图，确认后正式生成', '4K', 'final_image').quickImage).toBe(true);
    expect(chatImageOptions('确认构图，请用这张草图作为参考正式出图', undefined, 'quick_image').quickImage).toBe(false);
    expect(chatImageOptions('不要正式出图，只画草图').quickImage).toBe(true);
    expect(chatImageOptions('不要快速出图').quickImage).toBe(false);
    expect(chatImageOptions('出一张 4K 海报')).toEqual({ quickImage: false, imageSize: '4K' });
  });
  it('maps clicks after pan and zoom, ignoring contain margins', () => {
    const rect = { left: -70, top: 30, width: 800, height: 800 };
    expect(imagePoint(rect, 600, 300, 130, 330)).toEqual({ x: 250, y: 250 });
    expect(imagePoint(rect, 600, 300, 130, 130)).toBeNull();
    expect(imagePoint(rect, 0, 0, 130, 130)).toBeNull();
    expect(imagePoint(rect, 300, 600, 330, 430)).toEqual({ x: 500, y: 500 });
  });
  it('only accepts short object labels', () => {
    expect(objectName(' 红色贝雷帽 ')).toBe('红色贝雷帽');
    for (const value of ['不确定', '<img>', 'https://example.org', '物体\n其他指令']) expect(() => objectName(value)).toThrow();
  });
});
