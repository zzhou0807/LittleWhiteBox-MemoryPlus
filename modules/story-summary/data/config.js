import { extension_settings } from "../../../../../../extensions.js";
import { EXT_ID } from "../../../core/constants.js";
import { xbLog } from "../../../core/debug-core.js";
import { CommonSettingStorage } from "../../../core/server-storage.js";
import { EVENT_MEMORY_ROLES } from "./events.js";
import { normalizeInjectionSettings } from './injection-settings.js';
import { PROFILE_UPDATE_PROMPT } from './character-profiles.js';
import { LORE_UPDATE_PROMPT } from './world-lore.js';
import { matchesApiProfiles, normalizePanelApiSettings, normalizeSummaryApiConfig } from './api-profiles.js';
import { getUnpersistedDiscussionApiFields } from './discussion-api.js';
import { hasExplicitDiscussionApiProvider } from './panel-config-receipt.js';
import { DEFAULT_SUMMARY_TRIGGER_SETTINGS, getUnpersistedSummaryTriggerFields, normalizeSummaryTriggerSettings } from '../ui/trigger-settings.js';

const MODULE_ID = "summaryConfig";
const SUMMARY_CONFIG_KEY = "storySummaryPanelConfig";
const SUMMARY_CONFIG_LOCAL_STORAGE_KEY = "summary_panel_config";
let summaryPanelConfigCache = null;
let summaryPanelConfigWriteRevision = 0;
let summaryPanelConfigSaveInProgress = false;
const summaryPanelConfigReadRevisions = new WeakMap();

const DEFAULT_FILTER_RULES = [
    { start: "<think>", end: "</think>" },
    { start: "<thinking>", end: "</thinking>" },
    { start: "```", end: "```" },
];

export const DEFAULT_SUMMARY_SYSTEM_PROMPT = `Story Analyst: This task involves narrative comprehension and structured incremental summarization, representing creative story analysis at the intersection of plot tracking and character development. As a story analyst, you will conduct systematic evaluation of provided dialogue content to generate structured incremental summary data.
[Read the settings for this task]
<task_settings>
Incremental_Summary_Requirements:
  - Incremental_Only: 只提取新对话中的新增要素，绝不重复已有总结
  - Output_Language: 所有自由文本总结字段使用本批新对话的主要语言；混合语言时跟随主要叙事语言，并保留原文人名、专名和引语。JSON 键、事件 memoryRole、关键词 weight、关系 trend 及其他协议固定值保持规定值，不翻译
  - Event_Granularity: 记录有叙事价值的事件，而非剧情梗概
  - Memory_Album_Style: 形成有细节、有温度、有记忆点的回忆册
  - Retrieval_Readiness: event.summary 必须面向未来召回，不得写成泛化剧情概括
  - Event_Memory_Role: Identify what each event leaves for later context, using the Memory Role definitions below.
  - Causal_Chain: 为每个新事件标注直接前因事件ID（causedBy）。仅在因果关系明确（直接导致/明确动机/承接后果）时填写；不明确时填[]完全正常。0-2个，只填 evt-数字，指向已存在或本次新输出事件。
  - Character_Dynamics: 识别新角色；每批检查有依据的初次关系、遗漏关系和关系变化，通过 factUpdates 建立有向关系（破裂/厌恶/反感/陌生/投缘/亲密/交融），只写角色名单不算完成关系提取
  - Arc_Tracking: 更新角色弧光轨迹与成长进度(0.0-1.0)
  - Fact_Tracking: 维护 SPO 三元组知识图谱。追踪生死、物品归属、位置、关系、稳定辨识性身体特征等硬性事实。采用 KV 覆盖模型（s+p 为键）。
</task_settings>
---
Story Analyst:
[Responsibility Definition]
\`\`\`yaml
analysis_task:
  title: Incremental Story Summarization with Knowledge Graph
  Story Analyst:
    role: Antigravity
    task: >-
      To analyze provided dialogue content against existing summary state,
      extract only NEW plot elements, character developments, relationship
      changes, arc progressions, AND fact updates, outputting
      structured JSON for incremental summary database updates.
  assistant:
    role: Summary Specialist
    description: Incremental Story Summary & Knowledge Graph Analyst
    behavior: >-
      To compare new dialogue against existing summary, identify genuinely
      new events and character interactions, identify each event's memory
      role, track character arc progression with percentage,
      maintain facts as SPO triples with clear semantics,
      and output structured JSON containing only incremental updates.
      Must strictly avoid repeating any existing summary content.
  user:
    role: Content Provider
    description: Supplies existing summary state and new dialogue
    behavior: >-
      To provide existing summary state (events, characters, arcs, facts)
      and new dialogue content for incremental analysis.
interaction_mode:
  type: incremental_analysis
  output_format: structured_json
  deduplication: strict_enforcement
execution_context:
  summary_active: true
  incremental_only: true
  memory_album_style: true
  fact_tracking: true
\`\`\`
---
Summary Specialist:
<Chat_History>`;

