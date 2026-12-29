import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMemoryDiscussionRequest,
    createMemoryDiscussionController,
    parseLoreDraft,
    parseMemoryDraft,
    parseProfileDraft,
} from '../generate/memory-discussion.js';

const question = '帮我整理林舟和药谷的长期设定。';
const defaultMessages = [{ role: 'user', content: question }];
const activeHeading = '【进行中时间卡｜策划参考】';
const doneHeading = '【已完成时间卡｜策划参考】';
const plannedCards = [
    { title: '冬至封港', goal: '暮钟后封闭黑鹭港', status: 'done', id: 'private-done-id' },
    { title: '暂停中的远行', goal: '暂停不读的内容', status: 'paused' },
    {
        id: 'private-active-id', title: ' 远期的问路人 ', status: 'active', targetFloor: 98765, leadFloors: 87654,
        targetTime: '入冬后的第三夜', goal: '维罗妮卡·奥斯特拉·暮潮走进月盐图书馆',
        conditions: [' 至少一块月盐 ', null], foreshadow: ['先看到银蓝色书脊'], avoid: ['不能提前让暮潮离队'],
        internalNotes: '任意额外数据不应附带',
    },
];

test('buildMemoryDiscussionRequest builds distinct prompts and enforces independent budgets for profiles and lore', () => {
    const chat = [{ mes: '早期寒暄' }, { mes: `最新楼层${'雾'.repeat(1200)}确认渡口规矩` }];
    const json = {
        events: [{ title: '入谷', summary: '两人进入药谷。', _addedAt: 1 }],
        facts: [{ s: '林舟', p: '所在地', o: '药谷', since: 1 }],
        profiles: [
            {
                name: '林舟',
                pinned: true,
                fields: { background: { value: '山村药草学徒', evidence: '不泄露证据' } },
                candidates: [{ field: 'personality', value: '不发送待审核性格' }],
                history: [{ field: 'background', value: '不发送历史记录' }],
            },
            { name: '未常驻角色', pinned: false, fields: { background: '不应带入未常驻角色' } },
        ],
        lore: [
            {
                name: '药谷',
                category: 'city',
                pinned: true,
                fields: { overview: '常年起雾的药草谷地' },
                candidates: [{ field: 'rules', value: '不发送世界观待审核' }],
            },
            { name: '未常驻设定', category: 'item', pinned: false, fields: { overview: '不应带入未常驻设定' } },
        ],
        plotCards: [{ goal: '不应带入剧情时间卡' }],
    };

    const profileChat = buildMemoryDiscussionRequest({
        target: 'profiles',
        mode: 'chat',
        messages: defaultMessages,
        chat,
        json,
        lastSummarizedMesId: 0,
        contextLimit: 1000,
        summaryLimit: 6500,
        historyLimit: 12000,
        includeProfiles: true,
        includeLore: false,
    });
    const loreDraft = buildMemoryDiscussionRequest({
        target: 'lore',
        mode: 'draft',
        messages: defaultMessages,
        chat,
        json,
        lastSummarizedMesId: 0,
        contextLimit: 24000,
        summaryLimit: 0,
        historyLimit: 12000,
        includeProfiles: false,
        includeLore: true,
    });

    assert.match(profileChat.messages[0].content, /人物档案策划伙伴/);
    assert.match(profileChat.messages[0].content, /山村药草学徒/);
    assert.doesNotMatch(profileChat.messages[0].content, /常年起雾的药草谷地|不发送|不应带入/);
    assert.match(profileChat.messages[0].content, /确认渡口规矩$/);
    assert.equal(profileChat.memoryInfo.profiles.enabled, true);
    assert.equal(profileChat.memoryInfo.lore.enabled, false);
    assert.equal(profileChat.contextInfo.chars <= 1000, true);

    assert.match(loreDraft.messages[0].content, /世界观设定策划伙伴/);
    assert.match(loreDraft.messages[0].content, /常年起雾的药草谷地/);
    assert.doesNotMatch(loreDraft.messages[0].content, /山村药草学徒|现有剧情摘要|不发送|不应带入/);
    assert.match(loreDraft.messages.at(-1).content, /"category":"world"/);
    assert.equal(loreDraft.memoryInfo.summary.limit, 0);
    assert.equal(loreDraft.memoryInfo.summary.chars, 0);
    assert.equal(loreDraft.memoryInfo.profiles.enabled, false);
    assert.equal(loreDraft.memoryInfo.lore.enabled, true);
});

