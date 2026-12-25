import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import { parse } from 'acorn';
import { matchesApiProfiles, normalizePanelApiSettings, normalizeSummaryApiConfig } from '../data/api-profiles.js';
import { PROFILE_UPDATE_PROMPT } from '../data/character-profiles.js';
import { EVENT_MEMORY_ROLES } from '../data/events.js';
import { normalizeInjectionSettings } from '../data/injection-settings.js';
import { getUnpersistedDiscussionApiFields, resolveDiscussionLlmApi } from '../data/discussion-api.js';
import { hasExplicitDiscussionApiProvider, safePanelConfigSaveError } from '../data/panel-config-receipt.js';
import { LORE_UPDATE_PROMPT } from '../data/world-lore.js';
import {
    DEFAULT_SUMMARY_TRIGGER_SETTINGS,
    getUnpersistedSummaryTriggerFields,
    normalizeSummaryTriggerSettings,
} from '../ui/trigger-settings.js';

const source = await readFile(new URL('../data/config.js', import.meta.url), 'utf8');
const configModuleBody = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .filter(node => node.type !== 'ImportDeclaration')
    .map(node => node.declaration || node)
    .map(node => source.slice(node.start, node.end))
    .join('\n');

function setupConfigReadback(readback, read = snapshot => snapshot) {
    const calls = [];
    let cached = null;
    let written;
    const configApi = vm.runInNewContext(
        `${configModuleBody}\n({ getSummaryPanelConfig, getVectorConfig, saveSummaryPanelConfig, saveVectorConfig, saveSummaryPanelConfigVerified,
          readSummaryPanelConfigFromServer, applySummaryPanelConfigSnapshot, loadConfigFromServer })`,
        {
            structuredClone, PROFILE_UPDATE_PROMPT, EVENT_MEMORY_ROLES, LORE_UPDATE_PROMPT, normalizeInjectionSettings,
            getUnpersistedDiscussionApiFields, hasExplicitDiscussionApiProvider,
            matchesApiProfiles, normalizePanelApiSettings, normalizeSummaryApiConfig,
            DEFAULT_SUMMARY_TRIGGER_SETTINGS, getUnpersistedSummaryTriggerFields, normalizeSummaryTriggerSettings,
            xbLog: { info() {}, warn() {}, error() {} },
            localStorage: {
                getItem: () => cached,
                setItem: (_key, json) => { calls.push('cache'); cached = json; },
            },
            CommonSettingStorage: {
                get: async () => read(structuredClone(written)),
                set: async (key, config) => {
                    assert.equal(key, 'storySummaryPanelConfig');
                    written = structuredClone(config);
                },
                setAndSave: async (key, config, options) => {
                    assert.equal(key, 'storySummaryPanelConfig');
                    assert.equal(options.silent, false);
                    calls.push('write');
                    written = structuredClone(config);
                },
                clearCache: () => calls.push('clear'),
                getStrict: async key => {
                    assert.equal(key, 'storySummaryPanelConfig');
                    calls.push('read');
                    return readback(written);
                },
            },
        },
    );
    return { ...configApi, calls, getWritten: () => written, getLocal: () => JSON.parse(cached) };
}

test('旧开关、枚举和整数能迁移；坏值不会启用自动总结或清除默认延迟', () => {
    assert.deepEqual(normalizeSummaryTriggerSettings({ enabled: ' FALSE ', timing: ' AFTER_AI ', interval: '17', delayFloors: '0' }), {
        enabled: false, timing: 'after_ai', interval: 17, delayFloors: 0,
    });
    assert.deepEqual(normalizeSummaryTriggerSettings({ enabled: '1', timing: ' MANUAL ', interval: '17', delayFloors: 0 }), {
        enabled: false, timing: 'before_user', interval: 17, delayFloors: 0,
    });
    assert.deepEqual(normalizeSummaryTriggerSettings({ enabled: 'oops', timing: [], interval: '3oops', delayFloors: [0] }), DEFAULT_SUMMARY_TRIGGER_SETTINGS);
    assert.deepEqual(normalizeSummaryTriggerSettings({ enabled: ' true ', interval: 33, delayFloors: '31' }), {
        enabled: true, timing: 'before_user', interval: 30, delayFloors: 30,
    });
});

