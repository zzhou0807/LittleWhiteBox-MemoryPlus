import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { parseHTML } from 'linkedom';
import { mountPlotCards } from '../ui/plot-cards.js';
import { formatPlotCards, normalizePlotCards } from '../data/plot-cards.js';
import { buildPlotRequest } from '../generate/plot-discussion.js';

let root;
let ui;
let sent;
let previewOptions;
const savedCard = { id: 'one', title: '秋日重逢', targetTime: '入秋', goal: '见面', conditions: ['完成调查'], foreshadow: ['提及集市'], avoid: ['不要跳时'], targetFloor: 30, leadFloors: 10, status: 'active' };
const truncatedContext = { limit: 17000, chars: 16850, firstFloor: 32, lastFloor: 36, floorCount: 4, unsummarizedCount: 4, partialFloors: [32], omittedUnsummarized: 2 };
const memoryInfo = {
    summary: { limit: 6500, chars: 5132, events: 7, facts: 3, omitted: true },
    history: { limit: 12000, chars: 412, count: 4, omitted: false },
    profiles: { enabled: true, chars: 223, omittedFields: 2 },
    lore: { enabled: false, chars: 0, omittedFields: 0 },
};
const defaultOptions = { contextLimit: 24000, summaryLimit: 6500, historyLimit: 12000, includeProfiles: false, includeLore: false };
const customOptions = { contextLimit: 17000, summaryLimit: 0, historyLimit: 48000, includeProfiles: true, includeLore: true };

beforeEach(() => {
    const { document } = parseHTML('<html><body><div id="root"></div></body></html>');
    globalThis.document = document;
    root = document.getElementById('root');
    sent = [];
    previewOptions = null;
    ui = mountPlotCards(root, {
        normalizePlotCards,
        formatPlotCards: (cards, options) => { previewOptions = options; return formatPlotCards(cards, options); },
        postMessage: (type, data) => sent.push({ type, ...structuredClone(data) }),
    });
});

function findButton(text, within = root) {
    const target = [...within.querySelectorAll('button')].find(item => item.textContent === text);
    assert.ok(target, `缺少按钮 ${text}`);
    return target;
}

function click(text, within = root) {
    const target = findButton(text, within);
    assert.equal(target.disabled, false, `${text} 已禁用`);
    target.click();
}

function field(label) {
    const result = root.querySelector(`[aria-label="${label}"]`);
    assert.ok(result, `缺少字段 ${label}`);
    return result;
}

function sendDiscussion(text, mode = 'chat') {
    field('讨论内容').value = text;
    click(mode === 'chat' ? '发送讨论' : '根据讨论生成草稿');
    return sent.at(-1);
}

function sliderFor(key) {
    return root.querySelector(`#plot-${key}-range`);
}

function slideTo(key, limit) {
    const slider = sliderFor(key);
    assert.equal(slider.disabled, false);
    slider.value = String(limit);
    slider.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
}

function slideContextTo(limit) {
    slideTo('context', limit);
}

function sourceFor(key) {
    return root.querySelector(`#plot-include-${key}`);
}

function selectSources(includeProfiles, includeLore) {
    sourceFor('profiles').checked = includeProfiles;
    sourceFor('lore').checked = includeLore;
}

function customizeMemory() {
    slideTo('context', customOptions.contextLimit);
    slideTo('summary', customOptions.summaryLimit);
    slideTo('history', customOptions.historyLimit);
    selectSources(true, true);
}

function assertControlsDisabled(disabled) {
    for (const input of root.querySelectorAll('.plot-memory-settings input')) assert.equal(input.disabled, disabled);
}

function assertRequestOptions(request, expected) {
    const { contextLimit, summaryLimit, historyLimit, includeProfiles, includeLore } = request;
    assert.deepEqual({ contextLimit, summaryLimit, historyLimit, includeProfiles, includeLore }, expected);
}

