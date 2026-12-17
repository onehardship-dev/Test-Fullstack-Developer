import type { AppDatabase } from '../db/database.js';
import type {
  BriefCriterion,
  BriefFieldKey,
  CommuteTarget,
  CriterionStatus,
  PendingConflict,
  PetPolicy,
  SearchBrief
} from '../types.js';
import { daysBetweenVnDates, formatVnYmd } from '../core/normalizer.js';
import { removeVietnameseDiacritics } from '../core/geoAndDedupe.js';

const DEFAULT_USER_ID = 'default_user';

function emptyCriterion<T>(): BriefCriterion<T> {
  return {
    value: null,
    status: 'missing',
    source: null,
    updated_at: null,
    confirmed_at: null
  };
}

export function createEmptyBrief(nowIso: string): SearchBrief {
  return {
    user_id: DEFAULT_USER_ID,
    version: 1,
    updated_at: nowIso,
    criteria: {
      areas: emptyCriterion<string[]>(),
      max_price_vnd: emptyCriterion<number>(),
      min_price_vnd: emptyCriterion<number>(),
      bedrooms: emptyCriterion<number>(),
      pet_policy: emptyCriterion<PetPolicy>(),
      commute_target: emptyCriterion<CommuteTarget>(),
      viewing_date: emptyCriterion<string>(),
      viewing_time: emptyCriterion<string>()
    },
    pending_conflicts: []
  };
}

