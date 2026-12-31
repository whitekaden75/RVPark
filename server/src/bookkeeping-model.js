// OpenAI retires models over time. Set OPENAI_BOOKKEEPING_MODEL on the server to
// switch without a code change. Current list: https://developers.openai.com/api/docs/deprecations
export const DEFAULT_MODEL = 'gpt-6.2-sol';
export const bookkeepingModel = () => process.env.OPENAI_BOOKKEEPING_MODEL?.trim() || DEFAULT_MODEL;

// OpenAI answers 404 when a model was shut down, misspelled or is not open to this account.
export const modelProblem = error => error?.status === 404
  ? `OpenAI does not offer the AI model “${bookkeepingModel()}” to this account. Change OPENAI_BOOKKEEPING_MODEL on the server to a current model, then try again.`
  : null;