test('真实保存调用绕过旧缓存回读，兼容等价的旧字符串并保留零延迟', async () => {
    const config = setupConfigReadback(saved => ({
        ...saved,
        trigger: { ...saved.trigger, enabled: 'false', timing: 'after_ai', interval: '14', delayFloors: '0' },
    }));
    const saved = await config.saveSummaryPanelConfigVerified({ trigger: { enabled: 'false', timing: 'after_ai', interval: 14, delayFloors: 0 } });
    assert.deepEqual(config.calls, ['write', 'clear', 'read', 'cache']);
    assert.equal(config.getWritten().trigger.enabled, false);
    assert.equal(saved.trigger.enabled, false);
    assert.equal(saved.trigger.timing, 'after_ai');
    assert.equal(saved.trigger.interval, 14);
    assert.equal(saved.trigger.delayFloors, 0);
    assert.deepEqual(config.getSummaryPanelConfig(), saved);
});

test('服务器仍返回旧自动总结配置时，四个字段分别失败且无法污染此前缓存', async () => {
    const request = { api: { provider: 'openai', key: 'fixture-secret-not-for-errors', model: 'fixture-model' }, trigger: {
        enabled: true, timing: 'after_ai', interval: 14, delayFloors: 0,
    } };
    for (const [field, staleValue, label] of [
        ['enabled', 'false', '开关'],
        ['timing', 'before_user', '检查时机'],
        ['interval', 20, '触发间隔'],
        ['delayFloors', '2', '延迟楼层'],
    ]) {
        const config = setupConfigReadback(saved => ({ ...saved, trigger: { ...saved.trigger, [field]: staleValue } }));
        const before = config.getSummaryPanelConfig();
        await assert.rejects(config.saveSummaryPanelConfigVerified(request), error => {
            assert.equal(error.message, `保存校验失败：服务器未写入自动总结的${label}，请重试`);
            assert.doesNotMatch(error.message, /fixture-secret|fixture-model/);
            return true;
        });
        assert.deepEqual(config.calls, ['write', 'clear', 'read']);
        assert.deepEqual(config.getSummaryPanelConfig(), before);
    }
});

test('整份回读为空、触发设置缺项或坏值时，不允许默认值掩盖漏存', async () => {
    const empty = setupConfigReadback(() => null);
    await assert.rejects(empty.saveSummaryPanelConfigVerified({}), /保存后读取配置失败/);
    const missing = setupConfigReadback(saved => ({ ...saved, trigger: {} }));
    await assert.rejects(missing.saveSummaryPanelConfigVerified({}), /开关、检查时机、触发间隔、延迟楼层/);
    const malformed = setupConfigReadback(saved => ({ ...saved, trigger: {
        enabled: 'off maybe', timing: 'manual', interval: '20garbage', delayFloors: null,
    } }));
    await assert.rejects(malformed.saveSummaryPanelConfigVerified({}), /开关、检查时机、触发间隔、延迟楼层/);
});

test('旧 manual 在实际保存路径仍迁移为停用，而不是启用新模式', async () => {
    const config = setupConfigReadback(saved => saved);
    const saved = await config.saveSummaryPanelConfigVerified({ trigger: { enabled: true, timing: 'manual' } });
    assert.equal(saved.trigger.enabled, false);
    assert.equal(saved.trigger.timing, 'before_user');
    assert.equal(saved.api.provider, 'st');
    assert.equal(saved.api.model, '');
});

test('原有 API 回读校验继续生效且不泄露值', async () => {
    const config = setupConfigReadback(saved => ({ ...saved, api: { ...saved.api, key: 'fixture-old-secret' } }));
    await assert.rejects(config.saveSummaryPanelConfigVerified({ api: { provider: 'openai', key: 'fixture-new-secret' } }), {
        message: '保存校验失败：API key 未写入服务器',
    });
});

test('服务器回读解析失败时，不把原始配置片段带入保存错误', async () => {
    const config = setupConfigReadback(() => { throw new SyntaxError('Invalid JSON: fixture-private-fragment'); });
    await assert.rejects(config.saveSummaryPanelConfigVerified({}), {
        message: '保存后读取配置失败，请重试',
    });
});

