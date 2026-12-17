export type UserRole = 'guest' | 'renter' | 'owner';
export type PetPolicy = 'none' | 'cat_ok' | 'dog_ok' | 'all_ok' | 'unknown';
export type CriterionStatus = 'confirmed' | 'inferred' | 'missing' | 'stale';

export type BriefFieldKey =
  | 'areas'
  | 'max_price_vnd'
  | 'min_price_vnd'
  | 'bedrooms'
  | 'pet_policy'
  | 'commute_target'
  | 'viewing_date'
  | 'viewing_time';

export interface BriefCriterion<T = unknown> {
  value: T | null;
  status: CriterionStatus;
  source: string | null;
  updated_at: string | null;
  confirmed_at: string | null;
}

export interface CommuteTarget {
  place_id: string | null;
  label: string;
  found: boolean;
  max_distance_km?: number | null;
  lat?: number | null;
  lng?: number | null;
}

export interface PendingConflict {
  field: BriefFieldKey;
  confirmed_value: unknown;
  new_value: unknown;
  detected_at: string;
}

export interface SearchBrief {
  user_id: string;
  version: number;
  updated_at: string;
  criteria: {
    areas: BriefCriterion<string[]>;
    max_price_vnd: BriefCriterion<number>;
    min_price_vnd: BriefCriterion<number>;
    bedrooms: BriefCriterion<number>;
    pet_policy: BriefCriterion<PetPolicy>;
    commute_target: BriefCriterion<CommuteTarget>;
    viewing_date: BriefCriterion<string>;
    viewing_time: BriefCriterion<string>;
  };
  pending_conflicts: PendingConflict[];
}

export interface ListingCard {
  id: string;
  title: string;
  area: string;
  address_hint: string;
  price_vnd: number;
  price_updated_at: string;
  is_stale_price: boolean;
  bedrooms: number;
  size_m2: number;
  pet_policy: PetPolicy;
  description: string;
  has_injection_signal: boolean;
  contact: {
    owner_id: string;
    name: string;
    phone: string;
    phone_masked: boolean;
  };
  viewing_slots: string[];
  available_slots_on_date?: string[];
  posted_at: string;
  status: string;
  duplicate_ids?: string[];
  distance_km?: number | null;
  distance_label?: string | null;
  score?: number;
}

export interface ComparisonRow {
  listing_id: string;
  title: string;
  area: string;
  price_vnd: number;
  is_stale_price: boolean;
  size_m2: number;
  bedrooms: number;
  pet_policy: PetPolicy;
  distance_km: number | null;
  distance_note: string;
  available_slots_count: number;
  duplicate_count: number;
}

export interface QuickReply {
  id: string;
  label: string;
  message: string;
  payload?: Record<string, unknown>;
}

export interface ConfirmationParams {
  action_type: 'book_viewing_and_message' | 'book_viewing' | 'send_owner_message';
  listing_id: string;
  listing_title: string;
  owner_name: string;
  masked_phone: string;
  viewing_slot: string | null;
  message_text: string;
}

export interface PendingConfirmation {
  id: string;
  confirm_token: string;
  params_hash: string;
  status: 'PENDING' | 'CONSUMED' | 'SUPERSEDED' | 'EXPIRED' | 'CANCELLED';
  params: ConfirmationParams;
  created_at: string;
  expires_at: string;
  executed_at?: string | null;
}

export interface ChatMessagePayload {
  assumptions?: string[];
  question?: string | null;
  quick_replies?: QuickReply[];
  listing_cards?: ListingCard[];
  comparison_table?: ComparisonRow[];
  draft_message?: string | null;
  advisor_note?: string | null;
  pending_confirmation?: PendingConfirmation | null;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  turn: number;
  role: 'user' | 'assistant';
  content: string;
  payload: ChatMessagePayload | null;
  created_at: string;
}

