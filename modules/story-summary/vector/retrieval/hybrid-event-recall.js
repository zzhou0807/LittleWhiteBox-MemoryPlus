import { BASE_STOP_WORDS } from '../utils/stopwords-base.js';
import {
    extractFullTimeMarker,
    findExactTimeFloors,
    matchingEventTemporalFloors,
    normalizeTimeText,
    parseEventRange,
    selectTemporalFloorWinners,
} from './temporal-turn-carrier.js';

export const HYBRID_EVENT_MAX = 3;
export const HYBRID_RANK_BONUS_MAX = 0.08;

const QUERY_MAX = 512;
const EVENT_TEXT_MAX = 2000;
const MAX_QUERY_DISTANCE = 48;
const MAX_EVENT_DISTANCE = 160;
const PARTICLES = /[的一了是在把被给与和及向对跟着过吗呢谁何哪其这那我你他她它]/u;
const STOP_WORDS = new Set([
    ...BASE_STOP_WORDS,
    '事情', '事件', '时候', '当时', '后来', '之前', '之后', '发生', '记得',
    '说话', '聊天', '告诉', '知道', '看到', '一起', '什么', '怎么', '为什么',
    '拿到', '拿出', '拿走', '收到', '听到', '发现', '认为', '感觉', '过去',
    '回来', '离开', '见面', '地方', '房间', '门口', '屋里', '手里', '朋友',
]);

function normalize(value) {
    return String(value || '').normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '').toLowerCase();
}

function maskNames(text, names) {
    let result = normalize(text);
    for (const name of names) result = result.split(name).join(' '.repeat(name.length));
    return result;
}

function getQueryTerms(query) {
    const terms = [];
    for (let index = 0; index < query.length - 1; index++) {
        const term = query.slice(index, index + 2);
        if (!/^[\u3400-\u9fff]{2}$/u.test(term) || PARTICLES.test(term) || STOP_WORDS.has(term)) continue;
        terms.push({ term, start: index, end: index + 2 });
    }
    return terms;
}

function isHistorical(event, focusFloor) {
    const rawRange = String(event?.summary || '').match(/\(#(\d+)(?:-(\d+))?\)/);
    if (!rawRange || Number(rawRange[1]) < 1 || Number(rawRange[2] || rawRange[1]) < 1) return false;
    const range = parseEventRange(event?.summary);
    if (!range || range.start > range.end || range.end >= focusFloor) return false;
    return !Number.isFinite(event?._addedAt) || event._addedAt < focusFloor;
}

function matchesIdentity(event, focusNames, displayMap) {
    if (!focusNames.size) return true;
    const participants = Array.isArray(event?.participants) ? event.participants : [];
    if (!participants.length) return false;
    return participants.some(name => {
        const key = normalize(name).trim();
        return focusNames.has(normalize(displayMap.get(key) || key).trim());
    });
}

function getGroups(terms, text, frequencies, rareLimit) {
    const groups = [];
    for (const term of terms) {
        const position = text.indexOf(term.term);
        if (position < 0) continue;
        const last = groups.at(-1);
        if (last && term.start <= last.end) {
            last.end = Math.max(last.end, term.end);
            last.positions.push(position);
            last.terms.add(term.term);
            last.rare ||= frequencies.get(term.term) <= rareLimit;
        } else {
            groups.push({
                start: term.start,
                end: term.end,
                positions: [position],
                terms: new Set([term.term]),
                rare: frequencies.get(term.term) <= rareLimit,
            });
        }
    }
    return groups;
}

function selectCluePair(groups, requireTwoRare, query) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
            const left = groups[i];
            const right = groups[j];
            if (right.start - left.end > MAX_QUERY_DISTANCE) break;
            if (/[。！？!?；;\r\n]/u.test(query.slice(left.end, right.start))) continue;
            if (!left.rare && !right.rare) continue;
            if (requireTwoRare && (!left.rare || !right.rare)) continue;
            if ([...left.terms].some(term => right.terms.has(term))) continue;
            const close = left.positions.some(a => right.positions.some(b => Math.abs(a - b) >= 2 && Math.abs(a - b) <= MAX_EVENT_DISTANCE));
            if (!close) continue;
            const strength = Number(left.rare) + Number(right.rare);
            if (!best || strength > best.strength) best = { left, right, strength };
        }
    }
    return best;
}

