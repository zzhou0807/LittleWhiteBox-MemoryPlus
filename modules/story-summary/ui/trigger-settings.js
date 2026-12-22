import { DEFAULT_SUMMARY_DELAY_FLOORS, normalizeSummaryDelayFloors } from '../data/summary-delay.js';

export const DEFAULT_SUMMARY_TRIGGER_SETTINGS = Object.freeze({
    enabled: false,
    timing: 'before_user',
    interval: 20,
    delayFloors: DEFAULT_SUMMARY_DELAY_FLOORS,
});

function readTriggerBoolean(value) {
    const token = typeof value === 'string' ? value.trim().toLowerCase() : value;
    if (token === true || token === 1 || token === 'true' || token === '1') return true;
    if (token === false || token === 0 || token === 'false' || token === '0') return false;
    return undefined;
}

function readTriggerInteger(value) {
    const integer = typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()) ? Number(value) : value;
    return Number.isSafeInteger(integer) ? integer : undefined;
}

function readTriggerFields(trigger) {
    const timing = typeof trigger?.timing === 'string' ? trigger.timing.trim().toLowerCase() : undefined;
    return {
        enabled: readTriggerBoolean(trigger?.enabled),
        timing,
        interval: readTriggerInteger(trigger?.interval),
        delayFloors: readTriggerInteger(trigger?.delayFloors),
    };
}

export function normalizeSummaryTriggerSettings(trigger) {
    const { enabled, timing, interval, delayFloors } = readTriggerFields(trigger);
    return {
        enabled: timing !== 'manual' && enabled === true,
        timing: timing === 'after_ai' ? timing : DEFAULT_SUMMARY_TRIGGER_SETTINGS.timing,
        interval: interval ? Math.max(1, Math.min(30, interval)) : DEFAULT_SUMMARY_TRIGGER_SETTINGS.interval,
        delayFloors: normalizeSummaryDelayFloors(delayFloors),
    };
}

export function getUnpersistedSummaryTriggerFields(expected, rawReadback) {
    const readback = readTriggerFields(rawReadback);
    return Object.keys(DEFAULT_SUMMARY_TRIGGER_SETTINGS).filter(field => readback[field] !== expected[field]);
}

export function formatAutoSummaryStatus({ savedSettings, chatState, changing, pendingFloors, generating }) {
    const chat = changing ? '状态同步中'
        : !chatState ? '状态待同步'
            : chatState.hasChat === false ? '无当前聊天'
                : chatState.globalEnabled === false ? '剧情总结总开关已关闭'
                    : chatState.chatEnabled === false ? '当前聊天已关闭'
                        : chatState.consumable === false ? '总结历史异常，已暂停'
                            : chatState.effectiveEnabled === true ? '当前聊天已启用' : '状态待同步';
    const parts = [savedSettings ? `已保存：${savedSettings.enabled ? '开启' : '关闭'}` : '已保存设置待读取', chat];
    if (!savedSettings) return parts.join(' · ');

    const { enabled, timing, interval, delayFloors } = savedSettings;
    const check = timing === 'after_ai' ? 'AI 回复后' : '用户发出消息后';
    parts.push(`检查时机：${check}`);

    if (chatState?.hasChat !== true || changing || !Number.isSafeInteger(pendingFloors) || pendingFloors < 0) {
        parts.push(`进度待统计（间隔 ${interval} 楼，延迟 ${delayFloors} 楼）`);
    } else {
        const eligible = Math.max(0, pendingFloors - delayFloors);
        parts.push(`估算 ${eligible}/${interval} 楼（待总结 ${pendingFloors}，扣延迟 ${delayFloors}）`);
        if (enabled && chatState.effectiveEnabled === true && chatState.consumable === true) {
            if (generating) parts.push('总结进行中');
            else if (eligible >= interval) parts.push(timing === 'after_ai' ? '等下次 AI 回复后检查' : '等下次发出消息后检查');
        }
    }
    return parts.join(' · ');
}
