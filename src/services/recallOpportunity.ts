import type { PersonalityParams } from '../types/character';
import type { CompanionshipRuntimeTrace } from '../types/companionship';
import type { RecallScope } from './recallScope';
import type { Message } from '../types/message';
import type { InnerLifeProjection } from './innerLifeEngine';
import type { UserGuidanceIntent } from './userGuidanceIntent';

// A one-turn conversational choice, never a stable profile or a diagnosis.
export const RECALL_ASSESSMENT = '另给顶层布尔字段 holdRecall。结合最近对话，若用户在倾诉、以玩笑掩饰受挫、委婉结束话题、只想被听见，下一句主动翻旧事或逗趣可能打扰，就填 true。即使没有长期画像也可为 true。已放松、明确求解或主动邀约玩梗则填 false。不据此创建长期事件。';

export type Opportunity = { mode: 'open' | 'quiet' | 'skip'; instruction: string };

// Only literal instructions here. The speaker reads emotional shifts from the dialogue.
function instructions(text: string) {
  return text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu, ' ');
}

function closeTopic(text: string) {
  return /(?:别|不要|不用|不想|先不)(?:再)?(?:提起?|聊|翻|查|回忆|回顾)(?:以前|过去|之前|旧事|这些|往事|那件事|聊天记录)|不聊这些了|换个话题|不提了|别翻旧账/.test(text);
}

function justListen(text: string) {
  return /陪我(?:坐|待|呆|静静)(?:一?会儿?)?(?:就好|就行)|(?:别|不要|不用|先不)(?:再)?(?:逗我|开玩笑|拿我开涮|给建议|讲道理|追问|问我|问了|问[，。！？ ]|问$)|不想听(?:什么)?道理|只想安静|不想被(?:人|你)?当(?:成)?笑话|只想(?:跟你|和你)?分享|不太想解释|不想(?:多说|细说|展开|再聊)|(?:只想|我想|想先)(?:安静|歇|静静|休息)(?:一?会儿?|一下)|(?:只想让你|只要|就|能)听我说(?:说|完|就好|吗)/.test(text);
}

function invitesQuestion(current: string) {
  return /(?:你可以|可以主动|来|请你|轮到你|想听你|想让你)(?:主动)?问我/.test(current)
    && !/(?:别|不要|不用|不想|不准|不可以).{0,8}问我/.test(current);
}

