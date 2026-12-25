import { normalizeDiscussionApiConfig, normalizeSummaryApiConfig } from './api-profiles.js';

export { normalizeDiscussionApiConfig } from './api-profiles.js';

export const DEFAULT_DISCUSSION_API_CONFIG = Object.freeze(normalizeDiscussionApiConfig());

export function resolveDiscussionLlmApi(config = null) {
    const discussionApi = normalizeDiscussionApiConfig(config?.discussionApi);
    if (discussionApi.provider !== 'summary') {
        return discussionApi;
    }
    const { provider, url, key, model } = normalizeSummaryApiConfig(config?.api);
    return { provider, url, key, model };
}

export function getUnpersistedDiscussionApiFields(expected, actual) {
    const normalizedExpected = normalizeDiscussionApiConfig(expected);
    const normalizedActual = normalizeDiscussionApiConfig(actual);
    const fields = ['provider', 'url', 'key', 'model'];
    return fields.filter(field => String(normalizedActual[field] ?? '') !== String(normalizedExpected[field] ?? ''));
}
