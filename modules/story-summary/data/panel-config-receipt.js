import { matchesApiProfiles } from './api-profiles.js';
import { getUnpersistedDiscussionApiFields, normalizeDiscussionApiConfig } from './discussion-api.js';
import { getUnpersistedSummaryTriggerFields } from '../ui/trigger-settings.js';

export function hasExplicitDiscussionApiProvider(discussionApi) {
    if (typeof discussionApi?.provider !== 'string') return false;
    const provider = discussionApi.provider.trim().toLowerCase();
    return provider === 'custom' || provider === normalizeDiscussionApiConfig(discussionApi).provider;
}

export function safePanelConfigSaveError(message) {
    if (typeof message !== 'string' || message.length > 160) return '';
    const triggerFields = '(?:开关|检查时机|触发间隔|延迟楼层)';
    const discussionFields = '(?:渠道|API URL|API KEY|模型名)';
    const allowed = [
        new RegExp(`^(?:保存校验失败：)?服务器未写入自动总结的${triggerFields}(?:、${triggerFields})*(?:，请重试)?$`),
        new RegExp(`^保存校验失败：讨论 API ${discussionFields}(?:、${discussionFields})*未写入服务器$`),
        /^保存校验失败：API (?:provider|url|key|model) 未写入服务器$/,
        /^保存校验失败：备用 API 连接未写入服务器$/,
        /^保存后读取配置失败(?:，请重试)?$/,
        /^配置切换已取消，未保存设置$/,
        /^上一次保存仍在处理中$/,
        /^宿主配置版本不一致，未保存设置$/,
    ];
    return allowed.some(pattern => pattern.test(message)) ? message : '';
}

export function matchesPanelConfigReceipt(expected, receipt) {
    if (!receipt || !hasExplicitDiscussionApiProvider(receipt.discussionApi)) return false;
    if (getUnpersistedDiscussionApiFields(expected.discussionApi, receipt.discussionApi).length) return false;
    if (!matchesApiProfiles(expected, receipt)) return false;
    if (getUnpersistedSummaryTriggerFields(expected.trigger, receipt.trigger).length) return false;

    const apiFields = ['provider', 'url', 'key', 'model'];
    return apiFields.every(field => typeof receipt.api?.[field] === 'string' && receipt.api[field] === expected.api[field])
        && ['gen', 'ui', 'prompts', 'vector'].every(field => receipt[field] && typeof receipt[field] === 'object' && !Array.isArray(receipt[field]))
        && Array.isArray(receipt.textFilterRules);
}
