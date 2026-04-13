export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens: number;
};

export type RunUsage = {
  planner: TokenUsage;
  executor: TokenUsage;
  total: TokenUsage;
  byItem: Record<string, TokenUsage>;
};

export const ZERO_TOKEN_USAGE: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  reasoningTokens: 0
};

export const ZERO_RUN_USAGE: RunUsage = {
  planner: { ...ZERO_TOKEN_USAGE },
  executor: { ...ZERO_TOKEN_USAGE },
  total: { ...ZERO_TOKEN_USAGE },
  byItem: {}
};