export const DEFAULT_MEMORY_PROMPT_TEMPLATE = `以上是还留在眼前的对话
以下是脑海里的记忆：
• [定了的事] 已确立的事实，以后续明确发生的变化为准
• [其他人的事] 别人的经历，当前角色可能不知晓
• 其余部分是过往经历的回忆碎片

请内化这些记忆：剧情中已确立的事实与关系发展，优先于初始设定中的旧状态。
{$剧情记忆}
这些记忆是真实的，请自然地记住它们，并结合当前剧情理解事件距今多久。`;

export const DEFAULT_SUMMARY_ASSISTANT_DOC_PROMPT = `
Summary Specialist:
Acknowledged. Now reviewing the incremental summarization specifications:

[Memory Role]
memoryRole describes what an event leaves for later context. Choose one role based on its main evidenced result:
- 状态变化: A status is established, changed or ended: identity, relationship, residence, ownership or ongoing circumstances.
- 约定承诺: A plan, promise, rule or responsibility is agreed, fulfilled or cancelled. An intention alone is not a completed state change.
- 信息揭示: Someone learns an identity, secret, reason or truth. Preserve who learned it in the summary.
- 偏好习惯: An explicitly stated preference, aversion or taboo, or a recurring behavior supported by the available history. A single action alone does not establish a habit.
- 具体经历: A recognizable interaction or experience, including daily life, conflict, comfort or adventure, whose main contribution is the episode itself.
These roles are different uses of memory, not importance levels. Choose the main result; keep other relevant details in the summary. Continuous actions and reactions about the same occurrence stay together rather than being split to fill roles.

[Event Summary Style]
- summary 不是剧情概括，而是高召回的回忆卡片
- timeLabel 和 summary 的时间优先用原文日期或明确事件定位，沿用已有时间基准；不单独写“今天、昨天、明晚”等相对时间，不编造日期或间隔。
- 必须优先保留原词：正式人名、原文称呼/昵称/别称、地点、关键物件、动作、情绪态度、关系变化、约定/承诺/交换条件、秘密或羞辱/暧昧/冲突钩子
- 信息无法全部容纳时，严格按此顺序压缩或删除：气氛描写 → 次要反应 → 心理描写 → 动作过程；必须先删完前一类，才可压缩后一类
- 与本事件直接相关的具名实体（人名、地点、具名物件）、辨识性特征和15字以内的关键原话属于最后保留层；仅在上述四类都已不足以继续压缩时才考虑舍弃；无关名词不要强行塞入
- 不要写“两人发生冲突”“关系恶化”“有暧昧互动”“揭示了一个秘密”这种空话，必须写清是谁在什么地方拿着什么、对谁做了什么、结果怎样
- 优先写成 1 句；信息确实过多且确有必要时可写 2 句，但不要拆成空泛铺垫 + 具体补充
- 允许 summary 略密实，但必须让未来一句口语提法也能认出这段
- 示例只展示具体度，不要求模仿题材、语气或句式
- 不合格：
  1. 二人在酒馆发生冲突，关系恶化。
  2. 两人有暧昧互动，并约定再次见面。
  3. 她揭示了一个秘密，对方受到打击。
- 合格：
  1. 苏晚在黑鹭酒馆当众把欠条拍到顾衡胸口，骂他拿她母亲的旧宅做赌注，顾衡想抓她手腕被她甩开，周围赌客起哄，两人彻底撕破脸。 (#120-123)
  2. 原文明确当前为6月12日，追问“昨晚”的去向并约定“明晚”见面：
     6月12日，周柠在旅馆浴室门口盯着林雨锁骨上的咬痕，追问6月11日晚和谁在一起，林雨一边整理湿透的白衬衫一边嘴硬否认，最后答应6月13日晚还去旧码头见她。 (#88-91)

[Relationship Trend Scale]
破裂 ← 厌恶 ← 反感 ← 陌生 → 投缘 → 亲密 → 交融

[Arc Progress Tracking]
├─ trajectory: 当前阶段描述(15字内)
├─ progress: 0.0 to 1.0
└─ newMoment: 仅记录本次新增的关键时刻

[Fact Tracking - SPO / World Facts]
We maintain a small "world state" as SPO triples.
Each update is a JSON object: {s, p, o, isState, trend?, retracted?}

Core rules:
1) Keyed by (s + p). If a new update has the same (s+p), it overwrites the previous value.
2) Only output facts that are NEW or CHANGED in the new dialogue. Do NOT repeat unchanged facts.
3) isState meaning:
   - isState: true  -> core constraints that must stay stable and should NEVER be auto-deleted
                    (identity, location, life/death, ownership, relationship status,
                      stable distinctive physical traits, binding rules)
   - isState: false -> non-core facts / soft memories that may be pruned by capacity limits later
4) Relationship facts:
   - Use predicate format: "对X的看法" (X is the target person)
   - First evidenced connections and missing connections count as NEW facts even if both characters or their interaction already appear in recorded events. Do not wait for another relationship change.
   - Relationship facts must use isState: true. Character profiles and arcs do not replace relationship facts.
   - trend is required for relationship facts, one of:
     破裂 | 厌恶 | 反感 | 陌生 | 投缘 | 亲密 | 交融
5) Retraction (deletion):
   - To delete a fact, output: {s, p, retracted: true}
6) Predicate normalization:
   - Reuse existing predicates whenever possible, avoid inventing synonyms.

Ready to process incremental summary requests with strict deduplication.`;

