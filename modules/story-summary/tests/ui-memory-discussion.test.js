import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import test, { beforeEach } from 'node:test';
import { parseHTML } from 'linkedom';
import {
    createMemoryDiscussionSession,
    mountMemoryDiscussionPanel,
    resetMemoryDiscussionSession,
} from '../ui/memory-discussion-panel.js';
import { mountLoreEditor, mountProfileEditor } from '../ui/memory-editors.js';

let root;
let editorContainer;
let sent;

beforeEach(() => {
    const { document, window } = parseHTML('<html><body><div id="discuss"></div><div id="editor"></div></body></html>');
    globalThis.document = document;
    if (!globalThis.crypto) globalThis.crypto = webcrypto;
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value');
    if (!descriptor?.set) {
        Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
            configurable: true,
            get() { return [...this.options].find(option => option.selected)?.value || ''; },
            set(value) { for (const option of this.options) option.selected = option.value === value; },
        });
    }
    root = document.getElementById('discuss');
    editorContainer = document.getElementById('editor');
    sent = [];
});

function findButton(label, within = root) {
    const target = [...within.querySelectorAll('button')].find(item => item.textContent === label);
    assert.ok(target, `缺少按钮 ${label}`);
    return target;
}

function click(label, within = root) {
    const target = findButton(label, within);
    assert.equal(target.disabled, false, `${label} 已禁用`);
    target.click();
}

test('profiles 和 lore 默认分别勾选对应底稿来源，支持滑块调整、重新讨论与 100 条溢出提示', () => {
    const profileSession = createMemoryDiscussionSession('profiles');
    resetMemoryDiscussionSession(profileSession, 'chat-a');
    const loreSession = createMemoryDiscussionSession('lore');
    resetMemoryDiscussionSession(loreSession, 'chat-a');

    assert.equal(profileSession.settings.includeProfiles, true);
    assert.equal(profileSession.settings.includeLore, false);
    assert.equal(loreSession.settings.includeProfiles, false);
    assert.equal(loreSession.settings.includeLore, true);

    for (let index = 0; index < 101; index++) {
        profileSession.messages.push({ role: index % 2 ? 'assistant' : 'user', content: `讨论第 ${index} 句` });
    }

    const panel = mountMemoryDiscussionPanel(root, {
        target: 'profiles',
        session: profileSession,
        postMessage: (type, data) => sent.push({ type, ...structuredClone(data) }),
        initialOpen: true,
    });

    const summarySlider = root.querySelector('#memory-discuss-profiles-summary-range');
    summarySlider.value = '0';
    summarySlider.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('#memory-discuss-profiles-include-lore').checked = true;
    root.querySelector('#memory-discuss-profiles-include-lore').dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));

    root.querySelector('.plot-composer').value = '把林舟的新习惯整理出来';
    click('发送讨论');

    const request = sent.at(-1);
    assert.equal(request.type, 'MEMORY_DISCUSS');
    assert.equal(request.target, 'profiles');
    assert.equal(request.messages.length, 100);
    assert.equal(request.summaryLimit, 0);
    assert.equal(request.includeProfiles, true);
    assert.equal(request.includeLore, true);

    panel.handleResult({
        type: 'MEMORY_RESULT',
        chatId: 'chat-a',
        requestId: request.requestId,
        target: 'profiles',
        reply: '可以补充林舟随身带药篓的习惯。',
        contextInfo: { limit: 24000, chars: 1200, firstFloor: 36, lastFloor: 37, floorCount: 2, unsummarizedCount: 2, partialFloors: [], omittedUnsummarized: 0 },
        memoryInfo: {
            summary: { limit: 0, chars: 0, events: 0, facts: 0, omitted: true },
            history: { limit: 12000, chars: 900, count: 100, omitted: false },
            profiles: { enabled: true, chars: 200, omittedFields: 0 },
            lore: { enabled: true, chars: 150, omittedFields: 0 },
        },
    });
    assert.match(root.querySelector('.plot-context-result').textContent, /历史总结：未附带/);
    assert.match(root.querySelector('.plot-context-result').textContent, /讨论记忆：900 \/ 12,000 字符 · 100 条消息 · 有省略/);

    click('重新讨论');
    click('确认清空讨论');
    assert.equal(profileSession.messages.length, 0);
    assert.equal(root.querySelector('#memory-discuss-profiles-summary-range').value, '0');
    assert.equal(root.querySelector('#memory-discuss-profiles-include-lore').checked, true);
});

