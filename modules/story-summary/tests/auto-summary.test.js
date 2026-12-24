import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import { parse } from 'acorn';
import { createAutoSummary } from '../generate/auto-summary.js';
import { getSummarySourceEnd, registerSummarySourceBoundary } from '../generate/source-boundary.js';

const names = new Set([
    'TaskGuard', 'guard', 'autoSummary', 'autoSummaryConfigLoads', 'storySummaryConfigLoad', 'storySummaryTeardown',
    'registerEvents', 'activateStorySummary', 'unregisterEvents', 'runStorySummaryTeardown', 'registerAfterAiGateHandler',
    'isChatStale', 'scheduleWithChatGuard', 'runSummaryEventEffect', 'notifyStorySummaryAfterAi', 'scheduleMessageRendered',
    'handleMessageSent', 'handleMessageReceived', 'handleFrameMessage', 'handleVisibilityChangeForBackground',
    'getBackgroundQuietWaitMs', 'isHostGenerating', 'isSummaryGenerating', 'beginSummaryExecution', 'finishSummaryExecution',
    'cancelActiveSummaryExecution', 'isSummaryExecutionActive', 'notifySummaryState', 'maybeAutoRunSummary', 'autoRunSummary',
    'isTemporaryAutoSummaryFailure', 'handleManualGenerate', 'buildIncrementalSlice', 'waitForAbortableDelay',
    'sendFrameBaseData',
]);

async function selectProductionCode(file) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    return parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
        .map(node => node.type === 'ExportNamedDeclaration' ? node.declaration : node)
        .filter(node => names.has(node?.id?.name ?? node?.declarations?.[0]?.id?.name))
        .map(node => source.slice(node.start, node.end));
}

const production = (await Promise.all([
    selectProductionCode('../story-summary.js'), selectProductionCode('../generate/generator.js'),
    selectProductionCode('../../../shared/common/abort-utils.js'),
])).flat();
assert.equal(production.length, names.size);

function makeClock() {
    let now = 0;
    let sequence = 0;
    const tasks = new Map();
    return {
        Date: { now: () => now },
        setTimeout(callback, delay) {
            tasks.set(++sequence, { at: now + delay, callback });
            return sequence;
        },
        clearTimeout: (id) => tasks.delete(id),
        count: () => tasks.size,
        async advance(ms) {
            const until = now + ms;
            await setImmediate();
            for (let iterations = 0; iterations < 2000; iterations++) {
                const next = [...tasks].sort((left, right) => left[1].at - right[1].at)[0];
                if (!next || next[1].at > until) {
                    now = until;
                    await setImmediate();
                    return;
                }
                const [id, task] = next;
                tasks.delete(id);
                now = task.at;
                task.callback();
                await setImmediate();
            }
            assert.fail('timer queue did not settle');
        },
    };
}

const noop = () => {};
const brokenDom = () => { throw new Error('synthetic DOM failure'); };
const user = (mes = 'user fixture') => ({ is_user: true, mes });
const ai = (mes = 'assistant fixture') => ({ is_user: false, mes, gen_started: 1, gen_finished: 2 });

