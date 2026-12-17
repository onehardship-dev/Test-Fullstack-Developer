import React, { useState } from 'react';
import { CheckCircle2, KeyRound, ShieldAlert, Trash2, Wifi } from 'lucide-react';
import type { SafeModelSettings } from '../types';

interface Props {
  settings: SafeModelSettings;
  onSave: (input: { base_url: string; model: string; api_key?: string }) => Promise<void>;
  onTest: (input?: {
    base_url?: string;
    model?: string;
    api_key?: string;
  }) => Promise<{ ok: boolean; status: number; message: string; provider_host: string }>;
  onClearKey: () => Promise<void>;
}

export const SettingsPanel: React.FC<Props> = ({ settings, onSave, onTest, onClearKey }) => {
  const [baseUrl, setBaseUrl] = useState(settings.base_url || 'https://api.openai.com/v1');
  const [model, setModel] = useState(
    settings.configured ? settings.model : 'gpt-4o-mini'
  );
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    if (settings.base_url) setBaseUrl(settings.base_url);
    if (settings.configured && settings.model) setModel(settings.model);
  }, [settings.base_url, settings.model, settings.configured]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await onSave({ base_url: baseUrl, model, api_key: apiKey || undefined });
      // Clear raw key input from React DOM right after sending to backend RAM
      setApiKey('');
      setFeedback({ ok: true, text: 'Đã lưu cấu hình vào RAM của backend.' });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Lưu cấu hình thất bại.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onTest({
        base_url: baseUrl,
        model,
        api_key: apiKey || undefined
      });
      setFeedback({ ok: res.ok, text: res.message });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Kiểm tra kết nối thất bại.'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onClearKey();
      setApiKey('');
      setFeedback({ ok: true, text: 'Đã xoá khóa khỏi bộ nhớ RAM. Chuyển về chế độ Mock.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 p-3.5 text-xs">
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-800">Trạng thái hiện tại</span>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
              settings.mode === 'live'
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {settings.mode.toUpperCase()}
          </span>
        </div>
        <div className="mt-2 space-y-1 font-mono text-[11px] text-slate-600">
          <div>Model: {settings.model}</div>
          <div>Host: {settings.provider_host}</div>
          <div>API Key: {settings.masked_key || '(chưa nhập — đang chạy Mock)'}</div>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-3">
        <div>
          <span className="block text-[11px] font-medium text-slate-500">Chọn nhanh nhà cung cấp</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {[
              {
                label: 'Google AI Studio',
                url: 'https://generativelanguage.googleapis.com/v1beta/openai',
                model: 'gemini-2.5-flash'
              },
              {
                label: 'Gemini Interactions',
                url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
                model: 'gemini-2.5-flash'
              },
              {
                label: 'OpenAI',
                url: 'https://api.openai.com/v1',
                model: 'gpt-4o-mini'
              },
              {
                label: 'OpenRouter',
                url: 'https://openrouter.ai/api/v1',
                model: 'openai/gpt-4o-mini'
              }
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setBaseUrl(preset.url);
                  setModel(preset.model);
                  setFeedback(null);
                }}
                className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block font-medium text-slate-700">
            Base URL (OpenAI-compatible hoặc Google AI Studio)
          </label>
          <input
            type="url"
            required
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-medium text-slate-700">Tên Model</label>
          <input
            type="text"
            required
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="gpt-4o-mini"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-medium text-slate-700">
            API Key {settings.masked_key ? `(đang giữ: ${settings.masked_key})` : ''}
          </label>
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
          />
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-xs ${
              feedback.ok
                ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Lưu khóa
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleTest}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Wifi className="h-3.5 w-3.5" />
            Kiểm tra kết nối
          </button>
          {settings.configured && (
            <button
              type="button"
              disabled={busy}
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Xoá khóa
            </button>
          )}
        </div>
      </form>

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
          <ShieldAlert className="h-3.5 w-3.5 text-teal-700" />
          Cam kết bảo mật BYOK
        </div>
        <ul className="mt-1.5 list-disc space-y-1 pl-4">
          <li>Khóa chỉ lưu trong biến RAM của tiến trình backend, không ghi vào cơ sở dữ liệu, file, localStorage hay cookie.</li>
          <li>Khóa không bao giờ xuất hiện trong log, thông báo lỗi hay file JSON nhật ký đánh giá.</li>
          <li>Khóa chỉ được gửi duy nhất tới Base URL bạn đã cấu hình.</li>
        </ul>
      </div>
    </div>
  );
};