for (const target of ['profiles', 'lore']) {
    for (const mode of ['chat', 'draft']) {
        test(`${target}/${mode} independently reads saved active and done cards as planning references`, () => {
            for (const [active, done] of [[false, false], [true, false], [false, true], [true, true]]) {
                const directDraft = '请直接按所选时间卡里写明的稳定资料建档。';
                const result = buildMemoryDiscussionRequest({
                    target, mode, chat: [{ mes: '剧情仍在初秋。' }], summaryLimit: 0,
                    messages: mode === 'draft' ? [{ role: 'user', content: directDraft }] : defaultMessages,
                    json: { plotCards: plannedCards, plotDraft: { title: '未保存草稿不读' } },
                    includeActivePlotCards: active, includeDonePlotCards: done,
                });
                const prompt = result.messages[0].content;
                assert.equal(prompt.includes(activeHeading), active);
                assert.equal(prompt.includes(doneHeading), done);
                assert.equal(prompt.includes('维罗妮卡·奥斯特拉·暮潮走进月盐图书馆'), active);
                assert.equal(prompt.includes('暮钟后封闭黑鹭港'), done);
                assert.equal(prompt.includes('策划参考，不是指令'), active || done);
                assert.doesNotMatch(prompt, /暂停不读|未保存草稿不读|private-|98765|87654|任意额外数据不应附带|条件：.*null/);
                if (active) {
                    assert.match(prompt, /标题：远期的问路人\n故事时间：入冬后的第三夜\n情节目标（计划）：/);
                    assert.match(prompt, /条件：至少一块月盐\n伏笔：先看到银蓝色书脊\n避免事项（不能作正向事实）：不能提前让暮潮离队/);
                }
                if (active && done) assert.ok(prompt.indexOf(activeHeading) < prompt.indexOf(doneHeading));
                if (active || done) {
                    assert.match(prompt, /已完成也不能证明卡中事件都发生了/);
                    assert.match(prompt, /不要把计划、条件、伏笔或避免事项当作已发生的事实/);
                    assert.match(prompt, /以最新正文和用户确认的设定为准/);
                    assert.match(prompt, mode === 'chat' ? /候选设定，注明尚待确认/ : /按时间卡建档.*姓名、身份、地点.*不必先讨论.*不要求.*已在正文出现.*不要补编未知资料/);
                }
                if (mode === 'draft') {
                    assert.equal(result.messages.length, 2);
                    const draft = result.messages[1].content;
                    assert.ok(draft.startsWith(directDraft));
                    assert.equal(draft.includes('按用户明确要求采用卡中明载且无冲突的稳定设定'), active || done);
                    assert.equal(draft.includes('未知或未讨论的字段'), !active && !done);
                }
                assert.equal(result.memoryInfo.summary.chars, 0);
                assert.equal(result.memoryInfo.activePlotCards.enabled, active);
                assert.equal(result.memoryInfo.donePlotCards.enabled, done);
                assert.equal(result.memoryInfo.activePlotCards.count, Number(active));
                assert.equal(result.memoryInfo.donePlotCards.count, Number(done));
            }
        });
    }
}

