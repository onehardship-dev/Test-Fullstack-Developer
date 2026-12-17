import crypto from 'node:crypto';
import type { AppDatabase } from '../db/database.js';
import type { TaskPlan, TokenCallLog } from '../types.js';
import { maskPhonesInText } from '../core/phoneMasker.js';

interface InMemoryModelConfig {
  baseUrl: string | null;
  model: string | null;
  apiKey: string | null;
}

export interface SafeModelSettings {
  mode: 'live' | 'mock';
  configured: boolean;
  base_url: string;
  provider_host: string;
  model: string;
  masked_key: string;
}

export interface LlmChatRequest {
  task_id: string;
  turn: number;
  agent: string;
  subtask_id: string;
  purpose: string;
  system_prompt: string;
  user_prompt: string;
  max_tokens: number;
  remaining_token_budget?: number;
  remaining_model_calls?: number;
  budget_warning_mode?: boolean;
  temperature?: number;
  json_mode?: boolean;
  max_retries?: number;
  nowIso: string;
  mockResponder: () => string;
}

export interface LlmChatResult {
  content: string;
  tokens_used: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  usage_source: 'provider' | 'estimated';
  mode: 'live' | 'mock';
  fallback_used: boolean;
  budget_capped?: boolean;
  call_ids: string[];
}

function maskApiKey(key: string | null): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

function extractHost(baseUrl: string | null): string {
  if (!baseUrl) return 'mock.local';
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'invalid-host';
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.8));
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

type ProviderProtocol = 'openai_compat' | 'gemini_interactions';

interface ResolvedEndpoints {
  protocol: ProviderProtocol;
  host: string;
  modelsUrl: string;
  chatUrl: string;
  fallbackOpenAiChatUrl?: string;
}

function resolveProviderEndpoints(rawBaseUrl: string): ResolvedEndpoints {
  const clean = normalizeBaseUrl(rawBaseUrl);
  const parsed = new URL(clean);
  const host = parsed.host;
  const pathname = parsed.pathname.replace(/\/+$/, '');

  if (host === 'generativelanguage.googleapis.com') {
    if (pathname.endsWith('/interactions')) {
      const apiRoot = `${parsed.origin}${pathname.replace(/\/interactions$/, '')}`;
      return {
        protocol: 'gemini_interactions',
        host,
        modelsUrl: `${apiRoot}/models`,
        chatUrl: clean,
        fallbackOpenAiChatUrl: `${apiRoot}/openai/chat/completions`
      };
    }
    if (pathname.endsWith('/openai/chat/completions')) {
      const openaiRoot = `${parsed.origin}${pathname.replace(/\/chat\/completions$/, '')}`;
      return {
        protocol: 'openai_compat',
        host,
        modelsUrl: `${openaiRoot}/models`,
        chatUrl: clean
      };
    }
    if (pathname.endsWith('/openai')) {
      return {
        protocol: 'openai_compat',
        host,
        modelsUrl: `${clean}/models`,
        chatUrl: `${clean}/chat/completions`
      };
    }
    const baseVersion = pathname.replace(/\/models$/, '') || '/v1beta';
    const openaiRoot = `${parsed.origin}${baseVersion}/openai`;
    return {
      protocol: 'openai_compat',
      host,
      modelsUrl: `${openaiRoot}/models`,
      chatUrl: `${openaiRoot}/chat/completions`
    };
  }

  if (pathname.endsWith('/chat/completions')) {
    const root = `${parsed.origin}${pathname.replace(/\/chat\/completions$/, '')}`;
    return {
      protocol: 'openai_compat',
      host,
      modelsUrl: `${root}/models`,
      chatUrl: clean
    };
  }

  return {
    protocol: 'openai_compat',
    host,
    modelsUrl: `${clean}/models`,
    chatUrl: `${clean}/chat/completions`
  };
}

