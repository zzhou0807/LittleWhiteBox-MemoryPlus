export const MIN_PLOT_CONTEXT_LIMIT = 1000;
export const MAX_PLOT_CONTEXT_LIMIT = 96000;
export const PLOT_CONTEXT_STEP = 1000;
export const DEFAULT_PLOT_CONTEXT_LIMIT = 24000;

export function normalizePlotContextLimit(value) {
    return Number.isSafeInteger(value) && value >= MIN_PLOT_CONTEXT_LIMIT && value <= MAX_PLOT_CONTEXT_LIMIT
        && (value - MIN_PLOT_CONTEXT_LIMIT) % PLOT_CONTEXT_STEP === 0 ? value : DEFAULT_PLOT_CONTEXT_LIMIT;
}