function fixture({ timing = 'before_user', autoEnabled = true, delay = 0, interval = 1, load = async () => {} } = {}) {
    const clock = makeClock();
    const host = { chatId: 'A', chat: [ai('greeting')], chatMetadata: {}, generating: false, isGenerating: () => host.generating };
    const settings = { storySummary: { enabled: true } };
    const config = { api: {}, gen: {}, trigger: { enabled: autoEnabled, timing, interval, delayFloors: delay } };
    const store = { lastSummarizedMesId: -1, updatedAt: 0 };
    const calls = [];
    const posts = [];
    const logs = [];
    const listeners = new Map();
    const eventTypes = new Proxy({}, { get: (_, key) => key });
    const page = { body: { dataset: {} }, hidden: false, getElementById: noop, addEventListener: noop, removeEventListener: noop };
    let model = () => ({ success: true, committed: true });
    let gateHandler;
    const runtime = vm.createContext({
        ...clock, AbortController, filterText: (text) => text, getSummarySourceEnd,
        createAutoSummary: (options) => createAutoSummary({ ...options, clock }),
        getContext: () => host, getSettings: () => settings, getSummaryPanelConfig: () => structuredClone(config),
        getSummaryStore: () => store, getVectorConfig: () => ({ enabled: false }), loadConfigFromServer: load,
        isStorySummaryEnabledForCurrentChat: () => settings.storySummary.enabled && host.chatEnabled !== false,
        isStorySummaryConsumableForCurrentChat: () => settings.storySummary.enabled && host.chatEnabled !== false && !store.summaryInvalid,
        lastForegroundAt: 0, BACKGROUND_VISIBLE_GRACE_MS: 6000, events: null, activeChatId: null, afterAiGateDispose: null,
        activeSummaryExecution: null, MODULE_ID: 'fixture', event_types: eventTypes,
        xbLog: { warn: (_, reason) => logs.push(reason), info: (_, reason) => logs.push(reason) },
        postToFrame: (message) => posts.push(message), isTrustedMessage: () => true,
        document: page, window: { addEventListener: noop, removeEventListener: noop },
        createModuleEvents: () => ({ on: (name, callback) => listeners.set(name, callback), cleanup: () => listeners.clear() }),
        CacheRegistry: { register: noop, unregister: noop }, initAfterAiGate: noop,
        registerAfterAiHandler: (_, callback) => { gateHandler = callback; return () => { gateHandler = null; }; },
        notifyAfterAiHint: noop, initButtonsForAll: brokenDom, initButtonForLatestMessage: brokenDom, handleMessageRendered: brokenDom,
        handleGenerationAfterCommands: noop, handleViewportChangeForBackground: noop,
        handleChatChanged: noop, handleMessageDeleted: noop, handleMessageSwiped: noop, handleMessageUpdated: noop, handleChatDeleted: noop,
        runStorySummaryRecallInterceptor: noop, registerGenerateInterceptor: noop, unregisterGenerateInterceptor: noop,
        GENERATE_INTERCEPTOR_ORDER: { STORY_SUMMARY: 1 }, plotDiscussion: { cancel: noop }, memoryDiscussion: { cancel: noop },
        cancelActiveRecall: noop, cancelRecallAndClearPrompt: noop, cancelEmbeddingWriteTasks: noop, cancelHideApplyTimer: noop,
        clearExtensionPrompt: noop, applyHideStateDebounced: noop, refreshEntityLexiconAndWarmup: noop,
        scheduleVectorIntegrityCheck: noop, resumeVectorWriteCoordinator: noop, clearWarningCooldowns: noop,
        clearDeferredBackgroundTasks: noop, hideOverlay: noop, invalidateLexicalIndex: noop, notifyStorySummaryChatState: noop,
        shutdownVectorWriteCoordinator: noop, shutdownRecallRuntime: noop, logRecallRuntimeCheckpoint: noop,
        messageButtonOwnership: { runOwnedCleanup: noop }, executeSlashCommand: noop,
        getHideUiSettings: () => ({}), getHideBoundaryFloor: () => host.boundary, calcHideRange: noop,
        getRollbackOnceTargetEndMesId: noop,
        throwIfSignalAborted: (signal) => signal?.throwIfAborted(), abortErrorFromSignal: () => new DOMException('Stopped', 'AbortError'),
        runSummaryGeneration: async (target, runConfig, callbacks, { signal, targetChatId }) => {
            calls.push({ target, targetChatId, from: clock.Date.now(), signal });
            const result = await model(target, runConfig, callbacks, signal);
            if (result.committed && !signal.aborted) store.lastSummarizedMesId = target;
            return result;
        },
    });
    vm.runInContext(production.join('\n'), runtime);
    const emit = async (event, ...args) => listeners.get(event)?.(...args);
    const push = (message) => host.chat.push(message) - 1;
    return {
        clock, host, settings, config, store, calls, posts, logs, listeners, runtime, page, emit, push,
        model: (callback) => { model = callback; },
        sent: async (message = user()) => emit('MESSAGE_SENT', push(message)),
        start: async (type, params, dryRun) => emit('GENERATION_AFTER_COMMANDS', type, params, dryRun),
        replySignals: async (floor, type) => {
            await emit('MESSAGE_RECEIVED', floor, type);
            await emit('CHARACTER_MESSAGE_RENDERED', floor, type);
        },
        switchTo: async (chatId) => {
            Object.assign(host, { chatId, chat: [ai('greeting')], chatMetadata: {} });
            await emit('CHAT_CHANGED');
        },
        gate: (floor) => gateHandler?.({ chatId: host.chatId, messageId: floor }),
        ready: async () => { await runtime.registerEvents(); await clock.advance(6000); },
    };
}