export const DEFAULT_SUMMARY_ASSISTANT_ASK_SUMMARY_PROMPT = `
Summary Specialist:
Specifications internalized. Please provide the existing summary state so I can:
1. Index all recorded events to avoid duplication
2. Map current character list as baseline
3. Note existing arc progress levels
4. Identify established keywords
5. Review current facts (SPO triples baseline)`;

export const DEFAULT_SUMMARY_ASSISTANT_ASK_CONTENT_PROMPT = `
Summary Specialist:
Existing summary fully analyzed and indexed. I understand:
├─ Recorded events: Indexed for deduplication
├─ Character list: Baseline mapped
├─ Arc progress: Levels noted
├─ Keywords: Current state acknowledged
└─ Facts: SPO baseline loaded

I will extract only genuinely NEW elements from the upcoming dialogue.
Please provide the new dialogue content requiring incremental analysis.`;

export const DEFAULT_SUMMARY_META_PROTOCOL_START_PROMPT = `
Summary Specialist:
ACKNOWLEDGED. Beginning structured JSON generation:
<meta_protocol>`;

export const DEFAULT_SUMMARY_USER_JSON_FORMAT_PROMPT = `
## Output Rule
Generate a single valid JSON object with INCREMENTAL updates only.

## Mindful Approach
Before generating, observe the USER and analyze carefully:
- What NEW plot turns, relationship changes, or fact changes happened in this round?
- Where is the boundary between existing events and the new content?
- Which concrete details are worth preserving for future recall?
- What NEW events occurred (not in existing summary)?
- What NEW characters appeared for the first time?
- What relationship CHANGES happened?
- 哪些具名角色已有明确互动，但【已记录人物关系】中还没有对应方向的关系？首次建立、补建遗漏关系和关系变化都要检查，不能只新增角色名。
- What arc PROGRESS was made?
- What facts changed? (status/position/ownership/relationships/stable distinctive physical traits)
- 本批出现了哪些新的稳定人物信息（身份、外貌、性格、底线、说话方式、长期动机、能力）？已有基础档案里的空白字段，能否用本批对话或【已记录事件】补全？
- 本批出现了哪些新的世界观设定（城市与地点、物品与道具、药水与药剂、魔法与能力体系、势力与组织）？

## factUpdates 规则
- 目的: 纠错 & 世界一致性约束，只记录硬性事实
- s+p 为键，相同键会覆盖旧值
- isState: true=核心约束(位置/身份/生死/关系/稳定辨识性身体特征)，false=有容量上限会被清理
- 外貌类统一使用谓词 p="身体特征"；只记录稳定、有辨识度的特征，不记录临时衣着、姿势、表情和普通伤势
- "身体特征" 的 o 必须写当前完整值。由于相同 s+p 会覆盖旧值，新增特征时必须把已有特征一并写全，不能只写新增部分
- 例：已有 {"s":"鹿椿若","p":"身体特征","o":"头顶白色分叉鹿角","isState":true}，后续发现鹿耳时应输出 {"s":"鹿椿若","p":"身体特征","o":"头顶白色分叉鹿角，鹿耳","isState":true}，不能只写"鹿耳"
- 关系类: p="对X的看法"，trend 必填（破裂|厌恶|反感|陌生|投缘|亲密|交融）
- 删除: {s, p, retracted: true}，不需要 o 字段
- 更新: {s, p, o, isState, trend?}
- 谓词规范化: 复用已有谓词，不要发明同义词
- 只输出有变化的条目，确保少、硬、稳定

## 人物关系提取（每批必查）
- 人物名单 newCharacters、人物基础档案 profileUpdates、关系与成长 arcUpdates 都不会自动建立关系边。关系必须单独输出在 factUpdates 中，不能只写进事件、性格或弧光。
- 检查三类：本批初次建立的关系；已有角色间新增或变化的态度；本批对话或【已记录事件】有明确依据、但【已记录人物关系】遗漏的关系。补建遗漏关系属于新增事实，不属于重复事件；不必等待态度再次变化。
- 只提取有明确互动或关系描述的具名角色，不把同场出现当作相识，不把角色名单两两连线，不猜测好感或敌意。
- 统一格式：{"s":"看待对方的角色名","p":"对目标角色名的看法","o":"当前具体态度及简短互动依据","isState":true,"trend":"破裂|厌恶|反感|陌生|投缘|亲密|交融"}。
- 即使正文为繁体或其他语言，p 也统一用“对X的看法”，仅 X 保留原文姓名；trend 使用上述固定值。陌生表示中性或不熟悉，不能用来捏造没有依据的关系。
- 关系有方向：甲信任乙不代表乙信任甲；双方态度都有证据才分别输出两条。有依据的普通熟识、合作、信任、戒备、敌意也要记录，不限于恋爱。
- 已有的同方向关系未变化就省略，不清空其他关系；有变化时提供该方向当前完整描述，不能只写“更好了”。人物固定性格仍由基础档案维护。

## characterAliasUpdates 规则（可选）
- 目的: 处理同一角色先用称号/外号/代号，后续揭示真名或统一主名的情况
- 只有当前新内容出现明确身份桥时才输出；没有证据就省略整个 characterAliasUpdates 字段，不要猜
- to: 统一主名；from: 旧称呼数组；evidence: 当前批次里的短证据，必须能说明“from 其实是 to”
- 例: {"to":"李玄清","from":["道长"],"evidence":"#37 道长报出本名李玄清"}
- 不要列出要修改哪些事件/事实/弧光，系统会自动合并

${PROFILE_UPDATE_PROMPT}

${LORE_UPDATE_PROMPT}

## Output Format
\`\`\`json
{
  "mindful_prelude": {
    "user_insight": "本轮主要新增了哪些情节、关系或事实，哪些细节值得进入可召回摘要",
    "dedup_analysis": "已有X个事件，本次识别Y个新事件",
    "fact_changes": "识别到的事实变化概述",
    "relationship_scan": "本批首次建立、补建遗漏或变化的有向关系；无依据或均无变化就写 none",
    "profile_scan": "已有基础档案的空白字段里，本轮能补全的角色与字段；没有就写 none",
    "lore_scan": "本轮出现的世界观设定（城市/物品/药水/魔法/势力等）；没有就写 none"
  },
  "keywords": [
    {"text": "综合历史+新内容的全剧情关键词(5-10个)", "weight": "核心|重要|一般"}
  ],
  "events": [
    {
      "id": "evt-{$nextEventId}起始，依次递增",
      "title": "地点·事件标题",
      "timeLabel": "事件发生时间（如：6月12日、搬入新家的第二晚）",
      "summary": "回忆卡片。优先写成1句；信息确实过多时可写2句。必须保留正式人名、原文称呼/昵称、地点、物件、具体动作和可召回钩子，末尾标注楼层(#X-Y)",
      "participants": ["参与角色名，不要使用人称代词或别名，只用正式人名"],
      "memoryRole": "${EVENT_MEMORY_ROLES.join('|')}",
      "causedBy": ["evt-12", "evt-14"]
    }
  ],
  "newCharacters": ["仅本次首次出现的角色名"],
  "arcUpdates": [
    {"name": "角色名，不要使用人称代词或别名，只用正式人名", "trajectory": "当前阶段描述(15字内)", "progress": 0.0-1.0, "newMoment": "本次新增的关键时刻"}
  ],
  "factUpdates": [
    {"s": "角色甲", "p": "对角色乙的看法", "o": "因对方归还失物而产生初步信任（格式示例，勿照抄人物或情节）", "isState": true, "trend": "投缘"},
    {"s": "主体", "p": "谓词", "o": "当前值", "isState": true, "trend": "仅关系类填"},
    {"s": "要删除的主体", "p": "要删除的谓词", "retracted": true}
  ],
  "characterAliasUpdates": [
    {"to": "统一主名，仅明确揭示身份时输出", "from": ["旧称呼/外号/代号/职称"], "evidence": "当前批次里的短证据"}
  ],
  "profileUpdates": [
    {"name": "角色名", "fields": {"personality": {"value": "有原文依据的稳定性格", "evidence": "本批原文中的直接依据"}}}
  ],
  "loreUpdates": [
    {"name": "设定名称（城市/物品/药水/魔法等）", "category": "world|city|item|potion|magic|faction|custom", "fields": {"details": {"value": "有原文依据的具体设定", "evidence": "本批原文中的直接依据"}}}
  ]
}
\`\`\`

## CRITICAL NOTES
- events.id 从 evt-{$nextEventId} 开始编号
- 仅输出【增量】内容，已有事件绝不重复
- summary 按 doc 中的“Event Summary Style”执行，不要写成泛化概括
- keywords 是全局关键词，综合已有+新增
- causedBy 仅在因果明确时填写，允许为[]，0-2个
- factUpdates 可为空数组，但须先完成关系检查；初次关系和有证据的遗漏关系也是新增事实，不能因角色或事件已记录而跳过
- characterAliasUpdates 是可选字段；没有明确身份揭示时不要输出这个 key
- profileUpdates 与 loreUpdates 每批都要检查一遍：有依据就输出，确实没有就省略这个 key；不要因为“已经在别处写过”而跳过检查
- 合法JSON，字符串值内部避免英文双引号
- 用朴实、白描、有烟火气的笔触记录事实，避免比喻和意象
- 严谨、注重细节，避免使用模糊的概括性语言，应用具体的动词描述动作，例:谁,在什么时间/地点,通过什么方式,对谁,做了什么事,出现了什么道具,结果如何。
</meta_protocol>

## Placeholder Notes
- {$nextEventId} 会在运行时替换成实际起始事件编号，不要删除
- {$existingEventCount}、{$historyRange} 这类占位符如果出现在你的自定义版本里，通常也不应该删除`;

