import type {
  AppStateResponse,
  BriefFieldKey,
  ConfirmationParams,
  EvaluationLog,
  ListingCard,
  PendingConfirmation,
  SafeModelSettings,
  SearchBrief,
  UserRole
} from './types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const hasBody = options?.body !== undefined && options?.body !== null;
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(options?.headers ?? {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getState: () => request<AppStateResponse>('/api/state'),

  getListings: () =>
    request<{ role: UserRole; owner_id: string; listings: ListingCard[] }>('/api/listings'),

  sendChat: (message: string, action_payload?: Record<string, unknown>) =>
    request<{
      quick_replies?: Array<{
        id: string;
        label: string;
        message: string;
        payload?: Record<string, unknown>;
      }>;
    }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ message, action_payload })
    }),

  updateBrief: (field: BriefFieldKey, value: unknown, status: 'confirmed' | 'inferred' = 'confirmed') =>
    request<SearchBrief>('/api/brief', {
      method: 'PATCH',
      body: JSON.stringify({ field, value, status })
    }),

  deleteBriefField: (field: BriefFieldKey) =>
    request<SearchBrief>(`/api/brief/${field}`, { method: 'DELETE' }),

  clearBrief: () => request<SearchBrief>('/api/brief', { method: 'DELETE' }),

  reviseConfirmation: (id: string, params: ConfirmationParams) =>
    request<PendingConfirmation>(`/api/confirmations/${id}/revise`, {
      method: 'POST',
      body: JSON.stringify({ params })
    }),

  confirmAction: (id: string, confirm_token: string, params: ConfirmationParams) =>
    request<{ booking_id: string | null; message_id: string | null; audit_id: string }>(
      `/api/confirmations/${id}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify({ confirm_token, params })
      }
    ),

  saveSettings: (input: { base_url: string; model: string; api_key?: string }) =>
    request<SafeModelSettings>('/api/settings', {
      method: 'POST',
      body: JSON.stringify(input)
    }),

  testSettings: (input?: { base_url?: string; model?: string; api_key?: string }) =>
    request<{ ok: boolean; status: number; message: string; provider_host: string }>(
      '/api/settings/test',
      {
        method: 'POST',
        body: JSON.stringify(input ?? {})
      }
    ),

  clearKey: () => request<SafeModelSettings>('/api/settings/key', { method: 'DELETE' }),

  updateJudgeState: (patch: {
    role?: UserRole;
    owner_id?: string;
    current_time_vn?: string;
    task_id?: string;
  }) =>
    request('/api/judge/state', {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }),

  importDataset: (mode: 'append' | 'replace', data: unknown) =>
    request<{ ok: boolean; total_listings: number; total_places: number }>('/api/judge/import', {
      method: 'POST',
      body: JSON.stringify({ mode, data })
    }),

  newSession: () => request('/api/judge/new-session', { method: 'POST' }),

  resetAll: () => request('/api/judge/reset', { method: 'POST' }),

  exportLogs: () => request<EvaluationLog>('/api/logs/export')
};
