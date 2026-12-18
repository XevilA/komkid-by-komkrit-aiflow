import crypto from 'node:crypto';
import { searchKnowledge } from './knowledge.ts';
import { stripEmoji } from './text.ts';
import { GoogleGenAI } from '@google/genai';
import { db, IS_SERVERLESS } from './db.ts';
import { generateRealImage, getSettingValue } from './mediaEngine.ts';
import {
  getGeminiModelMethods,
  resolveLatestModel,
  resolveEconomyTextModel,
} from './modelRegistry.ts';
import {
  runWithFailover,
  AllProvidersFailedError,
  type AttemptSpec,
  type AttemptLog,
} from './aiRouter.ts';

export type LlmProviderId =
  | 'auto'
  | 'gemini'
  | 'claude'
  | 'deepseek'
  | 'openai'
  | 'openai_compatible';

export interface RunWorkflowInput {
  topic: string;
  inputSource: string;
  category: string;
  targetAudience: string;
  businessPillar: string;
  flowMode: 'core_3agent' | 'full_8agent';
  provider?: LlmProviderId;
  model?: string;
  autoGenerateCoverImage?: boolean;
  revisionNote?: string;
  /** Batch economy options */
  tier?: 'economy' | 'standard';
  cache?: boolean;
  batchId?: number;
  /** Pre-selected shared Knowledge Base so every item in a batch has an identical cacheable prefix. */
  kbItems?: { title: string; summary: string; content: string; source_ref: string }[];
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmCallResult {
  text: string;
  reasoning?: string;
  provider: Exclude<LlmProviderId, 'auto'>;
  model: string;
  engineLabel: string;
  latencyMs: number;
  usage?: { inputTokens: number; outputTokens: number; cachedTokens: number };
  tier?: 'economy' | 'standard';
  cacheHit?: boolean;
  failedOverFrom?: string[];
  attempts?: AttemptLog[];
}

export interface LlmCallParams {
  provider?: LlmProviderId;
  model?: string;
  apiKeyOverride?: string;
  systemInstruction?: string;
  messages: ChatTurnMessage[];
  temperature?: number;
  jsonMode?: boolean;
  /** 'economy' = cheapest capable model class first, escalating to standard only on failure. */
  tier?: 'economy' | 'standard';
  /** Automatic provider switching (default on; off when an explicit apiKeyOverride is used). */
  failover?: boolean;
  /** Extra acceptance check; throw to reject a result and switch provider. */
  validate?: (text: string) => void;
  /** Reuse identical previous answers (zero cost). */
  cache?: boolean;
  /** Mark the system prompt as a cacheable prefix (Anthropic explicit prompt caching). */
  cacheSystem?: boolean;
  batchId?: number;
}

export function getProviderConfigs() {
  const geminiKey =
    getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
    getSettingValue('gemini_api_key', 'GOOGLE_API_KEY');
  const claudeKey = getSettingValue('claude_api_key', 'ANTHROPIC_API_KEY');
  const deepseekKey = getSettingValue('deepseek_api_key', 'DEEPSEEK_API_KEY');
  const openaiKey = getSettingValue('openai_api_key', 'OPENAI_API_KEY');
  const elevenlabsKey = getSettingValue('elevenlabs_api_key', 'ELEVENLABS_API_KEY');
  const heygenKey = getSettingValue('heygen_api_key', 'HEYGEN_API_KEY');
  const resendKey = getSettingValue('resend_api_key', 'RESEND_API_KEY');

  return {
    defaultProvider: (getSettingValue('ai_provider') || 'auto') as LlmProviderId,
    gemini: {
      apiKey: geminiKey,
      model: getSettingValue('gemini_model'),
      imageModel: getSettingValue('gemini_image_model'),
      videoModel: getSettingValue('gemini_video_model'),
      ttsModel: getSettingValue('gemini_tts_model'),
    },
    claude: {
      apiKey: claudeKey,
      model: getSettingValue('claude_model'),
    },
    deepseek: {
      apiKey: deepseekKey,
      model: getSettingValue('deepseek_model'),
    },
    openai: {
      apiKey: openaiKey,
      model: getSettingValue('openai_model'),
    },
    localOpenAi: {
      endpoint: getSettingValue('local_endpoint') || 'http://localhost:1234/v1',
      model: getSettingValue('local_model'),
      apiKey: getSettingValue('local_api_key') || '',
    },
    vertexVeo: {
      projectId: getSettingValue('vertex_project_id', 'GOOGLE_CLOUD_PROJECT'),
      location: getSettingValue('vertex_location', 'GOOGLE_CLOUD_LOCATION') || 'us-central1',
      accessToken: getSettingValue('vertex_access_token', 'GOOGLE_OAUTH_ACCESS_TOKEN'),
      veoModel: getSettingValue('vertex_veo_model'),
    },
    elevenlabs: {
      apiKey: elevenlabsKey,
      model: getSettingValue('elevenlabs_model'),
      voiceId: getSettingValue('elevenlabs_voice_id'),
    },
    heygen: {
      apiKey: heygenKey,
      avatarId: getSettingValue('heygen_avatar_id', 'HEYGEN_AVATAR_ID'),
      voiceId: getSettingValue('heygen_voice_id', 'HEYGEN_VOICE_ID'),
    },
    resend: {
      apiKey: resendKey,
      fromEmail: getSettingValue('resend_from_email') || 'onboarding@resend.dev',
    },
  };
}

function resolveActiveProvider(requested?: LlmProviderId): Exclude<LlmProviderId, 'auto'> {
  const cfg = getProviderConfigs();
  const target = requested || cfg.defaultProvider || 'auto';

  if (target !== 'auto') {
    return target;
  }

  // If admin selected a preferred default provider in Settings and its key is present, honor it first
  if (cfg.defaultProvider === 'gemini' && cfg.gemini.apiKey) return 'gemini';
  if (cfg.defaultProvider === 'openai' && cfg.openai.apiKey) return 'openai';
  if (cfg.defaultProvider === 'claude' && cfg.claude.apiKey) return 'claude';
  if (cfg.defaultProvider === 'deepseek' && cfg.deepseek.apiKey) return 'deepseek';

  // Otherwise pick any real configured API provider — ZERO MOCKUPS!
  if (cfg.gemini.apiKey) return 'gemini';
  if (cfg.openai.apiKey) return 'openai';
  if (cfg.claude.apiKey) return 'claude';
  if (cfg.deepseek.apiKey) return 'deepseek';

  throw new Error(
    'ยังไม่ได้ตั้งค่า API Key จริงสำหรับ AI (รองรับ Google Gemini, OpenAI ChatGPT, Anthropic Claude และ DeepSeek) — กรุณาไปที่เมนู "ตั้งค่าคีย์ AI" เพื่อบันทึกคีย์จริงก่อนใช้งานครับ'
  );
}

export function getActiveKnowledgeContext(topic: string) {
  return searchKnowledge(topic, 6);
}

function sanitizeApiError(rawMsg: string, secret?: string): string {
  let msg = String(rawMsg || 'เกิดข้อผิดพลาดในการเชื่อมต่อ API');
  if (secret && secret.trim().length > 6) {
    msg = msg.split(secret.trim()).join('***');
  }
  return msg;
}

// ============================================================================
// CORE REAL MULTI-PROVIDER LLM EXECUTION (GEMINI, CLAUDE, DEEPSEEK, CHATGPT)
// ============================================================================
async function callProviderOnce(params: LlmCallParams): Promise<LlmCallResult> {
  const cfg = getProviderConfigs();
  const provider =
    params.provider && params.provider !== 'auto'
      ? params.provider
      : resolveActiveProvider(params.provider);

  const startedAt = Date.now();

  // 1. GOOGLE GEMINI (Live Model Discovery + generateContent / Interactions API)
  if (provider === 'gemini') {
    const apiKey = params.apiKeyOverride?.trim() || cfg.gemini.apiKey;
    if (!apiKey) {
      throw new Error(
        'ยังไม่ได้ใส่ Google Gemini API Key — กรุณาไปที่ปุ่ม "เชื่อมต่อคีย์ AI" เพื่อวางคีย์และกดบันทึกก่อนใช้งานครับ'
      );
    }

    try {
      const model = await pickTextModel('gemini', params, cfg.gemini.model, apiKey);
      const methods = await getGeminiModelMethods(apiKey, model);
      const supportsGenerateContent =
        methods.length === 0 || methods.includes('generateContent');

      const ai = new GoogleGenAI({ apiKey });

      if (!supportsGenerateContent) {
        const inputPayload =
          params.messages.length === 1 && params.messages[0].role === 'user'
            ? params.messages[0].content
            : params.messages.map((m) => ({
                type: m.role === 'assistant' ? 'model_output' : 'user_input',
                content: [{ type: 'text', text: m.content }],
              }));

        const createReq: Record<string, any> = {
          model,
          input: inputPayload,
        };
        if (params.systemInstruction) {
          createReq.system_instruction = params.systemInstruction;
        }
        if (params.jsonMode) {
          createReq.response_format = {
            type: 'text',
            mime_type: 'application/json',
          };
        }

        const interaction = await ai.interactions.create(createReq as any);
        const text = (interaction.output_text || '').trim();
        if (!text) {
          throw new Error(`Google Gemini (${model}) ตอบกลับเป็นค่าว่าง`);
        }

        return {
          text,
          provider: 'gemini',
          model,
          engineLabel: `Google Gemini (${model})`,
          latencyMs: Date.now() - startedAt,
        };
      }

      let genResp;
      try {
        genResp = await ai.models.generateContent({
          model,
          contents: params.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
          config: {
            ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
            ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
            ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
          },
        });
      } catch (firstErr) {
        const errMsg = String((firstErr as Error)?.message || '');
        if (/temperature|responseMimeType|JSON|Developer instruction|systemInstruction/i.test(errMsg)) {
          const fallbackMessages = params.messages.map((m, idx) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [
              {
                text:
                  idx === 0 && m.role === 'user' && params.systemInstruction
                    ? `${params.systemInstruction}\n\n${m.content}`
                    : m.content,
              },
            ],
          }));
          genResp = await ai.models.generateContent({
            model,
            contents: fallbackMessages,
          });
        } else {
          throw firstErr;
        }
      }

      const text = (genResp.text || '').trim();
      if (!text) {
        throw new Error(`Google Gemini (${model}) ตอบกลับเป็นค่าว่าง`);
      }
      const gu = (genResp as any).usageMetadata || {};

      return {
        text,
        provider: 'gemini',
        model,
        engineLabel: `Google Gemini (${model})`,
        latencyMs: Date.now() - startedAt,
        usage: {
          inputTokens: Number(gu.promptTokenCount || 0),
          outputTokens: Number(gu.candidatesTokenCount || 0),
          cachedTokens: Number(gu.cachedContentTokenCount || 0),
        },
      };
    } catch (err) {
      throw new Error(sanitizeApiError((err as Error).message, apiKey));
    }
  }

  // 2. ANTHROPIC CLAUDE (Official Messages API v1 + Live Model Discovery)
  if (provider === 'claude') {
    const apiKey = params.apiKeyOverride?.trim() || cfg.claude.apiKey;
    if (!apiKey) {
      throw new Error(
        'ยังไม่ได้ใส่ Anthropic Claude API Key — กรุณาตั้งค่าในหน้า "ตั้งค่า API Keys & Providers"'
      );
    }
    const model = await pickTextModel('claude', params, cfg.claude.model, apiKey);

    const body: Record<string, any> = {
      model,
      max_tokens: 16000,
      messages: params.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    };
    if (params.systemInstruction) {
      body.system = params.cacheSystem
        ? [
            {
              type: 'text',
              text: params.systemInstruction,
              cache_control: { type: 'ephemeral' },
            },
          ]
        : params.systemInstruction;
    }
    if (typeof params.temperature === 'number') {
      body.temperature = params.temperature;
    }

    let data: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      });

      data = (await resp.json()) as any;
      if (resp.ok) break;

      const errMsg = String(data?.error?.message || '');
      if (/temperature/i.test(errMsg) && 'temperature' in body) {
        delete body.temperature;
        continue;
      }
      if (/max_tokens/i.test(errMsg) && body.max_tokens > 4096) {
        body.max_tokens = body.max_tokens > 8192 ? 8192 : 4096;
        continue;
      }
      throw new Error(errMsg || `Anthropic Claude API Error (HTTP ${resp.status})`);
    }

    const blocks = Array.isArray(data?.content) ? data.content : [];
    const text = blocks
      .filter((b: any) => b.type === 'text')
      .map((b: any) => b.text)
      .join('\n')
      .trim();
    const thinking = blocks
      .filter((b: any) => b.type === 'thinking')
      .map((b: any) => b.thinking)
      .join('\n')
      .trim();

    if (!text) {
      throw new Error(`Anthropic Claude (${model}) ไม่ได้ส่งข้อความตอบกลับ`);
    }

    return {
      text,
      reasoning: thinking || undefined,
      provider: 'claude',
      model,
      engineLabel: `Anthropic Claude (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens:
          Number(data?.usage?.input_tokens || 0) +
          Number(data?.usage?.cache_read_input_tokens || 0) +
          Number(data?.usage?.cache_creation_input_tokens || 0),
        outputTokens: Number(data?.usage?.output_tokens || 0),
        cachedTokens: Number(data?.usage?.cache_read_input_tokens || 0),
      },
    };
  }

  // 3. DEEPSEEK (Official DeepSeek API + Live Model Discovery)
  if (provider === 'deepseek') {
    const apiKey = params.apiKeyOverride?.trim() || cfg.deepseek.apiKey;
    if (!apiKey) {
      throw new Error(
        'ยังไม่ได้ใส่ DeepSeek API Key — กรุณาตั้งค่าในหน้า "ตั้งค่า API Keys & Providers"'
      );
    }
    const model = await pickTextModel('deepseek', params, cfg.deepseek.model, apiKey);
    const isReasoner = /reasoner/i.test(model);

    const apiMessages: any[] = [];
    if (params.systemInstruction) {
      apiMessages.push({ role: 'system', content: params.systemInstruction });
    }
    for (const m of params.messages) {
      apiMessages.push({ role: m.role, content: m.content });
    }

    const body: Record<string, any> = {
      model,
      messages: apiMessages,
      max_tokens: 8192,
    };
    if (!isReasoner && typeof params.temperature === 'number') {
      body.temperature = params.temperature;
    }
    if (params.jsonMode && !isReasoner) {
      body.response_format = { type: 'json_object' };
    }

    let data: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const resp = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      data = (await resp.json()) as any;
      if (resp.ok) break;

      const errMsg = String(data?.error?.message || '');
      if (/temperature/i.test(errMsg) && 'temperature' in body) {
        delete body.temperature;
        continue;
      }
      if (/response_format/i.test(errMsg) && 'response_format' in body) {
        delete body.response_format;
        continue;
      }
      if (/max_tokens/i.test(errMsg) && body.max_tokens > 4096) {
        body.max_tokens = body.max_tokens > 8192 ? 8192 : 4096;
        continue;
      }
      throw new Error(errMsg || `DeepSeek API Error (HTTP ${resp.status})`);
    }

    const msg = data?.choices?.[0]?.message;
    const text = (msg?.content || '').trim();
    const reasoning = (msg?.reasoning_content || '').trim();

    if (!text) {
      throw new Error(`DeepSeek (${model}) ไม่ได้ส่งข้อความตอบกลับ`);
    }

    return {
      text,
      reasoning: reasoning || undefined,
      provider: 'deepseek',
      model,
      engineLabel: `DeepSeek (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: Number(data?.usage?.prompt_tokens || 0),
        outputTokens: Number(data?.usage?.completion_tokens || 0),
        cachedTokens: Number(data?.usage?.prompt_cache_hit_tokens || 0),
      },
    };
  }

  // 4. OPENAI CHATGPT (Official OpenAI Chat Completions + Responses API Auto-Adaptation)
  if (provider === 'openai') {
    const apiKey = params.apiKeyOverride?.trim() || cfg.openai.apiKey;
    if (!apiKey) {
      throw new Error(
        'ยังไม่ได้ใส่ OpenAI (ChatGPT) API Key — กรุณาตั้งค่าในหน้า "ตั้งค่า API Keys & Providers"'
      );
    }
    const model = await pickTextModel('openai', params, cfg.openai.model, apiKey);
    const isReasoningSeries = /^o\d/i.test(model);

    const apiMessages: any[] = [];
    if (params.systemInstruction) {
      const sysContent =
        params.jsonMode && !/json/i.test(params.systemInstruction)
          ? `${params.systemInstruction}\nReturn valid JSON.`
          : params.systemInstruction;
      apiMessages.push({
        role: isReasoningSeries ? 'developer' : 'system',
        content: sysContent,
      });
    } else if (params.jsonMode) {
      apiMessages.push({
        role: isReasoningSeries ? 'developer' : 'system',
        content: 'Respond strictly with valid JSON.',
      });
    }
    for (const m of params.messages) {
      apiMessages.push({ role: m.role, content: m.content });
    }

    // Modern OpenAI flagship & reasoning models enforce default temperature (1) and reject custom values (e.g. 0.2 / 0.6).
    // Omit custom non-default temperature so every live OpenAI model uses its native calibrated default cleanly.
    const body: Record<string, any> = {
      model,
      messages: apiMessages,
    };
    if (params.jsonMode && !isReasoningSeries) {
      body.response_format = { type: 'json_object' };
    }

    let data: any = null;
    let usedResponsesApi = false;

    for (let attempt = 0; attempt < 4; attempt++) {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      data = (await resp.json()) as any;
      if (resp.ok) break;

      const errMsg = String(data?.error?.message || '');

      // Automatic fallback to OpenAI /v1/responses for Responses-only flagship/pro models
      if (/v1\/responses|not a chat model|not supported in the v1\/chat\/completions/i.test(errMsg)) {
        const respBody: Record<string, any> = {
          model,
          input: params.messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        };
        if (params.systemInstruction) {
          respBody.instructions =
            params.jsonMode && !/json/i.test(params.systemInstruction)
              ? `${params.systemInstruction}\nReturn valid JSON.`
              : params.systemInstruction;
        }
        const r2 = await fetch('https://api.openai.com/v1/responses', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(respBody),
        });
        const d2 = (await r2.json()) as any;
        if (!r2.ok) {
          throw new Error(
            d2?.error?.message || `OpenAI Responses API Error (HTTP ${r2.status})`
          );
        }
        data = d2;
        usedResponsesApi = true;
        break;
      }

      if (/temperature/i.test(errMsg) && 'temperature' in body) {
        delete body.temperature;
        continue;
      }
      if (/response_format/i.test(errMsg) && 'response_format' in body) {
        delete body.response_format;
        continue;
      }
      if (/role.*system|developer/i.test(errMsg) && Array.isArray(body.messages)) {
        const hasSys = body.messages.some((m: any) => m.role === 'system');
        if (hasSys) {
          body.messages = body.messages.map((m: any) =>
            m.role === 'system' ? { ...m, role: 'developer' } : m
          );
          continue;
        }
      }

      throw new Error(
        errMsg || `OpenAI ChatGPT API Error (HTTP ${resp.status})`
      );
    }

    let text = '';
    if (usedResponsesApi) {
      if (typeof data?.output_text === 'string' && data.output_text.trim()) {
        text = data.output_text.trim();
      } else if (Array.isArray(data?.output)) {
        const parts: string[] = [];
        for (const item of data.output) {
          if (Array.isArray(item?.content)) {
            for (const c of item.content) {
              if (typeof c?.text === 'string') parts.push(c.text);
            }
          }
        }
        text = parts.join('\n').trim();
      }
    } else {
      const rawContent = data?.choices?.[0]?.message?.content;
      if (typeof rawContent === 'string') {
        text = rawContent.trim();
      } else if (Array.isArray(rawContent)) {
        text = rawContent
          .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
          .join('\n')
          .trim();
      }
    }

    if (!text) {
      const refusal = data?.choices?.[0]?.message?.refusal;
      throw new Error(
        refusal
          ? `OpenAI (${model}) ปฏิเสธคำขอ: ${refusal}`
          : `OpenAI ChatGPT (${model}) ไม่ได้ส่งข้อความตอบกลับ`
      );
    }

    return {
      text,
      provider: 'openai',
      model,
      engineLabel: `OpenAI ChatGPT (${model})`,
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens: Number(data?.usage?.prompt_tokens ?? data?.usage?.input_tokens ?? 0),
        outputTokens: Number(data?.usage?.completion_tokens ?? data?.usage?.output_tokens ?? 0),
        cachedTokens: Number(
          data?.usage?.prompt_tokens_details?.cached_tokens ??
            data?.usage?.input_tokens_details?.cached_tokens ??
            0
        ),
      },
    };
  }

  // 5. CUSTOM / LOCAL OPENAI-COMPATIBLE SERVER (Live /models discovery)
  const endpoint = cfg.localOpenAi.endpoint.replace(/\/$/, '');
  const localKey = params.apiKeyOverride?.trim() || cfg.localOpenAi.apiKey;
  const localModel = await pickTextModel('openai_compatible', params, cfg.localOpenAi.model, localKey);

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (localKey) {
    headers.Authorization = `Bearer ${localKey}`;
  }

  const apiMessages: any[] = [];
  if (params.systemInstruction) {
    apiMessages.push({ role: 'system', content: params.systemInstruction });
  }
  for (const m of params.messages) {
    apiMessages.push({ role: m.role, content: m.content });
  }

  const compatBody: Record<string, any> = {
    model: localModel,
    messages: apiMessages,
  };
  if (typeof params.temperature === 'number') {
    compatBody.temperature = params.temperature;
  }

  let data: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(compatBody),
    });

    if (resp.ok) {
      data = (await resp.json()) as any;
      break;
    }

    const errText = await resp.text();
    if (/temperature/i.test(errText) && 'temperature' in compatBody) {
      delete compatBody.temperature;
      continue;
    }
    throw new Error(
      `OpenAI-Compatible Server (${endpoint}) ตอบกลับ HTTP ${resp.status}: ${errText.slice(0, 200)}`
    );
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  if (!text) {
    throw new Error(`OpenAI-Compatible Server (${localModel}) ไม่ได้ส่งข้อความตอบกลับ`);
  }

  return {
    text,
    provider: 'openai_compatible',
    model: localModel,
    engineLabel: `OpenAI-Compatible (${localModel})`,
    latencyMs: Date.now() - startedAt,
    usage: {
      inputTokens: Number(data?.usage?.prompt_tokens || 0),
      outputTokens: Number(data?.usage?.completion_tokens || 0),
      cachedTokens: Number(data?.usage?.prompt_tokens_details?.cached_tokens || 0),
    },
  };
}

