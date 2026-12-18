import assert from 'node:assert/strict';
import test from 'node:test';

import {
    applyHybridEventRecall,
    HYBRID_EVENT_MAX,
    HYBRID_RANK_BONUS_MAX,
    rankHybridEvents,
    reserveStrongestHybridEvent,
} from '../vector/retrieval/hybrid-event-recall.js';
import { selectEventRerankCandidates } from '../vector/retrieval/event-rerank-admission.js';
import { buildTemporalEventPackingOrder } from '../generate/temporal-event-packing.js';

const displayMap = new Map([['许青', '许青'], ['青雀', '许青'], ['沈雁', '沈雁']]);

function event(id, title, summary, floor = 2, participants = ['许青']) {
    return { id, title, summary: `${summary} (#${floor})`, participants, _addedAt: floor - 1 };
}

function run(query, events, options = {}) {
    return applyHybridEventRecall({
        hits: [],
        events,
        query,
        focusFloor: 100,
        focusCharacters: ['许青'],
        trustedCharacters: new Set(['许青', '沈雁']),
        displayMap,
        ...options,
    });
}

test('低分目标和同人干扰：补召回保留原始分数，不变成直接证据', () => {
    const target = event('target', '旧钟楼', '铜哨藏在石缝');
    const distractor = event('distractor', '旧钟楼', '许青在楼顶看雨');
    const baseline = [{ event: distractor, similarity: 0.64, _recallType: 'DIRECT', _evidenceEligible: true }];
    const result = run('许青在旧钟楼找到铜哨了吗？', [target, distractor], {
        hits: baseline,
        scoreMap: new Map([['target', 0.58], ['distractor', 0.64]]),
    });
    const targetHit = result.hits.find(item => item.event.id === 'target');
    assert.equal(targetHit.similarity, 0.58);
    assert.equal(targetHit._recallType, 'RELATED');
    assert.equal(targetHit._ownership, 'focus');
    assert.equal(targetHit._evidenceEligible, false);
    assert.equal(targetHit._hybridSupplement, true);
    assert.equal(rankHybridEvents(result.hits)[0].event.id, 'target');
    assert.equal(result.stats.added, 1);
    assert.equal(result.hits.filter(item => item.event.id === 'distractor').length, 1);
});

test('人物别名与标题、正文分开的线索匹配；不匹配参与者不能冒领', () => {
    const target = event('alias', '旧钟楼', '铜哨藏在石缝', 3, ['青雀']);
    const other = event('other', '旧钟楼', '铜哨藏在石缝', 4, ['沈雁']);
    const filler = Array.from({ length: 8 }, (_, index) => event(`filler-${index}`, '驿站', '雨夜煮茶'));
    const result = run('青雀在旧钟楼找到铜哨了吗？', [target, other, ...filler]);
    assert.deepEqual(result.hits.map(item => item.event.id), ['alias']);
    assert.equal(result.stats.identityFiltered, 1);
    assert.equal(result.hits[0].similarity, null);
    assert.equal(result.stats.missingVector, 1);
});

test('L0 边中的地点和物件不因出现在 displayMap 中而被遮蔽', () => {
    const target = event('target', '旧钟楼', '铜哨藏在石缝');
    const noisyDisplayMap = new Map([...displayMap, ['旧钟楼', '旧钟楼'], ['铜哨', '铜哨']]);
    const result = run('青雀在旧钟楼找到铜哨了吗？', [target], { displayMap: noisyDisplayMap });
    assert.deepEqual(result.hits.map(item => item.event.id), ['target']);
});

test('普通人名、单一泛词、一个长词和上下文相距过远均不补召回', () => {
    const events = [event('one', '旧钟楼', '许青守着金色钥匙')];
    for (const query of ['许青怎么样？', '许青记得旧钟楼吗？', '许青的金色钥匙呢？', '许青去了旧钟楼。沈雁拿走金色钥匙。', `许青的旧钟楼${'闲话'.repeat(30)}金色钥匙呢？`]) {
        const result = run(query, events);
        assert.equal(result.stats.added, 0, query);
    }
});

