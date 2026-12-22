const SUMMARY_DELAY_MS = 3000;
const REPLY_CHECK_MS = 200;
const REPLY_CHECK_LIMIT_MS = 30000;
const REPLY_TYPES = new Set(['normal', 'regenerate', 'swipe', 'continue', 'append', 'appendFinal']);

function messageFloor(data) {
    const floor = typeof data === 'number' ? data : data?.messageId ?? data?.mesId;
    return Number.isSafeInteger(floor) && floor >= 0 ? floor : null;
}

function isDialogue(message, user) {
    return message?.is_user === user && !message.is_system
        && typeof message.mes === 'string' && !!message.mes.trim() && message.mes.trim() !== '...';
}

function snapshot(message) {
    return [message, message?.mes, message?.gen_started, message?.gen_finished, message?.swipe_id];
}

function matches(previous, current) {
    return previous?.every((value, index) => value === current[index]);
}

function isFreshReply(round, floor, message) {
    return floor >= round.floorAtStart && isDialogue(message, false)
        && (message !== round.tailAtStart[0] || message.mes !== round.tailAtStart[1]);
}

export function createAutoSummary({ getContext, isLive, getTiming, isLoading, isBusy, hostBusy, quietWait, run, log, clock = globalThis }) {
    const pending = new Map();
    let sent = new WeakSet();
    let timer = null;
    let reply = null;

    function resume({ backoff = false } = {}) {
        if (isLoading()) return;
        const timing = getTiming();
        if (timing !== 'after_ai') stopReply();
        if (!pending.size) return;
        if (timer !== null) clock.clearTimeout(timer);
        timer = null;
        const ticket = pending.get(timing);
        pending.clear();
        if (!ticket || !isLive(ticket.chatId)) return;

        if (backoff) ticket.due = Math.max(ticket.due, clock.Date.now() + SUMMARY_DELAY_MS);
        pending.set(ticket.reason, ticket);
        if (isBusy()) return;
        const delay = Math.max(ticket.due - clock.Date.now(), quietWait());
        if (!Number.isFinite(delay)) return;
        timer = clock.setTimeout(() => {
            timer = null;
            flush().catch(() => log('check-failed'));
        }, delay);
    }

    async function flush() {
        if (isLoading() || isBusy()) return;
        const ticket = pending.get(getTiming());
        pending.clear();
        if (!ticket || !isLive(ticket.chatId)) return;
        if (ticket.due > clock.Date.now() || quietWait() > 0) {
            pending.set(ticket.reason, ticket);
            resume();
            return;
        }

        const message = getContext().chat?.[ticket.floor];
        if (!isDialogue(message, ticket.reason === 'before_user') || !matches(ticket.message, snapshot(message))) {
            log('source-changed');
            return;
        }
        await run(ticket.floor);
    }

    function enqueue(reason, chatId, floor, message) {
        if (!isLive(chatId) || (!isLoading() && getTiming() !== reason)) return;
        const previous = pending.get(reason);
        pending.set(reason, { reason, chatId, floor, message, due: previous?.due ?? clock.Date.now() + SUMMARY_DELAY_MS });
        if (timer === null) resume();
    }

    function userSent(data) {
        const { chatId, chat } = getContext();
        const floor = messageFloor(data);
        const message = chat?.[floor];
        if (floor === null || !isLive(chatId) || !isDialogue(message, true) || sent.has(message)) return;
        sent.add(message);
        enqueue('before_user', chatId, floor, snapshot(message));
    }

    function stopReply() {
        if (reply?.timer != null) clock.clearTimeout(reply.timer);
        reply = null;
    }

    function startReply(type, params, dryRun) {
        if (dryRun) return;
        if (!REPLY_TYPES.has(type || 'normal')) {
            if (reply) reply.ignoreEnded = true;
            return;
        }
        if (reply?.deadline != null) checkReply(reply, false);
        stopReply();
        const { chatId, chat } = getContext();
        if (!isLive(chatId) || !Array.isArray(chat) || params?.signal?.aborted
            || (!isLoading() && getTiming() !== 'after_ai')) return;
        reply = { chatId, signal: params?.signal, floorAtStart: chat.length - 1, tailAtStart: snapshot(chat.at(-1)) };
    }

    function checkReply(round, allowWait = true) {
        if (reply !== round) return;
        const { chatId, chat, streamingProcessor, isGenerating } = getContext();
        if (chatId !== round.chatId || !isLive(chatId) || round.signal?.aborted
            || round.processor?.isStopped || round.processor?.abortController?.signal?.aborted) {
            stopReply();
            return;
        }

        const floor = round.ended ?? round.received;
        const message = chat?.[floor];
        const current = snapshot(message);
        const paired = round.received === floor && round.rendered === floor;
        const idle = typeof isGenerating === 'function' ? !isGenerating() : !hostBusy();
        const ended = round.ended === floor && (paired || (message?.gen_started != null && message?.gen_finished != null));
        if (isFreshReply(round, floor, message) && (ended || (paired && idle))
            && (!streamingProcessor || streamingProcessor.isFinished === true) && matches(round.stable, current)) {
            stopReply();
            enqueue('after_ai', chatId, floor, current);
            return;
        }

        if (!allowWait) return;
        if (clock.Date.now() >= round.deadline) {
            log('reply-unconfirmed');
            stopReply();
            return;
        }
        round.stable = current;
        scheduleReplyCheck(round);
    }

    function scheduleReplyCheck(round) {
        if (round.timer != null) return;
        round.timer = clock.setTimeout(() => {
            round.timer = null;
            try {
                checkReply(round);
            } catch {
                stopReply();
                log('reply-check-failed');
            }
        }, REPLY_CHECK_MS);
    }

    function observeReply(kind, data, type) {
        const round = reply;
        if (!round || (type && !REPLY_TYPES.has(type)) || (kind === 'ended' && round.ignoreEnded)) return;
        const { chatId, chat, streamingProcessor } = getContext();
        if (chatId !== round.chatId || !isLive(chatId) || !Array.isArray(chat)) return;
        const floor = kind === 'ended' ? (Number.isSafeInteger(data) ? data - 1 : chat.length - 1) : messageFloor(data);
        if (floor === null || floor < 0 || floor !== chat.length - 1 || !isFreshReply(round, floor, chat[floor])) return;
        round[kind] = floor;
        if (streamingProcessor?.messageId === floor) round.processor = streamingProcessor;
        round.deadline ??= clock.Date.now() + REPLY_CHECK_LIMIT_MS;
        round.stable ??= snapshot(chat[floor]);
        scheduleReplyCheck(round);
    }

    function clearPending() {
        stopReply();
        if (timer !== null) clock.clearTimeout(timer);
        timer = null;
        pending.clear();
    }

    function reset() {
        clearPending();
        sent = new WeakSet();
    }

    return { userSent, startReply, observeReply, stopReply, clearPending, reset, resume };
}