export function hybridEventRankingScore(item) {
    const similarity = Number.isFinite(item?.similarity) ? item.similarity : 0;
    const bonus = Number.isFinite(item?._hybridBonus)
        ? Math.max(0, Math.min(HYBRID_RANK_BONUS_MAX, item._hybridBonus))
        : 0;
    return similarity + bonus;
}

export function rankHybridEvents(items, { temporalFloors = [] } = {}) {
    const hits = [...(items || [])];
    const scores = new Map(hits.map(item => [item, matchingEventTemporalFloors(item?.event, temporalFloors).length
        ? (Number.isFinite(item?.similarity) ? item.similarity : 0)
        : hybridEventRankingScore(item)]));
    return hits.sort((a, b) => scores.get(b) - scores.get(a));
}

export function reserveStrongestHybridEvent(items, { temporalFloors = [] } = {}) {
    const hits = [...(items || [])];
    const supplements = hits.filter(item => item?._hybridSupplement);
    supplements.sort((a, b) => (b._hybridStrength || 0) - (a._hybridStrength || 0)
        || (b._hybridBonus || 0) - (a._hybridBonus || 0)
        || (String(a.event.id) < String(b.event.id) ? -1 : String(a.event.id) > String(b.event.id) ? 1 : 0));
    const strongest = supplements[0];
    if (!strongest) return { hits, reserved: 0, moved: 0, temporalBlocked: 0 };
    const currentIndex = hits.indexOf(strongest);
    const firstRelatedIndex = hits.findIndex(item => item?._recallType !== 'DIRECT');
    const targetIndex = Math.min(2, firstRelatedIndex < 0 ? currentIndex : firstRelatedIndex);
    if (currentIndex <= targetIndex) return { hits, reserved: 1, moved: 0, temporalBlocked: 0 };
    const temporalWinners = source => selectTemporalFloorWinners(
        source, item => matchingEventTemporalFloors(item?.event, temporalFloors),
    );
    const beforeWinners = temporalWinners(hits);
    hits.splice(currentIndex, 1);
    hits.splice(targetIndex, 0, strongest);
    const afterWinners = temporalWinners(hits);
    if (beforeWinners.length !== afterWinners.length
        || beforeWinners.some((item, index) => item !== afterWinners[index])) {
        return { hits: [...items], reserved: 0, moved: 0, temporalBlocked: 1 };
    }
    return { hits, reserved: 1, moved: 1, temporalBlocked: 0 };
}

