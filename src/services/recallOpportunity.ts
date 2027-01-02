import { weighingPlans, type ChoicePerspective } from './choicePerspective';
import type { CompanionshipRuntimeTrace } from '../types/companionship';
import type { RecallScope } from './recallScope';
import type { Message } from '../types/message';
import type { InnerLifeProjection } from './innerLifeEngine';
import type { UserGuidanceIntent } from './userGuidanceIntent';

// A one-turn conversational choice, never a stable profile or a diagnosis.
export const RECALL_ASSESSMENT = '另给顶层布尔字段 holdRecall。结合最近对话，若用户在倾诉、以玩笑掩饰受挫、委婉结束话题、只想被听见，下一句主动翻旧事或逗趣可能打扰，就填 true。即使没有长期画像也可为 true。已放松、明确求解或主动邀约玩梗则填 false。不据此创建长期事件。';

export type Opportunity = { mode: 'open' | 'quiet' | 'skip'; instruction: string };

export const directConversationInitiative = '先接住对方的话。闲聊时可以主动带起话题，分享一件愿意讲的亲历、一个具体偏好，或顺着兴致当场拿个小主意。经历没说是哪天就省去日期，新想法不必有先例。给对方留话口，不靠轮番提问维持聊天。';

// Only literal instructions here. The speaker reads emotional shifts from the dialogue.
function instructions(text: string) {
  return text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu, ' ');
}

function closeTopic(text: string) {
  return /(?:别|不要|不用|不想|先不)(?:再)?(?:提起?|聊|翻|查|回忆|回顾)(?:以前|过去|之前|旧事|这些|往事|那件事|聊天记录)|不聊这些了|换个话题|不提了|别翻旧账/.test(text);
}

export function justListen(text: string) {
  return /陪我(?:坐|待|呆|静静)(?:一?会儿?)?(?:就好|就行)|陪我安静一?会|(?:别|不要|不用|先不)(?:再)?(?:说话|出声|逗我|开玩笑|拿我开涮|给建议|讲道理|追问|问我|问了|问[，。！？ ]|问$)|不想听(?:什么)?道理|只想安静|不想被(?:人|你)?当(?:成)?笑话|只想(?:跟你|和你)?分享|不太想解释|不想(?:多说|细说|展开|再聊)|(?:只想|我想|想先)(?:安静|歇|静静|休息)(?:一?会儿?|一下)|(?:只想让你|只要|就|能)听我说(?:说|完|就好|吗)/.test(text);
}

export function invitesQuestion(text: string) {
  const current = instructions(text);
  return /(?:你可以|可以主动|来|请你|轮到你|想听你|想让你)(?:主动)?问我/.test(current)
    && !/(?:别|不要|不用|不想|不准|不可以).{0,8}问我/.test(current);
}

