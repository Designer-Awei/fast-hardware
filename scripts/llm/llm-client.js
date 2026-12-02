/**
 * @fileoverview 基于官方 OpenAI Node SDK (`openai`) 的统一多服务商 LLM 客户端。
 * - 支持任意 OpenAI 兼容端点（小米 MiMo、DeepSeek、阿里云百炼、智谱、Kimi、MiniMax、OpenRouter、OpenAI、Ollama 及自定义 BaseURL + API Key）
 * - 业务层静默处理思考参数（如 MiMo `thinking: { type: 'disabled' }`）与 `<think>...</think>` / `reasoning_content` 剥离
 * - 原生支持 SSE 流式输出、`/models` 自动发现、AbortSignal 中断与原生 `tools` / `tool_calls` 增量聚合
 */

'use strict';

const OpenAI = require('openai');
const { normalizeBaseUrl } = require('./provider-presets');

const DEFAULT_CHAT_MAX_TOKENS = 8192;
const LONG_OUTPUT_MAX_TOKENS = 32768;
const MAX_TOKENS_HARD_CAP = 32768;
const DEFAULT_CHAT_TIMEOUT_MS = 180000;
const DEFAULT_MODEL_SYNC_TIMEOUT_MS = 20000;

/**
 * 解析单次请求的 max_tokens。
 * @param {{ max_tokens?: number, maxTokens?: number, longOutput?: boolean }} [options]
 * @returns {number}
 */
function resolveMaxTokens(options = {}) {
  const explicit = typeof options.maxTokens === 'number' ? options.maxTokens : options.max_tokens;
  if (typeof explicit === 'number' && explicit > 0) {
    return Math.min(Math.floor(explicit), MAX_TOKENS_HARD_CAP);
  }
  if (options.longOutput === true) {
    return LONG_OUTPUT_MAX_TOKENS;
  }
  return DEFAULT_CHAT_MAX_TOKENS;
}

/**
 * 判断当前目标是否为小米 MiMo 端点。
 * @param {Record<string, any>} provider
 * @returns {boolean}
 */
function isMiMoEndpoint(provider) {
  const id = String(provider?.id || '').toLowerCase();
  const baseUrl = String(provider?.baseUrl || '').toLowerCase();
  return id === 'mimo' || baseUrl.includes('xiaomimimo.');
}

/**
 * 流式 `<think>...</think>` 剥离状态机，确保跨 chunk 的思考标签也不会泄漏到用户界面。
 * @returns {{ push: (chunk: string) => string, flush: () => string }}
 */
function createThinkTagStripper() {
  let inThink = false;
  let pending = '';
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';

  /**
   * @param {string} text
   * @param {string} tag
   * @returns {number}
   */
  function tailOverlapLen(text, tag) {
    const lower = text.toLowerCase();
    const maxCheck = Math.min(lower.length, tag.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  }

  /**
   * 喂入一段流式文本，返回可安全展示给用户的文本片段。
   * @param {string} chunk
   * @returns {string}
   */
  function push(chunk) {
    if (!chunk) return '';
    pending += String(chunk);
    let out = '';

    while (pending.length > 0) {
      if (!inThink) {
        const lower = pending.toLowerCase();
        const openIdx = lower.indexOf(OPEN_TAG);
        if (openIdx >= 0) {
          out += pending.slice(0, openIdx);
          pending = pending.slice(openIdx + OPEN_TAG.length);
          inThink = true;
          continue;
        }
        const keep = tailOverlapLen(pending, OPEN_TAG);
        if (keep > 0) {
          out += pending.slice(0, pending.length - keep);
          pending = pending.slice(pending.length - keep);
        } else {
          out += pending;
          pending = '';
        }
        break;
      } else {
        const lower = pending.toLowerCase();
        const closeIdx = lower.indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
          pending = pending.slice(closeIdx + CLOSE_TAG.length);
          inThink = false;
          pending = pending.replace(/^\s*\n/, '');
          continue;
        }
        const keep = tailOverlapLen(pending, CLOSE_TAG);
        pending = keep > 0 ? pending.slice(pending.length - keep) : '';
        break;
      }
    }

    return out;
  }

  /**
   * 冲刷流末尾缓冲内容。
   * @returns {string}
   */
  function flush() {
    if (inThink) {
      pending = '';
      inThink = false;
      return '';
    }
    const rest = pending;
    pending = '';
    return rest;
  }

  return { push, flush };
}

/**
 * 一次性剥离完整文本中的 `<think>...</think>` 思考块。
 * @param {string} text
 * @returns {string}
 */
