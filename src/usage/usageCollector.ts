import { RunUsage, TokenUsage, ZERO_RUN_USAGE, ZERO_TOKEN_USAGE } from "@/src/types/usage";

type RawUsage = {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  completion_tokens_details?: {
    reasoning_tokens?: number | null;
  } | null;
};

export function normalizeUsage(raw: RawUsage | null | undefined): TokenUsage {
  if (!raw) {
    return { ...ZERO_TOKEN_USAGE };
  }

  const input = Number(raw.prompt_tokens ?? 0);
  const output = Number(raw.completion_tokens ?? 0);
  const total = Number(raw.total_tokens ?? input + output);
  const reasoning = Number(raw.completion_tokens_details?.reasoning_tokens ?? 0);

  return {
    inputTokens: Number.isFinite(input) ? input : 0,
    outputTokens: Number.isFinite(output) ? output : 0,
    totalTokens: Number.isFinite(total) ? total : 0,
    reasoningTokens: Number.isFinite(reasoning) ? reasoning : 0
  };
}

export function addTokenUsage(base: TokenUsage, delta: TokenUsage): TokenUsage {
  return {
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    totalTokens: base.totalTokens + delta.totalTokens,
    reasoningTokens: base.reasoningTokens + delta.reasoningTokens
  };
}

export function addRunUsage(
  runUsage: RunUsage,
  scope: "planner" | "executor",
  delta: TokenUsage,
  itemId?: string
): RunUsage {
  const next: RunUsage = {
    planner: { ...runUsage.planner },
    executor: { ...runUsage.executor },
    total: { ...runUsage.total },
    byItem: { ...runUsage.byItem }
  };

  next[scope] = addTokenUsage(next[scope], delta);
  next.total = addTokenUsage(next.total, delta);

  if (itemId) {
    const existing = next.byItem[itemId] ?? { ...ZERO_TOKEN_USAGE };
    next.byItem[itemId] = addTokenUsage(existing, delta);
  }

  return next;
}

export function createEmptyRunUsage(): RunUsage {
  return {
    planner: { ...ZERO_RUN_USAGE.planner },
    executor: { ...ZERO_RUN_USAGE.executor },
    total: { ...ZERO_RUN_USAGE.total },
    byItem: {}
  };
}
