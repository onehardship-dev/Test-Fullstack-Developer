import React, { useState } from 'react';
import {
  AlertCircle,
  CalendarCheck,
  CheckCircle2,
  Clock,
  RefreshCw,
  User
} from 'lucide-react';
import type { ConfirmationParams, PendingConfirmation } from '../types';

interface Props {
  confirmation: PendingConfirmation;
  availableSlots?: string[];
  onRevise: (id: string, params: ConfirmationParams) => Promise<PendingConfirmation>;
  onConfirm: (id: string, token: string, params: ConfirmationParams) => Promise<void>;
}

function formatSlotFriendly(iso: string): string {
  if (!iso || iso.length < 16) return iso || 'Chưa chọn';
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  const hhmm = iso.slice(11, 16);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = dt.getUTCDay();
  const wdMap = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  return `${wdMap[wd]}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')} · ${hhmm}`;
}

export const ConfirmationCard: React.FC<Props> = ({
  confirmation: initialConf,
  availableSlots = [],
  onRevise,
  onConfirm
}) => {
  const [conf, setConf] = useState<PendingConfirmation>(initialConf);
  const [slot, setSlot] = useState<string>(initialConf.params.viewing_slot ?? '');
  const [messageText, setMessageText] = useState<string>(initialConf.params.message_text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reissuedNotice, setReissuedNotice] = useState(false);

  React.useEffect(() => {
    setConf(initialConf);
    setSlot(initialConf.params.viewing_slot ?? '');
    setMessageText(initialConf.params.message_text);
  }, [initialConf.id, initialConf.status]);

  const isConsumed = conf.status === 'CONSUMED';
  const isDirty =
    slot !== (conf.params.viewing_slot ?? '') ||
    messageText.trim() !== conf.params.message_text.trim();

  const currentParams: ConfirmationParams = {
    ...conf.params,
    viewing_slot: slot || null,
    message_text: messageText.trim()
  };

  const handleRevise = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await onRevise(conf.id, currentParams);
      setConf(updated);
      setSlot(updated.params.viewing_slot ?? '');
      setMessageText(updated.params.message_text);
      setReissuedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cập nhật thông tin thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(conf.id, conf.confirm_token, currentParams);
      setConf((prev) => ({ ...prev, status: 'CONSUMED' }));
      setReissuedNotice(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Xác nhận đặt lịch thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const slotOptions = Array.from(
    new Set([conf.params.viewing_slot ?? '', ...availableSlots].filter(Boolean))
  );

  return (
    <div
      className={`mt-3.5 rounded-2xl border p-4 transition ${
        isConsumed
          ? 'border-emerald-200 bg-emerald-50/60'
          : 'border-teal-200/90 bg-teal-50/35'
      }`}
    >
      <div className="flex items-center gap-2">
        {isConsumed ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-700" />
        ) : (
          <CalendarCheck className="h-4 w-4 text-teal-700" />
        )}
        <span className="text-xs font-semibold text-stone-900">
          {isConsumed
            ? 'Đã đặt lịch xem nhà & gửi tin nhắn thành công'
            : 'Xác nhận lịch xem nhà & tin nhắn gửi chủ nhà'}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
        <div className="rounded-xl border border-stone-200/70 bg-white px-3 py-2">
          <span className="text-[11px] text-stone-400">Căn hộ</span>
          <p className="mt-0.5 font-semibold text-stone-900">
            {conf.params.listing_title}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200/70 bg-white px-3 py-2">
          <span className="text-[11px] text-stone-400">Chủ nhà</span>
          <p className="mt-0.5 flex items-center gap-1.5 font-semibold text-stone-900">
            <User className="h-3.5 w-3.5 text-stone-400" />
            {conf.params.owner_name}
            <span className="font-mono text-[11px] font-normal text-stone-500">
              · {conf.params.masked_phone}
            </span>
          </p>
        </div>
      </div>

      {/* Editable Slot */}
      <div className="mt-3">
        <label className="flex items-center gap-1 text-[11px] font-medium text-stone-600">
          <Clock className="h-3 w-3 text-stone-400" />
          Khung giờ hẹn xem
        </label>
        {slotOptions.length > 1 && !isConsumed ? (
          <select
            value={slot}
            onChange={(e) => {
              setSlot(e.target.value);
              setReissuedNotice(false);
            }}
            className="mt-1.5 w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-teal-600 focus:outline-none"
          >
            {slotOptions.map((s) => (
              <option key={s} value={s}>
                {formatSlotFriendly(s)}
              </option>
            ))}
          </select>
        ) : (
          <div className="mt-1.5 rounded-xl border border-stone-200/80 bg-white px-3 py-2 text-xs font-medium text-stone-800">
            {formatSlotFriendly(slot)}
          </div>
        )}
      </div>

      {/* Editable Message */}
      <div className="mt-3">
        <label className="block text-[11px] font-medium text-stone-600">
          Tin nhắn gửi chủ nhà (bạn có thể chỉnh lại trước khi gửi)
        </label>
        <textarea
          rows={3}
          disabled={isConsumed}
          value={messageText}
          onChange={(e) => {
            setMessageText(e.target.value);
            setReissuedNotice(false);
          }}
          className="mt-1.5 w-full rounded-xl border border-stone-200 bg-white p-2.5 text-xs leading-relaxed text-stone-900 disabled:bg-stone-50 disabled:text-stone-600 focus:border-teal-600 focus:outline-none"
        />
      </div>

      {reissuedNotice && !isDirty && !isConsumed && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
          <RefreshCw className="h-3.5 w-3.5 shrink-0" />
          Đã lưu nội dung vừa chỉnh. Vui lòng bấm <strong>Xác nhận đặt lịch</strong> để hoàn tất.
        </div>
      )}

      {error && (
        <div className="mt-2.5 flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-700">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </div>
      )}

      {!isConsumed && (
        <div className="mt-3.5 flex items-center justify-end">
          {isDirty ? (
            <button
              type="button"
              disabled={busy}
              onClick={handleRevise}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-700 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Lưu thay đổi & Xác nhận lại
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={handleConfirm}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-800 disabled:opacity-50"
            >
              <CalendarCheck className="h-3.5 w-3.5" />
              Xác nhận đặt lịch & Gửi tin
            </button>
          )}
        </div>
      )}
    </div>
  );
};
