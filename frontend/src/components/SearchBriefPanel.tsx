import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BedDouble,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  LocateFixed,
  MapPin,
  PawPrint,
  RotateCcw,
  Search,
  Wallet,
  X
} from 'lucide-react';
import type {
  BriefFieldKey,
  CriterionStatus,
  DistrictMeta,
  PetPolicy,
  PlaceMeta,
  SearchBrief
} from '../types';

interface Props {
  brief: SearchBrief;
  districts: DistrictMeta[];
  places: PlaceMeta[];
  liveMatchCount: number;
  sending?: boolean;
  onUpdateField: (
    field: BriefFieldKey,
    value: unknown,
    status?: 'confirmed' | 'inferred'
  ) => Promise<void>;
  onDeleteField: (field: BriefFieldKey) => Promise<void>;
  onClearBrief: () => Promise<void>;
  onUseCurrentLocation: () => Promise<void>;
  onQuickSearch: () => Promise<void>;
}

const SLIDER_MIN = 4; // 4 triệu
const SLIDER_MAX = 30; // 30 triệu
const SLIDER_STEP = 0.5;

const PRICE_PRESETS: Array<{ label: string; min: number; max: number }> = [
  { label: '≤ 10 tr', min: SLIDER_MIN, max: 10 },
  { label: '8 – 12 tr', min: 8, max: 12 },
  { label: '10 – 15 tr', min: 10, max: 15 },
  { label: '15 – 25 tr', min: 15, max: 25 }
];

const BEDROOM_OPTIONS = [1, 2, 3, 4];

const PET_OPTIONS: Array<{ value: PetPolicy; label: string }> = [
  { value: 'cat_ok', label: 'Nuôi mèo' },
  { value: 'dog_ok', label: 'Nuôi chó' },
  { value: 'all_ok', label: 'Thú cưng' },
  { value: 'none', label: 'Không nuôi' }
];

const TIME_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'morning', label: 'Buổi sáng' },
  { value: 'afternoon', label: 'Buổi chiều' },
  { value: '09:00', label: '09:00' },
  { value: '14:00', label: '14:00' },
  { value: '16:00', label: '16:00' }
];

function stripDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function fmtMillion(m: number): string {
  return Number.isInteger(m) ? `${m}` : m.toFixed(1).replace('.', ',');
}

function StatusPill({
  status,
  onConfirm
}: {
  status: CriterionStatus;
  onConfirm?: () => void;
}) {
  if (status === 'missing') return null;

  if (status === 'confirmed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50/90 px-2 py-0.5 text-[10px] font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200/70">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        Đã chọn
      </span>
    );
  }

  if (status === 'inferred') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 ring-1 ring-inset ring-amber-200/80">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        Gợi ý tạm
        {onConfirm && (
          <button
            type="button"
            onClick={onConfirm}
            className="ml-0.5 rounded-full p-0.5 text-amber-900 transition hover:bg-amber-200/70"
            title="Xác nhận tiêu chí này"
          >
            <Check className="h-2.5 w-2.5" />
          </button>
        )}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700 ring-1 ring-inset ring-rose-200/80">
      <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
      Cần cập nhật
    </span>
  );
}