test('近期正文使用原生滑块并实时显示字符数，讨论和草稿都发送当前的数值', () => {
    const slider = root.querySelector('input[type="range"]');
    const value = root.querySelector('.plot-context-value');
    assert.equal(root.querySelector(`label[for="${slider.id}"]`).textContent, '近期正文上限');
    assert.deepEqual(['min', 'max', 'step'].map(attr => slider.getAttribute(attr)), ['1000', '96000', '1000']);
    assert.deepEqual([...root.querySelector('.plot-context-ticks').children].map(tick => tick.textContent), ['1,000', '96,000']);
    assert.equal(slider.value, '24000');
    assert.equal(slider.disabled, true);
    assert.equal(value.textContent, '24,000 字符');

    ui.setTimeline('chat-a', [], 30);
    slideContextTo(17000);
    assert.equal(value.textContent, '17,000 字符');
    assert.equal(slider.getAttribute('aria-valuetext'), '17,000 字符');
    assert.equal(sent.length, 0);
    const discussion = sendDiscussion('看看刚发生的事');
    assert.equal(discussion.mode, 'chat');
    assert.equal(discussion.contextLimit, 17000);
    assert.equal(slider.disabled, true);
    ui.handleResult({ chatId: discussion.chatId, requestId: discussion.requestId, reply: '旧宿主兼容答复' });
    assert.equal(slider.disabled, false);
    assert.equal(root.querySelector('.plot-context-result').hidden, true);

    for (const limit of [1000, 96000, 41000]) {
        slideContextTo(limit);
        const draftRequest = sendDiscussion('', 'draft');
        assert.equal(draftRequest.mode, 'draft');
        assert.equal(draftRequest.contextLimit, limit);
        assert.equal(slider.disabled, true);
        click('取消请求');
    }
    assert.deepEqual([...new Set(sent.map(message => message.type))], ['PLOT_DISCUSS', 'PLOT_CANCEL']);
});

test('折叠设置不挡讨论操作，历史总结与讨论记忆各有原生滑块和独立来源开关', () => {
    const settings = root.querySelector('details.plot-memory-settings');
    assert.equal(settings.hasAttribute('open'), false);
    assert.match(settings.firstElementChild.textContent, /讨论资料设置/);
    assert.equal(settings.previousElementSibling.previousElementSibling.contains(findButton('发送讨论')), true);
    assert.equal(settings.contains(findButton('根据讨论生成草稿')), false);
    assert.match(settings.textContent, /非 token.*模型开销/);
    assertControlsDisabled(true);
    for (const [key, title, bounds, value] of [
        ['summary', '历史总结上限', ['0', '64000', '500'], '6500'],
        ['history', '讨论记忆上限', ['1000', '48000', '1000'], '12000'],
    ]) {
        const input = sliderFor(key);
        assert.equal(input.type, 'range');
        assert.equal(root.querySelector(`label[for="${input.id}"]`).textContent, title);
        assert.deepEqual(['min', 'max', 'step'].map(attr => input.getAttribute(attr)), bounds);
        assert.equal(input.value, value);
    }
    for (const [key, label] of [['profiles', '读取人物底稿'], ['lore', '读取世界观设定']]) {
        const input = sourceFor(key);
        assert.equal(input.type, 'checkbox');
        assert.equal(input.closest('label').textContent, label);
        assert.equal(input.checked, false);
    }

    ui.setTimeline('chat-a', null, 25);
    assertControlsDisabled(true);
    ui.setTimeline('chat-a', [], 25);
    assertControlsDisabled(false);
    slideTo('summary', 0);
    assert.equal(sliderFor('summary').getAttribute('aria-valuetext'), '0 字符');
    assert.equal(sliderFor('history').getAttribute('aria-valuetext'), '12,000 字符');
    slideTo('history', 48000);
    sourceFor('profiles').checked = true;
    assert.equal(sourceFor('lore').checked, false);
    assert.equal(sliderFor('context').value, '24000');
    assert.equal(sent.length, 0);
    const discussion = sendDiscussion('只参考人物底稿');
    assertRequestOptions(discussion, { ...defaultOptions, summaryLimit: 0, historyLimit: 48000, includeProfiles: true });
    assertControlsDisabled(true);
    ui.handleResult({ chatId: discussion.chatId, requestId: discussion.requestId, reply: '已收到讨论' });
    assertControlsDisabled(false);

    slideTo('summary', 64000);
    slideTo('history', 1000);
    selectSources(false, true);
    assert.equal(sliderFor('summary').getAttribute('aria-valuetext'), '64,000 字符');
    assert.equal(sliderFor('history').getAttribute('aria-valuetext'), '1,000 字符');
    const draftRequest = sendDiscussion('', 'draft');
    assertRequestOptions(draftRequest, { ...defaultOptions, summaryLimit: 64000, historyLimit: 1000, includeLore: true });
    assert.deepEqual(draftRequest.messages, [...discussion.messages, { role: 'assistant', content: '已收到讨论' }]);
    assertControlsDisabled(true);
    click('取消请求');
    assertControlsDisabled(false);
});

