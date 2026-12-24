import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';
import test from 'node:test';
import { parse } from 'acorn';
import { normalizeEventMemoryRole, projectSummaryEvent } from '../data/events.js';
import { PROFILE_FIELDS, formatCharacterProfiles, mergeProfileUpdates, normalizeProfiles, reconcileProfileAliases } from '../data/character-profiles.js';
import { normalizeInjectionSettings, resolveSummaryInjection } from '../data/injection-settings.js';
import { LORE_CATEGORIES, LORE_FIELDS, formatWorldLore, mergeLoreUpdates, normalizeLore, reconcileLoreAliases } from '../data/world-lore.js';
import { applyCharacterAliasUpdates, canonicalizeIncrementalSummaryData, formatCharacterAliasTableForAI, normalizeCharacterAliases } from '../data/character-aliases.js';
import { applyExactSummaryHistoryUndo, applySummaryUndo, buildSummaryUndo } from '../data/summary-undo.js';
import { formatPlotCards, getPlotFloor, normalizePlotCards } from '../data/plot-cards.js';
import { isRelationFact, normalizeRelationPredicate, parseRelationTarget } from '../data/fact-predicates.js';
import { sanitizeFacts } from '../generate/fact-updates.js';

async function loadFunctions(file, names, dependencies) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    const functions = tree.body.map(node => node.type === 'ExportNamedDeclaration' ? node.declaration : node)
        .filter(node => node?.type === 'FunctionDeclaration' && names.includes(node.id.name));
    assert.equal(functions.length, names.length, 'all tested production functions must still exist');
    const context = vm.createContext({ structuredClone, console, performance, ...dependencies });
    vm.runInContext(functions.map(node => source.slice(node.start, node.end)).join('\n'), context);
    return context;
}

const makeProfiles = () => normalizeProfiles([{ id: 'p1', name: '旅人', fields: { personality: '谨慎', motivation: '编写图鉴' } }]);
const portableDependencies = { normalizeProfiles, normalizeLore, normalizeCharacterAliases, normalizeEventMemoryRole, formatCharacterProfiles, normalizePlotCards };
const portable = await loadFunctions('../story-summary.js', [
    'cloneSummaryJsonForPortability', 'stripFloorMarker', 'normalizeInternalFact', 'normalizePortableFact',
    'extractSummaryImportJson', 'stampImportedSummaryJson', 'serializePortableFact', 'buildSummaryExportPackage',
], portableDependencies);

test('actual host memory export/import preserves profiles, locks, review queues and manual order', () => {
    const profiles = mergeProfileUpdates(makeProfiles(), [{ name: '旅人', fields: { personality: { value: '冲动', evidence: '新证据' } } }], 40);
    const json = {
        events: [{ id: 'evt-1', summary: '首条 (#0-8)', sortOrder: 1, _addedAt: 8 }, { id: 'evt-2', summary: '补录', sortOrder: 0, _addedAt: 40 }],
        profiles, characters: { main: [] },
        facts: [{ s: '旅人', p: '住所', o: '木屋' }],
    };
    const pkg = portable.buildSummaryExportPackage({ json });
    assert.equal(pkg.counts.profiles, 1);
    const imported = portable.extractSummaryImportJson(JSON.parse(JSON.stringify(pkg)));
    assert.equal(imported.profiles[0].fields.personality.value, '谨慎');
    assert.equal(imported.profiles[0].fields.personality.locked, true);
    assert.equal(imported.profiles[0].candidates[0].value, '冲动');
    assert.equal(imported.profiles[0].candidates[0].sourceFloor, null);
    assert.equal(imported.events[1].sortOrder, 0);
    assert.equal(imported.events[0].summary, '首条');
    assert.equal(imported.facts[0].o, '木屋');
    portable.stampImportedSummaryJson(imported, 10);
    assert.equal(imported.profiles[0]._addedAt, 10);
    assert.equal(imported.events[1]._addedAt, 10);
    assert.equal(json.events[1]._addedAt, 40);
});

test('legacy packages import with an empty optional profile panel', () => {
    const imported = portable.extractSummaryImportJson({ events: [{ id: 'evt-1', type: '主线', weight: '核心', summary: '旧记忆' }] });
    assert.equal(imported.profiles.length, 0);
    assert.equal(imported.events[0].summary, '旧记忆');
    assert.equal(portable.extractSummaryImportJson({ profiles: makeProfiles() }).profiles.length, 1);
});

