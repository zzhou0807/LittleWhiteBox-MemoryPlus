import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { parse } from 'acorn';
import { PROFILE_UPDATE_PROMPT } from '../data/character-profiles.js';
import { EVENT_MEMORY_ROLES } from '../data/events.js';
import { normalizeInjectionSettings } from '../data/injection-settings.js';
import { getUnpersistedDiscussionApiFields, normalizeDiscussionApiConfig } from '../data/discussion-api.js';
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

function setupConfigReadback(readback) {
    const calls = [];
    let cached = null;
    let written;
    const configApi = vm.runInNewContext(
        `${configModuleBody}\n({ getSummaryPanelConfig, saveSummaryPanelConfigVerified })`,
        {
            structuredClone, PROFILE_UPDATE_PROMPT, EVENT_MEMORY_ROLES, LORE_UPDATE_PROMPT, normalizeInjectionSettings,
            getUnpersistedDiscussionApiFields, normalizeDiscussionApiConfig,
            DEFAULT_SUMMARY_TRIGGER_SETTINGS, getUnpersistedSummaryTriggerFields, normalizeSummaryTriggerSettings,
            localStorage: {
                getItem: () => cached,
                setItem: (_key, json) => { calls.push('cache'); cached = json; },
            },
            CommonSettingStorage: {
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
    return { ...configApi, calls, getWritten: () => written };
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
    const request = { api: { key: 'fixture-secret-not-for-errors', model: 'fixture-model' }, trigger: {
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
    await assert.rejects(config.saveSummaryPanelConfigVerified({ api: { key: 'fixture-new-secret' } }), {
        message: '保存校验失败：API key 未写入服务器',
    });
});

test('服务器回读解析失败时，不把原始配置片段带入保存错误', async () => {
    const config = setupConfigReadback(() => { throw new SyntaxError('Invalid JSON: fixture-private-fragment'); });
    await assert.rejects(config.saveSummaryPanelConfigVerified({}), {
        message: '保存后读取配置失败，请重试',
    });
});