test('独立显示上次请求的正文范围、字符数和省略，不展示原文或把滑块值当成上次统计', () => {
    ui.setTimeline('chat-a', [], 36);
    slideContextTo(17000);
    const request = sendDiscussion('看看近期剧情');
    const stats = root.querySelector('.plot-context-result');
    ui.handleResult({ chatId: request.chatId, requestId: request.requestId, reply: '可以继续', contextInfo: { ...truncatedContext, content: '不能展示的正文' } });
    assert.equal(stats.hidden, false);
    assert.equal(stats.getAttribute('role'), 'status');
    assert.match(stats.textContent, /上次请求附带正文.*#32 至 #36.*共 4 楼.*16,850 字符.*上限 17,000 字符/);
    assert.match(stats.textContent, /#32 有部分省略，已保留结尾.*2 楼未总结正文整楼省略.*调高滑块/);
    assert.doesNotMatch(stats.textContent, /不能展示的正文|模型已读|仅保留/);
    slideContextTo(42000);
    ui.setTimeline('chat-a', [], 37);
    assert.match(stats.textContent, /上限 17,000 字符/);
    assert.equal(root.querySelector('.plot-context-range').value, '42000');
    const draftRequest = sendDiscussion('', 'draft');
    assert.equal(stats.hidden, true);
    ui.handleResult({ chatId: draftRequest.chatId, requestId: draftRequest.requestId, card: savedCard, contextInfo: { firstFloor: 0, lastFloor: 0, chars: 201 } });
    assert.equal(stats.hidden, false);
    assert.match(stats.textContent, /#0.*201 字符/);
    assert.doesNotMatch(stats.textContent, /undefined|null|上限|省略/);
    ui.setTimeline('chat-b', [], 0);
    assert.equal(stats.hidden, true);
    assert.equal(stats.textContent, '');
    assert.equal(root.querySelector('.plot-context-range').value, '24000');
});

test('无正文与缺失统计不虚构楼层、字符数或截断信息', () => {
    ui.setTimeline('chat-a', [], 0);
    const stats = root.querySelector('.plot-context-result');
    const empty = sendDiscussion('空聊天');
    ui.handleResult({ chatId: empty.chatId, requestId: empty.requestId, reply: '空正文', contextInfo: { limit: 24000, chars: 0, firstFloor: null, lastFloor: null, floorCount: 0 } });
    assert.equal(stats.hidden, false);
    assert.match(stats.textContent, /未附带正文楼层.*0 字符/);
    assert.doesNotMatch(stats.textContent, /#|省略/);
    for (const contextInfo of [undefined, null, {}, { firstFloor: '0', limit: 24000, chars: '10', partialFloors: [null, '1'] }]) {
        const request = sendDiscussion('检查兼容');
        ui.handleResult({ chatId: request.chatId, requestId: request.requestId, reply: '仍可回复', contextInfo });
        assert.equal(stats.hidden, true);
        assert.equal(stats.textContent, '');
    }
});

test('正文和记忆统计可同时展示，按请求实际用量显示且不会泄露资料内容', () => {
    ui.setTimeline('chat-a', [], 36);
    const request = sendDiscussion('看看过去的情节');
    const stats = root.querySelector('.plot-context-result');
    ui.handleResult({
        chatId: request.chatId, requestId: request.requestId, reply: '可以继续', contextInfo: truncatedContext,
        memoryInfo: { ...memoryInfo, summary: { ...memoryInfo.summary, content: '<img src=x>私密历史总结' } },
    });
    assert.equal(stats.hidden, false);
    assert.match(stats.textContent, /上次请求附带正文.*上次请求附带记忆/);
    assert.match(stats.textContent, /历史总结：5,132 \/ 6,500 字符 · 7 条事件 · 3 条事实 · 有省略/);
    assert.match(stats.textContent, /讨论记忆：412 \/ 12,000 字符 · 4 条消息/);
    assert.match(stats.textContent, /人物底稿：223 字符 · 省略 2 个字段/);
    assert.match(stats.textContent, /世界观设定：未开启/);
    assert.doesNotMatch(stats.textContent, /私密历史总结|模型已读/);
    assert.equal(stats.querySelector('img'), null);

    customizeMemory();
    assert.match(stats.textContent, /5,132 \/ 6,500 字符/);
    assert.match(stats.textContent, /世界观设定：未开启/);
    const draftRequest = sendDiscussion('', 'draft');
    assert.equal(stats.hidden, true);
    ui.handleResult({
        chatId: draftRequest.chatId, requestId: draftRequest.requestId, card: savedCard,
        memoryInfo: {
            summary: { limit: 0, chars: 0, events: 0, facts: 0, omitted: true },
            history: { limit: 48000, chars: 412, count: 2, omitted: true },
            profiles: { enabled: true, chars: 0, omittedFields: 0 },
            lore: { enabled: true, chars: 25, omittedFields: 0 },
        },
    });
    assert.equal(stats.hidden, false);
    assert.doesNotMatch(stats.textContent, /上次请求附带正文|未开启|省略 0 个字段/);
    assert.equal(stats.querySelector('.plot-memory-readout p').textContent, '历史总结：未附带');
    assert.doesNotMatch(stats.textContent, /0 \/ 0 字符/);
    assert.match(stats.textContent, /讨论记忆：412 \/ 48,000 字符 · 2 条消息 · 有省略/);
    assert.match(stats.textContent, /人物底稿：0 字符.*世界观设定：25 字符/);
});

test('缺失与异常记忆统计不虚构数据，也不阻止显示有效的部分', () => {
    ui.setTimeline('chat-a', [], 0);
    const stats = root.querySelector('.plot-context-result');
    for (const invalid of [undefined, null, [], {}, { summary: { limit: 6500, chars: '123', events: -1, omitted: 'true' }, history: [], profiles: { enabled: true, omittedFields: -1 }, lore: { enabled: 'false', chars: Infinity } }]) {
        const request = sendDiscussion('检查记忆统计');
        ui.handleResult({ chatId: request.chatId, requestId: request.requestId, reply: '仍可回复', memoryInfo: invalid });
        assert.equal(stats.hidden, true);
        assert.equal(stats.textContent, '');
    }
    const request = sendDiscussion('只显示确认的数据');
    ui.handleResult({
        chatId: request.chatId, requestId: request.requestId, reply: '仍可回复',
        memoryInfo: { summary: { events: 1, limit: 6500 }, history: { chars: 39, limit: 1234 }, lore: { enabled: false } },
    });
    assert.equal(stats.hidden, false);
    assert.match(stats.textContent, /历史总结：1 条事件.*讨论记忆：39 字符.*世界观设定：未开启/);
    assert.doesNotMatch(stats.textContent, /人物底稿|省略|6,500|1,234|undefined|null/);
});

test('空总结聊天可以讨论、手动建卡并等待宿主保存确认', () => {
    ui.setTimeline('chat-a', [], 0);
    const request = sendDiscussion('计划一个重逢');
    assert.equal(request.type, 'PLOT_DISCUSS');
    assertRequestOptions(request, defaultOptions);
    assert.deepEqual(request.messages, [{ role: 'user', content: '计划一个重逢' }]);
    ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: '需要什么条件？' });
    click('＋ 手动建卡');
    field('标题（必填）').value = '秋日重逢';
    field('故事内大致时点').value = '入秋';
    click('核准并加入待保存');
    assert.equal(sent.filter(message => message.type === 'UPDATE_SECTION').length, 0);
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /没有可注入/);
    assert.equal(previewOptions.floor, 0);
    assert.equal(previewOptions.chat.length, 1);
    click('保存更改');
    const update = sent.at(-1);
    assert.equal(update.type, 'UPDATE_SECTION');
    assert.equal(update.section, 'plotCards');
    assert.equal(update.chatId, 'chat-a');
    assert.equal(update.data[0].targetFloor, null);
    assert.equal(update.data[0].leadFloors, 10);
    assert.match(root.querySelector('.plot-status').textContent, /等待宿主确认/);
    ui.setTimeline('chat-a', update.data, 0);
    assert.match(root.querySelector('.plot-status').textContent, /确认更新/);
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /秋日重逢/);
});

