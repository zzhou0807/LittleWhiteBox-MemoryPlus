import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { parseHTML } from 'linkedom';
import { mountPlotCards } from '../ui/plot-cards.js';
import { formatPlotCards, normalizePlotCards } from '../data/plot-cards.js';

let root;
let ui;
let sent;
let previewOptions;
const savedCard = { id: 'one', title: '秋日重逢', targetTime: '入秋', goal: '见面', conditions: ['完成调查'], foreshadow: ['提及集市'], avoid: ['不要跳时'], targetFloor: 30, leadFloors: 10, status: 'active' };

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

function click(text, within = root) {
    const target = [...within.querySelectorAll('button')].find(item => item.textContent === text);
    assert.ok(target, `缺少按钮 ${text}`);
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

test('空总结聊天可以讨论、手动建卡并等待宿主保存确认', () => {
    ui.setTimeline('chat-a', [], 0);
    const request = sendDiscussion('计划一个重逢');
    assert.equal(request.type, 'PLOT_DISCUSS');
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
    const request = sendDiscussion('旧聊天私密讨论');
    click('＋ 手动建卡');
    field('标题（必填）').value = '旧草稿';
    ui.setTimeline('chat-b', [], 2);
    assert.deepEqual(sent.at(-1), { type: 'PLOT_CANCEL', chatId: 'chat-a', requestId: request.requestId });
    assert.doesNotMatch(root.textContent, /旧聊天私密讨论|旧草稿/);
    assert.equal(root.querySelector('.plot-editor').hidden, true);
    ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: '迟到回复', card: savedCard });
    assert.doesNotMatch(root.textContent, /迟到回复/);
    assert.equal(sendDiscussion('新聊天').chatId, 'chat-b');
});

test('错误和取消保留讨论，可重试且忽略已取消结果', () => {
    ui.setTimeline('chat-a', [], 2);
    const first = sendDiscussion('请讨论');
    ui.handleResult({ chatId: 'chat-a', requestId: first.requestId, error: '模拟失败' });
    assert.match(root.querySelector('.plot-status').textContent, /模拟失败/);
    click('发送讨论');
    const retry = sent.at(-1);
    assert.deepEqual(retry.messages, first.messages);
    click('取消请求');
    assert.equal(sent.at(-1).type, 'PLOT_CANCEL');
    ui.handleResult({ chatId: 'chat-a', requestId: retry.requestId, reply: '不应出现' });
    assert.doesNotMatch(root.textContent, /不应出现/);
    assert.match(root.querySelector('.plot-status').textContent, /已取消/);
});

test('多轮讨论超过宿主消息上限时发送最近记录，不会被请求校验拒绝', () => {
    ui.setTimeline('chat-a', [], 2);
    for (let index = 0; index < 51; index++) {
        const request = sendDiscussion(`第 ${index} 轮`);
        ui.handleResult({ chatId: 'chat-a', requestId: request.requestId, reply: `回复 ${index}` });
    }
    const last = sendDiscussion('继续');
    assert.equal(last.messages.length, 100);
    assert.deepEqual(last.messages.at(-1), { role: 'user', content: '继续' });
    assert.equal(last.messages.some(message => message.content === '第 0 轮'), false);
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
