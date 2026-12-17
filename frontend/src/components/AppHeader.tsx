import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  Eraser,
  Home,
  MessageSquarePlus,
  SlidersHorizontal
} from 'lucide-react';
import type { SafeModelSettings } from '../types';

interface Props {
  activeCriteriaCount: number;
  briefOpen: boolean;
  settings: SafeModelSettings;
  dbEngine: 'postgresql+postgis' | 'sqlite';
  storageMode: 'prod' | 'mock';
  onToggleBrief: () => void;
  onNewSession: (clearBrief?: boolean) => Promise<void>;
  onOpenModelSettings: () => void;
  onOpenInspector: () => void;
}

export const AppHeader: React.FC<Props> = ({
  activeCriteriaCount,
  briefOpen,
  settings,
  dbEngine,
  onToggleBrief,
  onNewSession,
  onOpenModelSettings,
  onOpenInspector
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  return (
    <header className="sticky top-0 z-20 border-b border-stone-200/80 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-6">
        {/* Brand + Single Clear AI Status Pill */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-stone-900 to-teal-900 text-white shadow-sm">
            <Home className="h-4 w-4" />
          </div>
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
            <span className="shrink-0 text-[15px] font-semibold tracking-tight text-stone-900">
              GoFind
            </span>
            <button
              type="button"
              onClick={onOpenModelSettings}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium transition sm:px-2.5 ${
                settings.mode === 'live'
                  ? 'border-emerald-200/90 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100/80'
                  : 'border-amber-200/90 bg-amber-50/80 text-amber-900 hover:bg-amber-100/80'
              }`}
              title={
                settings.mode === 'live'
                  ? `Đang dùng AI trực tiếp (${settings.model}) · DB: ${dbEngine}`
                  : `Đang chạy chế độ Demo cục bộ · Bấm để nhập API Key dùng AI thật`
              }
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  settings.mode === 'live' ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'
                }`}
              />
              <span className="sm:hidden">
                {settings.mode === 'live' ? 'Live AI' : 'Demo'}
              </span>
              <span className="hidden max-w-[180px] truncate sm:inline">
                {settings.mode === 'live'
                  ? `AI Trực tiếp · ${settings.model}`
                  : 'Demo · Nhập API Key'}
              </span>
            </button>
          </div>
        </div>

        {/* Clean User Actions */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={onToggleBrief}
            className={`inline-flex h-9 items-center justify-center gap-1 rounded-full border px-2 text-xs font-medium transition sm:h-auto sm:gap-1.5 sm:px-3 sm:py-1.5 ${
              briefOpen
                ? 'border-stone-900 bg-stone-900 text-white shadow-sm'
                : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50'
            }`}
            aria-label="Mở bộ lọc nhu cầu"
          >
            <Bookmark className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Bộ lọc</span>
            {activeCriteriaCount > 0 && (
              <span
                className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] font-semibold ${
                  briefOpen ? 'bg-white text-stone-900' : 'bg-stone-900 text-white'
                }`}
              >
                {activeCriteriaCount}
              </span>
            )}
          </button>

          {/* New Chat Menu: clear choice between Keep Preferences (multi-session memory) vs Fresh Start */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex h-9 items-center justify-center gap-0.5 rounded-full border border-stone-200 bg-white px-2 text-xs font-medium text-stone-700 transition hover:border-stone-300 hover:bg-stone-50 sm:h-auto sm:gap-1.5 sm:px-3 sm:py-1.5"
              aria-label="Trò chuyện mới"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 text-teal-700" />
              <span className="hidden sm:inline">Trò chuyện mới</span>
              <ChevronDown className="h-3 w-3 text-stone-400" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-2 w-64 origin-top-right rounded-2xl border border-stone-200/90 bg-white p-1.5 shadow-xl shadow-stone-900/10">
                <button
                  type="button"
                  onClick={async () => {
                    setMenuOpen(false);
                    await onNewSession(true);
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition hover:bg-stone-50"
                >
                  <Eraser className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
                  <div>
                    <div className="text-xs font-semibold text-stone-900">
                      Trò chuyện mới & xoá bộ lọc
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-stone-500">
                      Làm sạch toàn bộ tiêu chí để tìm từ đầu
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setMenuOpen(false);
                    await onNewSession(false);
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition hover:bg-stone-50"
                >
                  <MessageSquarePlus className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" />
                  <div>
                    <div className="text-xs font-semibold text-stone-900">
                      Phiên mới (giữ nhu cầu đã lưu)
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-stone-500">
                      Dùng để quay lại hỏi &ldquo;Có căn nào mới không?&rdquo;
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenInspector}
            className="inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border border-stone-200 bg-white text-xs font-medium text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 sm:h-auto sm:w-auto sm:px-3 sm:py-1.5"
            title="Mở bảng điều khiển, DAG Flow, Token & Audit Log"
            aria-label="Mở bảng điều khiển hệ thống"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Kiểm thử</span>
          </button>
        </div>
      </div>
    </header>
  );
};