// ============================================================================
// MODEL TIER SELECTION (economy = cost-efficient class discovered from the LIVE catalog)
// ============================================================================
async function pickTextModel(
  provider: 'gemini' | 'claude' | 'deepseek' | 'openai' | 'openai_compatible',
  params: LlmCallParams,
  configuredModel: string,
  apiKey: string
): Promise<string> {
  const explicit = (params.model || '').trim();
  if (!explicit && params.tier === 'economy') {
    const eco = await resolveEconomyTextModel({ provider, apiKeyOverride: apiKey });
    if (eco) return eco;
  }
  return resolveLatestModel({
    provider,
    capability: 'text',
    requestedModel: explicit || configuredModel,
    apiKeyOverride: apiKey,
  });
}

// ============================================================================
// AUTOMATIC FAILOVER ROUTER — provider chain, response cache, call log
// ============================================================================
type ConcreteProvider = Exclude<LlmProviderId, 'auto'>;
export const STANDARD_ORDER: ConcreteProvider[] = ['gemini', 'openai', 'claude', 'deepseek'];
export const ECONOMY_ORDER: ConcreteProvider[] = ['deepseek', 'gemini', 'openai', 'claude'];
const ALL_PROVIDERS: ConcreteProvider[] = [
  'gemini',
  'openai',
  'claude',
  'deepseek',
  'openai_compatible',
];
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;

