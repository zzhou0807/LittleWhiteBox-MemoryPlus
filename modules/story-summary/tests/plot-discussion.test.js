import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlotDiscussionMessages, createPlotDiscussionController, parsePlotDraft } from '../generate/plot-discussion.js';

const card = {
    id: 'draft-1', title: '离谷', targetTime: '离开药谷后的第三夜', goal: '找到信物',
    conditions: ['取得钥匙'], foreshadow: ['旧地图'], avoid: ['代玩家决定'],
    targetFloor: null, leadFloors: 10, status: 'active',
};
const request = (requestId = 'r1', mode = 'chat') => ({ chatId: 'a', requestId, mode, messages: [{ role: 'user', content: '三天后发生什么？' }] });

function fixture(generate, timeoutMs = 1000) {
    const state = { chatId: 'a', chat: [{ mes: '离开药谷', is_user: true }] };
    const store = { json: { events: [{ title: '离谷', timeLabel: '初夏', summary: '众人离谷' }], plotCards: [card] } };
    const sent = [];
    const controller = createPlotDiscussionController({
        getContext: () => state, getStore: () => store,
        getConfig: () => ({ api: { provider: 'openai', model: 'fake' }, gen: { temperature: 0.2 }, trigger: { useStream: false } }),
        generate, post: message => sent.push(message), timeoutMs,
    });
    return { state, store, sent, controller };
}

test('bounded multi-turn prompts anchor relative story time and exclude cards from factual context', () => {
    const messages = [{ role: 'user', content: '甲'.repeat(3000) }, { role: 'assistant', content: '可以' }, { role: 'user', content: '三天后' }];
    const prompt = buildPlotDiscussionMessages({ messages, mode: 'draft', json: { events: [{ summary: '已发生' }], plotCards: [card] }, chat: [{ mes: '离谷', is_user: true }] });
    assert.match(prompt[0].content, /锚定.*讨论时已知的故事时点或事件/);
    assert.match(prompt[0].content, /不要编造日期或楼层/);
    assert.match(prompt[0].content, /已发生/);
    assert.doesNotMatch(prompt[0].content, /找到信物/);
    assert.deepEqual(prompt.slice(1).map(item => item.role), ['user', 'assistant', 'user']);
    assert.equal(prompt[1].content, messages[0].content);
    assert.match(prompt.at(-1).content, /只输出草稿/);
    assert.match(prompt.at(-1).content, /1-3 条可自然形成的前置条件/);
    assert.match(prompt.at(-1).content, /非剧透铺垫/);
    assert.match(prompt.at(-1).content, /不要生成 id 或 status/);
});

test('draft schema is strict and rejects malformed or extra properties', () => {
    assert.deepEqual(parsePlotDraft(JSON.stringify(card)), card);
    for (const bad of [{ ...card, targetFloor: '3' }, { ...card, leadFloors: -1 }, { ...card, conditions: 'x' }, { ...card, extra: 1 }, { ...card, status: 'unknown' },
        { ...card, id: 3 }, { ...card, targetTime: null }, { ...card, goal: '' }, { ...card, avoid: null }, { ...card, conditions: ['甲'.repeat(501)] }]) {
        assert.throws(() => parsePlotDraft(JSON.stringify(bad)));
    }
    assert.throws(() => parsePlotDraft(`文字${JSON.stringify(card)}`));
    assert.throws(() => parsePlotDraft(`\`\`\`json\n${JSON.stringify(card)}\n\`\`\`\n额外文字`));
    assert.throws(() => parsePlotDraft(`\`\`\`json\n\`\`\`json\n${JSON.stringify(card)}\n\`\`\`\n\`\`\``));
    assert.throws(() => parsePlotDraft('{"title":"标题","goal":"目标","__proto__":{"polluted":true}}'));
    assert.throws(() => parsePlotDraft('{"title":"标题","goal":"目标","constructor":{}}'));
});