test('before_user accepts only an actual sent user floor, dedupes it and never reads a later stream', async () => {
    const work = fixture();
    await work.ready();
    await work.emit('MESSAGE_SENT');
    await work.emit('MESSAGE_SENT', 0);
    await work.sent({ ...user(), is_system: true });
    const floor = work.push(user());
    await work.emit('USER_MESSAGE_RENDERED', floor);
    await work.clock.advance(4000);
    assert.equal(work.calls.length, 0);
    await work.emit('MESSAGE_SENT', floor);
    work.push(ai('...'));
    await work.clock.advance(2200);
    await work.emit('MESSAGE_SENT', floor);
    work.host.chat.at(-1).mes = 'still streaming';
    await work.clock.advance(800);
    assert.deepEqual(work.calls.map(call => call.target), [floor]);
    await work.emit('MESSAGE_SENT', floor);
    await work.clock.advance(15000);
    assert.equal(work.calls.length, 1);
    assert.equal(work.clock.count(), 0);
    assert.ok(work.logs.includes('story-summary: init-buttons-failed'));
});

test('delay and original source boundary apply once; invalid history is never summarized', async () => {
    const work = fixture({ delay: 2, interval: 2 });
    await work.ready();
    const dispose = registerSummarySourceBoundary(chat => Math.min(3, chat.length - 1));
    try {
        await work.sent();
        await work.clock.advance(3000);
        assert.equal(work.calls.length, 0);
        work.host.chat.push(ai(), ai());
        await work.sent();
        work.push(ai('...'));
        await work.clock.advance(3000);
        assert.deepEqual(work.calls.map(call => call.target), [2]);
        work.store.summaryInvalid = true;
        await work.sent();
        await work.clock.advance(3000);
        assert.equal(work.calls.length, 1);
        assert.ok(work.logs.includes('auto-summary: summary-not-consumable'));
    } finally {
        dispose();
    }
});

test('after_ai accepts ENDED before receive/render and does not depend on the shared gate', async () => {
    const work = fixture({ timing: 'after_ai' });
    await work.ready();
    await work.start('');
    const floor = work.push(ai('partial'));
    const stream = { messageId: floor, isFinished: false, abortController: new AbortController() };
    work.host.streamingProcessor = stream;
    work.host.generating = true;
    await work.emit('GENERATION_ENDED', floor + 1);
    await work.clock.advance(4000);
    assert.equal(work.calls.length, 0);
    work.host.chat[floor].mes = 'complete';
    stream.isFinished = true;
    await work.replySignals(floor, '');
    await work.clock.advance(2800);
    await work.gate(floor);
    await work.emit('GENERATION_ENDED', floor + 1);
    await work.clock.advance(1000);
    assert.deepEqual(work.calls.map(call => call.target), [floor]);
    await work.clock.advance(15000);
    assert.equal(work.clock.count(), 0);
});

test('the paired-message fallback survives quiet/dry-run, but requires an idle host and real generation', async () => {
    const work = fixture({ timing: 'after_ai' });
    await work.ready();
    await work.replySignals(0, 'first_message');
    await work.start('quiet');
    await work.emit('GENERATION_ENDED', 1);
    await work.start('normal', {}, true);
    await work.replySignals(0, 'normal');
    await work.clock.advance(6000);
    assert.equal(work.calls.length, 0);

    await work.start();
    work.host.generating = true;
    const floor = work.push(ai());
    await work.emit('MESSAGE_RECEIVED', floor, 'normal');
    await work.start('quiet');
    await work.start('normal', {}, true);
    await work.emit('CHARACTER_MESSAGE_RENDERED', floor, 'normal');
    await work.clock.advance(7000);
    assert.equal(work.calls.length, 0);
    work.host.generating = false;
    await work.clock.advance(3300);
    assert.deepEqual(work.calls.map(call => call.target), [floor]);
});

test('STOPPED, aborted stream, empty/system/user reply and unchanged tail do not start a paid request', async () => {
    const work = fixture({ timing: 'after_ai' });
    await work.ready();
    await work.start('normal');
    await work.emit('GENERATION_ENDED', 1);
    await work.clock.advance(4000);
    for (const message of [ai('...'), ai('  '), { ...ai(), is_system: true }, user()]) {
        await work.start('normal');
        const floor = work.push(message);
        await work.replySignals(floor, 'normal');
        await work.emit('GENERATION_ENDED', floor + 1);
        await work.clock.advance(4000);
    }
    await work.start('normal');
    const floor = work.push(ai('partial'));
    await work.emit('GENERATION_ENDED', floor + 1);
    await work.emit('GENERATION_STOPPED');
    await work.replySignals(floor, 'normal');
    await work.clock.advance(4000);
    await work.start('normal');
    const errorFloor = work.push(ai('failed stream'));
    const processor = { messageId: errorFloor, isFinished: true, abortController: new AbortController() };
    processor.abortController.abort();
    work.host.streamingProcessor = processor;
    await work.emit('GENERATION_ENDED', errorFloor + 1);
    await work.replySignals(errorFloor, 'normal');
    work.host.streamingProcessor = null;
    await work.clock.advance(4000);
    assert.equal(work.calls.length, 0);
    assert.equal(work.clock.count(), 0);
});