async function prepare({ vector = false, vectorFailure = false, boundary = 9, length = 15, trigger = {}, profiles = makeProfiles(), lore = [], plotCards = [], type = 'normal', aborted = false } = {}) {
    let vectorCalls = 0;
    let nonVectorCalls = 0;
    const dependencies = {
        MODULE_ID: 'test',
        xbLog: { info() {}, warn() {} },
        getVectorConfig: () => ({ enabled: vector }),
        isTokenizerReady: () => true,
        getContext: () => ({ chatId: 'fixture-chat', chat: Array.from({ length }, () => ({ mes: 'test' })) }),
        getSummaryStore: () => ({ json: { profiles, lore, plotCards }, lastSummarizedMesId: boundary }),
        getMeta: async () => ({ lastChunkFloor: boundary }),
        getSummaryPanelConfig: () => ({ trigger }),
        formatCharacterProfiles, formatWorldLore, formatPlotCards, normalizeInjectionSettings, resolveSummaryInjection,
        buildVectorPromptText: async () => { vectorCalls++; if (vectorFailure) throw new Error('fake vector failure'); return { text: '向量召回的事件', logText: '测试召回' }; },
        buildNonVectorPromptText: () => { nonVectorCalls++; return '完整剧情记忆'; },
        ROLE_MAP: { system: 0, user: 1, assistant: 2 },
        extension_prompt_roles: { SYSTEM: 0 },
    };
    const host = await loadFunctions('../story-summary.js', ['prepareMemoryPrompt'], dependencies);
    const result = await host.prepareMemoryPrompt(type, { aborted });
    return { result, vectorCalls, nonVectorCalls };
}

test('actual prepare path includes resident profiles with vector mode on and off', async () => {
    const vector = await prepare({ vector: true, trigger: { injectionMode: 'fixed', injectionDepth: 3 } });
    assert.match(vector.result.text, /编写图鉴[\s\S]*向量召回的事件/);
    assert.equal(vector.result.depth, 3);
    assert.equal(vector.vectorCalls, 1);
    const plain = await prepare();
    assert.match(plain.result.text, /编写图鉴[\s\S]*完整剧情记忆/);
    assert.equal(plain.result.depth, 5);
    assert.equal(plain.nonVectorCalls, 1);
});

test('profiles inject before the first summary without inventing a vector boundary', async () => {
    const { result, vectorCalls, nonVectorCalls } = await prepare({ vector: true, boundary: -1, length: 2 });
    assert.match(result.text, /谨慎/);
    assert.equal(result.depth, 2);
    assert.equal(vectorCalls, 0);
    assert.equal(nonVectorCalls, 0);
    const empty = await prepare({ boundary: -1, profiles: [] });
    assert.equal(empty.result.skipReason, 'no_boundary');
});

test('actual prepare honors end placement and role and never injects after cancellation', async () => {
    const { result } = await prepare({ trigger: { forceInsertAtEnd: true, injectionMode: 'fixed', injectionDepth: 6, role: 'user' } });
    assert.equal(result.depth, 0);
    assert.equal(result.role, 1);
    assert.equal((await prepare({ aborted: true })).result.text, '');
    assert.equal((await prepare({ length: 0 })).result.skipReason, 'empty_chat');
});

test('profile budget overflow is reported by the actual host prepare path', async () => {
    const profiles = makeProfiles();
    profiles[0].fields.appearance.value = '描述'.repeat(1800);
    const { result } = await prepare({ profiles, trigger: { profileCharBudget: 1000 } });
    assert.equal(result.notice.issueCode, 'profile_budget');
    assert.match(result.text, /编写图鉴/);
    assert.doesNotMatch(result.text, /描述描述/);
});

const storeFunctions = await loadFunctions('../data/store.js', [
    'mergeNewData', 'mergeFacts', 'factKey', 'getNextFactId', 'normalizeCharacterNameKey', 'normalizeArcProgress', 'extractRelationshipsFromFacts',
], {
    FACTS_LIMIT_PER_SUBJECT: 10,
    canonicalizeIncrementalSummaryData, projectSummaryEvent, applyCharacterAliasUpdates,
    mergeProfileUpdates, normalizeProfiles, reconcileProfileAliases, buildSummaryUndo, isRelationFact,
    mergeLoreUpdates, reconcileLoreAliases,
    normalizeRelationPredicate, parseRelationTarget,
});

test('关系从原始 JSON 经真实清洗合并到面板，保留手工关系并支持精确撤销', () => {
    const before = {
        facts: [{ id: 'f-1', s: '蘇晚', p: '对顧衡的看法', o: '钦佩其医术', trend: '投缘', _isState: true, _addedAt: 2 }],
        characters: { main: [{ name: '蘇晚' }, { name: '顧衡' }, { name: '林月' }] },
    };
    const parsed = JSON.parse('{"factUpdates":[{"s":"顧衡","p":"與林月的關係","o":"提防她的勒索","trend":"反感"}]}');
    sanitizeFacts(parsed);
    const result = storeFunctions.mergeNewData(before, parsed, 20, { returnMeta: true });
    const relations = storeFunctions.extractRelationshipsFromFacts(result.json.facts);
    assert.equal(relations.length, 2);
    assert.equal(relations[1].to, '林月');
    assert.equal(relations[1].label, '提防她的勒索');
    assert.deepEqual(result.json.facts[0], before.facts[0]);
    const undone = applySummaryUndo(result.json, result.undo);
    assert.ok(undone);
    assert.deepEqual(undone.facts, before.facts);
});