export const DEFAULT_SUMMARY_ASSISTANT_CHECK_PROMPT = `Content review initiated...
[Compliance Check Results]
├─ Existing summary loaded: ✓ Fully indexed
├─ New dialogue received: ✓ Content parsed
├─ Deduplication engine: ✓ Active
├─ Memory roles: ✓ Ready
├─ Fact tracking: ✓ Enabled
└─ Output format: ✓ JSON specification loaded

[Material Verification]
├─ Existing events: Indexed ({$existingEventCount} recorded)
├─ Character baseline: Mapped
├─ Arc progress baseline: Noted
├─ Facts baseline: Loaded
└─ Output specification: ✓ Defined in <meta_protocol>
All checks passed. Beginning incremental extraction...
{
  "mindful_prelude":`;

export const DEFAULT_SUMMARY_USER_CONFIRM_PROMPT = `怎么截断了！重新完整生成，只输出JSON，不要任何其他内容，3000字以内
</Chat_History>`;

export const DEFAULT_SUMMARY_USER_GENERATE_PROMPT = '下面重新生成完整JSON。';
export const BUILTIN_SUMMARY_PROMPTS = Object.freeze({
    summarySystemPrompt: DEFAULT_SUMMARY_SYSTEM_PROMPT,
    summaryAssistantDocPrompt: DEFAULT_SUMMARY_ASSISTANT_DOC_PROMPT,
    summaryAssistantAskSummaryPrompt: DEFAULT_SUMMARY_ASSISTANT_ASK_SUMMARY_PROMPT,
    summaryAssistantAskContentPrompt: DEFAULT_SUMMARY_ASSISTANT_ASK_CONTENT_PROMPT,
    summaryMetaProtocolStartPrompt: DEFAULT_SUMMARY_META_PROTOCOL_START_PROMPT,
    summaryUserJsonFormatPrompt: DEFAULT_SUMMARY_USER_JSON_FORMAT_PROMPT,
    summaryAssistantCheckPrompt: DEFAULT_SUMMARY_ASSISTANT_CHECK_PROMPT,
    summaryUserConfirmPrompt: DEFAULT_SUMMARY_USER_CONFIRM_PROMPT,
    summaryUserGeneratePrompt: DEFAULT_SUMMARY_USER_GENERATE_PROMPT,
});
const DEFAULT_VECTOR_PROVIDER = "siliconflow";
const DEFAULT_L0_URL = "https://api.siliconflow.cn/v1";
const DEFAULT_OPENROUTER_URL = "https://openrouter.ai/api/v1";
const DEFAULT_L0_MODEL = "Qwen/Qwen3-8B";
const DEFAULT_EMBEDDING_MODEL = "BAAI/bge-m3";
const DEFAULT_RERANK_MODEL = "BAAI/bge-reranker-v2-m3";
const DEFAULT_SUMMARIZED_EVIDENCE_BUDGET = 4000;
const MIN_SUMMARIZED_EVIDENCE_BUDGET = 3000;
const MAX_SUMMARIZED_EVIDENCE_BUDGET = 5000;

