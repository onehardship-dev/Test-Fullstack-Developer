import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, Sparkles, X } from 'lucide-react';
import { api } from './api';
import type {
  AppStateResponse,
  BriefFieldKey,
  ConfirmationParams,
  UserRole
} from './types';
import { AppHeader } from './components/AppHeader';
import { SearchBriefPanel } from './components/SearchBriefPanel';
import { ChatPanel } from './components/ChatPanel';
import { InspectorDrawer, type InspectorTab } from './components/InspectorDrawer';

export default function App() {
  const [state, setState] = useState<AppStateResponse | null>(null);
  const [sending, setSending] = useState(false);
  const [briefOpen, setBriefOpen] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 768
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('controls');
  const [demoNoticeDismissed, setDemoNoticeDismissed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const initialGeoRequestedRef = useRef(false);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const refreshState = useCallback(async () => {
    const fresh = await api.getState();
    setState(fresh);
    return fresh;
  }, []);

  const requestBrowserLocation = useCallback(
    (): Promise<{ lat: number; lng: number }> =>
      new Promise((resolve, reject) => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          reject(new Error('Trình duyệt hiện không hỗ trợ định vị vị trí (Geolocation).'));
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            resolve({
              lat: Math.round(pos.coords.latitude * 100000) / 100000,
              lng: Math.round(pos.coords.longitude * 100000) / 100000
            });
          },
          (err) => {
            if (err.code === err.PERMISSION_DENIED) {
              reject(
                new Error(
                  'Bạn đã từ chối quyền vị trí. Hãy cấp quyền định vị trên trình duyệt hoặc chọn điểm mốc gần bạn.'
                )
              );
            } else {
              reject(new Error('Không lấy được vị trí hiện tại. Bạn hãy chọn một điểm mốc gần bạn.'));
            }
          },
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
        );
      }),
    []
  );

  useEffect(() => {
    let cancelled = false;
    refreshState()
      .then(async (initialData) => {
        if (cancelled || initialGeoRequestedRef.current) return;
        initialGeoRequestedRef.current = true;
        if (typeof navigator === 'undefined' || !navigator.geolocation) return;

        const existingTarget = initialData.brief.criteria.commute_target.value;
        try {
          const coords = await requestBrowserLocation();
          if (cancelled) return;
          if (!existingTarget || existingTarget.place_id === 'USER_GPS' || !existingTarget.found) {
            await api.updateBrief(
              'commute_target',
              {
                place_id: 'USER_GPS',
                label: 'Vị trí hiện tại của bạn',
                found: true,
                lat: coords.lat,
                lng: coords.lng,
                ...(existingTarget?.max_distance_km != null
                  ? { max_distance_km: existingTarget.max_distance_km }
                  : {})
              },
              'confirmed'
            );
            if (!cancelled) {
              await refreshState();
            }
          }
        } catch {
          // User declined upfront location prompt; keep manual GPS button & landmark fallbacks
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshState, requestBrowserLocation]);

  const handleSendMessage = async (
    message: string,
    actionPayload?: Record<string, unknown>
  ) => {
    setSending(true);
    try {
      let nextPayload = actionPayload;
      if (actionPayload?.type === 'request_geolocation') {
        notify('Đang xin quyền lấy vị trí hiện tại từ trình duyệt...');
        const coords = await requestBrowserLocation();
        nextPayload = {
          type: 'use_geolocation',
          lat: coords.lat,
          lng: coords.lng,
          ...(actionPayload.max_distance_km ? { max_distance_km: actionPayload.max_distance_km } : {}),
          ...(actionPayload.listing_id ? { listing_id: actionPayload.listing_id } : {})
        };
      }
      const turnRes = await api.sendChat(message, nextPayload);
      await refreshState();

      // If user typed a location question and backend requested GPS permission, prompt browser geolocation automatically once
      const geoQr =
        !nextPayload &&
        Array.isArray(turnRes?.quick_replies)
          ? turnRes.quick_replies.find((q) => q.payload?.type === 'request_geolocation')
          : undefined;
      if (geoQr && geoQr.payload) {
        try {
          notify('Đang xin quyền lấy vị trí hiện tại từ trình duyệt...');
          const coords = await requestBrowserLocation();
          await api.sendChat(geoQr.message, {
            type: 'use_geolocation',
            lat: coords.lat,
            lng: coords.lng,
            ...(geoQr.payload.max_distance_km ? { max_distance_km: geoQr.payload.max_distance_km } : {}),
            ...(geoQr.payload.listing_id ? { listing_id: geoQr.payload.listing_id } : {})
          });
          await refreshState();
        } catch (geoErr) {
          notify(
            geoErr instanceof Error
              ? geoErr.message
              : 'Chưa lấy được vị trí GPS. Bạn có thể bấm nút Chia sẻ vị trí hoặc chọn điểm mốc bên dưới.'
          );
        }
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gửi tin nhắn thất bại.');
    } finally {
      setSending(false);
    }
  };

  const handleUseCurrentLocationInBrief = async () => {
    try {
      notify('Đang xin quyền lấy vị trí hiện tại từ trình duyệt...');
      const coords = await requestBrowserLocation();
      const existingRadius = state?.brief.criteria.commute_target.value?.max_distance_km ?? null;
      await api.updateBrief(
        'commute_target',
        {
          place_id: 'USER_GPS',
          label: 'Vị trí hiện tại của bạn',
          found: true,
          lat: coords.lat,
          lng: coords.lng,
          ...(existingRadius !== null ? { max_distance_km: existingRadius } : {})
        },
        'confirmed'
      );
      await refreshState();
      notify('Đã cập nhật vị trí hiện tại của bạn.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể lấy vị trí hiện tại.');
    }
  };

  const handleUpdateBrief = async (
    field: BriefFieldKey,
    value: unknown,
    status: 'confirmed' | 'inferred' = 'confirmed'
  ) => {
    await api.updateBrief(field, value, status);
    await refreshState();
    notify('Đã cập nhật nhu cầu của bạn.');
  };

  const handleDeleteBriefField = async (field: BriefFieldKey) => {
    await api.deleteBriefField(field);
    await refreshState();
    notify('Đã xoá tiêu chí.');
  };

  const handleClearBrief = async () => {
    await api.clearBrief();
    await refreshState();
    notify('Đã xoá toàn bộ bộ lọc nhu cầu.');
  };

  const handleReviseConfirmation = async (id: string, params: ConfirmationParams) => {
    const revised = await api.reviseConfirmation(id, params);
    await refreshState();
    notify('Đã lưu thay đổi. Bấm Xác nhận đặt lịch để hoàn tất.');
    return revised;
  };

  const handleConfirmAction = async (
    id: string,
    token: string,
    params: ConfirmationParams
  ) => {
    await api.confirmAction(id, token, params);
    await refreshState();
    notify('Đã đặt lịch xem nhà và gửi tin nhắn thành công.');
  };

  const handleUpdateJudge = async (patch: {
    role?: UserRole;
    owner_id?: string;
    current_time_vn?: string;
    task_id?: string;
  }) => {
    await api.updateJudgeState(patch);
    await refreshState();
  };

  const handleImportJson = async (mode: 'append' | 'replace', data: unknown) => {
    const res = await api.importDataset(mode, data);
    await refreshState();
    notify(
      `Đã nạp dữ liệu (${mode === 'replace' ? 'xoá hết rồi nạp' : 'nạp thêm'}): tổng ${res.total_listings} tin đăng, ${res.total_places} địa điểm.`
    );
  };

  const handleNewSession = async (clearBrief = false) => {
    try {
      await api.newSession();
      if (clearBrief) {
        await api.clearBrief();
      }
      await refreshState();
      notify(
        clearBrief
          ? 'Đã mở cuộc trò chuyện mới và làm sạch bộ lọc.'
          : 'Đã mở phiên mới (nhu cầu đã lưu vẫn được giữ nguyên).'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể mở cuộc trò chuyện mới.');
    }
  };

  const handleResetAll = async () => {
    try {
      await api.resetAll();
      await refreshState();
      notify('Đã reset toàn bộ hệ thống và nạp lại dữ liệu mẫu.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Reset thất bại.');
    }
  };

  const handleSaveSettings = async (input: {
    base_url: string;
    model: string;
    api_key?: string;
  }) => {
    await api.saveSettings(input);
    await refreshState();
  };

  const handleClearKey = async () => {
    await api.clearKey();
    await refreshState();
  };

  const handleQuickSearchFromBrief = async () => {
    await handleSendMessage('Tìm và so sánh top 3 căn phù hợp nhất theo nhu cầu đã lưu');
  };

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#FAF9F6] text-xs text-stone-500">
        Đang tải GoFind...
      </div>
    );
  }

  const activeCriteriaCount = Object.values(state.brief.criteria).filter(
    (c) => c.status !== 'missing'
  ).length;

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[#FAF9F6]">
      <AppHeader
        activeCriteriaCount={activeCriteriaCount}
        briefOpen={briefOpen}
        settings={state.settings}
        dbEngine={state.meta.db_engine}
        storageMode={state.meta.storage_mode}
        onToggleBrief={() => setBriefOpen((v) => !v)}
        onNewSession={handleNewSession}
        onOpenModelSettings={() => {
          setInspectorTab('data_model');
          setInspectorOpen(true);
        }}
        onOpenInspector={() => setInspectorOpen(true)}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: Collapsible User Preferences ("Bộ lọc nhu cầu") */}
        {briefOpen && (
          <div className="hidden h-full w-[328px] shrink-0 overflow-hidden md:block">
            <SearchBriefPanel
              brief={state.brief}
              districts={state.meta.districts}
              places={state.meta.places}
              liveMatchCount={state.meta.live_match_count}
              sending={sending}
              onUpdateField={handleUpdateBrief}
              onDeleteField={handleDeleteBriefField}
              onClearBrief={handleClearBrief}
              onUseCurrentLocation={handleUseCurrentLocationInBrief}
              onQuickSearch={handleQuickSearchFromBrief}
            />
          </div>
        )}

        {/* Center: Clean Full-Focus Chat */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {state.settings.mode === 'mock' && !demoNoticeDismissed && (
            <div className="border-b border-amber-200/70 bg-gradient-to-r from-amber-50/90 via-[#FDFBF5] to-teal-50/50 px-4 py-2">
              <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2 text-[11.5px] text-stone-700">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <p className="truncate">
                    Đang chạy <strong className="font-semibold text-stone-900">chế độ Demo</strong>{' '}
                    (mô phỏng cục bộ, 0 chi phí). Nhập API Key để dùng AI trực tiếp & đo token thật.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setInspectorTab('data_model');
                      setInspectorOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-sm transition hover:bg-stone-800"
                  >
                    <KeyRound className="h-3 w-3" />
                    Nhập API Key
                  </button>
                  <button
                    type="button"
                    onClick={() => setDemoNoticeDismissed(true)}
                    className="rounded-full p-1 text-stone-400 transition hover:bg-stone-200/60 hover:text-stone-700"
                    title="Ẩn thông báo này"
                    aria-label="Ẩn thông báo chế độ Demo"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

          <ChatPanel
            messages={state.messages}
            sending={sending}
            onSendMessage={handleSendMessage}
            onReviseConfirmation={handleReviseConfirmation}
            onConfirmAction={handleConfirmAction}
          />
        </div>
      </div>

      {/* Mobile Bottom Sheet for Bộ lọc */}
      {briefOpen && (
        <div className="fixed inset-0 z-30 flex items-end md:hidden">
          <div
            className="fixed inset-0 bg-stone-900/35 backdrop-blur-[2px]"
            onClick={() => setBriefOpen(false)}
          />
          <div className="relative z-40 flex h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-[#F9F8F4] shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-stone-200/70 bg-white px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="h-1 w-9 rounded-full bg-stone-300" />
                <span className="text-xs font-semibold text-stone-800">Bộ lọc nhu cầu</span>
              </div>
              <button
                type="button"
                onClick={() => setBriefOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
                aria-label="Đóng bộ lọc"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <SearchBriefPanel
                brief={state.brief}
                districts={state.meta.districts}
                places={state.meta.places}
                liveMatchCount={state.meta.live_match_count}
                sending={sending}
                onUpdateField={handleUpdateBrief}
                onDeleteField={handleDeleteBriefField}
                onClearBrief={handleClearBrief}
                onUseCurrentLocation={handleUseCurrentLocationInBrief}
                onQuickSearch={async () => {
                  setBriefOpen(false);
                  await handleQuickSearchFromBrief();
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Hidden-by-default Inspector & Judge Drawer */}
      <InspectorDrawer
        open={inspectorOpen}
        activeTab={inspectorTab}
        onChangeTab={setInspectorTab}
        onClose={() => setInspectorOpen(false)}
        judge={state.judge}
        settings={state.settings}
        owners={state.meta.owners}
        totalListings={state.meta.total_listings}
        dbEngine={state.meta.db_engine}
        storageMode={state.meta.storage_mode}
        plans={state.plans}
        auditLogs={state.audit_logs}
        evaluationLog={state.evaluation_log}
        onUpdateJudge={handleUpdateJudge}
        onImportJson={handleImportJson}
        onNewSession={handleNewSession}
        onResetAll={handleResetAll}
        onSaveSettings={handleSaveSettings}
        onTestSettings={api.testSettings}
        onClearKey={handleClearKey}
      />

      {toast && (
        <div className="fixed bottom-20 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 rounded-full bg-stone-900 px-4 py-2 text-center text-xs font-medium text-white shadow-lg sm:bottom-5">
          {toast}
        </div>
      )}
    </div>
  );
}