test('旧繁体和与字关系立即可显示，后续更新复用 ID 和趋势，不产生重复边', () => {
    const before = [{ id: 'f-7', s: '蘇晚', p: '與顧衡的關係', o: '旧描述', trend: '投缘', _isState: false, _addedAt: 2 }];
    assert.equal(storeFunctions.extractRelationshipsFromFacts(before)[0].to, '顧衡');
    const merged = storeFunctions.mergeFacts(before, [
        { s: '蘇晚', p: '对顧衡的看法', o: '托付保管信物', isState: false },
    ], 30);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'f-7');
    assert.equal(merged[0].trend, '投缘');
    assert.equal(merged[0]._addedAt, 2);
    assert.equal(merged[0]._isState, true);
    assert.equal(storeFunctions.mergeFacts(merged, [{ s: '蘇晚', p: '對顧衡的態度', retracted: true }], 31).length, 0);
});

test('历史同向关系有多个谓词时保留最近状态，撤销后还原所有旧条目', () => {
    const before = { facts: [
        { id: 'f-1', s: '蘇晚', p: '对顧衡的看法', o: '托付信物', trend: '亲密', since: 40, _addedAt: 1 },
        { id: 'f-2', s: '蘇晚', p: '與顧衡的關係', o: '刚认识', trend: '陌生', since: 10, _addedAt: 10 },
    ] };
    const result = storeFunctions.mergeNewData(before, {}, 50, { returnMeta: true });
    assert.equal(result.json.facts.length, 1);
    assert.equal(result.json.facts[0].o, '托付信物');
    assert.deepEqual(applySummaryUndo(result.json, result.undo).facts, before.facts);
});

test('跨批普通事实容量清理保留旧非核心关系，不凭角色名单新增关系', () => {
    const before = [{ id: 'f-1', s: '蘇晚', p: '對顧衡的看法', o: '愿意协助', trend: '投缘', _isState: false, _addedAt: 1 }];
    let facts = before;
    for (let index = 0; index < 25; index++) {
        facts = storeFunctions.mergeFacts(facts, [{ s: '蘇晚', p: `见闻${index}`, o: `记录${index}` }], index + 2);
    }
    assert.equal(facts.length, 11);
    assert.equal(storeFunctions.extractRelationshipsFromFacts(facts).length, 1);
    assert.deepEqual(facts[0], before[0]);
    assert.equal(storeFunctions.extractRelationshipsFromFacts(
        storeFunctions.mergeNewData({}, { newCharacters: ['蘇晚', '顧衡'] }, 26).facts,
    ).length, 0);
});

const summaryFormatting = await loadFunctions('../generate/generator.js', [
    'formatExistingSummaryForAI', 'formatMissingFieldsForAI',
], { PROFILE_FIELDS, LORE_FIELDS, LORE_CATEGORIES, isRelationFact, parseRelationTarget, formatCharacterAliasTableForAI });

test('真实总结上下文单列现有关系，并提示只补有依据的遗漏而非重写事件', () => {
    const json = {
        facts: [
            { s: '蘇晚', p: '與顧衡的關係', o: '信任', trend: '投缘' },
            { s: '林月', p: '对顧衡的看法', o: '旧描述', retracted: true },
        ],
        events: [{ title: '援手', timeLabel: '入城时', summary: '顧衡因蘇晚的协助而信任她。' }],
        profiles: makeProfiles(),
    };
    const text = summaryFormatting.formatExistingSummaryForAI({ json });
    assert.match(text, /【已记录人物关系/);
    assert.match(text, /"from":"蘇晚","to":"顧衡","label":"信任"/);
    assert.match(text, /尚未记录的关系也要通过 factUpdates 补建/);
    assert.match(text, /顧衡因蘇晚的协助而信任她/);
    assert.match(text, /【档案待补全字段】/);
    assert.doesNotMatch(text, /林月/);
    assert.match(summaryFormatting.formatExistingSummaryForAI({ json: { characters: { main: ['蘇晚', '顧衡'] } } }),
        /尚未记录人物关系；有角色名单不代表已经建立关系/);
});

