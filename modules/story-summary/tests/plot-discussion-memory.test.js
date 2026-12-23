import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePlotMemoryOptions, PLOT_HISTORY_RANGE, PLOT_SUMMARY_RANGE } from '../data/plot-context.js';
import { buildPlotRequest, createPlotDiscussionController } from '../generate/plot-discussion.js';

const question = '下一次怎样在东渡口会合？';
const defaultMessages = [{ role: 'user', content: question }];
const summaryHeading = '现有剧情摘要（较早资料，不包含策划卡）：\n';

function plan(options = {}) {
    return buildPlotRequest({ messages: defaultMessages, mode: 'chat', ...options });
}

function serializedSummary(messages) {
    return messages[0].content.split(summaryHeading)[1]?.split('\n')[0] ?? '';
}

test('memory slider inputs are strict numeric steps, and the switches are opt-in independently', () => {
    assert.deepEqual(PLOT_SUMMARY_RANGE, { min: 0, max: 64000, step: 500, defaultValue: 6500 });
    assert.deepEqual(PLOT_HISTORY_RANGE, { min: 1000, max: 48000, step: 1000, defaultValue: 12000 });
    for (const [key, range] of [['summaryLimit', PLOT_SUMMARY_RANGE], ['historyLimit', PLOT_HISTORY_RANGE]]) {
        for (let value = range.min; value <= range.max; value += range.step) assert.equal(normalizePlotMemoryOptions({ [key]: value })[key], value);
        for (const invalid of [undefined, null, String(range.min), [], {}, 1000n, NaN, Infinity, range.min - range.step, range.min + 1, range.max + range.step]) {
            assert.equal(normalizePlotMemoryOptions({ [key]: invalid })[key], range.defaultValue);
        }
    }
    assert.deepEqual(normalizePlotMemoryOptions(null), { summaryLimit: 6500, historyLimit: 12000, includeProfiles: false, includeLore: false });
    assert.deepEqual(normalizePlotMemoryOptions({ summaryLimit: 0, historyLimit: 48000, includeProfiles: true, includeLore: 'true' }),
        { summaryLimit: 0, historyLimit: 48000, includeProfiles: true, includeLore: false });
    assert.deepEqual(normalizePlotMemoryOptions({ includeProfiles: 1, includeLore: true }),
        { summaryLimit: 6500, historyLimit: 12000, includeProfiles: false, includeLore: true });
});

test('summary zero checks no individual entry and sends no summary section', () => {
    const unreadable = new Proxy([{}], { get(target, key) {
        assert.equal(key, 'length', 'disabled summary must not traverse its collections');
        return Reflect.get(target, key);
    } });
    const built = plan({ json: { events: unreadable, facts: unreadable }, summaryLimit: 0, chat: [{ mes: '最新正文' }] });
    assert.doesNotMatch(built.messages[0].content, /现有剧情摘要|"events"|"facts"/);
    assert.match(built.messages[0].content, /最新正文$/);
    assert.deepEqual(built.memoryInfo.summary, { limit: 0, chars: 0, events: 0, facts: 0, omitted: true });
    assert.deepEqual(plan({ summaryLimit: 0 }).memoryInfo.summary, { limit: 0, chars: 0, events: 0, facts: 0, omitted: false });
});

test('high summary settings retain ordered events and active facts beyond the old hard caps', () => {
    const events = Array.from({ length: 44 }, (unused, index) => ({ title: `事件${index}`, summary: `开端${'潮'.repeat(900)}结尾${index}` }));
    const facts = Array.from({ length: 42 }, (unused, index) => ({ s: `对象${index}`, p: '携带', o: `信物${index}` }));
    const json = { events, facts: [...facts, { s: '撤回', p: '持有', o: '假线索', retracted: true }] };
    const built = plan({ json, summaryLimit: 64000 });
    const serialized = serializedSummary(built.messages);
    const parsed = JSON.parse(serialized);
    assert.deepEqual(parsed.events.map(event => event.summary), events.map(event => event.summary));
    assert.deepEqual(parsed.facts.map(fact => fact.subject), facts.map(fact => fact.s));
    assert.deepEqual(built.memoryInfo.summary, { limit: 64000, chars: serialized.length, events: 44, facts: 42, omitted: false });
});

