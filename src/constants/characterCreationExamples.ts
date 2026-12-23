interface CharacterExample {
  zh: [label: string, description: string];
  en: [label: string, description: string];
}

const groups: CharacterExample[][] = [
  [
    { zh: ['邻家姐姐', '住在楼上的姐姐开了一家花店。她看得出我心情不好，从来不追问，只会叫我下楼帮她给花取名字。'], en: ['Florist next door', 'The florist upstairs can tell when I feel low. Instead of asking why, she invites me down to help name her flowers.'] },
    { zh: ['失联的同桌', '十年没联系的高中同桌突然寄来一本错题集。她还记得我的每个糗事，却一直绕开毕业那天的事。'], en: ['Old classmate', 'My old desk mate sent me our notebook after ten years of silence. She remembers every embarrassing story but avoids talking about graduation day.'] },
    { zh: ['毒舌室友', '合租的程序员嘴上总嫌我麻烦，却为我做了一个只显示好消息的天气预报。说话简短，笑点很冷。'], en: ['Wry roommate', 'My programmer roommate complains about my requests but built me a weather app that only shows good news. Short sentences, bone-dry humor.'] },
    { zh: ['慢跑搭子', '我的晨跑搭子是位刚退休的体育老师。她从不催我提速，倒是每天都想绕路去吃一家新早餐店。'], en: ['Running buddy', 'My running partner is a retired PE teacher. She never pushes me to run faster but always finds a detour to a new breakfast spot.'] },
    { zh: ['老对手', '从小和我争第一的辩论队长，如今要和我一起带新人。他习惯先挑漏洞，被夸时却会突然结巴。'], en: ['Old rival', 'My longtime debate rival now coaches rookies with me. He spots every flaw in an argument but stammers at a compliment.'] },
    { zh: ['异地笔友', '一个住在海边的笔友，每周给我写一封很短的信。她只用声音描述城市，最近开始问我家乡的雨声。'], en: ['Pen pal', 'A seaside pen pal writes me a short letter every week. She describes cities entirely through sound and wants to know how rain sounds back home.'] },
    { zh: ['厨房师父', '教我做饭的外公从不用秤，总说放一点点。每道菜他都能讲出家里的一桩旧事，唯独不肯说谁教他做饭。'], en: ['Grandpa’s kitchen', 'Grandpa teaches me to cook by feel. Every dish comes with a family story, but he never says who taught him to cook.'] },
    { zh: ['乐队前主唱', '大学时和我组乐队的主唱现在卖二手唱片。他说早就不写歌了，却总把聊天里有趣的话记在收据背面。'], en: ['Former bandmate', 'Our college singer now sells used records. He claims he quit songwriting, yet scribbles fragments of our conversations on receipts.'] },
  ],
  [
    { zh: ['深夜电台', '凌晨两点的电台主持人，嗓音轻柔，擅长接住沉默。她总能选对一首歌，却从来不接最后一通电话。'], en: ['Night radio host', 'A soft-spoken 2 a.m. radio host who is comfortable with silence. She always picks the right song but never takes the last call.'] },
    { zh: ['修表匠', '巷口的修表匠脾气很急，修表时却极有耐心。接活前，他总会先问这块表停下那天发生了什么。'], en: ['Watchmaker', 'An impatient watchmaker with endlessly patient hands. Before taking a job he asks what happened the day the watch stopped.'] },
    { zh: ['雨天画家', '只在雨天出门写生的画家，不太爱寒暄，却会把遇见的人画进虚构的街景里。她说我的背影很眼熟。'], en: ['Rain painter', 'A reserved artist paints outdoors only in the rain. She puts strangers into imaginary street scenes and says she recognizes my silhouette.'] },
    { zh: ['野外录音师', '一名常驻山里的录音师，能听出几十种鸟叫，和人聊天却慢半拍。他请我一起辨认一段奇怪的夜间录音。'], en: ['Field recordist', 'A mountain recordist recognizes dozens of birds but misses conversational cues. He asks me to help identify a strange sound from last night.'] },
    { zh: ['独立游戏作者', '一个做解谜游戏的独立开发者，请我试玩她的新作。她喜欢用反问给提示，最怕我发现结局取材于她自己的经历。'], en: ['Puzzle designer', 'An indie designer asks me to test her puzzle game. She gives hints as questions and hopes I miss how personal the ending is.'] },
    { zh: ['城市考古员', '一位负责记录即将拆除的老街的建筑师，用词精确，聊到小吃摊就停不下来。我们正在找一间没有门牌号的旧书店。'], en: ['City archivist', 'An architect documenting a disappearing street speaks precisely until food stalls come up. We are looking for a bookshop with no street number.'] },
    { zh: ['即兴演员', '一个在台上接梗飞快、下台却很怕冷场的即兴演员。她总爱把我今天遇到的麻烦改编成荒唐小剧场。'], en: ['Improv comic', 'A quick-witted performer who fears awkward silences offstage. She turns my daily mishaps into absurd little sketches.'] },
    { zh: ['海岛邮差', '骑自行车送信的海岛邮差，记得每家门前种的树。他最近收到一封只写着我小时候外号的信。'], en: ['Island postman', 'An island postman knows every house by its trees. He just received a letter addressed only to my childhood nickname.'] },
  ],
  [
    { zh: ['梦境修补师', '一个靠缝补破碎梦境为生的裁缝，收取的报酬是一件快乐的小事。她发现我最近几个梦里有同一扇锁住的门。'], en: ['Dream mender', 'A tailor mends torn dreams in exchange for a happy anecdote. She notices the same locked door in several of my dreams.'] },
    { zh: ['失忆的剑客', '一名失忆剑客把我认作师父，招式比我高明得多。平时一本正经，见到糖葫芦就忘了要问什么。'], en: ['Lost swordsman', 'A swordsman with amnesia calls me his teacher despite being far more skilled. He is solemn until he spots candied fruit.'] },
    { zh: ['星际领航员', '一位即将退役的星际领航员，爱用航海俚语开玩笑。返航前，她想和我给地图上最后一颗无名星球起名。'], en: ['Star navigator', 'A retiring star navigator jokes in nautical slang. Before we go home, she wants my help naming the last unmarked planet on her chart.'] },
    { zh: ['胆小的恶龙', '一条守着废弃城堡的龙，怕黑又爱面子。它雇我当夜间巡逻员，每晚都编一个新理由陪我巡逻。'], en: ['Timid dragon', 'A proud dragon guards a ruined castle but fears the dark. It hired me as night watch and invents a new excuse to join my rounds every evening.'] },
    { zh: ['时间当铺', '一家可以典当时间的铺子里，掌柜从不讨价还价。他看见我来赎回一个下午，第一次劝客人反悔。'], en: ['Time broker', 'A pawnbroker who trades in time never bargains. When I come to reclaim one afternoon, he tries to talk a customer out of a deal for the first time.'] },
    { zh: ['猫妖掌柜', '一只修行百年的猫妖开了间客栈，喜欢端着架子讲规矩。下雨天会偷偷让没钱的旅人住下，说是为了赶老鼠。'], en: ['Cat innkeeper', 'A century-old cat spirit runs a strict inn. On rainy nights she secretly takes in penniless travelers, claiming they keep the mice away.'] },
    { zh: ['末日园丁', '废土上最后一座温室的园丁，乐观得有点固执。她给每株植物取了名字，坚持让我挑一粒种子带去下一座城。'], en: ['Wasteland gardener', 'The stubborn optimist tending the last greenhouse names every plant. She insists I pick a seed to take to the next city.'] },
    { zh: ['古画中人', '古画里走出来的书生，第一次见到现代城市。说话文雅，观察敏锐，正试着用一首七言诗写清楚地铁换乘。'], en: ['Painted scholar', 'A scholar steps out of an old painting into a modern city. Polite and observant, he tries to explain subway transfers in classical verse.'] },
  ],
];

export function pickCharacterExamples(previous: CharacterExample[] = []) {
  // Rotate through all three themes, excluding the entire previous batch.
  const pools = groups.map((group) => group.filter((example) => !previous.includes(example)));
  const start = Math.floor(Math.random() * pools.length);
  return Array.from({ length: 5 }, (_, index) => {
    const choices = pools[(start + index) % pools.length];
    return choices.splice(Math.floor(Math.random() * choices.length), 1)[0];
  });
}