test('actual store merge appends generated events after manual order and protects profiles across batches', () => {
    const before = {
        profiles: makeProfiles(),
        events: [{ id: 'evt-1', sortOrder: 0, summary: '旧事件', _addedAt: 9 }],
    };
    const after = storeFunctions.mergeNewData(before, {
        events: [{ id: 'evt-2', summary: '新事件', sortOrder: -999 }],
        profileUpdates: [{ name: '旅人', fields: { personality: { value: '冲动', evidence: '新片段' } } }],
    }, 20, { returnMeta: true });
    assert.equal(after.json.events[1].sortOrder, 1);
    assert.equal(after.json.events[1]._addedAt, 20);
    assert.equal(after.json.profiles[0].fields.personality.value, '谨慎');
    assert.equal(after.json.profiles[0].candidates.length, 1);
    assert.ok(after.undo.profileChanges);
    const next = storeFunctions.mergeNewData(after.json, { keywords: [{ text: '旅行', weight: '核心' }] }, 30);
    assert.equal(next.profiles[0].fields.motivation.value, '编写图鉴');
    assert.equal(next.profiles[0].candidates.length, 1);
});

test('actual store merge keeps locked world lore and queues conflicting settings for review', () => {
    const before = {
        lore: mergeLoreUpdates(normalizeLore([{
            id: 'lore-1', name: '药谷', category: 'city', fields: { rules: { value: '雾气会放大气味', evidence: '虚构设定卡' } },
        }]), [], 9),
    };
    const after = storeFunctions.mergeNewData(before, {
        loreUpdates: [
            { name: '药谷', fields: { details: { value: '谷口有一座废弃哨塔', evidence: '#12 原文描述' } } },
            { name: '药谷', category: 'city', fields: { rules: { value: '雾气会让人忘记来路', evidence: '#13 传闻' } } },
        ],
    }, 20, { returnMeta: true });
    assert.equal(after.json.lore.length, 1);
    assert.equal(after.json.lore[0].category, 'city');
    assert.equal(after.json.lore[0].fields.rules.value, '雾气会放大气味');
    assert.equal(after.json.lore[0].fields.details.value, '谷口有一座废弃哨塔');
    assert.equal(after.json.lore[0].candidates.length, 1);
    assert.equal(after.json.lore[0].candidates[0].sourceFloor, 20);
    assert.ok(after.undo.loreChanges);
});

test('actual prepare path injects resident world lore before the summary body', async () => {
    const lore = mergeLoreUpdates(normalizeLore([{
        id: 'lore-1', name: '药谷', category: 'city', fields: { rules: { value: '雾气会放大气味', evidence: '虚构设定卡' } },
    }]), [], 9);
    const { result } = await prepare({ lore });
    assert.match(result.text, /【世界观设定｜固定设定】/);
    assert.match(result.text, /雾气会放大气味[\s\S]*完整剧情记忆/);
});

test('world lore budget overflow is reported by the actual host prepare path', async () => {
    const lore = normalizeLore([{
        id: 'lore-1', name: '药谷', category: 'city', fields: { details: { value: '设定'.repeat(1200), evidence: '虚构设定卡' } },
    }]);
    const { result } = await prepare({ lore, trigger: { loreCharBudget: 1000 } });
    assert.equal(result.notice.issueCode, 'lore_budget');
    assert.doesNotMatch(result.text, /设定设定/);
});

const plotFixture = normalizePlotCards([{
    id: 'plot-a', title: '隐秘结局', targetTime: '离谷第三夜', goal: '女王退位',
    conditions: ['使者抵达'], foreshadow: ['旧地图'], avoid: ['替玩家决定'], targetFloor: 20, leadFloors: 10, status: 'active',
}]);

test('actual full and cleared frame payloads carry the current chat and plot floor', async () => {
    const sent = [];
    const ctx = { chatId: 'chat-a', chat: [{ mes: '开场' }, { mes: '继续', is_user: true }] };
    const frame = await loadFunctions('../story-summary.js', ['sendFrameFullData', 'buildFramePayload'], {
        getContext: () => ctx, getPlotFloor, normalizeProfiles, normalizeLore, normalizePlotCards,
        extractRelationshipsFromFacts: () => [], postToFrame: message => sent.push(message),
    });
    frame.sendFrameFullData({}, 2);
    assert.equal(sent[0].type, 'SUMMARY_CLEARED');
    assert.equal(sent[0].payload.chatId, 'chat-a');
    assert.equal(sent[0].payload.plotFloor, 1);
    frame.sendFrameFullData({ json: { plotCards: plotFixture } }, 2);
    assert.equal(sent[1].type, 'SUMMARY_FULL_DATA');
    assert.equal(sent[1].payload.chatId, 'chat-a');
    assert.equal(sent[1].payload.plotFloor, 1);
    assert.equal(sent[1].payload.plotCards[0].id, 'plot-a');
});