export function isBriefReaction(turn?: Message) {
  return turn?.type === 'user' && /^(?:嗯+|哦+|好吧|好的|哈+|嘿嘿+|行吧|知道了)[啊呀呢啦～~!！。.，\s]*$/.test(turn.content.trim());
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
  if (!input.publicRoom && isBriefReaction(turn)) {
    return { mode: 'quiet', instruction: '对方只是在应声或笑。顺着当下就好，不解读笑的原因，不追问、不翻旧事，也不当作证实了你的猜测。' };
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
    return { mode: 'skip', instruction: '对方这次明确邀请你提问，只围绕指定的话题问一句，问已知部分的感受，不假定后续，不带回上个话题。' };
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
    '按最近的情绪判断。换话题或身体不舒服只接当下。倾诉时先听，旧事留心里，不评判或支招。分享和报喜就接住心情，不借职业说教，明确求助再帮忙。旧事确有呼应才提，同词或刚聊过就略过。别补动机、现场或关系。',
    familiar ? '续上牵挂或玩梗时，可接一个已知细节。' : '可续对方的梗，不假定习惯或亲密。',
    input.publicRoom ? '群里只接在场者共同知道的话，私人经历和私下昵称不点破。' : directConversationInitiative,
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

export function isCasualReaction(turn?: Message) {
  if (turn?.type !== 'user' || turn.senderId !== 'user') return false;
  const current = instructions(turn.content);
  return !invitesQuestion(current) && !/[?？]|怎么办|帮我|怎么做|给我建议/.test(current);
}

export function sharesChoice(turn?: Message) {
  if (turn?.type !== 'user') return false;
  const current = instructions(turn.content);
  return (/还在(?:挑|选)|没(?:有)?(?:选好|挑好)|[挑选买].{0,15}没(?:有)?(?:决定|定下来)|你(?:自己|会)?选(?:哪|什么|谁|.+还是)/.test(current)
    || (weighingPlans(current) && /你会|你更|换你|换作你|我在犹豫/.test(current)))
    && !/帮我|分析|建议|推荐|比较|对比|列出/.test(current);
}

export function asksRoleExperience(text: string) {
  return /你(?:自己|本人|当年|以前|那时|当时|后来)?(?:真的?|到底|究竟|有没有|是否|亲自)[^我他她你，。！？?]{0,10}(?:去过|见过|做过|经历过|用过|买过|到过|参加过|亲历)/.test(text);
}

// Evidence and persona are already in the prompt. Only clarify what this
// turn calls for, without scripting the character's words.
export function directReplyReminder(turn: Message | undefined, explicit: boolean, mode: Opportunity['mode'] | undefined,
  casual: boolean, choice?: ChoicePerspective, pairVoice = '', revisit?: 'revisit' | 'paraphrase') {
  if (turn?.type !== 'user') return '';
  if (explicit) {
    if (/回顾|复盘|总结|写信|一封信|一路走来/.test(turn.content)) return '';
    if (/只问.{0,8}原话|只(?:想知道|问).{0,8}(?:怎么说|说了什么)/.test(turn.content)) {
      return '只回答原话提到的内容，不评价是否亲历。';
    }
    return '直接说最后能确认的事，答到所问就停。只知道打算就保留打算，结果不明时承认是自己记不清。省去上轮的套话和没问的经过，别断言对方没说，不反问或催对方补充。';
  }
  if (mode !== 'open') return '';
  const current = instructions(turn.content);
  if (invitesQuestion(current)) return '对方邀请你提问。按指定内容问一句。只给话题时就问喜好，不把人物或动作写进前提，不预设后续，不追问经过或结果。';
  const preference = choice ? '你平时会留心' + choice + '。不编使用史，不替对方作主。' : '';
  if (casual && revisit === 'revisit') return pairVoice + preference + '眼前这幕让你想起上回。用上次独有的名字或物件接个话，像随口感叹。分清两次，不把旧物放进今天的场景。觉得扫兴就略过，不拿旧事追问。';
  if (casual && revisit === 'paraphrase') return pairVoice + preference + '只是有点像。贴切时随口带出上回的细节，旧人旧物只说当时，不向对方求证。敏感或拿不准就只接眼前。';
  return pairVoice + preference + (casual
    ? '随口聊你的反应。对方在倾诉就专心听，别岔到自己的事。轻松时可以聊你刚想到的点子。不反问、不重复安慰、不猜后续。' : '');
}


export function groupReplyReminder(canPass: boolean | undefined, canSplit: boolean | undefined, followingPeer: boolean, quietGroup = false, allowPrivateTime = false) {
  const silentChoice = allowPrivateTime
    ? '不发消息时，什么都不安排用 no_send，只想给自己留时间用 private_time。'
    : '返回 {"delivery":"no_send","messages":[]}。';
  if (canPass && followingPeer && quietGroup) {
    return '群里已经安静了至少六小时。上次的话留作背景，没人等你回复。此刻是你自己打开群聊。有什么你本来就想做、愿意让群友知道或想找人一起试的事吗？有就从这件事说起。没什么想说，或只是顺着上一句接话，' + silentChoice + '不编造这段时间的经历、进展或他人的意愿。';
  }
  return [
    '此刻你在群里。想说的说完就停，半句话也行，不用总结、升华或提问续场。明确要做的事直接给成品。',
    followingPeer && !canPass && '接群友的话。',
    followingPeer && '别模仿他们的句式、比喻和气泡数。兴趣不等于亲历，别为了合群编出自己也有过的事。群友的猜测和玩笑也别当往事。',
    canSplit !== false && '想想自己会在哪儿按发送。反应和补充可以分开发，想讲的也可以细说。',
    canPass && '若只是附和、换个例子重复或怕冷场，' + silentChoice,
    followingPeer && canPass && '群友的话不一定要接。此刻你自己惦记什么？有想聊的事可以直接说，不用硬找联系。对谁的话感兴趣也可以接着聊。',
  ].filter(Boolean).join('');
}
