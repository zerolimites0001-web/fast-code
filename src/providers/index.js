import { streamOpenAI } from './openai.js';
import { streamAnthropic } from './anthropic.js';
import { streamGoogle } from './google.js';

export async function streamChat(opts) {
  const { provider, apiKey } = opts;
  if (provider.requiresKey && !apiKey) {
    const envHint = provider.envKeys?.length ? ` (${provider.envKeys.join(' or ')})` : '';
    throw new Error(
      `Missing API key for ${provider.label}${envHint}. Run /key <your-key> or set the env variable.`
    );
  }

  if (provider.protocol === 'anthropic') {
    return streamAnthropic(opts);
  }
  if (provider.protocol === 'google') {
    return streamGoogle(opts);
  }
  return streamOpenAI(opts);
}