test('一键生成人物草稿区分新增与合并，应用保留已有未提及字段，支持应用并立即保存', () => {
    const editor = mountProfileEditor(editorContainer, [
        { id: 'person-1', name: '林舟', fields: { background: '山村药草学徒', personality: '谨慎好奇' } },
    ]);
    const session = createMemoryDiscussionSession('profiles');
    resetMemoryDiscussionSession(session, 'chat-1');
    let savedCount = 0;

    const panel = mountMemoryDiscussionPanel(root, {
        target: 'profiles',
        session,
        postMessage: (type, data) => sent.push({ type, ...structuredClone(data) }),
        getExistingEntries: () => editor.getSummary(),
        onApplyDraft: entries => editor.applyDraft(entries),
        onApplyAndSave: () => { savedCount += 1; },
        initialOpen: true,
    });

    root.querySelector('.plot-composer').value = '补齐林舟能力并新增沈渡';
    click('一键生成人物档案草稿');
    const request = sent.at(-1);
    assert.equal(request.mode, 'draft');

    panel.handleResult({
        type: 'MEMORY_RESULT',
        chatId: 'chat-1',
        requestId: request.requestId,
        target: 'profiles',
        reply: '已生成 2 条人物档案草稿',
        draft: {
            entries: [
                { name: '林舟', aliases: ['小舟'], pinned: true, fields: { background: '', appearance: '', personality: '', values: '', speech: '', motivation: '', abilities: '辨认药草', notes: '' } },
                { name: '沈渡', aliases: [], pinned: true, fields: { background: '渡口船夫', appearance: '', personality: '寡言', values: '', speech: '', motivation: '', abilities: '', notes: '' } },
            ],
        },
    });

    const draftText = root.querySelector('.memory-draft-preview').textContent;
    assert.match(draftText, /将合并到已有「林舟」/);
    assert.match(draftText, /将新增条目/);

    click('应用并立即保存');
    assert.equal(savedCount, 1);
    const saved = editor.read();
    assert.equal(saved.length, 2);
    assert.equal(saved[0].fields.background.value, '山村药草学徒');
    assert.equal(saved[0].fields.abilities.value, '辨认药草');
    assert.equal(saved[0].fields.abilities.evidence, 'AI 讨论生成');
    assert.deepEqual(saved[0].aliases, ['小舟']);
    assert.equal(saved[1].name, '沈渡');
    assert.equal(saved[1].fields.background.value, '渡口船夫');
});

test('世界观草稿一键应用合并已有设定且不注入 HTML，切聊天后迟到回复被忽略', () => {
    const editor = mountLoreEditor(editorContainer, [
        { id: 'lore-1', name: '药谷', category: 'city', fields: { overview: '多雾山谷' } },
    ]);
    const session = createMemoryDiscussionSession('lore');
    resetMemoryDiscussionSession(session, 'chat-1');
    const panel = mountMemoryDiscussionPanel(root, {
        target: 'lore',
        session,
        postMessage: (type, data) => sent.push({ type, ...structuredClone(data) }),
        getExistingEntries: () => editor.getSummary(),
        onApplyDraft: entries => editor.applyDraft(entries),
        initialOpen: true,
    });

    root.querySelector('.plot-composer').value = '整理药谷规则';
    click('一键生成世界观草稿');
    const request = sent.at(-1);
    const malicious = '<img src=x onerror=alert(1)>';
    panel.handleResult({
        type: 'MEMORY_RESULT',
        chatId: 'chat-1',
        requestId: request.requestId,
        target: 'lore',
        reply: malicious,
        draft: {
            entries: [
                { name: '药谷', category: 'city', aliases: [], pinned: true, fields: { overview: '', details: malicious, rules: '入谷须戴面罩', notes: '' } },
            ],
        },
    });
    assert.equal(root.querySelector('img'), null);
    click('一键应用到编辑器');
    const updated = editor.read();
    assert.equal(updated[0].fields.overview.value, '多雾山谷');
    assert.equal(updated[0].fields.rules.value, '入谷须戴面罩');

    root.querySelector('.plot-composer').value = '准备取消的讨论';
    click('发送讨论');
    const pending = sent.at(-1);
    panel.dispose();
    assert.equal(sent.at(-1).type, 'MEMORY_CANCEL');
    assert.equal(sent.at(-1).requestId, pending.requestId);
    resetMemoryDiscussionSession(session, 'chat-2');
    panel.handleResult({ type: 'MEMORY_RESULT', chatId: 'chat-1', requestId: pending.requestId, target: 'lore', reply: '过期回复' });
    assert.equal(session.messages.length, 0);
});