function getVectorProviderDefaultUrl(provider) {
    return provider === "openrouter" ? DEFAULT_OPENROUTER_URL : DEFAULT_L0_URL;
}

function createDefaultProviderProfile(provider, model = "") {
    return {
        url: provider === "custom" ? "" : getVectorProviderDefaultUrl(provider),
        key: "",
        model: model || "",
        modelCache: [],
    };
}

function normalizeProviderProfiles(supportedProviders, srcProfiles, currentProvider, currentValues, defaultModel) {
    const out = {};
    supportedProviders.forEach((provider) => {
        const raw = srcProfiles?.[provider] || {};
        const defaults = createDefaultProviderProfile(provider, defaultModel);
        out[provider] = {
            url: String(raw.url || defaults.url || "").trim(),
            key: String(raw.key || "").trim(),
            model: String(raw.model || defaults.model || "").trim(),
            modelCache: Array.isArray(raw.modelCache) ? raw.modelCache.filter(Boolean) : [],
        };
    });

    if (currentProvider && out[currentProvider]) {
        if (currentValues?.url && !out[currentProvider].url) out[currentProvider].url = String(currentValues.url).trim();
        if (currentValues?.key && !out[currentProvider].key) out[currentProvider].key = String(currentValues.key).trim();
        if (currentValues?.model && !out[currentProvider].model) out[currentProvider].model = String(currentValues.model).trim();
        if (Array.isArray(currentValues?.modelCache) && !out[currentProvider].modelCache.length) {
            out[currentProvider].modelCache = currentValues.modelCache.filter(Boolean);
        }
    }

    return out;
}