function parseGeminiInteractionResponse(data: Record<string, unknown>): {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
} {
  let text = '';
  if (Array.isArray(data.outputs)) {
    text = data.outputs
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === 'string') return obj.text;
        if (obj.content && typeof obj.content === 'string') return obj.content;
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  } else if (typeof data.output_text === 'string') {
    text = data.output_text.trim();
  } else if (Array.isArray(data.candidates)) {
    const first = data.candidates[0] as { content?: { parts?: Array<{ text?: string }> } } | undefined;
    text = (first?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim();
  }

  const usage = (data.usage ?? data.usageMetadata) as Record<string, unknown> | undefined;
  const inRaw = usage?.total_input_tokens ?? usage?.input_tokens ?? usage?.promptTokenCount;
  const outRaw = usage?.total_output_tokens ?? usage?.output_tokens ?? usage?.candidatesTokenCount;
  const cachedRaw =
    usage?.total_cached_tokens ?? usage?.cached_tokens ?? usage?.cachedContentTokenCount;

  return {
    text,
    inputTokens: typeof inRaw === 'number' ? inRaw : undefined,
    outputTokens: typeof outRaw === 'number' ? outRaw : undefined,
    cachedTokens: typeof cachedRaw === 'number' ? cachedRaw : 0
  };
}

/**
 * Unified LLM Gateway & Token Meter.
 * Security invariant: API Key is strictly stored in process RAM only — never written to
 * DB, files, logs, error responses, or exported JSON.
 */
export class UnifiedLlmGateway {
  private config: InMemoryModelConfig = {
    baseUrl: null,
    model: null,
    apiKey: null
  };

  constructor(private readonly db: AppDatabase) {}

