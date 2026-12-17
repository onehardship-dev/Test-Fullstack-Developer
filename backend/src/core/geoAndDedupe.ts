import type { Place, RawListing } from '../types.js';
import { daysBetweenVnDates } from './normalizer.js';

export function removeVietnameseDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

/**
 * Haversine great-circle distance in kilometers (estimated straight-line distance).
 */
export function calcHaversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function resolvePlaceByQuery(query: string, places: Place[]): Place | null {
  const normQuery = removeVietnameseDiacritics(query);
  if (!normQuery) return null;

  for (const place of places) {
    const candidates = [place.name, ...place.aliases].map(removeVietnameseDiacritics);
    if (candidates.some((c) => c === normQuery || normQuery.includes(c) || c.includes(normQuery))) {
      return place;
    }
  }
  return null;
}

export function isStalePrice(priceUpdatedAt: string, currentTimeVn: string): boolean {
  if (!priceUpdatedAt) return false;
  return daysBetweenVnDates(priceUpdatedAt, currentTimeVn) > 30;
}

export interface DedupeResult {
  deduped: Array<{
    primary: RawListing;
    duplicate_ids: string[];
  }>;
  duplicate_groups: Array<{
    primary_id: string;
    duplicate_ids: string[];
  }>;
}

function areListingsDuplicates(a: RawListing, b: RawListing): boolean {
  if (a.id === b.id) return false;
  if (a.bedrooms !== b.bedrooms) return false;

  const sizeDiff = Math.abs(a.size_m2 - b.size_m2);
  const maxPrice = Math.max(a.price_vnd, b.price_vnd, 1);
  const priceRatio = Math.abs(a.price_vnd - b.price_vnd) / maxPrice;
  const distKm = calcHaversineKm(a.lat, a.lng, b.lat, b.lng);

  // Same physical building/unit within ~60m, very close size & price
  if (distKm <= 0.06 && sizeDiff <= 3 && priceRatio <= 0.08) {
    return true;
  }

  // Same owner, same area, nearly identical size & price within 150m
  if (
    a.contact.owner_id === b.contact.owner_id &&
    removeVietnameseDiacritics(a.area) === removeVietnameseDiacritics(b.area) &&
    distKm <= 0.15 &&
    sizeDiff <= 2 &&
    priceRatio <= 0.08
  ) {
    return true;
  }

  return false;
}

/**
 * Groups duplicate listings of the same apartment posted multiple times with different IDs/wording.
 * Keeps the most recently price-updated / posted listing as primary.
 */
export function dedupeListings(listings: RawListing[]): DedupeResult {
  const sorted = [...listings].sort((a, b) => {
    const updCmp = b.price_updated_at.localeCompare(a.price_updated_at);
    if (updCmp !== 0) return updCmp;
    return b.posted_at.localeCompare(a.posted_at);
  });

  const groups: Array<{ primary: RawListing; duplicate_ids: string[] }> = [];

  for (const item of sorted) {
    const matchedGroup = groups.find((g) => areListingsDuplicates(g.primary, item));
    if (matchedGroup) {
      matchedGroup.duplicate_ids.push(item.id);
    } else {
      groups.push({ primary: item, duplicate_ids: [] });
    }
  }

  const duplicate_groups = groups
    .filter((g) => g.duplicate_ids.length > 0)
    .map((g) => ({ primary_id: g.primary.id, duplicate_ids: g.duplicate_ids }));

  return { deduped: groups, duplicate_groups };
}
