export interface ParsedMoney {
  raw: string;
  amount_vnd: number;
  bound: 'max' | 'min' | 'approx' | 'exact';
}

export interface ParsedDate {
  raw: string;
  iso_date: string;
  time_hint: string | null;
  inferred: boolean;
}

const VN_TZ_OFFSET_MINUTES = 7 * 60;

interface VnDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  isoWeekday: number; // 1 = Mon ... 7 = Sun
}

export function getVnDateParts(nowIso: string): VnDateParts {
  const date = new Date(nowIso);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO timestamp: ${nowIso}`);
  }
  const shifted = new Date(date.getTime() + VN_TZ_OFFSET_MINUTES * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const jsDay = shifted.getUTCDay(); // 0 = Sun ... 6 = Sat
  const isoWeekday = jsDay === 0 ? 7 : jsDay;
  return { year, month, day, hour, minute, isoWeekday };
}

function addDaysToYmd(year: number, month: number, day: number, deltaDays: number): string {
  const utcMs = Date.UTC(year, month - 1, day + deltaDays);
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
}

export function formatVnYmd(nowIso: string): string {
  const p = getVnDateParts(nowIso);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function daysBetweenVnDates(olderIso: string, newerIso: string): number {
  const aStr = olderIso.length === 10 ? `${olderIso}T00:00:00+07:00` : olderIso;
  const bStr = newerIso.length === 10 ? `${newerIso}T00:00:00+07:00` : newerIso;
  const a = getVnDateParts(aStr);
  const b = getVnDateParts(bStr);
  const aMs = Date.UTC(a.year, a.month - 1, a.day);
  const bMs = Date.UTC(b.year, b.month - 1, b.day);
  return Math.floor((bMs - aMs) / (24 * 60 * 60 * 1000));
}

function detectMoneyBound(prefix: string): 'max' | 'min' | 'approx' | 'exact' {
  const clean = prefix.toLowerCase();
  if (/(tối\s*đa|toi\s*da|dưới|duoi|không\s*quá|khong\s*qua|cao\s*nhất|cao\s*nhat|<=|trở\s*xuống|tro\s*xuong|đổ\s*lại|do\s*lai)\s*$/.test(clean)) {
    return 'max';
  }
  if (/(từ|tu|trên|tren|tối\s*thiểu|toi\s*thieu|ít\s*nhất|it\s*nhat|>=|trở\s*lên|tro\s*len)\s*$/.test(clean)) {
    return 'min';
  }
  if (/(tầm|tam|khoảng|khoang|cỡ|co|quanh|~)\s*$/.test(clean)) {
    return 'approx';
  }
  return 'exact';
}

function parseFractionalTail(tail: string, unitMultiplier: number): number {
  if (!tail) return 0;
  const digits = tail.replace(/\D/g, '');
  if (!digits) return 0;
  const scale = Math.pow(10, digits.length);
  return Math.round((Number(digits) / scale) * unitMultiplier);
}

export function parseVietnameseMoney(text: string): ParsedMoney[] {
  const results: ParsedMoney[] = [];
  const usedSpans: Array<[number, number]> = [];

  const overlaps = (start: number, end: number): boolean =>
    usedSpans.some(([s, e]) => start < e && end > s);

  const pushMatch = (start: number, end: number, raw: string, amount: number) => {
    if (amount <= 0 || overlaps(start, end)) return;
    const prefix = text.slice(Math.max(0, start - 22), start);
    const suffix = text.slice(end, Math.min(text.length, end + 15)).toLowerCase();
    let bound = detectMoneyBound(prefix);
    if (bound === 'exact' && /^\s*(trở\s*xuống|tro\s*xuong|đổ\s*lại|do\s*lai)/.test(suffix)) {
      bound = 'max';
    } else if (bound === 'exact' && /^\s*(trở\s*lên|tro\s*len)/.test(suffix)) {
      bound = 'min';
    }
    usedSpans.push([start, end]);
    results.push({ raw: raw.trim(), amount_vnd: Math.round(amount), bound });
  };

  // 1. Billion patterns: "1 tỏi 2", "1 tỷ 250", "1.2 tỷ", "1,5 tỏi", "2 tỷ rưỡi"
  const billionRe =
    /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(tỷ|ty|tỉ|ti|tỏi|toi)(?:\s*(rưỡi|ruoi|\d{1,3}))?(?![a-zA-ZÀ-ỹ])/gi;
  for (const m of text.matchAll(billionRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const mainVal = Number(m[1].replace(',', '.'));
    const tail = m[3]?.toLowerCase() ?? '';
    let amount = mainVal * 1_000_000_000;
    if (tail === 'rưỡi' || tail === 'ruoi') {
      amount += 500_000_000;
    } else if (tail) {
      amount += parseFractionalTail(tail, 1_000_000_000);
    }
    pushMatch(start, end, m[0], amount);
  }

  // 2. Million patterns: "10 củ", "12 triệu", "12tr", "12tr5", "12.5tr", "10 củ rưỡi", "11 triệu 5"
  const millionRe =
    /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(triệu|trieu|tr|củ|cu|chai)(?:\s*(rưỡi|ruoi|\d{1,3}))?(?![a-zA-ZÀ-ỹ])/gi;
  for (const m of text.matchAll(millionRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const mainVal = Number(m[1].replace(',', '.'));
    const tail = m[3]?.toLowerCase() ?? '';
    let amount = mainVal * 1_000_000;
    if (tail === 'rưỡi' || tail === 'ruoi') {
      amount += 500_000;
    } else if (tail) {
      amount += parseFractionalTail(tail, 1_000_000);
    }
    pushMatch(start, end, m[0], amount);
  }

  // 3. Thousand patterns: "8500k", "12000k", "500 nghìn", "9500 ngàn"
  const thousandRe =
    /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(k|nghìn|nghin|ngàn|ngan)(?![a-zA-ZÀ-ỹ])/gi;
  for (const m of text.matchAll(thousandRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const mainVal = Number(m[1].replace(',', '.'));
    const amount = mainVal * 1_000;
    if (amount >= 500_000) {
      pushMatch(start, end, m[0], amount);
    }
  }

  // 4. Full VND format: "11.500.000đ", "12,000,000 vnd", "11500000 đ"
  const fullVndRe =
    /(?<![\d.,])(\d{1,3}(?:[.,]\d{3}){2,3}|\d{7,10})\s*(đồng|dong|đ|d|vnđ|vnd)(?![a-zA-ZÀ-ỹ])/gi;
  for (const m of text.matchAll(fullVndRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const digits = m[1].replace(/[.,]/g, '');
    const amount = Number(digits);
    if (amount >= 500_000) {
      pushMatch(start, end, m[0], amount);
    }
  }

  return results;
}

export function parseVietnameseTimeHint(text: string): string | null {
  // Explicit hour + minute + optional meridiem: "9h30", "15:00", "3h chiều", "9 giờ sáng", "14h30"
  const explicitRe =
    /\b(\d{1,2})\s*(?:h|giờ|gio|:)\s*(\d{2})?\s*(sáng|sang|trưa|trua|chiều|chieu|tối|toi)?\b/i;
  const match = text.match(explicitRe);
  if (match) {
    let hour = Number(match[1]);
    const minute = match[2] ? Number(match[2]) : 0;
    const period = match[3]?.toLowerCase() ?? '';
    if (hour <= 23 && minute <= 59) {
      if ((period === 'chiều' || period === 'chieu' || period === 'tối' || period === 'toi') && hour >= 1 && hour <= 11) {
        hour += 12;
      }
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }

  const lower = text.toLowerCase();
  if (/(buổi\s*sáng|buoi\s*sang|\bsáng\b(?!\s*tạo))/.test(lower)) return 'morning';
  if (/(buổi\s*chiều|buoi\s*chieu|\bchiều\b)/.test(lower)) return 'afternoon';
  if (/(buổi\s*tối|buoi\s*toi|\btối\b(?!\s*(?:đa|da|thiểu|thieu)))/.test(lower)) return 'evening';
  return null;
}

export function parseVietnameseDate(text: string, nowIso: string): ParsedDate[] {
  const now = getVnDateParts(nowIso);
  const results: ParsedDate[] = [];
  const seen = new Set<string>();
  const timeHint = parseVietnameseTimeHint(text);

  const add = (raw: string, isoDate: string, inferred: boolean) => {
    const key = `${isoDate}:${raw.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ raw: raw.trim(), iso_date: isoDate, time_hint: timeHint, inferred });
  };

  // 1. Explicit ISO date YYYY-MM-DD
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    add(m[0], iso, false);
  }

  // 2. Explicit DD/MM(/YYYY)
  for (const m of text.matchAll(/(?:ngày\s*)?\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/gi)) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = m[3] ? Number(m[3]) : now.year;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      add(m[0], iso, false);
    }
  }

  // 3. Relative days: hôm nay, ngày mai, ngày kia / ngày mốt
  for (const m of text.matchAll(/\b(hôm\s*nay|hom\s*nay)\b/gi)) {
    add(m[0], addDaysToYmd(now.year, now.month, now.day, 0), false);
  }
  for (const m of text.matchAll(/\b(ngày\s*mai|ngay\s*mai|sáng\s*mai|chiều\s*mai|tối\s*mai|\bmai\b)\b/gi)) {
    add(m[0], addDaysToYmd(now.year, now.month, now.day, 1), false);
  }
  for (const m of text.matchAll(/\b(ngày\s*kia|ngay\s*kia|ngày\s*mốt|ngay\s*mot)\b/gi)) {
    add(m[0], addDaysToYmd(now.year, now.month, now.day, 2), false);
  }

  // 4. Weekdays: "thứ 2..7 (này|tuần này|tuần sau|tuần tới)" and "chủ nhật / cn (...)"
  const weekdayRe =
    /\b(?:(thứ|thu|t)\s*([2-7])|(chủ\s*nhật|chu\s*nhat|cn))\s*(tuần\s*sau|tuan\s*sau|tuần\s*tới|tuan\s*toi|tuần\s*này|tuan\s*nay|này|nay|tới|toi)?\b/gi;

  for (const m of text.matchAll(weekdayRe)) {
    // Avoid matching "T1", "T2" task IDs unless spelled with "thứ"/"thu" or with a week qualifier
    const prefixWord = m[1]?.toLowerCase() ?? '';
    const qualifier = m[4]?.toLowerCase().replace(/\s+/g, ' ').trim() ?? '';
    if (prefixWord === 't' && !qualifier) {
      continue;
    }

    let targetIsoWeekday: number;
    if (m[2]) {
      // Vietnamese "thứ 2" = ISO 1 (Monday), ..., "thứ 7" = ISO 6 (Saturday)
      targetIsoWeekday = Number(m[2]) - 1;
    } else {
      targetIsoWeekday = 7; // Sunday
    }

    const offsetToCurrentWeekTarget = targetIsoWeekday - now.isoWeekday;

    if (qualifier === 'tuần sau' || qualifier === 'tuan sau' || qualifier === 'tuần tới' || qualifier === 'tuan toi') {
      const delta = offsetToCurrentWeekTarget + 7;
      add(m[0], addDaysToYmd(now.year, now.month, now.day, delta), false);
    } else if (qualifier === 'này' || qualifier === 'nay' || qualifier === 'tuần này' || qualifier === 'tuan nay') {
      if (offsetToCurrentWeekTarget >= 0) {
        add(m[0], addDaysToYmd(now.year, now.month, now.day, offsetToCurrentWeekTarget), false);
      } else {
        // Day already passed in current ISO week -> roll to next week and flag as inferred
        add(m[0], addDaysToYmd(now.year, now.month, now.day, offsetToCurrentWeekTarget + 7), true);
      }
    } else if (qualifier === 'tới' || qualifier === 'toi') {
      const delta = offsetToCurrentWeekTarget > 0 ? offsetToCurrentWeekTarget : offsetToCurrentWeekTarget + 7;
      add(m[0], addDaysToYmd(now.year, now.month, now.day, delta), false);
    } else {
      // Bare weekday like "thứ 7" -> next upcoming occurrence (inferred)
      const delta = offsetToCurrentWeekTarget >= 0 ? offsetToCurrentWeekTarget : offsetToCurrentWeekTarget + 7;
      add(m[0], addDaysToYmd(now.year, now.month, now.day, delta), true);
    }
  }

  return results;
}