test('existing edit floor hint keeps the original last-index semantics', async () => {
    let chat = [{ mes: '开场' }, { mes: '' }, { mes: '系统楼', is_system: true }];
    const host = await loadFunctions('../story-summary.js', ['getCurrentFloorHint'], { getContext: () => ({ chat }) });
    assert.equal(host.getCurrentFloorHint(), 2);
    assert.equal(getPlotFloor(chat), 0);
    chat = [];
    assert.equal(host.getCurrentFloorHint(), 0);
});

test('actual frame update saves only the current chat cards, without creating a summary boundary', async () => {
    const store = {};
    const sent = [];
    let saves = 0;
    const host = await loadFunctions('../story-summary.js', ['handleFrameMessage', 'buildFramePayload'], {
        document: { getElementById: () => ({}) }, isTrustedMessage: () => true,
        getContext: () => ({ chatId: 'a', chat: [{ mes: '开场' }] }), getSummaryStore: () => store,
        VALID_SECTIONS: ['plotCards'], cancelRecallAndClearPrompt() {},
        normalizePlotCards, normalizeProfiles, normalizeLore, getPlotFloor, extractRelationshipsFromFacts: () => [],
        saveSummaryStore: () => { saves++; }, postToFrame: value => sent.push(value),
    });
    await host.handleFrameMessage({ data: { type: 'UPDATE_SECTION', chatId: 'old', section: 'plotCards', data: plotFixture } });
    assert.equal(saves, 0);
    await host.handleFrameMessage({ data: { type: 'UPDATE_SECTION', chatId: 'a', section: 'plotCards', data: plotFixture } });
    assert.equal(saves, 1);
    assert.equal(store.json.plotCards[0].goal, '女王退位');
    assert.equal(store.lastSummarizedMesId, undefined);
    assert.equal(store.summaryHistory, undefined);
    assert.equal(store.pendingImportBoundary, undefined);
    assert.equal(sent[0].payload.plotFloor, 0);
});

test('actual injection is independent of the vector switch and does not read a regenerated AI floor', async () => {
    for (const vector of [false, true]) {
        const first = await prepare({ vector, boundary: -1, length: 2, profiles: [], plotCards: plotFixture });
        assert.match(first.result.text, /旧地图/);
        assert.doesNotMatch(first.result.text, /女王退位/);
        assert.equal(first.vectorCalls, 0);
        assert.equal(first.nonVectorCalls, 0);
        const swipe = await prepare({ vector, boundary: -1, length: 21, profiles: [], plotCards: plotFixture, type: 'swipe' });
        assert.doesNotMatch(swipe.result.text, /女王退位/);
        const due = await prepare({ vector, boundary: -1, length: 21, profiles: [], plotCards: plotFixture });
        assert.match(due.result.text, /女王退位/);
    }
    const failedRecall = await prepare({ vector: true, vectorFailure: true, boundary: 2, profiles: [], plotCards: plotFixture });
    assert.match(failedRecall.result.text, /旧地图/);
    assert.equal(failedRecall.result.notice.issueCode, 'recall_failed');
});

test('plot budget warnings are delivered even without a summary or alongside recall failure', async () => {
    const huge = { ...plotFixture[0], id: 'huge', targetFloor: 0, goal: '甲'.repeat(2500), conditions: [], foreshadow: [], avoid: [] };
    const empty = await prepare({ boundary: -1, length: 2, profiles: [], plotCards: [huge] });
    assert.equal(empty.result.skipReason, 'no_boundary');
    assert.equal(empty.result.plotNotice.issueCode, 'plot_budget');
    assert.match(empty.result.plotNotice.message, /1 张/);
    const mixed = await prepare({ vector: true, vectorFailure: true, boundary: 0, length: 2, profiles: [], plotCards: [huge, plotFixture[0]] });
    assert.equal(mixed.result.notice.issueCode, 'recall_failed');
    assert.equal(mixed.result.plotNotice.issueCode, 'plot_budget');
    assert.match(mixed.result.text, /旧地图/);
    const warnings = [];
    const claimed = [];
    const host = await loadFunctions('../story-summary.js', ['commitMemoryPrompt'], {
        getContext: () => ({ chatId: 'fixture-chat' }), isStorySummaryConsumableForCurrentChat: () => true,
        commitIfSignalActive: (_signal, fn) => { fn(); return true; }, postToFrame() {}, lastRecallLogText: '',
        claimWarningCooldown: (_group, _chatId, code) => { claimed.push(code); return true; },
        RECALL_WARNING_COOLDOWN_MS: 1000, executeSlashCommand: async text => warnings.push(text),
        xbLog: { info() {}, warn() {} }, MODULE_ID: 'test', extension_prompts: {}, EXT_PROMPT_KEY: 'test',
        extension_prompt_types: { IN_CHAT: 1 },
    });
    await host.commitMemoryPrompt(empty.result, { aborted: false });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /剧情时间卡/);
    await host.commitMemoryPrompt(mixed.result, { aborted: false });
    assert.equal(warnings.length, 3);
    assert.deepEqual(claimed, ['plot_budget', 'recall_failed', 'plot_budget']);
});

