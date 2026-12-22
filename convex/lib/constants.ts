export const CATEGORIES = [
  "power tools",
  "hand tools",
  "garden",
  "kitchen",
  "camping",
  "cleaning",
  "ladders",
  "other",
] as const;

export const CONDITIONS = ["new", "good", "fair", "worn"] as const;

export const MAX_LOAN_DAYS = 60;
// Pending requests plus approved loans that one person may have at once.
export const MAX_OPEN_REQUESTS = 10;
// Closed loans shown in a list. Open ones are always all shown.
export const HISTORY_LIMIT = 100;
export const SIGNATURE_TOLERANCE_SECONDS = 300;
