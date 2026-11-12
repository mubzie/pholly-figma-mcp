export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  requiresKey: boolean;
  defaultModel?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    defaultModel: 'gpt-4.1-mini'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    defaultModel: 'anthropic/claude-3.5-sonnet'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    defaultModel: 'deepseek-chat'
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
    defaultModel: 'llama-3.3-70b-versatile'
  },
  {
    id: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    requiresKey: true,
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo'
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    requiresKey: true,
    defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct'
  },
  {
    id: 'ollama',
    name: 'Ollama (local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    defaultModel: 'llama3.2'
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (local)',
    baseUrl: 'http://127.0.0.1:1234/v1',
    requiresKey: false
  },
  {
    id: 'vllm',
    name: 'vLLM (local)',
    baseUrl: 'http://127.0.0.1:8000/v1',
    requiresKey: false
  }
];

export function getPreset(id: string): ProviderPreset | undefined {
  const normalized = id.toLowerCase().replace(/[^a-z0-9]/g, '');
  return PROVIDER_PRESETS.find(p => p.id.toLowerCase() === normalized);
}
