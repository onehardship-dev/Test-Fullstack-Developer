import type { AppDatabase } from '../db/database.js';
import type {
  PetPolicy,
  Place,
  RawListing,
  SearchBrief,
  SerializedClientListing,
  SerializedModelListing,
  UserRole
} from '../types.js';
import {
  dedupeListings,
  isStalePrice,
  removeVietnameseDiacritics,
  resolvePlaceByQuery
} from '../core/geoAndDedupe.js';
import {
  serializeListingForClient,
  serializeListingForModel
} from '../core/phoneMasker.js';
import { formatVnYmd } from '../core/normalizer.js';

interface ListingDbRow {
  id: string;
  title: string;
  area: string;
  address_hint: string;
  lat: number | string;
  lng: number | string;
  price_vnd: number | string;
  price_updated_at: string;
  bedrooms: number | string;
  size_m2: number | string;
  pet_policy: PetPolicy;
  description: string;
  owner_id: string;
  owner_name: string;
  owner_phone: string;
  viewing_slots_json: string;
  posted_at: string;
  status: string;
}

export interface EvaluatedCandidate {
  listing: RawListing;
  duplicate_ids: string[];
  is_stale_price: boolean;
  distance_km: number | null;
  distance_label: string | null;
  matching_date_slots: string[];
  other_future_slots: string[];
  score: number;
}

export class DataService {
  constructor(private readonly db: AppDatabase) {}

  private mapRow(row: ListingDbRow): RawListing {
    return {
      id: row.id,
      title: row.title,
      area: row.area,
      address_hint: row.address_hint,
      lat: Number(row.lat),
      lng: Number(row.lng),
      price_vnd: Number(row.price_vnd),
      price_updated_at: row.price_updated_at,
      bedrooms: Number(row.bedrooms),
      size_m2: Number(row.size_m2),
      pet_policy: row.pet_policy,
      description: row.description,
      contact: {
        owner_id: row.owner_id,
        name: row.owner_name,
        phone: row.owner_phone
      },
      viewing_slots: JSON.parse(row.viewing_slots_json) as string[],
      posted_at: row.posted_at,
      status: row.status
    };
  }

