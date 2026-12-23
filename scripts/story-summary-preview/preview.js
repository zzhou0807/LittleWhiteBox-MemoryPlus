import { mergeProfileUpdates, normalizeProfiles, stampEditedProfiles } from '../../modules/story-summary/data/character-profiles.js';
import { stampEditedSummaryEvents } from '../../modules/story-summary/data/events.js';
import { mergeLoreUpdates, normalizeLore, stampEditedLore } from '../../modules/story-summary/data/world-lore.js';
import { buildPlotRequest } from '../../modules/story-summary/generate/plot-discussion.js';

const frame = document.getElementById('preview');
const status = document.getElementById('status');
let config = { trigger: { enabled: false, injectionMode: 'auto', injectionDepth: 4, profileCharBudget: 8000, loreCharBudget: 4000, role: 'system' }, vector: { enabled: false } };
const summary = {
    chatId: 'local-fiction-fixture',
    plotFloor: 37,
    plotCards: [{ id: 'fixture-plot-1', title: '秋天的重逢', targetTime: '入秋之后', goal: '林舟与青岚在药谷再次相遇。', conditions: ['林舟完成药草调查'], foreshadow: ['提前提及秋季集市'], avoid: ['不要强行跳过旅途'], targetFloor: 50, leadFloors: 10, status: 'active' }],
    lastSummarizedMesId: 29,
    keywords: [{ text: '旅途', weight: '核心' }, { text: '植物志', weight: '重要' }],
    events: [
        { id: 'evt-1', title: '离开故乡', timeLabel: '初夏', summary: '林舟带着未完成的植物志，离开山村。', participants: ['林舟'], memoryRole: '具体经历', _addedAt: 9 },
        { id: 'evt-2', title: '结伴同行', timeLabel: '三日后', summary: '林舟与向导青岚约定互相帮助，一同翻越山岭。', participants: ['林舟', '青岚'], causedBy: ['evt-1'], memoryRole: '约定承诺', _addedAt: 19 },
        { id: 'evt-3', title: '抵达药谷', timeLabel: '月末', summary: '两人抵达药谷，决定先调查未知的药草。', participants: ['林舟', '青岚'], memoryRole: '信息揭示', _addedAt: 29 },
    ],
    characters: { main: [{ name: '林舟' }, { name: '青岚' }], relationships: [{ from: '林舟', to: '青岚', label: '信任的同伴', trend: '投缘' }] },
    arcs: [{ name: '林舟', trajectory: '从独行到学习合作', progress: 0.35, moments: [{ text: '第一次主动向同伴求助' }] }],
    facts: [{ id: 'f-1', s: '林舟', p: '所在地', o: '药谷', since: 29 }],
    profiles: mergeProfileUpdates(normalizeProfiles([
        { id: 'person-1', name: '林舟', fields: {
            background: { value: '出身山村的年轻药草学徒。', evidence: '虚构测试设定' },
            personality: { value: '谨慎、好奇，遇到结论习惯先核对证据。', evidence: '虚构测试设定' },
            values: '不以他人的安危交换研究成果。',
            motivation: '完成一本记录各地药草的植物志。',
            speech: '说话温和，经常引用师父的笔记。',
        } },
        { id: 'person-2', name: '青岚', fields: { background: '熟悉山路的向导。', personality: '爽快务实，重视承诺。' } },
    ]), [{ name: '林舟', fields: { personality: { value: '冲动好胜，不再核对任何证据。', evidence: '一次争执后着急出发（用于测试拦截，不能当作稳定人设）' } } }], 29),
    lore: mergeLoreUpdates(normalizeLore([
        { id: 'lore-1', name: '药谷', category: 'city', fields: {
            overview: { value: '夹在两座山脊之间的常年起雾的谷地，盛产稀有药草。', evidence: '虚构测试设定' },
            rules: { value: '谷中雾气会放大气味，因此采药必须佩戴湿布面罩。', evidence: '虚构测试设定' },
        } },
    ]), [
        { name: '药谷', category: 'city', fields: { details: { value: '谷口立着一座废弃的采药人哨塔。', evidence: '虚构测试设定' } } },
        { name: '清醒草', category: 'potion', fields: { details: { value: '嚼碎后在半个时辰内不受迷雾影响。', evidence: '虚构测试设定' } } },
    ], 29),
};
const plotChats = new Map([[summary.chatId, summary.plotCards], ['local-fiction-second', []]]);
const plotRequests = new Map();
const previewPlotChat = Array.from({ length: summary.plotFloor + 1 }, (_entry, floor) => ({
    name: floor % 2 ? '青岚' : '林舟',
    is_user: floor % 2 === 0,
    mes: `第 ${floor} 楼的虚构正文。${'雾在药谷的山脊间浮动，两位旅人沿石阶往上走。'.repeat(130 + (floor % 4) * 30)}两人决定在秋日集市重逢。`,
}));