export function configuredProviderSet(): Set<ConcreteProvider> {
  const cfg = getProviderConfigs();
  const set = new Set<ConcreteProvider>();
  if (cfg.gemini.apiKey) set.add('gemini');
  if (cfg.openai.apiKey) set.add('openai');
  if (cfg.claude.apiKey) set.add('claude');
  if (cfg.deepseek.apiKey) set.add('deepseek');
  // A local/self-hosted endpoint only counts when the admin really configured it — the
  // seeded placeholder (http://localhost:1234/v1) must not look like a working provider.
  const localEndpoint = getSettingValue('local_endpoint').trim();
  const customEndpoint = Boolean(localEndpoint) && localEndpoint !== 'http://localhost:1234/v1';
  if (customEndpoint || getSettingValue('local_model').trim() || getSettingValue('local_api_key').trim()) {
    set.add('openai_compatible');
  }
  return set;
}

export function readProviderOrder(
  settingKey: 'ai_fallback_order' | 'ai_economy_order',
  fallback: ConcreteProvider[]
): ConcreteProvider[] {
  const raw = getSettingValue(settingKey).trim();
  let list: string[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed.map(String);
    } catch {
      list = raw.split(',').map((x) => x.trim());
    }
  }
  const valid = list.filter((x): x is ConcreteProvider =>
    (ALL_PROVIDERS as string[]).includes(x)
  );
  const merged = [...valid, ...fallback].filter((p, i, a) => a.indexOf(p) === i);
  return merged;
}

