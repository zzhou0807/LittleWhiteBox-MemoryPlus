import { normalizePlotCards } from './plot-cards.js';

export const MEMORY_PLOT_CARDS_RANGE = Object.freeze({ min: 1000, max: 64000, step: 1000, defaultValue: 12000 });

export function normalizeMemoryPlotCardLimit(value) {
    const { min, max, step, defaultValue } = MEMORY_PLOT_CARDS_RANGE;
    return Number.isSafeInteger(value) && value >= min && value <= max && (value - min) % step === 0 ? value : defaultValue;
}

function formatCard(card) {
    return [
        `标题：${card.title || '未命名'}`,
        card.targetTime && `故事时间：${card.targetTime}`,
        card.goal && `情节目标（计划）：${card.goal}`,
        card.conditions.length && `条件：${card.conditions.join('；')}`,
        card.foreshadow.length && `伏笔：${card.foreshadow.join('；')}`,
        card.avoid.length && `避免事项（不能作正向事实）：${card.avoid.join('；')}`,
    ].filter(Boolean).join('\n');
}

function formatGroup(cards, status, heading, enabled, limit) {
    const chunks = [];
    let chars = 0;
    let omitted = 0;
    if (enabled) {
        for (const card of cards) {
            if (card.status !== status) continue;
            const chunk = formatCard(card);
            const nextChars = (chars || heading.length) + 2 + chunk.length;
            if (nextChars > limit) {
                omitted++;
                continue;
            }
            chunks.push(chunk);
            chars = nextChars;
        }
    }
    return {
        text: chunks.length ? [heading, ...chunks].join('\n\n') : '',
        info: { enabled, limit, chars, count: chunks.length, omitted },
    };
}

export function formatMemoryPlotCards(cards, { includeActivePlotCards, includeDonePlotCards, plotCardLimit }) {
    const active = includeActivePlotCards === true;
    const done = includeDonePlotCards === true;
    const limit = normalizeMemoryPlotCardLimit(plotCardLimit);
    const normalized = active || done ? normalizePlotCards(cards) : [];
    return {
        active: formatGroup(normalized, 'active', '【进行中时间卡｜策划参考】', active, limit),
        done: formatGroup(normalized, 'done', '【已完成时间卡｜策划参考】', done, limit),
    };
}
