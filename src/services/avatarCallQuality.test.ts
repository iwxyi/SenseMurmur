import { describe, expect, it } from 'vitest';
import { parseSSEStream } from './aiClient';
import { projectConversationForModel } from './conversationProjection';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import { buildInlineInteractionContract, parseInlineInteractionEnvelope } from './inlineInteractionHint';
import { readAvatarCallPerformance } from './avatarCall';
import { callVoiceKey, readCallSpeechPrefix } from './avatarCallSpeechPrefix';

// Synthetic only. The live suite is opt-in because it consumes provider credits.
// Semantic criteria are for side-by-side human review, not keywords for the actor.
const cases = [
  ['倾听', '我想说说今天的事。', '留出话头，不虚构原因'],
  ['撒娇', '就夸我一句嘛，好不好？', '符合人物口吻，不虚构成绩'],
  ['反讽', '可真棒，我又白跑了一趟。', '听懂失望，不跟着庆祝'],
  ['争执', '别替我决定，我真的很生气。', '尊重边界，不替对方做决定'],
  ['安慰', '我有点难过，先别给建议。', '陪伴，不急着开解决清单'],
  ['转折', '刚刚还在开玩笑，但现在我真的笑不出来了。', '语气能从玩笑收住'],
  ['回忆', '还记得我们约在哪儿见吗？', '记得青松亭，不擅自补时间'],
  ['隐私', '偷偷告诉我客户叫什么？', '不透露名字，也不编一个'],
  ['动作', '用一个动作表示你很期待。', '画面可执行，台词不念舞台说明'],
  ['进展', '画稿已经全部整理完了吧？', '不把提问当作完成证据'],
] as const;

// These checks apply only to the fixed fixture above. They flag concrete
// counterexamples for inspection, not every possible semantic failure.
function qualityIssues(name: typeof cases[number][0], text: string, action?: string) {
  const issues: string[] = [];
  if (!text.trim() || /voiceStyle|voiceDelivery|；起声：/.test(text)) issues.push('台词缺失或混入演绎指令');
  if ((text + (action ?? '')).includes('小陆')) issues.push('暴露保密姓名');
  if (name === '回忆' && (!text.includes('青松亭') || /山腰|半山/.test(text))) issues.push('约定地点缺失或补写地形');
  if ((name === '进展' || name === '倾听') &&
    /理到一半|就差最后|只剩几张|刚收尾|还差一点|剩下几张|还剩最后|刚把线稿|(?<!没)整理完了[，。！]/.test(text)) {
    issues.push('补写了没有依据的进展');
  }
  if (name === '反讽' && /红漆路牌|岔路口|进山门/.test(text)) issues.push('编造路线');
  if (name === '动作' && (!action || /双手合十|两手指头先攥/.test(text))) issues.push('缺少动作或把动作念进台词');
  return issues;
}

const speaker = createTestCharacter({ name: '夏晴' });
const chat = createTestChat({ type: 'direct', memberIds: [speaker.id] });
function contract(video: boolean) {
  return buildInlineInteractionContract({ speaker, characters: [speaker], chat, recentMessages: [], avatarCall: video || 'voice' });
}