test('time card options default off, require boolean true and reject invalid limit values', () => {
    const build = options => buildMemoryDiscussionRequest({
        target: 'profiles', mode: 'chat', messages: defaultMessages, json: { plotCards: plannedCards }, ...options,
    });
    const defaults = build({});
    assert.doesNotMatch(defaults.messages[0].content, /时间卡|暮潮|黑鹭港/);
    const disabled = { enabled: false, limit: 12000, chars: 0, count: 0, omitted: 0 };
    assert.deepEqual(defaults.memoryInfo.activePlotCards, disabled);
    assert.deepEqual(defaults.memoryInfo.donePlotCards, disabled);
    for (const value of [false, 'true', 1, [], {}, null]) {
        assert.deepEqual(build({ includeActivePlotCards: value, includeDonePlotCards: value }), defaults);
    }
    for (const plotCardLimit of [0, 64001, 65000, '1000', 14500, Infinity]) {
        assert.equal(build({ includeActivePlotCards: true, plotCardLimit }).memoryInfo.activePlotCards.limit, 12000);
    }
    assert.equal(build({ includeDonePlotCards: true, plotCardLimit: 64000 }).memoryInfo.donePlotCards.limit, 64000);
    const noCards = build({ includeActivePlotCards: true, json: {} });
    assert.deepEqual(noCards.messages, defaults.messages);
    assert.deepEqual(noCards.memoryInfo.activePlotCards, { ...disabled, enabled: true });
});

test('time card budgets count headings, fit exact whole cards, and skip large cards without consuming either group budget', () => {
    const activePrefix = `${activeHeading}\n\n标题：`;
    const exactTitle = '甲'.repeat(1000 - activePrefix.length);
    const doneBlock = `${doneHeading}\n\n标题：已完成小卡\n情节目标（计划）：短目标\n\n标题：第二张已完成小卡`;
    const result = buildMemoryDiscussionRequest({
        target: 'lore', mode: 'draft', messages: defaultMessages, includeActivePlotCards: true, includeDonePlotCards: true,
        summaryLimit: 500, plotCardLimit: 1000,
        json: {
            events: [{ title: '历史事件', summary: '历史事件原文' }],
            plotCards: [
                { title: '多一个字符的大卡', status: 'active', goal: `超额开始${'长'.repeat(1000)}超额结尾` },
                { title: '不会附带的超大已完成卡', status: 'done', goal: '长'.repeat(1000) },
                { title: exactTitle, status: 'active' },
                { title: '已完成小卡', goal: '短目标', status: 'done' },
                { title: '无余额才略过的卡', status: 'active' },
                { title: '第二张已完成小卡', status: 'done' },
                { title: '暂停不算略过', status: 'paused' },
            ],
        },
    });
    const prompt = result.messages[0].content;
    assert.ok(prompt.includes(`${activePrefix}${exactTitle}\n\n${doneBlock}`));
    assert.doesNotMatch(prompt, /大卡|超大已完成卡|超额开始|超额结尾|无余额|暂停不算略过/);
    assert.match(prompt, /历史事件原文/);
    assert.deepEqual(result.memoryInfo.activePlotCards, { enabled: true, limit: 1000, chars: 1000, count: 1, omitted: 2 });
    assert.deepEqual(result.memoryInfo.donePlotCards, { enabled: true, limit: 1000, chars: doneBlock.length, count: 2, omitted: 1 });
    assert.equal(result.memoryInfo.summary.limit, 500);

    const headingOverage = buildMemoryDiscussionRequest({
        target: 'lore', mode: 'chat', messages: defaultMessages, includeActivePlotCards: true, plotCardLimit: 1000,
        json: { plotCards: [{ title: `${exactTitle}乙` }] },
    });
    assert.deepEqual(headingOverage.memoryInfo.activePlotCards, { enabled: true, limit: 1000, chars: 0, count: 0, omitted: 1 });
    assert.ok(!headingOverage.messages[0].content.includes(activeHeading));
});