test('a single JSON fence and omitted optional fields get safe local defaults', () => {
    const draft = parsePlotDraft('```json\n{"title":"离谷","goal":"找到信物"}\n```');
    assert.match(draft.id, /^plot-/);
    assert.equal(draft.status, 'active');
    assert.equal(draft.targetTime, '');
    assert.equal(draft.targetFloor, null);
    assert.equal(draft.leadFloors, 10);
    assert.deepEqual(draft.conditions, []);
    assert.deepEqual(draft.foreshadow, []);
    assert.deepEqual(draft.avoid, []);
    assert.deepEqual(parsePlotDraft(`\`\`\`JSON\r\n${JSON.stringify(card)}\r\n\`\`\``), card);
});

test('multi-turn messages are alternating and every transport request ends with a user turn', () => {
    const cases = [
        [{ role: 'user', content: '一' }, { role: 'user', content: '二' }],
        [{ role: 'user', content: '一' }, { role: 'assistant', content: '二' }, { role: 'assistant', content: '三' }],
        [{ role: 'user', content: '旧' }, ...Array.from({ length: 20 }, (_, i) => ({ role: 'assistant', content: `回复${i}` }))],
    ];
    for (const mode of ['chat', 'draft']) for (const messages of cases) {
        const prompt = buildPlotDiscussionMessages({ messages, mode, json: {}, chat: [] });
        assert.equal(prompt[0].role, 'system');
        assert.equal(prompt[1].role, 'user');
        assert.equal(prompt.at(-1).role, 'user');
        for (let i = 2; i < prompt.length; i++) assert.notEqual(prompt[i].role, prompt[i - 1].role);
        if (mode === 'draft') assert.match(prompt.at(-1).content, /只输出草稿/);
    }
});

test('fake discussion uses configured summary channel without persisting; draft only returns a card', async () => {
    const calls = [];
    const f = fixture(async options => { calls.push(options); return calls.length === 1 ? '可以先寻找地图。' : JSON.stringify(card); });
    const before = structuredClone(f.store);
    await f.controller.discuss(request());
    await f.controller.discuss(request('r2', 'draft'));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].llmApi.model, 'fake');
    assert.equal(calls[0].useStream, false);
    assert.equal(f.sent[0].reply, '可以先寻找地图。');
    assert.equal(f.sent[0].card, undefined);
    assert.deepEqual(f.sent[1].card, card);
    assert.equal(f.sent[1].requestId, 'r2');
    assert.deepEqual(f.store, before);
});

test('concurrency, cancellation, switched chats, and late responses cannot publish stale results', async () => {
    const pending = [];
    const f = fixture(options => new Promise(resolve => pending.push({ resolve, signal: options.signal })));
    const first = f.controller.discuss(request());
    await f.controller.discuss(request('r2'));
    assert.match(f.sent[0].error, /正在进行/);
    assert.equal(f.controller.cancel('a', 'wrong'), false);
    assert.equal(f.controller.cancel('a', 'r1'), true);
    assert.equal(pending[0].signal.aborted, true);
    await first;
    const second = f.controller.discuss(request('r3'));
    f.state.chatId = 'b';
    f.controller.cancel();
    f.state.chatId = 'a';
    pending[0].resolve('过期回复');
    pending[1].resolve('切聊天后的过期回复');
    await second;
    assert.equal(f.sent.length, 1);
});

test('invalid drafts, transport errors and timeout are safe and do not leak details', async () => {
    const f = fixture(async () => '{"apiKey":"secret"}');
    await f.controller.discuss(request('bad', 'draft'));
    assert.match(f.sent[0].error, /有效/);
    assert.doesNotMatch(JSON.stringify(f.sent), /secret/);
    const broken = fixture(async () => { throw new Error('secret credential'); });
    await broken.controller.discuss(request());
    assert.doesNotMatch(JSON.stringify(broken.sent), /secret/);
    const slow = fixture(() => new Promise(() => {}), 15);
    await slow.controller.discuss(request());
    assert.match(slow.sent[0].error, /超时/);
    const invalid = fixture(async () => { throw new Error('must not run'); });
    await invalid.controller.discuss({ ...request(), messages: [{ role: 'system', content: '不允许' }] });
    assert.match(invalid.sent[0].error, /无效/);
});