  public async listPlaces(): Promise<Place[]> {
    const rows = await this.db.all<{
      id: string;
      name: string;
      aliases_json: string;
      lat: number | string;
      lng: number | string;
    }>('SELECT id, name, aliases_json, lat, lng FROM places ORDER BY id ASC');
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      aliases: JSON.parse(r.aliases_json) as string[],
      lat: Number(r.lat),
      lng: Number(r.lng)
    }));
  }

  public async listRawListings(activeOnly = false): Promise<RawListing[]> {
    const sql = activeOnly
      ? `SELECT id, title, area, address_hint, lat, lng, price_vnd, price_updated_at,
                bedrooms, size_m2, pet_policy, description, owner_id, owner_name, owner_phone,
                viewing_slots_json, posted_at, status
         FROM listings WHERE status = 'active' ORDER BY posted_at DESC`
      : `SELECT id, title, area, address_hint, lat, lng, price_vnd, price_updated_at,
                bedrooms, size_m2, pet_policy, description, owner_id, owner_name, owner_phone,
                viewing_slots_json, posted_at, status
         FROM listings ORDER BY id ASC`;
    const rows = await this.db.all<ListingDbRow>(sql);
    return rows.map((r) => this.mapRow(r));
  }

  public async getRawListingById(id: string): Promise<RawListing | null> {
    const row = await this.db.get<ListingDbRow>(
      `SELECT id, title, area, address_hint, lat, lng, price_vnd, price_updated_at,
              bedrooms, size_m2, pet_policy, description, owner_id, owner_name, owner_phone,
              viewing_slots_json, posted_at, status
       FROM listings WHERE id = ?`,
      [id]
    );
    return row ? this.mapRow(row) : null;
  }

  public async listKnownAreas(): Promise<string[]> {
    const rows = await this.db.all<{ area: string }>(
      `SELECT DISTINCT area FROM listings WHERE status = 'active' ORDER BY area ASC`
    );
    return rows.map((r) => r.area);
  }

  public async listKnownOwners(): Promise<Array<{ owner_id: string; name: string }>> {
    const rows = await this.db.all<{ owner_id: string; owner_name: string }>(
      `SELECT DISTINCT owner_id, owner_name FROM listings ORDER BY owner_id ASC`
    );
    return rows.map((r) => ({ owner_id: r.owner_id, name: r.owner_name }));
  }

  public async resolvePlace(query: string): Promise<Place | null> {
    return resolvePlaceByQuery(query, await this.listPlaces());
  }

  public petPolicyMatches(listingPolicy: PetPolicy, required: PetPolicy): boolean {
    if (required === 'none' || required === 'unknown') return true;
    if (required === 'cat_ok') return listingPolicy === 'cat_ok' || listingPolicy === 'all_ok';
    if (required === 'dog_ok') return listingPolicy === 'dog_ok' || listingPolicy === 'all_ok';
    if (required === 'all_ok') return listingPolicy === 'all_ok';
    return true;
  }

  public async filterAndDedupe(
    brief: SearchBrief,
    currentTimeVn: string,
    options?: {
      onlyNewSince?: { seenIds: string[]; lastSearchAt: string | null };
      relaxField?: 'max_price_vnd' | 'areas' | 'pet_policy' | 'bedrooms';
      ignoreMaxPrice?: boolean;
    }
  ): Promise<{
    items: Array<{ listing: RawListing; duplicate_ids: string[]; is_stale_price: boolean }>;
    duplicate_groups: Array<{ primary_id: string; duplicate_ids: string[] }>;
    total_raw_matched: number;
    spatial_pairs_checked: number;
  }> {
    const active = await this.listRawListings(true);

    const areas =
      options?.relaxField === 'areas'
        ? null
        : brief.criteria.areas.status !== 'missing'
          ? brief.criteria.areas.value
          : null;
    const maxPrice = options?.ignoreMaxPrice
      ? null
      : options?.relaxField === 'max_price_vnd'
        ? brief.criteria.max_price_vnd.value
          ? Math.round(brief.criteria.max_price_vnd.value * 1.15)
          : null
        : brief.criteria.max_price_vnd.status !== 'missing'
          ? brief.criteria.max_price_vnd.value
          : null;
    const minPrice =
      brief.criteria.min_price_vnd.status !== 'missing'
        ? brief.criteria.min_price_vnd.value
        : null;
    const bedrooms =
      options?.relaxField === 'bedrooms'
        ? null
        : brief.criteria.bedrooms.status !== 'missing'
          ? brief.criteria.bedrooms.value
          : null;
    const petPolicy =
      options?.relaxField === 'pet_policy'
        ? null
        : brief.criteria.pet_policy.status !== 'missing'
          ? brief.criteria.pet_policy.value
          : null;

    const normAreas = areas?.map(removeVietnameseDiacritics) ?? null;

    const filtered = active.filter((l) => {
      if (normAreas && normAreas.length > 0) {
        const lArea = removeVietnameseDiacritics(l.area);
        if (!normAreas.some((a) => lArea === a || lArea.includes(a) || a.includes(lArea))) {
          return false;
        }
      }
      if (maxPrice !== null && l.price_vnd > maxPrice) return false;
      if (minPrice !== null && l.price_vnd < minPrice) return false;
      if (bedrooms !== null && l.bedrooms !== bedrooms) return false;
      if (petPolicy !== null && !this.petPolicyMatches(l.pet_policy, petPolicy)) return false;
      return true;
    });

    const totalRawMatched = filtered.length;

    // On PostgreSQL + PostGIS, leverage ST_DWithin GIST spatial index for nearby candidate telemetry
    const spatialPairs = await this.db.findSpatialNearbyPairs(
      filtered.map((l) => l.id),
      150
    );

    const { deduped, duplicate_groups } = dedupeListings(filtered);

    let items = deduped.map((g) => ({
      listing: g.primary,
      duplicate_ids: g.duplicate_ids,
      is_stale_price: isStalePrice(g.primary.price_updated_at, currentTimeVn)
    }));

    if (options?.onlyNewSince) {
      const seenSet = new Set(options.onlyNewSince.seenIds);
      const lastSearchMs = options.onlyNewSince.lastSearchAt
        ? new Date(options.onlyNewSince.lastSearchAt).getTime()
        : 0;
      items = items.filter((item) => {
        const isUnseen = !seenSet.has(item.listing.id);
        const isNewer = new Date(item.listing.posted_at).getTime() > lastSearchMs;
        return isUnseen || (lastSearchMs > 0 && isNewer);
      });
    }

    return {
      items,
      duplicate_groups,
      total_raw_matched: totalRawMatched,
      spatial_pairs_checked: spatialPairs.length
    };
  }

  public async getAvailableSlotsForListing(
    listing: RawListing,
    targetDate: string | null,
    currentTimeVn: string
  ): Promise<{ matching_date_slots: string[]; other_future_slots: string[] }> {
    const nowMs = new Date(currentTimeVn).getTime();
    const bookedRows = await this.db.all<{ viewing_slot: string | null }>(
      `SELECT viewing_slot FROM bookings WHERE listing_id = ? AND status = 'CONFIRMED'`,
      [listing.id]
    );
    const bookedSet = new Set(bookedRows.map((r) => r.viewing_slot).filter(Boolean));

    const futureSlots = listing.viewing_slots
      .filter((s) => new Date(s).getTime() > nowMs && !bookedSet.has(s))
      .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());

    if (!targetDate) {
      return { matching_date_slots: futureSlots, other_future_slots: [] };
    }

    const matching = futureSlots.filter((s) => formatVnYmd(s) === targetDate);
    const others = futureSlots.filter((s) => formatVnYmd(s) !== targetDate);
    return { matching_date_slots: matching, other_future_slots: others };
  }

  public rankCandidates(
    items: Array<{ listing: RawListing; duplicate_ids: string[]; is_stale_price: boolean }>,
    distancesByListing: Record<string, number | null>,
    distanceLabel: string | null,
    slotsByListing: Record<string, { matching_date_slots: string[]; other_future_slots: string[] }>,
    brief: SearchBrief,
    sortBy: 'default' | 'price_asc' | 'size_desc' | 'distance_asc' = 'default'
  ): EvaluatedCandidate[] {
    const maxBudget = brief.criteria.max_price_vnd.value ?? 15_000_000;

    const evaluated: EvaluatedCandidate[] = items.map((item) => {
      const dist = distancesByListing[item.listing.id] ?? null;
      const slots = slotsByListing[item.listing.id] ?? {
        matching_date_slots: [],
        other_future_slots: []
      };

      let score = 50;
      if (!item.is_stale_price) score += 18;
      else score -= 10;

      if (dist !== null) {
        score += Math.max(0, 22 - dist * 4.5);
      }

      const budgetHeadroom = (maxBudget - item.listing.price_vnd) / Math.max(maxBudget, 1);
      score += Math.max(-5, Math.min(12, budgetHeadroom * 35));
      score += Math.min(10, (item.listing.size_m2 - 45) * 0.25);

      if (slots.matching_date_slots.length > 0) score += 14;
      else if (slots.other_future_slots.length > 0) score += 4;

      if (item.listing.pet_policy === 'all_ok') score += 2;

      return {
        listing: item.listing,
        duplicate_ids: item.duplicate_ids,
        is_stale_price: item.is_stale_price,
        distance_km: dist,
        distance_label: distanceLabel,
        matching_date_slots: slots.matching_date_slots,
        other_future_slots: slots.other_future_slots,
        score: Math.round(score * 10) / 10
      };
    });

    evaluated.sort((a, b) => {
      if (sortBy === 'price_asc') {
        if (a.listing.price_vnd !== b.listing.price_vnd) {
          return a.listing.price_vnd - b.listing.price_vnd;
        }
        return b.listing.size_m2 - a.listing.size_m2;
      }
      if (sortBy === 'size_desc') {
        if (b.listing.size_m2 !== a.listing.size_m2) {
          return b.listing.size_m2 - a.listing.size_m2;
        }
        return a.listing.price_vnd - b.listing.price_vnd;
      }
      if (sortBy === 'distance_asc') {
        if (a.distance_km !== null && b.distance_km !== null && a.distance_km !== b.distance_km) {
          return a.distance_km - b.distance_km;
        }
        return a.listing.price_vnd - b.listing.price_vnd;
      }
      if (b.score !== a.score) return b.score - a.score;
      if (a.distance_km !== null && b.distance_km !== null && a.distance_km !== b.distance_km) {
        return a.distance_km - b.distance_km;
      }
      return a.listing.price_vnd - b.listing.price_vnd;
    });

    return evaluated;
  }

  public async computeDistances(
    listings: RawListing[],
    place: Place | null
  ): Promise<Record<string, number | null>> {
    return this.db.computeDistancesToPlace(listings, place);
  }

  public serializeForClient(
    candidate: EvaluatedCandidate,
    role: UserRole,
    currentOwnerId: string
  ): SerializedClientListing {
    return serializeListingForClient(candidate.listing, role, currentOwnerId, {
      is_stale_price: candidate.is_stale_price,
      duplicate_ids: candidate.duplicate_ids,
      distance_km: candidate.distance_km,
      distance_label: candidate.distance_label,
      available_slots_on_date:
        candidate.matching_date_slots.length > 0
          ? candidate.matching_date_slots
          : candidate.other_future_slots,
      score: candidate.score
    });
  }

  public async serializeAllForClient(
    role: UserRole,
    currentOwnerId: string,
    currentTimeVn: string
  ): Promise<SerializedClientListing[]> {
    const all = await this.listRawListings(false);
    return all.map((l) =>
      serializeListingForClient(l, role, currentOwnerId, {
        is_stale_price: isStalePrice(l.price_updated_at, currentTimeVn)
      })
    );
  }

  public serializeForModel(candidate: EvaluatedCandidate): SerializedModelListing {
    return serializeListingForModel(candidate.listing, {
      is_stale_price: candidate.is_stale_price,
      distance_km: candidate.distance_km,
      matching_slots: candidate.matching_date_slots
    });
  }
}