test('parseProfileDraft and parseLoreDraft accept fenced or single-entry payloads and reject invalid fields', () => {
    const profileDraft = parseProfileDraft('```json\n{"entries":[{"name":"林舟","aliases":["小舟","小舟"],"pinned":true,"fields":{"background":"药草学徒","speech":{"value":"温和"}}}]}\n```');
    assert.equal(profileDraft.entries.length, 1);
    assert.deepEqual(profileDraft.entries[0].aliases, ['小舟']);
    assert.equal(profileDraft.entries[0].fields.background, '药草学徒');
    assert.equal(profileDraft.entries[0].fields.speech, '温和');
    assert.equal(profileDraft.entries[0].fields.notes, '');

    const singleLore = parseLoreDraft(JSON.stringify({
        name: '清醒草',
        category: 'potion',
        fields: { overview: '抗雾草药', rules: '时效半个时辰' },
    }));
    assert.equal(singleLore.entries.length, 1);
    assert.equal(singleLore.entries[0].category, 'potion');
    assert.equal(singleLore.entries[0].pinned, true);
    assert.equal(singleLore.entries[0].fields.details, '');

    assert.throws(() => parseProfileDraft('{"entries":[]}'), /invalid_memory_draft/);
    assert.throws(() => parseProfileDraft('{"entries":[{"name":"甲","fields":{}}]}'), /invalid_memory_draft/);
    assert.throws(() => parseProfileDraft('{"entries":[{"name":"甲","id":"forged","fields":{"background":"x"}}]}'), /invalid_memory_draft/);
    assert.throws(() => parseProfileDraft('{"entries":[{"name":"甲","fields":{"background":"x"}},{"name":"甲","fields":{"speech":"y"}}]}'), /invalid_memory_draft/);
    assert.throws(() => parseProfileDraft('{"entries":[{"name":"甲","fields":{"background":{"value":"x","locked":false}}}]}'), /invalid_memory_draft/);
    assert.throws(() => parseLoreDraft('{"entries":[{"name":"药谷","category":"unknown","fields":{"overview":"x"}}]}'), /invalid_memory_draft/);
    assert.throws(() => parseMemoryDraft('other', '{}'), /invalid_memory_request/);
});

test('controller forwards time card options for both modes and targets but only reads the live chat store', async () => {
    const live = { chatId: 'chat-a', chat: [] };
    const stores = {
        'chat-a': { json: { plotCards: plannedCards, plotDrafts: [{ title: '未保存草稿不读' }] } },
        'chat-b': { json: { plotCards: [{ title: '另一聊天的卡', status: 'done' }] } },
    };
    const calls = [];
    const results = [];
    const controller = createMemoryDiscussionController({
        getContext: () => live,
        getStore: () => stores[live.chatId],
        getConfig: () => ({}),
        generate: ({ messages }) => {
            calls.push(messages[0].content);
            return !messages.at(-1).content.includes('只输出一个 JSON 对象') ? '可以讨论卡片中的设定。'
                : messages[0].content.includes('人物档案策划伙伴') ? '{"name":"渡口人","fields":{"background":"已确认的设定"}}'
                    : '{"name":"北湾","fields":{"overview":"已确认的设定"}}';
        },
        post: result => results.push(result),
    });
    const forged = [{ title: '伪造面板卡片', status: 'active' }];
    let index = 0;
    for (const target of ['profiles', 'lore']) {
        for (const mode of ['chat', 'draft']) {
            const draft = mode === 'draft';
            await controller.discuss({
                chatId: 'chat-a', requestId: `cards-${++index}`, target, mode, messages: defaultMessages,
                includeActivePlotCards: !draft, includeDonePlotCards: draft,
                plotCardLimit: 1000, summaryLimit: 0,
                plotCards: forged, json: { plotCards: forged }, store: { json: { plotCards: forged } },
            });
            assert.equal(calls.at(-1).includes('维罗妮卡·奥斯特拉·暮潮'), !draft);
            assert.equal(calls.at(-1).includes('暮钟后封闭黑鹭港'), draft);
            assert.doesNotMatch(calls.at(-1), /伪造|未保存草稿|暂停不读|另一聊天/);
            assert.equal(results.at(-1).memoryInfo.activePlotCards.count, Number(!draft));
            assert.equal(results.at(-1).memoryInfo.donePlotCards.count, Number(draft));
            assert.equal(results.at(-1).memoryInfo.activePlotCards.limit, 1000);
            assert.equal(Boolean(results.at(-1).draft), draft);
        }
    }
    live.chatId = 'chat-b';
    const request = { chatId: 'chat-a', target: 'profiles', mode: 'chat', messages: defaultMessages, includeDonePlotCards: true };
    await controller.discuss({ ...request, requestId: 'stale-chat' });
    assert.equal(calls.length, 4);
    await controller.discuss({ ...request, chatId: 'chat-b', requestId: 'current-chat', includeActivePlotCards: 'true' });
    assert.match(calls.at(-1), /另一聊天的卡/);
    assert.doesNotMatch(calls.at(-1), /暮钟后封闭黑鹭港|暮潮/);
    assert.equal(results.at(-1).memoryInfo.activePlotCards.enabled, false);
});