function stripThinkBlocks(text) {
  const stripper = createThinkTagStripper();
  return `${stripper.push(String(text || ''))}${stripper.flush()}`.trim();
}

/**
 * 从兼容 OpenAI 的 message.content 提取纯文本。
 * @param {unknown} content
 * @returns {string}
 */
function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * 提取可读的 OpenAI SDK / HTTP 错误说明。
 * @param {any} error
 * @returns {{ message: string, statusCode?: number, errorType: string }}
 */
function formatSdkError(error) {
  const statusCode = typeof error?.status === 'number' ? error.status : undefined;
  const nestedMsg =
    typeof error?.error?.message === 'string'
      ? error.error.message.trim()
      : typeof error?.message === 'string'
        ? error.message.trim()
        : String(error || '未知错误');
  const code = error?.error?.code ?? error?.code ?? null;
  const errorType = String(error?.error?.type || error?.type || 'api_error');
  let friendly = nestedMsg;
  if (statusCode && !nestedMsg.includes(String(statusCode))) {
    friendly =
      code != null
        ? `API 请求失败 (${statusCode}): ${nestedMsg} (code: ${code})`
        : `API 请求失败 (${statusCode}): ${nestedMsg}`;
  }
  return { message: friendly, statusCode, errorType };
}

/**
 * 创建官方 OpenAI SDK 客户端实例。
 * @param {Record<string, any>} provider
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {OpenAI}
 */
function createOpenAIClient(provider, opts = {}) {
  const baseURL = normalizeBaseUrl(provider?.baseUrl);
  if (!baseURL) {
    throw new Error('尚未配置有效的 AI 接口地址（Base URL）');
  }
  const apiKey = String(provider?.apiKey || '').trim() || 'not-required';
  /** @type {Record<string, string>} */
  const defaultHeaders = {};
  if (String(provider?.id || '') === 'openrouter') {
    defaultHeaders['HTTP-Referer'] = 'https://github.com/Designer-Awei/fast-hardware';
    defaultHeaders['X-Title'] = 'Fast Hardware';
  }
  return new OpenAI({
    apiKey,
    baseURL,
    timeout: opts.timeoutMs || DEFAULT_CHAT_TIMEOUT_MS,
    maxRetries: 1,
    defaultHeaders
  });
}

/**
 * 拉取当前服务商的在线模型列表（优先官方 SDK `client.models.list()`，对非标代理自动回退原生 fetch）。
 * @param {Record<string, any>} provider
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Array<Record<string, any>>>}
 */
