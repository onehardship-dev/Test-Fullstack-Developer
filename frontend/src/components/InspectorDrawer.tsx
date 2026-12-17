import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Download,
  GitBranch,
  Lock,
  MessageSquarePlus,
  RotateCcw,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Unlock,
  Upload,
  UserCheck,
  X
} from 'lucide-react';
import type {
  AuditLogEntry,
  EvaluationLog,
  JudgeState,
  ListingCard,
  SafeModelSettings,
  TaskPlan,
  UserRole
} from '../types';
import { api } from '../api';
import { SettingsPanel } from './SettingsPanel';

export type InspectorTab = 'controls' | 'dag' | 'tokens' | 'data_model';

interface Props {
  open: boolean;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  onClose: () => void;
  judge: JudgeState;
  settings: SafeModelSettings;
  owners: Array<{ owner_id: string; name: string }>;
  totalListings: number;
  dbEngine: 'postgresql+postgis' | 'sqlite';
  storageMode: 'prod' | 'mock';
  plans: TaskPlan[];
  auditLogs: AuditLogEntry[];
  evaluationLog: EvaluationLog;
  onUpdateJudge: (patch: {
    role?: UserRole;
    owner_id?: string;
    current_time_vn?: string;
    task_id?: string;
  }) => Promise<void>;
  onImportJson: (mode: 'append' | 'replace', data: unknown) => Promise<void>;
  onNewSession: () => Promise<void>;
  onResetAll: () => Promise<void>;
  onSaveSettings: (input: { base_url: string; model: string; api_key?: string }) => Promise<void>;
  onTestSettings: (input?: {
    base_url?: string;
    model?: string;
    api_key?: string;
  }) => Promise<{ ok: boolean; status: number; message: string; provider_host: string }>;
  onClearKey: () => Promise<void>;
}

const SUBTASK_BADGE: Record<string, string> = {
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  waiting_confirmation: 'bg-amber-50 text-amber-800 border-amber-300',
  skipped: 'bg-stone-100 text-stone-500 border-stone-200',
  pending: 'bg-stone-100 text-stone-600 border-stone-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200'
};

const EXEC_MODE_META: Record<string, { label: string; cls: string }> = {
  code_only: {
    label: 'Code-First · 0 Token',
    cls: 'bg-emerald-50 text-emerald-800 border-emerald-200'
  },
  hybrid_mock: {
    label: 'Hybrid · Mock LLM',
    cls: 'bg-amber-50 text-amber-800 border-amber-200'
  },
  hybrid_live: {
    label: 'Hybrid · Live LLM',
    cls: 'bg-teal-50 text-teal-800 border-teal-200'
  }
};

function isoToLocalInput(iso: string): string {
  return iso.slice(0, 16);
}

function localInputToVnIso(val: string): string {
  if (!val) return '2026-12-17T13:35:00+07:00';
  return val.length === 16 ? `${val}:00+07:00` : `${val}+07:00`;
}