test('多轮讨论生成草稿，编辑核准之前绝不写入，刷新不覆盖草稿', () => {
    ui.setTimeline('chat-a', [savedCard], 21);
    const first = sendDiscussion('想安排重逢');
    ui.handleResult({ chatId: 'chat-a', requestId: first.requestId, reply: '先铺垫集市？' });
    const second = sendDiscussion('好，但不要跳时');
    assert.deepEqual(second.messages.map(message => message.role), ['user', 'assistant', 'user']);
    ui.handleResult({ chatId: 'chat-a', requestId: second.requestId, reply: '明白。' });
    click('根据讨论生成草稿');
    const draftRequest = sent.at(-1);
    assert.equal(draftRequest.mode, 'draft');
    ui.handleResult({ chatId: 'chat-a', requestId: draftRequest.requestId, reply: '这是草稿', card: { ...savedCard, id: 'untrusted-id', title: '模型草稿' } });
    field('标题（必填）').value = '我的未保存草稿';
    ui.setTimeline('chat-a', [savedCard], 22);
    assert.equal(field('标题（必填）').value, '我的未保存草稿');
    assert.equal([...root.querySelectorAll('button')].find(button => button.textContent === '根据讨论生成草稿').disabled, true);
    click('核准并加入待保存');
    assert.equal(sent.filter(message => message.type === 'UPDATE_SECTION').length, 0);
    click('保存更改');
    const update = sent.at(-1);
    assert.equal(update.data[1].title, '我的未保存草稿');
    assert.notEqual(update.data[1].id, 'untrusted-id');
    ui.setTimeline('chat-a', update.data, 22);
});