const hostSource = await readFile(new URL('../story-summary.js', import.meta.url), 'utf8');
const hostNames = new Set(['sendSavedConfigToFrame', 'persistFramePanelConfig', 'handleFrameMessage']);
const hostPanelCode = parse(hostSource, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .filter(node => hostNames.has(node.id?.name))
    .map(node => hostSource.slice(node.start, node.end)).join('\n');

function setupHost(config, changeVectorConfig, fetchSummaryModelsForUi) {
    const posted = [];
    const iframe = {};
    const noop = () => {};
    const host = vm.createContext({
        ...config, changeVectorConfig, hasExplicitDiscussionApiProvider, safePanelConfigSaveError,
        panelConfigLoadSeq: 0, panelConfigSaveSeq: 0, panelConfigSaveInFlight: null,
        pendingUiModelFetches: new Map(), AbortController, fetchSummaryModelsForUi,
        document: { getElementById: () => iframe }, isTrustedMessage: () => true,
        postToFrame: message => posted.push(structuredClone(message)), BUILTIN_SUMMARY_PROMPTS: {},
        MODULE_ID: 'fixture', xbLog: { warn: noop, error: noop }, autoSummary: { resume: noop },
        getContext: () => ({ chatId: 'fixture' }), getHideUiSettings: () => ({}), getSummaryStore: () => ({}),
        cancelRecallAndClearPrompt: noop, logRecallRuntimeCheckpoint: noop, warmupActiveVectorCache: noop,
        sendVectorConfigToFrame: noop, sendFrameBaseData: noop,
    });
    vm.runInContext(hostPanelCode, host);
    return { ...host, posted, reload: id => host.sendSavedConfigToFrame(iframe, id),
        handle: data => host.handleFrameMessage({ data }),
        save: (id, cfg) => host.handleFrameMessage({ data: { type: 'SAVE_PANEL_CONFIG', requestId: id, config: cfg } }) };
}

test('host writes and rereads independent st, rejects old delayed loads, and routes back to summary after explicit save', async () => {
    const api = { provider: 'openai', url: 'https://summary.invalid', model: 'fixture-summary' };
    const initial = { api };
    let releaseRead;
    let readCalls = 0;
    const config = setupConfigReadback(saved => saved, saved => {
        if (readCalls++ === 0) return new Promise(resolve => { releaseRead = () => resolve(initial); });
        return saved;
    });
    const host = setupHost(config);
    const delayed = host.reload('stale-load');
    await host.save('save-st', { api, discussionApi: { provider: 'st' } });
    assert.equal(host.posted[0].requestId, 'save-st');
    assert.equal(host.posted[0].success, true);
    assert.equal(config.getWritten().discussionApi.provider, 'st');

    releaseRead();
    await delayed;
    assert.equal(host.posted.length, 1);
    assert.equal(resolveDiscussionLlmApi(config.getSummaryPanelConfig()).provider, 'st');
    assert.equal(config.getSummaryPanelConfig().api.provider, 'openai');

    await host.reload('reopened');
    assert.equal(host.posted.at(-1).requestId, 'reopened');
    assert.equal(host.posted.at(-1).config.discussionApi.provider, 'st');
    await host.save('save-summary', { api, discussionApi: { provider: 'summary' } });
    await host.reload('summary-reopened');
    assert.equal(host.posted.at(-1).config.discussionApi.provider, 'summary');
    assert.equal(resolveDiscussionLlmApi(config.getSummaryPanelConfig()).model, 'fixture-summary');
});

test('a superseded server snapshot cannot change the cache during deferred vector apply or activation', async () => {
    const deferred = [];
    const config = setupConfigReadback(saved => saved, () => new Promise(resolve => deferred.push(resolve)));
    const read = config.readSummaryPanelConfigFromServer();
    const activation = config.loadConfigFromServer();
    deferred.shift()({ vector: { enabled: true } });
    const snapshot = await read;
    await config.saveSummaryPanelConfigVerified({ discussionApi: { provider: 'st' } });
    deferred.shift()({ discussionApi: { provider: 'summary' } });
    assert.equal((await activation).discussionApi.provider, 'st');
    assert.equal(config.applySummaryPanelConfigSnapshot(snapshot), null);
    assert.equal(config.getSummaryPanelConfig().discussionApi.provider, 'st');
    assert.equal(config.getVectorConfig().enabled, false);
});

test('cancelled vector transition and omitted discussion readback cannot report successful saves', async () => {
    const config = setupConfigReadback(({ discussionApi: _discarded, ...legacy }) => legacy);
    const host = setupHost(config, async () => undefined);
    await host.save('cancelled', { discussionApi: { provider: 'st' }, vector: { enabled: true } });
    assert.equal(config.getWritten(), undefined);
    assert.deepEqual(host.posted[0], {
        type: 'PANEL_CONFIG_SAVE_RESULT', requestId: 'cancelled', success: false, error: '配置切换已取消，未保存设置',
    });
    for (const provider of ['st', 'summary']) {
        await host.save(`omitted-${provider}`, { discussionApi: { provider } });
        assert.equal(host.posted.at(-1).success, false);
        assert.match(host.posted.at(-1).error, /讨论 API 渠道未写入/);
        assert.equal(host.posted.at(-1).config, undefined);
    }
    assert.equal(config.getSummaryPanelConfig().discussionApi.provider, 'summary');
});

const savedConnections = {
    summary: { openai: { url: 'https://summary.invalid/v1', key: 'fixture-summary-backup', model: 'fixture-summary' } },
    discussion: { openai: { url: 'https://discussion.invalid/v1', key: 'fixture-discussion-backup', model: 'fixture-discussion' } },
};

test('host restores inactive connections from server and keeps them through grouped, vector-only and UI saves without a local copy', async () => {
    const config = setupConfigReadback(saved => saved);
    const transitions = [];
    const host = setupHost(config, async (reason, apply) => {
        transitions.push(reason);
        const previousVectorConfig = config.getVectorConfig();
        return { previousVectorConfig, result: await apply() };
    });
    await host.save('initial', { api: { provider: 'st' }, discussionApi: { provider: 'summary' }, apiProfiles: savedConnections });
    assert.equal(host.posted.at(-1).success, true);
    assert.deepEqual(config.getWritten().apiProfiles, savedConnections);

    await host.save('grouped-vector', { ...config.getSummaryPanelConfig(), vector: { enabled: true } });
    assert.equal(host.posted.at(-1).success, true);
    assert.deepEqual(transitions, ['panel-save']);
    config.saveVectorConfig({ enabled: false });
    config.saveSummaryPanelConfig({ ...config.getSummaryPanelConfig(), ui: { hideSummarized: false } });
    assert.deepEqual(config.getWritten().apiProfiles, savedConnections);
    assert.equal(config.getLocal().apiProfiles, undefined);
    assert.doesNotMatch(JSON.stringify(config.getLocal()), /fixture-(?:summary|discussion)-backup/);

    const fresh = setupConfigReadback(saved => saved, () => config.getWritten());
    const freshHost = setupHost(fresh);
    await freshHost.reload('fresh');
    assert.deepEqual(freshHost.posted.at(-1).config.apiProfiles, savedConnections);
    assert.equal(fresh.getLocal().apiProfiles, undefined);
    const { apiProfiles: _apiProfiles, ...oldFrameConfig } = fresh.getSummaryPanelConfig();
    const writesBefore = fresh.calls.filter(call => call === 'write').length;
    await freshHost.save('old-frame', oldFrameConfig);
    assert.equal(fresh.calls.filter(call => call === 'write').length, writesBefore);
    assert.deepEqual(freshHost.posted.at(-1), {
        type: 'PANEL_CONFIG_SAVE_RESULT', requestId: 'old-frame', success: false, error: '宿主配置版本不一致，未保存设置',
    });
    assert.deepEqual(fresh.getSummaryPanelConfig().apiProfiles, savedConnections);
});

test('missing or stale inactive fields fail server readback without confirming the draft or returning credentials', async () => {
    for (const mutate of [
        ({ apiProfiles: _apiProfiles, ...legacy }) => legacy,
        saved => ({ ...saved, apiProfiles: { ...saved.apiProfiles, discussion: {} } }),
        saved => ({ ...saved, apiProfiles: { ...saved.apiProfiles, summary: savedConnections.summary } }),
    ]) {
        const config = setupConfigReadback(mutate);
        const host = setupHost(config);
        const previouslyConfirmed = config.getSummaryPanelConfig();
        const editedProfiles = structuredClone(savedConnections);
        editedProfiles.summary.openai.key = '';
        await host.save('rejected', { api: { provider: 'st' }, discussionApi: { provider: 'summary' }, apiProfiles: editedProfiles });
        assert.deepEqual(host.posted.at(-1), {
            type: 'PANEL_CONFIG_SAVE_RESULT', requestId: 'rejected', success: false, error: '保存校验失败：备用 API 连接未写入服务器',
        });
        assert.deepEqual(config.calls, ['write', 'clear', 'read']);
        assert.deepEqual(config.getSummaryPanelConfig(), previouslyConfirmed);
    }
});

test('cancelling a model-list request aborts it and suppresses its late response without touching the other request', async () => {
    const inFlight = new Map();
    const config = setupConfigReadback(saved => saved);
    const host = setupHost(config, undefined, ({ requestId }, controller) => new Promise(resolve => {
        inFlight.set(requestId, { controller, resolve });
    }));
    await host.handle({ type: 'FETCH_SUMMARY_MODELS', requestId: 'summary' });
    await host.handle({ type: 'FETCH_SUMMARY_MODELS', requestId: 'discussion' });
    await host.handle({ type: 'CANCEL_SUMMARY_MODELS', requestId: 'summary' });
    assert.equal(inFlight.get('summary').controller.signal.aborted, true);
    assert.equal(inFlight.get('discussion').controller.signal.aborted, false);
    inFlight.get('summary').resolve(['stale']);
    inFlight.get('discussion').resolve(['current']);
    await setImmediate();
    assert.deepEqual(host.posted, [{ type: 'SUMMARY_MODELS', requestId: 'discussion', models: ['current'] }]);
});