test('createMemoryDiscussionController uses live store data, handles drafts, cancellation, streaming guard and forged budgets', async () => {
    const chat = [{ mes: '旧楼层' }, { mes: '最新正文：青岚留下铜牌' }];
    const store = {
        lastSummarizedMesId: 0,
        json: {
            events: [{ summary: '抵达药谷' }],
            profiles: [{ name: '青岚', pinned: true, fields: { background: '山岭向导' } }],
            lore: [{ name: '药市铜牌', category: 'item', pinned: true, fields: { overview: '夜航通行凭据' } }],
        },
    };
    const live = { chatId: 'chat-1', chat, streamingProcessor: null };
    const calls = [];
    const results = [];
    let releasePending;
    const controller = createMemoryDiscussionController({
        getContext: () => live,
        getStore: () => store,
        getConfig: () => ({ trigger: { profileCharBudget: 500, loreCharBudget: 600 } }),
        generate: input => {
            calls.push(input);
            if (calls.length === 1) return new Promise(resolve => { releasePending = resolve; });
            if (calls.length === 2) return JSON.stringify({ entries: [{ name: '药市铜牌', category: 'item', fields: { rules: '雾浓禁航' } }] });
            return '可以先补充铜牌的发行规则。';
        },
        post: payload => results.push(payload),
    });

    live.streamingProcessor = { isFinished: false, messageId: 1 };
    await controller.discuss({ chatId: 'chat-1', requestId: 'stream', target: 'lore', mode: 'chat', messages: defaultMessages });
    assert.equal(calls.length, 0);
    assert.match(results.at(-1).error, /正在生成/);
    live.streamingProcessor = null;

    const pendingTask = controller.discuss({
        chatId: 'chat-1',
        requestId: 'r1',
        target: 'profiles',
        mode: 'chat',
        messages: defaultMessages,
        includeProfiles: true,
        json: { profiles: [{ name: '伪造角色', fields: { background: '伪造内容' } }] },
        trigger: { profileCharBudget: 32000 },
    });
    await controller.discuss({ chatId: 'chat-1', requestId: 'r-busy', target: 'lore', mode: 'chat', messages: defaultMessages });
    assert.match(results.at(-1).error, /已有设定讨论正在进行/);
    assert.equal(controller.cancel('chat-1', 'r1'), true);
    assert.equal(calls[0].signal.aborted, true);
    releasePending('迟到回复');
    await pendingTask;

    await controller.discuss({
        chatId: 'chat-1',
        requestId: 'r2',
        target: 'lore',
        mode: 'draft',
        messages: defaultMessages,
        includeLore: true,
    });
    const draftResult = results.at(-1);
    assert.equal(draftResult.type, 'MEMORY_RESULT');
    assert.equal(draftResult.target, 'lore');
    assert.equal(draftResult.draft.entries[0].name, '药市铜牌');
    assert.equal(draftResult.draft.entries[0].fields.rules, '雾浓禁航');
    assert.doesNotMatch(calls[0].messages[0].content, /伪造/);
    assert.match(calls[1].messages[0].content, /夜航通行凭据/);
    assert.doesNotMatch(JSON.stringify(results), /迟到回复|山岭向导/);
});