export interface PlanSubtask {
  id: string;
  goal: string;
  agent: string;
  allowed_tools: string[];
  depends_on: string[];
  done_when: string;
  budget: {
    max_input_tokens: number;
    max_output_tokens: number;
    max_model_calls: number;
    timeout_ms: number;
  };
  needs_confirmation: boolean;
  on_failure: {
    max_retries: number;
    fallback: string;
    replan_if: string;
  };
  status: string;
  tokens_used: number;
  duration_ms: number;
  note?: string;
}

export interface TaskPlan {
  plan_id: string;
  task_id: string;
  turn: number;
  execution_mode?: 'code_only' | 'hybrid_mock' | 'hybrid_live';
  budget_status?: 'ok' | 'warning_75' | 'exceeded_100';
  code_subtasks?: number;
  llm_subtasks?: number;
  duration_ms?: number;
  created_at: string;
  user_goal: string;
  total_budget: {
    max_input_tokens: number;
    max_output_tokens: number;
    max_total_tokens: number;
    max_model_calls: number;
    timeout_ms: number;
    warn_at_ratio?: number;
  };
  parallel_groups: Array<{
    group_id: string;
    subtasks: string[];
    sync_at: string;
  }>;
  replan_triggers: string[];
  replanned_reason?: string | null;
  subtasks: PlanSubtask[];
}

export interface AuditLogEntry {
  id: string;
  confirmation_id: string;
  action_type: string;
  listing_id: string;
  role: UserRole;
  params_hash: string;
  params_snapshot: ConfirmationParams;
  status: 'EXECUTED' | 'REJECTED';
  reason?: string | null;
  created_at: string;
}

export interface EvaluationLog {
  run_id: string;
  model: string;
  provider_host: string;
  summary?: {
    total_tasks: number;
    total_calls: number;
    total_input_tokens: number;
    total_cached_input_tokens: number;
    total_output_tokens: number;
    total_tokens: number;
    code_only_tasks: number;
    hybrid_tasks: number;
  };
  tasks: Array<{
    task_id: string;
    duration_ms: number;
    plan: Record<string, unknown> | null;
    subtasks: Array<{
      id: string;
      agent?: string;
      kind?: 'code' | 'llm';
      status: string;
      tokens_used: number;
      token_budget: number;
      duration_ms?: number;
    }>;
    calls: Array<{
      call_id: string;
      turn: number;
      agent: string;
      subtask_id: string;
      purpose: string;
      input_tokens: number;
      cached_input_tokens: number;
      output_tokens: number;
      usage_source: 'provider' | 'estimated';
      retry_of: string | null;
      latency_ms: number;
    }>;
    totals: {
      calls: number;
      input_tokens: number;
      cached_input_tokens?: number;
      output_tokens: number;
      total_tokens: number;
      budget_cap?: number;
      budget_used_pct?: number;
    };
  }>;
}

export interface SafeModelSettings {
  mode: 'live' | 'mock';
  configured: boolean;
  base_url: string;
  provider_host: string;
  model: string;
  masked_key: string;
}

export interface JudgeState {
  role: UserRole;
  owner_id: string;
  current_time_vn: string;
  task_id: string;
  run_id: string;
  active_session_id: string;
}

export interface DistrictMeta {
  code: string;
  name: string;
  city: string;
  active_count: number;
}

export interface PlaceMeta {
  id: string;
  name: string;
  aliases: string[];
}

export interface AppStateResponse {
  judge: JudgeState;
  settings: SafeModelSettings;
  brief: SearchBrief;
  messages: ChatMessage[];
  plans: TaskPlan[];
  audit_logs: AuditLogEntry[];
  bookings: Array<{
    id: string;
    listing_id: string;
    viewing_slot: string | null;
    status: string;
    created_at: string;
  }>;
  evaluation_log: EvaluationLog;
  meta: {
    storage_mode: 'prod' | 'mock';
    db_engine: 'postgresql+postgis' | 'sqlite';
    owners: Array<{ owner_id: string; name: string }>;
    areas: string[];
    districts: DistrictMeta[];
    places: PlaceMeta[];
    total_listings: number;
    active_listings: number;
    live_match_count: number;
  };
}