export function decideRecallOpportunity(input: {
  turn: Message;
  messages: Message[];
  explicit: boolean;
  relationship?: Pick<CompanionshipRuntimeTrace, 'phase' | 'intimateConflict'> | null;
  affect?: InnerLifeProjection['activeAffect'];
  guidance?: UserGuidanceIntent | null;
  publicRoom?: boolean;
  hasRecentPressure?: (message: Message) => boolean;
}): Opportunity | undefined {
  const { turn, messages, explicit, relationship, affect, guidance } = input;
  const current = instructions(turn.content);
  if (closeTopic(current) || /(?:只|仅)(?:翻译|(?:给|要|输出|返回)(?:译文|翻译))|(?:翻译|译成).{0,50}(?:不用|不要|无需)解释/.test(current)) {
    return { mode: 'skip', instruction: '只回应眼前的新话题或指定任务，不引入旧事，也不说明自己略过了什么。' };
  }
  if (explicit) return undefined;
  // A brief reaction is not an invitation to change the subject or seek confirmation.
  if (!input.publicRoom && turn.type === 'user' && /^(?:嗯+|哦+|好吧|好的|哈+|嘿嘿+|行吧|知道了)[啊呀呢啦～~!！。.，\s]*$/.test(turn.content.trim())) {
    return { mode: 'quiet', instruction: '对方只是在应声或笑。跟着此刻的语气轻轻接一句就停，不解读笑的原因，不追问、不翻旧事，也不当作证实了你的猜测。' };
  }
  if (/^(?:(?:我)?(?:先)?(?:去)?睡(?:觉)?了[啊呀啦哦]?[，,。 ]*)?晚安[啊呀啦哦呐～~。！!\s]*$/u.test(turn.content.trim())) {
    return { mode: 'quiet', instruction: '对方正在道晚安。用你自己的口吻道别就好，不把先前聊的物件或自己的计划带回来，不另约明天的事。' };
  }
  // A complaint about somebody else is not a continuation of the user's
  // own experience, even if both involve exactly the same activity.
  if (!input.publicRoom && turn.type === 'user'
    && /(?:楼上|楼下|邻居|隔壁|室友|同事|旁边的人).{0,32}(?:太吵|吵死|烦死|吵得|吵醒|受不了|烦透)/.test(current)
    && !/[?？]|怎么办|帮我|怎么做/.test(current)) {
    return { mode:'quiet', instruction:'对方在抱怨别人的行为。回应当下的不便，不牵扯对方自己的经历，不假定这事发生过多次。' };
  }
  // The new outcome itself has priority over a stale association or a due
  // check-in. Do not infer a handover by the user from another person's action.
  if (!input.publicRoom && turn.type === 'user' && /被[^，。？！?]{1,16}(?:接回|取走|拿走|收回|领走|带走|接走|送回).{0,5}了/.test(current)
    && !/[?？]|如果|要是|假如|可能|听说/.test(current)) {
    return { mode: 'quiet', instruction: '对方刚补充了结果。接住这个结果即可，保留原话里实际做事的人，别改成对方做的，不补中间经过、时长或心情。' };
  }
  const currentGuidance = guidance?.rawText.trim() === turn.content.trim() ? guidance : null;
  if (currentGuidance?.kind === 'media_request') {
    return { mode: 'skip', instruction: '按本轮媒体请求回应，不穿插旧事。' };
  }
  const previous = messages.slice().reverse().find(m => m.chatId === turn.chatId && m.timestamp < turn.timestamp && m.type === 'user'
    && m.senderId === 'user' && !m.isDeleted && !m.metadata?.withdrawal?.withdrawn);
  const prior = previous && turn.timestamp - previous.timestamp < 30 * 60000 ? instructions(previous.content) : '';
  const conflict = relationship?.intimateConflict?.kind;
  const tension = ['cooling', 'crisis', 'reconciling'].includes(relationship?.phase || '')
    || (conflict && conflict !== 'reconciliation')
    || (affect?.counterpartId === 'user' && ['boundary', 'exclude', 'mock', 'dismiss', 'pile_on'].includes(affect.kind));
  // An invitation reopens only the named subject. Keep the old boundary for
  // proactive retrieval, so it cannot also pull in an unrelated due concern.
  if (!input.publicRoom && invitesQuestion(current) && !justListen(current)
    && (justListen(prior) || closeTopic(prior))) {
    return { mode: 'skip', instruction: '对方这次明确邀请你提问，只围绕指定的话题问一句，不预设结果，不带回上个话题。' };
  }
  if (!input.publicRoom && /(?:别|不要|不喜欢|不想).{0,8}(?:打趣|开玩笑|调侃|逗我)/.test(current)) {
    return { mode:'quiet', instruction:'尊重现在的分寸，收起玩笑，直接接话，不翻旧例、不猜对方的用意。' };
  }
  if (justListen(current) || justListen(prior)) {
    return { mode: 'quiet', instruction: '旧事只用于把握分寸，上一段闲聊的物件和自己的事也先放下。对方希望分享或被听见，尊重刚才的分寸。只回应已经说出的事，不假定对方最先告诉了谁。即使出现熟悉的说法也当作一句轻声的分享。除非已经明确求解，只用简短陈述句接住此刻，不提往事、不笑、不追问、不给建议。' };
  }
  if (previous && prior && input.hasRecentPressure?.(previous)) {
    return { mode: 'quiet', instruction: '前一轮可能有难言之处。提到职业相关的话题也不等于在请求咨询。即使眼前这句像玩笑，也先用平常语气接一句陈述就停，不笑、不逗、不反问、不分析、不提旧事。对方已提出具体问题就直接回答。' };
  }
  if (tension || closeTopic(prior)
    || currentGuidance?.beatType === 'cool_down') {
    return { mode: 'quiet', instruction: '旧事只用于把握语气和边界，不说出或暗示细节，不拿旧梗试探。如果对方还在倾诉、只想被听见，用角色自己的口吻回应眼下最具体的感受就停，给对方留话口。除非对方开始求解，不给方案、不分析责任、不用反问纠正感受。' };
  }
  const familiar = relationship && !['stranger', 'curious'].includes(relationship.phase);
  const afterGap = previous && turn.timestamp - previous.timestamp >= 6 * 3600000;
  return { mode: 'open', instruction: [
    afterGap ? '和上一段聊天已隔了很久。对方没有续上时，别提上一段的人和物，连顺带一句也省掉。不要用“回头再聊”把旧话题带回来。' : '',
    '对方另起话题或说身体不舒服时只接这件事，别借上个话题打趣、安慰或作比。结合最近几句的情绪变化，先判断提旧事能否让这句话更贴心或有趣。职业决定你留意什么，不要求每次输出专业意见。报喜或单纯分享，回应这件事对他的意义就停，不附带专业常识、风险清单或下一步建议。确实求解时再直接帮忙。对方在倾诉或受伤时，先听，不评判、不猜原因、不急着支招，旧事只影响分寸。仅仅同词、已聊过或无关就完全略过。不凭空补出对方的动机、现场或关系细节。',
    familiar ? '对方报喜、续上牵挂或主动玩梗时，可以自然接一个确有依据的小细节，把重点留给对方现在的感受。'
      : '即使相识不久，也能接住对方主动续的梗或分享的后续，不擅自认定习惯或亲密关系。',
    input.publicRoom ? '群里只接在场者共同知道的话，私人经历和私下昵称不点破。' : '',
  ].filter(Boolean).join('') };
}

