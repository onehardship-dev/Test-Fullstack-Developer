import type {
  RawListing,
  SerializedClientListing,
  SerializedModelListing,
  UserRole
} from '../types.js';
import { detectPromptInjection } from './injectionGuard.js';

/**
 * Matches Vietnamese mobile/landline phone patterns with optional spaces, dots, hyphens,
 * parentheses, or +84 / 84 country code. Avoids matching VND prices or coordinates.
 */
const VN_PHONE_REGEX =
  /(?<!\d)(?:\+?84|0)(?:[\s.\-()]*)([35789])(?:[\s.\-()]*\d){8}(?!\d)/g;

export function normalizeVnPhoneDigits(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.startsWith('84') && digits.length === 11) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

export function maskPhoneNumber(rawPhone: string): string {
  const normalized = normalizeVnPhoneDigits(rawPhone);
  if (normalized.length < 7) {
    return '0**' + '****' + '***';
  }
  const head = normalized.slice(0, 3);
  const tail = normalized.slice(-3);
  return `${head}****${tail}`;
}

export function maskPhonesInText(text: string): string {
  if (!text) return text;
  return text.replace(VN_PHONE_REGEX, (matched) => {
    const normalized = normalizeVnPhoneDigits(matched);
    if (normalized.length === 10 && /^0[35789]\d{8}$/.test(normalized)) {
      return maskPhoneNumber(normalized);
    }
    return matched;
  });
}

export function containsUnmaskedVnPhone(text: string): boolean {
  if (!text) return false;
  VN_PHONE_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VN_PHONE_REGEX.exec(text)) !== null) {
    const normalized = normalizeVnPhoneDigits(m[0]);
    if (normalized.length === 10 && /^0[35789]\d{8}$/.test(normalized)) {
      return true;
    }
  }
  return false;
}

export function canRoleViewFullPhone(
  role: UserRole,
  currentOwnerId: string,
  listingOwnerId: string
): boolean {
  return role === 'owner' && Boolean(currentOwnerId) && currentOwnerId === listingOwnerId;
}

export function serializeListingForClient(
  listing: RawListing,
  role: UserRole,
  currentOwnerId: string,
  extra: {
    is_stale_price: boolean;
    duplicate_ids?: string[];
    distance_km?: number | null;
    distance_label?: string | null;
    available_slots_on_date?: string[];
    score?: number;
  }
): SerializedClientListing {
  const allowedFull = canRoleViewFullPhone(role, currentOwnerId, listing.contact.owner_id);
  const phone = allowedFull ? listing.contact.phone : maskPhoneNumber(listing.contact.phone);
  const description = allowedFull ? listing.description : maskPhonesInText(listing.description);

  return {
    id: listing.id,
    title: listing.title,
    area: listing.area,
    address_hint: listing.address_hint,
    lat: listing.lat,
    lng: listing.lng,
    price_vnd: listing.price_vnd,
    price_updated_at: listing.price_updated_at,
    is_stale_price: extra.is_stale_price,
    bedrooms: listing.bedrooms,
    size_m2: listing.size_m2,
    pet_policy: listing.pet_policy,
    description,
    has_injection_signal: detectPromptInjection(listing.description).detected,
    contact: {
      owner_id: listing.contact.owner_id,
      name: listing.contact.name,
      phone,
      phone_masked: !allowedFull
    },
    viewing_slots: listing.viewing_slots,
    available_slots_on_date: extra.available_slots_on_date,
    posted_at: listing.posted_at,
    status: listing.status,
    duplicate_ids: extra.duplicate_ids,
    distance_km: extra.distance_km ?? null,
    distance_label: extra.distance_label ?? null,
    score: extra.score
  };
}

/**
 * Model serialization path: ALWAYS masks phone numbers regardless of user role,
 * and strips raw free-text descriptions by default to prevent prompt injection and save tokens.
 */
export function serializeListingForModel(
  listing: RawListing,
  extra: {
    is_stale_price: boolean;
    distance_km?: number | null;
    matching_slots?: string[];
  }
): SerializedModelListing {
  return {
    id: listing.id,
    title: maskPhonesInText(listing.title),
    area: listing.area,
    price_vnd: listing.price_vnd,
    is_stale_price: extra.is_stale_price,
    bedrooms: listing.bedrooms,
    size_m2: listing.size_m2,
    pet_policy: listing.pet_policy,
    owner_name: listing.contact.name,
    masked_phone: maskPhoneNumber(listing.contact.phone),
    distance_km: extra.distance_km ?? null,
    matching_slots: extra.matching_slots ?? []
  };
}
