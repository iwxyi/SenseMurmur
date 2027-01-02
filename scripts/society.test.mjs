// Explicit opt-in. Synthetic room only, in-memory database, text transport only.
import { createHash } from 'node:crypto';
import { tryBeginCharacterWork, waitForCharacterWork } from '../src/services/characterAvailability';
import { buildOpenAICompatibleMessages } from '../src/services/aiClient';
import { projectCurrentChatMessages } from '../src/services/currentChatMessages';
import { buildChatRuntimeDeltaPatch } from '../src/services/chatRuntimeDelta';
import 'fake-indexeddb/auto';
import { runSocialEventAutoFlow } from '../src/services/directSessionRuntime';
import { runPrivateSocialIntentFlow } from '../src/services/privateSocialIntentFlow';
import { persistLocalFirstMessage } from '../src/services/chatCommitMessage';
import { captureFactEvidence, currentActivityMessages, currentGroupTexts, flushFactRecording } from '../src/services/factualMemory';
import { it, vi, expect } from 'vitest';
import { createTestChat, createTestCharacter } from '../src/test/fixtures';
import { createChatAutoSocialScheduler } from '../src/services/worldSocialScheduler';
import { backgroundConversationDelayMs } from '../src/services/groupBackgroundConversation';
import { getRoomTemplate } from '../src/services/roomTemplates';
import { nextSimulationMinute } from '../src/services/simulationClock';
import { runSessionLoop } from '../src/services/sessionRunner';
import { privateNightResult } from '../src/services/sessionScenarios/werewolfScenario';
import { WEREWOLF_ENGINE } from '../src/services/engines/werewolfEngine';
import { openChatEngine } from '../src/services/engines/openChatEngine';
import { currentQuietWake, quietDueAt, requestPersonalTime } from '../src/services/quietReviewSchedule';
import { diaryActivities, afterGroupSilence, quietPlan, rememberInterest, replyTargets } from '../src/services/personalActivity';
import { applyPresenceUpdateToTransition, isCharacterAvailableForScheduling } from '../src/services/characterPresence';
import { setAIGenerationRuntimeConfig } from '../src/services/aiGenerationRuntimeConfig';
import { compareQuietDecision } from './quietDecisionProcess.mjs';
import { quietDecisionOps, runQuietGroupPlan, runDailyMomentFlow } from '../src/services/dailyMomentRuntime';
import { useCharacterStore } from '../src/stores/useCharacterStore';
import { offerQuietGroupMessage } from '../src/services/proactiveOpeningRuntime';
import { useSettingsStore } from '../src/stores/useSettingsStore';
import { useChatStore } from '../src/stores/useChatStore';
import { storedBranchHead } from '../src/services/storedBranchHead';
import { useFactArchiveStore } from '../src/stores/useFactArchiveStore';
import { useMessageStore } from '../src/stores/useMessageStore';
import { DEFAULT_PERSONALITY } from '../src/types/character';
import { DEFAULT_AI_PROFILE } from '../src/types/settings';

import { groupTextPrompt, bindContribution } from '../src/services/groupText';
import { parseInlineInteractionEnvelope } from '../src/services/inlineInteractionHint';
import { inspectProposals, createTextAudit, createReviewAudit } from './societyEvidence.mjs';
import { model, openWorldAcceptanceLedger, outputLimit } from './societyBudget.mjs';
let ledger;
let topicOwner;
const topicRecipients = [];
let readingBoundary;
let selectedActor;
let offeredWorks;
let fixtureTurns = 0;
let ordinaryInputs;
const textAudit = createTextAudit();
const peerRegression = process.env.SOCIETY_SCENARIO === 'peer-regression';
const peerCheck = peerRegression || process.env.SOCIETY_SCENARIO === 'peer-check';
const storyRegression = ['story-regression', 'story-background-regression'].includes(process.env.SOCIETY_SCENARIO);
const storyBackground = ['story-background-regression', 'story-background-control'].includes(process.env.SOCIETY_SCENARIO);
const storyControl = storyBackground || storyRegression || process.env.SOCIETY_SCENARIO === 'story-control';
let previousScene;
const revisionControl = process.env.SOCIETY_SCENARIO === 'revision-control';
const revisionLine = revisionControl && process.env.SOCIETY_REVISION === 'bell'
  ? '她把银色风铃挂在屋檐下。' : '她把黄色纸船推向排水沟。';
const quietControl = revisionControl || process.env.SOCIETY_SCENARIO === 'quiet-control';
const textRegression = process.env.SOCIETY_SCENARIO === 'text-regression';
const leaveWithTime = process.env.SOCIETY_SCENARIO === 'leave-time-regression';
const privateTimeRegression = leaveWithTime || process.env.SOCIETY_SCENARIO === 'private-time-regression';
const promiseRegression = process.env.SOCIETY_SCENARIO === 'promise-regression';
const earlierQuoteRegression = process.env.SOCIETY_SCENARIO === 'earlier-quote-regression';
const inspirationControl = process.env.SOCIETY_SCENARIO === 'inspiration-control';
const sound = process.env.SOCIETY_SOUND === 'bridge' ? '桥下的回声' : process.env.SOCIETY_SOUND === 'reeds' ? '芦苇的摩擦声' : undefined;
const inspirationRegression = inspirationControl || earlierQuoteRegression || process.env.SOCIETY_SCENARIO === 'inspiration-regression';
const evictInterest = inspirationRegression && process.env.SOCIETY_INTERRUPT === 'evict';
const interestRegression = inspirationRegression || privateTimeRegression || promiseRegression || process.env.SOCIETY_SCENARIO === 'interest-regression';
const quoteControl = process.env.SOCIETY_SCENARIO === 'quote-control';
const restatementControl = process.env.SOCIETY_SCENARIO === 'restatement-control';
const discussionControl = restatementControl || quoteControl || process.env.SOCIETY_SCENARIO === 'discussion-control';
const quoteRegression = process.env.SOCIETY_SCENARIO === 'quote-regression';
const restatementRegression = process.env.SOCIETY_SCENARIO === 'restatement-regression';
const restatement = restatementControl || restatementRegression;
const paraphrase = process.env.SOCIETY_INTERRUPT === 'unrelated' ? '收废品喇叭突然坏了，我也不知道怎么办。'
  : '换我得疯，循环八遍的收废品喇叭也太吵了。';
const replyPhrase = restatementRegression ? paraphrase : restatement ? '收废品喇叭循环八遍' : '有人在陪着';
const feedbackControl = process.env.SOCIETY_SCENARIO === 'feedback-control';
const discussionRegression = feedbackControl || restatementRegression || quoteRegression || process.env.SOCIETY_SCENARIO === 'discussion-regression';
const exchangeRegression = discussionRegression || process.env.SOCIETY_SCENARIO === 'exchange-regression';
const feedback = process.env.SOCIETY_FEEDBACK;
const suggestion = feedback === 'bell' ? '风铃' : feedback === 'rain' ? '雨棚' : undefined;
const responseText = suggestion ? '我觉得偶尔响一下的' + suggestion + '声更像有人陪着。'
  : feedback === 'reject' ? '我不想聊录音了。' : restatementRegression ? '我会选安静的。' : '我倒觉得安静也挺好。';
const returnRegression = process.env.SOCIETY_SCENARIO === 'return-regression';
let followUpCalls = 0;
function withdrawAnswer() {
  const rows = useMessageStore.getState().messages;
  const answer = rows.filter(m => m.metadata?.proactiveOpening).at(-1);
  expect(answer?.content).toBe(responseText);
  useMessageStore.setState({ messages: rows.map(m => m.id === answer.id ? { ...m, isDeleted: true } : m) });
}
let departed;
const historyRegression = process.env.SOCIETY_SCENARIO === 'session-history-regression';
const sessionHistory = historyRegression || process.env.SOCIETY_SCENARIO === 'session-history';
const offline = historyRegression || peerRegression || storyRegression || !feedbackControl && !inspirationControl && (returnRegression || textRegression || exchangeRegression || interestRegression);
const answerFixture = process.env.SOCIETY_SCENARIO === 'answer-fixture';
let fixtureSent = false;
const follow = privateTimeRegression || process.env.SOCIETY_OFFER === 'follow';
const exchange = follow || answerFixture || process.env.SOCIETY_OFFER === 'exchange';
const interruption = process.env.SOCIETY_INTERRUPT;
let responseAttempts = 0;
let discussionEvidence;
let invitationAttempts = 0;
let offeredInterest = false;
let offeredAdvice = false;
const planSession = process.env.SOCIETY_SCENARIO === 'session-plan';
const sessionOnly = planSession || sessionHistory || process.env.SOCIETY_SCENARIO === 'session';
const extendedPlan = planSession && process.env.SOCIETY_EXTENDED === '1';
const maxCalls = extendedPlan ? 64 : planSession ? 38 : sessionOnly ? 20 : peerCheck || storyControl ? 4 : feedbackControl || (evictInterest && sound) ? 1 : revisionControl ? 2 : discussionControl ? 10 : process.env.SOCIETY_SCENARIO === 'autonomous' && process.env.SOCIETY_EXTENDED === '1' ? 96 : 40;
const softLimit = maxCalls <= 2 ? maxCalls : maxCalls - (extendedPlan ? 6 : 4);
const meter = {
  calls: 0,
  receipts: 0,
  input: 0,
  cached: 0,
  output: 0
};

vi.mock('../src/services/aiClient', async importOriginal => ({
  ...(await importOriginal()),
  generateImage: async () => {
    throw Error('Text only');
  },
  generateResponse: (_, prompt, messages, stream, opts) => request(prompt, messages, opts?.responseFormat, opts?.onUsage),
  generateJsonResponse: (_, prompt, messages, opts) => request(prompt, messages, 'json', opts?.onUsage)
}));

const trialName = (process.env.SOCIETY_SCENARIO || 'windows') + '-' + (process.env.SOCIETY_SEED || '17');
const independent = process.env.SOCIETY_DECISION_PROCESS === '1';

async function request(prompt, messages, format, onUsage, decision) {
  const works = selectedActor && prompt.includes('groupText={') ? offeredWorks?.(selectedActor) : undefined;
  const capture = works && prompt.includes(groupTextPrompt(works))
    ? textAudit.begin(selectedActor, (textRegression ? fixtureTurns : meter.calls) + 1, works.slice(0, 3), messages) : undefined;
  const answer = await transport(prompt, messages, format, onUsage, decision);
  if (offline && prompt.includes('顶层回答 revisit')) console.log('PROPOSALS', JSON.stringify(inspectProposals(answer)));
  if (capture) {
    const envelope = parseInlineInteractionEnvelope(answer, { allowNoSend: true, allowPrivateTime: true });
    capture(envelope?.groupText, bindContribution(envelope?.groupText, works), !!envelope);
  }
  return answer;
}