test('continuous sends do not slide the timer; only genuinely new sends recheck after a busy run', async () => {
    const work = fixture();
    await work.ready();
    const slow = deferred();
    work.model(() => slow.promise);
    await work.sent();
    await work.clock.advance(1000);
    await work.sent();
    await work.clock.advance(1000);
    await work.sent();
    await work.clock.advance(1000);
    assert.deepEqual(work.calls.map(call => call.target), [3]);
    await work.sent();
    await work.clock.advance(1000);
    await work.sent();
    await work.clock.advance(8000);
    assert.equal(work.calls.length, 1);
    slow.resolve({ success: true, committed: true });
    await work.clock.advance(1);
    assert.deepEqual(work.calls.map(call => call.target), [3, 5]);
    await work.clock.advance(15000);
    assert.equal(work.calls.length, 2);
    assert.equal(work.clock.count(), 0);
});

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test('registers before async config, waits for foreground, and drops pending work on switch or disable', async () => {
    const loading = deferred();
    const work = fixture({ autoEnabled: false, load: () => loading.promise });
    const activation = work.runtime.activateStorySummary();
    await work.clock.advance(6000);
    assert.ok(work.listeners.has('MESSAGE_SENT'));
    await work.sent();
    await work.switchTo('B');
    await work.sent();
    work.page.hidden = true;
    work.config.trigger.enabled = true;
    loading.resolve();
    await activation;
    await work.clock.advance(20000);
    assert.equal(work.calls.length, 0);
    assert.equal(work.clock.count(), 0);
    work.page.hidden = false;
    work.runtime.handleVisibilityChangeForBackground();
    await work.clock.advance(5999);
    assert.equal(work.calls.length, 0);
    await work.clock.advance(1);
    assert.deepEqual(work.calls.map(call => call.targetChatId), ['B']);

    await work.sent();
    await work.switchTo('A');
    await work.switchTo('B');
    await work.clock.advance(4000);
    assert.equal(work.calls.length, 1);
    await work.sent();
    work.config.trigger.enabled = false;
    vm.runInContext('autoSummary.resume()', work.runtime);
    work.config.trigger.enabled = true;
    await work.clock.advance(4000);
    assert.equal(work.calls.length, 1);
    await work.sent();
    work.settings.storySummary.enabled = false;
    await work.runtime.unregisterEvents();
    await work.clock.advance(15000);
    assert.equal(work.calls.length, 1);
    assert.equal(work.listeners.size, 0);
    assert.equal(work.clock.count(), 0);
});

test('retry is bounded by one trigger and stops for save, stale, config change or manual cancel', async () => {
    const cases = [
        { label: 'network', result: { success: false, error: new TypeError('Failed to fetch') }, count: 3 },
        { label: 'empty', result: { success: false, error: 'empty' }, count: 3 },
        { label: 'parse', result: { success: false, error: 'parse' }, count: 3 },
        { label: 'save', result: { success: false, failedToSave: true, error: new TypeError('Failed to fetch') }, count: 1 },
        { label: 'stale', result: { success: false, stale: true }, count: 1 },
        { label: 'configuration', result: { success: false, error: 'parse' }, change: work => { work.config.trigger.timing = 'after_ai'; }, count: 1 },
        { label: 'cancel', result: { success: false, error: 'parse' }, change: work => work.runtime.handleFrameMessage({ data: { type: 'REQUEST_CANCEL' } }), count: 1 },
    ];
    for (const { label, result, change, count } of cases) {
        const work = fixture();
        await work.ready();
        work.model(() => result);
        await work.sent();
        await work.clock.advance(3000);
        await change?.(work);
        await work.clock.advance(60000);
        assert.equal(work.calls.length, count, label);
        assert.equal(work.clock.count(), 0, label);
    }
});

test('SUMMARY_BASE_DATA is tagged and a delayed boundary from the previous chat is dropped', async () => {
    const work = fixture();
    const boundary = deferred();
    work.host.boundary = boundary.promise;
    const pending = work.runtime.sendFrameBaseData(work.store, 1);
    await work.switchTo('B');
    boundary.resolve(0);
    await pending;
    assert.deepEqual(work.posts, []);
    await work.runtime.sendFrameBaseData(work.store, 1);
    assert.equal(work.posts[0].type, 'SUMMARY_BASE_DATA');
    assert.equal(work.posts[0].chatId, 'B');
});