  public setSettings(input: { base_url: string; model: string; api_key?: string }): SafeModelSettings {
    const cleanUrl = normalizeBaseUrl(input.base_url);
    const cleanModel = input.model.trim();
    if (!cleanUrl || !cleanModel) {
      throw new Error('Base URL và tên model không được để trống.');
    }
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Base URL phải dùng http:// hoặc https://');
      }
    } catch {
      throw new Error('Base URL không hợp lệ.');
    }

    this.config.baseUrl = cleanUrl;
    this.config.model = cleanModel;
    if (typeof input.api_key === 'string' && input.api_key.trim().length > 0) {
      this.config.apiKey = input.api_key.trim();
    }
    return this.getSafeSettings();
  }

  public clearKey(): SafeModelSettings {
    this.config = { baseUrl: null, model: null, apiKey: null };
    return this.getSafeSettings();
  }

  public getSafeSettings(): SafeModelSettings {
    const isLive = Boolean(this.config.baseUrl && this.config.model && this.config.apiKey);
    return {
      mode: isLive ? 'live' : 'mock',
      configured: isLive,
      base_url: this.config.baseUrl ?? '',
      provider_host: isLive ? extractHost(this.config.baseUrl) : 'mock.local',
      model: this.config.model ?? 'mock-deterministic-v1',
      masked_key: maskApiKey(this.config.apiKey)
    };
  }

  public isLiveMode(): boolean {
    return Boolean(this.config.baseUrl && this.config.model && this.config.apiKey);
  }

  public async testConnection(override?: {
    base_url?: string;
    model?: string;
    api_key?: string;
  }): Promise<{ ok: boolean; status: number; message: string; provider_host: string }> {
    const baseUrl = normalizeBaseUrl(override?.base_url ?? this.config.baseUrl ?? '');
    const apiKey = (override?.api_key ?? this.config.apiKey ?? '').trim();
    const model = (override?.model ?? this.config.model ?? '').trim();

    if (!baseUrl || !apiKey || !model) {
      return {
        ok: false,
        status: 400,
        message: 'Vui lòng nhập đầy đủ Base URL, tên model và API Key.',
        provider_host: extractHost(baseUrl || null)
      };
    }

    let endpoints: ResolvedEndpoints;
    try {
      endpoints = resolveProviderEndpoints(baseUrl);
    } catch {
      return {
        ok: false,
        status: 400,
        message: 'Base URL không hợp lệ.',
        provider_host: extractHost(baseUrl || null)
      };
    }

    const { host } = endpoints;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      const headers: Record<string, string> =
        endpoints.protocol === 'gemini_interactions'
          ? { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' }
          : { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

      const res = await fetch(endpoints.modelsUrl, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
      clearTimeout(timer);

      if (res.ok) {
        let modelHint = '';
        if (endpoints.protocol === 'openai_compat') {
          const listBody = (await res.json().catch(() => null)) as {
            data?: Array<{ id?: string }>;
          } | null;
          const ids = (listBody?.data ?? [])
            .map((m) => (typeof m.id === 'string' ? m.id : ''))
            .filter(Boolean);
          if (ids.length > 0) {
            const exact = ids.includes(model);
            const loose = ids.some(
              (id) => id === model || id.endsWith(`/${model}`) || id.endsWith(`:${model}`)
            );
            if (!exact && !loose) {
              modelHint = ` Cảnh báo: model "${model}" không thấy trong danh sách provider (ví dụ gần: ${ids
                .slice(0, 3)
                .join(', ')}). Kiểm tra lại tên model cho đúng Base URL.`;
            }
          }
        }
        return {
          ok: true,
          status: res.status,
          message: `Kết nối thành công tới ${host} (${endpoints.protocol === 'gemini_interactions' ? 'Gemini Interactions' : 'OpenAI-compatible'} · model: ${model}).${modelHint}`,
          provider_host: host
        };
      }
      const errBody = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      const safeDetail = errBody?.error?.message
        ? ` — ${maskPhonesInText(String(errBody.error.message).replaceAll(apiKey, '***')).slice(0, 140)}`
        : '';

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          message: `Xác thực thất bại tại ${host} (HTTP ${res.status})${safeDetail}. Kiểm tra lại API Key.`,
          provider_host: host
        };
      }
      return {
        ok: false,
        status: res.status,
        message: `Endpoint ${host} trả về HTTP ${res.status}${safeDetail}. Kiểm tra lại Base URL.`,
        provider_host: host
      };
    } catch {
      clearTimeout(timer);
      return {
        ok: false,
        status: 503,
        message: `Không thể kết nối tới ${host} (timeout hoặc lỗi mạng).`,
        provider_host: host
      };
    }
  }

  private async recordCall(entry: TokenCallLog): Promise<void> {
    await this.db.run(
      `INSERT INTO token_logs
       (call_id, task_id, turn, agent, subtask_id, purpose, input_tokens, cached_input_tokens,
        output_tokens, usage_source, retry_of, latency_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.call_id,
        entry.task_id,
        entry.turn,
        entry.agent,
        entry.subtask_id,
        entry.purpose,
        entry.input_tokens,
        entry.cached_input_tokens,
        entry.output_tokens,
        entry.usage_source,
        entry.retry_of,
        entry.latency_ms,
        entry.created_at
      ]
    );
  }

  public async chat(req: LlmChatRequest): Promise<LlmChatResult> {
    const safeSystem = maskPhonesInText(req.system_prompt);
    const safeUser = maskPhonesInText(req.user_prompt);

    const tokenBudgetExceeded =
      typeof req.remaining_token_budget === 'number' && req.remaining_token_budget < 60;
    const callBudgetExceeded =
      typeof req.remaining_model_calls === 'number' && req.remaining_model_calls <= 0;

    if (tokenBudgetExceeded || callBudgetExceeded) {
      const content = maskPhonesInText(req.mockResponder());
      return {
        content,
        tokens_used: 0,
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        usage_source: 'estimated',
        mode: this.isLiveMode() ? 'live' : 'mock',
        fallback_used: true,
        budget_capped: true,
        call_ids: []
      };
    }

    const cappedRequestMaxTokens = req.budget_warning_mode
      ? Math.min(req.max_tokens, 110)
      : req.max_tokens;

    if (!this.isLiveMode()) {
      const t0 = Date.now();
      const content = maskPhonesInText(req.mockResponder());
      const latency = Math.max(8, Date.now() - t0);
      const inputTokens = estimateTokens(safeSystem + '\n' + safeUser);
      const outputTokens = estimateTokens(content);
      const callId = `c_${crypto.randomBytes(4).toString('hex')}`;

      await this.recordCall({
        call_id: callId,
        task_id: req.task_id,
        turn: req.turn,
        agent: req.agent,
        subtask_id: req.subtask_id,
        purpose: req.purpose,
        input_tokens: inputTokens,
        cached_input_tokens: 0,
        output_tokens: outputTokens,
        usage_source: 'estimated',
        retry_of: null,
        latency_ms: latency,
        created_at: req.nowIso
      });

      return {
        content,
        tokens_used: inputTokens + outputTokens,
        input_tokens: inputTokens,
        cached_input_tokens: 0,
        output_tokens: outputTokens,
        usage_source: 'estimated',
        mode: 'mock',
        fallback_used: false,
        call_ids: [callId]
      };
    }

    const maxAttempts = 1 + (req.max_retries ?? 1);
    const callIds: string[] = [];
    let firstCallId: string | null = null;
    let totalIn = 0;
    let totalCached = 0;
    let totalOut = 0;
    let disableJsonMode = false;

    const endpoints = resolveProviderEndpoints(this.config.baseUrl!);
    let useGeminiFallbackOpenAi = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const callId = `c_${crypto.randomBytes(4).toString('hex')}`;
      callIds.push(callId);
      const retryOf = attempt === 0 ? null : firstCallId;
      if (attempt === 0) firstCallId = callId;

      const t0 = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);

      try {
        const effectiveMaxTokens =
          typeof req.remaining_token_budget === 'number'
            ? Math.max(48, Math.min(cappedRequestMaxTokens, req.remaining_token_budget))
            : cappedRequestMaxTokens;

        const callGeminiInteractions =
          endpoints.protocol === 'gemini_interactions' && !useGeminiFallbackOpenAi;

        let res: Response;
        if (callGeminiInteractions) {
          const interactionBody: Record<string, unknown> = {
            model: this.config.model,
            system_instruction: safeSystem,
            input: safeUser,
            generation_config: {
              max_output_tokens: effectiveMaxTokens,
              temperature: req.temperature ?? 0.2
            }
          };
          res = await fetch(endpoints.chatUrl, {
            method: 'POST',
            headers: {
              'x-goog-api-key': this.config.apiKey!,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(interactionBody),
            signal: controller.signal
          });
        } else {
          const body: Record<string, unknown> = {
            model: this.config.model,
            messages: [
              { role: 'system', content: safeSystem },
              { role: 'user', content: safeUser }
            ],
            max_tokens: effectiveMaxTokens,
            temperature: req.temperature ?? 0.2
          };
          if (req.json_mode && !disableJsonMode) {
            body.response_format = { type: 'json_object' };
          }
          const targetUrl =
            useGeminiFallbackOpenAi && endpoints.fallbackOpenAiChatUrl
              ? endpoints.fallbackOpenAiChatUrl
              : endpoints.chatUrl;
          res = await fetch(targetUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.config.apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(body),
            signal: controller.signal
          });
        }
        clearTimeout(timer);
        const latency = Date.now() - t0;

        if (!res.ok) {
          if (callGeminiInteractions && endpoints.fallbackOpenAiChatUrl) {
            useGeminiFallbackOpenAi = true;
          } else if (res.status === 400 && req.json_mode && !disableJsonMode) {
            disableJsonMode = true;
          }
          const estIn = estimateTokens(safeSystem + '\n' + safeUser);
          await this.recordCall({
            call_id: callId,
            task_id: req.task_id,
            turn: req.turn,
            agent: req.agent,
            subtask_id: req.subtask_id,
            purpose: `${req.purpose}_http_${res.status}`,
            input_tokens: estIn,
            cached_input_tokens: 0,
            output_tokens: 0,
            usage_source: 'estimated',
            retry_of: retryOf,
            latency_ms: latency,
            created_at: req.nowIso
          });
          totalIn += estIn;
          continue;
        }

        const rawJson = (await res.json()) as Record<string, unknown>;
        let rawContent = '';
        let providerIn: number | undefined;
        let providerOut: number | undefined;
        let cachedTok = 0;

        if (callGeminiInteractions) {
          const parsedGemini = parseGeminiInteractionResponse(rawJson);
          rawContent = parsedGemini.text;
          providerIn = parsedGemini.inputTokens;
          providerOut = parsedGemini.outputTokens;
          cachedTok = parsedGemini.cachedTokens ?? 0;
        } else {
          const data = rawJson as {
            choices?: Array<{ message?: { content?: string } }>;
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              prompt_tokens_details?: { cached_tokens?: number };
            };
          };
          rawContent = data.choices?.[0]?.message?.content ?? '';
          providerIn = data.usage?.prompt_tokens;
          providerOut = data.usage?.completion_tokens;
          cachedTok = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        }

        const safeContent = maskPhonesInText(rawContent.trim());
        const hasProviderUsage = typeof providerIn === 'number' && typeof providerOut === 'number';

        const inTok = hasProviderUsage
          ? (providerIn as number)
          : estimateTokens(safeSystem + '\n' + safeUser);
        const outTok = hasProviderUsage ? (providerOut as number) : estimateTokens(safeContent);
        const usageSource: 'provider' | 'estimated' = hasProviderUsage ? 'provider' : 'estimated';

        await this.recordCall({
          call_id: callId,
          task_id: req.task_id,
          turn: req.turn,
          agent: req.agent,
          subtask_id: req.subtask_id,
          purpose: req.purpose,
          input_tokens: inTok,
          cached_input_tokens: cachedTok,
          output_tokens: outTok,
          usage_source: usageSource,
          retry_of: retryOf,
          latency_ms: latency,
          created_at: req.nowIso
        });

        totalIn += inTok;
        totalCached += cachedTok;
        totalOut += outTok;

        if (safeContent) {
          return {
            content: safeContent,
            tokens_used: totalIn + totalOut,
            input_tokens: totalIn,
            cached_input_tokens: totalCached,
            output_tokens: totalOut,
            usage_source: usageSource,
            mode: 'live',
            fallback_used: false,
            call_ids: callIds
          };
        }
      } catch {
        clearTimeout(timer);
        const latency = Date.now() - t0;
        const estIn = estimateTokens(safeSystem + '\n' + safeUser);
        await this.recordCall({
          call_id: callId,
          task_id: req.task_id,
          turn: req.turn,
          agent: req.agent,
          subtask_id: req.subtask_id,
          purpose: `${req.purpose}_error`,
          input_tokens: estIn,
          cached_input_tokens: 0,
          output_tokens: 0,
          usage_source: 'estimated',
          retry_of: retryOf,
          latency_ms: latency,
          created_at: req.nowIso
        });
        totalIn += estIn;
      }
    }

    const fallback = maskPhonesInText(req.mockResponder());
    return {
      content: fallback,
      tokens_used: totalIn + totalOut,
      input_tokens: totalIn,
      cached_input_tokens: totalCached,
      output_tokens: totalOut,
      usage_source: 'estimated',
      mode: 'live',
      fallback_used: true,
      call_ids: callIds
    };
  }

  public async listTokenCalls(taskId?: string): Promise<TokenCallLog[]> {
    const rows = taskId
      ? await this.db.all<TokenCallLog>(
          'SELECT * FROM token_logs WHERE task_id = ? ORDER BY created_at ASC',
          [taskId]
        )
      : await this.db.all<TokenCallLog>('SELECT * FROM token_logs ORDER BY created_at ASC');
    return rows.map((r) => ({
      ...r,
      turn: Number(r.turn),
      input_tokens: Number(r.input_tokens),
      cached_input_tokens: Number(r.cached_input_tokens),
      output_tokens: Number(r.output_tokens),
      latency_ms: Number(r.latency_ms)
    }));
  }

  public async exportEvaluationLog(runId: string): Promise<{
    run_id: string;
    model: string;
    provider_host: string;
    summary: {
      total_tasks: number;
      total_calls: number;
      total_input_tokens: number;
      total_cached_input_tokens: number;
      total_output_tokens: number;
      total_tokens: number;
      code_only_tasks: number;
      hybrid_tasks: number;
    };
    tasks: Array<{
      task_id: string;
      duration_ms: number;
      plan: Record<string, unknown> | null;
      subtasks: Array<{
        id: string;
        agent: string;
        kind: 'code' | 'llm';
        status: string;
        tokens_used: number;
        token_budget: number;
        duration_ms: number;
        note: string | null;
      }>;
      calls: Array<{
        call_id: string;
        turn: number;
        agent: string;
        subtask_id: string;
        purpose: string;
        input_tokens: number;
        cached_input_tokens: number;
        output_tokens: number;
        usage_source: 'provider' | 'estimated';
        retry_of: string | null;
        latency_ms: number;
      }>;
      totals: {
        calls: number;
        input_tokens: number;
        cached_input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        budget_cap: number;
        budget_used_pct: number;
      };
    }>;
  }> {
    const settings = this.getSafeSettings();

    const planRows = await this.db.all<{
      plan_id: string;
      task_id: string;
      turn: number;
      duration_ms: number;
      plan_json: string;
      created_at: string;
    }>('SELECT * FROM task_plans ORDER BY created_at ASC');

    const callRows = await this.listTokenCalls();

    const taskIds = Array.from(
      new Set([...planRows.map((p) => p.task_id), ...callRows.map((c) => c.task_id)])
    );

    const tasks = taskIds.map((taskId) => {
      const taskPlans = planRows.filter((p) => p.task_id === taskId);
      const latestPlanRow = taskPlans[taskPlans.length - 1];
      const latestPlan = latestPlanRow ? (JSON.parse(latestPlanRow.plan_json) as TaskPlan) : null;
      const durationMs = taskPlans.reduce((sum, p) => sum + Number(p.duration_ms), 0);

      const taskCalls = callRows
        .filter((c) => c.task_id === taskId)
        .map((c) => ({
          call_id: c.call_id,
          turn: c.turn,
          agent: c.agent,
          subtask_id: c.subtask_id,
          purpose: c.purpose,
          input_tokens: c.input_tokens,
          cached_input_tokens: c.cached_input_tokens,
          output_tokens: c.output_tokens,
          usage_source: c.usage_source,
          retry_of: c.retry_of,
          latency_ms: c.latency_ms
        }));

      const subtasks = latestPlan
        ? latestPlan.subtasks.map((s) => {
            const isLlm = s.agent !== 'code' && (s.tokens_used > 0 || s.budget.max_model_calls > 0);
            return {
              id: s.id,
              agent: s.agent,
              kind: (isLlm ? 'llm' : 'code') as 'code' | 'llm',
              status: s.status,
              tokens_used: s.tokens_used,
              token_budget: s.budget.max_input_tokens + s.budget.max_output_tokens,
              duration_ms: s.duration_ms,
              note: s.note ?? null
            };
          })
        : [];

      const codeSubtasks = subtasks.filter((s) => s.kind === 'code').length;
      const llmSubtasks = subtasks.filter((s) => s.kind === 'llm').length;

      const inputTokens = taskCalls.reduce((s, c) => s + c.input_tokens, 0);
      const cachedInputTokens = taskCalls.reduce((s, c) => s + c.cached_input_tokens, 0);
      const outputTokens = taskCalls.reduce((s, c) => s + c.output_tokens, 0);
      const totalTokens = inputTokens + outputTokens;
      const budgetCap = latestPlan?.total_budget.max_total_tokens ?? 1650;
      const budgetUsedPct = Math.min(100, Math.round((totalTokens / Math.max(budgetCap, 1)) * 100));

      return {
        task_id: taskId,
        duration_ms: durationMs,
        plan: latestPlan
          ? {
              plan_id: latestPlan.plan_id,
              subtask_count: latestPlan.subtasks.length,
              code_subtasks: codeSubtasks,
              llm_subtasks: llmSubtasks,
              execution_mode: latestPlan.execution_mode ?? (taskCalls.length === 0 ? 'code_only' : 'hybrid_mock'),
              budget_status: latestPlan.budget_status ?? 'ok',
              user_goal: latestPlan.user_goal,
              total_budget: latestPlan.total_budget,
              parallel_groups: latestPlan.parallel_groups,
              replan_triggers: latestPlan.replan_triggers,
              replanned_reason: latestPlan.replanned_reason ?? null
            }
          : null,
        subtasks,
        calls: taskCalls,
        totals: {
          calls: taskCalls.length,
          input_tokens: inputTokens,
          cached_input_tokens: cachedInputTokens,
          output_tokens: outputTokens,
          total_tokens: totalTokens,
          budget_cap: budgetCap,
          budget_used_pct: budgetUsedPct
        }
      };
    });

    const summary = {
      total_tasks: tasks.length,
      total_calls: tasks.reduce((s, t) => s + t.totals.calls, 0),
      total_input_tokens: tasks.reduce((s, t) => s + t.totals.input_tokens, 0),
      total_cached_input_tokens: tasks.reduce((s, t) => s + t.totals.cached_input_tokens, 0),
      total_output_tokens: tasks.reduce((s, t) => s + t.totals.output_tokens, 0),
      total_tokens: tasks.reduce((s, t) => s + t.totals.total_tokens, 0),
      code_only_tasks: tasks.filter((t) => t.totals.calls === 0).length,
      hybrid_tasks: tasks.filter((t) => t.totals.calls > 0).length
    };

    return {
      run_id: runId,
      model: settings.model,
      provider_host: settings.provider_host,
      summary,
      tasks
    };
  }
}
