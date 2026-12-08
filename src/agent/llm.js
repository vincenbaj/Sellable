// Optional LLM for the written brief. Works with Anthropic or any OpenAI-compatible API.
// Without a key the agent still works: it writes the brief from a template.
import { fetchJson } from '../lib/http.js';

export function createLlm(cfg) {
  const { provider, apiKey, model, baseUrl } = cfg.llm;
  if (!apiKey || provider === 'none') return null;
  const root = baseUrl.replace(/\/$/, '');

  if (provider === 'anthropic') {
    return {
      provider,
      model,
      async complete({ system, user, maxTokens = 700 }) {
        const json = await fetchJson(`${root}/messages`, {
          method: 'POST',
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: { model, max_tokens: maxTokens, temperature: 0.2, system, messages: [{ role: 'user', content: user }] },
          timeoutMs: 60_000,
          retries: 2,
        });
        return (json?.content ?? [])
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
      },
    };
  }

  if (provider === 'openai') {
    return {
      provider,
      model,
      async complete({ system, user, maxTokens = 700 }) {
        const json = await fetchJson(`${root}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}` },
          body: {
            model,
            max_tokens: maxTokens,
            temperature: 0.2,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          },
          timeoutMs: 60_000,
          retries: 2,
        });
        return String(json?.choices?.[0]?.message?.content ?? '').trim();
      },
    };
  }

  throw new Error(`Unknown LLM_PROVIDER "${provider}" (use anthropic, openai or none)`);
}
