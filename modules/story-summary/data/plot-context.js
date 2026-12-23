export const MIN_PLOT_CONTEXT_LIMIT = 1000;
export const MAX_PLOT_CONTEXT_LIMIT = 96000;
export const PLOT_CONTEXT_STEP = 1000;
export const DEFAULT_PLOT_CONTEXT_LIMIT = 24000;
export const PLOT_SUMMARY_RANGE = Object.freeze({ min: 0, max: 64000, step: 500, defaultValue: 6500 });
export const PLOT_HISTORY_RANGE = Object.freeze({ min: 1000, max: 48000, step: 1000, defaultValue: 12000 });

function normalizePlotLimit(value, { min, max, step, defaultValue }) {
    return Number.isSafeInteger(value) && value >= min && value <= max && (value - min) % step === 0 ? value : defaultValue;
}

export function normalizePlotContextLimit(value) {
    return Number.isSafeInteger(value) && value >= MIN_PLOT_CONTEXT_LIMIT && value <= MAX_PLOT_CONTEXT_LIMIT
        && (value - MIN_PLOT_CONTEXT_LIMIT) % PLOT_CONTEXT_STEP === 0 ? value : DEFAULT_PLOT_CONTEXT_LIMIT;
}

export function normalizePlotMemoryOptions(input) {
    return {
        summaryLimit: normalizePlotLimit(input?.summaryLimit, PLOT_SUMMARY_RANGE),
        historyLimit: normalizePlotLimit(input?.historyLimit, PLOT_HISTORY_RANGE),
        includeProfiles: input?.includeProfiles === true,
        includeLore: input?.includeLore === true,
    };
}