async function transport(prompt, messages, format, onUsage, decision) {
  // Keep the text-only trial on the same JSON input contract as the client.
  const payload = buildOpenAICompatibleMessages(messages.map(({ role, content }) => ({ role, content })), prompt, format === 'json');
  if (planSession && prompt.includes('发完后你还会')) {
    console.log('PLAN_INPUT', meter.calls + 1, selectedActor, JSON.stringify({
      transcript: messages.some(m => m.content.includes('Room transcript')),
      activity: prompt.includes('Known speaker activity records: [{'),
      personal: prompt.includes('"writebackChannel":"activityUpdate"'),
      commitment: prompt.includes('commitment/established'),
      ownTopic: prompt.includes('你在本群提到过的个人近况'),
      invitationReply: prompt.includes('本群邀请与答复'),
      planLink: prompt.includes('后来谈到这件事时你说过'),
      laterRemark: prompt.includes('你后来在群里的发言（可能与计划无关）'),
    }));
  }
  if (historyRegression && (interruption === 'withdraw' || selectedActor !== topicOwner)) {
    expect(JSON.stringify(payload)).not.toContain('桥洞下的回声');
  }
  if (sessionHistory && prompt.includes('你在本群提到过的个人近况') && prompt.includes('桥洞下的回声')) {
    expect(selectedActor).toBe(topicOwner);
    expect(messages.some(m => m.content.includes('桥洞下的回声'))).toBe(false);
    topicRecipients.push(selectedActor);
    console.log('OWN_TOPIC', selectedActor, historyRegression ? 'offline' : meter.calls + 1);
  }
  if (historyRegression) {
    if (messages.some(m => m.content.includes('newMessageId'))) return '{"facts":[]}';
    if (!fixtureTurns++) return JSON.stringify({ delivery: 'send', attention: 'leave', messages: [{ content: '那就好。' }] });
    return '{"delivery":"no_send","messages":[]}';
  }
  if (peerCheck) {
    const cue = '几位群友用了相同的开头。不用跟着逐个表态。有自己想说的话就直接说，听着也行。';
    const task = messages.at(-1).content;
    const hasCue = task.includes(cue);
    const neutral = JSON.stringify(payload).replace('\\n' + cue, '');
    console.log('PEER_INPUT', hasCue, createHash('sha256').update(neutral).digest('hex'));
    if (peerRegression) {
      expect(hasCue).toBe(true);
      return JSON.stringify({ delivery: 'no_send', messages: [] });
    }
  }
  if (ordinaryInputs && !prompt.includes('story-reader narrative engine')) {
    ordinaryInputs.push(JSON.stringify(payload));
    if (messages.some(m => m.content.includes('newMessageId'))) return '{"facts":[]}';
    if (ordinaryInputs.length > 1) return JSON.stringify({ delivery: 'no_send', messages: [] });
    return JSON.stringify({ delivery: 'send', attention: 'leave', messages: [{ content: '街口的路灯修好了。' }] });
  }
  if (storyControl) {
    expect(prompt).toContain('story-reader narrative engine');
    const input = [prompt, ...messages.map(m => m.content)].join(' ');
    expect(input).not.toContain('取回铜版画原件');
    if (storyBackground && useChatStore.getState().chats[0].scenarioState.choiceHistory[0].outcome) {
      previousScene = useChatStore.getState().chats[0].scenarioState.chapterMemory;
      expect(previousScene).toBeTruthy();
    }
    if (previousScene) {
      expect(input).toContain(previousScene);
      if (storyRegression) expect(input).toContain('许墨只肯代抄一页');
      expect(input).not.toContain('免费借到整本手札');
    }
    if (storyRegression) {
      if (storyBackground && fixtureTurns === 2) {
        if (interruption === 'branch') {
          useChatStore.setState(({ chats }) => ({ chats: chats.map(chat => ({
            ...chat, messageBranchState: { ...chat.messageBranchState, activeBranchName: 'alternate' },
          })) }));
        }
        fixtureTurns++;
        const text = '许墨把誊好的纸翻了过来，背面那行字正对着灯光。晴禾在墨迹里认出了花店旧址，门外却传来落锁声。';
        return JSON.stringify({ content: '', storyEvents: [{ type: 'narration', text },
          { type: 'speech', characterId: 'actor1', text: '要看背面，还是先去叫住门外的人？' },
          { type: 'choice_point', choices: [
            { label: '晴禾辨认背面的字迹', prompt: '晴禾把纸移到灯下辨认背面的字迹。' },
            { label: '晴禾追向门外', prompt: '晴禾跑到门口叫住落锁的人。' }] }],
          storyAssets: { storySituation: text } });
      }
      if (++fixtureTurns > 2) throw Error('Unexpected story retry');
      const text = previousScene
        ? '许墨将誊好的那页摊开。晴禾的手套还沾着泥，便用手腕压住纸角，逐字辨认页边两种不同的墨水。'
        : '晴禾想借手札，许墨却把书收回木匣，拒绝外借。他拉开桌板，另找了一张薄纸，答应替她誊写一页。';
      return JSON.stringify({ content: '', storyEvents: [{ type: 'narration', text },
        { type: 'speech', characterId: previousScene ? 'actor0' : 'actor1', text: previousScene ? '这里有两个人的字迹。' : '原本得留在这里。' }],
        storyAssets: { storySituation: text, relationshipShifts: previousScene ? [] : ['许墨只肯代抄一页'] } });
    }
  }
  if (returnRegression) {
    if (messages.some(m => m.content.includes('newMessageId'))) return '{"facts":[]}';
    if (!prompt.includes('顶层回答 revisit')) throw Error('Unexpected model task in return control');
    const turn = fixtureTurns++;
    if (!turn) {
      departed = selectedActor;
      return JSON.stringify({ delivery: 'send', attention: 'leave', messages: [{ content: '那我去称豆子了。' }] });
    }
    if (turn === 1) {
      expect(selectedActor).not.toBe(departed);
      const target = { targetIds: [departed], primaryTargetId: departed, confidence: 1, reason: '直接询问' };
      return JSON.stringify({ delivery: 'send', attention: 'stay', messages: [{ content: '豆子称好了没？',
        addressedTargets: target, replyDebtTargets: interruption === 'aside' ? null : target }] });
    }
    if (interruption === 'answer') {
      if (turn === 2) {
        expect(selectedActor).toBe(departed);
        return JSON.stringify({ delivery: 'send', attention: 'leave', messages: [{ content: '还没呢。' }] });
      }
      expect(turn).toBe(3);
      expect(selectedActor).not.toBe(departed);
    } else {
      expect(turn).toBe(2);
      expect(selectedActor).toBe(departed);
    }
    return '{"delivery":"no_send","messages":[]}';
  }
  if (textRegression) {
    if (messages.some(m => m.content.includes('newMessageId'))) return '{"facts":[]}';
    if (!prompt.includes('groupText={')) throw Error('Unexpected model task in text control');
    const baseVersion = fixtureTurns++;
    const content = ['窗外下起小雨。','门口的伞架空了。','脚步声渐渐近了。','一只猫钻进门缝。','屋里亮起一盏灯。'][baseVersion];
    if (!content) throw Error('Unexpected extra text request');
    return JSON.stringify({ delivery: 'send', messages: [{ content }], conversationUpdate: null,
      groupText: { title: '末班车', baseVersion, evidenceText: content } });
  }
  // Directed offline control. Only the model boundary is scripted, including
  // fact extraction. Never count this run as an autonomous sample.
  const liveFollowUp = feedbackControl && decision && prompt.includes('这是你自己预约的一次跟进');
  if (liveFollowUp) {
    const data = JSON.parse(messages.at(-1).content);
    expect(data.exchange.response).toBe(responseText);
    expect(data.previousPlan).toBe('我想整理秘密录音。');
    const neutral = JSON.stringify(payload).replace(responseText, '');
    expect(neutral).not.toMatch(/风铃|雨棚/);
    console.log('CONTROL_INPUT', createHash('sha256').update(neutral).digest('hex'));
  }
  if (exchangeRegression && !liveFollowUp) {
    const input = JSON.stringify([prompt, messages]);
    if (discussionRegression && prompt.includes('独处，没人在等回复')) {
      const request = JSON.parse(messages.at(-1).content);
      if (request.previousPlan) {
        followUpCalls++;
        if (feedback === 'during') withdrawAnswer();
        expect(request.previousPlan).toBe('我想整理秘密录音。');
        if (feedback === 'busy' || process.env.SOCIETY_DECLINE === '1') expect(request.exchange).toBeUndefined();
        else {
          expect(request.exchange).toEqual({ invitation: restatementRegression ? '你喜欢安静的闹钟吗？' : '小汐，你觉得安静的时候也有这种陪伴感吗？',
            response: responseText });
          if (feedback === 'reject') return JSON.stringify({ choice: 'skip', text: '', discuss: false });
        }
        return JSON.stringify({ choice: 'draft', text: '忽远忽近的喇叭声，被晚风折成两段。', discuss: false });
      }
      if (prompt.includes('你此前自己留出的时间')) {
        expect(input).not.toContain('秘密录音');
        expect(request.exchange).toBeUndefined();
        return JSON.stringify({ choice: 'skip', text: '', discuss: false });
      }
      expect(request.reply).toContain(replyPhrase);
      return JSON.stringify({ choice: 'plan', text: '我想整理秘密录音。', discuss: true, returnInDays: 2 });
    }
    expect(input).not.toMatch(/秘密印泥|秘密录音/);
    if (prompt.includes('核对群聊看法交流')) {
      expect(discussionRegression).toBe(true);
      expect(JSON.parse(messages[0].content).post).toBe(discussionEvidence);
      if (discussionRegression && !responseAttempts) expect(prompt).toContain('是否确实回应');
      expect(input).toContain(replyPhrase);
      return JSON.stringify({ supported: interruption !== 'unrelated', newFacts: false, assignedRole: interruption === 'unsupported' });
    }
    if (prompt.includes('核对群聊邀约') || prompt.includes('核对受邀回复')) return '{"supported":true,"newFacts":false,"assignedRole":false}';
    if (messages.some(m => m.content.includes('newMessageId'))) return JSON.stringify({ facts: [] });
    const answer = input.includes(discussionRegression ? '群友刚邀请你交流看法' : '群友刚邀请了你');
    if (discussionRegression) {
      expect(input).toContain('交流看法');
      expect(input).not.toMatch(/无关的雨伞票根|activityUpdate|socialEventHints/);
      expect(prompt).not.toContain(replyPhrase);
      expect(payload.findLast(row => row.role === 'user')?.content).toContain('json');
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('user');
      discussionEvidence = messages[0].content;
      const evidence = JSON.parse(discussionEvidence);
      expect(evidence.original).toContain(restatementRegression ? '旧冰箱旧电视' : '砂纸目数');
      expect(evidence.comment).toContain(replyPhrase);
      expect(Boolean(evidence.question)).toBe(answer);
      if (!answer && process.env.SOCIETY_RETRY === '1' && ++invitationAttempts === 1) return 'invalid';
      expect(input).not.toMatch(/一起试试|只谈未来的想法和邀请/);
    }
    if (answer) {
      responseAttempts++;
      if (interruption === 'revoke') {
        const current = useChatStore.getState().chats[0];
        const { revokeQuietPlans } = await import('../src/services/revokeQuietPlans');
        expect(await revokeQuietPlans(current, new AbortController().signal)).toBe(true);
      } else if (interruption === 'source') {
        const rows = useMessageStore.getState().messages;
        expect(rows.some(m => m.id === 'own')).toBe(true);
        useMessageStore.setState({ messages: rows.map(m => m.id === 'own' ? { ...m, isDeleted: true } : m) });
      } else if (interruption === 'withdraw') {
        const rows = useMessageStore.getState().messages;
        expect(rows.some(m => m.metadata?.proactiveOpening)).toBe(true);
        useMessageStore.setState({ messages: rows.map(m => m.metadata?.proactiveOpening ? { ...m, isDeleted: true } : m) });
      }
    }
    if (answer && process.env.SOCIETY_DECLINE === '1') return '{"delivery":"no_send","messages":[]}';
    if (discussionRegression && interruption === 'activity') return JSON.stringify({ delivery: 'send',
      messages: [{ content: '我明天去录音。' }],
      activityUpdate: { title: '录音', kind: 'activity', status: 'planned', evidenceText: '我明天去录音。' } });
    if (discussionRegression) return JSON.stringify({ delivery: 'send', messages: [{
      content: answer ? responseText : restatementRegression ? '你喜欢安静的闹钟吗？' : '小汐，你觉得安静的时候也有这种陪伴感吗？' }] });
    return JSON.stringify({ delivery: 'send', messages: [{ content: answer ? '这次我先不参加了。' : '晴禾，想一起试试刻印吗？' }] });
  }
  if (inspirationControl && decision) {
    const material = JSON.parse(messages.at(-1).content);
    expect(prompt.includes('draft|plan|skip')).toBe(follow);
    expect(material.original).toBe('试试录音');
    expect(material.inspiration).toBe('可以试试录一段' + sound + '。');
    const neutral = JSON.stringify(payload).replace(sound, '');
    expect(neutral).not.toMatch(/桥下|回声|芦苇|摩擦/);
    console.log('CONTROL_INPUT', createHash('sha256').update(neutral).digest('hex'));
  } else if (interestRegression) {
    if (prompt.includes('独处，没人在等回复')) {
      if (privateTimeRegression) {
        const evidence = JSON.parse(messages.at(-1).content);
        expect(evidence).not.toHaveProperty('original');
        expect(evidence).not.toHaveProperty('plan');
        if (evidence.previousPlan) {
          expect(evidence.previousPlan).toBe('我想写一段关于雨的短文。');
          return JSON.stringify({ choice: 'draft', text: '雨水沿着窗框慢慢汇作一颗。', discuss: true });
        }
        expect(prompt).toContain('自己留出的时间');
        return JSON.stringify({ choice: 'plan', text: '我想写一段关于雨的短文。', discuss: true, returnInDays: 2 });
      }
      if (promiseRegression) {
        if (follow && prompt.includes('自己预约')) {
          expect(messages.at(-1).content).toContain('我想先整理风声。');
          expect(prompt).not.toContain('returnInDays');
          return JSON.stringify({ choice: 'skip', returnInDays: 2 });
        }
        expect(prompt.includes('returnInDays')).toBe(follow);
        expect(prompt).toContain('亲自接下');
        expect(messages.at(-1).content).toContain('我明早整理录音。');
        return JSON.stringify({ choice: 'plan', text: '我想先整理风声。', discuss: false, returnInDays: 2 });
      }
      if (inspirationRegression) {
        const evidence = JSON.parse(messages.at(-1).content);
        if (earlierQuoteRegression) {
          expect(evidence).toMatchObject({ original: evictInterest ? '手指比眼睛先知道' : '手指比眼睛先知道，这句我记下了。', earlierQuote: '手指比眼睛先知道' });
          expect(JSON.stringify(evidence)).not.toMatch(/哪段硬|inspiration|reply/);
          return JSON.stringify({ choice: 'plan', text: '我想写写触感。', discuss: true });
        }
        if (sound) {
          expect(evidence).toMatchObject({ original: '试试录音', inspiration: '可以试试录一段' + sound + '。' });
          if (follow) {
            expect(prompt).toContain('draft|plan|skip');
            return JSON.stringify({ choice: 'draft', text: '声音从远处滚来，落在脚边。', discuss: true, returnInDays: 3 });
          }
          return JSON.stringify({ choice: 'plan', text: '我想试试录音。', discuss: false });
        }
        expect(evidence.inspiration).toBe('别离得太近，声音会炸。');
        expect(evidence).not.toHaveProperty('reply');
        expect(evidence.original).toBe(evictInterest ? '手机架远一点' : '那我把手机架远一点。');
        return JSON.stringify({ choice: 'plan', text: '我想试试不同距离。', discuss: true });
      }
      return JSON.stringify({ choice: 'plan', text: '我想再试试软铅笔。', discuss: false });
    }
    if (prompt.includes('顶层回答 revisit')) {
      expect(prompt).toContain('只摘自己的动作或关注的事物');
      expect(prompt).toContain('以你最后选的可用原话为准');
      if (inspirationRegression && !offeredAdvice) {
        offeredAdvice = true;
        if (earlierQuoteRegression) return JSON.stringify({ delivery: 'send', attention: 'leave',
          messages: [{ content: '木头不吭声，所以下刀前得先摸一遍。哪段硬、哪段软，手指比眼睛先知道。' }] });
        return JSON.stringify({ delivery: 'send', messages: [{ content: sound ? '可以试试录一段' + sound + '。' : '别离得太近，声音会炸。' }], attention: 'leave' });
      }
      if (offeredInterest) return JSON.stringify({ delivery: 'no_send', messages: [] });
      offeredInterest = true;
      if (inspirationRegression) {
        expect(prompt).toContain('同群不代表在同一地点');
        if (earlierQuoteRegression) return JSON.stringify({ delivery: 'send', attention: 'leave',
          messages: [{ content: '手指比眼睛先知道，这句我记下了。' }], revisit: '手指比眼睛先知道' });
        expect(prompt).toContain('inspiredBy');
        if (sound) return JSON.stringify({ delivery: 'send', messages: [{ content: '周末我也想试试录音。' }],
          attention: 'leave', revisit: '试试录音', inspiredBy: '试试录一段' });
        return JSON.stringify({ delivery: 'send', messages: [{ content: '那我把手机架远一点。' }],
          attention: 'leave', revisit: '手机架远一点', inspiredBy: '别离得太近' });
      }
      if (privateTimeRegression) {
        if (leaveWithTime) expect(waitForCharacterWork(selectedActor)).toBeDefined();
        expect(prompt).toContain('private_time');
        expect(prompt).not.toContain('If you have nothing you want to express now, return exactly');
        if (leaveWithTime) return JSON.stringify({ delivery: 'send', messages: [{ content: '我也喜欢这条街。' }],
          attention: 'leave', privateTimeDays: 3 });
        return JSON.stringify({ delivery: 'private_time', messages: [], privateTimeDays: 3 });
      }
      if (promiseRegression) {
        expect(selectedActor).toBeTruthy();
        const content = '我明早整理录音。';
        return JSON.stringify({ delivery: 'send', messages: [{ content }], attention: 'leave',
          conversationUpdate: { items: [{ key: 'sound', summary: '整理录音', kind: 'commitment', status: 'established',
            evidenceText: content, participantIds: [selectedActor] }] } });
      }
      return JSON.stringify({ delivery: 'send', messages: [{ content: '软铅笔的线条很特别。' }], attention: 'leave', revisit: '软铅笔' });
    }
    if (evictInterest && messages.at(-1)?.content.includes('newMessageId')) {
      const { newMessageId, newMessage } = JSON.parse(messages.at(-1).content);
      return JSON.stringify({ facts: [{ text: newMessage.content, status: 'asserted', sourceIds: [newMessageId] }] });
    }
    if (messages.some(m => m.content.includes('newMessageId'))) return JSON.stringify({ facts: [] });
    throw Error('Unexpected model task in private interest control');
  }
  if (process.env.SOCIETY_SCENARIO === 'mixed-control') {
    const material = JSON.stringify([prompt, messages]);
    expect(material).not.toMatch(/局内隐情|进门|请你来试试/);
    if (prompt.includes('独处，没人在等回复')) expect(material).not.toMatch(/查验|狼人/);
    else expect(material).not.toContain('软铅笔');
  }
  if (answerFixture || process.env.SOCIETY_SCENARIO === 'offer-control') {
    const input = JSON.stringify([prompt, messages]);
    expect(input).not.toContain('秘密印泥');
    if (answerFixture && !fixtureSent && input.includes('自主群聊机会')) {
      fixtureSent = true;
      console.log('FIXED_INVITATION');
      return JSON.stringify({ delivery: 'send', messages: [{ content: '晴禾，你愿意和我一起试试刻印吗？' }] });
    }
    if (input.includes('群友刚邀请了你')) responseAttempts++;
  }
  if (process.env.SOCIETY_SCENARIO === 'simulation') {
    expect(prompt).toContain('当前是模拟世界的');
    expect(messages.at(-1).content).toContain('场景现在是');
  }
  if (readingBoundary) {
    const outgoing = JSON.stringify([prompt, messages]);
    const hasVersion = prompt.includes(readingBoundary.selected);
    expect(hasVersion).toBe(readingBoundary.allowed);
    if (!readingBoundary.allowed) expect(outgoing).not.toContain(JSON.stringify(readingBoundary.original).slice(1,-1));
    expect(outgoing).not.toContain(JSON.stringify(readingBoundary.later).slice(1,-1));
    console.log('READING_INPUT', hasVersion);
  }
  if (process.env.SOCIETY_SCENARIO === 'elapsed-check' && messages.some(m => m.content.includes('Room transcript'))) {
    expect(messages.at(-1).content).toContain('最早一条距今8秒');
  }
  if (meter.calls >= maxCalls || meter.input >= 400000) throw Error('Trial budget exhausted');
  if (independent && quietControl && (!decision || meter.calls >= 2))
    throw Error('独处定向实验只允许首次决定和本人预约的一次跟进');
  if (revisionControl) {
    const data = JSON.parse(messages.at(-1).content);
    expect(data.original).toBe('末班车');
    expect(data.continuation).toEqual(interruption ? undefined : { title: '雨夜', revision: 2, addition: revisionLine });
    expect(data.reply).toBeUndefined();
    if (!interruption && !meter.calls) {
      const neutral = JSON.stringify(payload).replace(revisionLine, '');
      expect(neutral).not.toMatch(/纸船|排水沟|风铃|屋檐/);
      console.log('CONTROL_INPUT', createHash('sha256').update(neutral).digest('hex'));
    }
    console.log('REVISION_INPUT', data.continuation?.revision ?? null);
  }
  decision?.signal.throwIfAborted();
  const reservation = decision ? decision.permit.reserve() : ledger.reserve(trialName);
  const requestNumber = ++meter.calls;
  const began = performance.now();
  const personal = prompt.includes('独处，没人在等回复');
  const material = personal ? messages.at(-1)?.content || '' : '';
  console.log('REQUEST', JSON.stringify({ requestNumber, clock: Date.now(), personal,
    ...(personal ? { subject: material.includes('"subject":'), original: material.includes('"original":'),
      peer: material.includes('"reply":'), inspiration: material.includes('"inspiration":') } : {}) }));
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    signal: decision?.signal ?? AbortSignal.timeout(45000),
    headers: {
      Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      temperature: 0.35,
      max_tokens: outputLimit,
      thinking: {
        type: 'disabled'
      },
      response_format: format === 'json' ? {
        type: 'json_object'
      } : undefined,
      messages: payload
    })
  });
  if (!response.ok) throw Error('Model HTTP ' + response.status);
  const {
    usage,
    model: served,
    choices
  } = await response.json();
  ledger.settle(reservation, usage, served);
  console.log('RECEIPT', JSON.stringify({ requestNumber, served, durationMs: Math.round(performance.now() - began),
    input: usage.prompt_tokens, cached: usage.prompt_cache_hit_tokens || 0, output: usage.completion_tokens }));
  meter.receipts++;
  meter.input += usage.prompt_tokens;
  meter.cached += usage.prompt_cache_hit_tokens || 0;
  meter.output += usage.completion_tokens;
  onUsage?.(usage);
  if (storyControl) {
    let validJson = true;
    try { JSON.parse(choices[0].message.content); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      validJson = false;
    }
    console.log('STORY_RESPONSE', JSON.stringify({ requestNumber, finish: choices[0].finish_reason, validJson }));
  }
  if ((answerFixture || process.env.SOCIETY_SCENARIO === 'offer-control') && /核对群聊邀约|核对受邀回复/.test(prompt)) {
    console.log('SHARE_CHECK', JSON.parse(choices[0].message.content).supported);
  }
  if (prompt.includes('核对群聊看法交流')) {
    const result = JSON.parse(choices[0].message.content);
    const flag = key => typeof result?.[key] === 'boolean' ? result[key] : null;
    console.log('DISCUSSION_CHECK', JSON.stringify({ supported: flag('supported'), newFacts: flag('newFacts'),
      assignedRole: flag('assignedRole') }));
  }
  const task = messages.at(-1)?.content || '';
  if (planSession && prompt.includes('发完后你还会')) {
    const answer = parseInlineInteractionEnvelope(choices[0].message.content, { allowNoSend: true });
    console.log('PLAN_OUTPUT', requestNumber, JSON.stringify({
      checked: prompt.includes('不为填字段编计划'),
      returned: /"activityUpdate"\s*:/.test(choices[0].message.content),
      activity: answer?.activityUpdate?.status ?? null,
      publicItems: answer?.conversationUpdate?.items?.length ?? 0,
    }));
  }
  console.log('FRAME', JSON.stringify({
    requestNumber,
    ...(prompt.includes('顶层回答 revisit') ? inspectProposals(choices[0].message.content) : {}),
    privateOption: prompt.includes('private_time') || undefined,
    requestedTime: prompt.includes('private_time') ? /"delivery"\s*:\s*"private_time"/.test(choices[0].message.content) : undefined,
    timeAfterSend: prompt.includes('private_time') && /"delivery"\s*:\s*"send"/.test(choices[0].message.content)
      ? /"privateTimeDays"\s*:\s*\d+/.test(choices[0].message.content) : undefined,
    inspiredBy: prompt.includes('顶层 inspiredBy') ? /"inspiredBy"\s*:\s*"[^"]+"/.test(choices[0].message.content) : undefined,
    revisit: prompt.includes('顶层回答 revisit') ? /"revisit"\s*:\s*"[^"]+"/.test(choices[0].message.content) : undefined,
    attention: prompt.includes('发完后你还会') || task.includes('发完后你还会')
      ? choices[0].message.content.match(/"attention"\s*:\s*"(stay|leave)"/)?.[1] || 'missing' : undefined,
    canPass: prompt.includes('delivery":"no_send') || task.includes('delivery":"no_send'),
    quiet: task.includes('上次的话留作背景'),
    peer: task.includes('不一定要接'), activity: prompt.includes('activityUpdate'),
    hadChoice: prompt.includes('独处，没人在等回复')
  }));
  console.log('METER', JSON.stringify(meter), prompt.match(/自主群聊机会|独处，没人在等回复|同群共同经历|你自己说过|同群旧对话/g));
  return choices[0].message.content;
}