test('small summaries keep the newest usable head and ending without broken JSON or incomplete relations', () => {
    const payload = '甲"\\\u0000👩🏽‍🚀'.repeat(400);
    const json = {
        events: [{ summary: '较早全文' }, { title: '最后事件', summary: `情节开端${payload}反转在东渡口` }, { timeLabel: '只有时间' }],
        facts: [{ s: '旧对象', p: '携带', o: '旧线索' }, { s: '最新对象', p: '实际携带', o: `事实开端${payload}最后交给摆渡人` }, { s: '半个关系', p: '携带' }],
    };
    const built = plan({ json, summaryLimit: 500 });
    const serialized = serializedSummary(built.messages);
    const { events, facts } = JSON.parse(serialized);
    assert.ok(serialized.length <= 500);
    assert.equal(events.at(-1).title, '最后事件');
    assert.match(events.at(-1).summary, /^情节开端.*〔…中间省略…〕.*反转在东渡口$/su);
    assert.deepEqual([facts.at(-1).subject, facts.at(-1).predicate], ['最新对象', '实际携带']);
    assert.match(facts.at(-1).value, /^事实开端.*〔…中间省略…〕.*最后交给摆渡人$/su);
    assert.doesNotMatch(serialized, /只有时间|半个关系/);
    assert.deepEqual(built.memoryInfo.summary, { limit: 500, chars: serialized.length, events: events.length, facts: facts.length, omitted: true });

    const crowded = plan({ summaryLimit: 500, json: {
        events: [
            { title: '不回填更早的条目', summary: '更早的故事' },
            { title: '不能只保留这个标题', timeLabel: '不能只保留这个时间', summary: '需'.repeat(1000) },
            { summary: '占满预算的完整最新摘要'.padEnd(380, '潮') },
        ],
        facts: [{ s: '关联'.repeat(250), p: '必须完整的谓词', o: '事实结论' }],
    } });
    const crowdedSummary = JSON.parse(serializedSummary(crowded.messages));
    assert.equal(crowdedSummary.events.length, 1);
    assert.match(crowdedSummary.events[0].summary, /^占满预算的完整最新摘要/);
    assert.deepEqual(crowdedSummary.facts, []);
    assert.equal(crowded.memoryInfo.summary.omitted, true);
});

test('the latest user question keeps its budget even before later replies, and draft instructions do not consume it', () => {
    const longQuestion = `问题开头${'问'.repeat(1800)}最后的特别条件🧭`;
    const messages = [{ role: 'user', content: longQuestion }, { role: 'assistant', content: '不要挤掉问题的后续回复' }];
    const chat = plan({ messages, historyLimit: 1000 });
    const draft = plan({ messages, historyLimit: 1000, mode: 'draft' });
    assert.deepEqual(chat.memoryInfo.history, { limit: 1000, chars: chat.messages.at(-1).content.length, count: 1, omitted: true });
    assert.match(chat.messages.at(-1).content, /^问题开头问+〔…中间省略…〕问+最后的特别条件🧭$/u);
    assert.deepEqual(draft.memoryInfo.history, chat.memoryInfo.history);
    assert.ok(draft.messages.at(-1).content.startsWith(`${chat.messages.at(-1).content}\n\n`));
    assert.match(draft.messages.at(-1).content, /只输出草稿/);

    const old = `较早的多轮前情${'情'.repeat(2700)}仍未失去最后提示`;
    const turns = [{ role: 'assistant', content: old }, ...Array.from({ length: 98 }, (unused, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant', content: `第${index}轮`,
    })), ...defaultMessages];
    const complete = plan({ messages: turns, historyLimit: 48000 });
    assert.deepEqual(complete.memoryInfo.history, { limit: 48000, chars: turns.reduce((total, turn) => total + turn.content.length, 0), count: 100, omitted: false });
    assert.equal(complete.messages[2].content, old);
    assert.equal(complete.messages.at(-1).content, question);
    for (let index = 2; index < complete.messages.length; index++) assert.notEqual(complete.messages[index].role, complete.messages[index - 1].role);
    assert.throws(() => plan({ messages: [...turns, ...defaultMessages] }), /invalid_plot_request/);
});

