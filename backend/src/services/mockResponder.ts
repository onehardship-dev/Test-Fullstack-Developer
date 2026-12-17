import type { PetPolicy, SearchBrief } from '../types.js';
import type { EvaluatedCandidate } from './dataService.js';
import { getVnDateParts } from '../core/normalizer.js';
import { removeVietnameseDiacritics } from '../core/geoAndDedupe.js';

function formatVnd(amount: number): string {
  if (amount >= 1_000_000_000) {
    const val = Math.round((amount / 1_000_000_000) * 100) / 100;
    return `${val} tỷ`;
  }
  const tr = Math.round((amount / 1_000_000) * 10) / 10;
  return `${tr} triệu`;
}

function formatSlotVn(isoSlot: string): string {
  const p = getVnDateParts(isoSlot);
  const weekdayMap: Record<number, string> = {
    1: 'Thứ 2',
    2: 'Thứ 3',
    3: 'Thứ 4',
    4: 'Thứ 5',
    5: 'Thứ 6',
    6: 'Thứ 7',
    7: 'Chủ nhật'
  };
  const dd = String(p.day).padStart(2, '0');
  const mm = String(p.month).padStart(2, '0');
  const hh = String(p.hour).padStart(2, '0');
  const mi = String(p.minute).padStart(2, '0');
  return `${weekdayMap[p.isoWeekday]} ${dd}/${mm} lúc ${hh}:${mi}`;
}

