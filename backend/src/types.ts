export type UserRole = 'guest' | 'renter' | 'owner';

export type PetPolicy = 'none' | 'cat_ok' | 'dog_ok' | 'all_ok' | 'unknown';

export type CriterionStatus = 'confirmed' | 'inferred' | 'missing' | 'stale';

export type JourneyStage =
  | 'discovery'
  | 'shortlist'
  | 'contact_viewing'
  | 'negotiation'
  | 'deposit';

export interface Place {
  id: string;
  name: string;
  aliases: string[];
  lat: number;
  lng: number;
}

export interface ListingContact {
  owner_id: string;
  name: string;
  phone: string;
}

export interface RawListing {
  id: string;
  title: string;
  area: string;
  address_hint: string;
  lat: number;
  lng: number;
  price_vnd: number;
  price_updated_at: string;
  bedrooms: number;
  size_m2: number;
  pet_policy: PetPolicy;
  description: string;
  contact: ListingContact;
  viewing_slots: string[];
  posted_at: string;
  status: string;
}

export interface SerializedClientListing {
  id: string;
  title: string;
  area: string;
  address_hint: string;
  lat: number;
  lng: number;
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

export interface SerializedModelListing {
  id: string;
  title: string;
  area: string;
  price_vnd: number;
  is_stale_price: boolean;
  bedrooms: number;
  size_m2: number;
  pet_policy: PetPolicy;
  owner_name: string;
  masked_phone: string;
  distance_km?: number | null;
  matching_slots?: string[];
}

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

export type BriefFieldKey =
  | 'areas'
  | 'max_price_vnd'
  | 'min_price_vnd'
  | 'bedrooms'
  | 'pet_policy'
  | 'commute_target'
  | 'viewing_date'
  | 'viewing_time';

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

export interface SubtaskBudget {
  max_input_tokens: number;
  max_output_tokens: number;
  max_model_calls: number;
  timeout_ms: number;
}

export interface SubtaskFailurePolicy {
  max_retries: number;
  fallback: string;
  replan_if: string;
}

export interface PlanSubtask {
  id: string;
  goal: string;
  agent: string;
  allowed_tools: string[];
  inputs: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  depends_on: string[];
  done_when: string;
  budget: SubtaskBudget;
  needs_confirmation: boolean;
  on_failure: SubtaskFailurePolicy;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed' | 'waiting_confirmation' | 'replanned';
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
  created_at: string;
  user_goal: string;
  total_budget: {
    max_input_tokens: number;
    max_output_tokens: number;
    max_total_tokens: number;
    max_model_calls: number;
    timeout_ms: number;
    warn_at_ratio: number;
    on_budget_exceeded: string;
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

export interface TokenCallLog {
  call_id: string;
  task_id: string;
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
  created_at: string;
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

export interface ChatTurnResponse {
  session_id: string;
  turn: number;
  task_id: string;
  stage: JourneyStage;
  reply_text: string;
  assumptions: string[];
  question: string | null;
  quick_replies: QuickReply[];
  listing_cards: SerializedClientListing[];
  comparison_table: ComparisonRow[];
  draft_message: string | null;
  advisor_note?: string | null;
  pending_confirmation: PendingConfirmation | null;
  brief: SearchBrief;
  plan: TaskPlan;
}

export interface JudgeRuntimeState {
  role: UserRole;
  owner_id: string;
  current_time_vn: string;
  task_id: string;
  run_id: string;
}
