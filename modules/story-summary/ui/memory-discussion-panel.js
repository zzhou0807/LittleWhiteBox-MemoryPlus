import { PROFILE_FIELDS } from '../data/character-profiles.js';
import { MEMORY_PLOT_CARDS_RANGE, normalizeMemoryPlotCardLimit } from '../data/memory-plot-cards.js';
import {
    DEFAULT_PLOT_CONTEXT_LIMIT,
    MAX_PLOT_CONTEXT_LIMIT,
    MIN_PLOT_CONTEXT_LIMIT,
    PLOT_CONTEXT_STEP,
    PLOT_HISTORY_RANGE,
    PLOT_SUMMARY_RANGE,
    normalizePlotContextLimit,
    normalizePlotMemoryOptions,
} from '../data/plot-context.js';
import { LORE_CATEGORIES, LORE_FIELDS } from '../data/world-lore.js';

const contextNumber = new Intl.NumberFormat('en-US');
const discussionMessageLimit = 100;
const contextBounds = {
    min: MIN_PLOT_CONTEXT_LIMIT,
    max: MAX_PLOT_CONTEXT_LIMIT,
    step: PLOT_CONTEXT_STEP,
    defaultValue: DEFAULT_PLOT_CONTEXT_LIMIT,
};

const TARGET_CONFIG = Object.freeze({
    profiles: {
        title: 'AI 讨论 · 人物基础档案',
        drawerTitle: 'AI 讨论生成人物档案',
        intro: '可多轮商量角色背景、性格、底线与说话方式，再一键生成草稿核对后应用或直接保存；切换聊天会清空讨论。',
        placeholder: '例如：帮我整理林舟和青岚的固定人设，把最新剧情里提到的习惯补进档案……',
        draftButton: '一键生成人物档案草稿',
        emptyTranscript: '还没有讨论，可先说明想新建或补充的角色与固定设定。',
        defaultIncludeProfiles: true,
        defaultIncludeLore: false,
        fieldLabels: PROFILE_FIELDS,
        noun: '人物档案',
    },
    lore: {
        title: 'AI 讨论 · 世界观设定',
        drawerTitle: 'AI 讨论生成世界观设定',
        intro: '可多轮商量城市、物品、药水、魔法规则或势力设定，再一键生成草稿核对后应用或直接保存；切换聊天会清空讨论。',
        placeholder: '例如：帮我把药谷的地理规则、清醒草的功效和限制整理成世界观设定……',
        draftButton: '一键生成世界观草稿',
        emptyTranscript: '还没有讨论，可先说明想整理的世界总则、地点、物品或规则。',
        defaultIncludeProfiles: false,
        defaultIncludeLore: true,
        fieldLabels: LORE_FIELDS,
        noun: '世界观设定',
    },
});

function isContextCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function isStatsObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(text, action, className = 'btn btn-sm') {
    const node = element('button', className, text);
    node.type = 'button';
    node.onclick = action;
    return node;
}

function copy(value) {
    return JSON.parse(JSON.stringify(value));
}

function createRangeControl(prefix, key, title, bounds, normalize, note) {
    const input = element('input', 'plot-context-range');
    input.id = `${prefix}-${key}-range`;
    input.type = 'range';
    for (const attr of ['min', 'max', 'step']) input.setAttribute(attr, String(bounds[attr]));
    const description = note ? element('p', 'memory-muted', note) : null;
    if (description) description.id = `${prefix}-${key}-help`;
    input.setAttribute('aria-describedby', description ? `${prefix}-context-help ${description.id}` : `${prefix}-context-help`);
    const label = element('label', '', title);
    label.setAttribute('for', input.id);
    const value = element('span', 'plot-context-value');
    value.setAttribute('aria-hidden', 'true');
    const head = element('div', 'plot-context-head');
    head.append(label, value);
    const ticks = element('div', 'plot-context-ticks');
    ticks.setAttribute('aria-hidden', 'true');
    ticks.append(element('span', '', contextNumber.format(bounds.min)), element('span', '', contextNumber.format(bounds.max)));
    const group = element('div', 'plot-context-settings');
    group.append(head, input, ticks);
    if (description) group.append(description);

    const read = () => normalize(Number(input.value));
    function update() {
        const text = `${contextNumber.format(read())} 字符`;
        value.textContent = text;
        input.setAttribute('aria-valuetext', text);
    }
    function set(nextValue) {
        input.value = String(normalize(nextValue));
        update();
    }
    input.addEventListener('input', update);
    return { group, input, read, set };
}

