const PLOT_HEADER = '【剧情时间卡｜这是未发生的策划，不是既成事实】\n遵循当前剧情和人物动机；条件不满足可延后，已发生的不重复，前置线索仅在合适时可选地自然出现，不要每回合重复，不代玩家选择，不强行跳时。';

function cleanText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function cleanList(value) {
    return Array.isArray(value) ? value.map(cleanText).filter(Boolean) : [];
}

function optionalFloor(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isSafeEarlyCue(value, card) {
    const text = value.replace(/\s+/g, '').toLowerCase();
    return ![card.goal, card.title].some(secret => {
        const key = secret.replace(/\s+/g, '').toLowerCase();
        const minimum = /[\u3400-\u9fff]/.test(key) ? 2 : 4;
        return key.length >= minimum && (text.includes(key) || (text.length >= minimum && key.includes(text)));
    });
}

export function getPlotFloor(chat, { excludeLastAi = false } = {}) {
    if (!Array.isArray(chat)) return null;
    let end = chat.length - 1;
    while (end >= 0 && (!chat[end] || chat[end].is_system || typeof chat[end].mes !== 'string' || !chat[end].mes.trim())) end--;
    if (excludeLastAi && end >= 0 && chat[end].is_user !== true) end--;
    while (end >= 0 && (!chat[end] || chat[end].is_system || typeof chat[end].mes !== 'string' || !chat[end].mes.trim())) end--;
    return end >= 0 ? end : null;
}

export function normalizePlotCards(cards) {
    if (!Array.isArray(cards)) return [];
    const ids = new Set();
    return cards.flatMap((card, index) => {
        if (!card || typeof card !== 'object' || Array.isArray(card)) return [];
        const title = cleanText(card.title);
        const goal = cleanText(card.goal);
        const conditions = cleanList(card.conditions);
        const foreshadow = cleanList(card.foreshadow);
        const avoid = cleanList(card.avoid);
        if (!title && !goal && !conditions.length && !foreshadow.length && !avoid.length) return [];
        const base = cleanText(card.id) || `plot-${index + 1}`;
        let id = base;
        for (let suffix = 2; ids.has(id); suffix++) id = `${base}-${suffix}`;
        ids.add(id);
        return [{
            id,
            title,
            targetTime: cleanText(card.targetTime),
            goal,
            conditions,
            foreshadow,
            avoid,
            targetFloor: optionalFloor(card.targetFloor),
            leadFloors: optionalFloor(card.leadFloors) ?? 10,
            status: ['active', 'paused', 'done'].includes(card.status) ? card.status : 'active',
        }];
    });
}

export function formatPlotCards(cards, { chat, floor, excludeLastAi = false, maxChars = 1800 } = {}) {
    const currentFloor = floor === undefined ? getPlotFloor(chat, { excludeLastAi }) : optionalFloor(floor);
    const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 1800;
    const chunks = [];
    for (const [index, card] of normalizePlotCards(cards).entries()) {
        if (card.status !== 'active') continue;
        const timed = card.targetFloor != null;
        const future = timed && (currentFloor == null || currentFloor < card.targetFloor);
        const near = future && currentFloor != null && card.targetFloor - currentFloor <= card.leadFloors;
        const lines = [];
        if (future) {
            const conditions = card.conditions.filter(item => isSafeEarlyCue(item, card));
            const foreshadow = card.foreshadow.filter(item => isSafeEarlyCue(item, card));
            if (near) {
                if (!conditions.length && !foreshadow.length) continue;
                lines.push('临近的策划：可顺势为尚未具备的条件创造自然机会，不强扭情节，不揭示或落实目标结局。');
                if (conditions.length) lines.push(`可准备的条件：${conditions.join('；')}`);
                if (foreshadow.length) lines.push(`可选铺垫：${foreshadow.join('；')}`);
            } else {
                const cue = foreshadow[0] || conditions[0];
                if (!cue) continue;
                lines.push('远期策划：只在合适时轻放这一条可选线索，不揭示或落实目标结局。');
                lines.push(`${foreshadow.length ? '可选铺垫' : '可选前提'}：${cue}`);
            }
        } else if (timed) {
            lines.push(`可考虑的策划：${card.title || '未命名'}${card.targetTime ? `；故事内时点：${card.targetTime}` : ''}${card.goal ? `；目标：${card.goal}` : ''}`);
            lines.push('到达目标楼层只表示可以考虑；仍须核对故事内时机和条件，时机未到或条件不满足都可延后。');
        } else {
            lines.push(`待判断时机的策划：${card.title || '未命名'}${card.targetTime ? `；故事内时点：${card.targetTime}` : ''}${card.goal ? `；目标：${card.goal}` : ''}`);
            lines.push('只根据故事内时间标签和当前上下文判断是否到时，不参考现实时间；未到时只铺垫，不揭示或落实目标结局。');
        }
        if (!future) {
            if (card.conditions.length) lines.push(`条件：${card.conditions.join('；')}`);
            if (card.foreshadow.length) lines.push(`可用铺垫：${card.foreshadow.join('；')}`);
            if (card.avoid.length) lines.push(`避免：${card.avoid.join('；')}`);
        }
        chunks.push({ text: lines.join('\n'), priority: timed && !future ? 0 : near ? 1 : !timed ? 2 : 3,
            distance: near ? card.targetFloor - currentFloor : 0, index });
    }
    chunks.sort((a, b) => a.priority - b.priority || a.distance - b.distance || a.index - b.index);
    let text = '';
    let omitted = 0;
    for (const chunk of chunks) {
        const candidate = text ? `${text}\n\n${chunk.text}` : `${PLOT_HEADER}\n\n${chunk.text}`;
        if (candidate.length > limit) omitted++;
        else text = candidate;
    }
    return { text, omitted };
}
