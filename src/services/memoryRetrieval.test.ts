import { describe, expect, it } from 'vitest';
import { retrieveRelevantMemories } from './memoryRetrieval';
import type { MemoryItem } from './memoryTypes';

function memory(overrides: Partial<MemoryItem>): MemoryItem {
  return {
    id: overrides.id || 'memory-1',
    scope: overrides.scope || 'relationship',
    layer: overrides.layer || 'long_term',
    kind: overrides.kind || 'resentment',
    ownerId: overrides.ownerId || 'char-a',
    subjectIds: overrides.subjectIds || ['char-b'],
    text: overrides.text || '甲记得乙曾在公开场合让自己下不来台。',
    salience: overrides.salience ?? 0.8,
    confidence: overrides.confidence ?? 0.8,
    recency: overrides.recency ?? 0.2,
    reinforcementCount: overrides.reinforcementCount ?? 2,
    sourceEventIds: overrides.sourceEventIds || ['event-1'],
    sourceTag: overrides.sourceTag || 'memory_distillation',
    origin: overrides.origin || 'distilled',
    distilledFromIds: overrides.distilledFromIds || [],
    distilledAt: overrides.distilledAt || null,
    distillationVersion: overrides.distillationVersion || null,
    createdAt: overrides.createdAt || 1,
    updatedAt: overrides.updatedAt || 1,
    lastActivatedAt: overrides.lastActivatedAt || null,
    archivedAt: overrides.archivedAt || null,
    evidenceText: overrides.evidenceText,
    summary: overrides.summary,
    relatedConversationId: overrides.relatedConversationId,
    semanticTags: overrides.semanticTags,
    associations: overrides.associations,
  };
}

describe('retrieveRelevantMemories', () => {
  it('does not recall archived memories without a cue', () => {
    const result = retrieveRelevantMemories([
      memory({ id: 'archived', archivedAt: 10, text: '甲记得乙曾在雨夜失约。' }),
    ], {
      speakerId: 'char-a',
      targetId: 'char-b',
      conversationId: 'chat-1',
      maxItems: 4,
    });

    expect(result).toHaveLength(0);
  });

  it('recalls archived memories when the current cue matches the old event', () => {
    const result = retrieveRelevantMemories([
      { ...memory({ id: 'retracted', archivedAt: 10, text: '甲记得乙曾在雨夜失约。' }), validity: 'stale' },
      memory({ id: 'archived', archivedAt: 10, text: '甲记得乙曾在雨夜失约。' }),
      memory({ id: 'active', text: '甲最近对乙保持礼貌距离。', recency: 1 }),
    ], {
      speakerId: 'char-a',
      targetId: 'char-b',
      conversationId: 'chat-1',
      maxItems: 4,
      cueText: '今天又下雨了，你还会失约吗',
      includeArchivedRecall: true,
    });

    expect(result.some((item) => item.id === 'retracted')).toBe(false);
    expect(result.some((item) => item.id === 'archived')).toBe(true);
    expect(result.find((item) => item.id === 'archived')?.recallReason).toContain('线索唤醒');
    expect(result.find((item) => item.id === 'archived')?.recallTokens).toContain('失约');
  });

  it('excludes raw runtime evidence from normal retrieval unless explicitly requested', () => {
    const runtimeEvidence = memory({
      id: 'runtime-relationship-delta',
      layer: 'episodic',
      sourceTag: 'relationship_delta',
      origin: 'runtime',
      text: '甲 触发关系变化：甲→乙 信任-3｜88%',
      salience: 1,
      confidence: 1,
      recency: 1,
    });
    const settledMemory = memory({
      id: 'settled',
      text: '甲记得乙曾在公开场合让自己下不来台。',
      salience: 0.7,
      confidence: 0.7,
      recency: 0.7,
    });
    const baseContext = {
      speakerId: 'char-a',
      targetId: 'char-b',
      conversationId: 'chat-1',
      maxItems: 4,
    };

    expect(retrieveRelevantMemories([runtimeEvidence, settledMemory], baseContext).map((item) => item.id)).toEqual(['settled']);
    expect(retrieveRelevantMemories([runtimeEvidence, settledMemory], {
      ...baseContext,
      includeRuntimeEvidence: true,
    }).map((item) => item.id)).toContain('runtime-relationship-delta');
  });

  it('excludes legacy emotional and personality runtime entries from normal retrieval', () => {
    const emotional = memory({
      id: 'emotional-state',
      scope: 'character_self',
      layer: 'working',
      sourceTag: 'emotional_state',
      text: '当前情绪偏高：irritation80',
      salience: 1,
      confidence: 1,
      recency: 1,
    });
    const drift = memory({
      id: 'personality-drift',
      scope: 'character_self',
      layer: 'episodic',
      sourceTag: 'personality_drift',
      text: '性格出现漂移：neuroticism+12',
      salience: 1,
      confidence: 1,
      recency: 1,
    });

    const result = retrieveRelevantMemories([emotional, drift], {
      speakerId: 'char-a',
      targetId: null,
      conversationId: 'chat-1',
      maxItems: 4,
    });

    expect(result).toEqual([]);
  });

  it('uses injected now for lastActivatedAt determinism', () => {
    const result = retrieveRelevantMemories([
      memory({ id: 'active', text: '甲最近对乙保持礼貌距离。', recency: 1 }),
    ], {
      speakerId: 'char-a',
      targetId: 'char-b',
      conversationId: 'chat-1',
      maxItems: 4,
      now: 1777000000000,
    });

    expect(result[0]?.lastActivatedAt).toBe(1777000000000);
  });

  it('uses semantic tags and associations as coarse recall signals', () => {
    const result = retrieveRelevantMemories([
      memory({
        id: 'low-sweet',
        text: '用户不喜欢太甜的东西。',
        subjectIds: ['user'],
        semanticTags: ['低糖偏好'],
        associations: ['奶茶', '饮料', '甜品'],
        archivedAt: 10,
      }),
    ], {
      speakerId: 'char-a',
      targetId: null,
      conversationId: 'chat-1',
      maxItems: 4,
      cueText: '今天想点杯奶茶',
      includeArchivedRecall: true,
    });

    expect(result[0]?.id).toBe('low-sweet');
    expect(result[0]?.recallTokens).toContain('奶茶');
  });
});

it('keeps stable ties, filters sources before ranking and enforces the archive quota', () => {
  const items = ['hidden', 'old1', 'old2', 'a', 'b'].map(id => memory({
    id, archivedAt: id.startsWith('old') ? 1 : null, sourceTag: id === 'hidden' ? 'private' : 'shared',
    salience: id.startsWith('old') || id === 'hidden' ? 1 : 0.2, semanticTags: ['摄影'],
  }));
  const result = retrieveRelevantMemories(items, { speakerId: 'char-a', conversationId: 'chat-1',
    maxItems: 4, allowedSourceTags: ['shared'], cueText: '摄影', includeArchivedRecall: true, maxArchivedItems: 1 });
  expect(result.map(item => item.id)).toEqual(['old1', 'a', 'b']);
  expect(result[0].recallTokens).toEqual(['摄影']);
  expect(items[1].lastActivatedAt).toBeNull();
});

it('表达反馈旧版原文不能当作角色经历跨房间召回', () => {
  const feedback = memory({scope:'character_self',sourceTag:'expression_feedback',text:'回复偏长；反例是“私聊暗号”'});
  expect(retrieveRelevantMemories([feedback], {speakerId:'char-a',conversationId:'other',
    maxItems:4,cueText:'私聊暗号',includeRuntimeEvidence:true})).toEqual([]);
});
