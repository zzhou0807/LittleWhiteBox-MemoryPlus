import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { normalizePanelApiSettings } from '../data/api-profiles.js';
import {
    getUnpersistedDiscussionApiFields,
    normalizeDiscussionApiConfig,
    resolveDiscussionLlmApi,
} from '../data/discussion-api.js';
import { createMemoryDiscussionController } from '../generate/memory-discussion.js';
import { createPlotDiscussionController } from '../generate/plot-discussion.js';

test('normalizeDiscussionApiConfig and resolveDiscussionLlmApi fall back to summary api by default and honor custom overrides', () => {
    assert.deepEqual(normalizeDiscussionApiConfig(), {
        provider: 'summary',
        url: '',
        key: '',
        model: '',
        modelCache: [],
    });

    const summaryOnlyConfig = {
        api: { provider: 'openai', url: 'https://summary.invalid', key: 'sk-summary', model: 'summary-model' },
        discussionApi: { provider: 'summary', url: 'https://ignored.invalid', key: 'sk-ignored', model: 'ignored-model' },
    };
    assert.deepEqual(resolveDiscussionLlmApi(summaryOnlyConfig), {
        provider: 'openai',
        url: 'https://summary.invalid',
        key: 'sk-summary',
        model: 'summary-model',
    });

    const customDiscussionConfig = {
        api: { provider: 'openai', url: 'https://summary.invalid', key: 'sk-summary', model: 'summary-model' },
        discussionApi: { provider: 'custom', url: ' https://discuss.invalid/v1 ', key: ' sk-discuss ', model: ' discuss-pro ' },
    };
    assert.deepEqual(resolveDiscussionLlmApi(customDiscussionConfig), {
        provider: 'openai',
        url: 'https://discuss.invalid/v1',
        key: 'sk-discuss',
        model: 'discuss-pro',
        modelCache: [],
    });

    const stDiscussionConfig = {
        api: { provider: 'openai', url: 'https://summary.invalid', key: 'sk-summary', model: 'summary-model' },
        discussionApi: { provider: 'st', url: 'https://ignored.invalid', key: 'sk-ignored', model: 'ignored-model' },
    };
    assert.deepEqual(resolveDiscussionLlmApi(stDiscussionConfig), {
        provider: 'st',
        url: '',
        key: '',
        model: '',
        modelCache: [],
    });

    assert.deepEqual(
        getUnpersistedDiscussionApiFields(
            { provider: 'openai', url: 'https://discuss.invalid', key: 'sk-discuss', model: 'discuss-pro' },
            { provider: 'openai', url: 'https://discuss.invalid', key: '', model: 'discuss-pro' },
        ),
        ['key'],
    );
});