/** Builds the ordered list of (provider, tier) attempts for one logical AI call. */
export function buildAttempts(params: LlmCallParams): AttemptSpec[] {
  const cfg = getProviderConfigs();
  const configured = configuredProviderSet();
  const economy = params.tier === 'economy';

  const requested: ConcreteProvider | null =
    params.provider && params.provider !== 'auto'
      ? params.provider
      : cfg.defaultProvider && cfg.defaultProvider !== 'auto'
      ? cfg.defaultProvider
      : null;

  const baseOrder = readProviderOrder(
    economy ? 'ai_economy_order' : 'ai_fallback_order',
    economy ? ECONOMY_ORDER : STANDARD_ORDER
  );
  // Local server is appended last: free but usually weakest/slowest.
  const full = [...baseOrder, 'openai_compatible' as ConcreteProvider].filter(
    (p, i, a) => a.indexOf(p) === i
  );
  const ordered = [...(requested ? [requested] : []), ...full]
    .filter((p, i, a) => a.indexOf(p) === i)
    .filter((p) => configured.has(p));

  if (ordered.length === 0) {
    // Surfaces the familiar "no API key" error instead of a silent no-op.
    resolveActiveProvider(params.provider);
    throw new Error('ยังไม่ได้ตั้งค่า API Key จริงสำหรับ AI — กรุณาเพิ่มคีย์ในหน้าตั้งค่า');
  }

  const standard = ordered.map((provider): AttemptSpec => ({ provider, tier: 'standard' }));
  const cheap = ordered.map((provider): AttemptSpec => ({ provider, tier: 'economy' }));
  if (params.model) return standard; // an explicit model choice is honoured as-is
  // economy: cheap first, escalate to the full model only on failure
  if (economy) return [...cheap, ...standard];
  // standard: if the newest flagship model misbehaves (it is often a preview that errors out), the
  // same provider's proven cost-efficient model still gets the job done before giving up
  return [...standard, ...cheap];
}

function cacheKeyFor(params: LlmCallParams): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        params.systemInstruction || '',
        params.messages,
        params.temperature ?? null,
        Boolean(params.jsonMode),
        params.tier === 'economy' ? 'e' : 's',
      ])
    )
    .digest('hex');
}

function readLlmCache(key: string): LlmCallResult | null {
  try {
    const row = db
      .prepare('SELECT response_text, provider, model, created_at FROM ai_cache WHERE cache_key = ?')
      .get(key) as
      | { response_text: string; provider: string; model: string; created_at: string }
      | undefined;
    if (!row) return null;
    if (Date.now() - new Date(row.created_at).getTime() > CACHE_TTL_MS) {
      db.prepare('DELETE FROM ai_cache WHERE cache_key = ?').run(key);
      return null;
    }
    db.prepare('UPDATE ai_cache SET hits = hits + 1, last_hit_at = ? WHERE cache_key = ?').run(
      new Date().toISOString(),
      key
    );
    return {
      text: row.response_text,
      provider: (row.provider || 'gemini') as ConcreteProvider,
      model: row.model,
      engineLabel: `แคชผลลัพธ์เดิม (${row.provider} ${row.model}) • ไม่เสียค่า API`,
      latencyMs: 0,
      cacheHit: true,
      usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    };
  } catch {
    return null;
  }
}

function writeLlmCache(key: string, r: LlmCallResult) {
  try {
    db.prepare(
      `INSERT OR REPLACE INTO ai_cache (cache_key, response_text, provider, model, hits, created_at)
       VALUES (?, ?, ?, ?, 0, ?)`
    ).run(key, r.text, r.provider, r.model, new Date().toISOString());
  } catch {
    /* cache is best-effort */
  }
}

