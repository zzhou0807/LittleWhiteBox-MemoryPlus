import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { rankHybridEvents } from '../vector/retrieval/hybrid-event-recall.js';
import { buildTemporalEventPackingOrder } from '../generate/temporal-event-packing.js';

const retrievalRoot = new URL('../vector/retrieval/', import.meta.url);
const dataUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const stub = names => dataUrl(names.map(name => `export const ${name} = (...args) => globalThis.__hybridTest.${name}(...args);`).join('\n'));

async function loadSource(file, overrides, original = null) {
    const url = new URL(file, retrievalRoot);
    const source = original ?? await readFile(url, 'utf8');
    return dataUrl(source.replace(/from\s+(['"])([^'"]+)\1/g, (match, quote, specifier) => (
        `from ${quote}${overrides[specifier] || new URL(specifier, url).href}${quote}`
    )));
}

async function loadRecall({ baseline = false } = {}) {
    const reranker = stub(['rerankChunks', 'getRerankBatchDiagnostics']);
    const eventRerank = await loadSource('event-rerank.js', { '../llm/reranker.js': reranker });
    const entityLexicon = await loadSource('entity-lexicon.js', {
        '../storage/state-store.js': stub(['getStateAtoms']),
    });
    const builder = await loadSource('query-builder.js', {
        '../../../../../../../extensions.js': stub(['getContext']),
        './entity-lexicon.js': entityLexicon,
        './lexical-index.js': stub(['getLexicalIdfAccessor']),
        '../../data/store.js': stub(['getSummaryStore']),
        '../utils/text-filter.js': stub(['filterText']),
        '../utils/tokenizer.js': stub(['tokenizeForIndex']),
    });
    const log = dataUrl('export const xbLog = { info() {}, warn() {}, error() {}, isEnabled() { return false; } };');
    let original = null;
    if (baseline) {
        try {
            original = execFileSync('git', [
                'show', '4d0917a4:modules/story-summary/vector/retrieval/recall.js',
            ], { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        } catch {
            return null;
        }
    }
    const source = await loadSource('recall.js', {
        '../runtime/runtime.js': stub(['beginRecallRuntimeSession', 'diffuseRecallRuntimeL0', 'endRecallRuntimeSession', 'getRecallRuntimeEventVectorsByIds', 'getRecallRuntimeMeta', 'scoreRecallRuntimeAnchors', 'scoreRecallRuntimeEvents', 'scoreRecallRuntimeL1']),
        '../storage/state-store.js': stub(['getStateAtoms']),
        '../utils/embedder.js': stub(['getEngineFingerprint', 'embed']),
        '../../../../core/debug-core.js': log,
        '../../../../shared/common/abort-utils.js': stub(['throwIfSignalAborted', 'waitForAbortableDelay']),
        '../../../../../../../extensions.js': stub(['getContext']),
        './query-builder.js': builder,
        './lexical-index.js': stub(['getLexicalIndex', 'searchLexicalIndex']),
        '../llm/reranker.js': reranker,
        '../utils/tokenizer.js': stub(['tokenizeForIndex']),
        './event-rerank.js': eventRerank,
        './direct-evidence-retrieval.js': stub(['rankSelectedDirectEvidence']),
        './direct-evidence-session.js': stub(['releaseDirectEvidenceRuntimeLease', 'transferDirectEvidenceRuntimeLease']),
    }, original);
    return (await import(source)).recallMemory;
}

function createHarness({ query, target, missingVector = false, distractorCount = 65, distractorOwner = '许青' }) {
    const chat = Array.from({ length: 110 }, () => ({ mes: '日常', is_user: false }));
    chat[109] = { mes: query, is_user: true };
    const distractors = Array.from({ length: distractorCount }, (_, index) => ({
        id: `dense-${index}`,
        title: '雨夜闲谈',
        summary: `${distractorOwner}在旅店闲谈 (#${index + 3})`,
        participants: [distractorOwner],
    }));
    const future = { id: 'evt-900', title: target.title, summary: `${target.summary.replace(/\s*\(#\d+\)$/, '')} (#120)`, participants: ['许青'] };
    const events = [target, ...distractors, future];
    const scores = distractors.map((event, index) => ({ eventId: event.id, similarity: 0.9 - index / 1000 }));
    if (!missingVector) scores.push({ eventId: target.id, similarity: 0.55 });
    const state = {
        events,
        atoms: [],
        rerankRequests: [],
        failRerank: false,
        rerankTargetScore: 1,
        getContext: () => ({ chat, chatId: 'test-chat', name1: '读者', name2: '许青' }),
        getStateAtoms: () => state.atoms,
        getEngineFingerprint: () => 'test',
        embed: async texts => texts.map(() => [1, 0]),
        throwIfSignalAborted: () => {},
        waitForAbortableDelay: async () => {},
        beginRecallRuntimeSession: async () => ({ stats: {} }),
        endRecallRuntimeSession: async () => {},
        getRecallRuntimeMeta: async () => ({}),
        scoreRecallRuntimeAnchors: async () => ({ scores: [] }),
        scoreRecallRuntimeEvents: async () => ({ scores }),
        getRecallRuntimeEventVectorsByIds: async (_chatId, ids) => ids.map(eventId => ({ eventId, vector: [1, 0] })),
        scoreRecallRuntimeL1: async () => new Map(),
        diffuseRecallRuntimeL0: async () => ({ diffused: [] }),
        getLexicalIndex: async () => ({}),
        getLexicalIdfAccessor: () => ({ enabled: false, getIdf: () => 1 }),
        getSummaryStore: () => ({ json: { events, characters: { main: ['许青'] }, characterAliases: [{ from: '青雀', to: '许青' }] } }),
        filterText: text => text,
        searchLexicalIndex: async () => ({ atomIds: [], chunkIds: [], eventIds: events.map(item => item.id), chunkScores: [], termFloorHits: {}, topIdfTerms: [], searchTime: 0 }),
        tokenizeForIndex: () => [],
        rankSelectedDirectEvidence: async () => ({}),
        releaseDirectEvidenceRuntimeLease: async () => null,
        transferDirectEvidenceRuntimeLease: (_context, lease) => lease,
        getRerankBatchDiagnostics: () => ({ totalBatches: 1, failedBatches: state.failRerank ? 1 : 0, failures: [] }),
        rerankChunks: async (_query, candidates) => {
            state.rerankRequests.push(candidates.map(candidate => candidate.item.event.id));
            return candidates.map(candidate => ({ ...candidate, _rerankScore: candidate.item.event.id === target.id ? state.rerankTargetScore : 0.1 }))
                .sort((a, b) => b._rerankScore - a._rerankScore);
        },
    };
    return state;
}

test('正式 recallMemory 路径：对照补召回、重排开关、无向量及因果隔离', async () => {
    const recall = await loadRecall();
    const baselineRecall = await loadRecall({ baseline: true });
    const target = { id: 'evt-1', title: '旧钟楼', summary: '铜哨藏在石缝 (#2)', participants: ['许青'], causedBy: ['evt-900'] };
    const state = createHarness({ query: '青雀在旧钟楼找到铜哨了吗？', target, missingVector: true });
    state.atoms = [{ edges: [{ s: '旧钟楼', t: '铜哨' }] }];
    globalThis.__hybridTest = state;

    if (baselineRecall) {
        const baseline = await baselineRecall(state.events, { eventRerankEnabled: false });
        assert.equal(baseline.events.some(item => item.event.id === target.id), false);
    }

    const disabled = await recall(state.events, { eventRerankEnabled: false });
    const hit = disabled.events.find(item => item.event.id === target.id);
    assert.ok(hit);
    assert.equal(disabled.events.indexOf(hit), 2);
    assert.equal(disabled.metrics.lexical.hybrid.earlyMoved, 1);
    assert.equal(hit.similarity, null);
    assert.equal(hit._evidenceEligible, false);
    assert.equal(disabled.causalChain.some(item => item.event.id === 'evt-900'), false);
    assert.equal(disabled.events.some(item => item.event.id === 'evt-900'), false);
    assert.equal(state.rerankRequests.length, 0);

    const enabled = await recall(state.events, { eventRerankEnabled: true });
    assert.equal(enabled.events[0].event.id, target.id);
    assert.equal(enabled.metrics.event.rerank.status, 'applied');
    assert.equal(enabled.metrics.event.rerank.hybridForced, 1);
    assert.equal(state.rerankRequests.at(-1).length, 60);
    assert.ok(state.rerankRequests.at(-1).includes(target.id));

    state.rerankTargetScore = 0;
    const rerankedLast = await recall(state.events, { eventRerankEnabled: true });
    assert.ok(rerankedLast.events.findIndex(item => item.event.id === target.id) >= 50);
    assert.equal(rerankedLast.metrics.event.rerank.status, 'applied');

    state.failRerank = true;
    const failed = await recall(state.events, { eventRerankEnabled: true });
    assert.equal(failed.metrics.event.rerank.status, 'rerank-failed');
    assert.deepEqual(failed.events.map(item => item.event.id), rankHybridEvents(disabled.events).map(item => item.event.id));

    const noVectors = createHarness({ query: '青雀在旧钟楼找到铜哨了吗？', target, missingVector: true, distractorCount: 0 });
    globalThis.__hybridTest = noVectors;
    const withoutAnyVectors = await recall(noVectors.events, { eventRerankEnabled: false });
    assert.deepEqual(withoutAnyVectors.events.map(item => item.event.id), [target.id]);
    assert.equal(withoutAnyVectors.events[0].similarity, null);
    assert.equal(withoutAnyVectors.directEvidenceContext, null);
    assert.equal(withoutAnyVectors.metrics.evidence.directEvidenceStatus, 'skipped-no-direct-events');
    noVectors.getContext().chat.at(-1).is_user = false;
    const noUserFocus = await recall(noVectors.events, { eventRerankEnabled: false });
    assert.equal(noUserFocus.events.length, 0);
});

test('大量 RELATED 干扰下，关闭重排的低分和无向量补召回仍排在普通 RELATED 前', async () => {
    const recall = await loadRecall();
    const target = { id: 'target', title: '旧钟楼', summary: '铜哨藏在石缝 (#2)', participants: ['许青'] };
    for (const missingVector of [false, true]) {
        const state = createHarness({ query: '许青在旧钟楼找到铜哨了吗？', target, missingVector, distractorCount: 80, distractorOwner: '沈雁' });
        globalThis.__hybridTest = state;
        const result = await recall(state.events, { eventRerankEnabled: false });
        const supplement = result.events.find(item => item.event.id === target.id);
        assert.ok(supplement);
        assert.equal(result.events.find(item => item._recallType === 'RELATED'), supplement);
        assert.ok(result.events.indexOf(supplement) <= 2);
        assert.equal(supplement.similarity, missingVector ? null : 0.55);
        assert.equal(result.metrics.lexical.hybrid.earlyMoved, 1);
        assert.equal(state.rerankRequests.length, 0);
    }
});

test('正式召回关闭重排时保留同一时间楼层的原赢家', async () => {
    const recall = await loadRecall();
    const marker = '113年11月20日03:48';
    const target = { id: 'target', title: '旧钟楼', summary: '铜哨藏在石缝 (#30)', participants: ['许青'] };
    const state = createHarness({ query: `许青在${marker}旧钟楼找到铜哨了吗？`, target, missingVector: true });
    state.getContext().chat[29].mes = marker;
    globalThis.__hybridTest = state;
    const result = await recall(state.events, { eventRerankEnabled: false });
    assert.equal(result.metrics.lexical.hybrid.earlyTimeBlocked, 1);
    const packing = buildTemporalEventPackingOrder(result.events, result.eventTemporalFloors);
    const winner = result.events[packing.order[0].candidateRank];
    assert.notEqual(winner.event.id, target.id);
    assert.equal(packing.order[0].temporal, true);
});

test('中文虚构小样本：同一模拟分数下对比基线与新路径', async t => {
    const recall = await loadRecall();
    const baselineRecall = await loadRecall({ baseline: true });
    if (!baselineRecall) {
        t.skip('缺少 Git 或基线提交 4d0917a4');
        return;
    }
    const samples = [
        ['青雀在旧钟楼找到铜哨了吗？', '旧钟楼', '铜哨藏在石缝'],
        ['许青在废渡口留下紫纸鹤了吗？', '废渡口', '紫纸鹤落入水中'],
        ['许青在霜桥拿走琉璃伞了吗？', '霜桥', '琉璃伞留在船上'],
        ['许青在北塔收到墨玉环了吗？', '北塔', '墨玉环放在窗边'],
    ];
    let baselineHits = 0;
    let hybridHits = 0;
    let extraHits = 0;
    for (let index = 0; index < samples.length; index++) {
        const [query, title, summary] = samples[index];
        const target = { id: `target-${index}`, title, summary: `${summary} (#2)`, participants: ['许青'] };
        const state = createHarness({ query, target, missingVector: index % 2 === 1, distractorCount: 12 });
        globalThis.__hybridTest = state;
        const baseline = await baselineRecall(state.events, { eventRerankEnabled: false });
        const hybrid = await recall(state.events, { eventRerankEnabled: false });
        baselineHits += Number(baseline.events.some(item => item.event.id === target.id));
        hybridHits += Number(hybrid.events.some(item => item.event.id === target.id));
        extraHits += hybrid.events.filter(item => item._hybridSupplement && item.event.id !== target.id).length;
    }
    let negativeHits = 0;
    const negativeQueries = ['许青怎么样？', '许青记得旧钟楼吗？', '许青的铜哨呢？', `许青的旧钟楼${'闲话'.repeat(30)}铜哨呢？`];
    for (const query of negativeQueries) {
        const target = { id: 'negative', title: '旧钟楼', summary: '铜哨藏在石缝 (#2)', participants: ['许青'] };
        const state = createHarness({ query, target, distractorCount: 12 });
        globalThis.__hybridTest = state;
        const result = await recall(state.events, { eventRerankEnabled: false });
        negativeHits += result.events.filter(item => item._hybridSupplement).length;
    }
    assert.deepEqual({ baselineHits, hybridHits, extraHits, negativeHits }, { baselineHits: 0, hybridHits: 4, extraHits: 0, negativeHits: 0 });
});