export const SearchBriefPanel: React.FC<Props> = ({
  brief,
  districts,
  places,
  liveMatchCount,
  sending = false,
  onUpdateField,
  onDeleteField,
  onClearBrief,
  onUseCurrentLocation,
  onQuickSearch
}) => {
  const [districtQuery, setDistrictQuery] = useState('');
  const [showAllDistricts, setShowAllDistricts] = useState(false);
  const [showPlacePicker, setShowPlacePicker] = useState(false);
  const [customPlaceText, setCustomPlaceText] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);

  // Synced budget slider state (millions VND)
  const briefMinM =
    brief.criteria.min_price_vnd.status !== 'missing' && brief.criteria.min_price_vnd.value
      ? Math.max(
          SLIDER_MIN,
          Math.min(SLIDER_MAX - SLIDER_STEP, brief.criteria.min_price_vnd.value / 1_000_000)
        )
      : SLIDER_MIN;
  const briefMaxM =
    brief.criteria.max_price_vnd.status !== 'missing' && brief.criteria.max_price_vnd.value
      ? Math.max(
          SLIDER_MIN + SLIDER_STEP,
          Math.min(SLIDER_MAX, brief.criteria.max_price_vnd.value / 1_000_000)
        )
      : SLIDER_MAX;

  const [rangeMin, setRangeMin] = useState<number>(briefMinM);
  const [rangeMax, setRangeMax] = useState<number>(briefMaxM);
  const [draggingRange, setDraggingRange] = useState(false);

  useEffect(() => {
    if (!draggingRange) {
      setRangeMin(briefMinM);
      setRangeMax(briefMaxM);
    }
  }, [briefMinM, briefMaxM, draggingRange]);

  // Synced radius slider state (km) for commute_target
  const commute = brief.criteria.commute_target.value;
  const [radiusDraft, setRadiusDraft] = useState<number>(commute?.max_distance_km ?? 0);
  const [draggingRadius, setDraggingRadius] = useState(false);

  useEffect(() => {
    if (!draggingRadius) {
      setRadiusDraft(commute?.max_distance_km ?? 0);
    }
  }, [commute?.max_distance_km, draggingRadius]);

  const selectedAreas = useMemo(
    () => (Array.isArray(brief.criteria.areas.value) ? brief.criteria.areas.value : []),
    [brief.criteria.areas.value]
  );

  const filteredDistricts = useMemo(() => {
    const q = stripDiacritics(districtQuery.trim());
    if (!q) {
      if (showAllDistricts) return districts;
      // Show selected areas + top active districts
      const selectedSet = new Set(selectedAreas);
      const prioritised = [
        ...districts.filter((d) => selectedSet.has(d.name)),
        ...districts.filter((d) => !selectedSet.has(d.name) && d.active_count > 0),
        ...districts.filter((d) => !selectedSet.has(d.name) && d.active_count === 0)
      ];
      return prioritised.slice(0, 8);
    }
    return districts.filter(
      (d) => stripDiacritics(d.name).includes(q) || stripDiacritics(d.code).includes(q)
    );
  }, [districts, districtQuery, showAllDistricts, selectedAreas]);

  const hasBudgetFilter =
    brief.criteria.min_price_vnd.status !== 'missing' ||
    brief.criteria.max_price_vnd.status !== 'missing';

  const budgetStatus: CriterionStatus =
    brief.criteria.max_price_vnd.status !== 'missing'
      ? brief.criteria.max_price_vnd.status
      : brief.criteria.min_price_vnd.status;

  const activeCriteriaCount = Object.values(brief.criteria).filter(
    (c) => c.status !== 'missing'
  ).length;

  const hasScheduleCriteria =
    brief.criteria.viewing_date.status !== 'missing' ||
    brief.criteria.viewing_time.status !== 'missing';

  const commitPriceRange = async (minM: number, maxM: number) => {
    setDraggingRange(false);
    const shouldHaveMin = minM > SLIDER_MIN;
    const shouldHaveMax = maxM < SLIDER_MAX;

    if (!shouldHaveMin && brief.criteria.min_price_vnd.status !== 'missing') {
      await onDeleteField('min_price_vnd');
    } else if (shouldHaveMin) {
      const nextMinVnd = Math.round(minM * 1_000_000);
      if (brief.criteria.min_price_vnd.value !== nextMinVnd) {
        await onUpdateField('min_price_vnd', nextMinVnd, 'confirmed');
      }
    }

    if (!shouldHaveMax && brief.criteria.max_price_vnd.status !== 'missing') {
      await onDeleteField('max_price_vnd');
    } else if (shouldHaveMax) {
      const nextMaxVnd = Math.round(maxM * 1_000_000);
      if (brief.criteria.max_price_vnd.value !== nextMaxVnd) {
        await onUpdateField('max_price_vnd', nextMaxVnd, 'confirmed');
      }
    }
  };

  const clearBudget = async () => {
    setRangeMin(SLIDER_MIN);
    setRangeMax(SLIDER_MAX);
    if (brief.criteria.min_price_vnd.status !== 'missing') {
      await onDeleteField('min_price_vnd');
    }
    if (brief.criteria.max_price_vnd.status !== 'missing') {
      await onDeleteField('max_price_vnd');
    }
  };

  const toggleArea = async (name: string) => {
    const next = selectedAreas.includes(name)
      ? selectedAreas.filter((item) => item !== name)
      : [...selectedAreas, name];
    if (next.length === 0) {
      await onDeleteField('areas');
    } else {
      await onUpdateField('areas', next, 'confirmed');
    }
  };

  const selectPlace = async (place: PlaceMeta) => {
    await onUpdateField(
      'commute_target',
      {
        place_id: place.id,
        label: place.name,
        found: true,
        ...(commute?.max_distance_km ? { max_distance_km: commute.max_distance_km } : {})
      },
      'confirmed'
    );
    setShowPlacePicker(false);
    setCustomPlaceText('');
  };

  const submitCustomPlace = async () => {
    const trimmed = customPlaceText.trim();
    if (!trimmed) return;
    await onUpdateField(
      'commute_target',
      {
        place_id: null,
        label: trimmed,
        found: false,
        ...(commute?.max_distance_km ? { max_distance_km: commute.max_distance_km } : {})
      },
      'confirmed'
    );
    setShowPlacePicker(false);
    setCustomPlaceText('');
  };

  const commitRadius = async (km: number) => {
    setDraggingRadius(false);
    if (!commute) return;
    const nextKm = km > 0 ? km : null;
    if ((commute.max_distance_km ?? null) === nextKm) return;
    await onUpdateField(
      'commute_target',
      {
        ...commute,
        max_distance_km: nextKm
      },
      'confirmed'
    );
  };

  const minPercent = ((rangeMin - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;
  const maxPercent = ((rangeMax - SLIDER_MIN) / (SLIDER_MAX - SLIDER_MIN)) * 100;

  const budgetDisplayLabel =
    rangeMin <= SLIDER_MIN && rangeMax >= SLIDER_MAX
      ? 'Mọi mức giá'
      : rangeMin <= SLIDER_MIN
        ? `Tối đa ${fmtMillion(rangeMax)} tr`
        : rangeMax >= SLIDER_MAX
          ? `Từ ${fmtMillion(rangeMin)} tr`
          : `${fmtMillion(rangeMin)} – ${fmtMillion(rangeMax)} tr`;

  return (
    <aside className="flex h-full flex-col border-r border-stone-200/80 bg-[#F6F5F1]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-stone-200/70 px-4 py-3.5">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold tracking-tight text-stone-900">
              Bộ lọc nhu cầu
            </h2>
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                liveMatchCount > 0
                  ? 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200/80'
                  : 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200/80'
              }`}
              title="Số căn đang hoạt động khớp ngay với bộ lọc hiện tại"
            >
              {liveMatchCount} căn khớp
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-stone-500">
            {activeCriteriaCount > 0
              ? `Đang áp dụng ${activeCriteriaCount} tiêu chí`
              : 'Kéo chọn hoặc nhắn tự do bên phải'}
          </p>
        </div>

        {activeCriteriaCount > 0 && (
          <button
            type="button"
            onClick={() => onClearBrief()}
            className="inline-flex items-center gap-1 rounded-full border border-stone-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-600 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            title="Xoá toàn bộ tiêu chí đang chọn"
          >
            <RotateCcw className="h-3 w-3" />
            Xoá hết
          </button>
        )}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3.5">
        {/* Conflict notice */}
        {brief.pending_conflicts.length > 0 && (
          <div className="rounded-2xl border border-amber-200/90 bg-amber-50/90 p-3 text-xs text-amber-950 shadow-[0_1px_3px_rgba(180,83,9,0.06)]">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              Có tiêu chí cần bạn chọn lại
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-amber-800">
              Mình tạm giữ tiêu chí trước đó cho đến khi bạn xác nhận trong khung chat hoặc chỉnh tại đây.
            </p>
          </div>
        )}

        {/* 1. Budget Dual Range Slider Card */}
        <section className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-[0_2px_8px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <Wallet className="h-3.5 w-3.5 text-teal-700" />
              Ngân sách
            </div>
            <div className="flex items-center gap-1">
              {hasBudgetFilter && (
                <StatusPill
                  status={budgetStatus}
                  onConfirm={
                    budgetStatus === 'inferred'
                      ? () => commitPriceRange(rangeMin, rangeMax)
                      : undefined
                  }
                />
              )}
              {hasBudgetFilter && (
                <button
                  type="button"
                  onClick={clearBudget}
                  className="rounded-full p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
                  title="Xoá khoảng giá"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono text-[15px] font-semibold tracking-tight text-stone-900 tabular-nums">
              {budgetDisplayLabel}
            </span>
            <span className="text-[11px] text-stone-400">/ tháng</span>
          </div>

          {/* Dual-Thumb Range Slider */}
          <div className="relative mt-4 mb-1.5 h-5 select-none">
            <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-stone-200/90" />
            <div
              className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-gradient-to-r from-teal-700 to-emerald-600"
              style={{
                left: `${minPercent}%`,
                right: `${100 - maxPercent}%`
              }}
            />
            <input
              type="range"
              aria-label="Ngân sách tối thiểu"
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              step={SLIDER_STEP}
              value={rangeMin}
              onPointerDown={() => setDraggingRange(true)}
              onChange={(e) => {
                const v = Number(e.target.value);
                setRangeMin(Math.min(v, rangeMax - SLIDER_STEP));
              }}
              onPointerUp={() => commitPriceRange(rangeMin, rangeMax)}
              onTouchEnd={() => commitPriceRange(rangeMin, rangeMax)}
              onKeyUp={() => commitPriceRange(rangeMin, rangeMax)}
              className="gofind-range absolute inset-0 w-full"
              style={{ zIndex: rangeMin > SLIDER_MAX - 3 ? 5 : 3 }}
            />
            <input
              type="range"
              aria-label="Ngân sách tối đa"
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              step={SLIDER_STEP}
              value={rangeMax}
              onPointerDown={() => setDraggingRange(true)}
              onChange={(e) => {
                const v = Number(e.target.value);
                setRangeMax(Math.max(v, rangeMin + SLIDER_STEP));
              }}
              onPointerUp={() => commitPriceRange(rangeMin, rangeMax)}
              onTouchEnd={() => commitPriceRange(rangeMin, rangeMax)}
              onKeyUp={() => commitPriceRange(rangeMin, rangeMax)}
              className="gofind-range absolute inset-0 w-full"
              style={{ zIndex: 4 }}
            />
          </div>

          <div className="flex justify-between font-mono text-[10px] text-stone-400 tabular-nums">
            <span>{SLIDER_MIN} tr</span>
            <span>12 tr</span>
            <span>20 tr</span>
            <span>{SLIDER_MAX} tr+</span>
          </div>

          {/* 1-click Budget Presets */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {PRICE_PRESETS.map((preset) => {
              const active = rangeMin === preset.min && rangeMax === preset.max && hasBudgetFilter;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setRangeMin(preset.min);
                    setRangeMax(preset.max);
                    commitPriceRange(preset.min, preset.max);
                  }}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium tabular-nums transition ${
                    active
                      ? 'border-stone-900 bg-stone-900 text-white shadow-sm'
                      : 'border-stone-200/90 bg-stone-50/70 text-stone-600 hover:border-stone-300 hover:bg-white hover:text-stone-900'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Districts Card */}
        <section className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-[0_2px_8px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <MapPin className="h-3.5 w-3.5 text-teal-700" />
              Khu vực
            </div>
            <div className="flex items-center gap-1">
              <StatusPill
                status={brief.criteria.areas.status}
                onConfirm={
                  brief.criteria.areas.status === 'inferred' && selectedAreas.length > 0
                    ? () => onUpdateField('areas', selectedAreas, 'confirmed')
                    : undefined
                }
              />
              {selectedAreas.length > 0 && (
                <button
                  type="button"
                  onClick={() => onDeleteField('areas')}
                  className="rounded-full p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
                  title="Xoá khu vực"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              value={districtQuery}
              onChange={(e) => setDistrictQuery(e.target.value)}
              placeholder="Tìm quận / huyện TP.HCM..."
              className="w-full rounded-xl border border-stone-200/90 bg-stone-50/70 py-1.5 pl-8 pr-2.5 text-xs text-stone-900 placeholder:text-stone-400 transition focus:border-teal-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="mt-2.5 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-0.5">
            {filteredDistricts.map((d) => {
              const active = selectedAreas.includes(d.name);
              return (
                <button
                  key={d.code}
                  type="button"
                  onClick={() => toggleArea(d.name)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-stone-900 bg-stone-900 text-white shadow-sm'
                      : 'border-stone-200/90 bg-stone-50/60 text-stone-700 hover:border-stone-300 hover:bg-white'
                  }`}
                >
                  <span>{d.name}</span>
                  {d.active_count > 0 && (
                    <span
                      className={`font-mono text-[10px] ${
                        active ? 'text-stone-300' : 'text-stone-400'
                      }`}
                    >
                      {d.active_count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {!districtQuery.trim() && districts.length > 8 && (
            <button
              type="button"
              onClick={() => setShowAllDistricts((v) => !v)}
              className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-900"
            >
              {showAllDistricts ? (
                <>
                  Thu gọn <ChevronUp className="h-3 w-3" />
                </>
              ) : (
                <>
                  Xem tất cả {districts.length} quận/huyện <ChevronDown className="h-3 w-3" />
                </>
              )}
            </button>
          )}
        </section>

        {/* 3. Commute Anchor & Distance Radius Slider Card */}
        <section className="rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-[0_2px_8px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <Compass className="h-3.5 w-3.5 text-teal-700" />
              Gần địa điểm mốc
            </div>
            <div className="flex items-center gap-1">
              <StatusPill status={brief.criteria.commute_target.status} />
              {commute && (
                <button
                  type="button"
                  onClick={() => onDeleteField('commute_target')}
                  className="rounded-full p-1 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
                  title="Xoá điểm mốc"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {commute ? (
            <div className="mt-2.5 space-y-3">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-stone-50/80 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-stone-900">{commute.label}</p>
                  {!commute.found && (
                    <p className="text-[10px] text-amber-700">Chưa có toạ độ trong dữ liệu</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowPlacePicker((v) => !v)}
                  className="shrink-0 text-[11px] font-medium text-teal-700 hover:text-teal-900"
                >
                  Đổi
                </button>
              </div>

              {commute.found && (
                <div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-stone-500">Bán kính tìm kiếm</span>
                    <span className="font-mono font-semibold text-stone-900 tabular-nums">
                      {radiusDraft > 0 ? `≤ ${radiusDraft} km` : 'Không giới hạn'}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Bán kính khoảng cách (km)"
                    min={0}
                    max={15}
                    step={1}
                    value={radiusDraft}
                    onPointerDown={() => setDraggingRadius(true)}
                    onChange={(e) => setRadiusDraft(Number(e.target.value))}
                    onPointerUp={() => commitRadius(radiusDraft)}
                    onTouchEnd={() => commitRadius(radiusDraft)}
                    onKeyUp={() => commitRadius(radiusDraft)}
                    className="gofind-range-single mt-2 w-full bg-stone-200"
                    style={{
                      background: `linear-gradient(to right, #0f766e 0%, #059669 ${(radiusDraft / 15) * 100}%, #e7e5e4 ${(radiusDraft / 15) * 100}%, #e7e5e4 100%)`
                    }}
                  />
                  <div className="mt-1 flex justify-between font-mono text-[10px] text-stone-400">
                    <span>Mọi</span>
                    <span>5 km</span>
                    <span>10 km</span>
                    <span>15 km</span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-2.5 space-y-2">
              <button
                type="button"
                onClick={() => onUseCurrentLocation()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-teal-200/90 bg-teal-50/70 px-3 py-2 text-xs font-medium text-teal-900 transition hover:border-teal-400 hover:bg-teal-50"
              >
                <LocateFixed className="h-3.5 w-3.5 text-teal-700" />
                Dùng vị trí hiện tại (GPS)
              </button>
              <button
                type="button"
                onClick={() => setShowPlacePicker((v) => !v)}
                className="flex w-full items-center justify-between rounded-xl border border-dashed border-stone-300 bg-stone-50/50 px-3 py-2 text-xs text-stone-600 transition hover:border-teal-500 hover:bg-white hover:text-stone-900"
              >
                <span>Hoặc chọn điểm mốc có sẵn...</span>
                <ChevronDown className="h-3.5 w-3.5 text-stone-400" />
              </button>
            </div>
          )}

          {showPlacePicker && (
            <div className="mt-2.5 space-y-2 border-t border-stone-100 pt-2.5">
              <button
                type="button"
                onClick={async () => {
                  await onUseCurrentLocation();
                  setShowPlacePicker(false);
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-teal-200/90 bg-teal-50/70 px-2.5 py-1.5 text-[11px] font-medium text-teal-900 transition hover:bg-teal-50"
              >
                <LocateFixed className="h-3 w-3 text-teal-700" />
                Cập nhật theo vị trí hiện tại (GPS)
              </button>
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                {places.map((p) => {
                  const active = commute?.place_id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectPlace(p)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? 'border-stone-900 bg-stone-900 text-white'
                          : 'border-stone-200 bg-stone-50/70 text-stone-700 hover:border-teal-400 hover:bg-white'
                      }`}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={customPlaceText}
                  onChange={(e) => setCustomPlaceText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submitCustomPlace();
                  }}
                  placeholder="Hoặc nhập tên địa điểm khác..."
                  className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs text-stone-900 placeholder:text-stone-400 focus:border-teal-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={submitCustomPlace}
                  className="rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-stone-800"
                >
                  Chọn
                </button>
              </div>
            </div>
          )}
        </section>

        {/* 4. Bedrooms & Pet Policy Card */}
        <section className="space-y-3.5 rounded-2xl border border-stone-200/80 bg-white p-3.5 shadow-[0_2px_8px_rgba(15,23,42,0.03)]">
          {/* Bedrooms */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                <BedDouble className="h-3.5 w-3.5 text-teal-700" />
                Phòng ngủ
              </div>
              <div className="flex items-center gap-1">
                <StatusPill
                  status={brief.criteria.bedrooms.status}
                  onConfirm={
                    brief.criteria.bedrooms.status === 'inferred' && brief.criteria.bedrooms.value
                      ? () => onUpdateField('bedrooms', brief.criteria.bedrooms.value, 'confirmed')
                      : undefined
                  }
                />
                {brief.criteria.bedrooms.status !== 'missing' && (
                  <button
                    type="button"
                    onClick={() => onDeleteField('bedrooms')}
                    className="rounded-full p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {BEDROOM_OPTIONS.map((n) => {
                const active = brief.criteria.bedrooms.value === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() =>
                      active
                        ? onDeleteField('bedrooms')
                        : onUpdateField('bedrooms', n, 'confirmed')
                    }
                    className={`rounded-xl border py-1.5 text-xs font-medium tabular-nums transition ${
                      active
                        ? 'border-stone-900 bg-stone-900 text-white shadow-sm'
                        : 'border-stone-200/90 bg-stone-50/60 text-stone-700 hover:border-stone-300 hover:bg-white'
                    }`}
                  >
                    {n} PN
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-stone-100" />

          {/* Pet policy */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                <PawPrint className="h-3.5 w-3.5 text-teal-700" />
                Thú cưng
              </div>
              <div className="flex items-center gap-1">
                <StatusPill
                  status={brief.criteria.pet_policy.status}
                  onConfirm={
                    brief.criteria.pet_policy.status === 'inferred' &&
                    brief.criteria.pet_policy.value
                      ? () =>
                          onUpdateField('pet_policy', brief.criteria.pet_policy.value, 'confirmed')
                      : undefined
                  }
                />
                {brief.criteria.pet_policy.status !== 'missing' && (
                  <button
                    type="button"
                    onClick={() => onDeleteField('pet_policy')}
                    className="rounded-full p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {PET_OPTIONS.map((p) => {
                const active = brief.criteria.pet_policy.value === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() =>
                      active
                        ? onDeleteField('pet_policy')
                        : onUpdateField('pet_policy', p.value, 'confirmed')
                    }
                    className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                      active
                        ? 'border-stone-900 bg-stone-900 text-white shadow-sm'
                        : 'border-stone-200/90 bg-stone-50/60 text-stone-700 hover:border-stone-300 hover:bg-white'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* 5. Optional Viewing Schedule (collapsible unless already set) */}
        <section className="rounded-2xl border border-stone-200/80 bg-white shadow-[0_2px_8px_rgba(15,23,42,0.03)]">
          <button
            type="button"
            onClick={() => setShowSchedule((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-3 text-left"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <Calendar className="h-3.5 w-3.5 text-teal-700" />
              Lịch đi xem dự kiến
              {hasScheduleCriteria && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              )}
            </div>
            {showSchedule || hasScheduleCriteria ? (
              <ChevronUp className="h-3.5 w-3.5 text-stone-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-stone-400" />
            )}
          </button>

          {(showSchedule || hasScheduleCriteria) && (
            <div className="space-y-3 border-t border-stone-100 px-3.5 pb-3.5 pt-3">
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-medium text-stone-500">Ngày xem nhà</label>
                  <div className="flex items-center gap-1">
                    <StatusPill status={brief.criteria.viewing_date.status} />
                    {brief.criteria.viewing_date.status !== 'missing' && (
                      <button
                        type="button"
                        onClick={() => onDeleteField('viewing_date')}
                        className="rounded-full p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="date"
                  value={brief.criteria.viewing_date.value ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) onDeleteField('viewing_date');
                    else onUpdateField('viewing_date', v, 'confirmed');
                  }}
                  className="mt-1.5 w-full rounded-xl border border-stone-200 bg-stone-50/70 px-2.5 py-1.5 text-xs text-stone-900 focus:border-teal-600 focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500">
                    <Clock className="h-3 w-3" /> Khung giờ
                  </span>
                  <div className="flex items-center gap-1">
                    <StatusPill status={brief.criteria.viewing_time.status} />
                    {brief.criteria.viewing_time.status !== 'missing' && (
                      <button
                        type="button"
                        onClick={() => onDeleteField('viewing_time')}
                        className="rounded-full p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {TIME_OPTIONS.map((t) => {
                    const active = brief.criteria.viewing_time.value === t.value;
                    return (
                      <button
                        key={t.value}
                        type="button"
                        onClick={() =>
                          active
                            ? onDeleteField('viewing_time')
                            : onUpdateField('viewing_time', t.value, 'confirmed')
                        }
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                          active
                            ? 'border-stone-900 bg-stone-900 text-white'
                            : 'border-stone-200/90 bg-stone-50/60 text-stone-700 hover:border-stone-300 hover:bg-white'
                        }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Primary Search CTA with live match count */}
      <div className="border-t border-stone-200/80 bg-white/90 p-3.5 backdrop-blur-sm">
        <button
          type="button"
          disabled={sending || activeCriteriaCount === 0}
          onClick={() => onQuickSearch()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-3.5 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:bg-stone-300"
        >
          <Search className="h-3.5 w-3.5" />
          {activeCriteriaCount === 0
            ? 'Chọn ít nhất 1 tiêu chí'
            : liveMatchCount > 0
              ? `Xem ${liveMatchCount} căn phù hợp ngay`
              : '0 căn khớp · Xem gợi ý nới tiêu chí'}
        </button>
      </div>
    </aside>
  );
};
