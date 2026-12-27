// Every setting comes from the environment. Nothing secret lives in the code.
const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  databaseUrl: env.DATABASE_URL || '',
  isProduction: env.NODE_ENV === 'production' || Boolean(env.VERCEL),
  llm: {
    baseUrl: (env.LLM_BASE_URL || '').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || '',
    priceIn: Number(env.LLM_PRICE_IN || 0), // USD per 1M input tokens
    priceOut: Number(env.LLM_PRICE_OUT || 0), // USD per 1M output tokens
  },
  simSpeed: Number(env.SIM_SPEED || 1), // 2 = orders move twice as fast
  chatPerMinute: Number(env.CHAT_PER_MINUTE || 60), // chat messages allowed per visitor
  confirmationMinutes: Number(env.CONFIRMATION_MINUTES || 10),
  highValueLimit: 2000, // rupees; above this we ask a second time
};

export const llmEnabled = () => Boolean(config.llm.apiKey && config.llm.baseUrl && config.llm.model);