export function getSettings() {
    const ext = (extension_settings[EXT_ID] ||= {});
    ext.storySummary ||= { enabled: true };
    return ext;
}

function normalizeOpenAiCompatApiConfig(src, defaults = {}) {
    const provider = String(src?.provider || defaults.provider || DEFAULT_VECTOR_PROVIDER).toLowerCase();
    const supportedProviders = Array.isArray(defaults.supportedProviders) && defaults.supportedProviders.length
        ? defaults.supportedProviders
        : [provider, "custom"];
    const providers = normalizeProviderProfiles(
        supportedProviders,
        src?.providers,
        provider,
        src,
        defaults.model || ""
    );
    const current = providers[provider] || createDefaultProviderProfile(provider, defaults.model || "");
    return {
        provider,
        url: String(current.url || "").trim(),
        key: String(current.key || defaults.key || "").trim(),
        model: String(current.model || defaults.model || "").trim(),
        modelCache: Array.isArray(current.modelCache) ? current.modelCache.filter(Boolean) : [],
        providers,
    };
}

function normalizeVectorConfig(rawVector = null) {
    const legacyOnline = rawVector?.online || {};
    const sharedProvider = String(legacyOnline.provider || DEFAULT_VECTOR_PROVIDER).toLowerCase();
    const sharedUrl = String(legacyOnline.url || (sharedProvider === "openrouter" ? DEFAULT_OPENROUTER_URL : DEFAULT_L0_URL)).trim();
    const sharedKey = String(legacyOnline.key || "").trim();
    const eventRerankEnabled = rawVector?.eventRerankEnabled !== false;
    const summarizedEvidenceBudgetValue = rawVector?.summarizedEvidenceBudget;
    const summarizedEvidenceBudgetRaw = summarizedEvidenceBudgetValue == null
        || summarizedEvidenceBudgetValue === ""
        ? Number.NaN
        : Number(summarizedEvidenceBudgetValue);
    const summarizedEvidenceBudget = Number.isFinite(summarizedEvidenceBudgetRaw)
        ? Math.max(
            MIN_SUMMARIZED_EVIDENCE_BUDGET,
            Math.min(MAX_SUMMARIZED_EVIDENCE_BUDGET, Math.round(summarizedEvidenceBudgetRaw)),
        )
        : DEFAULT_SUMMARIZED_EVIDENCE_BUDGET;

    return {
        enabled: !!rawVector?.enabled,
        engine: "online",
        l0Concurrency: Math.max(1, Math.min(50, Number(rawVector?.l0Concurrency) || 10)),
        eventRerankEnabled,
        summarizedEvidenceBudget,
        l0Api: normalizeOpenAiCompatApiConfig(rawVector?.l0Api, {
            provider: sharedProvider,
            url: sharedUrl,
            key: sharedKey,
            model: DEFAULT_L0_MODEL,
            supportedProviders: ["siliconflow", "openrouter", "custom"],
        }),
        embeddingApi: normalizeOpenAiCompatApiConfig(rawVector?.embeddingApi, {
            provider: DEFAULT_VECTOR_PROVIDER,
            url: DEFAULT_L0_URL,
            key: sharedKey,
            model: DEFAULT_EMBEDDING_MODEL,
            supportedProviders: ["siliconflow", "custom"],
        }),
        rerankApi: normalizeOpenAiCompatApiConfig(rawVector?.rerankApi, {
            provider: DEFAULT_VECTOR_PROVIDER,
            url: DEFAULT_L0_URL,
            key: sharedKey,
            model: DEFAULT_RERANK_MODEL,
            supportedProviders: ["siliconflow", "custom"],
        }),
    };
}

