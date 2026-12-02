// Rows written a UTC day, the whole account (the free plan stops every D1 query past 100,000). Past `soft` only the
// refresh of what the app shows runs; past `hard` nothing, so the app always keeps the rest.
export type WriteBudget = { soft: number; hard: number };

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);
