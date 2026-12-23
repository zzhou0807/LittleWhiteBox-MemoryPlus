import {
    DEFAULT_PLOT_CONTEXT_LIMIT, MAX_PLOT_CONTEXT_LIMIT, MIN_PLOT_CONTEXT_LIMIT, PLOT_CONTEXT_STEP,
    PLOT_SUMMARY_RANGE, PLOT_HISTORY_RANGE, normalizePlotContextLimit, normalizePlotMemoryOptions,
} from '../data/plot-context.js';

const labels = { active: '进行中', paused: '已暂停', done: '已完成' };
const contextNumber = new Intl.NumberFormat('en-US');
const discussionMessageLimit = 100;
const contextBounds = {
    min: MIN_PLOT_CONTEXT_LIMIT, max: MAX_PLOT_CONTEXT_LIMIT, step: PLOT_CONTEXT_STEP, defaultValue: DEFAULT_PLOT_CONTEXT_LIMIT,
};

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

function fingerprint(value) {
    return JSON.stringify(value);
}

function cardId() {
    return `plot-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function createPlotRange(key, title, bounds, normalize, note) {
    const input = element('input', 'plot-context-range');
    input.id = `plot-${key}-range`;
    input.type = 'range';
    for (const attr of ['min', 'max', 'step']) input.setAttribute(attr, String(bounds[attr]));
    const description = note ? element('p', 'memory-muted', note) : null;
    if (description) description.id = `plot-${key}-help`;
    input.setAttribute('aria-describedby', description ? `plot-context-help ${description.id}` : 'plot-context-help');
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
    function reset() {
        input.value = String(bounds.defaultValue);
        update();
    }
    input.addEventListener('input', update);
    return { group, input, read, reset };
}

function createPlotSource(id, title) {
    const label = element('label', 'plot-memory-source');
    const input = element('input');
    input.id = id;
    input.type = 'checkbox';
    input.setAttribute('aria-describedby', 'plot-memory-sources-help');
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

export function mountPlotCards(root, { normalizePlotCards, formatPlotCards, postMessage, onCount = () => {}, confirmDiscard = () => true }) {
    let chatId = '';
    let floor = null;
    let available = false;
    let initialized = false;
    let saved = [];
    let base = [];
    let working = [];
    let messages = [];
    let pending = null;
    let savePending = false;
    let saveTimer = null;
    let sentSnapshot = null;
    let conflict = false;
    let editor = null;
    let sequence = 0;

    root.replaceChildren();
    const intro = element('p', 'plot-intro', '先讨论，再生成或手动创建草稿。审核加入待保存后，还需点击“保存更改”才会生效。');
    const status = element('p', 'plot-status memory-muted');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const discussion = element('section', 'plot-section');
    discussion.append(element('h3', '', '讨论剧情'), element('p', 'memory-muted', '可多轮商量，不会自动制卡或保存；切换聊天会清空讨论。'));
    const transcript = element('div', 'plot-transcript');
    transcript.setAttribute('aria-label', '讨论记录');
    const composer = element('textarea', 'plot-composer');
    composer.placeholder = '例如：我希望两人在秋天重逢，但先铺垫一次误会……';
    composer.setAttribute('aria-label', '讨论内容');
    const memorySettings = element('details', 'plot-memory-settings');
    const settingsBody = element('div', 'plot-memory-settings-body');
    const contextHelp = element('p', 'memory-muted', '仅影响下次请求。上限按字符计，非 token；附带总量越大，模型开销越高。');
    contextHelp.id = 'plot-context-help';
    const context = createPlotRange('context', '近期正文上限', contextBounds, normalizePlotContextLimit);
    const summary = createPlotRange('summary', '历史总结上限', PLOT_SUMMARY_RANGE,
        summaryLimit => normalizePlotMemoryOptions({ summaryLimit }).summaryLimit, '设为 0 不附带事件和事实。');
    const history = createPlotRange('history', '讨论记忆上限', PLOT_HISTORY_RANGE,
        historyLimit => normalizePlotMemoryOptions({ historyLimit }).historyLimit, `优先当前问题，最多最近 ${discussionMessageLimit} 条消息。`);
    const ranges = [context, summary, history];
    const rangesGroup = element('div', 'plot-memory-ranges');
    rangesGroup.append(...ranges.map(range => range.group));
    const profiles = createPlotSource('plot-include-profiles', '读取人物底稿');
    const lore = createPlotSource('plot-include-lore', '读取世界观设定');
    const sources = [profiles, lore];
    const sourcesGroup = element('div', 'plot-memory-sources');
    sourcesGroup.append(...sources.map(source => source.label));
    const sourcesHelp = element('p', 'memory-muted', '仅附带已确认的常驻内容，各自沿用注入设置的预算。');
    sourcesHelp.id = 'plot-memory-sources-help';
    settingsBody.append(contextHelp, rangesGroup, sourcesGroup, sourcesHelp);
    memorySettings.append(element('summary', '', '讨论资料设置 · 上限与来源'), settingsBody);
    resetMemorySettings();
    const contextResult = element('div', 'plot-context-result');
    contextResult.setAttribute('role', 'status');
    contextResult.hidden = true;
    const discussionActions = element('div', 'plot-actions');
    const send = button('发送讨论', () => request('chat'), 'btn btn-sm btn-p');
    const draft = button('根据讨论生成草稿', () => request('draft'));
    const cancel = button('取消请求', cancelRequest);
    const restart = button('重新讨论', openRestartConfirmation);
    const restartConfirmation = element('div', 'plot-restart-confirmation');
    restartConfirmation.id = 'plot-restart-confirmation';
    restartConfirmation.setAttribute('role', 'group');
    restartConfirmation.setAttribute('aria-label', '重新讨论确认');
    restartConfirmation.setAttribute('aria-describedby', 'plot-restart-note');
    restart.setAttribute('aria-controls', restartConfirmation.id);
    setRestartConfirmation(false);
    const restartNote = element('p', 'memory-muted', '清空讨论记录、未发送内容和上次请求信息，并取消在途请求。保留全部上限、来源开关、草稿和编辑，不影响已保存卡片、聊天或总结。');
    restartNote.id = 'plot-restart-note';
    const keepDiscussion = button('取消清空', closeRestartConfirmation);
    const restartActions = element('div', 'plot-actions');
    restartActions.append(keepDiscussion, button('确认清空讨论', restartDiscussion, 'btn btn-sm btn-del'));
    restartConfirmation.append(restartNote, restartActions);
    discussionActions.append(send, draft, cancel, restart);
    discussion.append(transcript, composer, discussionActions, restartConfirmation, memorySettings, contextResult);

    const editorArea = element('section', 'plot-section plot-editor');
    const listSection = element('section', 'plot-section');
    const listHead = element('div', 'plot-section-head');
    listHead.append(element('h3', '', '时间卡列表'));
    const create = button('＋ 手动建卡', () => openEditor(null));
    listHead.append(create);
    const listHelp = element('p', 'memory-muted', '列表中的编辑、暂停、完成和删除先暂存；只有保存更改后才影响注入。');
    const list = element('div', 'plot-list');
    const saveActions = element('div', 'plot-actions');
    const save = button('保存更改', saveChanges, 'btn btn-sm btn-p');
    const discard = button('放弃未保存更改', discardChanges);
    saveActions.append(save, discard);
    listSection.append(listHead, listHelp, list, saveActions);

    const previewSection = element('section', 'plot-section');
    previewSection.append(element('h3', '', '本轮注入预览'), element('p', 'memory-muted', '仅根据已保存时间卡和当前楼层预览，不包含未保存编辑，也不是完整提示词。无目标楼层时由模型依据故事时间判断。'));
    const previewButton = button('预览本轮注入', renderPreview);
    const preview = element('pre', 'memory-injection-preview plot-preview');
    previewSection.append(previewButton, preview);
    root.append(intro, status, discussion, editorArea, listSection, previewSection);

    function say(text, error = false) {
        status.textContent = text;
        status.classList.toggle('error', error);
    }

    function dirty() {
        return fingerprint(working) !== fingerprint(base);
    }

    function clearSaveTimer() {
        if (saveTimer != null) clearTimeout(saveTimer);
        saveTimer = null;
    }

    function updateControls() {
        const ready = Boolean(chatId && available);
        const confirmingRestart = !restartConfirmation.hidden;
        send.disabled = !ready || Boolean(pending) || confirmingRestart;
        draft.disabled = send.disabled || Boolean(editor) || savePending;
        cancel.hidden = !pending;
        restart.disabled = !ready || confirmingRestart;
        composer.disabled = !ready;
        for (const control of [...ranges, ...sources]) control.input.disabled = !ready || Boolean(pending);
        create.disabled = !ready || savePending || Boolean(editor) || pending?.mode === 'draft';
        save.disabled = !ready || savePending || conflict || Boolean(editor) || pending?.mode === 'draft' || !dirty();
        discard.disabled = savePending || (!dirty() && !editor && !conflict);
        previewButton.disabled = !ready;
        const active = saved.filter(card => card.status === 'active').length;
        onCount(ready ? `已保存 ${saved.length} 张 · 进行中 ${active} 张${dirty() || editor ? ' · 有未保存更改' : ''}` : '等待当前聊天的时间卡数据');
    }

    function renderMessages() {
        transcript.replaceChildren();
        if (!messages.length) transcript.append(element('p', 'memory-muted', '还没有讨论，可先描述想要发生的情节。'));
        for (const message of messages) {
            const item = element('div', `plot-message plot-message-${message.role}`);
            item.append(element('strong', '', message.role === 'user' ? '你' : '助手'), element('p', '', message.content));
            transcript.append(item);
        }
        transcript.scrollTop = transcript.scrollHeight;
    }

    function resetMemorySettings() {
        for (const range of ranges) range.reset();
        for (const source of sources) source.input.checked = false;
    }

    function renderRequestInfo(contextInfo, memoryInfo, historyWindowOmitted) {
        contextResult.replaceChildren();
        renderContextInfo(contextInfo);
        renderMemoryInfo(memoryInfo, historyWindowOmitted);
        contextResult.hidden = !contextResult.firstChild;
    }

    function renderMemoryInfo(info, historyWindowOmitted) {
        const statsInfo = isStatsObject(info) ? info : {};
        const summaryStats = isStatsObject(statsInfo.summary) && statsInfo.summary.limit === 0
            ? ['未附带']
            : memoryBudgetStats(statsInfo.summary, PLOT_SUMMARY_RANGE, [['events', '事件'], ['facts', '事实']]);
        const sources = [
            ['历史总结', summaryStats],
            ['讨论记忆', memoryBudgetStats(statsInfo.history, PLOT_HISTORY_RANGE, [['count', '消息']], historyWindowOmitted)],
            ['人物底稿', memorySourceStats(statsInfo.profiles)],
            ['世界观设定', memorySourceStats(statsInfo.lore)],
        ].filter(([, stats]) => stats.length);
        if (!sources.length) return;
        const lines = element('div', 'plot-memory-readout');
        for (const [label, stats] of sources) lines.append(element('p', '', `${label}：${stats.join(' · ')}`));
        contextResult.append(element('strong', '', '上次请求附带记忆'), lines);
    }

    function renderContextInfo(info) {
        if (!isStatsObject(info)) return;

        const stats = [];
        if (info.floorCount === 0) stats.push('未附带正文楼层');
        else {
            if (isContextCount(info.firstFloor) && isContextCount(info.lastFloor) && info.firstFloor <= info.lastFloor) {
                stats.push(info.firstFloor === info.lastFloor ? `#${info.firstFloor}` : `#${info.firstFloor} 至 #${info.lastFloor}`);
            }
            if (isContextCount(info.floorCount)) stats.push(`共 ${contextNumber.format(info.floorCount)} 楼`);
            if (isContextCount(info.unsummarizedCount) && info.unsummarizedCount > 0) {
                stats.push(`含 ${contextNumber.format(info.unsummarizedCount)} 楼未总结正文`);
            }
        }
        if (isContextCount(info.chars)) stats.push(`${contextNumber.format(info.chars)} 字符`);

        const omissions = [];
        const partialFloors = Array.isArray(info.partialFloors) ? [...new Set(info.partialFloors.filter(isContextCount))] : [];
        if (partialFloors.length) omissions.push(`${partialFloors.map(partialFloor => `#${partialFloor}`).join('、')} 有部分省略，已保留结尾`);
        if (isContextCount(info.omittedUnsummarized) && info.omittedUnsummarized > 0) {
            omissions.push(`另有 ${contextNumber.format(info.omittedUnsummarized)} 楼未总结正文整楼省略`);
        }
        if (!stats.length && !omissions.length) return;
        if (isContextCount(info.limit) && normalizePlotContextLimit(info.limit) === info.limit) {
            stats.push(`上限 ${contextNumber.format(info.limit)} 字符`);
        }
        contextResult.append(element('strong', '', '上次请求附带正文'));
        if (stats.length) contextResult.append(element('p', '', stats.join(' · ')));
        if (omissions.length) {
            const guidance = info.limit === MAX_PLOT_CONTEXT_LIMIT
                ? '已达可选上限，需要时可在讨论中简要补充遗漏情节。'
                : '需要更多正文时，可在模型窗口允许时调高滑块。';
            contextResult.append(element('p', '', `${omissions.join('；')}。${guidance}`));
        }
    }

    function renderList() {
        list.replaceChildren();
        if (!working.length) list.append(element('p', 'memory-muted', '暂无时间卡。可先讨论生成草稿，或手动建卡。'));
        for (const card of working) {
            const item = element('article', 'plot-list-card');
            const head = element('div', 'plot-card-head');
            head.append(element('strong', '', card.title || '未命名时间卡'), element('span', 'memory-badge', labels[card.status] || labels.active));
            const when = card.targetTime || '故事时间待判断';
            const floorText = card.targetFloor == null ? '不指定楼层' : `目标 #${card.targetFloor} · 提前 ${card.leadFloors} 楼铺垫`;
            item.append(head, element('p', 'plot-card-when', `${when} · ${floorText}`));
            if (card.goal) item.append(element('p', 'plot-card-goal', card.goal));
            const actions = element('div', 'plot-actions');
            const edit = button('编辑', () => openEditor(card));
            const toggle = button(card.status === 'active' ? '暂停' : '恢复', () => changeStatus(card.id, card.status === 'active' ? 'paused' : 'active'));
            const done = card.status === 'done' ? null : button('标记完成', () => changeStatus(card.id, 'done'));
            const remove = button('删除', () => removeCard(card.id), 'btn btn-sm btn-del');
            for (const action of [edit, toggle, done, remove].filter(Boolean)) {
                action.disabled = Boolean(editor) || savePending || pending?.mode === 'draft';
                actions.append(action);
            }
            item.append(actions);
            list.append(item);
        }
        updateControls();
    }

    function request(mode) {
        if (!chatId || !available || pending || !restartConfirmation.hidden || (mode === 'draft' && (editor || savePending))) return;
        const text = composer.value.trim();
        if (text) {
            messages.push({ role: 'user', content: text });
            composer.value = '';
        } else if (mode === 'chat' && messages.at(-1)?.role !== 'user') {
            say('请输入讨论内容。', true);
            return;
        }
        if (!messages.some(message => message.role === 'user')) {
            say('请先描述希望讨论的剧情，再生成草稿。', true);
            return;
        }
        const requestId = `plot-${Date.now()}-${++sequence}`;
        const contextLimit = context.read();
        const memoryOptions = normalizePlotMemoryOptions({
            summaryLimit: Number(summary.input.value),
            historyLimit: Number(history.input.value),
            includeProfiles: profiles.input.checked,
            includeLore: lore.input.checked,
        });
        pending = { chatId, requestId, mode, historyWindowOmitted: messages.length > discussionMessageLimit };
        renderRequestInfo();
        renderMessages();
        renderList();
        say(mode === 'draft' ? '正在生成草稿，可以取消；结果不会自动保存。' : '正在等待讨论回复，可以取消。');
        postMessage('PLOT_DISCUSS', { chatId, requestId, messages: copy(messages.slice(-discussionMessageLimit)), mode, contextLimit, ...memoryOptions });
    }

    function abortPendingRequest() {
        if (!pending) return false;
        const canceled = pending;
        pending = null;
        postMessage('PLOT_CANCEL', { chatId: canceled.chatId, requestId: canceled.requestId });
        return true;
    }

    function cancelRequest() {
        if (!abortPendingRequest()) return;
        say('已取消请求；迟到的回复会被忽略。');
        renderList();
    }

    function setRestartConfirmation(open) {
        restartConfirmation.hidden = !open;
        restart.setAttribute('aria-expanded', String(open));
    }

    function openRestartConfirmation() {
        if (!chatId || !available || !restartConfirmation.hidden) return;
        setRestartConfirmation(true);
        updateControls();
        keepDiscussion.focus();
    }

    function closeRestartConfirmation() {
        setRestartConfirmation(false);
        updateControls();
        restart.focus();
    }

    function restartDiscussion() {
        if (restartConfirmation.hidden || !chatId || !available) return;
        setRestartConfirmation(false);
        abortPendingRequest();
        messages = [];
        composer.value = '';
        renderRequestInfo();
        say('已清空讨论，可以重新开始。');
        renderMessages();
        renderList();
        composer.focus();
    }

    function handleResult(result) {
        if (!pending || result?.chatId !== chatId || result.chatId !== pending.chatId || result.requestId !== pending.requestId) return;
        const { mode, historyWindowOmitted } = pending;
        pending = null;
        if (result.error) {
            say(`请求失败：${result.error}。讨论仍在，可重试。`, true);
        } else if (mode === 'draft' && (!result.card || typeof result.card !== 'object' || Array.isArray(result.card))) {
            say('未收到有效的时间卡草稿；讨论仍在，可重试。', true);
        } else if (mode === 'chat' && (typeof result.reply !== 'string' || !result.reply.trim())) {
            say('未收到讨论回复；讨论仍在，可重试。', true);
        } else {
            if (typeof result.reply === 'string' && result.reply.trim()) messages.push({ role: 'assistant', content: result.reply });
            renderRequestInfo(result.contextInfo, result.memoryInfo, historyWindowOmitted);
            if (mode === 'draft') {
                if (editor) say('已有未完成的编辑，未覆盖草稿。请先处理当前编辑。', true);
                else {
                    openEditor({ ...result.card, id: cardId(), status: 'active' }, true);
                    say('草稿已生成，请检查并编辑；核准后还需保存更改。');
                }
            } else say('讨论回复已收到；可以继续讨论或生成草稿。');
        }
        renderMessages();
        renderList();
    }

    function openEditor(raw, isDraft = false) {
        if (!chatId || !available || editor || savePending || pending?.mode === 'draft') return;
        const source = raw || { id: cardId(), status: 'active', leadFloors: 10 };
        const isNew = isDraft || !raw;
        editor = { id: source.id, isNew };
        editorArea.replaceChildren();
        editorArea.hidden = false;
        editorArea.append(element('h3', '', isDraft ? '审核生成的草稿' : isNew ? '手动建卡' : '编辑时间卡'));
        editorArea.append(element('p', 'memory-muted', '故事时间是自由文本；目标楼层可留空。楼层从 #0 开始，远期仅铺垫，不强推、不跳时。'));
        const form = element('div', 'plot-form');
        const fields = {};
        function field(key, title, value, multiline = false, placeholder = '') {
            const label = element('label', 'plot-field');
            label.append(element('span', '', title));
            const input = element(multiline ? 'textarea' : 'input');
            if (!multiline) input.type = 'text';
            input.value = value == null ? '' : String(value);
            input.placeholder = placeholder;
            input.setAttribute('aria-label', title);
            label.append(input);
            form.append(label);
            fields[key] = input;
        }
        field('title', '标题（必填）', source.title);
        field('targetTime', '故事内大致时点', source.targetTime, false, '例如：入秋之后、旅途的第三天');
        field('goal', '希望发生的情节', source.goal, true);
        field('conditions', '前置条件（每行一条）', Array.isArray(source.conditions) ? source.conditions.join('\n') : '', true);
        field('foreshadow', '伏笔或铺垫（每行一条）', Array.isArray(source.foreshadow) ? source.foreshadow.join('\n') : '', true);
        field('avoid', '避免事项（每行一条）', Array.isArray(source.avoid) ? source.avoid.join('\n') : '', true);
        field('targetFloor', '目标楼层（可选，#0 起）', source.targetFloor, false, '留空则按故事时间判断');
        field('leadFloors', '提前铺垫楼层数', source.leadFloors ?? 10);
        fields.targetFloor.inputMode = 'numeric';
        fields.leadFloors.inputMode = 'numeric';
        const error = element('p', 'plot-form-error');
        error.setAttribute('role', 'alert');
        const actions = element('div', 'plot-actions');
        actions.append(button(isNew ? '核准并加入待保存' : '保存编辑到待保存', () => {
            const title = fields.title.value.trim();
            const target = fields.targetFloor.value.trim();
            const lead = fields.leadFloors.value.trim();
            if (!title) { error.textContent = '请填写标题。'; return; }
            if (target && (!/^\d+$/.test(target) || !Number.isSafeInteger(Number(target)))) { error.textContent = '目标楼层须为非负整数或留空。'; return; }
            if (!/^\d+$/.test(lead) || !Number.isSafeInteger(Number(lead))) { error.textContent = '提前铺垫楼层数须为非负整数。'; return; }
            const lines = key => fields[key].value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
            const card = {
                id: editor.id, title, targetTime: fields.targetTime.value.trim(), goal: fields.goal.value.trim(),
                conditions: lines('conditions'), foreshadow: lines('foreshadow'), avoid: lines('avoid'),
                targetFloor: target ? Number(target) : null, leadFloors: Number(lead), status: isNew ? 'active' : source.status,
            };
            const normalized = normalizePlotCards([card]);
            if (!normalized.length) { error.textContent = '时间卡格式无效，请检查内容。'; return; }
            if (isNew) working = [...working, normalized[0]];
            else working = working.map(item => item.id === card.id ? normalized[0] : item);
            editor = null;
            editorArea.replaceChildren();
            editorArea.hidden = true;
            preview.textContent = '';
            say('已加入待保存更改；点击“保存更改”后才会生效。');
            renderList();
        }, 'btn btn-sm btn-p'), button('放弃此编辑', () => {
            editor = null;
            editorArea.replaceChildren();
            editorArea.hidden = true;
            say('已放弃此编辑。');
            renderList();
        }));
        editorArea.append(form, error, actions);
        renderList();
        if (restartConfirmation.hidden) fields.title.focus();
    }

    function changeStatus(id, next) {
        if (editor || savePending) return;
        working = working.map(card => card.id === id ? { ...card, status: next } : card);
        say('状态已暂存；保存更改后才会生效。');
        renderList();
    }

    function removeCard(id) {
        if (editor || savePending) return;
        working = working.filter(card => card.id !== id);
        say('删除已暂存；保存前可放弃未保存更改。');
        renderList();
    }

    function discardChanges() {
        if (savePending || (!dirty() && !editor && !conflict)) return;
        if (!confirmDiscard('确定放弃当前未保存的时间卡编辑，载入最新已保存数据吗？')) return;
        working = copy(saved);
        base = copy(saved);
        editor = null;
        conflict = false;
        sentSnapshot = null;
        editorArea.replaceChildren();
        editorArea.hidden = true;
        say('已放弃未保存更改。');
        renderList();
    }

    function saveChanges() {
        if (!chatId || !available || savePending || conflict || editor || pending?.mode === 'draft' || !dirty()) return;
        const snapshot = copy(working);
        sentSnapshot = snapshot;
        savePending = true;
        say('正在保存，等待宿主确认……');
        renderList();
        saveTimer = setTimeout(() => {
            savePending = false;
            saveTimer = null;
            say('尚未收到保存确认；更改仍保留，可重试或等待宿主刷新。', true);
            renderList();
        }, 15000);
        postMessage('UPDATE_SECTION', { section: 'plotCards', data: snapshot, chatId });
    }

    function renderPreview() {
        if (!chatId || !available) return;
        if (!Number.isInteger(floor) || floor < 0) {
            preview.textContent = '当前聊天楼层不可用，无法准确预览。请等待聊天数据刷新。';
            return;
        }
        try {
            const result = formatPlotCards(saved, { floor, chat: { length: floor + 1 }, maxChars: 1800 });
            preview.textContent = `当前楼层 #${floor} · 仅已保存卡片 · 省略 ${result.omitted ?? 0} 项\n\n${result.text || '本轮没有可注入的时间卡。'}`;
        } catch (error) {
            preview.textContent = `预览失败：${error?.message || error}`;
        }
    }

    function setTimeline(nextChatId, cards, nextFloor) {
        const nextId = typeof nextChatId === 'string' ? nextChatId : '';
        if (nextId !== chatId) {
            abortPendingRequest();
            setRestartConfirmation(false);
            clearSaveTimer();
            chatId = nextId;
            saved = [];
            base = [];
            working = [];
            messages = [];
            resetMemorySettings();
            renderRequestInfo();
            savePending = false;
            sentSnapshot = null;
            conflict = false;
            initialized = false;
            editor = null;
            composer.value = '';
            editorArea.replaceChildren();
            editorArea.hidden = true;
            preview.textContent = '';
            say(nextId ? '已切换聊天；讨论和未保存编辑已清空。' : '请先打开一个聊天。');
            renderMessages();
        }
        floor = Number.isInteger(nextFloor) ? nextFloor : null;
        available = Boolean(chatId && Array.isArray(cards));
        preview.textContent = '';
        if (available) {
            const incoming = normalizePlotCards(cards);
            const incomingKey = fingerprint(incoming);
            if (!initialized) {
                saved = copy(incoming);
                base = copy(incoming);
                working = copy(incoming);
                initialized = true;
            } else if (sentSnapshot && incomingKey === fingerprint(sentSnapshot) && fingerprint(working) === fingerprint(sentSnapshot) && !editor) {
                clearSaveTimer();
                savePending = false;
                sentSnapshot = null;
                saved = copy(incoming);
                base = copy(incoming);
                working = copy(incoming);
                conflict = false;
                say('宿主已确认更新，时间卡现已生效；持久化由宿主处理。');
            } else if (dirty() || editor || savePending) {
                saved = copy(incoming);
                conflict = incomingKey !== fingerprint(base);
                if (conflict) {
                    clearSaveTimer();
                    savePending = false;
                    sentSnapshot = null;
                    say('已保存的时间卡在别处发生变化；未保存编辑仍保留。请复制需要的内容，再放弃未保存更改并重新编辑。', true);
                }
            } else {
                saved = copy(incoming);
                base = copy(incoming);
                working = copy(incoming);
                conflict = false;
            }
        } else if (chatId) say('宿主尚未提供时间卡数据，暂不可保存或预览。', true);
        renderList();
    }

    editorArea.hidden = true;
    renderMessages();
    renderList();
    return { setTimeline, handleResult, reset: () => setTimeline('', [], null) };
}