test('portable export includes cards, old packages signal absence, and summary generation ignores them', () => {
    const pkg = portable.buildSummaryExportPackage({ json: { plotCards: plotFixture } });
    assert.equal(pkg.data.plotCards[0].goal, '女王退位');
    assert.equal(pkg.counts.plotCards, 1);
    assert.equal(portable.extractSummaryImportJson(pkg).plotCards[0].id, 'plot-a');
    assert.equal(Object.hasOwn(portable.extractSummaryImportJson({ events: [] }), 'plotCards'), false);
    assert.throws(() => portable.extractSummaryImportJson({ events: [], plotCards: '损坏' }));
    assert.doesNotMatch(summaryFormatting.formatExistingSummaryForAI({ json: { plotCards: plotFixture } }), /女王退位/);
    const merged = storeFunctions.mergeNewData({ plotCards: plotFixture }, { plotCards: [{ ...plotFixture[0], goal: '伪造' }] }, 4);
    assert.equal(merged.plotCards[0].goal, '女王退位');
    assert.equal(merged.facts.length, 0);
});

test('frame routes discussion and only cancels a matching current chat request', async () => {
    const calls = [];
    const host = await loadFunctions('../story-summary.js', ['handleFrameMessage'], {
        document: { getElementById: () => ({}) }, isTrustedMessage: () => true,
        getContext: () => ({ chatId: 'a' }),
        plotDiscussion: { discuss: data => { calls.push(['discuss', data.requestId]); }, cancel: (...args) => calls.push(['cancel', ...args]) },
        memoryDiscussion: { discuss: data => { calls.push(['memory-discuss', data.target, data.requestId]); }, cancel: (...args) => calls.push(['memory-cancel', ...args]) },
    });
    await host.handleFrameMessage({ data: { type: 'PLOT_DISCUSS', chatId: 'a', requestId: 'r' } });
    await host.handleFrameMessage({ data: { type: 'PLOT_CANCEL', chatId: 'a' } });
    await host.handleFrameMessage({ data: { type: 'PLOT_CANCEL', chatId: 'old', requestId: 'r' } });
    await host.handleFrameMessage({ data: { type: 'PLOT_CANCEL', chatId: 'a', requestId: 'r' } });
    await host.handleFrameMessage({ data: { type: 'MEMORY_DISCUSS', chatId: 'a', requestId: 'm1', target: 'profiles' } });
    await host.handleFrameMessage({ data: { type: 'MEMORY_CANCEL', chatId: 'old', requestId: 'm1' } });
    await host.handleFrameMessage({ data: { type: 'MEMORY_CANCEL', chatId: 'a', requestId: 'm1' } });
    assert.equal(JSON.stringify(calls), JSON.stringify([
        ['discuss', 'r'],
        ['cancel', 'a', 'r'],
        ['memory-discuss', 'profiles', 'm1'],
        ['memory-cancel', 'a', 'm1'],
    ]));
});

