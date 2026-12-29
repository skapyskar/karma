export const ASSISTANT_MESSAGE_MAX_LENGTH = 5000;
export const ASSISTANT_HISTORY_MAX_MESSAGES = 9;

// Only deterministic, server-authored exact scope confirmations may use this
// larger limit. Model-generated/generic clarification questions remain bounded.
export const SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH = 2400;