test('plot and memory discussion controllers route requests through discussionApi when configured', async () => {
    const receivedApis = [];
    const config = {
        api: { provider: 'openai', url: 'https://summary.invalid', key: 'sk-summary', model: 'summary-model' },
        discussionApi: { provider: 'google', url: 'https://discuss.invalid/v1beta', key: 'sk-discuss-key', model: 'gemini-discuss' },
        apiProfiles: { summary: { claude: { key: 'fixture-summary-backup' } }, discussion: { openai: { key: 'fixture-discussion-backup' } } },
        gen: { temperature: 0.3 },
        trigger: { useStream: false },
    };
    const posted = [];
    const sharedDeps = {
        getContext: () => ({ chatId: 'chat-1', chat: [{ mes: '最新剧情' }] }),
        getStore: () => ({ json: { events: [], facts: [], profiles: [], lore: [] }, lastSummarizedMesId: -1 }),
        getConfig: () => config,
        post: payload => posted.push(payload),
        generate: async ({ llmApi }) => {
            receivedApis.push(llmApi);
            return '收到讨论回复';
        },
    };

    const plotController = createPlotDiscussionController(sharedDeps);
    await plotController.discuss({
        chatId: 'chat-1',
        requestId: 'req-plot',
        mode: 'chat',
        messages: [{ role: 'user', content: '讨论剧情节点' }],
    });

    const memoryController = createMemoryDiscussionController(sharedDeps);
    await memoryController.discuss({
        chatId: 'chat-1',
        requestId: 'req-memory',
        target: 'profiles',
        mode: 'chat',
        messages: [{ role: 'user', content: '讨论人物档案' }],
    });

    assert.equal(receivedApis.length, 2);
    for (const api of receivedApis) {
        assert.equal(api.provider, 'google');
        assert.equal(api.url, 'https://discuss.invalid/v1beta');
        assert.equal(api.key, 'sk-discuss-key');
        assert.equal(api.model, 'gemini-discuss');
    }
    assert.equal(posted.length, 2);
    assert.equal(posted[0].error, undefined);
    assert.equal(posted[1].error, undefined);

    for (const provider of ['st', 'summary']) {
        config.discussionApi = { provider };
        await plotController.discuss({ chatId: 'chat-1', requestId: `plot-${provider}`, mode: 'chat',
            messages: [{ role: 'user', content: '讨论剧情节点' }] });
        for (const target of ['profiles', 'lore']) {
            await memoryController.discuss({ chatId: 'chat-1', requestId: `${target}-${provider}`, target, mode: 'chat',
                messages: [{ role: 'user', content: '讨论设定' }] });
        }
        for (const api of receivedApis.slice(-3)) {
            assert.equal(api.provider, provider === 'st' ? 'st' : 'openai');
            assert.equal(api.model, provider === 'st' ? '' : 'summary-model');
        }
    }
    assert.equal(receivedApis.length, 8);
    assert.doesNotMatch(JSON.stringify({ receivedApis, posted }), /fixture-(?:summary|discussion)-backup/);
});

const html = await readFile(new URL('../story-summary.html', import.meta.url), 'utf8');
let iframeFixtureSeq = 0;