test('plot completion uses the real summary transport with fake ST and host responses only', async () => {
    const requests = [];
    let hangingSignal;
    const fakeWindow = { xiaobaixStreamingGeneration: {
        xbgenrawCommand: async () => { throw new Error('must not expand or broadcast'); },
        callAPI: async (data, signal, stream) => {
            requests.push({ data, signal, stream });
            if (data.messages.some(message => message.content === '挂起')) {
                hangingSignal = signal;
                return new Promise(() => {});
            }
            if (data.messages.some(message => message.content === '流中挂起')) {
                hangingSignal = signal;
                return (async function* () { yield '部分'; await new Promise(() => {}); })();
            }
            return stream ? (async function* () { yield '酒馆'; yield '酒馆假回复'; })() : '酒馆假回复';
        },
    } };
    const llm = await loadFunctions('../generate/llm.js', [
        'b64UrlEncode', 'getStreamingModule', 'cancelRequest', 'createSummaryGenerationCancelledError',
        'waitForStreamingComplete', 'createTimeoutSignal', 'flattenMessageContent', 'extractHostMessageText', 'mergeStreamText',
        'normalizeSummaryProvider', 'shouldUseHostGeneration', 'buildHostMessages', 'buildHostTask',
        'attachSamplingParams', 'callHostSummaryGeneration', 'generateSummary', 'waitForPlotResponse', 'generatePlotCompletion',
    ], {
        window: fakeWindow, TextEncoder, btoa, AbortController, setTimeout, clearTimeout,
        SUMMARY_GENERATION_TIMEOUT_MS: 180000, SUMMARY_CANCELLED_CODE: 'summary_generation_cancelled',
        HOST_GENERATION_PROVIDERS: new Set(['openai']), PROVIDER_MAP: { google: 'gemini', gemini: 'gemini' }, xbLog: { isEnabled: () => false },
        setHostChatCompletionsRequestHeadersProvider() {}, getRequestHeaders: () => ({}),
        getDefaultApiPrefix: () => '', resolveApiBaseUrl: value => value,
        buildHostOpenAICompatibleGeneratePayload: (api, task, messages, stream) => ({ api, task, messages, stream }),
        createHostChatCompletion: async (payload, { signal }) => {
            requests.push(payload);
            if (payload.messages.some(message => message.content === '挂起')) {
                hangingSignal = signal;
                return new Promise(() => {});
            }
            return { choices: [{ message: { content: '接口假回复' } }] };
        },
        streamHostChatCompletion: async (payload, onEvent, { signal }) => {
            requests.push(payload);
            if (payload.messages.some(message => message.content === '挂起')) {
                hangingSignal = signal;
                return new Promise(() => {});
            }
            onEvent({ chunk: '接口' });
            onEvent({ chunk: '接口流式回复' });
        },
        getStreamingReply: event => event.chunk,
    });
    const messages = [{ role: 'system', content: '策划' }, { role: 'user', content: '三天后 {$history200} {{getvar::secret}}' }, { role: 'assistant', content: '接着说' }, { role: 'user', content: '继续' }];
    const stReply = await llm.generatePlotCompletion({ messages, llmApi: { provider: 'st' }, useStream: false, sessionId: 'test-st' });
    assert.equal(stReply, '酒馆假回复');
    assert.equal(requests[0].data.messages[1].content, '三天后 {$history200} {{getvar::secret}}');
    assert.equal(requests[0].stream, false);
    assert.equal(await llm.generatePlotCompletion({ messages, llmApi: { provider: 'st' }, useStream: true }), '酒馆假回复');
    const apiReply = await llm.generatePlotCompletion({ messages, llmApi: { provider: 'openai', model: 'fake', url: 'https://example.invalid' }, useStream: false });
    assert.equal(apiReply, '接口假回复');
    assert.equal(requests[2].api.model, 'fake');
    assert.equal(requests[2].messages[1].content, '三天后 {$history200} {{getvar::secret}}');
    assert.equal(requests[2].messages.at(-1).role, 'user');
    await llm.generatePlotCompletion({ messages, llmApi: { provider: 'google', model: 'fake-gemini', url: 'https://example.invalid', key: 'fake' }, genParams: { temperature: 0.4 }, useStream: false });
    assert.equal(requests[3].data.apiOptions.api, 'gemini');
    assert.equal(requests[3].data.apiOptions.model, 'fake-gemini');
    assert.equal(requests[3].data.apiOptions.temperature, 0.4);
    assert.equal(await llm.generatePlotCompletion({ messages, llmApi: { provider: 'openai', model: 'fake' }, useStream: true }), '接口流式回复');
    for (const llmApi of [{ provider: 'st' }, { provider: 'openai', model: 'fake' }]) for (const useStream of [false, true]) {
        await assert.rejects(llm.generatePlotCompletion({ messages: [{ role: 'user', content: '挂起' }], llmApi, useStream, timeout: 20 }), /生成超时/);
        assert.equal(hangingSignal.aborted, true);
    }
    await assert.rejects(llm.generatePlotCompletion({ messages: [{ role: 'user', content: '流中挂起' }], llmApi: { provider: 'st' }, useStream: true, timeout: 20 }), /生成超时/);
    assert.equal(hangingSignal.aborted, true);
    const abort = new AbortController();
    const pending = llm.generatePlotCompletion({ messages: [{ role: 'user', content: '挂起' }], llmApi: { provider: 'st' }, useStream: false, timeout: 1000, signal: abort.signal });
    abort.abort();
    await assert.rejects(pending, error => error.code === 'summary_generation_cancelled');
    assert.equal(hangingSignal.aborted, true);
});