function valuesAreEqual(field: BriefFieldKey, a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (field === 'areas' && Array.isArray(a) && Array.isArray(b)) {
    const sa = [...a].map(removeVietnameseDiacritics).sort();
    const sb = [...b].map(removeVietnameseDiacritics).sort();
    return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
  }
  if (field === 'commute_target') {
    const ca = a as CommuteTarget;
    const cb = b as CommuteTarget;
    const distSame = (ca.max_distance_km ?? null) === (cb.max_distance_km ?? null);
    if (!distSame) return false;
    if (ca.place_id && cb.place_id) return ca.place_id === cb.place_id;
    return removeVietnameseDiacritics(ca.label) === removeVietnameseDiacritics(cb.label);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface ExtractedCriterionUpdate {
  field: BriefFieldKey;
  value: unknown;
  status: 'confirmed' | 'inferred';
  source: string;
  explicitOverride?: boolean;
}

export class BriefStateMachine {
  constructor(private readonly db: AppDatabase) {}

  public async getBrief(currentTimeVn: string): Promise<SearchBrief> {
    const row = await this.db.get<{ brief_json: string }>(
      'SELECT brief_json FROM search_briefs WHERE user_id = ?',
      [DEFAULT_USER_ID]
    );

    const brief = row
      ? (JSON.parse(row.brief_json) as SearchBrief)
      : createEmptyBrief(currentTimeVn);

    const refreshed = this.refreshStaleStatuses(brief, currentTimeVn);
    if (!row || refreshed.changed) {
      await this.saveBrief(refreshed.brief);
    }
    return refreshed.brief;
  }

  public async saveBrief(brief: SearchBrief): Promise<void> {
    await this.db.run(
      `INSERT INTO search_briefs (user_id, brief_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         brief_json = excluded.brief_json,
         updated_at = excluded.updated_at`,
      [brief.user_id, JSON.stringify(brief), brief.updated_at]
    );
  }

  private refreshStaleStatuses(
    brief: SearchBrief,
    currentTimeVn: string
  ): { brief: SearchBrief; changed: boolean } {
    let changed = false;
    const todayYmd = formatVnYmd(currentTimeVn);
    const clone: SearchBrief = JSON.parse(JSON.stringify(brief)) as SearchBrief;

    const vDate = clone.criteria.viewing_date;
    if (vDate.value && vDate.status !== 'stale' && vDate.value < todayYmd) {
      vDate.status = 'stale';
      changed = true;
    }

    const keys: BriefFieldKey[] = [
      'areas',
      'max_price_vnd',
      'min_price_vnd',
      'bedrooms',
      'pet_policy',
      'commute_target'
    ];
    for (const k of keys) {
      const c = clone.criteria[k];
      if (
        c.value !== null &&
        c.updated_at &&
        c.status !== 'stale' &&
        daysBetweenVnDates(c.updated_at, currentTimeVn) > 30
      ) {
        c.status = 'stale';
        changed = true;
      }
    }

    return { brief: clone, changed };
  }

  public async mergeUpdates(
    updates: ExtractedCriterionUpdate[],
    currentTimeVn: string
  ): Promise<{ brief: SearchBrief; new_conflicts: PendingConflict[] }> {
    const brief = await this.getBrief(currentTimeVn);
    const newConflicts: PendingConflict[] = [];
    let mutated = false;

    for (const upd of updates) {
      const existing = brief.criteria[upd.field] as BriefCriterion<unknown>;

      if (valuesAreEqual(upd.field, existing.value, upd.value)) {
        if (existing.status === 'stale' && upd.status === 'confirmed') {
          existing.status = 'confirmed';
          existing.updated_at = currentTimeVn;
          existing.confirmed_at = currentTimeVn;
          existing.source = upd.source;
          mutated = true;
        }
        continue;
      }

      const isConflictCandidate =
        existing.status === 'confirmed' &&
        existing.value !== null &&
        !upd.explicitOverride &&
        (upd.field === 'max_price_vnd' ||
          upd.field === 'bedrooms' ||
          upd.field === 'pet_policy' ||
          upd.field === 'areas');

      if (isConflictCandidate) {
        const conflict: PendingConflict = {
          field: upd.field,
          confirmed_value: existing.value,
          new_value: upd.value,
          detected_at: currentTimeVn
        };
        brief.pending_conflicts = brief.pending_conflicts.filter((c) => c.field !== upd.field);
        brief.pending_conflicts.push(conflict);
        newConflicts.push(conflict);
        mutated = true;
        continue;
      }

      const nextStatus: CriterionStatus = upd.status === 'confirmed' ? 'confirmed' : 'inferred';
      (brief.criteria[upd.field] as BriefCriterion<unknown>) = {
        value: upd.value,
        status: nextStatus,
        source: upd.source,
        updated_at: currentTimeVn,
        confirmed_at: nextStatus === 'confirmed' ? currentTimeVn : null
      };
      brief.pending_conflicts = brief.pending_conflicts.filter((c) => c.field !== upd.field);
      mutated = true;
    }

    if (mutated) {
      brief.version += 1;
      brief.updated_at = currentTimeVn;
      await this.saveBrief(brief);
    }

    return { brief, new_conflicts: newConflicts };
  }

  public async updateCriterionFromUser(
    field: BriefFieldKey,
    value: unknown,
    status: 'confirmed' | 'inferred',
    currentTimeVn: string,
    source = 'ui:user_edit'
  ): Promise<SearchBrief> {
    const brief = await this.getBrief(currentTimeVn);
    if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
      (brief.criteria[field] as BriefCriterion<unknown>) = emptyCriterion();
    } else {
      (brief.criteria[field] as BriefCriterion<unknown>) = {
        value,
        status,
        source,
        updated_at: currentTimeVn,
        confirmed_at: status === 'confirmed' ? currentTimeVn : null
      };
    }
    brief.pending_conflicts = brief.pending_conflicts.filter((c) => c.field !== field);
    brief.version += 1;
    brief.updated_at = currentTimeVn;
    await this.saveBrief(brief);
    return brief;
  }

  public async deleteCriterion(field: BriefFieldKey, currentTimeVn: string): Promise<SearchBrief> {
    return this.updateCriterionFromUser(field, null, 'confirmed', currentTimeVn, 'ui:user_delete');
  }

  public async clearAllCriteria(currentTimeVn: string): Promise<SearchBrief> {
    const prev = await this.getBrief(currentTimeVn);
    const cleared = createEmptyBrief(currentTimeVn);
    cleared.version = prev.version + 1;
    await this.saveBrief(cleared);
    return cleared;
  }

  public async resolveConflict(
    field: BriefFieldKey,
    choice: 'keep_old' | 'use_new',
    currentTimeVn: string
  ): Promise<SearchBrief> {
    const brief = await this.getBrief(currentTimeVn);
    const conflict = brief.pending_conflicts.find((c) => c.field === field);
    if (!conflict) return brief;

    if (choice === 'use_new') {
      (brief.criteria[field] as BriefCriterion<unknown>) = {
        value: conflict.new_value,
        status: 'confirmed',
        source: 'user:conflict_resolution',
        updated_at: currentTimeVn,
        confirmed_at: currentTimeVn
      };
    }
    brief.pending_conflicts = brief.pending_conflicts.filter((c) => c.field !== field);
    brief.version += 1;
    brief.updated_at = currentTimeVn;
    await this.saveBrief(brief);
    return brief;
  }

  public toCompactPromptObject(brief: SearchBrief): Record<string, unknown> {
    const compact: Record<string, unknown> = {};
    for (const [key, crit] of Object.entries(brief.criteria)) {
      if (crit.status !== 'missing' && crit.value !== null) {
        compact[key] = { v: crit.value, s: crit.status };
      }
    }
    return compact;
  }
}