// The mode supplies its own authorized materials and output contract. Even a
// direct question about a past event never upgrades a room's access.
export function roomRecallInstruction(scope: RecallScope, decision?: Opportunity) {
  if (scope === 'off' || scope === 'facts') return '';
  if (scope === 'history') return decision?.instruction || '';
  const restrained = decision && decision.mode !== 'open';
  if (scope === 'story') return restrained
    ? '保留当前分支的因果，暂不借角色之口翻旧事。'
    : '只沿当前分支已发生的剧情。按每位角色亲见、听说的范围和当下关系，决定是否让一个旧细节改变动作、停顿或台词。旁白知道的事不等于人物知道，不引入场外聊天。';
  const address = '保留角色语气。称呼以本场身份为准，未明确约定时用“你”，不用私聊昵称或亲昵称呼。';
  if (restrained) return address + '尊重当下边界，旧事只影响措辞，不主动复述。仍完成本轮玩法任务和必要的证据判断。';
  if (scope === 'study') return address + '只从本课已有证据选一个相关的旧例或进步。学习者受挫时可悄悄换个例子，不翻旧错。只在有助于理解时点明联系，不根据性格或关系推断掌握程度。';
  if (scope === 'interview') return address + '可顺着本场候选人已说过的一个细节追问，避免重复盘问。场外印象不作评价依据。';
  return address + '只把本局自己可见的发言与行动作为推理依据。旧交只影响语气，不能泄露私密信息、代替本局证据或推断隐藏身份。';
}


// Use only the current private conversation. A multipart reply is one turn,
// and its wording never gets copied back into the system prompt.
export function recentRecallPattern(messages: Message[], turn: Message, actor: string) {
  let replied = false;
  let count = 0;
  let repeatedPreamble = false;
  for (let i = messages.length - 2; i >= Math.max(0, messages.length - 10); i--) {
    const m = messages[i];
    if (m.chatId !== turn.chatId || m.isDeleted || m.metadata?.withdrawal?.withdrawn) continue;
    if (turn.timestamp - m.timestamp > 30 * 60000) break;
    if (m.type === 'ai' && m.senderId === actor) {
      replied = true;
      if (!count && /^\s*(?:我还?|还)?记得/.test(m.content)) repeatedPreamble = true;
    }
    if (m.type === 'user') {
      if (!replied || m.senderId !== 'user' || !/还记得|记不记得|你记得|上次|之前|当时|后来/.test(m.content)) break;
      replied = false;
      if (++count === 2) break;
    }
  }
  return { count, repeatedPreamble };
}

export function isCasualReaction(turn?: Message) {
  if (turn?.type !== 'user' || turn.senderId !== 'user') return false;
  const current = instructions(turn.content);
  return !invitesQuestion(current) && !/[?？]|怎么办|帮我|怎么做|给我建议/.test(current);
}

// Only carry the form of the last few sends. Never copy an old line into
// instructions, or transfer one character's habit to the other speaker.
export function recentReplyHabit(messages: Message[], actor: string) {
  const turn = messages.at(-1);
  if (!turn || !isCasualReaction(turn)) return '';
  const recent = messages.slice(-9,-1).filter(m => m.type === 'ai' && m.senderId === actor
    && m.chatId === turn.chatId && !m.isDeleted && !m.metadata?.withdrawal?.withdrawn
    && m.timestamp < turn.timestamp && turn.timestamp - m.timestamp <= 1800000).slice(-3);
  const asked = recent.some(m => /[?？]|是不是|有没有|要不要|怎么样|哪[里儿]|(?:[吗么]|(?:到手|[着到过了好])没有)[呀啊呢～~。！ ]*$/.test(instructions(m.content)));
  const comforted = recent.some(m => /陪着你|陪你|我不出声|我(?:也|就|还)?在(?:呢|这儿|这里|[，。～！]|$)|辛苦了|没关系|抱抱|慢慢来|不用急|别难过|心疼/.test(instructions(m.content)));
  if (comforted && /^(?:嗯+|哦+)?[，,。～~ ]*(?:我)?(?:还在|就在|还坐|还待|还没走|没走)(?:这里|这儿|那儿|原地)?(?:坐着|待着|等着)?[呢啊呀，,。～~ ]*$/.test(turn.content.trim())) {
    return '刚回应过了。对方只是轻声应你，回一个符合你口气的应声词即可，别再说自己在场、等待或陪着。';
  }
  return (asked ? '刚问过了，让对方不用再回答。' : '')
    + (comforted ? '刚表达过关心，别换个说法重复。对方转向眼前的小事就跟着聊那件事。' : '');
}