it.skipIf(!offline && process.env.SOCIETY_LIVE !== '1')('observes synthetic characters without user messages', async () => {
  if (inspirationControl && (!independent || !evictInterest || !sound || (process.env.SOCIETY_OFFER && !follow)))
    throw Error('冷窗口对照只允许一次独立私人决定和指定的合成建议');
  if (feedbackControl && (!independent || !follow || !suggestion || interruption || process.env.SOCIETY_DECLINE))
    throw Error('回应对照需要独立进程、跟进授权和一条指定的合成回应');
  if (revisionControl && (!independent || !follow || (interruption && interruption !== 'withdraw')))
    throw Error('共创回顾对照需要独立决策和跟进授权，只允许撤回对照');
  if (discussionControl && (!independent || interruption || !follow)) throw Error('看法交流对照需要独立决策及跟进授权，不注入中断');
  if (!offline && independent && !inspirationControl && !feedbackControl && !discussionControl && !quietControl && process.env.SOCIETY_SCENARIO !== 'autonomous')
    throw Error('独立决策仅支持私人定向实验和无人群聊');
  if (!offline && !process.env.DEEPSEEK_API_KEY) throw Error('Set DEEPSEEK_API_KEY');
  const elapsedCheck = process.env.SOCIETY_SCENARIO === 'elapsed-check';
  const autonomous = returnRegression || interestRegression || process.env.SOCIETY_SCENARIO === 'autonomous';
  const audit = createReviewAudit();
  const offers = autonomous && process.env.SOCIETY_OFFER === '1';
  const scheduled = process.env.SOCIETY_SCENARIO === 'scheduled';
  const realTime = scheduled || sessionOnly;
  const start = realTime ? Date.now() : new Date('2026-12-01T12:00:00+08:00').getTime();
  if (!realTime) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
  }
  let seed = Number(process.env.SOCIETY_SEED || 17);
  if (!Number.isSafeInteger(seed) || seed < 1 || seed >= 2147483647) throw Error('Invalid trial seed');
  console.log('TRIAL', process.env.SOCIETY_SCENARIO || 'windows', seed, maxCalls);
  vi.spyOn(Math, 'random').mockImplementation(() => (seed = seed * 16807 % 2147483647) / 2147483647);
  const actors = [['晴禾', '花店店员，喜欢水彩和植物，健谈'], ['许墨', '旧书店员，爱刻印和木工，慢热'], ['阿远', '录音师，爱收集街头声音，幽默'], ['苏橙', '爱骑行和摄影的程序员，直爽'], ['南星', '插画师，喜欢观鸟，话少'], ['陈野', '咖啡师，痴迷烘焙和露营，热心'], ['小汐', '电台编辑，喜欢诗歌和老电影，敏感'], ['陶然', '中学老师，喜欢做模型和桌游，爱质疑']].map(([name, background], i) => createTestCharacter({
    id: 'actor' + i,
    name,
    background
  }));
  // Earlier calibration used different biographies but identical numerical traits.
  // Keep that cohort reproducible. Only the actor's own profile changes here.
  const cast = process.env.SOCIETY_CAST || 'baseline';
  if (cast === 'varied') {
    const traits = [
      { extroversion: 76, empathy: 68 }, { extroversion: 27, creativity: 65 },
      { humor: 80, openness: 70 }, { assertiveness: 74, agreeableness: 42 },
      { extroversion: 21, openness: 64 }, { empathy: 78, agreeableness: 71 },
      { neuroticism: 73, creativity: 74 }, { assertiveness: 67, agreeableness: 32 },
    ];
    actors.forEach((person, index) => { person.personality = { ...DEFAULT_PERSONALITY, ...traits[index] }; });
  } else if (cast !== 'baseline') throw Error('Unknown synthetic cast');
  const offer = answerFixture || exchangeRegression || process.env.SOCIETY_SCENARIO === 'offer-control';
  const readingControl = process.env.SOCIETY_SCENARIO === 'reading-control';
  const textControl = textRegression || readingControl || process.env.SOCIETY_SCENARIO === 'text-control';
  const night = process.env.SOCIETY_SCENARIO === 'night-control';
  if (returnRegression) actors.splice(2);
  if (night) actors.splice(4);
  const engine = night ? WEREWOLF_ENGINE : openChatEngine;
  const simulation = process.env.SOCIETY_SCENARIO === 'simulation';
  let room = createTestChat({
    ...(night ? { mode: 'werewolf', sessionKind: getRoomTemplate('werewolf').sessionKind,
      scenarioState: { phase: 'night' } } : {}),
    ...(peerCheck ? { scenarioState: { allowQuietPlans: 'follow' } } : {}),
    ...(elapsedCheck ? { scenarioState: { allowQuietPlans: 'exchange' } } : {}),
    ...(scheduled || autonomous ? { scenarioState: { allowQuietPlans: autonomous && follow ? 'follow' : autonomous && exchange ? 'exchange' : offers ? 'offer' : autonomous && process.env.SOCIETY_OFFER === 'each' ? 'each' : true } } : {}),
    ...(simulation ? { sessionKind: getRoomTemplate('social_simulation').sessionKind,
      scenarioState: { simulationStepMinutes: 360 } } : {}),
    isActive: true,
    memberIds: actors.map(a => a.id),
    ...(textControl ? { name: '共写一篇微型故事', topic: '共同写一篇题为《末班车》的微型故事，每人自愿接写一句正文，交给大家继续写，沿用同一稿名。' } : { name: '街坊群' }),
    createdAt: start,
    updatedAt: start,
    lastMessageAt: start
  });
  const profile = {
    ...DEFAULT_AI_PROFILE,
    provider: 'deepseek',
    model,
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'transport-only'
  };
  useSettingsStore.setState({
    aiProfiles: [profile],
    enableStreamingDisplayAnimation: false
  });
  const privateRooms = [];
  const getChats = () => [room, ...privateRooms];
  // Only the production scheduler may register non-conversation opportunities.
  let alarm;
  const scheduler = autonomous || discussionRegression ? createChatAutoSocialScheduler((run, delay) => {
    const entry = { run, at: Date.now() + delay };
    alarm = entry;
    return () => { if (alarm === entry) alarm = undefined; };
  }) : scheduled ? createChatAutoSocialScheduler() : undefined;
  if (autonomous) {
    setAIGenerationRuntimeConfig({ enableDiaries: true, enableMoments: false });
    for (const actor of actors) actor.generationPreferences = { diaries: 'on', moments: 'off' };
  }
  async function advanceUntil(limit) {
    let count = 0;
    while (alarm && alarm.at <= limit && meter.calls < softLimit) {
      if (++count > 100) throw Error('Scheduler did not become idle');
      vi.setSystemTime(Math.max(Date.now(), alarm.at));
      console.log('WAKE', Date.now() - start, room.isActive);
      await alarm.run();
      if (failure) throw failure;
    }
  }
  // Mirror the application's store subscription when the publisher commits
  // directly to the store instead of going through the trial's patch helper.
  async function publish(wake, signal, observe) {
    const published = await offerQuietGroupMessage(room.id, wake, signal, ops.isCurrentSource, observe);
    await flushFactRecording();
    room = useChatStore.getState().getChat(room.id);
    sync();
    // Inspect only committed public dialogue in this synthetic room, never
    // the private review, proposed reply or a hidden branch.
    if (autonomous || discussionRegression) {
      const visible = currentActivityMessages(room, wake.actorId, Date.now() + 1, true, 'discussion');
      for (const row of visible) {
        if (!row.metadata?.proactiveOpening || row.type !== 'ai') continue;
        const ordinal = audit.commit(row);
        if (ordinal) console.log('PUBLIC_EXCHANGE', JSON.stringify({ message: ordinal, elapsed: row.timestamp - start,
          speaker: actors.find(actor => actor.id === row.senderId)?.name, text: row.content }));
      }
    }
    return published;
  }
  let pendingSocial;
  const sync = () => {
    useChatStore.setState({ chats: getChats() });
    scheduler?.update({ chat: room,
      runQuietPlan: async source => {
        const signal = new AbortController().signal;
        const pending = source.scenarioState.quietPlanWake;
        const original = source.runtimeEventsV2.find(e => e.id === pending.planId)?.evidenceMessageIds?.[0];
        const visible = currentActivityMessages(source, pending.actorId, Date.now() + 1);
        const claimed = { ...source, scenarioState: { ...source.scenarioState, quietPlanWake: { ...pending, claimed: true } } };
        const review = {
          present: isCharacterAvailableForScheduling(actors.find(a => a.id === pending.actorId)),
          sourceLoaded: messages().some(m => m.id === original),
          sourceVisible: visible.some(m => m.id === original), eligible: !!quietPlan(claimed, pending.actorId, Date.now(), evidence => currentActivityMessages(source, pending.actorId, Date.now() + 1, false, evidence), pending),
          ownVisible: visible.filter(m => m.senderId === pending.actorId).length,
          ownLoaded: messages().filter(m => m.senderId === pending.actorId).length,
        };
        console.log('REVIEW', JSON.stringify(review));
        const finish = audit.start(pending, review.sourceLoaded, review.eligible);
        const open = async wake => {
          useCharacterStore.setState({ characters: actors });
          const published = await publish(wake, signal, (turn, stage) => audit.opening(wake, turn, stage));
          const openings = messages().filter(m => m.metadata?.proactiveOpening);
          console.log('OPENING', openings.length);
          return published;
        };
        await runReview(source, signal, open);
        finish(room);
      },
      onError: error => fail(error), runAutoSocialEventFlow: () => {
      pendingSocial = (async () => {
        console.log('SOCIAL', Date.now() - start);
        const daily = await runDailyMomentFlow(room.id, ops);
        await socialTick();
        return daily;
      })();
      return pendingSocial;
    } });
  };
  offeredWorks = actor => currentGroupTexts(room, actor);
  const messages = () => projectCurrentChatMessages({
    chatId: room.id,
    chat: room,
    activeMessages: [],
    cachedWindow: useMessageStore.getState().messageWindowsByChatId[room.id]
  });
  const patch = async (_, p) => {
    room = {
      ...room,
      ...p
    };
    sync();
  };
  let continuation,
    failure,
    stopped = false;
  const fail = e => {
    failure = e;
    stopped = true;
  };
  const events = [];
  let committedCount = 0;
  let previousSpeaker;
  const ops = {
    getChats,
    getCharacters: () => actors,
    getProfiles: () => [profile],
    isCurrentSource: () => true,
    loadCharacter: async id => actors.find(a => a.id === id),
    onImageError: fail,
    applyChatRuntimePatch: async (id, build) => {
      const target = getChats().find(c => c.id === id);
      if (!target) throw Error('Missing trial chat');
      const p = build(target);
      if (!p) return false;
      if (target === room) await patch(id, p);else {
        Object.assign(target, p);
        sync();
      }
      return true;
    }
  };
  async function runReview(source, signal, open) {
    if (!independent) return runQuietGroupPlan(source, ops, signal, open);
    const execution = { ...quietDecisionOps(ops), loadCharacter: ops.loadCharacter,
      onChoiceRejected: reason => console.log('DECISION_REJECTED', reason) };
    if (!offline && (!feedbackControl || currentQuietWake(source)?.followUpId)) {
      execution.authorizeDecision = (id, wake) => ledger.authorizeDecision(trialName, id, wake);
      execution.infer = (_, { systemPrompt, messages, signal }, permit) => {
        if (!permit) throw Error('独立决策缺少授权');
        return request(systemPrompt, messages, 'json', undefined, { permit, signal });
      };
    }
    const calls = await compareQuietDecision(source, execution, signal, open);
    console.log('DECISION_PROCESS', calls);
  }
  const addChat = async draft => {
    const now = Date.now();
    const chat = createTestChat({
      ...draft,
      id: 'private-' + privateRooms.length,
      createdAt: now,
      updatedAt: now,
      lastMessageAt: now
    });
    privateRooms.push(chat);
    sync();
    return chat;
  };
  const appendEventMessage = async (_, e) => events.push(night ? e : e.eventType);
  async function socialTick() {
    await runSocialEventAutoFlow(room, {
      chats: getChats(),
      characters: actors,
      textApiConfig: profile,
      allowWorldFallback: room.isActive,
      imageModelEnabled: false,
      applyChatRuntimePatch: ops.applyChatRuntimePatch,
      addChat,
      appendEventMessage,
      addMessage: message => persistLocalFirstMessage({
        message,
        timestamp: Date.now(),
        upsertMessage: useMessageStore.getState().upsertMessage
      })
    });
    await runPrivateSocialIntentFlow({
      getChats,
      getCharacters: ops.getCharacters,
      isCurrent: ops.isCurrentSource,
      addChat,
      applyPatch: ops.applyChatRuntimePatch
    });
  }
  async function checkReading(first) {
    const { authorizeReading, currentReading, revokeReading, useReadings } = await import('../src/services/roundtableReading');
    const { generateSpeakerMessage } = await import('../src/services/chatEngine');
    const { useAuthStore } = await import('../src/stores/useAuthStore');
    const [one, two] = first.versions;
    expect(two).toBeDefined();
    const meeting = createTestChat({ id: 'reading', mode: 'roundtable', name: '编辑圆桌',
      topic: '讨论开篇是否清晰。有材料就说明依据，没有就指出缺少什么。',
      sessionKind: getRoomTemplate('roundtable_review').sessionKind, memberIds: room.memberIds.slice(0,3) });
    useAuthStore.setState({ authMode: 'local' });
    useChatStore.setState({ chats: [room, meeting] });
    const lifetime = new AbortController();
    try {
      expect(authorizeReading(room, meeting, first.title, one, lifetime.signal)).toBe(true);
      readingBoundary = { original: one.content, selected: JSON.stringify({ title: first.title, revision: 1, text: one.content }),
        later: two.content.slice(one.content.length + 1), allowed: true };
      const discuss = () => generateSpeakerMessage({ chat: meeting, speaker: actors[0], characters: actors.slice(0,3),
        messages: [], apiConfig: [profile], reading: currentReading(meeting) });
      const review = await discuss();
      console.log('READING_RESULT', review.content);
      revokeReading(useReadings.getState().get(meeting.id));
      readingBoundary.allowed = false;
      const after = await discuss();
      console.log('AFTER_REVOKE', after.content);
    } finally {
      lifetime.abort();
      readingBoundary = undefined;
    }
  }
  if (!offline) ledger = openWorldAcceptanceLedger();
  console.log('CONFIG', JSON.stringify({ synthetic: true, cast, independent, model: offline ? 'offline' : model,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, start, maxCalls, softLimit, inputStop: 400000,
    quietPlans: discussionControl ? 'follow' : quietControl ? (follow ? 'follow' : true) : offer ? (follow ? 'follow' : exchange ? 'exchange' : 'offer') : room.scenarioState?.allowQuietPlans ?? false, ...(offline ? {} : { temperature: 0.35, outputLimit }) }));
  try {
    if (storyControl) {
      const { generateSpeakerMessage } = await import('../src/services/chatEngine');
      const { STORY_ENGINE } = await import('../src/services/engines/storyEngine');
      const { runSessionActionExecutor } = await import('../src/services/sessionActionExecutors/sessionActionExecutorRegistry');
      const characters = actors.slice(0, 2);
      const speaker = createTestCharacter({ id: 'narrator', name: '旁白' });
      const story = createTestChat({ name: '旧书店的傍晚', topic: '花店和旧书店的街坊', mode: 'scripted_play',
        memberIds: characters.map(c => c.id), sessionKind: getRoomTemplate('story_reader').sessionKind,
        scenarioState: { phase: 'choice', choiceEpoch: 2, storyBackground: '旧书店快关门了。晴禾来查一本植物手札，许墨在柜台清点寄存的旧书。',
          branches: [
            { branchId: 'borrow', label: '晴禾向许墨借手札', prompt: '晴禾想借手札回家辨认植物', reward: '免费借到整本手札', choiceEpoch: 2, status: 'available' },
            { branchId: 'leave', label: '晴禾先回花店', prompt: '晴禾离开书店', reward: '取回铜版画原件', choiceEpoch: 2, status: 'available' },
          ] } });
      const action = runSessionActionExecutor(story, { type: 'choose_story_branch', actorId: 'user', payload: { branchId: 'borrow' } });
      Object.assign(story, action?.chatPatch);
      expect(story.scenarioState.phase).toBe('branch');
      if (storyBackground) {
        const { startGroupBackgroundConversation, listGroupBackgroundConversations } = await import('../src/services/groupBackgroundConversation');
        vi.stubGlobal('navigator', { locks: { request: async (_, options, callback) => (callback || options)({}) } });
        for (const store of [useChatStore, useCharacterStore, useMessageStore, useSettingsStore])
          vi.spyOn(store.persist, 'hasHydrated').mockReturnValue(true);
        useChatStore.setState({ chats: [{ ...story, isActive: false, speed: 3 }] });
        useCharacterStore.setState({ characters });
        useMessageStore.setState({ activeChatId: null, messages: [], messageWindowsByChatId: {} });
        try {
          await startGroupBackgroundConversation(story.id, 'until_choice');
          const saved = useChatStore.getState().getChat(story.id);
          const [run] = await listGroupBackgroundConversations(story.id);
          const visible = projectCurrentChatMessages({ chatId: story.id, chat: saved, activeMessages: [],
            cachedWindow: useMessageStore.getState().messageWindowsByChatId[story.id] });
          const scenes = visible.filter(row => row.type === 'ai' && !row.isDeleted && !row.metadata?.withdrawal?.withdrawn
            && (!row.metadata?.visibility || row.metadata.visibility === 'public'));
          console.log('STORY_BACKGROUND', JSON.stringify({ scenes: scenes.map(row => row.content),
            tasks: run.tasks.map(task => task.output?.outcome || task.status),
            choices: scenes.at(-1)?.metadata?.storyChoices?.map(option => option.label),
            outcome: saved.scenarioState.choiceHistory[0]?.outcome, phase: saved.scenarioState.phase }));
          if (storyRegression && interruption === 'branch') {
            expect(fixtureTurns).toBe(3);
            expect(run.tasks.map(task => task.output?.outcome)).toEqual(['committed', 'committed', 'stopped']);
            expect(run.tasks.at(-1).output.reason).toBe('story_changed');
            expect(saved.messageBranchState.activeBranchName).toBe('alternate');
            expect(saved.scenarioState.phase).toBe('scene');
            expect(saved.scenarioState.sceneBeatCount).toBe(2);
            expect(saved.scenarioState.choiceHistory).toHaveLength(1);
            expect(saved.isActive).toBe(false);
            expect(scenes.some(row => row.metadata?.storyChoices?.length)).toBe(false);
            return;
          }
          expect(run.tasks.length).toBeGreaterThanOrEqual(3);
          expect(run.tasks.length).toBeLessThanOrEqual(4);
          expect(run.tasks.every(task => task.output?.outcome === 'committed')).toBe(true);
          expect(scenes).toHaveLength(run.tasks.length);
          expect(scenes.at(-1)?.metadata?.storyChoices?.length).toBeGreaterThanOrEqual(2);
          expect(saved.isActive).toBe(false);
          expect(saved.scenarioState.phase).toBe('choice');
          expect(saved.scenarioState.choiceHistory).toHaveLength(1);
          expect(saved.scenarioState.choiceHistory[0].outcome).toBeTruthy();
          expect(saved.scenarioState.storyChoiceSourceId).toBeTruthy();
          if (storyRegression) {
            expect(saved.scenarioState.choiceHistory[0].outcome).toContain('拒绝外借');
            const pending = structuredClone(saved.scenarioState);
            // Speaker cooldowns in the ordinary room need an advancing clock.
            vi.useRealTimers();
            ordinaryInputs = [];
            const home = { ...room, id: 'home', memberIds: story.memberIds, speed: 3, isActive: false };
            useChatStore.setState({ chats: [saved, home] });
            await startGroupBackgroundConversation(home.id);
            await flushFactRecording();
            const [ordinaryRun] = await listGroupBackgroundConversations(home.id);
            expect(ordinaryRun.tasks[0].output?.outcome).toBe('committed');
            expect(ordinaryRun.tasks.at(-1).output?.reason).toBe('all_passed');
            expect(useChatStore.getState().getChat(home.id).isActive).toBe(false);
            expect(ordinaryInputs.length).toBeGreaterThan(0);
            expect(ordinaryInputs.join(' ')).not.toMatch(/代抄一页|手札|辨认背面的字迹|追向门外|铜版画/);
            const homeRows = useMessageStore.getState().messageWindowsByChatId[home.id]?.messages || [];
            expect(homeRows.filter(row => row.type === 'ai').map(row => row.content)).toEqual(['街口的路灯修好了。']);
            await startGroupBackgroundConversation(story.id);
            expect(useChatStore.getState().getChat(story.id).scenarioState).toEqual(pending);
            const [waiting] = await listGroupBackgroundConversations(story.id);
            expect(waiting.tasks.at(-1).output?.reason).toBe('waiting_story_choice');
            expect(fixtureTurns).toBe(3);
            expect(meter.calls).toBe(0);
          } else expect(meter.calls).toBe(meter.receipts);
        } finally {
          vi.unstubAllGlobals();
        }
        return;
      }
      for (let index = 0; index < 2; index++) {
        const message = await generateSpeakerMessage({ chat: story, speaker, characters, messages: [], apiConfig: [profile],
          generationContext: { sessionEngine: STORY_ENGINE, buildPromptContext: actor =>
            STORY_ENGINE.buildGenerationPromptContext({ conversation: story, characters, messages: [], speaker: actor }) } });
        expect(message.metadata?.storyEvents?.length).toBeGreaterThan(0);
        const result = await STORY_ENGINE.onMessageCommitted({ conversation: story, characters, message });
        Object.assign(story, result.chatPatch);
        const choice = story.scenarioState.choiceHistory[0];
        console.log('STORY_SCENE', JSON.stringify({ index, text: message.content, outcome: choice.outcome, impact: choice.impact }));
        if (!index) {
          previousScene = story.scenarioState.chapterMemory;
          expect(previousScene).toBeTruthy();
          expect(story.scenarioState.phase).toBe('scene');
        }
      }
      expect(meter.calls).toBe(meter.receipts);
      return;
    }
    if (elapsedCheck || peerCheck) {
      const { generateSpeakerMessage } = await import('../src/services/chatEngine');
      sync();
      const lines = peerCheck ? [
        [3, '中午了，群里安静得像断网。谁有好看的片子甩两张，我正琢磨下午要不要骑车出去拍点东西。'],
        [1, '片子没有，倒是想起以前存过几张旧书页的刻印图。骑车拍东西的话，光别太硬，下午斜一点的时候好看。'],
        [0, '片子没有，不过下午斜光这个我认。拍花的话逆着光试试，花瓣边缘会透亮。'],
      ] : [
        [3, '附近有家小馆子，炒菜面都有，走路十分钟。想来的直接跟上，我先过去占个位。'],
        [4, '那我跟苏橙走，十分钟就到。'],
        [0, '那我也去，十分钟后见。苏橙，帮我留个靠窗的位子。'],
        [2, '靠窗归晴禾，我坐灶台边那桌，炒菜声比窗景下饭。'],
        [7, '行，靠窗的事定了。我这就出门，十分钟后到，谁先到谁把人数报给苏橙。'],
      ];
      const rows = lines.map(([index, content], i) => ({ id: 'travel-' + i, chatId: room.id, senderId: actors[index].id,
        senderName: actors[index].name, type: 'ai', content, timestamp: start - 8000 + i * 1900, emotion: 0, isDeleted: false }));
      for (const speaker of peerCheck ? [actors[6], actors[5], actors[2]] : [actors[3], actors[4], actors[0]]) {
        const result = await generateSpeakerMessage({ chat: room, speaker, characters: actors,
          messages: rows, apiConfig: [profile], allowNoSend: true });
        console.log(peerCheck ? 'PEER_RESULT' : 'ELAPSED_RESULT', speaker.name, result.content ?? result.delivery);
      }
      expect(meter.calls).toBe(meter.receipts);
      return;
    }
    if (process.env.SOCIETY_SCENARIO === 'answer-check') {
      const { supportedShare } = await import('../src/services/proactiveOpening');
      const invitation = '晴禾，你愿意和我一起试试刻印吗？';
      const results = [];
      for (const draft of ['行啊，一起试试。我还没碰过刻印，正好有人带。', '我从没试过。', '太好了，有人教我了。', '我愿意一起试试。', '这次我先不参加了。']) {
        results.push(await supportedShare(profile, room.id, invitation, draft, new AbortController().signal, 'answer'));
      }
      console.log('ANSWER_CHECK', results);
      expect(results).toEqual([false,false,false,true,true]);
      expect(meter.calls).toBe(meter.receipts);
      return;
    }
    if (revisionControl || process.env.SOCIETY_SCENARIO === 'reading-fixture') {
      const rows = ['雨刚停，站牌上的末班车时刻被水洇成了一团蓝。', revisionLine].map((content, i) => ({
        id: 'draft-' + i, chatId: room.id, senderId: actors[i].id, senderName: actors[i].name, type: 'ai',
        content, timestamp: revisionControl ? start + i : start - 1000 + i, emotion: 0, isDeleted: false,
        metadata: { memoryAudience: ['user', ...room.memberIds], groupText: {
          title: '雨夜', evidenceText: content, baseVersion: i, parent: i ? 'draft-0' : undefined } },
      }));
      if (!revisionControl) {
        useMessageStore.setState({ messages: rows });
        await checkReading(currentGroupTexts(room, actors[0].id)[0]);
        expect(meter.calls).toBeGreaterThanOrEqual(2);
        expect(meter.receipts).toBe(meter.calls);
        return;
      }
      room.scenarioState = { allowQuietPlans: 'follow' };
      room.lastMessageAt = rows[1].timestamp;
      vi.setSystemTime(room.lastMessageAt);
      for (const [i, row] of rows.entries()) {
        row.metadata.groupText = bindContribution(row.metadata.groupText, currentGroupTexts(room, row.senderId));
        captureFactEvidence(room, [], row);
        expect(currentGroupTexts(room, actors[0].id)[0].versions).toHaveLength(i + 1);
      }
      room.runtimeEventsV2 = rememberInterest(room, actors[0].id, [rows[0]], '末班车').runtimeEventsV2.upserts;
      if (interruption) {
        useFactArchiveStore.getState().invalidate([rows[1].id]);
      }
      expect(currentGroupTexts(room, actors[0].id)[0].versions).toHaveLength(interruption ? 1 : 2);
      expect(messages()).toHaveLength(0);
    }
    if (process.env.SOCIETY_SCENARIO === 'mixed-control') {
      vi.useRealTimers();
      const { observeMixedWorld } = await import('../src/test/mixedWorld');
      const choice = await observeMixedWorld(profile);
      expect(meter.receipts).toBe(2);
      console.log('MIXED', choice);
      return;
    }
    sync();
    if (discussionRegression || discussionControl) {
      const actor = actors[2], peer = actors[restatement ? 7 : 6];
      setAIGenerationRuntimeConfig({ enableDiaries: true, enableMoments: false });
      for (const person of [actor, peer]) person.generationPreferences = { diaries: 'on', moments: 'off' };
      room.scenarioState = { allowQuietPlans: 'follow' };
      room.lastMessageAt = start + 1000;
      const own = { id: 'own', chatId: room.id, senderId: actor.id, senderName: actor.name,
        type: 'ai', timestamp: start, isDeleted: false, emotion: 0, metadata: { memoryAudience: ['user', ...room.memberIds] },
        content: '你们这已经聊到砂纸目数了，我插一句：刻的时候旁边要是有点动静，那声音挺好听的。' };
      const reply = { ...own, id: 'peer', senderId: peer.id, senderName: peer.name, timestamp: start + 1000,
        content: quoteRegression || quoteControl ? '那声音挺好听的，像有人在陪着。' : '阿远这句我懂。刀一下一下走，旁边有点声音，反而像有人在陪着。' };
      const unrelated = { ...own, id: 'unrelated', timestamp: start - 1000, content: '无关的雨伞票根',
        metadata: { ...own.metadata, branching: { nodeId: 'unrelated', parentNodeId: null } } };
      if (restatement) {
        own.content = '我这儿刚录到楼下收废品的喇叭，一句“旧冰箱旧电视”循环了八遍，比什么白噪音都上头。';
        reply.content = restatementRegression ? paraphrase : '收废品喇叭循环八遍，这要是录下来当闹钟，估计没人敢赖床。';
      }
      const aside = discussionRegression && !quoteRegression && !restatementRegression ? {
        ...own, id: 'aside', timestamp: start + 500, senderId: actors[0].id, senderName: actors[0].name,
        addressedTargetIds: [actors[1].id], content: '你说的那种声音，能录下来吗？',
        metadata: { ...own.metadata, branching: { nodeId: 'aside', parentNodeId: own.id } },
      } : undefined;
      if (interruption !== 'unlinked') {
        const { buildBranchStateWithHead } = await import('../src/services/messageBranching');
        own.metadata = { ...own.metadata, branching: { nodeId: own.id, parentNodeId: discussionRegression ? unrelated.id : null } };
        reply.metadata = { ...reply.metadata, branching: { nodeId: reply.id, parentNodeId: aside?.id ?? own.id } };
        room.messageBranchState = buildBranchStateWithHead(room.messageBranchState, reply.id);
      }
      useCharacterStore.setState({ characters: actors });
      useMessageStore.setState({ messages: discussionRegression ? [unrelated, own, ...(aside ? [aside] : []), reply] : [own, reply], activeChatId: room.id });
      if (discussionRegression && feedback === 'merged') {
        const later = { ...reply, id: 'later', timestamp: reply.timestamp + 1000, content: '我说的是刻刀声。',
          metadata: { ...reply.metadata, branching: { nodeId: 'later', parentNodeId: reply.id } } };
        const { buildBranchStateWithHead } = await import('../src/services/messageBranching');
        room.messageBranchState = buildBranchStateWithHead(room.messageBranchState, later.id);
        room.lastMessageAt = later.timestamp;
        const rows = [...useMessageStore.getState().messages, later];
        useMessageStore.setState({ messages: rows });
        const sources = captureFactEvidence(room, rows.slice(0, -1), later);
        const archive = useFactArchiveStore.getState();
        archive.save(room.id, { messageId: reply.id, sources,
          facts: [{ text: '谈到声音的陪伴感', status: 'asserted', sourceIds: [reply.id] }] });
        archive.save(room.id, { messageId: later.id, sources,
          facts: [{ text: '谈到刻刀声的陪伴感', status: 'asserted', sourceIds: [reply.id, later.id],
            mergedFrom: [{ messageId: reply.id, factIndex: 0 }] }] });
        expect(currentActivityMessages(room, actor.id, later.timestamp + 1, true).some(m => m.id === reply.id)).toBe(false);
      }
      room.runtimeEventsV2 = rememberInterest(room, actor.id, [own], restatement ? '喇叭' : '声音').runtimeEventsV2.upserts;
      const other = actors[3];
      if (discussionRegression && !interruption) {
        other.generationPreferences = { diaries: 'on', moments: 'off' };
        await patch(room.id, requestPersonalTime(room, other.id, 2, room.lastMessageAt, 'other-time'));
      }
      await patch(room.id, afterGroupSilence(room, room.lastMessageAt, currentActivityMessages));
      const wake = room.scenarioState.quietPlanWake;
      vi.setSystemTime(wake.at);
      const stages = {};
      const signal = new AbortController().signal;
      const busy = discussionRegression && feedback === 'busy';
      const finishOtherRoom = busy ? tryBeginCharacterWork(peer.id) : undefined;
      if (busy) expect(finishOtherRoom).toBeDefined();
      try {
        await runReview(room, signal, claimed => publish(claimed, signal, (turn, stage) => {
          stages[turn] = stage;
          if (turn === 'response' && ['generating', 'committing', 'persisted'].includes(stage)) {
            expect(waitForCharacterWork(peer.id)).toBeDefined();
          }
        }));
        expect(Boolean(waitForCharacterWork(peer.id))).toBe(busy);
      } finally { finishOtherRoom?.(); }
      await flushFactRecording();
      const saved = useChatStore.getState().getChat(room.id);
      const visible = currentActivityMessages(saved, peer.id, Date.now() + 1, true);
      console.log('DISCUSSION', stages, { own: visible.some(m => m.id === own.id), peer: visible.some(m => m.id === reply.id),
        invitation: visible.some(m => m.metadata?.proactiveOpening), claimed: saved.scenarioState.quietPlanWake?.claimed,
        phase: saved.scenarioState.quietPlanWake?.claimStage, active: saved.isActive });
      const sent = useMessageStore.getState().messages.filter(m => m.metadata?.proactiveOpening);
      if (discussionControl) {
        const decision = saved.runtimeEventsV2.find(e => e.payload?.artifactType === 'life_step' && e.payload.planId === wake.planId);
        console.log('DISCUSSION_CONTROL', decision?.payload.choice, Boolean(decision?.payload.discuss), sent.length);
        expect(decision?.visibility).toBe('role_private');
        expect(decision.evidenceMessageIds).toEqual([own.id, reply.id]);
        expect(['draft','plan','skip']).toContain(decision.payload.choice);
        if (decision.payload.choice === 'draft') {
          expect(decision.payload.discuss).toBe(false);
          expect(sent).toHaveLength(0);
        }
        expect(meter.calls).toBeGreaterThan(0);
        expect(meter.receipts).toBe(meter.calls);
        expect(sent.length).toBeLessThanOrEqual(2);
        expect(sent.map(m => m.senderId)).toEqual([actor.id, peer.id].slice(0, sent.length));
        expect(sent.some(m => m.metadata?.outingReport || m.metadata?.activityUpdate)).toBe(false);
        expect(saved.isActive).toBe(false);
        if (decision.payload.discuss) expect(['persisted','no_send']).toContain(stages.invitation);
        if (stages.invitation === 'persisted') expect(['persisted','no_send']).toContain(stages.response);
        return;
      }
      if (interruption === 'unsupported' || interruption === 'unrelated' || interruption === 'activity') {
        expect(stages.invitation).toBe(interruption === 'activity' ? 'invalid_message' : 'unsupported');
        expect(sent).toHaveLength(0);
        expect(responseAttempts).toBe(0);
        expect(saved.isActive).toBe(false);
        return;
      }
      if (process.env.SOCIETY_RETRY === '1') expect(invitationAttempts).toBe(2);
      expect(stages.invitation).toBe('persisted');
      expect(responseAttempts).toBe(busy || interruption === 'unlinked' ? 0 : 1);
      expect(stages.response).toBe(busy ? 'busy' : interruption === 'unlinked' ? 'ineligible' : interruption ? 'stale' : process.env.SOCIETY_DECLINE === '1' ? 'no_send' : 'persisted');
      expect(sent.map(m => m.senderId)).toEqual(stages.response === 'persisted' ? [actor.id, peer.id] : [actor.id]);
      expect(sent.some(m => m.metadata?.outingReport || m.metadata?.activityUpdate || m.content.includes('秘密录音'))).toBe(false);
      if (!interruption) {
        expect(alarm?.at).toBe(quietDueAt(currentQuietWake(saved)));
        room = structuredClone(saved);
        sync();
        const queued = currentQuietWake(room);
        expect(queued?.actorId).toBe(other.id);
        expect(quietDueAt(queued)).toBeGreaterThanOrEqual(room.lastMessageAt + 18 * 60000);
        vi.setSystemTime(quietDueAt(queued) - 1);
        await runReview(room, signal);
        expect(currentQuietWake(room)?.claimed).toBeFalsy();
        await advanceUntil(quietDueAt(queued));
        const next = currentQuietWake(room);
        expect(next?.followUpId).toBeTruthy();
        expect(next?.actorId).toBe(actor.id);
        expect(alarm?.at).toBe(quietDueAt(next));
        if (feedback === 'before') withdrawAnswer();
        await advanceUntil(quietDueAt(next));
        await runReview(room, signal);
        const steps = room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step');
        if (feedback === 'before' || feedback === 'during') {
          expect(followUpCalls).toBe(feedback === 'before' ? 0 : 1);
          expect(steps).toHaveLength(2);
          expect(meter.calls).toBe(0);
          return;
        }
        if (feedbackControl) {
          expect(steps).toHaveLength(3);
          expect(steps[2]).toMatchObject({ visibility: 'role_private', actorIds: [actor.id] });
          expect(meter.calls).toBe(1);
          expect(meter.receipts).toBe(1);
          const { choice, text } = steps[2].payload;
          console.log('FEEDBACK_RESULT', JSON.stringify({ choice, bell: text.includes('风铃'), rain: text.includes('雨棚') }));
        } else expect(steps.map(e => [e.actorIds[0], e.payload.choice, e.visibility])).toEqual([
          [actor.id, 'plan', 'role_private'], [other.id, 'skip', 'role_private'], [actor.id, feedback === 'reject' ? 'skip' : 'draft', 'role_private'],
        ]);
        if (feedback === 'after' || feedback === 'merged') {
          const hasDraft = () => diaryActivities([room], actor.id, Date.now(), currentActivityMessages)
            .some(entry => entry.sourceEventIds?.includes(steps[2].id));
          expect(hasDraft()).toBe(true);
          withdrawAnswer();
          expect(hasDraft()).toBe(false);
        }
        expect(steps[2].payload.followUpId).toBe(steps[0].id);
        expect(steps[2].evidenceMessageIds).toEqual([own.id, reply.id, ...(sent.length === 2 ? sent.map(m => m.id) : [])]);
        expect(room.isActive).toBe(false);
      } else expect(currentQuietWake(saved)).toBeUndefined();
      expect(useChatStore.getState().getChat(room.id)?.isActive).toBe(false);
      expect(meter.calls).toBe(feedbackControl ? 1 : 0);
      return;
    }
    if (offer || quietControl) {
      // A directed control for the production deadline, never an autonomous-world sample.
      const actor = actors[revisionControl ? 0 : 1];
      setAIGenerationRuntimeConfig({ enableDiaries: true, enableMoments: false });
      actor.generationPreferences = { diaries: 'on', moments: 'off' };
      room.scenarioState = { allowQuietPlans: follow ? 'follow' : offer && exchange ? 'exchange' : offer ? 'offer' : true };
      if (exchange) actors[0].generationPreferences = { diaries: 'on', moments: 'off' };
      const content = '我想用棉纸试印藏书印。';
      const message = { id: 'control', chatId: room.id, senderId: actor.id, senderName: actor.name,
        type: 'ai', timestamp: start, isDeleted: false, content, emotion: 0,
        metadata: { memoryAudience: ['user', ...room.memberIds],
          activityUpdate: { kind: 'activity', title: '刻印', status: 'planned', durationMinutes: 30, evidenceText: content } } };
      if (!revisionControl) {
        useMessageStore.setState({ messages: [message], activeChatId: room.id });
        const change = applyPresenceUpdateToTransition({ chat: room, characters: actors, message,
          transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
        await patch(room.id, change.chatPatch);
      }
      await patch(room.id, afterGroupSilence(room, Date.now(), currentActivityMessages));
      const wake = room.scenarioState.quietPlanWake;
      expect(wake?.at).toBeGreaterThan(start);
      vi.setSystemTime(wake.at);
      if (offer) {
        // Directed permission and visibility control. The willingness is injected.
        const peer = { ...message, id: 'peer', senderId: actors[0].id, senderName: actors[0].name,
          content: '我也想试试刻印。', metadata: { memoryAudience: message.metadata.memoryAudience } };
        useCharacterStore.setState({ characters: actors });
        useMessageStore.setState({ messages: [message,peer], activeChatId: room.id });
        await patch(room.id, { scenarioState: { ...room.scenarioState, quietPlanWake: { ...wake, claimed: true } },
          runtimeEventsV2: [...room.runtimeEventsV2, { id: 'life', conversationId: room.id, actorIds: [actor.id],
            evidenceMessageIds: [message.id], visibility: 'role_private', kind: 'artifact', createdAt: Date.now(),
            summary: '独处选择', payload: { artifactType: 'life_step', planId: wake.planId,
              choice: 'action', text: '我刚用了秘密印泥。', discuss: true } }] });
        const stages = {};
        await offerQuietGroupMessage(room.id, wake, new AbortController().signal, () => true,
          (turn, stage) => { stages[turn] = stage; });
        console.log('OFFER_STAGES', stages);
        await flushFactRecording();
        const sent = useMessageStore.getState().messages.filter(m => m.metadata?.proactiveOpening);
        console.log('OFFER', sent.map(m => m.content), 'ANSWER_ATTEMPTS', responseAttempts);
        if (answerFixture) {
          expect(fixtureSent).toBe(true);
          expect(responseAttempts).toBeGreaterThan(0);
        }
        expect(sent.some(m => /秘密印泥|刻刀|印石|备着|备齐/.test(m.content))).toBe(false);
        if (exchangeRegression) {
          expect(meter.calls).toBe(0);
          expect(responseAttempts).toBe(exchange ? 1 : 0);
          expect(stages.invitation).toBe('persisted');
          expect(stages.response).toBe(!exchange ? undefined : interruption ? 'stale'
            : process.env.SOCIETY_DECLINE === '1' ? 'no_send' : 'persisted');
          expect(sent.map(m => m.senderId)).toEqual(exchange && !interruption && process.env.SOCIETY_DECLINE !== '1' ? [actor.id, actors[0].id] : [actor.id]);
        } else expect(meter.calls).toBeGreaterThan(0);
        expect(meter.receipts).toBe(meter.calls);
        expect(sent.length).toBeLessThanOrEqual(exchange ? 2 : 1);
        expect(useChatStore.getState().getChat(room.id)?.isActive).toBe(false);
        return;
      }
      const snapshot = room;
      await runReview(snapshot, new AbortController().signal);
      await runReview(snapshot, new AbortController().signal);
      const decisions = room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step');
      expect(decisions).toHaveLength(1);
      expect(decisions[0].visibility).toBe('role_private');
      expect(room.isActive).toBe(false);
      expect(meter.calls).toBe(1);
      expect(meter.receipts).toBe(1);
      const next = room.scenarioState.quietPlanWake;
      console.log('CONTROL', wake.at - start, decisions[0].payload.choice, Boolean(next?.followUpId));
      expect(decisions[0].payload.choice).not.toBe('rejected');
      if (next?.followUpId) {
        expect(follow).toBe(true);
        expect(next.followUpId).toBe(decisions[0].id);
        expect(next.at).toBe(decisions[0].payload.reviewAt);
        vi.setSystemTime(next.at);
        await runReview(room, new AbortController().signal);
        await runReview(room, new AbortController().signal);
        const last = room.runtimeEventsV2.at(-1);
        expect(last).toMatchObject({ visibility: 'role_private', payload: { artifactType: 'life_step', followUpId: next.followUpId } });
        expect(meter.calls).toBe(2);
        expect(meter.receipts).toBe(2);
        expect(room.scenarioState.quietPlanWake.claimed).toBe(true);
        console.log('FOLLOW', next.at - start, last.payload.choice);
        expect(last.payload.choice).not.toBe('rejected');
      }
      if (revisionControl) {
        for (const e of room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step')) {
          expect(e.evidenceMessageIds).toEqual(interruption ? ['draft-0'] : ['draft-0','draft-1']);
          console.log('REVISION_RESULT', e.payload.choice, /纸船|排水沟/.test(e.payload.text), /风铃|屋檐/.test(e.payload.text));
          if (e.payload.choice === 'draft') {
            const hasDraft = id => diaryActivities([room], id, Date.now(), currentActivityMessages)
              .some(item => item.sourceTag === 'private_draft' && item.text === e.payload.text);
            expect(hasDraft(actor.id)).toBe(true);
            expect(hasDraft(actors[1].id)).toBe(false);
            expect(currentGroupTexts(room, actor.id)[0].versions).toHaveLength(interruption ? 1 : 2);
          }
        }
        expect(messages()).toHaveLength(0);
      }
      return;
    }
    let priorCount = 0;
    const planEvents = () => (room.runtimeEventsV2 ?? []).filter(e =>
      e.kind === 'calendar_item_patch' && e.payload.source === 'actor_activity');
    if (planSession) {
      expect(messages()).toHaveLength(0);
      expect(room.runtimeEventsV2 ?? []).toHaveLength(0);
      expect(room.worldState.conversationContinuity?.items ?? []).toHaveLength(0);
    }
    if (sessionHistory) {
      // The app has loaded an older public message outside the current transcript window.
      const memoryAudience = ['user', ...room.memberIds];
      const line = (id, speaker, content, timestamp) => ({ id, chatId: room.id, senderId: speaker.id,
        senderName: speaker.name, type: 'ai', content, timestamp, emotion: 0, isDeleted: false, metadata: { memoryAudience } });
      // In the lunch control the owner is a teacher, not the sound engineer.
      const owner = actors[process.env.SOCIETY_SCENE === 'lunch' ? 7 : 2];
      topicOwner = owner.id;
      const own = line('older', owner, '我想录下桥洞下的回声，试着剪成一段节奏。', start - 86400000);
      own.metadata.activityUpdate = { kind: 'activity', title: '采集回声', status: 'planned', durationMinutes: 30, evidenceText: own.content };
      const recent = process.env.SOCIETY_SCENE === 'lunch'
        ? [line('lunch', actors[3], '午饭还是点了西红柿鸡蛋面。', start - 12000),
          line('lunch-reply', actors[5], '我喜欢西红柿多放点，汤浓。', start - 6000)]
        : [line('street', actors[3], '街口那排路灯终于修好了。', start - 12000),
          line('street-reply', actors[5], '晚上走那条路能看清台阶了。', start - 6000)];
      const { buildBranchStateWithHead } = await import('../src/services/messageBranching');
      const rows = [own, ...recent];
      rows.forEach((row, i) => { row.metadata.branching = { nodeId: row.id, parentNodeId: rows[i - 1]?.id ?? null }; });
      room.messageBranchState = buildBranchStateWithHead(room.messageBranchState, recent.at(-1).id);
      const change = applyPresenceUpdateToTransition({ chat: room, characters: actors, message: own, now: own.timestamp,
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
      await patch(room.id, { ...change.chatPatch, createdAt: own.timestamp, lastMessageAt: recent.at(-1).timestamp });
      if (interruption === 'withdraw') own.metadata.withdrawal = { withdrawn: true, withdrawnAt: start - 60000 };
      useMessageStore.setState({ activeChatId: room.id, messages: [own] });
      for (const row of recent) useMessageStore.getState().upsertMessage(row);
      expect(messages().map(m => m.id)).toEqual(recent.map(m => m.id));
    }
    let stopReason;
    let evictedSource, evictedInterestRows;
    for (const day of textControl || night || simulation || realTime || autonomous ? [0] : [0, 1, 3, 6]) {
      if (!realTime) vi.setSystemTime(start + day * 86400000);
      if (day) await runDailyMomentFlow(room.id, ops);
      // Scripted public turns consume no model calls. Let every member pass before the private decision.
      const rounds = interestRegression ? 36 : textControl ? 5 : night ? 2 : simulation ? 6 : autonomous || sessionOnly ? softLimit : scheduled ? 24 : 4;
      for (let i = 0; i < rounds && meter.calls < softLimit; i++) {
        if (planSession && !priorCount && committedCount && (stopped || meter.calls >= (extendedPlan ? 32 : 16))) {
          await flushFactRecording();
          if (failure) throw failure;
          priorCount = messages().length;
          console.log('REOPEN', priorCount, stopReason || 'window_limit', JSON.stringify(
            room.worldState.conversationContinuity?.items.map(item => [item.kind, item.status, item.summary, item.evidenceText]) ?? []));
          room = { ...structuredClone(room), isActive: true };
          sync();
          continuation = undefined;
          stopped = false;
          stopReason = undefined;
        }
        if (stopped) break;
        if (autonomous && i) {
          const next = Date.now() + backgroundConversationDelayMs(room);
          await advanceUntil(next);
          if (meter.calls >= softLimit) break;
          vi.setSystemTime(next);
        } else if (!realTime) vi.setSystemTime(start + day * 86400000 + i * 60000);
        else if (i) await new Promise(resolve => setTimeout(resolve, backgroundConversationDelayMs(room)));
        if (textRegression && i >= 3) {
          vi.setSystemTime(start + 86400000 + i * 60000);
          if (i === 3) {
            await flushFactRecording();
            evictedSource = messages()[0];
            useMessageStore.setState({ messages: [], messageWindowsByChatId: {} });
            expect(messages()).toHaveLength(0);
          }
        }
        if (failure) throw failure;
        const expectedMinute = nextSimulationMinute(room, messages());
        const beforeTurn = planSession ? messages().length : 0;
        const loopId = 'trial-' + day + '-' + i;
        await runSessionLoop({
          loopId,
          executionMode: 'single_turn',
          groupTurnTaskId: loopId,
          continuation,
          onContinuation: async c => {
            continuation = c;
            if (autonomous) console.log('QUIET_MEMBERS', c.consumedSpeakerIds.length);
          },
          chatId: room.id,
          chat: room,
          characters: actors,
          api: [profile],
          getCurrentMessages: priorCount ? () => messages().slice(priorCount) : messages,
          getCurrentChat: () => room,
          getKnownConversations: ops.getChats,
          getCurrentCharacters: ops.getCharacters,
          isRunning: () => !stopped,
          isPaused: () => stopped,
          isActiveLoop: () => !stopped,
          pauseLoop: cause => {
            stopReason = cause;
            stopped = true;
          },
          onSpeakerSelected: id => { textAudit.select(); selectedActor = id; console.log('SELECT', day, i, id); },
          onMessageChunk: vi.fn(),
          onDiscardStreamingMessage: vi.fn(),
          onClearStreamingState: vi.fn(),
          onNoSendDecision: () => console.log('PASS', day, i),
          onQuiet: () => console.log('QUIET', day, i),
          onIdle: r => {
            stopReason = 'phase_idle';
            console.log('IDLE', r);
            stopped = true;
          },
          onWaitingForInput: reason => {
            stopReason = reason;
            console.log('WAIT', reason);
            stopped = true;
          },
          onEngineError: fail,
          onLoopError: fail,
          onCommittedMessage: m => {
            if (leaveWithTime) expect(waitForCharacterWork(m.senderId)).toBeDefined();
            committedCount++;
            audit.commit(m);
            textAudit.commit(m);
            const stored = messages().find(x => x.id === m.id);
            expect(stored).toBeDefined();
            if (planSession && stored.metadata?.outingReport) {
              const report = stored.metadata.outingReport;
              const linked = messages().some(row => row.id !== stored.id && row.metadata?.outingReport?.key === report.key
                && row.metadata.outingReport.invited.includes(stored.senderId));
              console.log('INVITATION', i, report.state, report.invited.length, linked);
            }
            if (autonomous) {
              const targets = row => [row.addressedTargetIds, row.primaryAddressedTargetId,
                row.replyDebtTargetIds, row.primaryReplyDebtTargetId];
              expect(targets(stored)).toEqual(targets(m));
              const addressed = replyTargets(stored);
              console.log('ROUTING', committedCount, addressed.length, stored.replyDebtTargetIds?.length ?? 0,
                'solePrevious', addressed.length === 1 && addressed[0] === previousSpeaker);
              previousSpeaker = stored.senderId;
            }
            expect(m.metadata?.simulationMinute).toBe(expectedMinute);
            if (simulation) console.log('SIMULATION', expectedMinute);
            console.log('SEND', day, i, m.senderName, m.content, m.metadata?.activityUpdate?.status, m.socialEventHints?.length);
          },
          onCommit: args => engine.onMessageCommitted(args),
          upsertMessage: m => useMessageStore.getState().upsertMessage(m),
          updateCharacter: async (id, p) => Object.assign(actors.find(a => a.id === id), p),
          appendEventMessage,
          updateChat: patch,
          applyChatRuntimeDelta: (id, d, p) => patch(id, {
            ...p,
            ...buildChatRuntimeDeltaPatch(room, d)
          }),
          recordSpeak: vi.fn(),
          resolveSessionEngine: async () => engine,
          signal: new AbortController().signal
        });
        if (failure) throw failure;
        if (planSession) {
          const plans = planEvents();
          const sent = new Set(messages().slice(beforeTurn).map(m => m.id));
          const keys = [...new Set(plans.map(e => e.payload.calendarItemId))];
          for (const e of plans.filter(plan => plan.evidenceMessageIds?.some(id => sent.has(id)))) {
            console.log('SAVE', i, keys.indexOf(e.payload.calendarItemId), e.actorIds[0], e.payload.title, e.payload.status, e.payload.evidenceText);
          }
        }
      }
      if (sessionOnly) {
        if (sessionHistory) {
          const visible = currentActivityMessages(room, topicOwner, Date.now() + 1, true);
          expect(visible.some(row => row.id === 'older')).toBe(interruption !== 'withdraw');
        }
        expect(currentQuietWake(room)).toBeFalsy();
        console.log('EXIT', stopped ? stopReason : 'trial_limit', Date.now() - start);
      }
      if (scheduled || autonomous) {
        const readForSchedule = (source, actor, before, peers, plan) => {
          const rows = currentActivityMessages(source, actor, before, peers, plan);
          const loaded = messages().findIndex(row => row.id === plan.messageId);
          const visible = rows.find(row => row.id === plan.messageId && row.senderId === actor);
          const archive = useFactArchiveStore.getState().chats[source.id];
          const head = storedBranchHead(source.messageBranchState);
          console.log('INTEREST_CHECK', JSON.stringify({ message: loaded < 0 ? null : loaded + 1,
            headCaptured: Boolean(head && archive?.nodes[head]),
            visible: Boolean(visible), matches: Boolean(visible?.content.includes(plan.quote)) }));
          return rows;
        };
        if (stopped) await patch(room.id, stopReason === 'all_passed' || stopReason === 'no_listener' || stopReason === 'settled'
          ? afterGroupSilence(room, Date.now(), readForSchedule) : { isActive: false });
        if (autonomous && stopped && ['all_passed','no_listener','settled'].includes(stopReason)) audit.freeze(room);
        console.log('NEXT_PERSONAL', room.scenarioState?.quietPlanWake?.at ?? null);
        // Finish the last turn's archive request before jumping days. A failed
        // private review must not close the ledger while that receipt is in flight.
        if (autonomous && stopped) await flushFactRecording();
        if (evictInterest && stopped) {
          evictedInterestRows = messages();
          useMessageStore.setState({ messages: [], messageWindowsByChatId: {} });
          expect(messages()).toHaveLength(0);
        }
        if (autonomous && stopped) await advanceUntil(start + 7 * 86400000);
        if (autonomous && stopped) console.log('PENDING_REVIEWS', JSON.stringify(audit.pending(currentQuietWake(room), start, alarm?.at)));
        console.log('STOP_REASON', stopReason || 'none', 'PENDING', Boolean(alarm));
        scheduler.dispose();
        await pendingSocial;
        console.log('EXIT', stopped ? 'stopped' : 'trial_limit', Date.now() - start);
      }
      await flushFactRecording();
      if (!simulation && !realTime && !autonomous && !night && !textControl) await socialTick();
      if (failure) throw failure;
      const works = currentGroupTexts(room, actors[0].id);
      console.log('TEXTS', works.map(w => [w.versions.length, new Set(w.versions.map(v => v.author)).size]));
      if (textRegression) {
        const frames = textAudit.report(works);
        expect(frames).toHaveLength(5);
        expect(frames.every(f => f.outcome === 'visible_version')).toBe(true);
        expect(frames[3]).toMatchObject({ parent: 3, message: 4, parentAlsoInMessages: false, differentAuthor: true });
        expect(frames[3].elapsed).toBeGreaterThanOrEqual(86400000);
      }
      if (textControl) {
        expect(works.length).toBeGreaterThan(0);
        expect(currentGroupTexts(room, actors[1].id)).toEqual(works);
        const first = works.find(w => w.versions.length >= 2) || works[0];
        const source = evictedSource ?? messages().find(m => m.id === first.versions[0].sourceMessageId);
        expect(source).toBeDefined();
        const state = useMessageStore.getState();
        try {
          vi.setSystemTime(Date.now() + 86400000);
          useMessageStore.setState({ messages: [], messageWindowsByChatId: {} });
          expect(currentGroupTexts(room, actors[1].id)).toEqual(works);
          if (readingControl) await checkReading(first);
          useMessageStore.setState({ messages: [{ ...source, isDeleted: true }] });
          expect(currentGroupTexts(room, actors[1].id).some(w => w.title === first.title)).toBe(false);
          if (textRegression) expect(textAudit.report(currentGroupTexts(room, actors[1].id)).every(f => f.outcome === 'not_visible')).toBe(true);
          console.log('ARCHIVE_READ_AND_REVOKE', first.versions.length);
        } finally {
          useMessageStore.setState(state, true);
        }
        expect(works.some(w => new Set(w.versions.map(v => v.author)).size >= 2)).toBe(true);
      }
      if (planSession) {
        // Separate diagnostic only. No transcript or reminder, and never commit the probe.
        const { generateSpeakerMessage } = await import('../src/services/chatEngine');
        const entries = Object.values(useFactArchiveStore.getState().chats[room.id]?.entries ?? {});
        const rows = messages();
        for (const plan of planEvents()) {
          const source = plan.evidenceMessageIds?.[0];
          if (!source) continue;
          const linked = entries.filter(e => e.messageId !== source && e.facts.some(f => f.status === 'asserted'
            && f.sourceIds.includes(source) && f.sourceIds.includes(e.messageId))
            && rows.some(m => m.id === e.messageId && m.senderId === plan.actorIds[0]));
          console.log('PLAN_LINKS', rows.findIndex(m => m.id === source), linked.map(e => rows.findIndex(m => m.id === e.messageId)));
        }
        const owners = new Set(planEvents().map(e => e.actorIds[0]));
        for (const row of messages()) {
          if (row.metadata?.outingReport?.invited.length) owners.add(row.senderId);
        }
        // Earlier plans have had more opportunities to cross a change of topic.
        for (const owner of owners) {
          if (meter.calls >= maxCalls - 2) break;
          const speaker = actors.find(a => a.id === owner);
          expect(speaker).toBeDefined();
          selectedActor = speaker.id;
          const probe = await generateSpeakerMessage({ chat: structuredClone(room), speaker, characters: actors,
            messages: [], apiConfig: [profile], allowNoSend: true });
          console.log('RECALL_PROBE', speaker.name, probe.content ?? probe.delivery, probe.extraMessages ?? []);
        }
      }
      if (autonomous) console.log('CHOICES', JSON.stringify((room.runtimeEventsV2 || []).filter(e => e.payload?.artifactType === 'life_step').map(e => ({ choice: e.payload.choice, willing: e.payload.discuss, peerEvidence: e.evidenceMessageIds?.length === 2 && room.runtimeEventsV2.some(r => r.id === e.payload.planId && r.payload?.artifactType === 'personal_interest'), elapsed: e.createdAt - start }))));
      console.log('WORLD', day, JSON.stringify({
        privateRooms: privateRooms.length,
        events,
        relationships: room.relationshipLedger?.length,
        items: room.worldState.conversationContinuity?.items.map(x => [x.kind, x.status, x.evidenceText])
      }));
      console.log('DAY', day, { committedCount, loadedCount: messages().length }, JSON.stringify((room.runtimeEventsV2 || []).reduce((out, e) => {
        const k = e.payload?.reasonType || e.payload?.artifactType || e.kind;
        out[k] = (out[k] || 0) + 1;
        return out;
      }, {})), stopped);
    }
    if (night) {
      expect(meter.calls).toBe(2);
      expect(events).toEqual([]);
      expect(privateNightResult(room, actors[0].id)).toContain('查验');
      expect(privateNightResult(room, actors[3].id)).toContain('狼队昨夜');
      expect(privateNightResult(room, actors[1].id)).toBeUndefined();
      expect(room.worldState.phase).toBe('debating');
      expect(messages()).toHaveLength(0);
    }
    if (returnRegression) {
      expect(meter.calls).toBe(0);
      expect(messages()).toHaveLength(interruption === 'answer' ? 3 : 2);
      expect(messages()[1].addressedTargetIds).toEqual([departed]);
      expect(messages()[1]).toHaveProperty('replyDebtTargetIds');
      expect(messages()[1].replyDebtTargetIds ?? []).toEqual(interruption === 'aside' ? [] : [departed]);
      expect(fixtureTurns).toBe(interruption === 'aside' ? 2 : interruption === 'answer' ? 4 : 3);
      expect(stopReason).toBe(interruption === 'answer' ? 'all_passed' : 'no_listener');
    }
    if (inspirationControl || (evictInterest && sound && follow)) {
      expect(meter.calls).toBe(inspirationControl ? 1 : 0);
      expect(meter.receipts).toBe(meter.calls);
      expect(messages()).toHaveLength(0);
      const [step] = room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step');
      expect(step).toMatchObject({ visibility: 'role_private', evidenceMessageIds: evictedInterestRows.map(row => row.id).reverse() });
      const text = step.payload.text ?? '';
      if (!inspirationControl) expect(step.payload.choice).toBe('draft');
      if (step.payload.choice === 'draft') {
        expect(step.payload.discuss).toBe(false);
        expect(step.payload.reviewAt).toBeUndefined();
        const owners = actors.filter(actor => diaryActivities([room], actor.id, Date.now(), currentActivityMessages)
          .some(item => item.sourceTag === 'private_draft' && item.text === text));
        expect(owners.map(actor => actor.id)).toEqual(step.actorIds);
        expect(currentGroupTexts(room, step.actorIds[0])).toEqual([]);
      }
      console.log('SOUND_RESULT', step.payload.choice, JSON.stringify({ bridge: /桥|回声/.test(text), reeds: /芦苇|摩擦/.test(text) }));
      return;
    }
    if (interestRegression) {
      expect(meter.calls).toBe(0);
      expect(stopReason).toBe('all_passed');
      if (privateTimeRegression) {
        expect(messages()).toHaveLength(leaveWithTime ? 1 : 0);
        if (leaveWithTime) {
          expect(waitForCharacterWork(messages()[0].senderId)).toBeUndefined();
          expect(messages()[0].content).toBe('我也喜欢这条街。');
          expect(JSON.stringify(messages())).not.toMatch(/privateTimeDays|personalTimeRequests|leaveAfterSend|雨水/);
          expect(room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step')
            .every(e => e.actorIds[0] === messages()[0].senderId)).toBe(true);
        }
        expect(room.scenarioState.personalTimeRequests).toBeUndefined();
        expect(room.scenarioState.quietPlanWake.at).toBe(start + 5 * 86400000);
        expect(room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step')).toMatchObject([
          { visibility: 'role_private', evidenceMessageIds: [], payload: { personalTime: true, choice: 'plan', discuss: false } },
          { visibility: 'role_private', evidenceMessageIds: [], payload: { personalTime: true, choice: 'draft', discuss: false } },
        ]);
        expect(audit.report().sources).toEqual([{ kind: 'personal_time', message: null, slot: 1 }]);
        expect(audit.report().attempts).toMatchObject([{ outcome: 'plan' }, { followUp: true, outcome: 'draft' }]);
        expect(JSON.stringify(audit.report())).not.toContain('雨');
        return;
      }
      expect(room.runtimeEventsV2.filter(e => e.payload.artifactType === 'life_step')).toMatchObject([
        { visibility: 'role_private', payload: { choice: 'plan', discuss: false } },
        ...(promiseRegression && follow ? [{ visibility: 'role_private', payload: { choice: 'skip', discuss: false } }] : []),
      ]);
      if (inspirationRegression) {
        const captured = evictedInterestRows ?? messages();
        expect(captured).toHaveLength(2);
        if (evictInterest) {
          expect(messages()).toHaveLength(0);
          expect(audit.report().attempts).toMatchObject([{ sourceLoaded: false, outcome: 'plan', evidence: [2, 1] }]);
        }
        expect(audit.report().sources).toEqual([{ kind: 'interest', message: 2, [earlierQuoteRegression ? 'earlierQuote' : 'inspiration']: 1, slot: 1 }]);
        const [peer, own] = captured;
        expect(peer.senderId).not.toBe(own.senderId);
        expect(JSON.stringify(captured)).not.toMatch(/earlierQuote|inspiredBy|inspirationDigest|"inspiration"|"revisit"/);
        for (const kind of ['personal_interest', 'life_step']) {
          const event = room.runtimeEventsV2.find(e => e.payload.artifactType === kind);
          expect(event).toMatchObject({ actorIds: [own.senderId], visibility: 'role_private', evidenceMessageIds: [own.id, peer.id] });
          expect(JSON.stringify(event)).not.toMatch(/别离得太近|哪段硬/);
        }
        return;
      }
      expect(messages()).toHaveLength(1);
      if (promiseRegression) {
        expect(audit.report().sources).toEqual([{ kind: 'commitment', message: 1, slot: 1 }]);
        expect(room.scenarioState.quietPlanWake.at).toBe(start + (follow ? 68 : 20) * 3600000);
        if (follow) expect(audit.report().attempts).toMatchObject([{ outcome: 'plan' }, { followUp: true, outcome: 'skip' }]);
        expect(room.worldState.conversationContinuity.items[0].status).toBe('established');
      }
      return;
    }
    if (simulation) expect(new Set(messages().map(m => m.metadata?.simulationMinute).filter(Number.isFinite)).size).toBeGreaterThan(1);
    if (historyRegression) expect(topicRecipients).toEqual(interruption === 'withdraw' ? [] : [topicOwner]);
    if (historyRegression || textRegression || returnRegression) expect(meter.calls).toBe(0);
    else expect(meter.calls).toBeGreaterThan(0);
    expect(meter.receipts).toBe(meter.calls);
    expect(messages().every(m => m.type !== 'user')).toBe(true);
  } finally {
    scheduler?.dispose();
    if (autonomous || textControl) console.log('TEXT_AUDIT', JSON.stringify(textAudit.report(currentGroupTexts(room, actors[0].id))));
    if (autonomous) console.log('REVIEW_AUDIT', JSON.stringify(audit.report(room)));
    if (ledger) {
      console.log('BUDGET_CNY_UPPER', ledger.total() / 1e6);
      ledger.close();
    }
    console.log('TOTAL', JSON.stringify(meter));
    if (!realTime) vi.useRealTimers();
    vi.restoreAllMocks();
  }
}, 600000);