function logAiAttempts(attempts: AttemptLog[], result: LlmCallResult | null, batchId?: number) {
  try {
    const ins = db.prepare(
      `INSERT INTO ai_call_log (
        created_at, provider, model, tier, ok, latency_ms, error, error_kind,
        failed_over_from, batch_id, input_tokens, output_tokens, cached_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const now = new Date().toISOString();
    let firstFailed = '';
    for (const a of attempts) {
      ins.run(
        now,
        a.provider,
        a.ok && result ? result.model : '',
        a.tier,
        a.ok ? 1 : 0,
        a.latencyMs,
        a.error || '',
        a.kind || '',
        a.ok ? firstFailed : '',
        batchId ?? null,
        a.ok && result?.usage ? result.usage.inputTokens : 0,
        a.ok && result?.usage ? result.usage.outputTokens : 0,
        a.ok && result?.usage ? result.usage.cachedTokens : 0
      );
      if (!a.ok && !firstFailed) firstFailed = a.provider;
    }
    if (Math.random() < 0.02) {
      db.prepare("DELETE FROM ai_call_log WHERE created_at < datetime('now','-30 day')").run();
    }
  } catch {
    /* logging must never break a user request */
  }
}

const ATTEMPT_TIMEOUT_MS = Number(process.env.AI_ATTEMPT_TIMEOUT_MS) || (IS_SERVERLESS ? 45000 : 150000);

/**
 * Single entry point for every AI text call in the system.
 * - switches provider automatically when one is down / rate-limited / returns unusable output
 * - optional economy tier (cheap model first, escalate on failure) and response cache
 */
export async function callRealLlm(params: LlmCallParams): Promise<LlmCallResult> {
  const hasOverride = Boolean(params.apiKeyOverride?.trim());
  const useFailover =
    params.failover !== false && !hasOverride && getSettingValue('ai_failover_enabled') !== '0';
  const validateText = (text: string) => {
    if (params.jsonMode) extractStrictJson(text);
    params.validate?.(text);
  };

  const useCache = Boolean(params.cache) && !hasOverride;
  const key = useCache ? cacheKeyFor(params) : '';
  if (useCache) {
    const hit = readLlmCache(key);
    if (hit) return hit;
  }

  // Direct path: connection tests with a user-supplied key, or failover switched off.
  if (!useFailover) {
    const r = await callProviderOnce(params);
    r.text = stripEmoji(r.text);
    validateText(r.text);
    if (useCache) writeLlmCache(key, r);
    return r;
  }

  const attempts = buildAttempts(params);
  const requested =
    params.provider && params.provider !== 'auto' ? params.provider : null;

  try {
    const out = await runWithFailover<LlmCallResult>({
      attempts,
      call: async (spec) => {
        const r = await callProviderOnce({
          ...params,
          provider: spec.provider as ConcreteProvider,
          tier: spec.tier,
          // an explicit model id belongs to the provider it was chosen for
          model: spec.provider === requested ? params.model : undefined,
        });
        r.text = stripEmoji(r.text);
        return r;
      },
      validate: (r) => validateText(r.text),
      timeoutMs: ATTEMPT_TIMEOUT_MS,
      totalBudgetMs: IS_SERVERLESS ? 55000 : undefined,
    });

    const failed = Array.from(
      new Set(out.attempts.filter((a) => !a.ok).map((a) => a.provider))
    );
    const result: LlmCallResult = {
      ...out.result,
      tier: out.spec.tier,
      attempts: out.attempts,
      failedOverFrom: failed.length ? failed : undefined,
      engineLabel: failed.length
        ? `${out.result.engineLabel} • สลับอัตโนมัติจาก ${failed.join(', ')}`
        : out.result.engineLabel,
    };
    logAiAttempts(out.attempts, result, params.batchId);
    if (useCache) writeLlmCache(key, result);
    return result;
  } catch (err) {
    if (err instanceof AllProvidersFailedError) {
      logAiAttempts(err.attempts, null, params.batchId);
    }
    throw err;
  }
}

function sanitizeJsonControlChars(src: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

export function extractStrictJson(rawText: string): any {
  const fencedMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cleaned = (fencedMatch ? fencedMatch[1] : rawText)
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const tryParse = (candidate: string): { ok: boolean; value?: any } => {
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch {
      try {
        return { ok: true, value: JSON.parse(sanitizeJsonControlChars(candidate)) };
      } catch {
        return { ok: false };
      }
    }
  };

  const direct = tryParse(cleaned);
  if (direct.ok) return direct.value;

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = tryParse(cleaned.slice(firstBrace, lastBrace + 1));
    if (sliced.ok) return sliced.value;
  }

  throw new Error('โมเดล AI ตอบกลับไม่ใช่รูปแบบ JSON ที่ถูกต้อง กรุณาลองสั่งงานอีกครั้ง');
}

// ============================================================================
// LIVE PROVIDER PING / CONNECTION VERIFICATION
// ============================================================================
export async function testProviderConnection(params: {
  provider: 'gemini' | 'claude' | 'deepseek' | 'openai' | 'openai_compatible';
  model?: string;
  apiKey?: string;
}) {
  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    apiKeyOverride: params.apiKey,
    failover: false,
    systemInstruction: 'You are an API connectivity verifier. Reply concisely in Thai.',
    messages: [
      {
        role: 'user',
        content: 'ยืนยันการเชื่อมต่อระบบ คมคิด by KOMKRIT สั้นๆ 1 ประโยค',
      },
    ],
  });

  return {
    ok: true,
    provider: res.provider,
    model: res.model,
    engineLabel: res.engineLabel,
    latencyMs: res.latencyMs,
    sampleReply: res.text,
  };
}

// ============================================================================
// REAL INTERACTIVE MULTI-MODEL CHAT (CLAUDE / DEEPSEEK / CHATGPT / GEMINI)
// ============================================================================
export async function chatWithRealModel(params: {
  sessionId: string;
  provider?: LlmProviderId;
  model?: string;
  message: string;
  useKnowledgeBase?: boolean;
}) {
  const userMsg = params.message?.trim();
  if (!userMsg) {
    throw new Error('กรุณาพิมพ์ข้อความสนทนา');
  }

  // Load recent history for this session
  const historyRows = db
    .prepare(
      'SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id ASC LIMIT 24'
    )
    .all(params.sessionId) as { role: 'user' | 'assistant'; content: string }[];

  let systemInstruction =
    'คุณคือผู้ช่วย AI อัจฉริยะประจำสตูดิโอ "คมคิด by KOMKRIT" (สโลแกน: คิดต่างอย่างสร้างสรรค์ เพื่อการศึกษา เพื่อสังคม เพื่ออนาคตที่ดีกว่า) ช่วยวิเคราะห์ วิจัย ร่างบทความ สคริปต์วิดีโอ และวางกลยุทธ์อย่างเฉียบคม แม่นยำ และนำไปใช้งานได้จริง';

  if (params.useKnowledgeBase !== false) {
    const kb = getActiveKnowledgeContext(userMsg);
    if (kb.length > 0) {
      const kbStr = kb
        .map((k, idx) => `[KB-${idx + 1}] ${k.title}: ${k.summary} — ${k.content}`)
        .join('\n');
      systemInstruction += `\n\nฐานความรู้ขององค์กร (Knowledge Base):\n${kbStr}`;
    }
  }

  const messages: ChatTurnMessage[] = [
    ...historyRows.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: userMsg },
  ];

  const llmRes = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages,
    temperature: 0.65,
  });

  const now = new Date().toISOString();
  const ins = db.prepare(
    `INSERT INTO ai_chat_messages (
      session_id, provider, model, role, content, reasoning, latency_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  ins.run(params.sessionId, llmRes.provider, llmRes.model, 'user', userMsg, '', 0, now);
  const assistantRow = ins.run(
    params.sessionId,
    llmRes.provider,
    llmRes.model,
    'assistant',
    llmRes.text,
    llmRes.reasoning || '',
    llmRes.latencyMs,
    now
  );

  return {
    id: Number(assistantRow.lastInsertRowid),
    sessionId: params.sessionId,
    provider: llmRes.provider,
    model: llmRes.model,
    engineLabel: llmRes.engineLabel,
    reply: llmRes.text,
    reasoning: llmRes.reasoning || '',
    latencyMs: llmRes.latencyMs,
    createdAt: now,
  };
}

// ============================================================================
// REAL GOOGLE FLOW DIRECTOR STORYBOARD GENERATOR (Powered by Real LLM)
// ============================================================================
export async function generateFlowStoryboardWithLlm(params: {
  title: string;
  concept: string;
  sceneCount?: number;
  aspectRatio?: '16:9' | '9:16';
  provider?: LlmProviderId;
  model?: string;
}) {
  const count = Math.min(5, Math.max(2, Number(params.sceneCount) || 3));
  const kb = getActiveKnowledgeContext(`${params.title} ${params.concept}`);
  const kbText = kb.map((k) => `- ${k.title}: ${k.summary}`).join('\n');

  const systemInstruction = `คุณคือ AI Film Director สำหรับระบบ Google Flow & Google Veo Filmmaking Studio ของ "คมคิด by KOMKRIT"
จงออกแบบ Storyboard ภาพยนตร์สั้นจำนวน ${count} ฉาก (Scenes) ที่มีความต่อเนื่องกันทั้งตัวละคร แสง สี และมุมกล้อง
โดยแต่ละฉากต้องมี:
- firstFramePrompt (ภาษาอังกฤษ ละเอียดระดับภาพถ่ายภาพยนตร์ สำหรับสร้างภาพ Keyframe ต้นฉากด้วยโมเดล Google Gemini Image ล่าสุด)
- lastFramePrompt (ภาษาอังกฤษ สำหรับภาพท้ายฉากเพื่อให้เกิด Smooth Transition หากต้องการ)
- videoMotionPrompt (ภาษาอังกฤษ ระบุการเคลื่อนกล้อง การขยับของตัวแบบ แสง และเสียงบรรยากาศ สำหรับส่งเข้า Google Veo / Google Flow Video)
- narrationThai (บทพากย์ภาษาไทยสำหรับโมเดล Google Gemini TTS ล่าสุด ความยาวกระชับพอดีกับเวลาฉาก)
ตอบกลับเป็น JSON เท่านั้น ห้ามมีข้อความอื่นนอก JSON`;

  const userPrompt = `ชื่อโปรเจกต์วิดีโอ: ${params.title}
แนวคิด / เนื้อหาหลัก: ${params.concept}
สัดส่วนภาพ: ${params.aspectRatio || '16:9'}
จำนวนฉาก: ${count} ฉาก
บริบทแบรนด์ คมคิด by KOMKRIT:
${kbText}

ตอบเป็น JSON รูปแบบนี้เท่านั้น:
{
  "scenes": [
    {
      "id": "scene-1",
      "sceneNumber": 1,
      "title": "ชื่อฉากภาษาไทย",
      "durationSec": 6,
      "firstFramePrompt": "Detailed cinematic English image prompt for start frame...",
      "lastFramePrompt": "Detailed cinematic English image prompt for end frame...",
      "videoMotionPrompt": "Detailed English Veo/Flow camera & motion prompt with ambient sound...",
      "narrationThai": "บทพากย์เสียงภาษาไทยของฉากนี้"
    }
  ]
}`;

  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: 'user', content: userPrompt }],
    temperature: 0.65,
    jsonMode: true,
  });

  const parsed = extractStrictJson(res.text);
  const rawScenes = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
  if (rawScenes.length === 0) {
    throw new Error('AI Director ไม่ได้สร้างรายการฉากกลับมา กรุณาลองใหม่อีกครั้ง');
  }

  const scenes = rawScenes.map((s: any, idx: number) => ({
    id: `scene-${idx + 1}-${Date.now()}`,
    sceneNumber: idx + 1,
    title: String(s.title || `ฉากที่ ${idx + 1}`),
    durationSec: Math.min(10, Math.max(4, Number(s.durationSec) || 6)),
    firstFramePrompt: String(s.firstFramePrompt || ''),
    lastFramePrompt: String(s.lastFramePrompt || ''),
    videoMotionPrompt: String(s.videoMotionPrompt || ''),
    narrationThai: String(s.narrationThai || ''),
    firstFrameUrl: '',
    lastFrameUrl: '',
    videoClipUrl: '',
    interactionId: '',
  }));

  return {
    engineLabel: res.engineLabel,
    scenes,
  };
}