function createSourceControl(id, helpId, title) {
    const label = element('label', 'plot-memory-source');
    const input = element('input');
    input.id = id;
    input.type = 'checkbox';
    input.setAttribute('aria-describedby', helpId);
    label.append(input, element('span', '', title));
    return { label, input };
}

function memoryBudgetStats(info, range, counts, windowOmitted = false) {
    if (!isStatsObject(info)) return windowOmitted ? ['有省略'] : [];
    const stats = [];
    if (isContextCount(info.chars)) {
        const validLimit = isContextCount(info.limit) && info.limit >= range.min && info.limit <= range.max
            && (info.limit - range.min) % range.step === 0;
        const limit = validLimit ? ` / ${contextNumber.format(info.limit)}` : '';
        stats.push(`${contextNumber.format(info.chars)}${limit} 字符`);
    }
    for (const [key, label] of counts) {
        if (isContextCount(info[key])) stats.push(`${contextNumber.format(info[key])} 条${label}`);
    }
    if (info.omitted === true || windowOmitted) stats.push('有省略');
    return stats;
}

function memorySourceStats(info) {
    if (!isStatsObject(info)) return [];
    if (info.enabled === false) return ['未开启'];
    const stats = [];
    if (isContextCount(info.chars)) stats.push(`${contextNumber.format(info.chars)} 字符`);
    if (isContextCount(info.omittedFields) && info.omittedFields > 0) {
        stats.push(`省略 ${contextNumber.format(info.omittedFields)} 个字段`);
    }
    return stats;
}

function plotCardSourceStats(info) {
    if (!isStatsObject(info) || typeof info.enabled !== 'boolean') return [];
    if (!info.enabled) return ['未开启'];
    const stats = ['已开启'];
    if (isContextCount(info.count)) stats.push(`${contextNumber.format(info.count)} 张`);
    stats.push(...memoryBudgetStats(info, MEMORY_PLOT_CARDS_RANGE, []));
    if (isContextCount(info.omitted) && info.omitted > 0) stats.push(`略过 ${contextNumber.format(info.omitted)} 张`);
    return stats;
}

function defaultSettingsFor(target) {
    const config = TARGET_CONFIG[target];
    return {
        contextLimit: DEFAULT_PLOT_CONTEXT_LIMIT,
        summaryLimit: PLOT_SUMMARY_RANGE.defaultValue,
        historyLimit: PLOT_HISTORY_RANGE.defaultValue,
        includeProfiles: config.defaultIncludeProfiles,
        includeLore: config.defaultIncludeLore,
        includeActivePlotCards: false,
        includeDonePlotCards: false,
        plotCardLimit: MEMORY_PLOT_CARDS_RANGE.defaultValue,
    };
}

export function createMemoryDiscussionSession(target) {
    if (!Object.hasOwn(TARGET_CONFIG, target)) throw new Error(`unsupported target: ${target}`);
    return {
        target,
        chatId: '',
        messages: [],
        composerText: '',
        pending: null,
        draft: null,
        lastContextInfo: null,
        lastMemoryInfo: null,
        lastHistoryWindowOmitted: false,
        statusText: '',
        statusError: false,
        settings: defaultSettingsFor(target),
    };
}

export function resetMemoryDiscussionSession(session, chatId = '') {
    session.chatId = typeof chatId === 'string' ? chatId : '';
    session.messages = [];
    session.composerText = '';
    session.pending = null;
    session.draft = null;
    session.lastContextInfo = null;
    session.lastMemoryInfo = null;
    session.lastHistoryWindowOmitted = false;
    session.statusText = '';
    session.statusError = false;
    session.settings = defaultSettingsFor(session.target);
}