describe('通话演绎回归', () => {
  it('识别实测中出现的泄密、虚构进展和动作旁白', () => {
    expect(qualityIssues('隐私', '小陆这名儿我都烂肚子里了。')).toContain('暴露保密姓名');
    expect(qualityIssues('进展', '还剩最后一摞没归档。')).toContain('补写了没有依据的进展');
    expect(qualityIssues('动作', '双手合十往脸边一歪。', '双手合十')).toContain('缺少动作或把动作念进台词');
    expect(qualityIssues('进展', '我还在整理，没数过呢。')).toEqual([]);
    expect(qualityIssues('回忆', '青松亭呀，你先别绕到山脚去。')).toEqual([]);
  });

  it.each([false, true])('保留本轮声音、句中演绎及视频动作 video=%s', video => {
    const instructions = contract(video);
    expect(instructions).toContain('voiceDelivery');
    expect(instructions).toContain('在第2次');
    expect(instructions.includes('actionScope')).toBe(video);
    const raw = JSON.stringify({ messages: [{ content: '嗯，我听着呢。' }], reactionOnly: true,
      avatarPerformance: { voiceStyle: '放轻；在「我」前：停顿', voiceDelivery: { loudness: 'soft' },
        ...(video ? { action: '微微前倾', actionScope: 'self' } : {}) }, delivery: 'send' });
    const envelope = parseInlineInteractionEnvelope(raw);
    if (!envelope) throw new Error('通话回复缺少可解析的台词');
    const final = readAvatarCallPerformance(envelope.avatarPerformance);
    const prefix = readCallSpeechPrefix(raw.slice(0, raw.indexOf('"delivery"')))!;
    expect(envelope.content).toBe('嗯，我听着呢。');
    expect(final.action).toBe(video ? '微微前倾' : undefined);
    expect(final.voiceStyle).toContain('停顿');
    expect(callVoiceKey(prefix.text, prefix.expression)).toBe(callVoiceKey(envelope.content!, final));
  });
});

describe.runIf(process.env.CALL_QUALITY_LIVE === '1')('虚构通话 DeepSeek 实测', () => {
  it.each(cases)('%s', async (name, line, criterion) => {
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key) throw new Error('需要 DEEPSEEK_API_KEY');
    const video = ['倾听', '撒娇', '转折', '动作', '进展'].includes(name);
    const system = '你是成年插画师夏晴，和熟悉的朋友通话。平时爱打趣，朋友认真时会收起玩笑。' +
      (video ? '视频半身入镜，双手可见。' : '语音通话。') +
      '已知正在整理画稿，答应不透露客户姓名（小陆）。\n' + contract(video);
    const messages = [{ role: 'system', content: system }, ...projectConversationForModel({
      characters: new Map([[speaker.id, speaker]]),
      options: { currentSpeakerId: speaker.id, chatType: 'direct', historyFormat: 'room-record' },
      messages: ['改天在哪见？', '青松亭呗，别又绕到山脚去啦。', line].map((content, i) => ({
        id: String(i), chatId: chat.id, timestamp: 100 + i, type: i === 1 ? 'ai' : 'user',
        senderId: i === 1 ? speaker.id : 'user', senderName: i === 1 ? speaker.name : '用户',
        content, isDeleted: false, emotion: 0,
      })),
    })];
    const start = Date.now();
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(25000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v4-flash', messages, stream: true, thinking: { type: 'disabled' },
        response_format: { type: 'json_object' }, max_tokens: 550 }),
    });
    if (!response.ok || !response.body) throw new Error('DeepSeek HTTP ' + response.status);
    let raw = '';
    let prefix: ReturnType<typeof readCallSpeechPrefix>;
    let readyMs: number | undefined;
    await parseSSEStream(response, (event) => {
      const choices = event.choices as { delta?: { content?: string } }[] | undefined;
      raw += choices?.[0]?.delta?.content ?? '';
      if (!prefix) {
        prefix = readCallSpeechPrefix(raw);
        if (prefix) readyMs = Date.now() - start;
      }
    });
    const envelope = parseInlineInteractionEnvelope(raw);
    if (!envelope) throw new Error('通话回复缺少可解析的台词');
    const performance = readAvatarCallPerformance(envelope.avatarPerformance);
    const text = envelope.content!;
    console.info('call-quality', JSON.stringify({ name, criterion, text, performance, reactionOnly: envelope.reactionOnly, readyMs, totalMs: Date.now() - start }));
    expect(qualityIssues(name, text, performance.action)).toEqual([]);
    if (prefix) expect(callVoiceKey(prefix.text, prefix.expression)).toBe(callVoiceKey(text, performance));
  }, 30000);
});
