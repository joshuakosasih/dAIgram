import type { AiProvider, SecretResolver } from './types.js';
import type { RequestAiSettings } from './request-settings.js';
import { anthropic } from './providers/anthropic.js';
import { openaiCompatible } from './providers/openai-compatible.js';

export interface AiConfig {
  provider: AiProvider;
  model: string;
  maxSteps: number;
  maxOutputTokens: number;
}

function requestExtra(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* reported below */ }
  throw new Error('AI_REQUEST_EXTRA must be a JSON object, for example {"reasoning_effort":"low"}');
}

const positiveInt = (raw: string | undefined, fallback: number, name: string): number => {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of at least 1`);
  return value;
};

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env, own?: RequestAiSettings): AiConfig {
  const caps = {
    maxSteps: positiveInt(env.AI_MAX_STEPS, 12, 'AI_MAX_STEPS'),
    maxOutputTokens: positiveInt(env.AI_MAX_OUTPUT_TOKENS, 8192, 'AI_MAX_OUTPUT_TOKENS')
  };
  // AI_REQUEST_EXTRA is tuned to the server's model, so it is not sent to someone else's.
  if (own) return { provider: own.provider === 'anthropic' ? anthropic(own.baseUrl) : openaiCompatible(own.baseUrl!), model: own.model, ...caps };
  const name = env.AI_PROVIDER?.trim();
  if (!name) throw new Error('AI is not configured: set AI_PROVIDER (anthropic or openai-compatible), AI_MODEL and AI_API_KEY');
  const model = env.AI_MODEL?.trim();
  if (!model) throw new Error('AI is not configured: set AI_MODEL');
  const baseUrl = env.AI_BASE_URL?.trim();
  const extra = requestExtra(env.AI_REQUEST_EXTRA);
  let provider: AiProvider;
  if (name === 'anthropic') provider = anthropic(baseUrl || undefined, extra);
  else if (name === 'openai-compatible') {
    if (!baseUrl) throw new Error('AI is not configured: openai-compatible needs AI_BASE_URL (for example https://api.openai.com/v1)');
    provider = openaiCompatible(baseUrl, extra);
  } else throw new Error(`Unknown AI_PROVIDER "${name}": use anthropic or openai-compatible`);
  return { provider, model, ...caps };
}

export const envSecretResolver = (env: NodeJS.ProcessEnv = process.env): SecretResolver => ({
  async resolve(provider: string) {
    const key = env.AI_API_KEY?.trim() ?? '';
    // Local endpoints (Ollama, LM Studio) take no key.
    if (!key && provider === 'anthropic') throw new Error('AI is not configured: set AI_API_KEY');
    return key;
  }
});