export function applyHybridEventRecall({
    hits = [], events = [], scoreMap = new Map(), query = '', focusFloor = -1,
    chat = [], focusCharacters = [], trustedCharacters = new Set(), displayMap = new Map(), blockedNames = [],
} = {}) {
    const stats = { examined: 0, historicalFiltered: 0, identityFiltered: 0, timeFiltered: 0, weak: 0, strong: 0, added: 0, capped: 0, missingVector: 0, adjusted: 0 };
    const rawQuery = normalize(query).slice(0, QUERY_MAX);
    if (!rawQuery || !Number.isInteger(focusFloor) || focusFloor < 1) return { hits, stats };

    const trustedNames = new Set([...trustedCharacters].map(name => normalize(name).trim()).filter(Boolean));
    const characterNames = [...displayMap.entries()]
        .filter(([, display]) => trustedNames.has(normalize(display).trim()))
        .map(([name]) => name);
    const names = [...new Set([...characterNames, ...blockedNames])]
        .map(name => normalize(name).trim())
        .filter(name => name.length >= 2 && rawQuery.includes(name))
        .sort((a, b) => b.length - a.length);
    const focusNames = new Set(focusCharacters.map(name => normalize(name).trim()).filter(Boolean));
    const maskedQuery = maskNames(rawQuery, names);
    const terms = getQueryTerms(maskedQuery);
    if (terms.length < 2) return { hits, stats };

    const marker = extractFullTimeMarker(rawQuery);
    const timeFloors = findExactTimeFloors(chat, marker).filter(floor => floor < focusFloor);
    const rows = [];
    const frequencies = new Map();
    const uniqueTerms = [...new Set(terms.map(item => item.term))];
    for (const event of events) {
        if (!event?.id || !event?.summary) continue;
        stats.examined++;
        if (!isHistorical(event, focusFloor)) {
            stats.historicalFiltered++;
            continue;
        }
        const title = maskNames(event.title, names);
        const timeLabel = maskNames(event.timeLabel, names);
        const text = `${title} ${timeLabel} ${maskNames(event.summary, names)}`.slice(0, EVENT_TEXT_MAX);
        for (const term of uniqueTerms) {
            if (text.includes(term)) frequencies.set(term, (frequencies.get(term) || 0) + 1);
        }
        rows.push({ event, title, text });
    }

    const rareLimit = Math.max(1, Math.floor(rows.length * 0.2));
    const existing = new Map(hits.map(item => [item?.event?.id, item]));
    const matched = [];
    for (const row of rows) {
        const { event, text, title } = row;
        if (!matchesIdentity(event, focusNames, displayMap)) {
            stats.identityFiltered++;
            continue;
        }
        if (marker && !matchingEventTemporalFloors(event, timeFloors).length
            && !normalizeTimeText(`${event.timeLabel || ''} ${event.title || ''} ${event.summary || ''}`).includes(marker)) {
            stats.timeFiltered++;
            continue;
        }
        const groups = getGroups(terms, text, frequencies, rareLimit);
        const pair = selectCluePair(groups, !focusNames.size && !marker, maskedQuery);
        if (!pair) {
            stats.weak++;
            continue;
        }
        stats.strong++;
        const titleHit = [...pair.left.positions, ...pair.right.positions].some(position => position < title.length);
        const bonus = Math.min(HYBRID_RANK_BONUS_MAX, 0.04 + (focusNames.size ? 0.02 : 0) + (titleHit ? 0.01 : 0) + (marker ? 0.01 : 0));
        matched.push({ event, bonus, strength: pair.strength, titleHit });
    }
    matched.sort((a, b) => b.strength - a.strength || b.bonus - a.bonus
        || (String(a.event.id) < String(b.event.id) ? -1 : String(a.event.id) > String(b.event.id) ? 1 : 0));

    const result = [...hits];
    for (const match of matched) {
        const original = existing.get(match.event.id);
        if (original) {
            const index = result.indexOf(original);
            const updated = { ...original, _hybridBonus: match.bonus };
            result[index] = updated;
            existing.set(match.event.id, updated);
            stats.adjusted++;
            continue;
        }
        if (stats.added >= HYBRID_EVENT_MAX) {
            stats.capped++;
            continue;
        }
        const similarity = scoreMap.get(match.event.id);
        if (!Number.isFinite(similarity)) stats.missingVector++;
        const supplement = {
            event: match.event,
            similarity: Number.isFinite(similarity) ? similarity : null,
            _recallType: 'RELATED',
            _ownership: focusNames.size ? 'focus' : 'unknown',
            _evidenceEligible: false,
            _hybridBonus: match.bonus,
            _hybridStrength: match.strength,
            _hybridSupplement: true,
        };
        result.push(supplement);
        existing.set(match.event.id, supplement);
        stats.added++;
    }
    return { hits: result, stats };
}