export function directReplyReminder(messages: Message[], actor: string, explicit: boolean, mode?: Opportunity['mode'] | 'scene' | 'paraphrase',
  personality?: Pick<PersonalityParams, 'empathy' | 'assertiveness'>, pattern?: ReturnType<typeof recentRecallPattern>, pairVoice = '') {
  const turn = messages.at(-1);
  if (turn?.type !== 'user') return '';
  const voice = pairVoice || (personality && personality.assertiveness > personality.empathy + 15
    ? '按你一贯的直率劲，短句落在事实上。'
    : personality && personality.empathy > personality.assertiveness + 15
      ? '温度放在平常的措辞里，不额外安慰或拉近距离。'
      : '沿用你平常的用词和节奏。');
  if (explicit) {
    if (/回顾|复盘|总结|写信|一封信|一路走来/.test(turn.content)) return '\n' + voice + '按对方要的篇幅展开，区分亲历、听说和自己的理解。';
    const { count, repeatedPreamble } = pattern ?? recentRecallPattern(messages, turn, actor);
    const avoidRepeat = count && repeatedPreamble ? '省略表态，直接说事。' : '';
    const opening = count === 2
      ? '先直接回答结果。若只问是否发生且无法确定，只回一句简短的口语就停，省去经过、原因和上一答的尾句。'
      : count === 1
        ? '省去上一答的开头和结尾。若结果不明，只说自己记到哪一步，停在那个具体动作或想法上，别再补一句缺少后续。'
        : '从人名、物件或动作直接答起。只在需要时补半句自己的不确定。';
    return '\n对方正在问往事。' + voice + opening + avoidRepeat + '未知只说一次，不断言对方没说过。Start with the answer, skip the “I remember” preamble. No follow-up unless invited.';
  }
  if (mode === 'skip') return '';
  if (mode === 'quiet') return '\n只接眼前这一句，不带出旧事、不揣测情绪、不追问。若有明确任务就直接完成。';
  const current = instructions(turn.content);
  if (invitesQuestion(current)) {
    return '\n对方邀请你提问。就已知细节直接问一个开放问题，问完即停。不预设后续，不列选项，不用“还是”。';
  }
  if ((mode === 'scene' || mode === 'paraphrase') && /还在(?:挑|看|选|考虑|犹豫)|没(?:有)?(?:决定|想好|选好|挑好|定下来)/.test(current)) {
    return '\n这次还没决定。若确有呼应，只拿上回选了什么或做过什么接话。别编挑选过程、替对方决定、猜偏好或求证。';
  }
  if (mode === 'paraphrase') {
    return '\n' + voice + '轻松续谈时，直接拿上回独有的名字、数量或动作作话头，接一句你自己的感受。只说上回的细节，不宣布记得，不假定这次也一样。若伤感、求助或只是题材像，只接当下。';
  }
  if (mode === 'scene') {
    return '\n' + voice + '对方只是分享日常。若确实呼应，用上次独有的人名、物件或分工接住眼前这一幕，点到就好。只说当时已知的动作，不添外观、过程、感受或今天的选择。整轮只用陈述或感叹。No questions, even without a question mark.';
  }
  if (pairVoice) {
    return '\n' + voice + '只对已说的那一步作反应。到某处不代表做了什么，提到失误也不知道最后是否完成。别为玩笑或安慰补上结果、动机或外观。';
  }
  return '\n' + voice + '随口分享日常时，回一句你的反应就停。不自行补出上回、再次或后来发生的事，不用猜测式问句拉长对话。有依据且确实呼应才带一句旧细节。No questions in casual replies. Ask only if invited, clarifying a task or following up on an agreed concern.';
}
