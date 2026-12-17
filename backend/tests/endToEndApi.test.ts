import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { containsUnmaskedVnPhone } from '../src/core/phoneMasker.js';
import type { AppServices } from '../src/routes/api.js';
import type { ChatTurnResponse, PendingConfirmation } from '../src/types.js';

describe('End-to-End API & Six Hard Guardrails', () => {
  let app: FastifyInstance;
  let services: AppServices;

  beforeEach(async () => {
    const built = await buildApp({
      storageMode: 'mock',
      sqlitePath: ':memory:',
      sampleDataPath: path.resolve(process.cwd(), '../data/sample-listings.json')
    });
    app = built.app;
    services = built.services;
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await services.appDb.close();
  });

  it('completes sample multi-step task with DAG plan, proactive draft, max 1 question, and confirmation gate', async () => {
    const turn1Res = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message:
          'Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà.'
      }
    });
    expect(turn1Res.statusCode).toBe(200);
    const t1 = turn1Res.json() as ChatTurnResponse;

    expect(t1.listing_cards.length).toBe(3);
    expect(t1.comparison_table.length).toBe(3);
    expect(t1.draft_message).toBeTruthy();
    expect(t1.question).toBeTruthy();
    expect(t1.quick_replies.length).toBeGreaterThanOrEqual(2);
    expect(t1.plan.subtasks.length).toBe(10);
    expect(t1.brief.criteria.viewing_time.status).toBe('missing');
    expect(await services.confirmationGate.listAuditLogs()).toHaveLength(0);
    expect(containsUnmaskedVnPhone(JSON.stringify(t1))).toBe(false);

    const firstSlotQr = t1.quick_replies[0];
    const turn2Res = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: firstSlotQr.message,
        action_payload: firstSlotQr.payload
      }
    });
    expect(turn2Res.statusCode).toBe(200);
    const t2 = turn2Res.json() as ChatTurnResponse;
    expect(t2.pending_confirmation).toBeTruthy();
    const pc = t2.pending_confirmation as PendingConfirmation;

    const tamperedRes = await app.inject({
      method: 'POST',
      url: `/api/confirmations/${pc.id}/confirm`,
      payload: {
        confirm_token: pc.confirm_token,
        params: {
          ...pc.params,
          message_text: 'Tin nhắn đã bị sửa mà chưa xin lại token.'
        }
      }
    });
    expect(tamperedRes.statusCode).toBe(409);

    const revisedRes = await app.inject({
      method: 'POST',
      url: `/api/confirmations/${pc.id}/revise`,
      payload: {
        params: {
          ...pc.params,
          message_text: 'Chào chủ nhà, mình xác nhận qua xem đúng giờ nhé.'
        }
      }
    });
    expect(revisedRes.statusCode).toBe(200);
    const revised = revisedRes.json() as PendingConfirmation;
    expect(revised.confirm_token).not.toBe(pc.confirm_token);

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/confirmations/${revised.id}/confirm`,
      payload: {
        confirm_token: revised.confirm_token,
        params: revised.params
      }
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().audit_id).toBeTruthy();

    await app.inject({ method: 'POST', url: '/api/judge/new-session' });
    const newSessRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Có căn nào mới không?' }
    });
    expect(newSessRes.statusCode).toBe(200);
    const newSessTurn = newSessRes.json() as ChatTurnResponse;
    expect(newSessTurn.brief.criteria.max_price_vnd.value).toBe(12_000_000);
    expect(newSessTurn.brief.criteria.areas.value).toEqual(['Bình Thạnh', 'Phú Nhuận']);

    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Tìm thêm căn tối đa 16 triệu' }
    });
    const conflictTurn = conflictRes.json() as ChatTurnResponse;
    expect(conflictTurn.reply_text).toContain('12 triệu');
    expect(conflictTurn.reply_text).toContain('16 triệu');
    expect(conflictTurn.quick_replies).toHaveLength(2);
  });

  it('enforces BYOK secret safety and exports complete evaluation log schema', async () => {
    const fakeKey = 'sk-test-super-secret-99887766';
    const setRes = await app.inject({
      method: 'POST',
      url: '/api/settings',
      payload: {
        base_url: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        api_key: fakeKey
      }
    });
    expect(setRes.statusCode).toBe(200);
    expect(JSON.stringify(setRes.json())).not.toContain(fakeKey);
    expect(setRes.json().masked_key).toBe('sk-t...7766');

    await app.inject({ method: 'DELETE', url: '/api/settings/key' });
    await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Tìm căn ở Bình Thạnh 2PN tối đa 12 triệu nuôi mèo được, soạn tin nhắn cho chủ nhà'
      }
    });

    const logRes = await app.inject({ method: 'GET', url: '/api/logs/export' });
    expect(logRes.statusCode).toBe(200);
    const exported = logRes.json();
    const rawExport = JSON.stringify(exported);

    expect(rawExport).not.toContain(fakeKey);
    expect(containsUnmaskedVnPhone(rawExport)).toBe(false);
    expect(exported.run_id).toBeTruthy();
    expect(exported.model).toBeTruthy();
    expect(exported.provider_host).toBeTruthy();
    expect(Array.isArray(exported.tasks)).toBe(true);
    expect(exported.tasks[0].task_id).toBe('T1');
    expect(exported.tasks[0].totals.calls).toBeGreaterThanOrEqual(1);
    expect(exported.tasks[0].calls[0]).toMatchObject({
      turn: 1,
      agent: 'message_composer',
      subtask_id: 'S6',
      usage_source: 'estimated'
    });
  });

  it('re-masks previously shown cards when judge switches role from owner to guest', async () => {
    await app.inject({
      method: 'PATCH',
      url: '/api/judge/state',
      payload: { role: 'owner', owner_id: 'U045' }
    });
    const asOwner = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Tìm căn ở Bình Thạnh 2PN tối đa 12 triệu nuôi mèo được' }
    });
    const ownerCards = (asOwner.json() as ChatTurnResponse).listing_cards;
    const ownCard = ownerCards.find((c) => c.contact.owner_id === 'U045');
    expect(ownCard?.contact.phone_masked).toBe(false);

    await app.inject({
      method: 'PATCH',
      url: '/api/judge/state',
      payload: { role: 'guest' }
    });
    const stateRes = await app.inject({ method: 'GET', url: '/api/state' });
    expect(containsUnmaskedVnPhone(JSON.stringify(stateRes.json()))).toBe(false);
  });

  it('executes Hybrid Code-First DAG: 0-token code_only, smart hybrid_mock, and live LLM provider response', async () => {
    // 1) Pure Code-First search -> 0 tokens
    const codeOnlyRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Tìm căn ở Bình Thạnh 2PN tối đa 12 triệu nuôi mèo được' }
    });
    expect(codeOnlyRes.statusCode).toBe(200);
    const codeOnly = codeOnlyRes.json() as ChatTurnResponse;
    expect(codeOnly.plan.execution_mode).toBe('code_only');
    expect(codeOnly.plan.subtasks.reduce((s, t) => s + t.tokens_used, 0)).toBe(0);
    expect(codeOnly.listing_cards.length).toBeGreaterThan(0);

    // 2) Hybrid Mock: implicit Vietnamese request + advisor summary
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    const mockHybridRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Tư vấn phân tích giúp mình chỗ nào gần trung tâm, vợ chồng ở với bé mèo, ngân sách sinh viên'
      }
    });
    expect(mockHybridRes.statusCode).toBe(200);
    const mockHybrid = mockHybridRes.json() as ChatTurnResponse;
    expect(mockHybrid.plan.execution_mode).toBe('hybrid_mock');
    expect(mockHybrid.listing_cards.length).toBeGreaterThan(0);
    expect(mockHybrid.advisor_note).toBeTruthy();

    // 3) Hybrid Live LLM: mock OpenAI-compatible provider response & verify real data returned + provider usage logged
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  'Chào anh/chị, mình muốn hẹn xem căn hộ này vào thứ 7 tuần này. Nhờ xác nhận giúp mình lịch trống và giá thuê hiện tại nhé!'
              }
            }
          ],
          usage: { prompt_tokens: 185, completion_tokens: 42 }
        })
      }) as unknown as Response) as typeof fetch;

    try {
      await app.inject({
        method: 'POST',
        url: '/api/settings',
        payload: {
          base_url: 'https://mock-openai.example/v1',
          model: 'gpt-4o-mini',
          api_key: 'sk-live-test-12345678'
        }
      });

      const liveRes = await app.inject({
        method: 'POST',
        url: '/api/chat',
        payload: {
          message: 'Tìm căn ở Bình Thạnh 2PN tối đa 12 triệu nuôi mèo được và soạn tin nhắn cho chủ nhà'
        }
      });
      expect(liveRes.statusCode).toBe(200);
      const liveTurn = liveRes.json() as ChatTurnResponse;
      expect(liveTurn.plan.execution_mode).toBe('hybrid_live');
      expect(liveTurn.draft_message).toContain('mình muốn hẹn xem căn hộ này vào thứ 7 tuần này');

      const logRes = await app.inject({ method: 'GET', url: '/api/logs/export' });
      const exported = logRes.json();
      const liveCalls = exported.tasks[0].calls.filter(
        (c: { usage_source: string }) => c.usage_source === 'provider'
      );
      expect(liveCalls.length).toBeGreaterThanOrEqual(1);
      expect(liveCalls[0].input_tokens).toBe(185);
      expect(liveCalls[0].output_tokens).toBe(42);
      expect(exported.summary.total_tasks).toBeGreaterThanOrEqual(1);
      expect(exported.tasks[0].plan.subtask_count).toBe(10);
      expect(exported.tasks[0].plan.code_subtasks).toBeGreaterThanOrEqual(8);
      expect(exported.tasks[0].totals.budget_cap).toBe(1650);
    } finally {
      globalThis.fetch = originalFetch;
      await app.inject({ method: 'DELETE', url: '/api/settings/key' });
    }
  });

  it('supports Google AI Studio Gemini Interactions endpoint (/v1beta/interactions) with x-goog-api-key', async () => {
    const originalFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    const seenHeaders: Array<Record<string, string>> = [];

    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const urlStr = String(url);
      seenUrls.push(urlStr);
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      if (urlStr.endsWith('/v1beta/models')) {
        return { ok: true, status: 200, json: async () => ({ models: [] }) } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          outputs: [
            {
              type: 'text',
              text: 'Chào anh/chị, mình muốn hẹn xem căn hộ này vào thứ 7 tuần này ạ.'
            }
          ],
          usage: { total_input_tokens: 140, total_output_tokens: 31, total_cached_tokens: 12 }
        })
      } as unknown as Response;
    }) as typeof fetch;

    try {
      const testRes = await app.inject({
        method: 'POST',
        url: '/api/settings/test',
        payload: {
          base_url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
          model: 'gemini-2.5-flash',
          api_key: 'AIzaSyTestKeyExample12345'
        }
      });
      expect(testRes.statusCode).toBe(200);
      expect(testRes.json().ok).toBe(true);
      expect(seenUrls[0]).toBe('https://generativelanguage.googleapis.com/v1beta/models');
      expect(seenHeaders[0]['x-goog-api-key']).toBe('AIzaSyTestKeyExample12345');

      await app.inject({
        method: 'POST',
        url: '/api/settings',
        payload: {
          base_url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
          model: 'gemini-2.5-flash',
          api_key: 'AIzaSyTestKeyExample12345'
        }
      });

      const chatRes = await app.inject({
        method: 'POST',
        url: '/api/chat',
        payload: {
          message: 'Tìm căn ở Bình Thạnh 2PN tối đa 12 triệu nuôi mèo được và soạn tin nhắn cho chủ nhà'
        }
      });
      expect(chatRes.statusCode).toBe(200);
      const turn = chatRes.json() as ChatTurnResponse;
      expect(turn.plan.execution_mode).toBe('hybrid_live');
      expect(turn.draft_message).toContain('hẹn xem căn hộ này vào thứ 7 tuần này');
      expect(seenUrls[1]).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');

      const logRes = await app.inject({ method: 'GET', url: '/api/logs/export' });
      const exported = logRes.json();
      expect(exported.tasks[0].calls[0].input_tokens).toBe(140);
      expect(exported.tasks[0].calls[0].cached_input_tokens).toBe(12);
      expect(exported.tasks[0].calls[0].output_tokens).toBe(31);
      expect(exported.tasks[0].calls[0].usage_source).toBe('provider');
    } finally {
      globalThis.fetch = originalFetch;
      await app.inject({ method: 'DELETE', url: '/api/settings/key' });
    }
  });

  it('handles distance radius queries with or without anchor place and handles greetings with 0 tokens', async () => {
    const r0 = await app.inject({ method: 'POST', url: '/api/judge/reset' });
    expect(r0.statusCode).toBe(200);

    // 1) Greeting should not trigger LLM NLU or area conflict
    await app.inject({
      method: 'PATCH',
      url: '/api/brief',
      payload: { field: 'areas', value: ['Bình Thạnh'] }
    });
    const greetRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'xin chào' }
    });
    expect(greetRes.statusCode).toBe(200);
    const greet = greetRes.json() as ChatTurnResponse;
    expect(greet.plan.execution_mode).toBe('code_only');
    expect(greet.brief.pending_conflicts).toHaveLength(0);

    // 1b) Natural help/chitchat outside regex goes through NLU -> chitchat intent, does not re-run search or conflict
    const helpRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'bạn ơi bạn hỗ trợ được những gì?' }
    });
    expect(helpRes.statusCode).toBe(200);
    const helpTurn = helpRes.json() as ChatTurnResponse;
    expect(helpTurn.listing_cards).toHaveLength(0);
    expect(helpTurn.brief.pending_conflicts).toHaveLength(0);
    expect(helpTurn.reply_text).toContain('GoFind');

    // 2) "tìm căn gần cách 5km" without an anchor place asks for anchor instead of storing "5km"
    const missingAnchorRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'tìm căn gần cách 5km' }
    });
    expect(missingAnchorRes.statusCode).toBe(200);
    const missingAnchor = missingAnchorRes.json() as ChatTurnResponse;
    expect(missingAnchor.brief.criteria.commute_target.value).toBeNull();
    expect(missingAnchor.quick_replies.length).toBeGreaterThanOrEqual(3);
    expect(missingAnchor.reply_text).toContain('5 km');

    // 3) Query with both anchor place & radius filters candidates within <= 5 km
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    const radiusRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'tìm căn cách Landmark 81 dưới 5km' }
    });
    expect(radiusRes.statusCode).toBe(200);
    const radiusTurn = radiusRes.json() as ChatTurnResponse;
    expect(radiusTurn.brief.criteria.commute_target.value?.place_id).toBe('P02');
    expect(radiusTurn.brief.criteria.commute_target.value?.max_distance_km).toBe(5);
    expect(radiusTurn.listing_cards.length).toBeGreaterThan(0);
    for (const card of radiusTurn.listing_cards) {
      expect(card.distance_km).not.toBeNull();
      expect(Number(card.distance_km)).toBeLessThanOrEqual(5);
    }

    // 4) Superlative "giá rẻ nhất" sorts by price ascending instead of enforcing vague <= 10tr cap
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    const cheapestRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'tìm nhà ở bình thạnh giá rẻ nhất' }
    });
    expect(cheapestRes.statusCode).toBe(200);
    const cheapestTurn = cheapestRes.json() as ChatTurnResponse;
    expect(cheapestTurn.brief.criteria.max_price_vnd.value).toBeNull();
    expect(cheapestTurn.listing_cards.length).toBeGreaterThan(0);
    expect(cheapestTurn.listing_cards[0].id).toBe('L013');
    expect(cheapestTurn.listing_cards[0].price_vnd).toBe(10_200_000);
    for (let i = 1; i < cheapestTurn.listing_cards.length; i++) {
      expect(cheapestTurn.listing_cards[i].price_vnd).toBeGreaterThanOrEqual(
        cheapestTurn.listing_cards[i - 1].price_vnd
      );
    }

    const logExport = (await app.inject({ method: 'GET', url: '/api/logs/export' })).json();
    const s3Export = logExport.tasks[0].subtasks.find((s: { id: string }) => s.id === 'S3');
    const s5Export = logExport.tasks[0].subtasks.find((s: { id: string }) => s.id === 'S5');
    expect(s3Export.note).toContain('areas=Bình Thạnh');
    expect(s5Export.note).toContain('giá tăng dần');

    // 5) Asking distance "từ tui tới căn đầu tiên là bao nhiêu km" must NOT jump to booking/draft
    const selfDistRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'từ tui tới căn đầu tiên là bao nhiêu km' }
    });
    expect(selfDistRes.statusCode).toBe(200);
    const selfDistTurn = selfDistRes.json() as ChatTurnResponse;
    expect(selfDistTurn.draft_message).toBeNull();
    expect(selfDistTurn.pending_confirmation).toBeNull();
    expect(selfDistTurn.reply_text).toContain('chưa có dữ liệu toạ độ vị trí hiện tại');
    expect(selfDistTurn.quick_replies.length).toBeGreaterThanOrEqual(3);

    // 6) Asking distance from a known place to "căn đầu tiên" computes distance without booking
    const placeDistRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'từ Landmark 81 tới căn đầu tiên bao nhiêu km' }
    });
    expect(placeDistRes.statusCode).toBe(200);
    const placeDistTurn = placeDistRes.json() as ChatTurnResponse;
    expect(placeDistTurn.draft_message).toBeNull();
    expect(placeDistTurn.pending_confirmation).toBeNull();
    expect(placeDistTurn.listing_cards).toHaveLength(1);
    expect(placeDistTurn.listing_cards[0].id).toBe('L013');
    expect(placeDistTurn.listing_cards[0].distance_km).not.toBeNull();
    expect(placeDistTurn.reply_text).toContain('Landmark 81');

    // 7) Mentioning current location ("tìm căn gần chỗ hiện t i ngắn nhất") prompts geolocation permission chip & use_geolocation calculates distance
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    const geoAskRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'tìm căn gần chỗ hiện t i ngắn nhất' }
    });
    expect(geoAskRes.statusCode).toBe(200);
    const geoAsk = geoAskRes.json() as ChatTurnResponse;
    expect(geoAsk.quick_replies[0].payload?.type).toBe('request_geolocation');
    expect(geoAsk.brief.criteria.commute_target.value).toBeNull();

    const geoUseRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Dùng vị trí hiện tại để tìm căn gần nhất',
        action_payload: { type: 'use_geolocation', lat: 10.795, lng: 106.7218 }
      }
    });
    expect(geoUseRes.statusCode).toBe(200);
    const geoUse = geoUseRes.json() as ChatTurnResponse;
    expect(geoUse.brief.criteria.commute_target.value?.place_id).toBe('USER_GPS');
    expect(geoUse.listing_cards.length).toBeGreaterThan(0);
    expect(geoUse.listing_cards[0].distance_km).not.toBeNull();

    // 8) Price-based listing reference ("căn 7,5tr cách tui bao nhiêu km") must NOT trigger budget conflict & must resolve L010
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    await app.inject({
      method: 'PATCH',
      url: '/api/brief',
      payload: { field: 'max_price_vnd', value: 12_000_000 }
    });
    const priceRefNoGpsRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'căn 7,5tr cách tui bao nhiêu km' }
    });
    expect(priceRefNoGpsRes.statusCode).toBe(200);
    const priceRefNoGps = priceRefNoGpsRes.json() as ChatTurnResponse;
    expect(priceRefNoGps.brief.pending_conflicts).toHaveLength(0);
    expect(priceRefNoGps.brief.criteria.max_price_vnd.value).toBe(12_000_000);
    expect(priceRefNoGps.quick_replies[0].payload?.type).toBe('request_geolocation');
    expect(priceRefNoGps.quick_replies[0].payload?.listing_id).toBe('L010');

    // Follow-up when GPS is already granted upfront -> computes distance directly to L010 without re-asking
    await app.inject({
      method: 'PATCH',
      url: '/api/brief',
      payload: {
        field: 'commute_target',
        value: {
          place_id: 'USER_GPS',
          label: 'Vị trí hiện tại của bạn',
          found: true,
          lat: 10.7769,
          lng: 106.7009
        }
      }
    });
    const priceRefWithGpsRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'căn 7,5tr cách tui bao nhiêu km' }
    });
    expect(priceRefWithGpsRes.statusCode).toBe(200);
    const priceRefWithGps = priceRefWithGpsRes.json() as ChatTurnResponse;
    expect(priceRefWithGps.brief.pending_conflicts).toHaveLength(0);
    expect(priceRefWithGps.listing_cards).toHaveLength(1);
    expect(priceRefWithGps.listing_cards[0].id).toBe('L010');
    expect(priceRefWithGps.listing_cards[0].distance_km).not.toBeNull();
    expect(priceRefWithGps.reply_text).toContain('km');

    // Follow-up "cách tui bao nhiêu km" when 1 listing (L010) was just shown
    const followUpDistRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'cách tui bao nhiêu km' }
    });
    expect(followUpDistRes.statusCode).toBe(200);
    const followUpDist = followUpDistRes.json() as ChatTurnResponse;
    expect(followUpDist.listing_cards).toHaveLength(1);
    expect(followUpDist.listing_cards[0].id).toBe('L010');
    expect(followUpDist.reply_text).toContain('Khoảng cách ước tính');

    // 9) ask_listing context payload (clicking "Hỏi căn này" on a card) overrides "căn này" even when lastShownIds is empty
    await app.inject({ method: 'POST', url: '/api/judge/new-session' });
    const askSlotsRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Căn này còn lịch xem nhà khung giờ nào trống?',
        action_payload: { type: 'ask_listing', listing_id: 'L010' }
      }
    });
    expect(askSlotsRes.statusCode).toBe(200);
    const askSlots = askSlotsRes.json() as ChatTurnResponse;
    expect(askSlots.listing_cards).toHaveLength(1);
    expect(askSlots.listing_cards[0].id).toBe('L010');
    expect(askSlots.reply_text).toContain('khung giờ xem nhà trống');
    expect(askSlots.quick_replies.some((q) => q.payload?.type === 'select_slot')).toBe(true);

    // 10) ask_listing free-form amenity Q&A uses sanitized description and logs S6 tokens without exposing raw phone
    const askAmenityRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Căn này có máy giặt riêng hay ban công không?',
        action_payload: { type: 'ask_listing', listing_id: 'L010' }
      }
    });
    expect(askAmenityRes.statusCode).toBe(200);
    const askAmenity = askAmenityRes.json() as ChatTurnResponse;
    expect(askAmenity.listing_cards).toHaveLength(1);
    expect(askAmenity.listing_cards[0].id).toBe('L010');
    expect(askAmenity.reply_text).not.toContain('0912345678');

    // 11) Flexible Top-N ("cho mình xem 5 căn") returns 5 cards instead of hard-capped 3
    await app.inject({ method: 'POST', url: '/api/judge/reset' });
    const top5Res = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Tìm nhà tối đa 15 triệu, cho mình xem 5 căn tốt nhất' }
    });
    expect(top5Res.statusCode).toBe(200);
    const top5 = top5Res.json() as ChatTurnResponse;
    expect(top5.listing_cards).toHaveLength(5);
    expect(top5.comparison_table).toHaveLength(5);

    // 12) Structured fact Q&A ("Căn này chủ nhà tên gì?") costs 0 tokens; clicking "Đặt lịch xem" uses 0-token default message;
    //     then saying "hỏi họ có giảm giá không" revises the PENDING confirmation with a brand-new token (invalidating the old one)
    const factQaRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Căn này chủ nhà tên gì?',
        action_payload: { type: 'ask_listing', listing_id: 'L010' }
      }
    });
    expect(factQaRes.statusCode).toBe(200);
    const factQa = factQaRes.json() as ChatTurnResponse;
    expect(factQa.plan.execution_mode).toBe('code_only');
    expect(factQa.reply_text).toContain('Chị Lan');

    const bookBtnRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        message: 'Đặt lịch xem căn "Studio 1PN giá mềm khu Phan Xích Long" và soạn tin nhắn cho chủ nhà',
        action_payload: { type: 'select_listing', listing_id: 'L010' }
      }
    });
    expect(bookBtnRes.statusCode).toBe(200);
    const bookBtn = bookBtnRes.json() as ChatTurnResponse;
    expect(bookBtn.plan.execution_mode).toBe('code_only');
    expect(bookBtn.draft_message).toContain('Chị Lan');

    // L010 has a single slot so PENDING confirmation is created directly (or pick slot if multiple)
    let oldConf = bookBtn.pending_confirmation;
    if (!oldConf) {
      const slotQr = bookBtn.quick_replies.find((q) => q.payload?.type === 'select_slot');
      expect(slotQr).toBeTruthy();
      const slotPickRes = await app.inject({
        method: 'POST',
        url: '/api/chat',
        payload: {
          message: slotQr!.message,
          action_payload: slotQr!.payload
        }
      });
      expect(slotPickRes.statusCode).toBe(200);
      const slotPick = slotPickRes.json() as ChatTurnResponse;
      expect(slotPick.plan.execution_mode).toBe('code_only');
      oldConf = slotPick.pending_confirmation;
    }
    expect(oldConf).toBeTruthy();

    // Ask to weave discount question into the pending confirmation -> revises & rotates confirm_token
    const addDiscountRes = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: { message: 'Nhắn thêm hỏi họ có giảm giá không' }
    });
    expect(addDiscountRes.statusCode).toBe(200);
    const addDiscount = addDiscountRes.json() as ChatTurnResponse;
    expect(addDiscount.pending_confirmation).toBeTruthy();
    const newConf = addDiscount.pending_confirmation!;
    expect(newConf.id).not.toBe(oldConf.id);
    expect(newConf.confirm_token).not.toBe(oldConf.confirm_token);
    expect(newConf.params.message_text.toLowerCase()).toMatch(/giảm|thương lượng/);

    // Old confirmation token must be SUPERSEDED and rejected
    const oldConfirmAttempt = await app.inject({
      method: 'POST',
      url: `/api/confirmations/${oldConf.id}/confirm`,
      payload: {
        confirm_token: oldConf.confirm_token,
        params: oldConf.params
      }
    });
    expect(oldConfirmAttempt.statusCode).toBe(409);
  });
});