test('重复同一线索或用户姓名不能凑成多线索', () => {
    const target = event('one', '铜哨', '小雨听见铜哨');
    const filler = Array.from({ length: 8 }, (_, index) => event(`filler-${index}`, '驿站', '雨夜煮茶'));
    assert.equal(run('许青，铜哨和铜哨？', [target, ...filler]).stats.added, 0);
    assert.equal(run('小雨的铜哨呢？', [target, ...filler], { blockedNames: ['小雨'] }).stats.added, 0);
});

test('当前轮及未来、未标楼层和时间不符的卡不能走补召回', () => {
    const past = event('past', '旧钟楼', '铜哨藏在石缝', 2);
    const future = event('future', '旧钟楼', '铜哨藏在石缝', 101);
    const unknown = { id: 'unknown', title: '旧钟楼', summary: '铜哨藏在石缝', participants: ['许青'] };
    const later = event('late-add', '旧钟楼', '铜哨藏在石缝', 2);
    later._addedAt = 100;
    const invalid = event('invalid', '旧钟楼', '铜哨藏在石缝', 0);
    const chat = Array.from({ length: 101 }, (_, i) => ({ mes: i === 1 ? '113年11月20日03:48' : '日常' }));
    const result = run('许青在113年11月20日03:48旧钟楼找到铜哨了吗？', [past, future, unknown, later, invalid], { chat });
    assert.deepEqual(result.hits.map(item => item.event.id), ['past']);
    assert.equal(result.stats.historicalFiltered, 4);
    const wrongTime = run('许青在113年11月21日03:48旧钟楼找到铜哨了吗？', [past], { chat });
    assert.equal(wrongTime.stats.timeFiltered, 1);
    assert.equal(wrongTime.hits.length, 0);
});

test('可用时间标签与正文形成独立线索', () => {
    const target = { ...event('time-label', '驿站', '铜哨藏在石缝'), timeLabel: '雨夜' };
    const filler = Array.from({ length: 8 }, (_, index) => event(`filler-${index}`, '客栈', '日常闲谈'));
    const result = run('许青在雨夜找到铜哨了吗？', [target, ...filler]);
    assert.deepEqual(result.hits.map(item => item.event.id), ['time-label']);
});

test('补召回有硬上限、分数修正有界、未命中时顺序不变', () => {
    const events = Array.from({ length: 8 }, (_, index) => event(`ev-${index}`, '旧钟楼', '铜哨藏在石缝', index + 1));
    const filler = Array.from({ length: 32 }, (_, index) => event(`filler-${index}`, '驿站', '雨夜煮茶'));
    const result = run('许青在旧钟楼找到铜哨了吗？', [...events, ...filler]);
    assert.equal(result.stats.added, HYBRID_EVENT_MAX);
    assert.equal(result.stats.capped, 5);
    assert.ok(result.hits.every(item => item._hybridBonus <= HYBRID_RANK_BONUS_MAX));
    const unchanged = [{ event: events[0], similarity: 0.7 }, { event: events[1], similarity: 0.6 }];
    const noMatch = run('许青想喝茶吗？', events, { hits: unchanged });
    assert.deepEqual(noMatch.hits, unchanged);
    assert.deepEqual(rankHybridEvents(noMatch.hits), unchanged);
});

