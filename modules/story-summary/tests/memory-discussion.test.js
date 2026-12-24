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