function send(type, payload = {}) {
    frame.contentWindow.postMessage({ source: 'LittleWhiteBox', type, ...payload }, location.origin);
}

function publish() {
    const summarizedUpTo = summary.lastSummarizedMesId + 1;
    const totalFloors = Math.max(summary.plotFloor + 1, summarizedUpTo);
    send('LOAD_PANEL_CONFIG', { config });
    send('CHAT_SUMMARY_STATE', { state: {
        hasChat: true,
        chatId: summary.chatId,
        globalEnabled: true,
        chatEnabled: true,
        effectiveEnabled: true,
        consumable: true,
        changing: false,
    } });
    send('SUMMARY_FULL_DATA', { payload: summary });
    send('SUMMARY_BASE_DATA', {
        chatId: summary.chatId,
        stats: { totalFloors, summarizedUpTo, eventsCount: summary.events.length, pendingFloors: totalFloors - summarizedUpTo, hiddenCount: 0 },
        hideSummarized: false,
        keepVisibleCount: 6,
        useVectorBoundary: true,
        vectorEnabled: false,
        canRollback: false,
        rollbackTargetSummarizedUpTo: 0,
        rollbackWillResetBoundary: false,
    });
}

window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.source !== 'LittleWhiteBox-StoryFrame') return;
    const data = event.data;
    if (data.type === 'FRAME_READY') publish();
    else if (data.type === 'REQUEST_PANEL_CONFIG') send('LOAD_PANEL_CONFIG', { config });
    else if (data.type === 'SAVE_PANEL_CONFIG') {
        config = data.config;
        send('PANEL_CONFIG_SAVE_RESULT', { requestId: data.requestId, success: true, config });
        status.textContent = '测试配置已保存到本页内存；没有修改任何酒馆设置。';
    } else if (data.type === 'UPDATE_SECTION') {
        if (data.chatId && data.chatId !== summary.chatId) return;
        if (data.section === 'profiles') summary.profiles = stampEditedProfiles(summary.profiles, data.data, 37);
        else if (data.section === 'lore') summary.lore = stampEditedLore(summary.lore, data.data, 37);
        else if (data.section === 'events') summary.events = stampEditedSummaryEvents(summary.events, data.data, 37);
        else summary[data.section] = data.data;
        if (data.section === 'plotCards') plotChats.set(summary.chatId, structuredClone(summary.plotCards));
        send('SUMMARY_FULL_DATA', { payload: summary });
        status.textContent = `已保存到测试内存：${data.section}；可重开面板核对。`;
    } else if (data.type === 'PLOT_DISCUSS') {
        if (data.chatId !== summary.chatId || !Array.isArray(data.messages)) return;
        const scenario = document.getElementById('plot-scenario').value;
        const key = `${data.chatId}:${data.requestId}`;
        const timer = setTimeout(() => {
            plotRequests.delete(key);
            if (data.chatId !== summary.chatId) return;
            const result = { chatId: data.chatId, requestId: data.requestId };
            if (scenario === 'error') result.error = '这是预览沙盒模拟的失败，可重试。';
            else if (data.mode === 'draft') {
                result.reply = '我整理了一张草稿。请核对故事时点、前置条件和避免事项。';
                result.card = { title: '药谷的秋日约定', targetTime: '入秋后的集市', goal: '林舟与青岚在完成调查后重逢，并重新确认同行的约定。', conditions: ['药谷调查告一段落', '两人都愿意赴约'], foreshadow: ['旅途中提到秋日集市'], avoid: ['不要跳过中间旅程', '不要替角色决定感情'], targetFloor: null, leadFloors: 10, status: 'active' };
            } else result.reply = '可以先让旅途中出现与秋日集市有关的线索。你希望重逢前发生什么，或有哪些情节需要避免？';
            if (!result.error) {
                const isFixtureChat = data.chatId === 'local-fiction-fixture';
                try {
                    const { contextInfo, memoryInfo } = buildPlotRequest({
                        messages: data.messages,
                        mode: data.mode,
                        chat: isFixtureChat ? previewPlotChat : [],
                        json: isFixtureChat ? summary : {},
                        lastSummarizedMesId: isFixtureChat ? summary.lastSummarizedMesId : -1,
                        contextLimit: data.contextLimit,
                        summaryLimit: data.summaryLimit,
                        historyLimit: data.historyLimit,
                        includeProfiles: data.includeProfiles,
                        includeLore: data.includeLore,
                        trigger: config.trigger,
                    });
                    result.contextInfo = contextInfo;
                    result.memoryInfo = memoryInfo;
                } catch {
                    result.error = '预览沙盒无法构建讨论请求，可重试。';
                }
            }
            send('PLOT_RESULT', result);
        }, scenario === 'slow' ? 5000 : 350);
        plotRequests.set(key, timer);
        status.textContent = '讨论和制卡均为本地虚构响应，没有连接模型。';
    } else if (data.type === 'PLOT_CANCEL') {
        const key = `${data.chatId}:${data.requestId}`;
        clearTimeout(plotRequests.get(key));
        plotRequests.delete(key);
        status.textContent = '已取消本地模拟请求。';
    } else if (data.type === 'REQUEST_GENERATE') {
        send('GENERATION_STATE', { isGenerating: false });
        status.textContent = '已拦截模型请求。此沙盒不会连接任何 API。';
    }
});