test('重排超过上限时补召回确实进组，精确时间保护不被挤掉', () => {
    const dense = Array.from({ length: 65 }, (_, index) => ({
        event: event(`dense-${index}`, '日常', '普通对话', index + 1),
        similarity: 0.95 - index / 1000,
    }));
    const extra = { event: event('supplement', '旧钟楼', '铜哨藏在石缝', 70), similarity: null, _hybridSupplement: true, _hybridBonus: 0.07 };
    const temporal = dense[64];
    dense[63].event.summary = '普通对话 (#1)';
    const chat = Array.from({ length: 80 }, (_, index) => ({ mes: index === 64 ? '113年11月20日03:48' : '' }));
    const result = selectEventRerankCandidates([...dense, extra], { temporalQuery: '113年11月20日03:48', chat });
    assert.equal(result.candidates.length, 60);
    assert.ok(result.candidates.includes(extra));
    assert.ok(result.candidates.includes(temporal));
    assert.equal(result.hybridForcedCount, 1);
    assert.equal(result.exactTimeForcedCount, 1);
});

test('不开重排时只提前最强补召回，并让它排在普通 RELATED 队列之前', () => {
    const direct = Array.from({ length: 4 }, (_, index) => ({ event: event(`direct-${index}`, '日常', '闲谈'), similarity: 0.95, _recallType: 'DIRECT' }));
    const related = Array.from({ length: 80 }, (_, index) => ({ event: event(`related-${index}`, '日常', '闲谈'), similarity: 0.8, _recallType: 'RELATED' }));
    const weaker = { event: event('weaker', '驿站', '银灯熄灭'), similarity: 0.2, _recallType: 'RELATED', _hybridSupplement: true, _hybridStrength: 1, _hybridBonus: 0.08 };
    const stronger = { event: event('stronger', '旧钟楼', '铜哨藏在石缝'), similarity: null, _recallType: 'RELATED', _hybridSupplement: true, _hybridStrength: 2, _hybridBonus: 0.06 };
    const ranked = rankHybridEvents([...direct, ...related, weaker, stronger]);
    const result = reserveStrongestHybridEvent(ranked);
    assert.equal(result.moved, 1);
    assert.equal(result.hits.indexOf(stronger), 2);
    assert.equal(result.hits.find(item => item._recallType === 'RELATED'), stronger);
    assert.deepEqual(result.hits.filter(item => item !== stronger), ranked.filter(item => item !== stronger));
    const timed = related.at(-1);
    timed.event.summary = '时间命中 (#30)';
    const packing = buildTemporalEventPackingOrder(result.hits, [29]);
    assert.equal(result.hits[packing.order[0].candidateRank], timed);
    assert.equal(packing.order[0].temporal, true);
});

test('提前补召回不能更换同一时间楼层的原有赢家', () => {
    const winner = { event: event('winner', '旧钟楼', '旁观者记录', 30), similarity: 0.9, _recallType: 'RELATED' };
    const supplement = { event: event('supplement', '旧钟楼', '铜哨藏在石缝', 30), similarity: null, _recallType: 'RELATED', _hybridSupplement: true, _hybridStrength: 2, _hybridBonus: 0.07 };
    const ranked = rankHybridEvents([winner, supplement]);
    const result = reserveStrongestHybridEvent(ranked, { temporalFloors: [29] });
    assert.deepEqual(result.hits, ranked);
    assert.equal(result.temporalBlocked, 1);
    const packing = buildTemporalEventPackingOrder(result.hits, [29]);
    assert.equal(result.hits[packing.order[0].candidateRank], winner);
});

test('时间楼层内不让词法加分改写原有向量顺序', () => {
    const winner = { event: event('winner', '旧钟楼', '旁观者记录', 30), similarity: 0.71, _recallType: 'DIRECT' };
    const boosted = { event: event('boosted', '旧钟楼', '铜哨藏在石缝', 30), similarity: 0.65, _recallType: 'RELATED', _hybridBonus: 0.08 };
    assert.equal(rankHybridEvents([winner, boosted])[0], boosted);
    const protectedOrder = rankHybridEvents([winner, boosted], { temporalFloors: [29] });
    assert.equal(protectedOrder[0], winner);
    const packing = buildTemporalEventPackingOrder(protectedOrder, [29]);
    assert.equal(protectedOrder[packing.order[0].candidateRank], winner);
});