async function listProviderModels(provider, opts = {}) {
  const timeoutMs = opts.timeoutMs || DEFAULT_MODEL_SYNC_TIMEOUT_MS;
  const client = createOpenAIClient(provider, { timeoutMs });

  try {
    const page = await client.models.list({ signal: opts.signal });
    if (Array.isArray(page?.data)) {
      return page.data;
    }
    const collected = [];
    for await (const item of page) {
      collected.push(item);
    }
    return collected;
  } catch (sdkErr) {
    // 若明确为鉴权错误（401/403）则直接抛出，避免重复请求
    if (sdkErr?.status === 401 || sdkErr?.status === 403) {
      throw new Error(formatSdkError(sdkErr).message);
    }

    // 兜底兼容部分非标准中转站（返回 `{ models: [...] }` 或顶层数组）
    const baseURL = normalizeBaseUrl(provider?.baseUrl);
    /** @type {Record<string, string>} */
    const headers = { 'Content-Type': 'application/json' };
    if (String(provider?.apiKey || '').trim()) {
      headers.Authorization = `Bearer ${String(provider.apiKey).trim()}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`${baseURL}/models`, {
        method: 'GET',
        headers,
        signal: opts.signal || controller.signal
      });
      if (!resp.ok) {
        throw new Error(formatSdkError(sdkErr).message);
      }
      const json = await resp.json();
      if (Array.isArray(json?.data)) return json.data;
      if (Array.isArray(json?.models)) return json.models;
      if (Array.isArray(json)) return json;
      throw new Error(formatSdkError(sdkErr).message);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * 组装发送给官方 OpenAI SDK `chat.completions.create` 的请求体（业务层静默处理思考策略）。
 * @param {Record<string, any>} provider
 * @param {{
 *   messages: Array<any>,
 *   model: string,
 *   stream: boolean,
 *   temperature?: number,
 *   max_tokens?: number,
 *   maxTokens?: number,
 *   longOutput?: boolean,
 *   tools?: Array<any>,
 *   toolChoice?: any
 * }} params
 * @returns {Record<string, any>}
 */
function buildChatRequestBody(provider, params) {
  const temperature = typeof params.temperature === 'number' ? params.temperature : 0.7;
  /** @type {Record<string, any>} */
  const body = {
    model: String(params.model || '').trim(),
    messages: params.messages,
    stream: Boolean(params.stream),
    max_tokens: resolveMaxTokens(params),
    temperature
  };

  if (Array.isArray(params.tools) && params.tools.length > 0) {
    body.tools = params.tools;
    if (params.toolChoice !== undefined) {
      body.tool_choice = params.toolChoice;
    }
  }

  // 业务层静默处理思考参数：不暴露给儿童 UI，优先保障响应速度与输出干净
  if (isMiMoEndpoint(provider)) {
    body.thinking = { type: 'disabled' };
  }

  return body;
}

/**
 * 发起非流式对话请求（官方 OpenAI SDK，支持原生 tools）。
 * @param {Record<string, any>} provider
 * @param {{
 *   messages: Array<any>,
 *   model: string,
 *   temperature?: number,
 *   max_tokens?: number,
 *   maxTokens?: number,
 *   longOutput?: boolean,
 *   tools?: Array<any>,
 *   toolChoice?: any,
 *   signal?: AbortSignal,
 *   timeoutMs?: number
 * }} params
 * @returns {Promise<{
 *   success: boolean,
 *   content?: string,
 *   toolCalls?: Array<{ id: string, type: 'function', function: { name: string, arguments: string } }>,
 *   finishReason?: string|null,
 *   usage?: any,
 *   error?: string,
 *   statusCode?: number,
 *   errorType?: string
 * }>}
 */
async function chatCompletion(provider, params) {
  try {
    if (provider?.requiresApiKey && !String(provider?.apiKey || '').trim()) {
      return {
        success: false,
        error: `未配置 ${provider.name || 'AI 服务'} 的 API 密钥，请在「系统设置 → AI 模型服务」中配置`
      };
    }

    const client = createOpenAIClient(provider, { timeoutMs: params.timeoutMs || DEFAULT_CHAT_TIMEOUT_MS });
    const body = buildChatRequestBody(provider, { ...params, stream: false });
    const response = await client.chat.completions.create(/** @type {any} */ (body), {
      signal: params.signal
    });

    const choice = response?.choices?.[0];
    const msg = choice?.message || {};
    const rawContent = extractTextFromContent(msg.content);
    const cleanedContent = stripThinkBlocks(rawContent);
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    return {
      success: true,
      content: cleanedContent || (toolCalls.length > 0 ? '' : '无响应内容'),
      toolCalls,
      finishReason: choice?.finish_reason || null,
      usage: response?.usage || null
    };
  } catch (error) {
    const formatted = formatSdkError(error);
    return {
      success: false,
      error: formatted.message,
      statusCode: formatted.statusCode,
      errorType: formatted.errorType
    };
  }
}

/**
 * 发起流式 SSE 对话请求（官方 OpenAI SDK，自动过滤思考内容并完整聚合原生 tool_calls）。
 * @param {Record<string, any>} provider
 * @param {{
 *   messages: Array<any>,
 *   model: string,
 *   temperature?: number,
 *   max_tokens?: number,
 *   maxTokens?: number,
 *   longOutput?: boolean,
 *   tools?: Array<any>,
 *   toolChoice?: any,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   onDelta?: (delta: string) => void
 * }} params
 * @returns {Promise<{
 *   success: boolean,
 *   content?: string,
 *   toolCalls?: Array<{ id: string, type: 'function', function: { name: string, arguments: string } }>,
 *   finishReason?: string|null,
 *   usage?: any,
 *   error?: string,
 *   statusCode?: number,
 *   errorType?: string
 * }>}
 */
async function chatCompletionStream(provider, params) {
  try {
    if (provider?.requiresApiKey && !String(provider?.apiKey || '').trim()) {
      return {
        success: false,
        error: `未配置 ${provider.name || 'AI 服务'} 的 API 密钥，请在「系统设置 → AI 模型服务」中配置`
      };
    }

    const client = createOpenAIClient(provider, { timeoutMs: params.timeoutMs || DEFAULT_CHAT_TIMEOUT_MS });
    const body = buildChatRequestBody(provider, { ...params, stream: true });
    const stream = await client.chat.completions.create(/** @type {any} */ (body), {
      signal: params.signal
    });

    const stripper = createThinkTagStripper();
    let fullContent = '';
    let finishReason = null;
    let usage = null;
    /** @type {Map<number, { id: string, type: 'function', function: { name: string, arguments: string } }>} */
    const toolCallsByIndex = new Map();

    for await (const chunk of stream) {
      if (chunk?.usage) {
        usage = chunk.usage;
      }
      const choice = chunk?.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      const delta = choice.delta || {};

      // 仅透出用户可见正文，完全忽略 reasoning_content / reasoning，并剥离 <think> 块
      const rawPiece = extractTextFromContent(delta.content);
      if (rawPiece) {
        const visiblePiece = stripper.push(rawPiece);
        if (visiblePiece) {
          fullContent += visiblePiece;
          if (typeof params.onDelta === 'function') {
            params.onDelta(visiblePiece);
          }
        }
      }

      // 聚合原生 tool_calls 流式增量（供现代 Skills 引擎直接使用）
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : toolCallsByIndex.size;
          if (!toolCallsByIndex.has(idx)) {
            toolCallsByIndex.set(idx, {
              id: String(tc.id || `call_${idx + 1}`),
              type: 'function',
              function: { name: '', arguments: '' }
            });
          }
          const entry = toolCallsByIndex.get(idx);
          if (tc.id) entry.id = String(tc.id);
          if (tc.function?.name) entry.function.name += String(tc.function.name);
          if (tc.function?.arguments) entry.function.arguments += String(tc.function.arguments);
        }
      }
    }

    const tail = stripper.flush();
    if (tail) {
      fullContent += tail;
      if (typeof params.onDelta === 'function') {
        params.onDelta(tail);
      }
    }

    const toolCalls = Array.from(toolCallsByIndex.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
    const trimmed = fullContent.trim();

    return {
      success: true,
      content: trimmed || (toolCalls.length > 0 ? '' : '无响应内容'),
      toolCalls,
      finishReason,
      usage
    };
  } catch (error) {
    const formatted = formatSdkError(error);
    return {
      success: false,
      error: formatted.message,
      statusCode: formatted.statusCode,
      errorType: formatted.errorType
    };
  }
}

/**
 * 测试服务商连通性并尝试拉取模型列表；若中转站未实现 `/models` 但提供了手动模型 ID，则回退轻探测。
 * @param {Record<string, any>} provider
 * @returns {Promise<{ success: boolean, modelsCount: number, rawModels: Array<any>, usedFallbackProbe?: boolean, message: string, error?: string }>}
 */
async function testProviderConnection(provider) {
  const baseURL = normalizeBaseUrl(provider?.baseUrl);
  if (!baseURL) {
    return { success: false, modelsCount: 0, rawModels: [], message: '', error: '请先填写接口地址（Base URL）' };
  }
  if (provider?.requiresApiKey && !String(provider?.apiKey || '').trim()) {
    return { success: false, modelsCount: 0, rawModels: [], message: '', error: '请先填写 API 密钥' };
  }

  try {
    const rawModels = await listProviderModels(provider, { timeoutMs: DEFAULT_MODEL_SYNC_TIMEOUT_MS });
    return {
      success: true,
      modelsCount: rawModels.length,
      rawModels,
      message: `连接成功，已获取 ${rawModels.length} 个模型`
    };
  } catch (listErr) {
    const manualList = Array.isArray(provider?.manualModels) ? provider.manualModels : [];
    const probeModel = manualList[0] || String(provider?.defaultModel || '').trim();
    if (!probeModel) {
      return {
        success: false,
        modelsCount: 0,
        rawModels: [],
        message: '',
        error: `连接失败：${listErr?.message || String(listErr)}（若该网关不支持 /models，可在下方「手动指定模型 ID」填入模型名后再试）`
      };
    }

    const probe = await chatCompletion(provider, {
      model: probeModel,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 4,
      temperature: 0,
      timeoutMs: DEFAULT_MODEL_SYNC_TIMEOUT_MS
    });
    if (probe.success) {
      return {
        success: true,
        modelsCount: manualList.length || 1,
        rawModels: manualList.map((id) => ({ id })),
        usedFallbackProbe: true,
        message: `对话接口连通成功（服务端未开放 /models，已使用手动模型 ${probeModel}）`
      };
    }
    return {
      success: false,
      modelsCount: 0,
      rawModels: [],
      message: '',
      error: probe.error || listErr?.message || '连接测试失败'
    };
  }
}

module.exports = {
  DEFAULT_CHAT_MAX_TOKENS,
  LONG_OUTPUT_MAX_TOKENS,
  MAX_TOKENS_HARD_CAP,
  resolveMaxTokens,
  createThinkTagStripper,
  stripThinkBlocks,
  extractTextFromContent,
  createOpenAIClient,
  listProviderModels,
  chatCompletion,
  chatCompletionStream,
  testProviderConnection
};
