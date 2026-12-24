const SUPPORTED_PROVIDERS = new Set(['summary', 'st', 'openai', 'google', 'claude']);
const SUMMARY_PROVIDERS = new Set(['st', 'openai', 'google', 'claude']);

export const DEFAULT_DISCUSSION_API_CONFIG = Object.freeze({
    provider: 'summary',
    url: '',
    key: '',
    model: '',
    modelCache: [],
});

export function normalizeDiscussionApiConfig(raw = null) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    let provider = String(source.provider || 'summary').trim().toLowerCase();
    if (provider === 'custom') provider = 'openai';
    if (!SUPPORTED_PROVIDERS.has(provider)) provider = 'summary';
    const keepConnectionFields = provider !== 'summary' && provider !== 'st';
    return {
        provider,
        url: keepConnectionFields ? String(source.url || '').trim() : '',
        key: keepConnectionFields ? String(source.key || '').trim() : '',
        model: keepConnectionFields ? String(source.model || '').trim() : '',
        modelCache: [],
    };
}

export function resolveDiscussionLlmApi(config = null) {
    const discussionApi = normalizeDiscussionApiConfig(config?.discussionApi);
    if (discussionApi.provider !== 'summary') {
        return discussionApi;
    }
    const summaryApi = config?.api && typeof config.api === 'object' ? config.api : {};
    let summaryProvider = String(summaryApi.provider || 'st').trim().toLowerCase();
    if (summaryProvider === 'custom') summaryProvider = 'openai';
    if (!SUMMARY_PROVIDERS.has(summaryProvider)) summaryProvider = 'st';
    return {
        provider: summaryProvider,
        url: String(summaryApi.url || '').trim(),
        key: String(summaryApi.key || '').trim(),
        model: String(summaryApi.model || '').trim(),
    };
}

export function getUnpersistedDiscussionApiFields(expected, actual) {
    const normalizedExpected = normalizeDiscussionApiConfig(expected);
    const normalizedActual = normalizeDiscussionApiConfig(actual);
    const fields = ['provider', 'url', 'key', 'model'];
    return fields.filter(field => String(normalizedActual[field] ?? '') !== String(normalizedExpected[field] ?? ''));
}