test('切聊天取消旧请求并清空讨论和草稿，迟到回复不能污染新聊天', () => {
    ui.setTimeline('chat-a', [], 10);
    customizeMemory();
    const request = sendDiscussion('旧聊天私密讨论');
    click('＋ 手动建卡');
    field('标题（必填）').value = '旧草稿';
    click('重新讨论');
    ui.setTimeline('chat-b', [], 2);
    assert.deepEqual(sent.at(-1), { type: 'PLOT_CANCEL', chatId: 'chat-a', requestId: request.requestId });
    assert.doesNotMatch(root.textContent, /旧聊天私密讨论|旧草稿/);
    assert.equal(root.querySelector('.plot-editor').hidden, true);
    assert.equal(root.querySelector('.plot-restart-confirmation').hidden, true);
    assert.equal(root.querySelector('.plot-context-value').textContent, '24,000 字符');
    const next = sendDiscussion('新聊天');
    ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: '迟到回复', card: savedCard, contextInfo: truncatedContext, memoryInfo });
    ui.handleResult({ chatId: 'chat-a', requestId: next.requestId, reply: '迟到回复', contextInfo: truncatedContext, memoryInfo });
    assert.doesNotMatch(root.textContent, /迟到回复/);
    assert.equal(root.querySelector('.plot-context-result').hidden, true);
    assert.equal(next.chatId, 'chat-b');
    assertRequestOptions(next, defaultOptions);
});

