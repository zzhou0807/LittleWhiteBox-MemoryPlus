import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseHTML } from 'linkedom';

test('面板 iframe 模块只显示已确认的设置，按聊天和统计刷新进度', async () => {
    const page = new URL('../story-summary.html', import.meta.url);
    const { document } = parseHTML(await readFile(page, 'utf8'));
    const $ = id => document.getElementById(id);
    const createRange = document.createRange.bind(document);
    document.createRange = () => {
        const range = createRange();
        const selectContents = range.selectNodeContents.bind(range);
        range.selectNodeContents = node => selectContents(node.ownerDocument || node);
        return range;
    };
    for (const select of document.querySelectorAll('select')) {
        let selected;
        Object.defineProperty(select, 'value', {
            get: () => selected ?? (select.querySelector('option[selected], option')?.value || ''),
            set: value => { selected = String(value); },
        });
    }
    const local = new Map([['summary_panel_config', JSON.stringify({ trigger: { enabled: true } })]]);
    const sent = [];
    const origin = 'http://fixture.invalid';
    const parent = { postMessage: message => sent.push(structuredClone(message)) };
    const window = { parent, location: { origin } };
    const bindings = {
        document,
        window,
        localStorage: {
            getItem: key => local.get(key) ?? null,
            setItem: (key, value) => local.set(key, value),
        },
    };
    const previousBindings = Object.fromEntries(Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const fromHost = (type, payload = {}) => window.onmessage({ origin, source: parent, data: { source: 'LittleWhiteBox', type, ...payload } });
    const activeChat = chatId => ({
        chatId, hasChat: true, globalEnabled: true, chatEnabled: true, effectiveEnabled: true, consumable: true, changing: false,
    });
    const status = () => $('auto-summary-status-text').textContent;
    for (const [key, value] of Object.entries(bindings)) {
        Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    try {
        const src = document.querySelector('script[type=module][src]').getAttribute('src');
        const uiModule = new URL(src, page);
        assert.equal(uiModule.href, new URL('../story-summary-ui.js?v=memory.12', import.meta.url).href);
        await import(uiModule.href);
        assert.equal(sent.at(-1).type, 'FRAME_READY');
        assert.match(status(), /已保存设置待读取/);
        assert.doesNotMatch(status(), /已保存：开启/);

        fromHost('SUMMARY_BASE_DATA', { stats: { pendingFloors: 20 } });
        fromHost('LOAD_PANEL_CONFIG', { config: { trigger: { enabled: 'false', timing: 'before_user', delayFloors: 2, interval: 20 } } });
        fromHost('CHAT_SUMMARY_STATE', { state: activeChat('first') });
        assert.match(status(), /已保存：关闭.*当前聊天已启用.*用户发出消息后.*估算 18\/20 楼.*扣延迟 2/);
        assert.doesNotMatch(status(), /等下次/);

        $('btn-settings').onclick();
        $('trigger-enabled').checked = true;
        $('trigger-timing').value = 'after_ai';
        $('trigger-interval').value = '20';
        $('trigger-delay-floors').value = '0';
        const firstSave = $('settings-save').onclick();
        const firstRequest = sent.at(-1);
        assert.equal(firstRequest.type, 'SAVE_PANEL_CONFIG');
        assert.equal(firstRequest.config.trigger.enabled, true);
        assert.equal(firstRequest.config.trigger.delayFloors, 0);
        assert.match(status(), /已保存：关闭.*用户发出消息后/);
        fromHost('PANEL_CONFIG_SAVE_RESULT', { requestId: firstRequest.requestId, success: false, error: '服务器未写入自动总结的开关' });
        assert.equal(await firstSave, false);
        assert.match($('settings-save-status').textContent, /服务器未写入自动总结/);
        assert.match(status(), /已保存：关闭.*估算 18\/20/);

        const secondSave = $('settings-save').onclick();
        const secondRequest = sent.at(-1);
        fromHost('PANEL_CONFIG_SAVE_RESULT', { requestId: secondRequest.requestId, success: true, config: secondRequest.config });
        assert.equal(await secondSave, true);
        assert.match(status(), /已保存：开启.*AI 回复后.*估算 20\/20.*等下次 AI 回复后检查/);

        fromHost('CHAT_SUMMARY_STATE', { state: activeChat('second') });
        assert.match(status(), /进度待统计/);
        fromHost('SUMMARY_BASE_DATA', { chatId: 'first', stats: { pendingFloors: 40 } });
        assert.match(status(), /进度待统计/);
        fromHost('SUMMARY_BASE_DATA', { stats: { pendingFloors: 3 } });
        assert.match(status(), /估算 3\/20/);
        fromHost('CHAT_SUMMARY_STATE', { state: { ...activeChat('second'), chatEnabled: false, effectiveEnabled: false, consumable: false } });
        assert.match(status(), /当前聊天已关闭/);
        assert.doesNotMatch(status(), /等下次/);
        fromHost('CHAT_SUMMARY_STATE', { state: { ...activeChat(null), hasChat: false, effectiveEnabled: false, consumable: false } });
        assert.match(status(), /无当前聊天/);
        assert.doesNotMatch(status(), /估算 3\/20/);
    } finally {
        for (const [key, descriptor] of Object.entries(previousBindings)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