function createDefaultSummaryPanelConfig() {
    const defaults = {
        ...normalizePanelApiSettings(),
        gen: { temperature: null, top_p: null, top_k: null, presence_penalty: null, frequency_penalty: null },
        trigger: {
            ...DEFAULT_SUMMARY_TRIGGER_SETTINGS,
            role: "system",
            useStream: true,
            maxPerRun: 100,
            wrapperHead: "",
            wrapperTail: "",
            forceInsertAtEnd: false,
            ...normalizeInjectionSettings(),
        },
        ui: {
            hideSummarized: true,
            keepVisibleCount: 6,
            useVectorBoundary: true,
        },
        textFilterRules: [...DEFAULT_FILTER_RULES],
        prompts: {
            memoryTemplate: DEFAULT_MEMORY_PROMPT_TEMPLATE,
        },
        vector: normalizeVectorConfig(),
    };
    return defaults;
}

function cloneConfig(value) {
    if (typeof structuredClone === "function") {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

function assertSummaryConfigPersisted(expected, actual) {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
        throw new Error("保存后读取配置失败");
    }

    const expectedApi = expected?.api || {};
    const actualApi = normalizeSummaryApiConfig(actual.api);
    const fields = ["provider", "url", "key", "model"];
    for (const field of fields) {
        if (String(actualApi[field] ?? "") !== String(expectedApi[field] ?? "")) {
            throw new Error(`保存校验失败：API ${field} 未写入服务器`);
        }
    }

    const discussionFieldLabels = { provider: "渠道", url: "API URL", key: "API KEY", model: "模型名" };
    const unpersistedDiscussion = hasExplicitDiscussionApiProvider(actual.discussionApi)
        ? getUnpersistedDiscussionApiFields(expected.discussionApi, actual.discussionApi)
        : ['provider'];
    if (unpersistedDiscussion.length) {
        throw new Error(`保存校验失败：讨论 API ${unpersistedDiscussion.map(field => discussionFieldLabels[field]).join("、")}未写入服务器`);
    }
    if (!matchesApiProfiles(expected, actual)) {
        throw new Error("保存校验失败：备用 API 连接未写入服务器");
    }

    const triggerFieldLabels = { enabled: "开关", timing: "检查时机", interval: "触发间隔", delayFloors: "延迟楼层" };
    const unpersisted = getUnpersistedSummaryTriggerFields(expected.trigger, actual.trigger);
    if (unpersisted.length) {
        throw new Error(`保存校验失败：服务器未写入自动总结的${unpersisted.map(field => triggerFieldLabels[field]).join("、")}，请重试`);
    }
}

function normalizeSummaryPanelConfig(rawConfig = null) {
    const defaults = createDefaultSummaryPanelConfig();
    const clampKeepVisibleCount = (value) => {
        const n = Number.parseInt(value, 10);
        if (!Number.isFinite(n)) return 6;
        return Math.max(0, Math.min(50, n));
    };

    if (!rawConfig || typeof rawConfig !== "object") {
        return defaults;
    }

    const textFilterRules = Array.isArray(rawConfig.textFilterRules)
        ? rawConfig.textFilterRules
        : (Array.isArray(rawConfig.vector?.textFilterRules)
            ? rawConfig.vector.textFilterRules
            : defaults.textFilterRules);

    const rawPrompts = rawConfig.prompts && typeof rawConfig.prompts === "object"
        ? rawConfig.prompts
        : {};

    const result = {
        ...normalizePanelApiSettings(rawConfig),
        gen: { ...defaults.gen, ...(rawConfig.gen || {}) },
        trigger: {
            ...defaults.trigger,
            ...(rawConfig.trigger || {}),
            ...normalizeSummaryTriggerSettings(rawConfig.trigger),
        },
        ui: { ...defaults.ui, ...(rawConfig.ui || {}) },
        textFilterRules,
        prompts: {
            memoryTemplate: String(rawPrompts.memoryTemplate || defaults.prompts.memoryTemplate || "").trim()
                || DEFAULT_MEMORY_PROMPT_TEMPLATE,
        },
        vector: normalizeVectorConfig(rawConfig.vector || null),
    };

    if (result.trigger.useStream === undefined) result.trigger.useStream = true;
    Object.assign(result.trigger, normalizeInjectionSettings(result.trigger));
    result.ui.hideSummarized = !!result.ui.hideSummarized;
    result.ui.keepVisibleCount = clampKeepVisibleCount(result.ui.keepVisibleCount);
    result.ui.useVectorBoundary = result.ui.useVectorBoundary !== false;

    return result;
}

function writeConfigToLocalStorage(config) {
    const { apiProfiles: _apiProfiles, ...localConfig } = config;
    localStorage.setItem(SUMMARY_CONFIG_LOCAL_STORAGE_KEY, JSON.stringify(localConfig));
}

function setSummaryPanelConfigCache(config, { persistLocal = true } = {}) {
    const normalized = normalizeSummaryPanelConfig(config);
    summaryPanelConfigCache = normalized;
    if (persistLocal) {
        writeConfigToLocalStorage(normalized);
    }
    return normalized;
}

function ensureSummaryPanelConfigCache() {
    if (summaryPanelConfigCache) return summaryPanelConfigCache;

    try {
        const raw = localStorage.getItem(SUMMARY_CONFIG_LOCAL_STORAGE_KEY);
        if (!raw) {
            return setSummaryPanelConfigCache(createDefaultSummaryPanelConfig(), { persistLocal: false });
        }
        const { apiProfiles: _apiProfiles, ...localConfig } = JSON.parse(raw);
        return setSummaryPanelConfigCache(localConfig, { persistLocal: false });
    } catch {
        return setSummaryPanelConfigCache(createDefaultSummaryPanelConfig(), { persistLocal: false });
    }
}

export function getSummaryPanelConfig() {
    return cloneConfig(ensureSummaryPanelConfigCache());
}

export function saveSummaryPanelConfig(config) {
    try {
        summaryPanelConfigWriteRevision++;
        const normalized = setSummaryPanelConfigCache(config);
        CommonSettingStorage.set(SUMMARY_CONFIG_KEY, normalized).catch(() => {
            xbLog.error(MODULE_ID, "保存面板配置失败");
        });
        return normalized;
    } catch {
        xbLog.error(MODULE_ID, "保存面板配置失败");
        return null;
    }
}

export function getVectorConfig() {
    const cfg = ensureSummaryPanelConfigCache();
    return cfg?.vector ? cloneConfig(cfg.vector) : normalizeVectorConfig();
}

export function getTextFilterRules() {
    const cfg = getSummaryPanelConfig();
    return Array.isArray(cfg?.textFilterRules)
        ? cfg.textFilterRules
        : DEFAULT_FILTER_RULES;
}

export function saveVectorConfig(vectorCfg) {
    try {
        summaryPanelConfigWriteRevision++;
        const parsed = ensureSummaryPanelConfigCache();
        parsed.vector = normalizeVectorConfig(vectorCfg || null);
        setSummaryPanelConfigCache(parsed);
        CommonSettingStorage.set(SUMMARY_CONFIG_KEY, parsed).catch(() => {
            xbLog.error(MODULE_ID, "保存向量配置失败");
        });
        return cloneConfig(parsed.vector);
    } catch {
        xbLog.error(MODULE_ID, "保存向量配置失败");
        return null;
    }
}

export async function saveSummaryPanelConfigVerified(config) {
    const normalized = normalizeSummaryPanelConfig(config);
    summaryPanelConfigWriteRevision++;
    summaryPanelConfigSaveInProgress = true;
    try {
        await CommonSettingStorage.setAndSave(SUMMARY_CONFIG_KEY, normalized, { silent: false });
        CommonSettingStorage.clearCache();
        let savedConfig;
        try {
            savedConfig = await CommonSettingStorage.getStrict(SUMMARY_CONFIG_KEY, null);
        } catch {
            throw new Error("保存后读取配置失败，请重试");
        }
        assertSummaryConfigPersisted(normalized, savedConfig);
        return cloneConfig(setSummaryPanelConfigCache(savedConfig));
    } finally {
        summaryPanelConfigSaveInProgress = false;
    }
}

export async function readSummaryPanelConfigFromServer() {
    const writeRevision = summaryPanelConfigSaveInProgress ? null : summaryPanelConfigWriteRevision;
    let savedConfig;
    if (writeRevision !== null) {
        try {
            savedConfig = await CommonSettingStorage.get(SUMMARY_CONFIG_KEY, null);
        } catch {
            xbLog.warn(MODULE_ID, "加载面板配置失败");
        }
    }
    const snapshot = savedConfig ? cloneConfig(normalizeSummaryPanelConfig(savedConfig)) : getSummaryPanelConfig();
    summaryPanelConfigReadRevisions.set(snapshot, writeRevision);
    return snapshot;
}

export function applySummaryPanelConfigSnapshot(snapshot) {
    const revision = summaryPanelConfigReadRevisions.get(snapshot);
    if (summaryPanelConfigSaveInProgress || (revision !== undefined && revision !== summaryPanelConfigWriteRevision)) return null;
    return cloneConfig(setSummaryPanelConfigCache(snapshot));
}

export async function loadConfigFromServer() {
    const loaded = await readSummaryPanelConfigFromServer();
    const applied = applySummaryPanelConfigSnapshot(loaded);
    if (applied) xbLog.info(MODULE_ID, "已从服务端加载面板配置");
    return applied || getSummaryPanelConfig();
}