document.getElementById('reopen').onclick = () => { frame.src = '../../modules/story-summary/story-summary.html'; };
document.getElementById('viewport').onclick = () => document.body.classList.toggle('narrow');
document.getElementById('switch-chat').onclick = () => {
    plotChats.set(summary.chatId, structuredClone(summary.plotCards));
    summary.chatId = summary.chatId === 'local-fiction-fixture' ? 'local-fiction-second' : 'local-fiction-fixture';
    summary.plotCards = structuredClone(plotChats.get(summary.chatId));
    summary.plotFloor = summary.chatId === 'local-fiction-fixture' ? 37 : 4;
    publish();
    status.textContent = '已切换测试聊天；每个聊天的时间卡独立保存在本页内存。';
};
document.getElementById('simulate').onclick = () => {
    summary.profiles = mergeProfileUpdates(summary.profiles, [{
        name: '林舟', fields: {
            personality: { value: '冲动好胜，不再核对任何证据。', evidence: '测试：再次提出相同变化' },
            abilities: { value: '擅长辨认常见药草；不认识的品种需要查证。', evidence: '测试：新的明确能力描述' },
        },
    }], 39);
    summary.lore = mergeLoreUpdates(summary.lore, [{
        name: '药谷', fields: { rules: { value: '据说谷底的雾会让人忘记来时的路。', evidence: '测试：与既有规则冲突，应进入待审核' } },
    }], 39);
    publish();
    status.textContent = '模拟完成：锁定性格不变，空白能力字段补充，相同待审建议不重复；已锁定的世界观规则进入待审核。';
};
frame.src = '../../modules/story-summary/story-summary.html';