/** Rejects truncated / hollow answers so the router switches provider instead of saving junk. */
function validateWorkflowText(text: string) {
  const parsed = extractStrictJson(text);
  const article = parsed?.scriptOutput?.fullArticleMarkdown;
  if (
    !parsed ||
    typeof parsed.ceoOutput !== 'object' ||
    typeof article !== 'string' ||
    article.trim().length < 200
  ) {
    throw new Error('ผลลัพธ์ไม่ครบ: ขาด ceoOutput หรือเนื้อหาบทความสั้นผิดปกติ');
  }
}

// ============================================================================
// REAL 8-AGENT MULTI-AGENT CONTENT CREATION WORKFLOW (100% REAL API — NO MOCKUP!)
// ============================================================================
export async function executeMultiAgentWorkflow(input: RunWorkflowInput) {
  const kbItems = input.kbItems && input.kbItems.length ? input.kbItems : getActiveKnowledgeContext(input.topic);
  const kbContextString = kbItems
    .map(
      (k, i) =>
        `[KB-${i + 1}] ${k.title}: ${k.summary} — ${k.content} (แหล่งอ้างอิง: ${k.source_ref})`
    )
    .join('\n');

  const categoryNames: Record<string, string> = {
    education: 'การศึกษา',
    innovation: 'นวัตกรรม',
    society: 'สังคม',
    international: 'ต่างประเทศ',
    career: 'อาชีพ & การพัฒนา',
    'ai-tech': 'AI & เทคโนโลยี',
    special: 'บทความพิเศษ',
  };
  const catLabel = categoryNames[input.category] || 'การศึกษา';

  const systemPrompt = `คุณคือระบบ Multi-Agent AI Content Creation Ecosystem ของ "คมคิด by KOMKRIT" (สโลแกน: "คิดต่างอย่างสร้างสรรค์ เพื่อการศึกษา เพื่อสังคม เพื่ออนาคตที่ดีกว่า")
ประมวลผลการทำงานจริงของทีม AI Agents ทั้งหมด (CEO Agent, 01 Research Agent, 02 Idea & Script Agent, 03 Content Design Agent, 04 Visual Creator Agent, 05 Video Production Agent สำหรับ Google Veo & Flow, 06 Audio Production Agent สำหรับ AI Speech TTS, 07 QA Agent 4 มิติ และ 08 Analytics & Omnichannel 8 ช่องทาง)
โดยยึดข้อมูลจากฐานความรู้ (Knowledge Base) ด้านล่างอย่างเคร่งครัด เนื้อหาบทความ (fullArticleMarkdown) ต้องเขียนฉบับเต็มอย่างละเอียด ลึกซึ้ง ใช้ Markdown หัวข้อ ## และ ### พร้อมข้อเสนอเชิงปฏิบัติจริง
ตอบกลับเป็น JSON Object ที่ถูกต้องตามโครงสร้างที่ระบุเท่านั้น ห้ามครอบข้อความอธิบายอื่น`;

  // STATIC prefix first (system prompt + schema + shared KB) so vendor prompt-caching can reuse it;
  // only the small per-item request varies.
  const schemaBlock = `จงส่งคืน JSON Object ที่มีโครงสร้างและชนิดข้อมูลครบทุกฟิลด์ดังนี้:
{
  "ceoOutput": {
    "goal": "string",
    "strategy": "string",
    "keyMessage": "string",
    "kpiTargets": ["string"],
    "agentAssignments": [{ "agent": "string", "mission": "string" }]
  },
  "researchOutput": {
    "deepInsights": ["string"],
    "keyFacts": ["string"],
    "trendAnalysis": "string",
    "references": ["string"],
    "kbSourcesUsed": ["string"]
  },
  "scriptOutput": {
    "titleSuggestions": ["string", "string", "string"],
    "selectedTitle": "string",
    "subtitle": "string",
    "excerpt": "string",
    "learningObjectives": ["string"],
    "fullArticleMarkdown": "Markdown บทความฉบับเต็มความยาวอย่างน้อย 4-6 หัวข้อย่อย",
    "videoScript": "สคริปต์วิดีโอความยาว 60 วินาที แบ่งช่วงเวลาชัดเจน",
    "socialHook": "string"
  },
  "designOutput": {
    "contentStructure": ["string"],
    "brandTone": "string",
    "mindMapNodes": {
      "center": "string",
      "branches": [{ "title": "string", "items": ["string", "string"] }]
    },
    "slideDeckOutline": [{ "slide": 1, "title": "string", "bullet": "string" }],
    "instructionalDesign": "string"
  },
  "visualOutput": {
    "imagePrompts": [
      { "platform": "Google Gemini Image (Auto-Latest)", "prompt": "Detailed English visual prompt..." },
      { "platform": "OpenAI Image (Auto-Latest)", "prompt": "Detailed English infographic/editorial prompt..." }
    ],
    "infographicHeadline": "string",
    "infographicSubpoints": ["string", "string", "string", "string"],
    "generatedSvgDataUrl": "",
    "recommendedTools": ["Google Gemini Image (Auto-Latest)", "OpenAI Image (Auto-Latest)"]
  },
  "videoOutput": {
    "duration": "string",
    "avatarStyle": "string",
    "scenes": [
      { "time": "00:00 - 00:10", "visual": "English/Thai Veo scene prompt", "dialogue": "string", "subtitle": "string", "bRoll": "string" }
    ],
    "recommendedTools": ["Google Flow", "Google Veo (Auto-Latest)", "Google Gemini Video (Auto-Latest)"]
  },
  "audioOutput": {
    "voiceTone": "string",
    "narrationScriptWithCues": "บทพากย์ภาษาไทยพร้อมผลิตเสียงด้วย AI Speech TTS",
    "bgmStyle": "string",
    "soundEffects": ["string"],
    "recommendedTools": ["Google Gemini TTS (Auto-Latest)", "ElevenLabs (Auto-Latest)", "OpenAI TTS (Auto-Latest)"]
  },
  "qaOutput": {
    "factCheckScore": 95,
    "factCheckNote": "string",
    "languageScore": 96,
    "languageNote": "string",
    "brandScore": 97,
    "brandNote": "string",
    "riskScore": 98,
    "riskNote": "string",
    "overallScore": 96,
    "verdict": "ผ่าน",
    "improvements": ["string"]
  },
  "analyticsOutput": {
    "predictedReach": "string",
    "predictedEngagement": "string",
    "targetLearnerFit": "string",
    "abHeadlines": ["string", "string"],
    "optimizationTips": ["string"]
  },
  "omnichannelOutput": {
    "youtube": { "title": "string", "description": "string", "tags": ["string"] },
    "facebook": { "post": "string", "engagementQuestion": "string" },
    "tiktok": { "hook": "string", "caption": "string", "hashtags": ["string"] },
    "lineOa": { "headline": "string", "broadcastMessage": "string" },
    "xTwitter": { "thread": ["string", "string"] },
    "instagram": { "carouselSlides": ["string"], "caption": "string" },
    "websiteBlog": { "slug": "string", "seoMeta": "string" },
    "emailNewsletter": { "subject": "string", "previewText": "string", "bodyIntro": "string" },
    "publishedChannels": []
  }
}`;

  const fullSystemPrompt = `${systemPrompt}

ฐานความรู้ (Knowledge Base):
${kbContextString}

${schemaBlock}`;

  const userPrompt = `หัวข้อโจทย์ (Topic): ${input.topic}
แหล่งที่มาไอเดีย (Input Source): ${input.inputSource}
หมวดหมู่: ${catLabel}
กลุ่มผู้เรียน/เป้าหมาย: ${input.targetAudience}
เสาหลักธุรกิจ (KOMKID 5-Pillar): ${input.businessPillar}
โหมดการทำงาน: ${input.flowMode}
${input.revisionNote ? `คำสั่งแก้ไขเพิ่มเติมจากผู้บริหาร (Human Approval Revision Note): ${input.revisionNote}` : ''}`;

  // Execute REAL API call. Automatic provider failover + output validation happen inside callRealLlm.
  const llmResult = await callRealLlm({
    provider: input.provider,
    model: input.model,
    systemInstruction: fullSystemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
    temperature: 0.6,
    jsonMode: true,
    tier: input.tier,
    cache: input.cache,
    cacheSystem: true,
    batchId: input.batchId,
    validate: validateWorkflowText,
  });

  const parsed = extractStrictJson(llmResult.text);

  // Optionally generate a REAL AI Image via Gemini Nano Banana 2.1 / DALL-E 3 if requested
  let generatedImageUrl = '';
  if (input.autoGenerateCoverImage) {
    const firstPrompt =
      parsed?.visualOutput?.imagePrompts?.[0]?.prompt ||
      `Editorial educational photography for "${input.topic}", modern Thai learning environment, deep navy blue and warm golden lighting, high resolution`;
    const imgAsset = await generateRealImage({
      prompt: firstPrompt,
      aspectRatio: '16:9',
    });
    generatedImageUrl = imgAsset.fileUrl;
  }

  const visualOut = {
    imagePrompts: Array.isArray(parsed.visualOutput?.imagePrompts)
      ? parsed.visualOutput.imagePrompts
      : [],
    infographicHeadline: parsed.visualOutput?.infographicHeadline || input.topic,
    infographicSubpoints: Array.isArray(parsed.visualOutput?.infographicSubpoints)
      ? parsed.visualOutput.infographicSubpoints
      : [],
    generatedSvgDataUrl: generatedImageUrl,
    generatedRealImageUrl: generatedImageUrl,
    recommendedTools: parsed.visualOutput?.recommendedTools || [
      'Google Gemini Image (Auto-Latest)',
      'OpenAI Image (Auto-Latest)',
    ],
  };

  return {
    meta: {
      provider: llmResult.provider,
      model: llmResult.model,
      tier: llmResult.tier || input.tier || 'standard',
      cacheHit: Boolean(llmResult.cacheHit),
      failedOver: Boolean(llmResult.failedOverFrom?.length),
      usage: llmResult.usage || { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
    },
    engineUsed: `${llmResult.engineLabel} • ${llmResult.latencyMs}ms`,
    ceoOutput: parsed.ceoOutput || {},
    researchOutput: parsed.researchOutput || {},
    scriptOutput: parsed.scriptOutput || {},
    designOutput: parsed.designOutput || {},
    visualOutput: visualOut,
    videoOutput: parsed.videoOutput || {},
    audioOutput: parsed.audioOutput || {},
    qaOutput: parsed.qaOutput || {},
    analyticsOutput: parsed.analyticsOutput || {},
    omnichannelOutput: {
      ...(parsed.omnichannelOutput || {}),
      publishedChannels: [],
    },
  };
}

// ============================================================================
// REAL AI ASSIST FOR POST CRUD EDITOR (NO MOCKUPS!)
// ============================================================================
export async function assistPostContent(params: {
  title: string;
  category: string;
  currentContent?: string;
  mode: 'generate_full' | 'polish' | 'generate_real_image';
  provider?: LlmProviderId;
  model?: string;
}) {
  const categoryNames: Record<string, string> = {
    education: 'การศึกษา',
    innovation: 'นวัตกรรม',
    society: 'สังคม',
    international: 'ต่างประเทศ',
    career: 'อาชีพ & การพัฒนา',
    'ai-tech': 'AI & การศึกษา',
    special: 'บทความพิเศษ',
  };
  const catLabel = categoryNames[params.category] || 'การศึกษา';

  // Real AI Image generation via Gemini Nano Banana 2.1 or OpenAI DALL-E 3 / GPT-Image-1
  if (params.mode === 'generate_real_image') {
    const prompt = `Editorial high-resolution cover photography illustrating "${
      params.title || 'Modern Thai Education & AI Innovation'
    }" in category ${catLabel}, warm inspiring atmosphere, deep navy blue and golden amber visual accents, clean composition, 16:9`;
    const asset = await generateRealImage({
      prompt,
      aspectRatio: '16:9',
    });
    return {
      coverImage: asset.fileUrl,
      engineUsed: `${asset.provider} (${asset.model})`,
    };
  }

  if (params.mode === 'polish' && params.currentContent?.trim()) {
    const res = await callRealLlm({
      provider: params.provider,
      model: params.model,
      systemInstruction:
        'คุณคือบรรณาธิการบริหารของ "คมคิด by KOMKRIT" จงเกลาและยกระดับบทความภาษาไทยให้สละสลวย ลึกซึ้ง น่าอ่าน มีโครงสร้าง Markdown ที่ชัดเจน ตอบเป็น JSON เท่านั้น: {"subtitle":"...","excerpt":"...","content":"...","tags":["..."]}',
      messages: [
        {
          role: 'user',
          content: `หัวข้อ: ${params.title}\nหมวดหมู่: ${catLabel}\nเนื้อหาเดิม:\n${params.currentContent}`,
        },
      ],
      temperature: 0.5,
      jsonMode: true,
    });
    const parsed = extractStrictJson(res.text);
    return {
      subtitle: parsed.subtitle || '',
      excerpt: parsed.excerpt || '',
      content: parsed.content || params.currentContent,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [catLabel, 'คมคิด by KOMKRIT'],
      engineUsed: res.engineLabel,
    };
  }

  const wf = await executeMultiAgentWorkflow({
    topic: params.title || 'แนวทางการพัฒนาการศึกษายุคใหม่',
    inputSource: 'ไอเดียจาก Komkrit',
    category: params.category || 'education',
    targetAudience: 'ผู้สนใจทั่วไปและบุคลากรทางการศึกษา',
    businessPillar: '1. VIEWS | ยอดวิว',
    flowMode: 'core_3agent',
    provider: params.provider,
    model: params.model,
  });

  return {
    subtitle: wf.scriptOutput.subtitle || '',
    excerpt: wf.scriptOutput.excerpt || '',
    content: wf.scriptOutput.fullArticleMarkdown || '',
    tags: [catLabel, 'คมคิด by KOMKRIT', 'คิดต่างอย่างสร้างสรรค์'],
    engineUsed: wf.engineUsed,
  };
}

// ============================================================================
// AI PROMPT DIRECTOR & EVALUATOR (CHAT / IDEA -> ASSESSMENT + FULL IMAGE/VDO PROMPT)
// ============================================================================
export async function evaluateAndBuildMediaPrompt(params: {
  target: 'image' | 'video';
  sessionId?: string;
  ideaText?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  provider?: LlmProviderId;
  model?: string;
}) {
  let conversationContext = '';
  if (params.sessionId) {
    const rows = db
      .prepare(
        'SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 14'
      )
      .all(params.sessionId) as { role: string; content: string }[];
    if (rows.length > 0) {
      conversationContext = rows
        .reverse()
        .map((r) => `${r.role === 'user' ? 'ผู้ดูแล' : 'AI'}: ${r.content}`)
        .join('\n');
    }
  }

  const idea = (params.ideaText || '').trim();
  if (!conversationContext && !idea) {
    throw new Error('กรุณาพิมพ์บอกสิ่งที่ต้องการสร้าง หรือคุยกับ AI ก่อนให้ประเมิน Prompt ครับ');
  }

  const isVideo = params.target === 'video';
  const defaultAspect = params.aspectRatio || '16:9';

  const systemInstruction = isVideo
    ? `คุณคือ Creative Video Director & Prompt Engineer ประจำสตูดิโอ "คมคิด by KOMKRIT"
หน้าที่ของคุณคือ:
1) ประเมินความต้องการของผู้ใช้จากบทสนทนาหรือไอเดียที่ให้มา อธิบายเป็นภาษาไทยที่อ่านเข้าใจง่าย สุภาพ เหมาะสำหรับผู้บริหาร/ผู้ใหญ่ (assessmentThai) ว่าคลิปนี้ควรเล่าภาพอย่างไรให้ดึงดูดและดูเป็นมืออาชีพ
2) สรุปภาพฉากวิดีโอที่จะสร้างเป็นภาษาไทยสั้นๆ ชัดเจน (visualSummaryThai)
3) เขียน Full Video Prompt ภาษาอังกฤษระดับภาพยนตร์ (fullPrompt) สำหรับส่งให้ Google Veo / Gemini Video Agent โดยระบุครบถ้วน: Subject, Action, Setting, Camera Movement (smooth dolly / tracking / cinematic pan), Lighting & Color Palette (warm inspiring light, deep navy & amber accents where appropriate), Ambient Sound & Pacing
4) แนะนำสัดส่วนภาพ (recommendedAspectRatio: "16:9" สำหรับเว็บ/YouTube หรือ "9:16" สำหรับคลิปสั้นมือถือ) และหัวข้อข่าวที่เข้ากับคลิปนี้ (suggestedPostTitle)
ตอบเป็น JSON เท่านั้นตามโครงสร้างนี้:
{
  "assessmentThai": "...",
  "visualSummaryThai": "...",
  "fullPrompt": "...",
  "recommendedAspectRatio": "${defaultAspect}",
  "suggestedPostTitle": "..."
}`
    : `คุณคือ Art Director & AI Image Prompt Engineer ประจำสตูดิโอ "คมคิด by KOMKRIT"
หน้าที่ของคุณคือ:
1) ประเมินความต้องการของผู้ใช้จากบทสนทนาหรือไอเดียที่ให้มา อธิบายเป็นภาษาไทยที่อ่านเข้าใจง่าย สุภาพ เหมาะสำหรับผู้บริหาร/ผู้ใหญ่ (assessmentThai) ว่าภาพนี้ควรจัดองค์ประกอบ โทนแสง และอารมณ์อย่างไรให้น่าเชื่อถือและดึงดูดสายตา
2) สรุปภาพที่จะได้เป็นภาษาไทยสั้นๆ ชัดเจน (visualSummaryThai)
3) เขียน Full Image Prompt ภาษาอังกฤษระดับมืออาชีพ (fullPrompt) สำหรับส่งให้ AI Image Agent (Google Gemini Image / OpenAI Image รุ่นล่าสุด) โดยระบุครบถ้วน: Main Subject, Environment, Composition, Lighting, Color Harmony, Camera Lens / Editorial Photography Style, High Detail, No gibberish text
4) แนะนำสัดส่วนภาพ (recommendedAspectRatio: "16:9", "1:1" หรือ "9:16") และหัวข้อข่าวที่เข้ากับภาพนี้ (suggestedPostTitle)
ตอบเป็น JSON เท่านั้นตามโครงสร้างนี้:
{
  "assessmentThai": "...",
  "visualSummaryThai": "...",
  "fullPrompt": "...",
  "recommendedAspectRatio": "${defaultAspect}",
  "suggestedPostTitle": "..."
}`;

  const userPayload = [
    conversationContext ? `บทสนทนาล่าสุดในห้องแชท:\n${conversationContext}` : '',
    idea ? `คำสั่ง/แนวคิดเพิ่มเติมจากผู้ดูแล:\n${idea}` : '',
    `สัดส่วนที่ต้องการเบื้องต้น: ${defaultAspect}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: 'user', content: userPayload }],
    temperature: 0.55,
    jsonMode: true,
  });

  const parsed = extractStrictJson(res.text);
  const recAspect = ['16:9', '9:16', '1:1'].includes(parsed.recommendedAspectRatio)
    ? parsed.recommendedAspectRatio
    : defaultAspect;

  return {
    target: params.target,
    assessmentThai:
      String(parsed.assessmentThai || '').trim() ||
      'AI ประเมินแนวคิดและออกแบบองค์ประกอบภาพระดับมืออาชีพให้เรียบร้อยแล้ว',
    visualSummaryThai:
      String(parsed.visualSummaryThai || '').trim() ||
      (isVideo ? 'วิดีโอคุณภาพสูงถ่ายทอดแนวคิดตามที่สนทนา' : 'ภาพประกอบข่าวคุณภาพสูงตามแนวคิดที่สนทนา'),
    fullPrompt: String(parsed.fullPrompt || '').trim(),
    recommendedAspectRatio: recAspect as '16:9' | '9:16' | '1:1',
    suggestedPostTitle: String(parsed.suggestedPostTitle || '').trim(),
    engineUsed: res.engineLabel,
  };
}

// ============================================================================
// AI NEWS & CONTENT WRITER DIRECTLY FROM CHAT CONVERSATION OR BRIEF
// ============================================================================
export async function draftContentFromChat(params: {
  sessionId?: string;
  ideaText?: string;
  contentFormat?: 'news' | 'article' | 'social_post';
  category?: string;
  provider?: LlmProviderId;
  model?: string;
}) {
  let conversationContext = '';
  if (params.sessionId) {
    const rows = db
      .prepare(
        'SELECT role, content FROM ai_chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 18'
      )
      .all(params.sessionId) as { role: string; content: string }[];
    if (rows.length > 0) {
      conversationContext = rows
        .reverse()
        .map((r) => `${r.role === 'user' ? 'ผู้ดูแล' : 'AI'}: ${r.content}`)
        .join('\n');
    }
  }

  const idea = (params.ideaText || '').trim();
  if (!conversationContext && !idea) {
    throw new Error('กรุณาพิมพ์หัวข้อข่าว/เนื้อหาที่ต้องการ หรือคุยกับ AI ก่อนสั่งเขียนข่าวครับ');
  }

  const kb = getActiveKnowledgeContext(idea || conversationContext.slice(-500));
  const kbStr =
    kb.length > 0
      ? kb.map((k, i) => `[KB-${i + 1}] ${k.title}: ${k.summary}`).join('\n')
      : '';

  const formatDesc =
    params.contentFormat === 'social_post'
      ? 'คอนเทนต์สั้นกระชับ น่าแชร์ อ่านจบไว เหมาะทั้งลงหน้าเว็บและโพสต์โซเชียล'
      : params.contentFormat === 'article'
      ? 'บทความวิเคราะห์ให้ความรู้ลึกซึ้ง อ่านเข้าใจง่าย มีหัวข้อย่อยชัดเจนในสไตล์ คมคิด by KOMKRIT'
      : 'ข่าวประชาสัมพันธ์ / ข่าวสารความรู้ที่น่าเชื่อถือ อ่านง่าย ชัดเจน พร้อมขึ้นหน้าเว็บไซต์';

  const systemInstruction = `คุณคือบรรณาธิการข่าวและนักเขียนคอนเทนต์มืออาชีพประจำเว็บไซต์ "คมคิด by KOMKRIT" (คิดต่างอย่างสร้างสรรค์)
จงเรียบเรียงเนื้อหาภาษาไทยคุณภาพสูงตามรูปแบบ "${formatDesc}" จากบทสนทนาหรือโจทย์ที่ได้รับ
${kbStr ? `\nข้อมูลอ้างอิงขององค์กร:\n${kbStr}\n` : ''}
กฎสำคัญ:
- ภาษาไทยสละสลวย อ่านง่าย ตัวอย่างชัดเจน ไม่ใช้ศัพท์เทคนิคเกินจำเป็น
- category ต้องเลือก 1 ค่าที่ตรงที่สุดจาก: "education", "innovation", "society", "international", "career", "ai-tech", "special"
- contentType เลือก "news" (ถ้าเป็นข่าวสาร/ประชาสัมพันธ์) หรือ "article" (ถ้าเป็นบทความความรู้/คอนเทนต์)
- suggestedImagePrompt เขียนเป็นภาษาอังกฤษละเอียดสำหรับใช้สั่ง AI สร้างภาพปกข่าวเรื่องนี้ในสัดส่วน 16:9
ตอบเป็น JSON เท่านั้น:
{
  "title": "พาดหัวข่าว/บทความคมชัด",
  "subtitle": "คำโปรยขยายความน่าสนใจ",
  "excerpt": "สรุปใจความสำคัญ 2-3 ประโยค",
  "category": "education",
  "contentType": "news",
  "content": "เนื้อหาข่าวหรือบทความฉบับเต็ม แบ่งย่อหน้าและหัวข้อย่อยให้อ่านสบายตา",
  "tags": ["คมคิด by KOMKRIT", "..."],
  "suggestedImagePrompt": "Editorial 16:9 cover photography..."
}`;

  const userPayload = [
    conversationContext ? `บทสนทนาในห้องแชท:\n${conversationContext}` : '',
    idea ? `โจทย์/คำสั่งเพิ่มเติม:\n${idea}` : '',
    params.category ? `หมวดหมู่ที่ต้องการ: ${params.category}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await callRealLlm({
    provider: params.provider,
    model: params.model,
    systemInstruction,
    messages: [{ role: 'user', content: userPayload }],
    temperature: 0.6,
    jsonMode: true,
  });

  const parsed = extractStrictJson(res.text);
  const validCategories = [
    'education',
    'innovation',
    'society',
    'international',
    'career',
    'ai-tech',
    'special',
  ];
  const category = validCategories.includes(parsed.category)
    ? parsed.category
    : params.category || 'education';

  return {
    title: String(parsed.title || 'ข่าวใหม่จาก คมคิด by KOMKRIT').trim(),
    subtitle: String(parsed.subtitle || '').trim(),
    excerpt: String(parsed.excerpt || '').trim(),
    category,
    contentType: parsed.contentType === 'article' ? 'article' : 'news',
    content: String(parsed.content || '').trim(),
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : ['คมคิด by KOMKRIT'],
    suggestedImagePrompt: String(parsed.suggestedImagePrompt || '').trim(),
    engineUsed: res.engineLabel,
  };
}
