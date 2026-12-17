import { describe, expect, it } from 'vitest';
import {
  daysBetweenVnDates,
  parseVietnameseDate,
  parseVietnameseMoney
} from '../src/core/normalizer.js';

describe('Vietnamese Money Normalizer', () => {
  it('parses common colloquial Vietnamese amounts', () => {
    expect(parseVietnameseMoney('ngân sách 10 củ')[0]).toMatchObject({
      amount_vnd: 10_000_000,
      bound: 'exact'
    });
    expect(parseVietnameseMoney('tối đa 12 triệu')[0]).toMatchObject({
      amount_vnd: 12_000_000,
      bound: 'max'
    });
    expect(parseVietnameseMoney('1 tỏi 2')[0]).toMatchObject({
      amount_vnd: 1_200_000_000
    });
    expect(parseVietnameseMoney('dưới 12tr5')[0]).toMatchObject({
      amount_vnd: 12_500_000,
      bound: 'max'
    });
    expect(parseVietnameseMoney('tầm 9 triệu rưỡi')[0]).toMatchObject({
      amount_vnd: 9_500_000,
      bound: 'approx'
    });
    expect(parseVietnameseMoney('8500k trở xuống')[0]).toMatchObject({
      amount_vnd: 8_500_000,
      bound: 'max'
    });
    expect(parseVietnameseMoney('từ 11.500.000đ')[0]).toMatchObject({
      amount_vnd: 11_500_000,
      bound: 'min'
    });
  });

  it('handles billion with 3-digit fractional tail accurately', () => {
    expect(parseVietnameseMoney('1 tỷ 250')[0]?.amount_vnd).toBe(1_250_000_000);
    expect(parseVietnameseMoney('1.5 tỏi')[0]?.amount_vnd).toBe(1_500_000_000);
  });
});

describe('Vietnamese Date & Time Normalizer (+07:00)', () => {
  // Thursday, 2026-12-17 13:35 +07:00
  const NOW = '2026-12-17T13:35:00+07:00';

  it('parses "thứ 7 này" and "thứ 7 tuần sau" anchored to VN time', () => {
    const thisSat = parseVietnameseDate('đặt lịch vào thứ 7 này', NOW);
    expect(thisSat[0]).toMatchObject({
      iso_date: '2026-12-19',
      inferred: false,
      time_hint: null
    });

    const nextSat = parseVietnameseDate('xem nhà thứ 7 tuần sau lúc 3h chiều', NOW);
    expect(nextSat[0]).toMatchObject({
      iso_date: '2026-12-26',
      inferred: false,
      time_hint: '15:00'
    });
  });

  it('parses relative days, explicit DD/MM, and morning/afternoon hints', () => {
    expect(parseVietnameseDate('ngày mai 9h sáng', NOW)[0]).toMatchObject({
      iso_date: '2026-12-18',
      time_hint: '09:00'
    });
    expect(parseVietnameseDate('chủ nhật này buổi chiều', NOW)[0]).toMatchObject({
      iso_date: '2026-12-20',
      time_hint: 'afternoon'
    });
    expect(parseVietnameseDate('ngày 25/12 lúc 14:30', NOW)[0]).toMatchObject({
      iso_date: '2026-12-25',
      time_hint: '14:30'
    });
  });

  it('does not misread "tối đa" or task IDs like T1/T2 as time/weekdays', () => {
    expect(parseVietnameseDate('Chạy nhiệm vụ T2 ở Bình Thạnh', NOW)).toHaveLength(0);
    const parsed = parseVietnameseDate('tối đa 12 triệu vào thứ 7 này', NOW);
    expect(parsed[0]).toMatchObject({
      iso_date: '2026-12-19',
      time_hint: null
    });
  });

  it('computes VN date difference accurately for stale price (>30 days)', () => {
    expect(daysBetweenVnDates('2026-11-16', NOW)).toBe(31);
    expect(daysBetweenVnDates('2026-11-20', NOW)).toBe(27);
  });
});