test('错误和取消保留讨论，可重试且忽略已取消结果', () => {
    ui.setTimeline('chat-a', [], 2);
    const first = sendDiscussion('请讨论');
    ui.handleResult({ chatId: 'chat-a', requestId: first.requestId, error: '模拟失败', contextInfo: truncatedContext, memoryInfo });
    assert.match(root.querySelector('.plot-status').textContent, /模拟失败/);
    assert.equal(root.querySelector('.plot-context-result').hidden, true);
    click('发送讨论');
    const retry = sent.at(-1);
    assert.deepEqual(retry.messages, first.messages);
    click('取消请求');
    assert.equal(sent.at(-1).type, 'PLOT_CANCEL');
    ui.handleResult({ chatId: 'chat-a', requestId: retry.requestId, reply: '不应出现', contextInfo: truncatedContext, memoryInfo });
    assert.doesNotMatch(root.textContent, /不应出现/);
    assert.equal(root.querySelector('.plot-context-result').hidden, true);
    assert.match(root.querySelector('.plot-status').textContent, /已取消/);
});

test('重新讨论须二次确认；取消保留讨论，确认仅清空讨论并保留上限、来源开关、草稿和待保存更改', () => {
    ui.setTimeline('chat-a', [savedCard], 36);
    click('暂停');
    customizeMemory();
    const request = sendDiscussion('之前的剧情计划', 'draft');
    ui.handleResult({ chatId: request.chatId, requestId: request.requestId, reply: '旧讨论答复', card: savedCard, contextInfo: truncatedContext, memoryInfo });
    field('标题（必填）').value = '未保存的草稿';
    field('讨论内容').value = '之前未发送的文字';
    const stats = root.querySelector('.plot-context-result');
    const confirmation = root.querySelector('.plot-restart-confirmation');

    click('重新讨论');
    assert.equal(confirmation.hidden, false);
    assert.equal(findButton('重新讨论').getAttribute('aria-expanded'), 'true');
    assert.match(confirmation.textContent, /清空讨论记录、未发送内容.*保留全部上限、来源开关.*不影响已保存卡片、聊天或总结/);
    assert.equal(findButton('发送讨论').disabled, true);
    assert.equal(sent.length, 1);
    click('取消清空', confirmation);
    assert.equal(confirmation.hidden, true);
    assert.equal(stats.hidden, false);
    assert.equal(field('讨论内容').value, '之前未发送的文字');
    assert.match(root.querySelector('.plot-transcript').textContent, /旧讨论答复/);

    click('重新讨论');
    click('确认清空讨论', confirmation);
    assert.equal(confirmation.hidden, true);
    assert.equal(stats.hidden, true);
    assert.equal(field('讨论内容').value, '');
    assert.doesNotMatch(root.querySelector('.plot-transcript').textContent, /之前的剧情计划|旧讨论答复/);
    assert.equal(root.querySelector('.plot-context-range').value, '17000');
    assert.equal(field('标题（必填）').value, '未保存的草稿');
    assert.match(root.querySelector('.plot-list').textContent, /已暂停/);
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /条件：完成调查/);
    assert.equal(sent.length, 1);
    const next = sendDiscussion('新的剧情计划');
    assert.deepEqual(next.messages, [{ role: 'user', content: '新的剧情计划' }]);
    assertRequestOptions(next, customOptions);
});