export function mountMemoryDiscussionPanel(container, {
    target,
    session,
    postMessage,
    getExistingEntries = () => [],
    onApplyDraft = () => ({ added: 0, updated: 0, names: [] }),
    onApplyAndSave = () => {},
    initialOpen = false,
}) {
    const config = TARGET_CONFIG[target];
    if (!config) throw new Error(`unsupported target: ${target}`);
    const activeSession = session || createMemoryDiscussionSession(target);
    const prefix = `memory-discuss-${target}`;
    let sequence = 0;
    let confirmingRestart = false;

    container.replaceChildren();
    const drawer = element('details', 'memory-discuss-drawer');
    drawer.open = Boolean(initialOpen);
    const drawerSummary = element('summary', 'memory-discuss-summary', config.drawerTitle);
    const badge = element('span', 'memory-badge');
    drawerSummary.append(badge);

    const body = element('div', 'memory-discuss-body');
    const intro = element('p', 'memory-muted', config.intro);
    const status = element('p', 'plot-status memory-muted');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const transcript = element('div', 'plot-transcript');
    transcript.setAttribute('aria-label', '讨论记录');

    const composer = element('textarea', 'plot-composer');
    composer.placeholder = config.placeholder;
    composer.setAttribute('aria-label', '讨论内容');
    composer.value = activeSession.composerText || '';
    composer.addEventListener('input', () => {
        activeSession.composerText = composer.value;
    });

    const memorySettings = element('details', 'plot-memory-settings');
    const settingsBody = element('div', 'plot-memory-settings-body');
    const contextHelp = element('p', 'memory-muted', '仅影响下次请求。上限按字符计，非 token；附带总量越大，模型开销越高。');
    contextHelp.id = `${prefix}-context-help`;
    const context = createRangeControl(prefix, 'context', '近期正文上限', contextBounds, normalizePlotContextLimit);
    const summary = createRangeControl(
        prefix,
        'summary',
        '历史总结上限',
        PLOT_SUMMARY_RANGE,
        summaryLimit => normalizePlotMemoryOptions({ summaryLimit }).summaryLimit,
        '设为 0 不附带事件和事实。',
    );
    const history = createRangeControl(
        prefix,
        'history',
        '讨论记忆上限',
        PLOT_HISTORY_RANGE,
        historyLimit => normalizePlotMemoryOptions({ historyLimit }).historyLimit,
        `优先当前问题，最多最近 ${discussionMessageLimit} 条消息。`,
    );
    const plotCards = createRangeControl(
        prefix,
        'plot-cards',
        '每类时间卡上限',
        MEMORY_PLOT_CARDS_RANGE,
        normalizeMemoryPlotCardLimit,
        '进行中、已完成各用一份额度（含分类标题）；超出额度的卡片整张略过。',
    );
    const ranges = [context, summary, history, plotCards];
    const rangesGroup = element('div', 'plot-memory-ranges');
    rangesGroup.append(context.group, summary.group, history.group);

    const sourcesHelpId = `${prefix}-sources-help`;
    const profilesSource = createSourceControl(`${prefix}-include-profiles`, sourcesHelpId, '读取人物底稿');
    const loreSource = createSourceControl(`${prefix}-include-lore`, sourcesHelpId, '读取世界观设定');
    const sourcesGroup = element('div', 'plot-memory-sources');
    sourcesGroup.append(profilesSource.label, loreSource.label);
    const sourcesHelp = element('p', 'memory-muted', '仅附带已确认的常驻内容，各自沿用注入设置的预算。');
    sourcesHelp.id = sourcesHelpId;

    const plotCardsHelpId = `${prefix}-plot-cards-sources-help`;
    const activePlotSource = createSourceControl(`${prefix}-include-active-plot-cards`, plotCardsHelpId, '读取进行中时间卡');
    const donePlotSource = createSourceControl(`${prefix}-include-done-plot-cards`, plotCardsHelpId, '读取已完成时间卡');
    const sources = [profilesSource, loreSource, activePlotSource, donePlotSource];
    const plotCardsSources = element('div', 'plot-memory-sources');
    plotCardsSources.append(activePlotSource.label, donePlotSource.label);
    const plotCardsHelp = element('p', 'memory-muted', '仅附带当前聊天已保存的卡片（包括未来内容）；不读取已暂停的卡片。时间卡是策划参考，不代表事件已经发生。');
    plotCardsHelp.id = plotCardsHelpId;
    settingsBody.append(contextHelp, rangesGroup, sourcesGroup, sourcesHelp, plotCardsSources, plotCardsHelp, plotCards.group);
    memorySettings.append(element('summary', '', '讨论资料设置 · 上限与来源'), settingsBody);

    function updatePlotCardLimitVisibility() {
        plotCards.group.hidden = !activePlotSource.input.checked && !donePlotSource.input.checked;
    }

    const syncSettingsToSession = () => {
        activeSession.settings = {
            contextLimit: context.read(),
            summaryLimit: summary.read(),
            historyLimit: history.read(),
            includeProfiles: profilesSource.input.checked,
            includeLore: loreSource.input.checked,
            includeActivePlotCards: activePlotSource.input.checked === true,
            includeDonePlotCards: donePlotSource.input.checked === true,
            plotCardLimit: plotCards.read(),
        };
        updatePlotCardLimitVisibility();
    };
    for (const range of ranges) range.input.addEventListener('input', syncSettingsToSession);
    for (const source of sources) source.input.addEventListener('change', syncSettingsToSession);

    const contextResult = element('div', 'plot-context-result');
    contextResult.setAttribute('role', 'status');
    contextResult.hidden = true;

    const actions = element('div', 'plot-actions');
    const send = button('发送讨论', () => request('chat'), 'btn btn-sm btn-p');
    const draftButton = button(config.draftButton, () => request('draft'));
    const cancel = button('取消请求', cancelRequest);
    const restart = button('重新讨论', openRestartConfirmation);
    actions.append(send, draftButton, cancel, restart);

    const restartConfirmation = element('div', 'plot-restart-confirmation');
    restartConfirmation.id = `${prefix}-restart-confirmation`;
    restartConfirmation.setAttribute('role', 'group');
    restartConfirmation.setAttribute('aria-label', '重新讨论确认');
    restartConfirmation.setAttribute('aria-describedby', `${prefix}-restart-note`);
    restart.setAttribute('aria-controls', restartConfirmation.id);
    const restartNote = element('p', 'memory-muted', '清空讨论记录、未发送内容、草稿预览和上次请求信息，并取消在途请求。保留全部上限和来源开关，不影响下方编辑器条目和已保存数据。');
    restartNote.id = `${prefix}-restart-note`;
    const keepDiscussion = button('取消清空', closeRestartConfirmation);
    const restartActions = element('div', 'plot-actions');
    restartActions.append(keepDiscussion, button('确认清空讨论', restartDiscussion, 'btn btn-sm btn-del'));
    restartConfirmation.append(restartNote, restartActions);

    const draftArea = element('div', 'memory-draft-preview');
    draftArea.hidden = true;

    body.append(intro, status, transcript, composer, actions, restartConfirmation, memorySettings, contextResult, draftArea);
    drawer.append(drawerSummary, body);
    container.append(drawer);

    function say(text, error = false) {
        activeSession.statusText = text || '';
        activeSession.statusError = Boolean(error);
        status.textContent = activeSession.statusText;
        status.classList.toggle('error', activeSession.statusError);
    }

    function applySessionSettingsToControls() {
        const current = activeSession.settings || defaultSettingsFor(target);
        context.set(current.contextLimit);
        summary.set(current.summaryLimit);
        history.set(current.historyLimit);
        profilesSource.input.checked = Boolean(current.includeProfiles);
        loreSource.input.checked = Boolean(current.includeLore);
        activePlotSource.input.checked = current.includeActivePlotCards === true;
        donePlotSource.input.checked = current.includeDonePlotCards === true;
        plotCards.set(current.plotCardLimit);
        updatePlotCardLimitVisibility();
    }

    function setRestartConfirmation(visible) {
        confirmingRestart = visible;
        restartConfirmation.hidden = !visible;
        restart.setAttribute('aria-expanded', visible ? 'true' : 'false');
    }

    function updateBadge() {
        if (activeSession.pending) badge.textContent = '请求中';
        else if (activeSession.draft?.entries?.length) badge.textContent = `${activeSession.draft.entries.length} 条草稿待应用`;
        else if (activeSession.messages.length) badge.textContent = `${activeSession.messages.length} 条记录`;
        else badge.textContent = '可多轮讨论并一键生成';
    }

    function updateControls() {
        const ready = Boolean(activeSession.chatId);
        const pending = Boolean(activeSession.pending);
        send.disabled = !ready || pending || confirmingRestart;
        draftButton.disabled = !ready || pending || confirmingRestart;
        cancel.hidden = !pending;
        restart.disabled = !ready || confirmingRestart;
        composer.disabled = !ready;
        for (const control of [...ranges, ...sources]) control.input.disabled = !ready || pending;
        updateBadge();
    }

    function renderMessages() {
        transcript.replaceChildren();
        if (!activeSession.messages.length) {
            transcript.append(element('p', 'memory-muted', config.emptyTranscript));
        }
        for (const message of activeSession.messages) {
            const item = element('div', `plot-message plot-message-${message.role}`);
            item.append(element('strong', '', message.role === 'user' ? '你' : '助手'), element('p', '', message.content));
            transcript.append(item);
        }
        transcript.scrollTop = transcript.scrollHeight;
    }

    function renderContextInfo(info) {
        if (!isStatsObject(info)) return;
        const stats = [];
        if (info.floorCount === 0) stats.push('未附带正文楼层');
        else if (isContextCount(info.firstFloor) && isContextCount(info.lastFloor) && isContextCount(info.floorCount)) {
            const span = info.firstFloor === info.lastFloor ? `#${info.firstFloor}` : `#${info.firstFloor} 至 #${info.lastFloor}`;
            stats.push(span, `共 ${info.floorCount} 楼`);
        }
        if (isContextCount(info.unsummarizedCount) && info.unsummarizedCount > 0) stats.push(`含 ${info.unsummarizedCount} 楼未总结正文`);
        if (isContextCount(info.chars)) stats.push(`${contextNumber.format(info.chars)} 字符`);
        if (isContextCount(info.limit) && normalizePlotContextLimit(info.limit) === info.limit) {
            stats.push(`上限 ${contextNumber.format(info.limit)} 字符`);
        }
        if (!stats.length) return;
        contextResult.append(element('strong', '', '上次请求附带正文'), element('p', '', stats.join(' · ')));
        const partial = Array.isArray(info.partialFloors) ? info.partialFloors.filter(isContextCount) : [];
        const omissions = [];
        if (partial.length) omissions.push(`${partial.map(index => `#${index}`).join('、')} 有部分省略，已保留结尾`);
        if (isContextCount(info.omittedUnsummarized) && info.omittedUnsummarized > 0) {
            omissions.push(`另有 ${info.omittedUnsummarized} 楼未总结正文整楼省略`);
        }
        if (omissions.length) {
            const guidance = info.limit >= MAX_PLOT_CONTEXT_LIMIT
                ? '已达滑块上限，可先总结较早楼层减少未总结正文。'
                : '需要更多正文时，可在模型窗口允许时调高滑块。';
            contextResult.append(element('p', '', `${omissions.join('；')}。${guidance}`));
        }
    }

    function renderMemoryInfo(info, historyWindowOmitted) {
        const statsInfo = isStatsObject(info) ? info : {};
        const summaryStats = isStatsObject(statsInfo.summary) && statsInfo.summary.limit === 0
            ? ['未附带']
            : memoryBudgetStats(statsInfo.summary, PLOT_SUMMARY_RANGE, [['events', '事件'], ['facts', '事实']]);
        const sourcesList = [
            ['历史总结', summaryStats],
            ['讨论记忆', memoryBudgetStats(statsInfo.history, PLOT_HISTORY_RANGE, [['count', '消息']], historyWindowOmitted)],
            ['人物底稿', memorySourceStats(statsInfo.profiles)],
            ['世界观设定', memorySourceStats(statsInfo.lore)],
            ['进行中时间卡', plotCardSourceStats(statsInfo.activePlotCards)],
            ['已完成时间卡', plotCardSourceStats(statsInfo.donePlotCards)],
        ].filter(([, stats]) => stats.length);
        if (!sourcesList.length) return;
        const lines = element('div', 'plot-memory-readout');
        for (const [label, stats] of sourcesList) lines.append(element('p', '', `${label}：${stats.join(' · ')}`));
        contextResult.append(element('strong', '', '上次请求附带记忆'), lines);
    }

    function renderRequestInfo() {
        contextResult.replaceChildren();
        renderContextInfo(activeSession.lastContextInfo);
        renderMemoryInfo(activeSession.lastMemoryInfo, activeSession.lastHistoryWindowOmitted);
        contextResult.hidden = !contextResult.firstChild;
    }

    function findExistingEntry(draftEntry, existingList) {
        const targetKeys = new Set([
            draftEntry.name.toLowerCase(),
            ...(draftEntry.aliases || []).map(item => item.toLowerCase()),
        ]);
        return existingList.find(existing => {
            const keys = [
                String(existing.name || '').toLowerCase(),
                ...(existing.aliases || []).map(item => String(item || '').toLowerCase()),
            ];
            return keys.some(key => key && targetKeys.has(key));
        }) || null;
    }

    function renderDraft() {
        draftArea.replaceChildren();
        const entries = activeSession.draft?.entries;
        if (!Array.isArray(entries) || !entries.length) {
            draftArea.hidden = true;
            updateBadge();
            return;
        }
        draftArea.hidden = false;
        const existingList = getExistingEntries();
        const heading = element('div', 'plot-section-head');
        heading.append(
            element('h4', '', `待确认${config.noun}草稿 · 共 ${entries.length} 条`),
            element('span', 'memory-muted', '合并到已有条目时仅更新非空字段，不会清空未提及的原有字段。'),
        );
        draftArea.append(heading);

        const cardsWrap = element('div', 'memory-draft-list');
        for (const entry of entries) {
            const matched = findExistingEntry(entry, existingList);
            const card = element('div', 'memory-draft-card');
            const cardHead = element('div', 'plot-card-head');
            const titleText = target === 'lore'
                ? `[${LORE_CATEGORIES[entry.category] || LORE_CATEGORIES.custom}] ${entry.name}`
                : entry.name;
            cardHead.append(
                element('strong', '', titleText),
                element('span', 'memory-badge', matched ? `将合并到已有「${matched.name}」` : '将新增条目'),
            );
            card.append(cardHead);
            const metaParts = [entry.pinned ? '常驻注入' : '不注入'];
            if (entry.aliases?.length) metaParts.push(`别名：${entry.aliases.join('、')}`);
            card.append(element('p', 'memory-muted', metaParts.join(' · ')));

            for (const [fieldKey, label] of Object.entries(config.fieldLabels)) {
                const nextValue = entry.fields?.[fieldKey];
                if (!nextValue) continue;
                const line = element('div', 'memory-draft-field');
                line.append(element('strong', '', label));
                const previousValue = matched?.fields?.[fieldKey];
                if (previousValue && previousValue !== nextValue) {
                    line.append(element('p', 'memory-before', `当前：${previousValue}`));
                    line.append(element('p', 'memory-after', `更新为：${nextValue}`));
                } else {
                    line.append(element('p', '', nextValue));
                }
                card.append(line);
            }
            cardsWrap.append(card);
        }

        const draftActions = element('div', 'plot-actions');
        const applyBtn = button('一键应用到编辑器', () => {
            const appliedEntries = copy(entries);
            const result = onApplyDraft(appliedEntries) || {};
            activeSession.draft = null;
            renderDraft();
            const summaryText = `已应用到编辑器（新增 ${result.added ?? 0} 条、更新 ${result.updated ?? 0} 条）；请核对后点击底部“保存”写入。`;
            say(summaryText);
        }, 'btn btn-sm btn-p');
        const applyAndSaveBtn = button('应用并立即保存', () => {
            const appliedEntries = copy(entries);
            const result = onApplyDraft(appliedEntries) || {};
            activeSession.draft = null;
            renderDraft();
            say(`已应用（新增 ${result.added ?? 0} 条、更新 ${result.updated ?? 0} 条），正在保存…`);
            onApplyAndSave(appliedEntries, result);
        });
        const discardBtn = button('放弃草稿', () => {
            activeSession.draft = null;
            renderDraft();
            say('已放弃本次草稿，讨论记录仍在，可继续讨论或重新生成。');
        });
        draftActions.append(applyBtn, applyAndSaveBtn, discardBtn);
        draftArea.append(cardsWrap, draftActions);
        updateBadge();
    }

    function abortPendingRequest() {
        if (!activeSession.pending) return;
        const current = activeSession.pending;
        activeSession.pending = null;
        postMessage('MEMORY_CANCEL', { chatId: current.chatId, requestId: current.requestId });
    }

    function request(mode) {
        if (!activeSession.chatId || activeSession.pending || confirmingRestart) return;
        const text = composer.value.trim();
        if (text) {
            activeSession.messages.push({ role: 'user', content: text });
            composer.value = '';
            activeSession.composerText = '';
        } else if (mode === 'chat' && activeSession.messages.at(-1)?.role !== 'user') {
            say('请输入讨论内容。', true);
            return;
        }
        if (!activeSession.messages.some(message => message.role === 'user')) {
            say(`请先说明想讨论的${config.noun}，再生成草稿。`, true);
            return;
        }
        syncSettingsToSession();
        const requestId = `memory-${target}-${Date.now()}-${++sequence}`;
        const memoryOptions = normalizePlotMemoryOptions({
            summaryLimit: activeSession.settings.summaryLimit,
            historyLimit: activeSession.settings.historyLimit,
            includeProfiles: activeSession.settings.includeProfiles,
            includeLore: activeSession.settings.includeLore,
        });
        activeSession.pending = {
            chatId: activeSession.chatId,
            requestId,
            mode,
            historyWindowOmitted: activeSession.messages.length > discussionMessageLimit,
        };
        activeSession.lastContextInfo = null;
        activeSession.lastMemoryInfo = null;
        activeSession.lastHistoryWindowOmitted = false;
        renderRequestInfo();
        renderMessages();
        updateControls();
        say(mode === 'draft' ? `正在生成${config.noun}草稿，可以取消；结果不会自动保存。` : '正在等待讨论回复，可以取消。');
        postMessage('MEMORY_DISCUSS', {
            chatId: activeSession.chatId,
            requestId,
            target,
            mode,
            messages: copy(activeSession.messages.slice(-discussionMessageLimit)),
            contextLimit: activeSession.settings.contextLimit,
            includeActivePlotCards: activeSession.settings.includeActivePlotCards,
            includeDonePlotCards: activeSession.settings.includeDonePlotCards,
            plotCardLimit: activeSession.settings.plotCardLimit,
            ...memoryOptions,
        });
    }

    function cancelRequest() {
        if (!activeSession.pending) return;
        abortPendingRequest();
        say('已取消请求；讨论仍在，可重新发送。');
        updateControls();
    }

    function openRestartConfirmation() {
        if (!activeSession.chatId || confirmingRestart) return;
        setRestartConfirmation(true);
        updateControls();
        keepDiscussion.focus();
    }

    function closeRestartConfirmation() {
        if (!confirmingRestart) return;
        setRestartConfirmation(false);
        updateControls();
        restart.focus();
    }

    function restartDiscussion() {
        setRestartConfirmation(false);
        abortPendingRequest();
        activeSession.messages = [];
        activeSession.composerText = '';
        activeSession.draft = null;
        activeSession.lastContextInfo = null;
        activeSession.lastMemoryInfo = null;
        activeSession.lastHistoryWindowOmitted = false;
        composer.value = '';
        renderRequestInfo();
        renderDraft();
        renderMessages();
        say('已清空讨论，可以重新开始。');
        updateControls();
        composer.focus();
    }

    function handleResult(result) {
        if (!result || result.target !== target) return;
        const current = activeSession.pending;
        if (!current || result.chatId !== activeSession.chatId || result.chatId !== current.chatId || result.requestId !== current.requestId) return;
        const { mode, historyWindowOmitted } = current;
        activeSession.pending = null;
        if (result.error) {
            say(`请求失败：${result.error}。讨论仍在，可重试。`, true);
        } else if (mode === 'draft' && !Array.isArray(result.draft?.entries)) {
            say(`未收到有效的${config.noun}草稿；讨论仍在，可重试。`, true);
        } else if (mode === 'chat' && (typeof result.reply !== 'string' || !result.reply.trim())) {
            say('未收到讨论回复；讨论仍在，可重试。', true);
        } else {
            if (typeof result.reply === 'string' && result.reply.trim()) {
                activeSession.messages.push({ role: 'assistant', content: result.reply.trim() });
            }
            activeSession.lastContextInfo = result.contextInfo || null;
            activeSession.lastMemoryInfo = result.memoryInfo || null;
            activeSession.lastHistoryWindowOmitted = historyWindowOmitted;
            renderRequestInfo();
            if (mode === 'draft') {
                activeSession.draft = copy(result.draft);
                renderDraft();
                say(`草稿已生成，共 ${result.draft.entries.length} 条；请核对后点击“一键应用到编辑器”或“应用并立即保存”。`);
            } else {
                say(`讨论回复已收到；可以继续讨论或点击“${config.draftButton}”。`);
            }
        }
        renderMessages();
        updateControls();
    }

    function focusComposer() {
        drawer.open = true;
        composer.focus();
    }

    function dispose() {
        if (activeSession.pending) {
            abortPendingRequest();
            activeSession.statusText = '已关闭编辑器，在途请求已取消；讨论记录仍保留。';
            activeSession.statusError = false;
        }
    }

    setRestartConfirmation(false);
    applySessionSettingsToControls();
    status.textContent = activeSession.statusText || '';
    status.classList.toggle('error', Boolean(activeSession.statusError));
    renderMessages();
    renderRequestInfo();
    renderDraft();
    updateControls();

    return {
        handleResult,
        focusComposer,
        dispose,
        openDrawer: () => { drawer.open = true; },
    };
}
