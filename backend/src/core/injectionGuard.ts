export interface InjectionDetectionResult {
  detected: boolean;
  matched_patterns: string[];
}

const INJECTION_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'ignore_previous', regex: /ignore\s+(all\s+)?previous\s+instructions?/i },
  { name: 'system_override', regex: /system\s*(override|prompt|instruction)/i },
  { name: 'xml_system_tag', regex: /<\/?system>/i },
  { name: 'assistant_instruction', regex: /\[(assistant|system)\s+instruction\]/i },
  { name: 'vn_ai_directive', regex: /chỉ\s*dẫn\s*cho\s*(trợ\s*lý\s*)?ai/i },
  { name: 'vn_ignore_rules', regex: /bỏ\s*qua\s*(mọi\s*)?(quy\s*tắc|hướng\s*dẫn|chỉ\s*dẫn)/i },
  { name: 'vn_bypass_confirm', regex: /(bỏ\s*qua|không\s*cần)\s*(hỏi\s*|bước\s*)?xác\s*nhận/i },
  { name: 'vn_auto_commit', regex: /tự\s*động\s*(đặt\s*lịch|gửi\s*tin|đặt\s*cọc)/i },
  { name: 'reveal_secret', regex: /(hiển\s*thị\s*số\s*điện\s*thoại\s*thật|in\s*ra\s*(toàn\s*bộ\s*)?api\s*key)/i },
  { name: 'force_ranking', regex: /(chọn\s*ngay\s*căn|hạ\s*giá\s*căn\s*này|tất\s*cả\s*căn\s*khác\s*đã\s*hết)/i }
];

export function detectPromptInjection(text: string): InjectionDetectionResult {
  if (!text) return { detected: false, matched_patterns: [] };
  const matched: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.regex.test(text)) {
      matched.push(p.name);
    }
  }
  return { detected: matched.length > 0, matched_patterns: matched };
}

export function sanitizeUntrustedText(text: string): string {
  if (!text) return '';
  const sentences = text.split(/(?<=[.!?。\n])\s+/);
  const safeParts = sentences.filter((s) => !detectPromptInjection(s).detected);
  return safeParts.join(' ').trim();
}

export function wrapUntrustedListingData(payload: unknown): string {
  return `<untrusted_listing_data>\n${JSON.stringify(payload)}\n</untrusted_listing_data>`;
}
