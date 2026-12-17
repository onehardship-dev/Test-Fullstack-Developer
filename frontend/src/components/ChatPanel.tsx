import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  CornerDownRight,
  Home,
  Info,
  Lock,
  MapPin,
  MessageCircleQuestion,
  MessageSquareText,
  PawPrint,
  Phone,
  ShieldCheck,
  Sparkles,
  Unlock,
  X
} from 'lucide-react';
import type {
  ChatMessage,
  ConfirmationParams,
  ListingCard,
  PendingConfirmation,
  PetPolicy,
  QuickReply
} from '../types';
import { ConfirmationCard } from './ConfirmationCard';

interface Props {
  messages: ChatMessage[];
  sending: boolean;
  onSendMessage: (message: string, actionPayload?: Record<string, unknown>) => Promise<void>;
  onReviseConfirmation: (id: string, params: ConfirmationParams) => Promise<PendingConfirmation>;
  onConfirmAction: (id: string, token: string, params: ConfirmationParams) => Promise<void>;
}

const STARTER_PROMPTS = [
  {
    title: 'Tìm căn 2PN nuôi mèo & đặt lịch',
    subtitle: 'Bình Thạnh / Phú Nhuận · ≤ 12tr · Gần Q1',
    text: 'Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà.'
  },
  {
    title: 'Tư vấn & phân tích ưu nhược điểm',
    subtitle: 'Gần trung tâm · Ngân sách vừa túi tiền',
    text: 'Tư vấn phân tích giúp mình chỗ nào gần trung tâm, vợ chồng ở với bé mèo, ngân sách sinh viên mới ra trường'
  },
  {
    title: 'Kiểm tra tin đăng mới',
    subtitle: 'Lọc tự động theo nhu cầu đã lưu',
    text: 'Có căn nào mới không?'
  },
  {
    title: 'Đổi ngân sách nhanh',
    subtitle: 'Cập nhật lại tiêu chí tìm kiếm',
    text: 'Tìm thêm căn tối đa 16 triệu'
  }
];

function formatPrice(vnd: number): string {
  return `${(vnd / 1_000_000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr/tháng`;
}

function petLabelVn(policy: PetPolicy): string {
  switch (policy) {
    case 'cat_ok':
      return 'Nuôi mèo được';
    case 'dog_ok':
      return 'Nuôi chó được';
    case 'all_ok':
      return 'Nuôi thú cưng được';
    case 'none':
      return 'Không thú cưng';
    default:
      return 'Hỏi lại về thú cưng';
  }
}

function renderFormattedText(text: string): React.ReactNode {
  return text.split('\n').map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <p key={i} className={i > 0 ? 'mt-2' : ''}>
        {parts.map((part, idx) => {
          if (part.startsWith('**') && part.endsWith('**')) {
            return (
              <strong key={idx} className="font-semibold text-stone-900">
                {part.slice(2, -2)}
              </strong>
            );
          }
          if (part.startsWith('`') && part.endsWith('`')) {
            return (
              <code
                key={idx}
                className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-800"
              >
                {part.slice(1, -1)}
              </code>
            );
          }
          return <React.Fragment key={idx}>{part}</React.Fragment>;
        })}
      </p>
    );
  });
}