for (const mode of ['chat', 'draft']) {
    test(`重新讨论取消在途 ${mode} 请求，可立即发起只含新内容的讨论并忽略迟到结果`, () => {
        ui.setTimeline('chat-a', [], 2);
        customizeMemory();
        const old = sendDiscussion('在途的旧讨论', mode);
        field('讨论内容').value = '尚未发送';
        const confirmation = root.querySelector('.plot-restart-confirmation');
        click('重新讨论');
        assert.equal(sent.length, 1);
        assert.equal(findButton('取消请求').hidden, false);
        assert.equal(findButton('取消清空', confirmation).hidden, false);
        click('确认清空讨论', confirmation);
        assert.deepEqual(sent.slice(1), [{ type: 'PLOT_CANCEL', chatId: old.chatId, requestId: old.requestId }]);
        assert.equal(field('讨论内容').value, '');
        const fresh = sendDiscussion('立即开启新讨论');
        assert.deepEqual(fresh.messages, [{ role: 'user', content: '立即开启新讨论' }]);
        assertRequestOptions(fresh, customOptions);

        ui.handleResult({ chatId: old.chatId, requestId: old.requestId, reply: '过期的结果', card: savedCard, contextInfo: truncatedContext, memoryInfo });
        assert.equal(root.querySelector('.plot-context-result').hidden, true);
        assert.equal(root.querySelector('.plot-editor').hidden, true);
        assert.doesNotMatch(root.textContent, /过期的结果|在途的旧讨论/);
        assertControlsDisabled(true);
        ui.handleResult({ chatId: fresh.chatId, requestId: fresh.requestId, error: '新讨论失败' });
        click('重新讨论');
        click('确认清空讨论', confirmation);
        assert.equal(root.querySelector('.plot-status').classList.contains('error'), false);
        assert.doesNotMatch(root.textContent, /新讨论失败/);
        assert.deepEqual(sent.map(message => message.type), ['PLOT_DISCUSS', 'PLOT_CANCEL', 'PLOT_DISCUSS']);
    });
}

test('只发最近 100 条，并合并 UI 侧省略与宿主统计；恰好 100 条不报省略', () => {
    ui.setTimeline('chat-a', [], 2);
    const stats = root.querySelector('.plot-context-result');
    for (let index = 0; index < 50; index++) {
        const request = sendDiscussion(`第 ${index} 轮`);
        ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: `回复 ${index}` });
    }
    const exact = sendDiscussion('', 'draft');
    assert.equal(exact.messages.length, 100);
    const exactPrompt = buildPlotRequest({ ...exact, chat: [], json: {} });
    assert.equal(exactPrompt.memoryInfo.history.omitted, false);
    ui.handleResult({ chatId: 'chat-a', requestId: exact.requestId, card: savedCard, memoryInfo: exactPrompt.memoryInfo });
    assert.match(stats.textContent, /讨论记忆：[^：]*100 条消息/);
    assert.doesNotMatch(stats.textContent, /有省略/);

    const last = sendDiscussion('继续');
    assert.equal(last.messages.length, 100);
    assert.deepEqual(last.messages.at(-1), { role: 'user', content: '继续' });
    assert.equal(last.messages.some(message => message.content === '第 0 轮'), false);
    const lastPrompt = buildPlotRequest({ ...last, chat: [], json: {} });
    assert.equal(lastPrompt.memoryInfo.history.omitted, false);
    ui.handleResult({ chatId: 'chat-a', requestId: last.requestId, reply: '继续讨论', memoryInfo: lastPrompt.memoryInfo });
    assert.match(stats.textContent, /讨论记忆：[^：]*100 条消息 · 有省略/);
    assert.match(root.querySelector('.plot-transcript').textContent, /第 0 轮/);

    const legacy = sendDiscussion('旧宿主没有统计也提示省略');
    ui.handleResult({ chatId: 'chat-a', requestId: legacy.requestId, reply: '继续讨论' });
    assert.equal(stats.querySelector('.plot-memory-readout').textContent, '讨论记忆：有省略');
    click('重新讨论');
    click('确认清空讨论');
    const fresh = sendDiscussion('新的讨论');
    ui.handleResult({ chatId: 'chat-a', requestId: fresh.requestId, reply: '新的回复' });
    assert.equal(stats.hidden, true);
});

