import type { ProviderId } from '../../shared/types';
import { HttpError, type HttpClient } from '../http';
import { arr, num, obj, text } from '../sanitize';

export interface AiProvider {
  readonly id: ProviderId;
  readonly label: string;
  /** Models the app will offer. Paid models are left out where the provider lets us tell. */
  listModels(key: string): Promise<string[]>;
  /** Returns the raw model output, which should be a JSON document. */
  complete(key: string, model: string, system: string, user: string): Promise<string>;
}

const NOT_CHAT = /embed|whisper|tts|image|live|audio|guard|robotics|veo|imagen|computer-use|orpheus/i;

const post = (body: unknown, headers: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

class Gemini implements AiProvider {
  readonly id = 'gemini' as const;
  readonly label = 'Google Gemini';
  private base = 'https://generativelanguage.googleapis.com/v1beta';
  /** Models that turned out not to accept a thinking level. */
  private noThinkingLevel = new Set<string>();
  constructor(private http: HttpClient) {}

  async listModels(key: string) {
    const data = await this.http.json(`${this.base}/models?pageSize=200`, { source: this.id, retries: 0, init: { headers: { 'x-goog-api-key': key } } });
    return arr(obj(data).models)
      .map(obj)
      .filter((m) => arr(m.supportedGenerationMethods).includes('generateContent'))
      .map((m) => text(m.name, 100).replace(/^models\//, ''))
      // Only the Flash family is covered by the free tier.
      .filter((n) => /^gemini-.*flash/.test(n) && !NOT_CHAT.test(n));
  }

  /**
   * Gemini 3 models think at "medium" or "high" unless told otherwise, which often took longer than the
   * timeout. Explaining a finished decision does not need that. Older models refuse the setting with a 400.
   */
  async complete(key: string, model: string, system: string, user: string) {
    if (this.noThinkingLevel.has(model) || !/^gemini-([3-9]|\d{2,}|flash)/.test(model)) return this.generate(key, model, system, user, false);
    try {
      return await this.generate(key, model, system, user, true);
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 400)) throw err;
      const reply = await this.generate(key, model, system, user, false);
      this.noThinkingLevel.add(model);
      return reply;
    }
  }

  private async generate(key: string, model: string, system: string, user: string, lowThinking: boolean) {
    const data = await this.http.json(`${this.base}/models/${encodeURIComponent(model)}:generateContent`, {
      source: this.id,
      retries: 0,
      timeoutMs: 40_000,
      init: post(
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens: 4096, ...(lowThinking && { thinkingConfig: { thinkingLevel: 'low' } }) },
        },
        { 'x-goog-api-key': key },
      ),
    });
    return arr(obj(obj(arr(obj(data).candidates)[0]).content).parts)
      .map(obj)
      .filter((p) => p.thought !== true && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('');
  }
}

/** Groq, OpenRouter and DeepSeek share the OpenAI chat format. */
class OpenAiCompatible implements AiProvider {
  constructor(
    protected http: HttpClient,
    readonly id: ProviderId,
    readonly label: string,
    protected base: string,
  ) {}

  protected models(key: string) {
    return this.http.json(`${this.base}/models`, { source: this.id, retries: 0, init: { headers: { authorization: `Bearer ${key}` } } });
  }

  async listModels(key: string) {
    return arr(obj(await this.models(key)).data)
      .map((m) => text(obj(m).id, 120))
      .filter((n) => n && !NOT_CHAT.test(n))
      .sort();
  }

  async complete(key: string, model: string, system: string, user: string) {
    const data = await this.http.json(`${this.base}/chat/completions`, {
      source: this.id,
      retries: 0,
      timeoutMs: 40_000,
      init: post(
        {
          model,
          temperature: 0.2,
          max_tokens: 4096,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        },
        { authorization: `Bearer ${key}` },
      ),
    });
    const content = obj(obj(arr(obj(data).choices)[0]).message).content;
    return typeof content === 'string' ? content : '';
  }
}

/** OpenRouter guarantees zero cost only for these. Anything else would bill the user's account. */
export const isFreeRoute = (model: string) => model === 'openrouter/free' || model.endsWith(':free');

class OpenRouter extends OpenAiCompatible {
  constructor(http: HttpClient) {
    super(http, 'openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1');
  }

  override async listModels(key: string) {
    // The public model list answers without checking the key, so verify it separately.
    await this.http.json(`${this.base}/key`, { source: this.id, retries: 0, init: { headers: { authorization: `Bearer ${key}` } } });
    return arr(obj(await this.models(key)).data)
      .map(obj)
      .filter((m) => num(obj(m.pricing).prompt) === 0 && num(obj(m.pricing).completion) === 0 && isFreeRoute(text(m.id)))
      .filter((m) => arr(m.supported_parameters).includes('response_format') && !NOT_CHAT.test(text(m.id)))
      .map((m) => text(m.id, 120))
      .sort((a, b) => Number(b === 'openrouter/free') - Number(a === 'openrouter/free') || a.localeCompare(b));
  }

  override async complete(key: string, model: string, system: string, user: string) {
    if (!isFreeRoute(model)) throw new Error(`"${model}" is not a free OpenRouter model, so the request was not sent`);
    return super.complete(key, model, system, user);
  }
}

export function createProviders(http: HttpClient): Record<ProviderId, AiProvider> {
  return {
    gemini: new Gemini(http),
    groq: new OpenAiCompatible(http, 'groq', 'Groq', 'https://api.groq.com/openai/v1'),
    openrouter: new OpenRouter(http),
    deepseek: new OpenAiCompatible(http, 'deepseek', 'DeepSeek', 'https://api.deepseek.com'),
  };
}

export function explainAiError(label: string, err: unknown): string {
  if (err instanceof HttpError) {
    if ([400, 401, 403].includes(err.status)) return `${label} rejected the request. Check the API key and model.`;
    if (err.status === 402) return `${label} reports no remaining credit.`;
    if (err.status === 404) return `${label} does not offer the selected model.`;
    if (err.status === 429) return `${label} rate limit reached.`;
    return `${label} is having problems (${err.status}).`;
  }
  return err instanceof Error ? err.message : `${label} failed`;
}