test('actual imports preserve cards from legacy packages and card-only imports do not create boundaries or touch vectors', async () => {
    const store = { json: { plotCards: structuredClone(plotFixture) }, lastSummarizedMesId: -1, summaryHistory: [] };
    let vectorTouches = 0;
    let saves = 0;
    const host = await loadFunctions('../story-summary.js', ['importSummaryMemoryPackage', 'applyImportedSummaryBoundary', 'stampImportedSummaryJson'], {
        extractSummaryImportJson: portable.extractSummaryImportJson,
        getContext: () => ({ chatId: 'a', chat: [{ mes: '开场' }] }), getSummaryStore: () => store,
        updateMeta: async () => { vectorTouches++; }, clearAllAtomsAndVectors: async () => { vectorTouches++; },
        clearAllChunks: async () => { vectorTouches++; }, clearEventVectors: async () => { vectorTouches++; }, clearStateVectors: async () => { vectorTouches++; },
        invalidateLexicalIndex() {}, saveSummaryStoreImmediately: async () => { saves++; },
        refreshEntityLexiconAndWarmup() {}, scheduleLexicalWarmup() {}, clearHideState: async () => {},
        sendFrameBaseData: async () => {}, sendFrameFullData() {}, sendAnchorStatsToFrame: async () => {}, sendVectorStatsToFrame: async () => {}, normalizePlotCards,
    });
    const changed = [{ ...plotFixture[0], goal: '等待使者' }];
    await host.importSummaryMemoryPackage(JSON.stringify({ plotCards: changed }), 'a');
    assert.equal(store.json.plotCards[0].goal, '等待使者');
    assert.equal(store.lastSummarizedMesId, -1);
    assert.equal(store.summaryHistory.length, 0);
    assert.equal(store.pendingImportBoundary, undefined);
    assert.equal(vectorTouches, 0);
    await host.importSummaryMemoryPackage(JSON.stringify({ events: [{ id: 'evt-1', summary: '旧事' }] }), 'a');
    assert.equal(store.json.plotCards[0].goal, '等待使者');
    assert.equal(store.lastSummarizedMesId, 0);
    assert.equal(saves, 2);
});

test('exact and legacy summary rollbacks and clearing retain cards without fabricating a boundary', async () => {
    let store;
    let vectorClears = 0;
    const host = await loadFunctions('../data/store.js', ['executeRollback', 'hasSummaryContent', 'isPlainObject', 'clearSummaryData'], {
        getSummaryStore: () => store, applyExactSummaryHistoryUndo,
        applyAliasMigrationsForRollback: json => json, reconcileProfileAliases, reconcileLoreAliases,
        clearEventVectors: async () => { vectorClears++; }, deleteEventVectorsByIds: async () => {}, saveSummaryStoreImmediately: async () => {},
        xbLog: { info() {}, error() {} }, MODULE_ID: 'test',
    });
    const before = { plotCards: structuredClone(plotFixture) };
    const generated = { ...structuredClone(before), events: [{ id: 'e1', summary: '已发生', _addedAt: 0 }] };
    store = { json: generated, lastSummarizedMesId: 0, summaryHistory: [{ format: 1, previousEndMesId: -1, endMesId: 0, undo: buildSummaryUndo(before, generated) }] };
    store.json.plotCards[0].goal = '人工修改';
    assert.equal((await host.executeRollback('a', store, -1)).status, 'rolled_back');
    assert.equal(store.json.plotCards[0].goal, '人工修改');
    assert.equal(store.pendingImportBoundary, undefined);
    assert.equal(vectorClears, 1);
    store = { json: { events: [{ id: 'e1', _addedAt: 0 }], plotCards: structuredClone(plotFixture) }, lastSummarizedMesId: 0, summaryHistory: [{ endMesId: 0 }] };
    assert.equal((await host.executeRollback('a', store, -1)).status, 'rolled_back');
    assert.equal(store.json.plotCards[0].id, 'plot-a');
    assert.equal(store.pendingImportBoundary, undefined);
    assert.equal(vectorClears, 2);
    await host.clearSummaryData('a');
    assert.equal(store.json.plotCards[0].id, 'plot-a');
    assert.equal(store.lastSummarizedMesId, -1);
});

test('a card edit during awaited rollback cleanup survives the summary rollback', async () => {
    let release;
    const cleanup = new Promise(resolve => { release = resolve; });
    const before = { plotCards: structuredClone(plotFixture) };
    const generated = { ...structuredClone(before), events: [{ id: 'e1', _addedAt: 0 }] };
    const store = { json: generated, lastSummarizedMesId: 0, summaryHistory: [{ format: 1, previousEndMesId: -1, endMesId: 0, undo: buildSummaryUndo(before, generated) }] };
    const host = await loadFunctions('../data/store.js', ['executeRollback', 'hasSummaryContent', 'isPlainObject'], {
        applyExactSummaryHistoryUndo, applyAliasMigrationsForRollback: json => json,
        reconcileProfileAliases, reconcileLoreAliases, clearEventVectors: async () => cleanup,
        deleteEventVectorsByIds: async () => {}, saveSummaryStoreImmediately: async () => {},
        xbLog: { info() {}, error() {} }, MODULE_ID: 'test',
    });
    const pending = host.executeRollback('a', store, -1);
    store.json.plotCards = [{ ...plotFixture[0], goal: '清理期间编辑' }];
    release();
    assert.equal((await pending).status, 'rolled_back');
    assert.equal(store.json.plotCards[0].goal, '清理期间编辑');
    assert.equal(store.pendingImportBoundary, undefined);
});
