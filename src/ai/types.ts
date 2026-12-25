export interface SecretResolver {
  resolve(provider: string): Promise<string>;
}

export interface Picture {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
  // base64, without the data: prefix
  data: string;
}

export type Block =
  | { type: 'text'; text: string }
  | ({ type: 'image' } & Picture)
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface Message {
  role: 'user' | 'assistant';
  content: Block[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type ProviderEvent =
  | { type: 'text'; text: string }
  // invalid: the arguments were not valid JSON; the model is told so instead of the call running.
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; invalid?: boolean }
  // For the log and the out-of-tokens message; reasoning tokens are part of outputTokens.
  | { type: 'usage'; outputTokens: number; reasoningTokens?: number }
  | { type: 'stop'; reason: 'end' | 'tool_use' | 'max_tokens' };

export interface ProviderRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens: number;
  apiKey: string;
  signal?: AbortSignal;
}

export interface AiProvider {
  id: string;
  stream(request: ProviderRequest): AsyncIterable<ProviderEvent>;
}

export type RunEvent =
  | { type: 'text'; text: string }
  // canvas: the name of the other canvas the call was on.
  | { type: 'tool'; name: string; isError: boolean; detail?: string; canvas?: string }
  // A message added to the run: read when the model is given it, not read when the run ended first.
  | { type: 'steer'; text: string; read: boolean }
  | { type: 'done'; steps: number; stopped: boolean }
  | { type: 'error'; message: string };