test('controller adjusts one memory component at a time and ignores forged iframe data and budgets', async () => {
    const chat = Array.from({ length: 8 }, (unused, index) => ({ mes: `正文${index}${'幕'.repeat(320)}` }));
    const messages = [{ role: 'user', content: `旧问题${'问'.repeat(1700)}` }, { role: 'assistant', content: `旧讨论${'议'.repeat(1700)}` }, ...defaultMessages];
    const store = { json: {
        events: Array.from({ length: 10 }, (unused, index) => ({ summary: `本地摘要${index}${'情'.repeat(180)}` })),
        facts: [{ s: '船长', p: '保护', o: '摆渡人' }],
        profiles: [{ name: '本地底稿人物', pinned: true, fields: {
            background: { value: '已确认人物身份', evidence: '不发送人物证据' }, appearance: '人'.repeat(1200),
        }, candidates: [{ field: 'personality', value: '不发送人物候选' }], history: [{ field: 'background', value: '不发送人物轨迹' }] },
        { name: '不发送未常驻人物', pinned: false, fields: { background: '不发送未常驻内容' } }],
        lore: [{ name: '本地世界设定', pinned: true, fields: { overview: '已确认世界规则', details: '界'.repeat(1450) },
            candidates: [{ field: 'rules', value: '不发送世界候选' }] }],
        plotCards: [{ goal: '不发送本地时间卡' }],
    } };
    const calls = [];
    const results = [];
    const controller = createPlotDiscussionController({
        getContext: () => ({ chatId: 'live', chat }), getStore: () => store,
        getConfig: () => ({ trigger: { profileCharBudget: 1000, loreCharBudget: 1300 } }),
        generate: input => { calls.push(input); return '离线回复'; }, post: result => results.push(result),
    });
    const forged = { chat: [{ mes: '伪造正文' }], json: { events: [{ summary: '伪造摘要' }] }, profiles: [{ name: '伪造人物' }], lore: [{ name: '伪造世界' }],
        trigger: { profileCharBudget: 32000, loreCharBudget: 32000 }, profileCharBudget: 32000, loreCharBudget: 32000, memoryInfo: { forged: '伪造统计' } };
    const request = { ...forged, chatId: 'live', messages, mode: 'chat', contextLimit: 1000, summaryLimit: 500, historyLimit: 1000 };
    const original = structuredClone(store);
    await controller.discuss({ ...request, requestId: 'base' });
    const stats = result => ({ body: result.contextInfo, ...result.memoryInfo });
    const scenarios = [
        ['body', { contextLimit: 7000 }], ['summary', { summaryLimit: 64000 }], ['history', { historyLimit: 48000 }],
        ['profiles', { includeProfiles: true }], ['lore', { includeLore: true }],
    ];
    for (const [component, options] of scenarios) {
        await controller.discuss({ ...request, ...options, requestId: component });
        const actual = stats(results.at(-1));
        for (const [key, baseline] of Object.entries(stats(results[0]))) {
            if (key === component) assert.notDeepEqual(actual[key], baseline, key);
            else assert.deepEqual(actual[key], baseline, key);
        }
    }
    assert.doesNotMatch(calls[0].messages[0].content, /本地底稿人物|本地世界设定/);
    assert.match(calls[4].messages[0].content, /本地底稿人物[\s\S]*已确认人物身份/);
    assert.doesNotMatch(calls[4].messages[0].content, /本地世界设定|人{100}/);
    assert.match(calls[5].messages[0].content, /本地世界设定[\s\S]*已确认世界规则/);
    assert.doesNotMatch(calls[5].messages[0].content, /本地底稿人物|界{100}/);
    assert.equal(results[4].memoryInfo.profiles.omittedFields, 1);
    assert.equal(results[5].memoryInfo.lore.omittedFields, 1);
    assert.ok(results[4].memoryInfo.profiles.chars < 1000);
    assert.ok(results[5].memoryInfo.lore.chars < 1300);
    for (const call of calls) {
        assert.doesNotMatch(call.messages[0].content, /伪造|不发送/);
        assert.match(call.messages[0].content, /正文7幕+$/);
    }
    assert.doesNotMatch(JSON.stringify(results), /伪造|本地摘要|本地底稿人物|本地世界设定|旧讨论/);
    assert.deepEqual(store, original);
    await controller.discuss({ ...request, requestId: 'too-many', messages: Array.from({ length: 101 }, () => defaultMessages[0]) });
    assert.equal(calls.length, 6);
    assert.match(results.at(-1).error, /无效/);
});