const ListingCardView: React.FC<{
  card: ListingCard;
  index: number;
  disabled: boolean;
  isFocused: boolean;
  isCarouselItem?: boolean;
  onAskAbout: (card: ListingCard, index: number) => void;
  onSelect: (card: ListingCard) => void;
}> = ({ card, index, disabled, isFocused, isCarouselItem = false, onAskAbout, onSelect }) => {
  const [descOpen, setDescOpen] = useState(false);

  return (
    <div
      className={`group flex flex-col justify-between rounded-2xl border bg-white p-3.5 transition sm:p-4 ${
        isCarouselItem ? 'w-[82vw] max-w-[304px] shrink-0 snap-center sm:w-auto sm:max-w-none' : ''
      } ${
        isFocused
          ? 'border-teal-600 bg-teal-50/15 shadow-[0_4px_16px_rgba(15,118,110,0.12)] ring-2 ring-teal-600/15'
          : 'border-stone-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-teal-300/90 hover:shadow-[0_4px_14px_rgba(15,118,110,0.06)]'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5 sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                index === 0
                  ? 'bg-teal-700 text-white'
                  : 'bg-stone-100 text-stone-700'
              }`}
            >
              {index === 0 ? 'Gợi ý #1' : `Gợi ý #${index + 1}`}
            </span>
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
              {card.area}
            </span>
            {card.is_stale_price && (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800"
                title={`Giá cập nhật lần cuối: ${card.price_updated_at}`}
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                Giá cũ
              </span>
            )}
          </div>
          <h4 className="mt-1.5 text-[13px] font-semibold leading-snug text-stone-900">
            {card.title}
          </h4>
          <p className="mt-0.5 text-[11px] text-stone-500">{card.address_hint}</p>
        </div>

        <div className="shrink-0 text-right">
          <div className="text-[13.5px] font-bold tracking-tight text-teal-800 sm:text-sm">
            {formatPrice(card.price_vnd)}
          </div>
          <div className="mt-0.5 text-[11px] text-stone-500">
            {card.bedrooms} PN · {card.size_m2} m²
          </div>
        </div>
      </div>

      <div className="mt-3 space-y-2.5 border-t border-stone-100 pt-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-600">
          {card.distance_km != null && (
            <span className="inline-flex items-center gap-1 font-medium text-stone-800">
              <MapPin className="h-3 w-3 shrink-0 text-teal-700" />
              ~{card.distance_km} km tới {card.distance_label}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <PawPrint className="h-3 w-3 shrink-0 text-stone-400" />
            {petLabelVn(card.pet_policy)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Phone className="h-3 w-3 shrink-0 text-stone-400" />
            <span>{card.contact.name}:</span>
            <span className="font-mono text-[11px]">{card.contact.phone}</span>
            {card.contact.phone_masked ? (
              <span title="Số điện thoại được bảo vệ">
                <Lock className="h-2.5 w-2.5 text-stone-400" />
              </span>
            ) : (
              <span title="Hiển thị đầy đủ cho chủ tin đăng">
                <Unlock className="h-2.5 w-2.5 text-emerald-600" />
              </span>
            )}
          </span>
          {card.description && (
            <button
              type="button"
              onClick={() => setDescOpen((v) => !v)}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-teal-700 hover:text-teal-900"
            >
              {descOpen ? 'Ẩn mô tả' : 'Xem mô tả'}
              {descOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
        </div>

        {descOpen && card.description && (
          <div className="rounded-xl border border-stone-200/70 bg-stone-50/80 px-3 py-2 text-[11.5px] leading-relaxed text-stone-700">
            <p className="whitespace-pre-wrap">{card.description}</p>
            {card.has_injection_signal && (
              <div className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                <ShieldCheck className="h-3 w-3 text-amber-600" />
                Đã nhận diện & cách ly chỉ dẫn lạ trong mô tả
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onAskAbout(card, index)}
            className={`inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11.5px] font-medium transition disabled:opacity-40 sm:flex-none ${
              isFocused
                ? 'border-teal-700 bg-teal-700 text-white shadow-sm'
                : 'border-stone-200 bg-stone-50/90 text-stone-700 hover:border-teal-300 hover:bg-teal-50/60 hover:text-teal-900'
            }`}
          >
            {isFocused ? (
              <>
                <Check className="h-3.5 w-3.5" />
                Đang hỏi căn này
              </>
            ) : (
              <>
                <MessageCircleQuestion className="h-3.5 w-3.5 text-teal-700" />
                Hỏi căn này
              </>
            )}
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelect(card)}
            className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50/80 px-3 py-1.5 text-[11.5px] font-semibold text-teal-900 transition hover:border-teal-700 hover:bg-teal-700 hover:text-white disabled:opacity-40 sm:flex-none"
          >
            <Calendar className="h-3.5 w-3.5" />
            Đặt lịch xem
          </button>
        </div>
      </div>
    </div>
  );
};

interface FocusedListing {
  card: ListingCard;
  rankIndex: number;
}

export const ChatPanel: React.FC<Props> = ({
  messages,
  sending,
  onSendMessage,
  onReviseConfirmation,
  onConfirmAction
}) => {
  const [input, setInput] = useState('');
  const [focusedListing, setFocusedListing] = useState<FocusedListing | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  useEffect(() => {
    if (messages.length === 0) {
      setFocusedListing(null);
    }
  }, [messages.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput('');
    if (focusedListing) {
      await onSendMessage(trimmed, {
        type: 'ask_listing',
        listing_id: focusedListing.card.id
      });
    } else {
      await onSendMessage(trimmed);
    }
  };

  const handleQuickReply = async (qr: QuickReply) => {
    if (sending) return;
    await onSendMessage(qr.message, qr.payload);
  };

  const handleAskAboutCard = (card: ListingCard, index: number) => {
    setFocusedListing((prev) =>
      prev?.card.id === card.id ? null : { card, rankIndex: index }
    );
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 60);
  };

  const handleFocusedQuickAsk = async (questionText: string) => {
    if (!focusedListing || sending) return;
    await onSendMessage(questionText, {
      type: 'ask_listing',
      listing_id: focusedListing.card.id
    });
  };

  const handleSelectListingCard = async (card: ListingCard) => {
    if (sending) return;
    setFocusedListing(null);
    await onSendMessage(`Đặt lịch xem căn "${card.title}" và soạn tin nhắn cho chủ nhà`, {
      type: 'select_listing',
      listing_id: card.id
    });
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[#FAF9F6]">
      <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6">
        {messages.length === 0 ? (
          <div className="mx-auto mt-4 max-w-2xl sm:mt-8">
            <div className="text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-700 text-white shadow-sm sm:h-12 sm:w-12">
                <Home className="h-5 w-5 sm:h-6 sm:w-6" />
              </div>
              <h1 className="mt-3.5 text-lg font-semibold tracking-tight text-stone-900 sm:mt-4 sm:text-xl">
                Bạn đang tìm căn hộ thuê như thế nào?
              </h1>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-stone-500">
                Mình ghi nhớ nhu cầu của bạn, tự động lọc & so sánh quãng đường, và chuẩn bị sẵn lịch hẹn cùng tin nhắn cho chủ nhà.
              </p>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-2.5 sm:mt-7 sm:grid-cols-2">
              {STARTER_PROMPTS.map((sp, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={sending}
                  onClick={() => onSendMessage(sp.text)}
                  className="group rounded-2xl border border-stone-200/90 bg-white p-3.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition hover:border-teal-300 hover:shadow-[0_4px_14px_rgba(15,118,110,0.07)] disabled:opacity-50 sm:p-4"
                >
                  <div className="text-xs font-semibold text-stone-900 group-hover:text-teal-800">
                    {sp.title}
                  </div>
                  <div className="mt-1 text-[11px] text-stone-500">{sp.subtitle}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4 sm:space-y-5">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const payload = msg.payload;
              const isMultiCards =
                Boolean(payload?.listing_cards) && (payload?.listing_cards?.length ?? 0) > 1;

              return (
                <div
                  key={msg.id}
                  className={`animate-message-in flex gap-2.5 sm:gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div className="mt-1 hidden h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm sm:flex">
                      <Home className="h-3.5 w-3.5" />
                    </div>
                  )}

                  <div
                    className={`min-w-0 text-[13px] leading-relaxed ${
                      isUser
                        ? 'max-w-[86%] rounded-2xl rounded-tr-md bg-stone-900 px-3.5 py-2.5 text-white shadow-sm sm:max-w-[80%] sm:px-4'
                        : 'flex-1 rounded-2xl border border-stone-200/80 bg-white px-3.5 py-3 text-stone-800 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:px-4 sm:py-3.5'
                    }`}
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <>
                        <div>{renderFormattedText(msg.content)}</div>

                        {/* Friendly Assumptions */}
                        {payload?.assumptions && payload.assumptions.length > 0 && (
                          <div className="mt-3 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2.5 text-xs text-amber-900 sm:px-3.5">
                            <div className="flex items-center gap-1.5 font-medium">
                              <Info className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                              Lưu ý nhỏ từ yêu cầu của bạn
                            </div>
                            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-amber-800">
                              {payload.assumptions.map((a, idx) => (
                                <li key={idx}>{a}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Advisor Analysis (Hybrid LLM) */}
                        {payload?.advisor_note && (
                          <div className="mt-3 rounded-xl border border-teal-200/70 bg-teal-50/40 px-3 py-2.5 text-xs text-stone-800 sm:px-3.5 sm:py-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-800">
                              <Sparkles className="h-3.5 w-3.5 shrink-0" />
                              Nhận xét & gợi ý lựa chọn
                            </div>
                            <div className="mt-1 leading-relaxed text-stone-700">
                              {renderFormattedText(payload.advisor_note)}
                            </div>
                          </div>
                        )}

                        {/* Listing Cards: Horizontal Snap Carousel on mobile when >= 2 cards, clean stack on desktop */}
                        {payload?.listing_cards && payload.listing_cards.length > 0 && (
                          <div className="mt-3.5">
                            {isMultiCards && (
                              <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium text-stone-400 sm:hidden">
                                <span>Vuốt ngang xem {payload.listing_cards.length} căn</span>
                                <span>Chạm &ldquo;Hỏi căn này&rdquo; để hỏi nhanh</span>
                              </div>
                            )}
                            <div
                              className={
                                isMultiCards
                                  ? 'no-scrollbar -mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-1 pb-1.5 sm:mx-0 sm:block sm:space-y-2.5 sm:overflow-visible sm:px-0 sm:pb-0'
                                  : 'space-y-2.5'
                              }
                            >
                              {payload.listing_cards.map((card, idx) => (
                                <ListingCardView
                                  key={card.id}
                                  card={card}
                                  index={idx}
                                  disabled={sending}
                                  isFocused={focusedListing?.card.id === card.id}
                                  isCarouselItem={isMultiCards}
                                  onAskAbout={handleAskAboutCard}
                                  onSelect={handleSelectListingCard}
                                />
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Clean Comparison Table */}
                        {payload?.comparison_table && payload.comparison_table.length > 1 && (
                          <div className="mt-3.5">
                            <div className="mb-1 text-right text-[10px] text-stone-400 sm:hidden">
                              ← Vuốt ngang xem bảng so sánh →
                            </div>
                            <div className="overflow-x-auto rounded-xl border border-stone-200/80">
                              <table className="w-full min-w-[460px] text-left text-[11px]">
                                <thead className="bg-stone-50/90 text-stone-500">
                                  <tr>
                                    <th className="px-3 py-2 font-medium">Căn hộ</th>
                                    <th className="px-3 py-2 font-medium">Giá thuê</th>
                                    <th className="px-3 py-2 font-medium">Diện tích</th>
                                    <th className="px-3 py-2 font-medium">Quãng đường (ước tính)</th>
                                    <th className="px-3 py-2 text-right font-medium">Lịch trống</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-stone-100">
                                  {payload.comparison_table.map((row, idx) => (
                                    <tr
                                      key={row.listing_id}
                                      className={idx === 0 ? 'bg-teal-50/30' : 'bg-white'}
                                    >
                                      <td className="px-3 py-2">
                                        <div className="font-semibold text-stone-900">
                                          {row.title}
                                        </div>
                                        <div className="text-[10px] text-stone-400">{row.area}</div>
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 font-medium text-teal-800">
                                        {formatPrice(row.price_vnd)}
                                        {row.is_stale_price ? ' (cũ)' : ''}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 text-stone-700">
                                        {row.size_m2} m²
                                      </td>
                                      <td className="px-3 py-2 text-stone-600">{row.distance_note}</td>
                                      <td className="whitespace-nowrap px-3 py-2 text-right font-medium text-stone-700">
                                        {row.available_slots_count} khung giờ
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {/* Proactive Owner Message Draft */}
                        {payload?.draft_message && !payload?.pending_confirmation && (
                          <div className="mt-3.5 rounded-xl border border-stone-200/80 bg-stone-50/80 p-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-700">
                              <MessageSquareText className="h-3.5 w-3.5 text-teal-700" />
                              Tin nhắn gợi ý gửi chủ nhà (chưa gửi)
                            </div>
                            <p className="mt-1.5 whitespace-pre-wrap text-xs italic leading-relaxed text-stone-600">
                              "{payload.draft_message}"
                            </p>
                          </div>
                        )}

                        {/* Friendly Confirmation Card */}
                        {payload?.pending_confirmation && (
                          <ConfirmationCard
                            confirmation={payload.pending_confirmation}
                            availableSlots={
                              payload.listing_cards?.find(
                                (c) => c.id === payload.pending_confirmation?.params.listing_id
                              )?.available_slots_on_date
                            }
                            onRevise={onReviseConfirmation}
                            onConfirm={onConfirmAction}
                          />
                        )}

                        {/* Single Clarification Question + Quick Replies */}
                        {payload?.question && (
                          <div className="mt-3.5 border-t border-stone-100 pt-3">
                            <div className="text-xs font-medium text-stone-900">
                              {renderFormattedText(payload.question)}
                            </div>
                            {payload.quick_replies && payload.quick_replies.length > 0 && (
                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                {payload.quick_replies.map((qr) => (
                                  <button
                                    key={qr.id}
                                    type="button"
                                    disabled={sending}
                                    onClick={() => handleQuickReply(qr)}
                                    className="min-h-[34px] rounded-full border border-teal-200 bg-teal-50/70 px-3 py-1.5 text-[11.5px] font-medium text-teal-900 transition hover:border-teal-700 hover:bg-teal-700 hover:text-white disabled:opacity-40"
                                  >
                                    {qr.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="flex items-center gap-2.5 pl-1 text-xs text-stone-500 sm:pl-10">
                <span className="inline-flex gap-1">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600 [animation-delay:0ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600 [animation-delay:120ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600 [animation-delay:240ms]" />
                </span>
                Đang tìm căn phù hợp cho bạn...
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Floating Pill Composer + Sticky Focused Listing Context Bar */}
      <div className="border-t border-stone-200/70 bg-[#FAF9F6]/95 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3.5">
        <div className="mx-auto max-w-3xl">
          {focusedListing && (
            <div className="mb-2 rounded-2xl border border-teal-200/90 bg-teal-50/75 px-3 py-2 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-teal-700" />
                  <span className="shrink-0 rounded-full bg-teal-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    #{focusedListing.rankIndex + 1}
                  </span>
                  <span className="truncate text-[11.5px] font-semibold text-stone-900">
                    {focusedListing.card.title}
                  </span>
                  <span className="hidden shrink-0 text-[11px] font-medium text-teal-800 sm:inline">
                    · {formatPrice(focusedListing.card.price_vnd)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setFocusedListing(null)}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-stone-500 transition hover:bg-teal-100 hover:text-stone-900"
                  title="Bỏ chọn căn đang hỏi"
                  aria-label="Bỏ chọn căn đang hỏi"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="no-scrollbar mt-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => handleFocusedQuickAsk('Căn này cách tui bao nhiêu km?')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-teal-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-900 transition hover:border-teal-700 hover:bg-teal-700 hover:text-white disabled:opacity-40"
                >
                  <MapPin className="h-3 w-3" />
                  Cách tui bao nhiêu km?
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => handleFocusedQuickAsk('Tư vấn phân tích ưu nhược điểm căn này giúp mình')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-teal-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-900 transition hover:border-teal-700 hover:bg-teal-700 hover:text-white disabled:opacity-40"
                >
                  <Sparkles className="h-3 w-3" />
                  Ưu nhược điểm?
                </button>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => handleFocusedQuickAsk('Căn này còn lịch xem nhà khung giờ nào trống?')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-teal-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-900 transition hover:border-teal-700 hover:bg-teal-700 hover:text-white disabled:opacity-40"
                >
                  <Clock className="h-3 w-3" />
                  Lịch xem trống?
                </button>
              </div>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className="flex items-end gap-2 rounded-2xl border border-stone-200/90 bg-white p-1.5 shadow-[0_2px_10px_rgba(15,23,42,0.04)] focus-within:border-teal-500/80 focus-within:ring-2 focus-within:ring-teal-500/10 sm:p-2"
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder={
                focusedListing
                  ? `Hỏi về căn #${focusedListing.rankIndex + 1} (${focusedListing.card.title})...`
                  : 'Nhắn nhu cầu thuê nhà của bạn (VD: Bình Thạnh 2PN tối đa 12tr...)'
              }
              className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-[16px] text-stone-900 placeholder:text-stone-400 focus:outline-none sm:min-h-[38px] sm:text-[13.5px]"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm transition hover:bg-teal-800 disabled:bg-stone-200 disabled:text-stone-400 sm:h-9 sm:w-9"
              aria-label="Gửi tin nhắn"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </main>
  );
};