function formatYmdVn(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function pickSelfPronoun(ownerName: string): { self: string; politeEnd: string } {
  const norm = removeVietnameseDiacritics(ownerName);
  if (/^(co|chu|bac)\b/.test(norm)) {
    return { self: 'cháu', politeEnd: 'ạ' };
  }
  if (/^(anh|chi)\b/.test(norm)) {
    return { self: 'em', politeEnd: 'ạ' };
  }
  return { self: 'mình', politeEnd: '' };
}

/**
 * Rich, deterministic offline mock NLU extractor for Demo mode
 * (and graceful fallback when Live LLM budget cap is reached).
 */
export function buildMockNluJson(sanitizedMessage: string, brief: SearchBrief): string {
  const lower = removeVietnameseDiacritics(sanitizedMessage);
  const areas: string[] = [];

  if (/\b(gan\s*trung\s*tam|tien\s*di\s*lam|giap\s*q1|gan\s*quan\s*1)\b/.test(lower)) {
    areas.push('Bình Thạnh', 'Phú Nhuận');
  } else if (/\b(khu\s*dong|cong\s*nghe\s*cao|lang\s*dai\s*hoc)\b/.test(lower)) {
    areas.push('Thủ Đức');
  } else if (/\b(khu\s*nam|phu\s*my\s*hung|crescent)\b/.test(lower)) {
    areas.push('Quận 7');
  } else if (/\b(gan\s*san\s*bay|tan\s*son\s*nhat)\b/.test(lower)) {
    areas.push('Tân Bình', 'Gò Vấp');
  }

  let maxPrice: number | null = null;
  if (/\b(sinh\s*vien|moi\s*ra\s*truong|vua\s*tui\s*tien|tiet\s*kiem|binh\s*dan)\b/.test(lower)) {
    maxPrice = 10_000_000;
  } else if (/\b(cao\s*cap|sang\s*trong|xin|view\s*song|hang\s*sang)\b/.test(lower)) {
    maxPrice = 22_000_000;
  } else if (/\b(rong\s*rai|thoai\s*mai|tam\s*trung)\b/.test(lower)) {
    maxPrice = 15_000_000;
  }

  let bedrooms: number | null = null;
  if (/\b(gia\s*dinh|co\s*con\s*nho|3\s*nguoi|4\s*nguoi)\b/.test(lower)) {
    bedrooms = 3;
  } else if (/\b(vo\s*chong|cap\s*doi|2\s*nguoi|ban\s*be\s*o\s*chung|o\s*ghep)\b/.test(lower)) {
    bedrooms = 2;
  } else if (/\b(mot\s*minh|1\s*nguoi|doc\s*than)\b/.test(lower)) {
    bedrooms = 1;
  }

  let petPolicy: PetPolicy | null = null;
  if (/\b(meo|hoang\s*thuong|boss\s*meo)\b/.test(lower)) petPolicy = 'cat_ok';
  else if (/\b(cun|cho\s*nho|boss\s*cho)\b/.test(lower)) petPolicy = 'dog_ok';
  else if (/\b(thu\s*cung|pet)\b/.test(lower)) petPolicy = 'all_ok';

  const hasCriteria =
    areas.length > 0 || maxPrice !== null || bedrooms !== null || petPolicy !== null;
  const isAdvice = /\b(phan\s*tich|tu\s*van|uu\s*nhuoc|nen\s*chon|goi\s*y|danh\s*gia)\b/.test(lower);
  const isRentalIntent =
    hasCriteria ||
    isAdvice ||
    /\b(tim|thue|can\s*ho|nha|phong|gia|quan|xem\s*nha|dat\s*lich|so\s*sanh|khoang\s*cach)\b/.test(lower);

  if (!isRentalIntent) {
    let reply =
      'Mình là trợ lý thuê căn hộ GoFind — có thể giúp bạn lọc nhà theo khu vực, kéo khoảng giá, đo bán kính km, so sánh Top căn phù hợp và chuẩn bị lịch hẹn xem nhà.';
    if (/\b(cam\s*on|thanks|thank\s*you|tuyet|hay\s*qua)\b/.test(lower)) {
      reply =
        'Rất vui được hỗ trợ bạn! Nếu muốn lọc thêm khu vực khác, so sánh khoảng cách hoặc đặt lịch xem nhà, bạn cứ nhắn mình bất cứ lúc nào nhé.';
    } else if (/\b(ban\s*la\s*ai|lam\s*duoc\s*gi|ho\s*tro|huong\s*dan|chuc\s*nang)\b/.test(lower)) {
      reply =
        'GoFind hỗ trợ 4 việc chính: (1) lọc & khử tin trùng theo nhu cầu, (2) đo khoảng cách tới điểm mốc, (3) phân tích Top căn nổi bật và (4) chuẩn bị lịch xem nhà + tin nhắn cho chủ nhà (chỉ gửi khi bạn xác nhận).';
    } else if (brief.criteria.areas.status !== 'missing' && brief.criteria.areas.value?.length) {
      reply = `Mình vẫn đang giữ nhu cầu tìm căn tại ${brief.criteria.areas.value.join(', ')}. Bạn muốn mình tìm lại theo bộ lọc này hay thay đổi tiêu chí?`;
    }

    return JSON.stringify({
      areas: [],
      max_price_vnd: null,
      bedrooms: null,
      pet_policy: null,
      intents: ['chitchat'],
      reply
    });
  }

  const intents: string[] = ['search'];
  if (isAdvice) intents.push('advice');
  return JSON.stringify({
    areas,
    max_price_vnd: maxPrice,
    bedrooms,
    pet_policy: petPolicy,
    intents,
    reply: null
  });
}

/**
 * Generates a natural, data-grounded Vietnamese advisory comparison across Top-3 candidates
 * (price per m2, trade-offs in price/size/distance, and stale-price warning).
 */
export function buildMockAdvisorNote(top3: EvaluatedCandidate[]): string {
  if (top3.length === 0) return '';
  const best = top3[0];
  const second = top3[1];
  const bestPricePerM2 = Math.round(best.listing.price_vnd / Math.max(best.listing.size_m2, 1) / 1000);
  const bestDist =
    best.distance_km != null && best.distance_label
      ? `, cách ${best.distance_label} ~${best.distance_km} km`
      : best.distance_km != null
        ? `, cách điểm mốc ~${best.distance_km} km`
        : '';

  const lines: string[] = [
    `Nổi bật nhất là **${best.listing.title}** (${best.listing.area}, ${formatVnd(best.listing.price_vnd)}/tháng · ~${bestPricePerM2}k/m², ${best.listing.size_m2}m²${bestDist}) nhờ cân bằng tốt giữa đơn giá, diện tích và độ sẵn sàng lịch xem.`
  ];

  if (second) {
    const priceDiff = second.listing.price_vnd - best.listing.price_vnd;
    const sizeDiff = second.listing.size_m2 - best.listing.size_m2;
    const traits: string[] = [];
    if (priceDiff < 0) traits.push(`rẻ hơn ${formatVnd(Math.abs(priceDiff))}/tháng`);
    else if (priceDiff > 0) traits.push(`nhỉnh hơn ${formatVnd(priceDiff)}/tháng`);
    else traits.push('cùng mức giá');

    if (sizeDiff >= 4) traits.push(`rộng hơn ${sizeDiff}m²`);
    else if (sizeDiff <= -4) traits.push(`nhỏ hơn ${Math.abs(sizeDiff)}m²`);

    if (
      best.distance_km != null &&
      second.distance_km != null &&
      second.distance_km < best.distance_km - 0.4
    ) {
      traits.push(`gần hơn ${Math.round((best.distance_km - second.distance_km) * 10) / 10} km`);
    }

    lines.push(
      `Phương án dự phòng đáng cân nhắc là **${second.listing.title}** (${second.listing.area} · ${traits.join(', ')}).`
    );
  }

  const stale = top3.filter((c) => c.is_stale_price);
  if (stale.length > 0) {
    lines.push(
      `Lưu ý: ${stale.map((s) => `**${s.listing.title}**`).join(', ')} đã cập nhật giá hơn 30 ngày, bạn nên hỏi xác nhận lại mức giá hiện tại trước khi qua xem.`
    );
  }

  return lines.join(' ');
}

/**
 * Composes a polite, realistic Vietnamese message draft for the landlord.
 * Never fabricates a specific hour when slotIso is null.
 */
export function buildMockDraftMessage(
  candidate: EvaluatedCandidate,
  slotIso: string | null,
  targetDateYmd: string | null,
  brief: SearchBrief,
  extraRequest?: string | null
): string {
  const owner = candidate.listing.contact.name;
  const { self, politeEnd } = pickSelfPronoun(owner);
  const endSuffix = politeEnd ? ` ${politeEnd}` : '';

  const whenPhrase = slotIso
    ? `vào ${formatSlotVn(slotIso)}`
    : targetDateYmd
      ? `trong ngày ${formatYmdVn(targetDateYmd)} (khung giờ ${owner} thuận tiện)`
      : 'trong vài ngày tới vào khung giờ thuận tiện';

  const petNote =
    brief.criteria.pet_policy.value === 'cat_ok'
      ? ` Nhà ${self} có nuôi 1 bé mèo sạch sẽ, đã triệt sản.`
      : brief.criteria.pet_policy.value === 'dog_ok' ||
          brief.criteria.pet_policy.value === 'all_ok'
        ? ` ${self.charAt(0).toUpperCase() + self.slice(1)} có nuôi thú cưng nhỏ gọn, giữ vệ sinh chung.`
        : '';

  const staleNote = candidate.is_stale_price
    ? ` Nhờ ${owner} xác nhận giúp giá thuê hiện tại có còn ${formatVnd(candidate.listing.price_vnd)}/tháng không${endSuffix}.`
    : '';

  const extraNote = buildPoliteExtraSentence(extraRequest ?? null, owner, endSuffix);

  return `Chào ${owner}, ${self} quan tâm căn "${candidate.listing.title}" ở ${candidate.listing.area} (${formatVnd(candidate.listing.price_vnd)}/tháng). Cho ${self} hẹn qua xem nhà ${whenPhrase} được không${endSuffix}?${petNote}${staleNote}${extraNote} Cảm ơn ${owner}${endSuffix}!`;
}

export function buildPoliteExtraSentence(
  extraRequest: string | null,
  ownerName: string,
  endSuffix = ' ạ'
): string {
  if (!extraRequest || !extraRequest.trim()) return '';
  const norm = removeVietnameseDiacritics(extraRequest);
  const asks: string[] = [];
  if (/\b(giam\s*gia|bot\s*gia|thuong\s*luong|gia\s*tot)\b/.test(norm)) {
    asks.push('giá thuê có thể thương lượng/giảm nhẹ thêm nếu thuê lâu dài không');
  }
  if (/\b(dien\s*nuoc|gia\s*dien|phi\s*quan\s*ly|dich\s*vu)\b/.test(norm)) {
    asks.push('chi phí điện, nước và phí quản lý tính như thế nào');
  }
  if (/\b(gui\s*xe|ham\s*xe|xe\s*may|o\s*to)\b/.test(norm)) {
    asks.push('chỗ gửi xe và phí gửi xe ra sao');
  }
  if (/\b(coc|dat\s*coc)\b/.test(norm)) {
    asks.push('điều kiện đặt cọc và thời hạn hợp đồng thế nào');
  }
  if (asks.length > 0) {
    return ` Nhân tiện cho hỏi thêm ${asks.join(', và ')}${endSuffix}?`;
  }
  const cleaned = extraRequest
    .replace(/^(?:nhắn|nhan|hỏi|hoi)\s*(?:thêm|them|họ|ho|chủ nhà|chu nha|giúp|giup)?\s*(?:là|la)?\s*/i, '')
    .trim();
  if (!cleaned) return '';
  return ` Nhân tiện cho hỏi thêm với ${ownerName}: ${cleaned}${cleaned.endsWith('?') ? '' : '?'}`;
}

export function buildMockRevisedDraftMessage(
  currentDraft: string,
  extraRequest: string,
  ownerName: string
): string {
  const { politeEnd } = pickSelfPronoun(ownerName);
  const endSuffix = politeEnd ? ` ${politeEnd}` : '';
  const addition = buildPoliteExtraSentence(extraRequest, ownerName, endSuffix);
  if (!addition) return currentDraft;
  const thanksMatch = currentDraft.match(/\s*(Cảm ơn[^!?.]*[!?.]?)$/i);
  if (thanksMatch && thanksMatch.index !== undefined) {
    const before = currentDraft.slice(0, thanksMatch.index).trimEnd();
    return `${before}${addition} ${thanksMatch[1]}`;
  }
  return `${currentDraft.trimEnd()}${addition}`;
}

/**
 * Answers a targeted free-form question about a single focused listing using only
 * structured fields and the sanitized, phone-masked description (never fabricates facts).
 */
export function buildMockListingQaAnswer(
  candidate: EvaluatedCandidate,
  safeDescription: string,
  userQuestion: string
): string {
  const l = candidate.listing;
  const qNorm = removeVietnameseDiacritics(userQuestion);
  const descNorm = removeVietnameseDiacritics(safeDescription);
  const unitPrice = Math.round(l.price_vnd / Math.max(l.size_m2, 1) / 1000);

  if (/\b(chu\s*nha|lien\s*he|ten\s*gi|ai\s*cho\s*thue)\b/.test(qNorm)) {
    return `Tin đăng **${l.title}** do **${l.contact.name}** phụ trách (số liên hệ hiển thị dạng bảo vệ trên thẻ căn hộ). Bạn có thể bấm **Đặt lịch xem** để mình chuẩn bị tin nhắn hẹn xem trực tiếp.`;
  }

  if (/\b(cho|meo|thu\s*cung|pet)\b/.test(qNorm)) {
    const policyText: Record<PetPolicy, string> = {
      cat_ok: 'cho phép nuôi mèo',
      dog_ok: 'cho phép nuôi chó',
      all_ok: 'cho phép nuôi thú cưng (chó/mèo)',
      none: 'không cho nuôi thú cưng',
      unknown: 'chưa ghi rõ chính sách thú cưng — bạn nên hỏi xác nhận lại với chủ nhà'
    };
    return `Theo thông tin tin đăng **${l.title}**, chính sách thú cưng là: **${policyText[l.pet_policy]}**.`;
  }

  const amenityKeywords: Array<{ label: string; re: RegExp }> = [
    { label: 'máy giặt', re: /may\s*giat/ },
    { label: 'ban công', re: /ban\s*cong/ },
    { label: 'bếp / nấu ăn', re: /\bbep\b|nau\s*an/ },
    { label: 'nội thất', re: /noi\s*that|full\s*do/ },
    { label: 'thang máy', re: /thang\s*may/ },
    { label: 'chỗ gửi xe / hầm xe', re: /gui\s*xe|ham\s*xe|bai\s*xe/ },
    { label: 'máy lạnh / điều hòa', re: /may\s*lanh|dieu\s*hoa/ },
    { label: 'tủ lạnh', re: /tu\s*lanh/ },
    { label: 'yên tĩnh / an ninh', re: /yen\s*tinh|an\s*ninh|bao\s*ve|the\s*tu/ },
    { label: 'điện nước / phí quản lý', re: /dien|nuoc|phi\s*quan\s*ly|dich\s*vu/ }
  ];

  const askedAmenities = amenityKeywords.filter((a) => a.re.test(qNorm));
  if (askedAmenities.length > 0) {
    const mentioned = askedAmenities.filter((a) => a.re.test(descNorm));
    const missing = askedAmenities.filter((a) => !a.re.test(descNorm));
    const parts: string[] = [];
    if (mentioned.length > 0) {
      parts.push(
        `Trong mô tả của **${l.title}** có đề cập tới **${mentioned.map((m) => m.label).join(', ')}**: "${safeDescription}"`
      );
    }
    if (missing.length > 0) {
      parts.push(
        `Mô tả tin đăng hiện **chưa ghi rõ về ${missing.map((m) => m.label).join(', ')}**, bạn nên hỏi xác nhận lại chủ nhà (${l.contact.name}) trước khi chốt.`
      );
    }
    return parts.join(' ');
  }

  return (
    `Chi tiết **${l.title}** (\`${l.id}\`, ${l.area} — ${l.address_hint}): **${formatVnd(l.price_vnd)}/tháng** (~${unitPrice}k/m²), ${l.bedrooms} PN · ${l.size_m2}m².\n` +
    (safeDescription ? `Mô tả tin đăng: "${safeDescription}"` : 'Tin đăng chưa có mô tả bổ sung.')
  );
}
