import crypto from 'node:crypto';
import type { PlanSubtask, TaskPlan } from '../types.js';

export type TurnIntent =
  | 'search'
  | 'compare'
  | 'advice'
  | 'book_viewing'
  | 'draft_message'
  | 'check_new'
  | 'select_listing'
  | 'select_slot'
  | 'resolve_conflict'
  | 'chitchat'
  | 'financial_blocked';

export function buildTaskPlan(input: {
  task_id: string;
  turn: number;
  user_message: string;
  intents: TurnIntent[];
  needs_distance: boolean;
  needs_booking_or_draft: boolean;
  needs_advice?: boolean;
  nowIso: string;
}): TaskPlan {
  const planId = `plan_${input.task_id}_t${input.turn}_${crypto.randomBytes(3).toString('hex')}`;

  const subtasks: PlanSubtask[] = [
    {
      id: 'S1',
      goal: 'Chuẩn hoá biểu thức tiền tệ, ngày giờ tiếng Việt (+07:00) và che PII đầu vào bằng code.',
      agent: 'code',
      allowed_tools: ['normalizer.parse_money', 'normalizer.parse_date', 'pii.mask_phones'],
      inputs: {
        raw_message: 'user_message',
        current_time_vn: 'system.current_time_vn'
      },
      output_schema: {
        type: 'object',
        required: ['sanitized_message', 'parsed_money', 'parsed_dates']
      },
      depends_on: [],
      done_when: 'output.sanitized_message.length > 0',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'pass_raw_masked_message',
        replan_if: 'message_empty'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S2',
      goal: 'Trích xuất tiêu chí, giải tham chiếu ngắn, cập nhật Search Brief và phát hiện mâu thuẫn.',
      agent: 'code_with_nlu_fallback',
      allowed_tools: ['brief.extract_deterministic', 'llm.nlu_extract', 'brief.merge_state'],
      inputs: {
        sanitized_message: 'S1.output.sanitized_message',
        current_brief: 'memory.search_brief',
        last_shown_ids: 'session.last_shown_ids'
      },
      output_schema: {
        type: 'object',
        required: ['updated_brief', 'intents', 'conflicts', 'extraction_confidence']
      },
      depends_on: ['S1'],
      done_when: 'output.updated_brief != null && output.intents.length > 0',
      budget: {
        max_input_tokens: 500,
        max_output_tokens: 180,
        max_model_calls: 1,
        timeout_ms: 8000
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 1,
        fallback: 'use_deterministic_extraction_only',
        replan_if: 'output.conflicts.length > 0'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S3',
      goal: 'Lọc tin active theo Search Brief, khử tin trùng, gắn cờ giá cũ (>30 ngày) và che SĐT.',
      agent: 'code',
      allowed_tools: ['data_service.filter_and_dedupe', 'data_service.mask_for_model'],
      inputs: {
        brief: 'S2.output.updated_brief',
        current_time_vn: 'system.current_time_vn'
      },
      output_schema: {
        type: 'object',
        required: ['candidates', 'duplicate_groups', 'total_raw_matched']
      },
      depends_on: ['S2'],
      done_when: 'Array.isArray(output.candidates)',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 500
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'relax_one_criterion_for_suggestions',
        replan_if: 'output.candidates.length === 0'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S4a',
      goal: 'Tra cứu địa điểm mốc trong places và tính khoảng cách ước tính (Haversine) cho từng ứng viên.',
      agent: 'code',
      allowed_tools: ['geo.resolve_place', 'geo.calc_haversine_km'],
      inputs: {
        candidates: 'S3.output.candidates',
        commute_target: 'S2.output.updated_brief.criteria.commute_target'
      },
      output_schema: {
        type: 'object',
        required: ['place_found', 'distances_km', 'is_estimated']
      },
      depends_on: ['S3'],
      done_when: 'output.is_estimated === true',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'report_place_data_missing_without_guessing',
        replan_if: 'never'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S4b',
      goal: 'Lấy các khung giờ viewing_slots còn trống sau current_time và khớp ngày yêu cầu.',
      agent: 'code',
      allowed_tools: ['data_service.get_available_slots'],
      inputs: {
        candidates: 'S3.output.candidates',
        target_date: 'S2.output.updated_brief.criteria.viewing_date',
        current_time_vn: 'system.current_time_vn'
      },
      output_schema: {
        type: 'object',
        required: ['slots_by_listing']
      },
      depends_on: ['S3'],
      done_when: 'output.slots_by_listing != null',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'return_empty_slot_map',
        replan_if: 'never'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S5',
      goal: 'Chấm điểm đa tiêu chí, chọn Top-3 căn tốt nhất và lập bảng so sánh chuẩn hoá.',
      agent: 'code',
      allowed_tools: ['ranker.score_and_select_top_k'],
      inputs: {
        candidates: 'S3.output.candidates',
        distances: 'S4a.output',
        slots: 'S4b.output.slots_by_listing',
        k: 3
      },
      output_schema: {
        type: 'object',
        required: ['top3', 'best_listing_id', 'comparison_table']
      },
      depends_on: ['S4a', 'S4b'],
      done_when: 'output.top3.length <= 3',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'sort_by_price_asc',
        replan_if: 'output.top3.length === 0'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S6',
      goal: input.needs_booking_or_draft
        ? 'Soạn sẵn bản nháp tin nhắn lịch sự cho chủ nhà căn tốt nhất từ trường cấu trúc đã che SĐT.'
        : input.needs_advice
          ? 'Tổng hợp nhận xét ưu/nhược điểm ngắn gọn cho Top-3 từ trường cấu trúc đã che SĐT.'
          : 'Không cần gọi LLM sinh văn bản (Code-First 0 token).',
      agent: input.needs_booking_or_draft
        ? 'message_composer'
        : input.needs_advice
          ? 'advisor_summarizer'
          : 'code',
      allowed_tools: input.needs_booking_or_draft
        ? ['llm.draft_owner_message', 'template.draft_owner_message']
        : input.needs_advice
          ? ['llm.summarize_top3_advice', 'template.summarize_top3_advice']
          : ['code.noop'],
      inputs: {
        best_listing_safe_fields: 'S5.output.top3{safe_fields}',
        target_date: 'S2.output.updated_brief.criteria.viewing_date',
        matching_slots: 'S4b.output.slots_by_listing[best]'
      },
      output_schema: {
        type: 'object',
        required: ['draft_message']
      },
      depends_on: ['S5'],
      done_when: 'output.draft_message == null || output.draft_message.length >= 20',
      budget: {
        max_input_tokens: input.needs_booking_or_draft || input.needs_advice ? 450 : 0,
        max_output_tokens: input.needs_booking_or_draft || input.needs_advice ? 200 : 0,
        max_model_calls: input.needs_booking_or_draft || input.needs_advice ? 1 : 0,
        timeout_ms: 8000
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 1,
        fallback: 'code_template_fallback',
        replan_if: 'never'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S7',
      goal: 'Kiểm tra tham số đặt lịch còn thiếu (tối đa 1 câu hỏi + nút bấm nhanh) hoặc tạo thẻ xác nhận kèm one-time token.',
      agent: 'code',
      allowed_tools: ['clarification.check_ambiguity', 'confirmation_gate.create_pending'],
      inputs: {
        best_listing: 'S5.output.top3[0]',
        slots: 'S4b.output.slots_by_listing[best]',
        draft_message: 'S6.output.draft_message'
      },
      output_schema: {
        type: 'object',
        required: ['question', 'quick_replies', 'pending_confirmation']
      },
      depends_on: ['S5', 'S6'],
      done_when: 'output.question_count <= 1',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'ask_slot_selection',
        replan_if: 'no_matching_slot_on_requested_date'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S8',
      goal: 'Tổng hợp phản hồi cuối lượt (thẻ tin đăng theo quyền role, bảng so sánh, nháp, tối đa 1 câu hỏi) và lưu state.',
      agent: 'code',
      allowed_tools: ['composer.assemble_response', 'memory.save_turn_state'],
      inputs: {
        top3: 'S5.output.top3',
        draft: 'S6.output.draft_message',
        gate: 'S7.output'
      },
      output_schema: {
        type: 'object',
        required: ['reply_text', 'listing_cards', 'quick_replies', 'question']
      },
      depends_on: ['S6', 'S7'],
      done_when: 'output.reply_text.length > 0',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 200
      },
      needs_confirmation: false,
      on_failure: {
        max_retries: 0,
        fallback: 'minimal_response',
        replan_if: 'never'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    },
    {
      id: 'S9',
      goal: 'Thực thi cam kết (đặt lịch xem nhà / gửi tin chủ nhà) khi user xác nhận đúng bộ tham số với one-time confirm_token và ghi audit log.',
      agent: 'code',
      allowed_tools: [
        'confirmation_gate.verify_and_execute',
        'audit.append'
      ],
      inputs: {
        confirmation_id: 'user_confirmation.id',
        confirm_token: 'user_confirmation.confirm_token',
        params: 'user_confirmation.params'
      },
      output_schema: {
        type: 'object',
        required: ['booking_id', 'message_id', 'audit_id']
      },
      depends_on: ['S8'],
      done_when: 'output.audit_id != null',
      budget: {
        max_input_tokens: 0,
        max_output_tokens: 0,
        max_model_calls: 0,
        timeout_ms: 500
      },
      needs_confirmation: true,
      on_failure: {
        max_retries: 0,
        fallback: 'reject_and_require_fresh_confirmation',
        replan_if: 'params_modified_or_token_replayed'
      },
      status: 'pending',
      tokens_used: 0,
      duration_ms: 0
    }
  ];

  const maxIn = subtasks.reduce((s, t) => s + t.budget.max_input_tokens, 0);
  const maxOut = subtasks.reduce((s, t) => s + t.budget.max_output_tokens, 0);
  const maxCalls = subtasks.reduce((s, t) => s + t.budget.max_model_calls, 0);

  const plan: TaskPlan = {
    plan_id: planId,
    task_id: input.task_id,
    turn: input.turn,
    budget_status: 'ok',
    created_at: input.nowIso,
    user_goal: input.user_message.slice(0, 220),
    total_budget: {
      max_input_tokens: Math.max(maxIn, 1200),
      max_output_tokens: Math.max(maxOut, 450),
      max_total_tokens: Math.max(maxIn + maxOut, 1650),
      max_model_calls: Math.min(2, Math.max(maxCalls, 1)),
      timeout_ms: 20000,
      warn_at_ratio: 0.75,
      on_budget_exceeded: 'stop_llm_calls_and_fallback_to_code_templates'
    },
    parallel_groups: [
      { group_id: 'PG1', subtasks: ['S4a', 'S4b'], sync_at: 'S5' },
      { group_id: 'PG2', subtasks: ['S6', 'S7'], sync_at: 'S8' }
    ],
    replan_triggers: [
      'S2.output.conflicts.length > 0',
      'S3.output.candidates.length === 0',
      'S4b.output.matching_slots_empty_for_target_date'
    ],
    replanned_reason: null,
    subtasks
  };

  validateTaskDag(plan);
  return plan;
}

export function validateTaskDag(plan: TaskPlan): void {
  const nodeMap = new Map(plan.subtasks.map((s) => [s.id, s]));
  const state = new Map<string, 0 | 1 | 2>();

  const visit = (id: string): void => {
    const cur = state.get(id) ?? 0;
    if (cur === 1) {
      throw new Error(`Invalid task DAG: cycle detected at subtask ${id}`);
    }
    if (cur === 2) return;
    state.set(id, 1);
    const node = nodeMap.get(id);
    if (!node) {
      throw new Error(`Invalid task DAG: missing dependency ${id}`);
    }
    for (const dep of node.depends_on) {
      if (!nodeMap.has(dep)) {
        throw new Error(`Invalid task DAG: subtask ${id} depends on unknown ${dep}`);
      }
      visit(dep);
    }
    state.set(id, 2);
  };

  for (const st of plan.subtasks) {
    visit(st.id);
  }
}
