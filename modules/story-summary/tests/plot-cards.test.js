import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPlotCards, getPlotFloor, normalizePlotCards } from '../data/plot-cards.js';

const card = {
    id: 'p1', title: '秘密结局', targetTime: '离谷第三夜', goal: '女王退位',
    conditions: ['使者抵达'], foreshadow: ['出现旧信物'], avoid: ['强迫同行'],
    targetFloor: 20, leadFloors: 10, status: 'active',
};

test('normalization retains independent cards and defaults without mutating input', () => {
    const input = [{ ...card, id: '', leadFloors: null }, { ...card, id: '' }, null];
    const result = normalizePlotCards(input);
    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'plot-1');
    assert.equal(result[0].leadFloors, 10);
    assert.equal(result[0].targetFloor, 20);
    assert.equal(input[0].leadFloors, null);
    assert.deepEqual(normalizePlotCards(null), []);
    assert.equal(normalizePlotCards([{ ...card, targetFloor: '20' }])[0].targetFloor, null);
});

test('floors use actual valid indices, including opening and excluding the regenerated AI', () => {
    const chat = [{ mes: '开场', is_user: false }, { mes: '继续', is_user: true }, { mes: '旧回复', is_user: false }, { mes: '', is_user: false }];
    assert.equal(getPlotFloor(chat), 2);
    assert.equal(getPlotFloor(chat, { excludeLastAi: true }), 1);
    assert.equal(getPlotFloor([chat[0]]), 0);
    assert.equal(getPlotFloor([chat[0]], { excludeLastAi: true }), null);
    assert.equal(getPlotFloor([]), null);
    assert.equal(getPlotFloor([...chat, { mes: '系统', is_system: true }]), 2);
});

test('future and approaching cards hide goal and title, due cards do not force execution', () => {
    const far = formatPlotCards([{ ...card, foreshadow: ['出现旧信物', '第二条伏笔'] }], { floor: 0 }).text;
    assert.match(far, /出现旧信物/);
    assert.doesNotMatch(far, /第二条伏笔|使者抵达|女王退位|秘密结局|离谷第三夜/);
    const fallback = formatPlotCards([{ ...card, foreshadow: [], conditions: ['使者抵达', '信使来访'] }], { floor: 0 }).text;
    assert.match(fallback, /使者抵达/);
    assert.doesNotMatch(fallback, /信使来访/);
    for (const floor of [10, 19]) {
        const near = formatPlotCards([card], { floor }).text;
        assert.match(near, /出现旧信物/);
        assert.match(near, /使者抵达/);
        assert.match(near, /尚未具备的条件创造自然机会/);
        assert.match(near, /不强扭情节/);
        assert.doesNotMatch(near, /女王退位|秘密结局|离谷第三夜/);
    }
    const due = formatPlotCards([card], { floor: 20 }).text;
    assert.match(due, /女王退位/);
    assert.match(due, /故事内时点：离谷第三夜/);
    assert.match(due, /时机未到或条件不满足都可延后/);
    assert.match(due, /不代玩家选择/);
    assert.match(due, /不要每回合重复/);
    assert.equal(formatPlotCards([{ ...card, status: 'done' }, { ...card, status: 'paused' }], { floor: 20 }).text, '');
});

test('future avoid text never leaks a goal, including when it is the only content', () => {
    const dangerous = { ...card, avoid: ['避免女王退位'], foreshadow: ['女王退位的消息', '旧信物'], conditions: ['女王退位', '使者抵达'] };
    for (const floor of [0, 19]) {
        const text = formatPlotCards([dangerous], { floor }).text;
        assert.match(text, /旧信物/);
        assert.doesNotMatch(text, /女王退位|避免女王退位/);
    }
    assert.equal(formatPlotCards([{ ...card, foreshadow: [], conditions: [], avoid: ['避免女王退位'] }], { floor: 1 }).text, '');
    const shortGoal = { ...card, goal: '求婚', foreshadow: ['准备求婚', '旧信物'], avoid: ['避免求婚'] };
    assert.doesNotMatch(formatPlotCards([shortGoal], { floor: 19 }).text, /求婚/);
});

test('preview floor overrides chat and no floor uses story time, never wall time', () => {
    const chat = Array.from({ length: 22 }, () => ({ mes: '故事' }));
    assert.doesNotMatch(formatPlotCards([card], { chat, floor: 5 }).text, /女王退位/);
    assert.match(formatPlotCards([{ ...card, targetFloor: null }], { floor: 5 }).text, /离谷第三夜/);
    assert.match(formatPlotCards([{ ...card, targetFloor: null }], { floor: 5 }).text, /不参考现实时间/);
    assert.doesNotMatch(formatPlotCards([card], { chat: chat.slice(0, 21), excludeLastAi: true }).text, /女王退位/);
    assert.doesNotMatch(formatPlotCards([card], { floor: null }).text, /女王退位|秘密结局/);
    assert.doesNotMatch(formatPlotCards([card], { chat: [{ mes: '开场' }], excludeLastAi: true }).text, /女王退位|秘密结局/);
});

test('the independent budget never exceeds the limit and reports omitted cards', () => {
    const short = { ...card, foreshadow: ['信物'], conditions: [], avoid: [] };
    const long = { ...card, id: 'long', foreshadow: ['甲'.repeat(3000)] };
    const result = formatPlotCards([long, short], { floor: 5, maxChars: 300 });
    assert.ok(result.text.length <= 300);
    assert.equal(result.omitted, 1);
    assert.match(result.text, /信物/);
    assert.deepEqual(formatPlotCards([short], { floor: 5, maxChars: 0 }), { text: '', omitted: 1 });
});

test('tight budgets prioritize due and near cards over cards created earlier', () => {
    const far = { ...card, id: 'far', targetFloor: 50, foreshadow: ['远期信物'], conditions: [], avoid: [] };
    const near = { ...card, id: 'near', targetFloor: 15, foreshadow: ['临近信物'], conditions: [], avoid: [] };
    const due = { ...card, id: 'due', targetFloor: 10, title: '到期卡', goal: '到期目标', foreshadow: [], conditions: [], avoid: [] };
    const dueLimit = formatPlotCards([due], { floor: 10 }).text.length;
    const dueFirst = formatPlotCards([far, near, due], { floor: 10, maxChars: dueLimit });
    assert.match(dueFirst.text, /到期目标/);
    assert.doesNotMatch(dueFirst.text, /远期信物|临近信物/);
    assert.equal(dueFirst.omitted, 2);
    const nearLimit = formatPlotCards([near], { floor: 10 }).text.length;
    const nearFirst = formatPlotCards([far, near], { floor: 10, maxChars: nearLimit });
    assert.match(nearFirst.text, /临近信物/);
    assert.doesNotMatch(nearFirst.text, /远期信物/);
    assert.equal(nearFirst.omitted, 1);
});
