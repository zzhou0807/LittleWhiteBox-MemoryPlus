const API_CONNECTION_FIELDS = ['url', 'key', 'model'];
const API_CONNECTION_PROVIDERS = ['openai', 'google', 'claude'];
const CHANNELS = { summary: 'api', discussion: 'discussionApi' };

function providerName(value) {
    const provider = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return provider === 'custom' ? 'openai' : provider;
}

export function isApiConnectionProvider(provider) {
    return API_CONNECTION_PROVIDERS.includes(provider);
}

function normalizeApiConnection(raw) {
    const value = field => typeof raw?.[field] === 'string' ? raw[field].trim() : '';
    return { url: value('url'), key: value('key'), model: value('model') };
}

function normalizeActiveApi(raw, fallback) {
    const name = providerName(raw?.provider);
    const direct = isApiConnectionProvider(name);
    return {
        provider: direct || name === 'st' ? name : fallback,
        ...normalizeApiConnection(direct ? raw : null),
        modelCache: [],
    };
}

export function normalizeSummaryApiConfig(raw) {
    return normalizeActiveApi(raw, 'st');
}

export function normalizeDiscussionApiConfig(raw) {
    return normalizeActiveApi(raw, 'summary');
}

export function normalizePanelApiSettings(raw) {
    const api = normalizeSummaryApiConfig(raw?.api);
    const discussionApi = normalizeDiscussionApiConfig(raw?.discussionApi);
    const active = { api, discussionApi };
    const apiProfiles = {};
    for (const [channel, field] of Object.entries(CHANNELS)) {
        const profiles = {};
        for (const provider of API_CONNECTION_PROVIDERS) {
            if (active[field].provider === provider) continue;
            const rawProfile = raw?.apiProfiles?.[channel]?.[provider];
            if (rawProfile && typeof rawProfile === 'object' && !Array.isArray(rawProfile)) {
                profiles[provider] = normalizeApiConnection(rawProfile);
            }
        }
        apiProfiles[channel] = profiles;
    }
    return { ...active, apiProfiles };
}

export function matchesApiProfiles(expected, actual) {
    const wanted = normalizePanelApiSettings(expected).apiProfiles;
    const received = normalizePanelApiSettings(actual).apiProfiles;
    return Object.keys(CHANNELS).every(channel => API_CONNECTION_PROVIDERS.every(provider => {
        const wantedProfile = wanted[channel][provider];
        const receivedProfile = received[channel][provider];
        if (!wantedProfile || !receivedProfile) return wantedProfile === receivedProfile;
        return API_CONNECTION_FIELDS.every(field => wantedProfile[field] === receivedProfile[field]);
    }));
}