async function withIframeFixture(run) {
    const { document } = parseHTML(html);
    const byId = id => document.getElementById(id);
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
    const local = new Map();
    const sent = [];
    const origin = 'http://fixture.invalid';
    const parent = { postMessage: message => sent.push(structuredClone(message)) };
    const windowObj = { parent, location: { origin } };
    const timers = new Map();
    let timerSeq = 0;
    const bindings = {
        document,
        window: windowObj,
        localStorage: {
            getItem: key => local.get(key) ?? null,
            setItem: (key, value) => local.set(key, value),
        },
        setTimeout: (callback, delay) => { timers.set(++timerSeq, { callback, delay }); return timerSeq; },
        clearTimeout: id => timers.delete(id),
    };
    const previousBindings = Object.fromEntries(Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const fromHost = (type, payload = {}) => windowObj.onmessage({ origin, source: parent, data: { source: 'LittleWhiteBox', type, ...payload } });
    for (const [key, value] of Object.entries(bindings)) {
        Object.defineProperty(globalThis, key, { configurable: true, value });
    }

    try {
        await import(`../story-summary-ui.js?discussion-api=${++iframeFixtureSeq}`);
        await run({ byId, fromHost, sent, local, expireSave: () => {
            const entry = [...timers].find(([, timer]) => timer.delay === 5000);
            assert.ok(entry);
            timers.delete(entry[0]);
            entry[1].callback();
        } });
    } finally {
        for (const [key, descriptor] of Object.entries(previousBindings)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test('settings modal supports editing, fetching models for, and saving discussionApi independently from summary api', async () => {
    await withIframeFixture(async ({ byId, fromHost, sent }) => {
        fromHost('LOAD_PANEL_CONFIG', {
            config: {
                api: { provider: 'openai', url: 'https://summary.invalid', key: 'sk-summary', model: 'summary-fast' },
                discussionApi: { provider: 'summary' },
            },
        });

        byId('btn-settings').onclick();
        assert.equal(byId('discussion-api-provider').value, 'summary');
        assert.equal(byId('discussion-api-url-row').classList.contains('hidden'), true);

        byId('discussion-api-provider').value = 'openai';
        byId('discussion-api-provider').onchange({ target: byId('discussion-api-provider') });
        assert.equal(byId('discussion-api-url-row').classList.contains('hidden'), false);
        assert.equal(byId('discussion-api-key-row').classList.contains('hidden'), false);
        assert.equal(byId('discussion-api-model-manual-row').classList.contains('hidden'), false);

        byId('discussion-api-url').value = 'https://discuss.invalid/v1';
        byId('discussion-api-key').value = 'sk-discuss-secret';
        byId('discussion-api-key-toggle').onclick();
        assert.equal(byId('discussion-api-key').type, 'text');
        byId('discussion-api-key-toggle').onclick();
        assert.equal(byId('discussion-api-key').type, 'password');

        await byId('btn-discussion-connect').onclick();
        const fetchRequest = sent.at(-1);
        assert.equal(fetchRequest.type, 'FETCH_SUMMARY_MODELS');
        assert.equal(fetchRequest.url, 'https://discuss.invalid/v1');
        assert.equal(fetchRequest.apiKey, 'sk-discuss-secret');

        fromHost('SUMMARY_MODELS', {
            requestId: fetchRequest.requestId,
            models: ['discuss-alpha', 'discuss-beta'],
        });
        assert.equal(byId('discussion-api-model-text').value, 'discuss-alpha');
        assert.equal(byId('api-model-text').value, 'summary-fast');

        byId('discussion-api-model-select').value = 'discuss-beta';
        byId('discussion-api-model-select').onchange({ target: byId('discussion-api-model-select') });
        assert.equal(byId('discussion-api-model-text').value, 'discuss-beta');

        const savePromise = byId('settings-save').onclick();
        const saveRequest = sent.at(-1);
        assert.equal(saveRequest.type, 'SAVE_PANEL_CONFIG');
        assert.equal(saveRequest.config.api.model, 'summary-fast');
        assert.equal(saveRequest.config.discussionApi.provider, 'openai');
        assert.equal(saveRequest.config.discussionApi.url, 'https://discuss.invalid/v1');
        assert.equal(saveRequest.config.discussionApi.key, 'sk-discuss-secret');
        assert.equal(saveRequest.config.discussionApi.model, 'discuss-beta');

        fromHost('PANEL_CONFIG_SAVE_RESULT', {
            requestId: saveRequest.requestId,
            success: true,
            config: saveRequest.config,
        });
        assert.equal(await savePromise, true);
    });
});

test('legacy initial load defaults to summary; missing, mismatched and timed out saves never become confirmed', async () => {
    await withIframeFixture(async ({ byId, fromHost, sent, local, expireSave }) => {
        const provider = byId('discussion-api-provider');
        const status = byId('settings-save-status');
        const choose = value => { provider.value = value; provider.onchange({ target: provider }); };
        const reopen = () => { byId('settings-close').onclick(); byId('btn-settings').onclick(); };
        const save = () => {
            const done = byId('settings-save').onclick();
            const request = sent.at(-1);
            assert.equal(request.type, 'SAVE_PANEL_CONFIG');
            return { done, request };
        };
        const receipt = ({ request }, config = request.config) => fromHost('PANEL_CONFIG_SAVE_RESULT', {
            requestId: request.requestId, success: true, config,
        });

        const api = { provider: 'openai', url: 'https://summary.invalid', model: 'summary-fast' };
        fromHost('LOAD_PANEL_CONFIG', { requestId: 'unknown-load', config: { discussionApi: { provider: 'st' } } });
        fromHost('LOAD_PANEL_CONFIG', { config: { api } });
        byId('btn-settings').onclick();
        assert.equal(provider.value, 'summary');

        choose('st');
        const missing = save();
        const legacy = { ...missing.request.config };
        delete legacy.discussionApi;
        receipt(missing, legacy);
        assert.equal(await missing.done, false);
        assert.match(status.textContent, /回执不完整.*刷新整个酒馆页面后重试/);
        reopen();
        assert.equal(provider.value, 'summary');

        choose('st');
        const st = save();
        receipt({ request: { ...st.request, requestId: 'unknown-save' } });
        assert.equal(byId('settings-save').disabled, true);
        reopen();
        assert.equal(provider.value, 'summary');
        receipt(st);
        assert.equal(await st.done, true);
        assert.equal(provider.value, 'st');
        assert.equal(byId('api-provider').value, 'openai');
        assert.equal(byId('api-model-text').value, 'summary-fast');

        choose('summary');
        const timed = save();
        expireSave();
        assert.equal(await timed.done, false);
        assert.match(status.textContent, /超时.*刷新整个酒馆页面后重试/);
        const mismatch = save();
        receipt(mismatch, { ...mismatch.request.config, discussionApi: { provider: 'st' } });
        assert.equal(await mismatch.done, false);
        receipt(timed);
        fromHost('LOAD_PANEL_CONFIG', { config: { ...legacy, discussionApi: { provider: 'summary' } } });
        reopen();
        assert.equal(provider.value, 'st');

        choose('summary');
        const summary = save();
        receipt(summary, legacy);
        assert.equal(await summary.done, false);
        reopen();
        assert.equal(provider.value, 'st');

        choose('summary');
        const reset = save();
        receipt(reset);
        assert.equal(await reset.done, true);
        receipt(st);
        reopen();
        assert.equal(provider.value, 'summary');
        assert.equal(local.has('summary_panel_config'), false);
    });
});

function settingsFixture({ byId, fromHost, sent }) {
    return {
        open: () => byId('btn-settings').onclick(),
        cancel: () => byId('settings-cancel').onclick(),
        choose(prefix, provider) {
            const select = byId(`${prefix}-provider`);
            select.value = provider;
            select.onchange({ target: select });
        },
        connection(prefix) {
            return {
                url: byId(`${prefix}-url`).value,
                key: byId(`${prefix}-key`).value,
                model: byId(`${prefix}-model-text`).value,
            };
        },
        fill(prefix, { url, key, model }) {
            byId(`${prefix}-url`).value = url;
            byId(`${prefix}-key`).value = key;
            byId(`${prefix}-model-text`).value = model;
        },
        save() {
            const done = byId('settings-save').onclick();
            const request = sent.at(-1);
            assert.equal(request.type, 'SAVE_PANEL_CONFIG');
            return { done, request };
        },
        acknowledge({ request }, config = request.config) {
            fromHost('PANEL_CONFIG_SAVE_RESULT', { requestId: request.requestId, success: true, config });
        },
    };
}

const summaryOpenAi = { url: 'https://summary.invalid/proxy/v1', key: 'fixture-summary-key', model: 'summary-model' };
const discussionOpenAi = { url: 'https://discussion.invalid/v3', key: 'fixture-discussion-key', model: 'discussion-model' };
const blankConnection = { url: '', key: '', model: '' };

test('legacy migration preserves only clearly attributed flat connections, and never restores an active key from a duplicate', () => {
    const active = normalizePanelApiSettings({
        api: { provider: ' CUSTOM ', ...summaryOpenAi },
        discussionApi: { provider: 'CLAUDE', ...discussionOpenAi, key: '' },
        apiProfiles: { discussion: { claude: discussionOpenAi, st: summaryOpenAi } },
    });
    assert.deepEqual(active, {
        api: { provider: 'openai', ...summaryOpenAi, modelCache: [] },
        discussionApi: { provider: 'claude', ...discussionOpenAi, key: '', modelCache: [] },
        apiProfiles: { summary: {}, discussion: {} },
    });
    for (const provider of [undefined, 'unsupported', 'st', 'summary']) {
        const unattributed = normalizePanelApiSettings({
            api: { provider, ...summaryOpenAi }, discussionApi: { provider, ...discussionOpenAi },
        });
        assert.deepEqual(unattributed.api, { provider: 'st', ...blankConnection, modelCache: [] });
        assert.deepEqual(unattributed.discussionApi, { provider: provider === 'st' ? 'st' : 'summary', ...blankConnection, modelCache: [] });
        assert.deepEqual(unattributed.apiProfiles, { summary: {}, discussion: {} });
        assert.deepEqual(resolveDiscussionLlmApi({ ...unattributed, discussionApi: { provider: 'summary' } }),
            { provider: 'st', ...blankConnection });
    }
});

test('summary and discussion restore independent drafts by provider, preserving both typed and fetched models', async () => {
    await withIframeFixture(async fixture => {
        const { byId, fromHost, sent } = fixture;
        const settings = settingsFixture(fixture);
        fromHost('LOAD_PANEL_CONFIG', { config: {
            api: { provider: 'custom', ...summaryOpenAi, model: '' },
            discussionApi: { provider: 'custom', ...discussionOpenAi },
        } });
        settings.open();
        assert.equal(byId('api-provider').value, 'openai');
        assert.equal(byId('discussion-api-provider').value, 'openai');
        byId('btn-connect').onclick();
        const fetchRequest = sent.at(-1);
        assert.equal(fetchRequest.apiKey, summaryOpenAi.key);
        assert.doesNotMatch(JSON.stringify(fetchRequest), /fixture-discussion-key|apiProfiles/);
        fromHost('SUMMARY_MODELS', { requestId: fetchRequest.requestId, models: ['fixture-first', 'fixture-selected'] });
        const modelSelect = byId('api-model-select');
        assert.equal(modelSelect.value, 'fixture-first');
        modelSelect.value = 'fixture-selected';
        modelSelect.onchange({ target: modelSelect });

        settings.choose('api', 'google');
        assert.deepEqual(settings.connection('api'), { ...blankConnection, url: 'https://generativelanguage.googleapis.com' });
        assert.equal(byId('api-model-select-row').classList.contains('hidden'), true);
        const summaryGoogle = { ...summaryOpenAi, url: '', key: 'fixture-google-key', model: 'typed-google' };
        settings.fill('api', summaryGoogle);
        settings.choose('api', 'claude');
        assert.deepEqual(settings.connection('api'), { ...blankConnection, url: 'https://api.anthropic.com' });
        settings.choose('api', 'google');
        assert.deepEqual(settings.connection('api'), summaryGoogle);
        assert.deepEqual(settings.connection('discussion-api'), discussionOpenAi);

        byId('discussion-api-key-toggle').onclick();
        settings.choose('discussion-api', 'claude');
        assert.equal(byId('discussion-api-key').type, 'password');
        assert.equal(byId('discussion-api-key-toggle').textContent, '显示');
        const discussionClaude = { ...discussionOpenAi, key: 'fixture-claude-key', model: 'typed-claude' };
        settings.fill('discussion-api', discussionClaude);
        settings.choose('discussion-api', 'summary');
        settings.choose('api', 'st');
        for (const prefix of ['api', 'discussion-api']) {
            assert.deepEqual(settings.connection(prefix), blankConnection);
            assert.equal(byId(`${prefix}-key-row`).classList.contains('hidden'), true);
        }
        settings.choose('api', 'openai');
        settings.choose('discussion-api', 'openai');
        assert.deepEqual(settings.connection('api'), { ...summaryOpenAi, model: 'fixture-selected' });
        assert.deepEqual(settings.connection('discussion-api'), discussionOpenAi);
        settings.choose('discussion-api', 'claude');
        assert.deepEqual(settings.connection('discussion-api'), discussionClaude);
    });
});

test('both route-only selections save blank active APIs and a fresh iframe restores provider settings from confirmed profiles', async () => {
    let serverConfig;
    await withIframeFixture(async fixture => {
        const { fromHost, byId, sent } = fixture;
        const settings = settingsFixture(fixture);
        fromHost('LOAD_PANEL_CONFIG', { config: {
            api: { provider: 'openai', ...summaryOpenAi }, discussionApi: { provider: 'openai', ...discussionOpenAi },
        } });
        settings.open();
        settings.choose('api', 'st');
        settings.choose('discussion-api', 'st');
        const stSave = settings.save();
        assert.deepEqual(stSave.request.config.discussionApi, { provider: 'st', ...blankConnection, modelCache: [] });
        settings.acknowledge(stSave);
        assert.equal(await stSave.done, true);
        settings.cancel();
        settings.open();
        assert.equal(byId('discussion-api-provider').value, 'st');
        settings.choose('discussion-api', 'summary');
        const saved = settings.save();
        serverConfig = saved.request.config;
        assert.deepEqual(serverConfig.api, { provider: 'st', ...blankConnection, modelCache: [] });
        assert.deepEqual(serverConfig.discussionApi, { provider: 'summary', ...blankConnection, modelCache: [] });
        assert.deepEqual(serverConfig.apiProfiles, { summary: { openai: summaryOpenAi }, discussion: { openai: discussionOpenAi } });
        settings.acknowledge(saved);
        assert.equal(await saved.done, true);
        settings.cancel();
        byId('btn-generate').onclick();
        assert.equal(sent.at(-1).type, 'REQUEST_GENERATE');
        assert.doesNotMatch(JSON.stringify(sent.at(-1)), /fixture-(?:summary|discussion)-key|apiProfiles/);
    });

    await withIframeFixture(async fixture => {
        const { byId, fromHost } = fixture;
        const settings = settingsFixture(fixture);
        fromHost('LOAD_PANEL_CONFIG', { config: serverConfig });
        settings.open();
        assert.equal(byId('api-provider').value, 'st');
        assert.equal(byId('discussion-api-provider').value, 'summary');
        settings.choose('api', 'openai');
        settings.choose('discussion-api', 'openai');
        assert.deepEqual(settings.connection('api'), summaryOpenAi);
        assert.deepEqual(settings.connection('discussion-api'), discussionOpenAi);
    });
});

test('channel changes and close discard in-flight model lists, and cancel never commits either draft', async () => {
    await withIframeFixture(async fixture => {
        const { byId, fromHost, sent } = fixture;
        const settings = settingsFixture(fixture);
        fromHost('LOAD_PANEL_CONFIG', { config: {
            api: { provider: 'openai', ...summaryOpenAi }, discussionApi: { provider: 'openai', ...discussionOpenAi },
        } });
        settings.open();
        byId('btn-connect').onclick();
        const switched = sent.at(-1);
        byId('btn-discussion-connect').onclick();
        const other = sent.at(-1);
        settings.choose('api', 'google');
        assert.equal(sent.at(-1).type, 'CANCEL_SUMMARY_MODELS');
        assert.equal(sent.at(-1).requestId, switched.requestId);
        assert.equal(byId('btn-discussion-connect').disabled, true);
        settings.choose('api', 'openai');
        fromHost('SUMMARY_MODELS', { requestId: switched.requestId, models: ['wrong-summary'] });
        assert.equal(byId('api-model-select-row').classList.contains('hidden'), true);
        byId('btn-connect').onclick();
        const closing = sent.at(-1);
        settings.fill('api', { ...summaryOpenAi, model: 'discard-summary' });
        settings.fill('discussion-api', { ...discussionOpenAi, model: 'discard-discussion' });
        settings.cancel();
        assert.equal(sent.at(-1).type, 'SETTINGS_CLOSED');
        assert.deepEqual(sent.slice(-3, -1).map(message => [message.type, message.requestId]), [
            ['CANCEL_SUMMARY_MODELS', closing.requestId], ['CANCEL_SUMMARY_MODELS', other.requestId],
        ]);
        assert.deepEqual(settings.connection('api'), blankConnection);
        assert.deepEqual(settings.connection('discussion-api'), blankConnection);
        settings.open();
        fromHost('SUMMARY_MODELS', { requestId: closing.requestId, models: ['late-summary'] });
        fromHost('SUMMARY_MODELS_ERROR', { requestId: other.requestId, message: 'late-discussion' });
        assert.deepEqual(settings.connection('api'), summaryOpenAi);
        assert.deepEqual(settings.connection('discussion-api'), discussionOpenAi);
        assert.equal(byId('api-model-select-row').classList.contains('hidden'), true);
        assert.equal(byId('discussion-api-connect-status').textContent, '');
    });
});

test('iframe rejects a receipt missing backups, then a confirmed manual key clear survives switching and reopening', async () => {
    await withIframeFixture(async fixture => {
        const { byId, fromHost } = fixture;
        const settings = settingsFixture(fixture);
        fromHost('LOAD_PANEL_CONFIG', { config: {
            api: { provider: 'openai', ...summaryOpenAi },
            discussionApi: { provider: 'summary' },
            apiProfiles: { discussion: { openai: discussionOpenAi } },
        } });
        settings.open();
        settings.choose('discussion-api', 'openai');
        byId('api-key').value = '';
        byId('discussion-api-key').value = '';
        settings.choose('discussion-api', 'summary');
        const missing = settings.save();
        const { apiProfiles: _apiProfiles, ...oldReceipt } = missing.request.config;
        settings.acknowledge(missing, oldReceipt);
        assert.equal(await missing.done, false);
        assert.match(byId('settings-save-status').textContent, /回执不完整/);
        settings.cancel();
        settings.open();
        settings.choose('discussion-api', 'openai');
        assert.deepEqual(settings.connection('api'), summaryOpenAi);
        assert.deepEqual(settings.connection('discussion-api'), discussionOpenAi);

        byId('api-key').value = '';
        byId('discussion-api-key').value = '';
        settings.choose('discussion-api', 'summary');
        const cleared = settings.save();
        assert.equal(cleared.request.config.api.key, '');
        assert.equal(cleared.request.config.apiProfiles.summary.openai, undefined);
        assert.equal(cleared.request.config.apiProfiles.discussion.openai.key, '');
        settings.cancel();
        settings.open();
        assert.equal(byId('api-key').disabled, true);
        assert.equal(byId('discussion-api-provider').disabled, true);
        settings.acknowledge(cleared);
        assert.equal(await cleared.done, true);
        assert.equal(byId('api-key').disabled, false);
        assert.equal(byId('api-key').value, '');
        settings.cancel();
        settings.open();
        settings.choose('api', 'google');
        settings.choose('api', 'openai');
        settings.choose('discussion-api', 'openai');
        assert.deepEqual(settings.connection('api'), { ...summaryOpenAi, key: '' });
        assert.deepEqual(settings.connection('discussion-api'), { ...discussionOpenAi, key: '' });
    });
});

test('both themes share a stacked mobile password control without inline or global button overrides', async () => {
    const { document } = parseHTML(html);
    const link = document.querySelector('link[href^="memory-enhancements.css"]');
    assert.equal(link.getAttribute('href'), 'memory-enhancements.css?v=memory.13');
    const css = await readFile(new URL(link.getAttribute('href'), new URL('../story-summary.html', import.meta.url)), 'utf8');
    for (const prefix of ['discussion-api', 'l0-api', 'embedding-api', 'rerank-api']) {
        const input = document.getElementById(`${prefix}-key`);
        const toggle = document.getElementById(`${prefix}-key-toggle`);
        assert.equal(input.type, 'password');
        assert.ok(input.classList.contains('api-password-input'));
        assert.ok(input.parentElement.classList.contains('api-password-control'));
        assert.equal(toggle.parentElement, input.parentElement);
        assert.ok(toggle.classList.contains('api-password-toggle'));
        assert.equal(input.hasAttribute('style') || toggle.hasAttribute('style'), false);
    }
    assert.ok(document.getElementById('api-key').classList.contains('api-password-input'));
    assert.match(css, /\.api-password-control\s*\{[^}]*min-width:\s*0/);
    assert.match(css, /\.api-password-control\s*>\s*\.api-password-toggle\s*\{[^}]*width:\s*auto/);
    assert.match(css, /@media \(max-width: 768px\)\s*\{\s*\.api-password-control\s*\{[^}]*flex-direction:\s*column/);
    assert.match(css, /\.api-password-input:is\([^}]*min-height:\s*44px;[^}]*font-size:\s*16px/);
    assert.doesNotMatch(css, /(?:^|\n)\s*\.btn-sm\s*\{/);
});