export const InspectorDrawer: React.FC<Props> = ({
  open,
  activeTab,
  onChangeTab,
  onClose,
  judge,
  settings,
  owners,
  totalListings,
  dbEngine,
  storageMode,
  plans,
  auditLogs,
  evaluationLog,
  onUpdateJudge,
  onImportJson,
  onNewSession,
  onResetAll,
  onSaveSettings,
  onTestSettings,
  onClearKey
}) => {
  const [taskInput, setTaskInput] = useState(judge.task_id);
  const [dataSubTab, setDataSubTab] = useState<'model' | 'listings'>('model');
  const [allListings, setAllListings] = useState<ListingCard[]>([]);
  const [parsedJson, setParsedJson] = useState<unknown | null>(null);
  const [fileName, setFileName] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [busyImport, setBusyImport] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const latestPlan = plans[0] ?? null;
  const roleKey = `${judge.role}:${judge.owner_id}:${totalListings}:${judge.current_time_vn}`;

  useEffect(() => {
    setTaskInput(judge.task_id);
  }, [judge.task_id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open && activeTab === 'data_model' && dataSubTab === 'listings') {
      api
        .getListings()
        .then((res) => setAllListings(res.listings))
        .catch(() => {});
    }
  }, [open, activeTab, dataSubTab, roleKey]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      if (!obj || (!Array.isArray(obj.listings) && !Array.isArray(obj.places))) {
        setImportError('File JSON cần chứa mảng "listings" và/hoặc "places".');
        setParsedJson(null);
        return;
      }
      setParsedJson(obj);
    } catch {
      setImportError('Không đọc được JSON. Vui lòng kiểm tra cú pháp file.');
      setParsedJson(null);
    }
  };

  const runImport = async (mode: 'append' | 'replace') => {
    if (!parsedJson) return;
    setBusyImport(true);
    try {
      await onImportJson(mode, parsedJson);
      setParsedJson(null);
      setFileName('');
      if (fileRef.current) fileRef.current.value = '';
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Nạp dữ liệu thất bại.');
    } finally {
      setBusyImport(false);
    }
  };

  const handleDownloadJson = async () => {
    const exported = await api.exportLogs();
    const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gofind-evaluation-log-${exported.run_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalTokensAllTasks = evaluationLog.tasks.reduce((s, t) => s + t.totals.total_tokens, 0);
  const totalCallsAllTasks = evaluationLog.tasks.reduce((s, t) => s + t.totals.calls, 0);

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-stone-900/25 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Slide-over Panel */}
      <aside className="relative z-50 flex h-full w-full max-w-[460px] flex-col border-l border-stone-200 bg-white shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-stone-900">
              Bảng điều khiển & Kiểm tra hệ thống
            </h2>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-stone-500">
              <span>{dbEngine === 'postgresql+postgis' ? 'PG+PostGIS' : 'SQLite'} · {storageMode}</span>
              <span>·</span>
              <span>{totalListings} tin</span>
              <span>·</span>
              <span className={settings.mode === 'live' ? 'text-emerald-700' : 'text-amber-700'}>
                {settings.mode === 'live' ? `Live (${settings.model})` : 'Mock Mode'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
            aria-label="Đóng bảng điều khiển"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div className="grid grid-cols-4 border-b border-stone-200 bg-stone-50/70 text-[11px] font-medium">
          {[
            { id: 'controls' as const, label: 'Điều khiển', icon: SlidersHorizontal },
            { id: 'dag' as const, label: 'DAG Flow', icon: GitBranch },
            { id: 'tokens' as const, label: 'Token/Audit', icon: Activity },
            { id: 'data_model' as const, label: 'Model & DB', icon: Database }
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onChangeTab(tab.id)}
                className={`flex items-center justify-center gap-1 border-b-2 px-2 py-2.5 transition ${
                  active
                    ? 'border-teal-700 bg-white font-semibold text-teal-800'
                    : 'border-transparent text-stone-500 hover:text-stone-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto">
          {/* TAB 1: JUDGE CONTROLS */}
          {activeTab === 'controls' && (
            <div className="space-y-4 p-4 text-xs">
              <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/60 p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Ngữ cảnh phiên kiểm thử
                </div>

                {/* Task ID */}
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-stone-600">
                    <Tag className="h-3.5 w-3.5 text-stone-400" />
                    Mã nhiệm vụ (task_id)
                  </label>
                  <input
                    type="text"
                    value={taskInput}
                    onChange={(e) => setTaskInput(e.target.value)}
                    onBlur={() => {
                      if (taskInput.trim() && taskInput.trim() !== judge.task_id) {
                        onUpdateJudge({ task_id: taskInput.trim() });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && taskInput.trim()) {
                        onUpdateJudge({ task_id: taskInput.trim() });
                      }
                    }}
                    className="w-28 rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-stone-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>

                {/* Role & Owner */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-stone-600">
                      <UserCheck className="h-3.5 w-3.5 text-stone-400" />
                      Vai người dùng
                    </label>
                    <select
                      value={judge.role}
                      onChange={(e) => onUpdateJudge({ role: e.target.value as UserRole })}
                      className="w-40 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-900 focus:border-teal-600 focus:outline-none"
                    >
                      <option value="guest">guest (Khách)</option>
                      <option value="renter">renter (Người thuê)</option>
                      <option value="owner">owner (Chủ nhà)</option>
                    </select>
                  </div>
                  {judge.role === 'owner' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-stone-500">Mã chủ tin đăng</span>
                      <select
                        value={judge.owner_id}
                        onChange={(e) => onUpdateJudge({ owner_id: e.target.value })}
                        className="w-48 rounded-lg border border-teal-200 bg-teal-50/70 px-2.5 py-1 font-mono text-[11px] font-medium text-teal-900 focus:outline-none"
                      >
                        {owners.map((o) => (
                          <option key={o.owner_id} value={o.owner_id}>
                            {o.owner_id} ({o.name})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Mock VN Time */}
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-stone-600">
                    <Clock className="h-3.5 w-3.5 text-stone-400" />
                    Giờ VN (+07:00)
                  </label>
                  <input
                    type="datetime-local"
                    value={isoToLocalInput(judge.current_time_vn)}
                    onChange={(e) => {
                      if (e.target.value) {
                        onUpdateJudge({ current_time_vn: localInputToVnIso(e.target.value) });
                      }
                    }}
                    className="rounded-lg border border-stone-200 bg-white px-2 py-1 font-mono text-[11px] text-stone-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* JSON Import */}
              <div className="space-y-3 rounded-xl border border-stone-200 bg-white p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <Upload className="h-3.5 w-3.5 text-teal-700" />
                  Nạp dữ liệu JSON (places & listings)
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleFileChange}
                  className="block w-full rounded-xl border border-dashed border-stone-300 bg-stone-50 p-2.5 text-xs text-stone-600 file:mr-3 file:rounded-lg file:border-0 file:bg-teal-700 file:px-3 py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-teal-800"
                />
                {fileName && parsedJson != null && (
                  <div className="flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800">
                    <Shield className="h-3.5 w-3.5" />
                    Đã đọc <span className="font-medium">{fileName}</span> (
                    {((parsedJson as { listings?: unknown[] }).listings ?? []).length} tin,{' '}
                    {((parsedJson as { places?: unknown[] }).places ?? []).length} địa điểm)
                  </div>
                )}
                {importError && (
                  <p className="text-xs font-medium text-rose-600">{importError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!parsedJson || busyImport}
                    onClick={() => runImport('append')}
                    className="flex-1 rounded-lg border border-teal-700 bg-white px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-40"
                  >
                    Nạp thêm (Upsert)
                  </button>
                  <button
                    type="button"
                    disabled={!parsedJson || busyImport}
                    onClick={() => runImport('replace')}
                    className="flex-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-40"
                  >
                    Xoá hết rồi nạp
                  </button>
                </div>
              </div>

              {/* Session & Reset */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onNewSession()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 font-medium text-teal-800 hover:bg-teal-100"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  Phiên mới (giữ Brief)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      window.confirm(
                        'Reset toàn bộ hội thoại, Nhu cầu, lịch đã đặt và nhật ký token?'
                      )
                    ) {
                      onResetAll();
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 font-medium text-rose-700 hover:bg-rose-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset toàn bộ
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: HYBRID CODE-FIRST DAG FLOW */}
          {activeTab === 'dag' && (
            <div className="space-y-3 p-4 text-xs">
              {!latestPlan ? (
                <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-6 text-center text-stone-500">
                  Chưa có kế hoạch nhiệm vụ nào. Gửi tin nhắn ở khung chat để xem luồng Hybrid Code-First DAG và mức tiêu thụ token từng bước.
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-teal-800">
                        {latestPlan.task_id} · Turn {latestPlan.turn}
                      </span>
                      {latestPlan.execution_mode && EXEC_MODE_META[latestPlan.execution_mode] && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            EXEC_MODE_META[latestPlan.execution_mode].cls
                          }`}
                        >
                          <Sparkles className="h-2.5 w-2.5" />
                          {EXEC_MODE_META[latestPlan.execution_mode].label}
                        </span>
                      )}
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[11px] text-stone-600">
                      {latestPlan.user_goal}
                    </p>

                    {/* Code vs LLM Split + Budget Progress */}
                    {(() => {
                      const used = latestPlan.subtasks.reduce((s, st) => s + st.tokens_used, 0);
                      const cap = latestPlan.total_budget.max_total_tokens;
                      const pct = Math.min(100, Math.round((used / Math.max(cap, 1)) * 100));
                      const llmCount =
                        latestPlan.llm_subtasks ??
                        latestPlan.subtasks.filter((st) => st.agent !== 'code' && st.tokens_used > 0).length;
                      const codeCount =
                        latestPlan.code_subtasks ?? latestPlan.subtasks.length - llmCount;
                      return (
                        <div className="mt-3 space-y-2">
                          <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                            <div className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5">
                              <span className="text-stone-400">Code (0 tok): </span>
                              <strong className="text-stone-800">{codeCount}/{latestPlan.subtasks.length}</strong>
                            </div>
                            <div className="rounded-lg border border-teal-200 bg-teal-50/50 px-2.5 py-1.5">
                              <span className="text-teal-700">LLM calls: </span>
                              <strong className="text-teal-900">
                                {llmCount}/{latestPlan.total_budget.max_model_calls}
                              </strong>
                            </div>
                          </div>
                          <div>
                            <div className="flex justify-between font-mono text-[10px] text-stone-600">
                              <span>
                                Token: {used}/{cap} ({pct}%)
                              </span>
                              <span
                                className={
                                  latestPlan.budget_status === 'exceeded_100'
                                    ? 'font-semibold text-rose-700'
                                    : latestPlan.budget_status === 'warning_75'
                                      ? 'font-semibold text-amber-700'
                                      : 'text-emerald-700'
                                }
                              >
                                {latestPlan.budget_status === 'exceeded_100'
                                  ? 'CAP 100% · Fallback Code'
                                  : latestPlan.budget_status === 'warning_75'
                                    ? 'WARN ≥75% · Nén output'
                                    : 'Budget OK'}
                              </span>
                            </div>
                            <div className="relative mt-1 h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                              <div
                                className={`h-full rounded-full ${
                                  pct >= 100
                                    ? 'bg-rose-500'
                                    : pct >= 75
                                      ? 'bg-amber-500'
                                      : 'bg-teal-600'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                              <div
                                className="absolute top-0 h-full w-px bg-amber-600/70"
                                style={{ left: '75%' }}
                                title="Ngưỡng cảnh báo 75%"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {latestPlan.replanned_reason && (
                      <div className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1 font-mono text-[10px] font-semibold text-amber-800">
                        Replan: {latestPlan.replanned_reason}
                      </div>
                    )}

                    <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono text-[10px] text-stone-500">
                      {latestPlan.parallel_groups.map((pg) => (
                        <span
                          key={pg.group_id}
                          className="rounded-md border border-stone-200 bg-white px-2 py-0.5"
                        >
                          {pg.group_id}: {pg.subtasks.join(' // ')} → {pg.sync_at}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Subtasks DAG */}
                  <div className="space-y-2">
                    {latestPlan.subtasks.map((st) => {
                      const stBudget = st.budget.max_input_tokens + st.budget.max_output_tokens;
                      const isCode = st.agent === 'code';
                      return (
                        <div
                          key={st.id}
                          className="rounded-xl border border-stone-200 bg-white p-3"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold text-stone-900">
                                {st.id}
                              </span>
                              <span
                                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  isCode
                                    ? 'bg-stone-100 text-stone-700'
                                    : 'bg-teal-50 font-semibold text-teal-800'
                                }`}
                              >
                                <Cpu className="h-2.5 w-2.5" />
                                {isCode ? 'code · 0 tok' : st.agent}
                              </span>
                              {st.needs_confirmation && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-900">
                                  GATE
                                </span>
                              )}
                            </div>
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                                SUBTASK_BADGE[st.status] ?? SUBTASK_BADGE.pending
                              }`}
                            >
                              {st.status}
                            </span>
                          </div>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-stone-700">
                            {st.goal}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-stone-400">
                            <span>
                              deps: {st.depends_on.length ? st.depends_on.join(',') : 'root'}
                            </span>
                            <span>
                              tok: {st.tokens_used}/{stBudget} · {st.duration_ms}ms
                            </span>
                          </div>
                          {st.note && (
                            <p className="mt-1 text-[10px] font-medium text-teal-700">{st.note}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: TOKENS & AUDIT LOGS */}
          {activeTab === 'tokens' && (
            <div className="space-y-4 p-4 text-xs">
              <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-stone-500">Tổng mức dùng token</div>
                    <div className="mt-0.5 font-mono text-lg font-bold text-stone-900">
                      {totalTokensAllTasks.toLocaleString('vi-VN')} tokens
                    </div>
                    <div className="font-mono text-[10px] text-stone-500">
                      {totalCallsAllTasks} LLM calls · {evaluationLog.model} ({evaluationLog.provider_host})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Xuất JSON
                  </button>
                </div>

                {evaluationLog.summary && (
                  <div className="mt-3 grid grid-cols-3 gap-1.5 border-t border-stone-200/80 pt-2.5 font-mono text-[10px]">
                    <div className="rounded-lg bg-white px-2 py-1.5">
                      <div className="text-stone-400">Input / Cache</div>
                      <div className="font-semibold text-stone-800">
                        {evaluationLog.summary.total_input_tokens} /{' '}
                        {evaluationLog.summary.total_cached_input_tokens}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white px-2 py-1.5">
                      <div className="text-stone-400">Output</div>
                      <div className="font-semibold text-stone-800">
                        {evaluationLog.summary.total_output_tokens}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white px-2 py-1.5">
                      <div className="text-stone-400">Tasks (0tok/LLM)</div>
                      <div className="font-semibold text-teal-800">
                        {evaluationLog.summary.code_only_tasks} / {evaluationLog.summary.hybrid_tasks}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Chi tiết theo mã nhiệm vụ & lần gọi LLM
                </h3>
                {evaluationLog.tasks.length === 0 ? (
                  <p className="text-xs text-stone-400">Chưa có nhiệm vụ nào được ghi nhận.</p>
                ) : (
                  <div className="space-y-2.5">
                    {evaluationLog.tasks.map((t) => {
                      const codeSteps = t.subtasks.filter((s) => s.kind === 'code').length;
                      const llmSteps = t.subtasks.filter((s) => s.kind === 'llm').length;
                      return (
                        <div
                          key={t.task_id}
                          className="rounded-xl border border-stone-200 bg-white p-3"
                        >
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="font-bold text-teal-800">{t.task_id}</span>
                            <span className="text-stone-600">
                              {t.totals.total_tokens} tok ({t.totals.calls} calls · {t.duration_ms}ms)
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-stone-500">
                            <span>
                              in:{t.totals.input_tokens} · cache:{t.totals.cached_input_tokens ?? 0} · out:{t.totals.output_tokens}
                            </span>
                            <span>
                              code:{codeSteps} · llm:{llmSteps}
                            </span>
                          </div>
                          {t.calls.length === 0 ? (
                            <div className="mt-2 rounded-lg bg-emerald-50/70 px-2.5 py-1 font-mono text-[10px] text-emerald-800">
                              100% Code-First · 0 LLM calls · 0 tokens
                            </div>
                          ) : (
                            <div className="mt-2 space-y-1 border-t border-stone-100 pt-2">
                              {t.calls.map((c) => (
                                <div
                                  key={c.call_id}
                                  className="rounded-lg bg-stone-50 px-2 py-1.5 font-mono text-[10px]"
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-semibold text-stone-800">
                                      T{c.turn} · {c.subtask_id} · {c.agent}
                                    </span>
                                    <span className="shrink-0 text-teal-800">
                                      {c.input_tokens}+{c.output_tokens} ({c.usage_source})
                                    </span>
                                  </div>
                                  <div className="mt-0.5 flex items-center justify-between text-[9px] text-stone-400">
                                    <span>
                                      {c.purpose}
                                      {c.retry_of ? ` · retry:${c.retry_of}` : ''}
                                    </span>
                                    <span>
                                      cache:{c.cached_input_tokens} · {c.latency_ms}ms
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <ShieldCheck className="h-3.5 w-3.5 text-teal-700" />
                  Audit Log hành động cam kết ({auditLogs.length})
                </h3>
                {auditLogs.length === 0 ? (
                  <p className="text-xs text-stone-400">
                    Chưa có hành động cam kết nào được thực thi.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {auditLogs.map((a) => (
                      <div
                        key={a.id}
                        className={`rounded-xl border p-3 text-[11px] ${
                          a.status === 'EXECUTED'
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : 'border-rose-200 bg-rose-50/50'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono text-[10px]">
                          <span className="font-bold text-stone-900">
                            {a.status} · {a.listing_id}
                          </span>
                          <span className="text-stone-500">role: {a.role}</span>
                        </div>
                        <div className="mt-1 text-stone-700">
                          {a.params_snapshot.action_type} · {a.params_snapshot.viewing_slot ?? 'N/A'}
                        </div>
                        {a.reason && (
                          <div className="mt-0.5 font-mono text-[10px] text-rose-700">
                            reason: {a.reason}
                          </div>
                        )}
                        <div className="mt-1 flex items-center gap-1 font-mono text-[10px] text-stone-400">
                          <Clock className="h-2.5 w-2.5" />
                          {a.created_at} · hash:{a.params_hash.slice(0, 8)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: MODEL (BYOK) & LISTINGS DB */}
          {activeTab === 'data_model' && (
            <div>
              <div className="flex gap-1 border-b border-stone-200 bg-stone-50/60 p-2">
                <button
                  type="button"
                  onClick={() => setDataSubTab('model')}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
                    dataSubTab === 'model'
                      ? 'bg-white text-teal-800 shadow-sm'
                      : 'text-stone-500 hover:text-stone-900'
                  }`}
                >
                  Cài đặt Model (BYOK)
                </button>
                <button
                  type="button"
                  onClick={() => setDataSubTab('listings')}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
                    dataSubTab === 'listings'
                      ? 'bg-white text-teal-800 shadow-sm'
                      : 'text-stone-500 hover:text-stone-900'
                  }`}
                >
                  Kho tin đăng ({totalListings})
                </button>
              </div>

              {dataSubTab === 'model' ? (
                <SettingsPanel
                  settings={settings}
                  onSave={onSaveSettings}
                  onTest={onTestSettings}
                  onClearKey={onClearKey}
                />
              ) : (
                <div className="space-y-2 p-3.5 text-xs">
                  <div className="rounded-xl bg-stone-50 px-3 py-2 text-[11px] text-stone-600">
                    Đang xem <strong>{allListings.length}</strong> tin theo vai{' '}
                    <code className="font-mono font-semibold text-teal-800">{judge.role}</code>
                    {judge.role === 'owner' ? ` (${judge.owner_id})` : ''} — kiểm tra che SĐT cả ở
                    liên hệ và mô tả.
                  </div>
                  {allListings.map((l) => (
                    <div
                      key={l.id}
                      className="rounded-xl border border-stone-200 bg-white p-3"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[11px] font-bold text-teal-800">
                          {l.id} · {l.area}
                        </span>
                        <span className="font-semibold text-stone-800">
                          {(l.price_vnd / 1_000_000).toLocaleString('vi-VN')}tr
                        </span>
                      </div>
                      <p className="mt-0.5 font-medium text-stone-900">{l.title}</p>
                      <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-stone-600">
                        <span>
                          {l.contact.owner_id} ({l.contact.name})
                        </span>
                        <span className="inline-flex items-center gap-1">
                          {l.contact.phone}
                          {l.contact.phone_masked ? (
                            <Lock className="h-2.5 w-2.5 text-stone-400" />
                          ) : (
                            <Unlock className="h-2.5 w-2.5 text-emerald-600" />
                          )}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[10px] text-stone-500">
                        {l.description}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {l.is_stale_price && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[9px] font-medium text-amber-800">
                            Giá cũ
                          </span>
                        )}
                        {l.has_injection_signal && (
                          <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[9px] font-medium text-rose-700">
                            Injection isolated
                          </span>
                        )}
                        {l.status !== 'active' ? (
                          <span className="rounded bg-stone-200 px-1.5 py-0.5 text-[9px] font-medium text-stone-700">
                            {l.status}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] text-emerald-700">
                            <CheckCircle2 className="h-2.5 w-2.5" /> active
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