test('列表操作先暂存，完成可恢复，删除可放弃，预览只使用已保存状态', () => {
    ui.setTimeline('chat-a', [savedCard], 25);
    click('暂停');
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /条件：完成调查/);
    assert.equal(sent.length, 0);
    click('标记完成');
    assert.match(root.querySelector('.plot-list').textContent, /已完成/);
    click('恢复');
    assert.match(root.querySelector('.plot-list').textContent, /进行中/);
    click('删除');
    assert.match(root.querySelector('.plot-list').textContent, /暂无时间卡/);
    click('放弃未保存更改');
    assert.match(root.querySelector('.plot-list').textContent, /秋日重逢/);
});

test('暂停、完成、恢复和删除均在保存确认后应用到正式核心预览', () => {
    ui.setTimeline('chat-a', [savedCard], 25);
    for (const [action, expected] of [['暂停', 'paused'], ['标记完成', 'done'], ['恢复', 'active']]) {
        click(action);
        click('保存更改');
        const update = sent.at(-1);
        assert.equal(update.data[0].status, expected);
        ui.setTimeline('chat-a', update.data, 25);
        click('预览本轮注入');
        assert.equal(root.querySelector('.plot-preview').textContent.includes('条件：完成调查'), expected === 'active');
    }
    click('删除');
    click('保存更改');
    const update = sent.at(-1);
    assert.deepEqual(update.data, []);
    ui.setTimeline('chat-a', update.data, 25);
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /没有可注入/);
});

test('楼层输入无效时保留编辑并禁止写入', () => {
    ui.setTimeline('chat-a', [], 0);
    click('＋ 手动建卡');
    field('标题（必填）').value = '手动卡';
    field('目标楼层（可选，#0 起）').value = '-1';
    click('核准并加入待保存');
    assert.match(root.querySelector('.plot-form-error').textContent, /非负整数/);
    assert.equal(sent.length, 0);
    field('目标楼层（可选，#0 起）').value = '0';
    field('提前铺垫楼层数').value = '1.5';
    click('核准并加入待保存');
    assert.match(root.querySelector('.plot-form-error').textContent, /非负整数/);
    assert.equal(field('标题（必填）').value, '手动卡');
});

test('同聊天远端更新不覆写正在编辑的草稿，也不能保存覆盖冲突', () => {
    ui.setTimeline('chat-a', [savedCard], 25);
    click('编辑');
    field('标题（必填）').value = '本地编辑';
    ui.setTimeline('chat-a', [{ ...savedCard, title: '其他位置的编辑' }], 26);
    assert.equal(field('标题（必填）').value, '本地编辑');
    click('保存编辑到待保存');
    assert.equal([...root.querySelectorAll('button')].find(button => button.textContent === '保存更改').disabled, true);
    assert.equal(sent.length, 0);
    click('放弃未保存更改');
    assert.match(root.querySelector('.plot-list').textContent, /其他位置的编辑/);
});

test('不可信文本只作为文本呈现，空楼层不会编造本轮预览', () => {
    const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    ui.setTimeline('chat-a', [{ ...savedCard, title: payload, goal: payload }], null);
    assert.equal(root.querySelector('img, script'), null);
    assert.match(root.textContent, /onerror/);
    const request = sendDiscussion(payload);
    ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: payload });
    assert.equal(root.querySelector('img, script'), null);
    click('预览本轮注入');
    assert.match(root.querySelector('.plot-preview').textContent, /楼层不可用/);
    assert.equal(previewOptions, null);
});
