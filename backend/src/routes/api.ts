import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AppDatabase, DatasetPayload } from '../db/database.js';
import type {
  BriefFieldKey,
  ConfirmationParams,
  SerializedClientListing,
  TaskPlan,
  UserRole
} from '../types.js';
import { ConfirmationError, ConfirmationGate } from '../core/confirmationGate.js';
import { maskPhonesInText, serializeListingForClient } from '../core/phoneMasker.js';
import { isStalePrice } from '../core/geoAndDedupe.js';
import { HCMC_DISTRICTS } from '../core/vnLocations.js';
import { DataService } from '../services/dataService.js';
import { BriefStateMachine } from '../services/briefStateMachine.js';
import { UnifiedLlmGateway } from '../services/llmGateway.js';
import { ChatOrchestrator } from '../services/orchestrator.js';

export interface AppServices {
  appDb: AppDatabase;
  dataService: DataService;
  briefMachine: BriefStateMachine;
  llmGateway: UnifiedLlmGateway;
  confirmationGate: ConfirmationGate;
  orchestrator: ChatOrchestrator;
}

const DEFAULT_VN_TIME = '2026-12-17T13:35:00+07:00';

export function registerApiRoutes(app: FastifyInstance, services: AppServices): void {
  const { appDb, dataService, briefMachine, llmGateway, confirmationGate, orchestrator } = services;

  const getJudgeState = () => appDb.ensureJudgeState(DEFAULT_VN_TIME);

  const reserializeMessagePayload = async (
    payloadJson: string | null,
    role: UserRole,
    ownerId: string,
    currentTimeVn: string
  ): Promise<Record<string, unknown> | null> => {
    if (!payloadJson) return null;
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    if (Array.isArray(payload.listing_cards)) {
      payload.listing_cards = await Promise.all(
        (payload.listing_cards as SerializedClientListing[]).map(async (card) => {
          const raw = await dataService.getRawListingById(card.id);
          if (!raw) {
            const canView = role === 'owner' && card.contact.owner_id === ownerId;
            return {
              ...card,
              description: canView ? card.description : maskPhonesInText(card.description),
              contact: {
                ...card.contact,
                phone: canView ? card.contact.phone : maskPhonesInText(card.contact.phone),
                phone_masked: !canView
              }
            };
          }
          return serializeListingForClient(raw, role, ownerId, {
            is_stale_price: isStalePrice(raw.price_updated_at, currentTimeVn),
            duplicate_ids: card.duplicate_ids,
            distance_km: card.distance_km,
            distance_label: card.distance_label,
            available_slots_on_date: card.available_slots_on_date,
            score: card.score
          });
        })
      );
    }
    if (payload.pending_confirmation && typeof payload.pending_confirmation === 'object') {
      const pc = payload.pending_confirmation as { id?: string };
      if (pc.id) {
        const latest = await confirmationGate.getById(pc.id);
        if (latest) payload.pending_confirmation = latest;
      }
    }
    return payload;
  };

  app.get('/api/health', async () => {
    const state = await getJudgeState();
    const [listings, places] = await Promise.all([
      dataService.listRawListings(false),
      dataService.listPlaces()
    ]);
    return {
      ok: true,
      mode: llmGateway.getSafeSettings().mode,
      storage_mode: appDb.storageMode,
      db_engine: appDb.dialect === 'postgres' ? 'postgresql+postgis' : 'sqlite',
      listings_count: listings.length,
      places_count: places.length,
      current_time_vn: state.current_time_vn
    };
  });

  app.get('/api/state', async () => {
    const judge = await getJudgeState();
    const [
      brief,
      msgRows,
      planRows,
      owners,
      areas,
      places,
      listingsPreview,
      bookings,
      auditLogs,
      evaluationLog
    ] = await Promise.all([
      briefMachine.getBrief(judge.current_time_vn),
      appDb.all<{
        id: string;
        session_id: string;
        turn: number;
        seq: number;
        role: 'user' | 'assistant';
        content: string;
        payload_json: string | null;
        created_at: string;
      }>(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY turn ASC, seq ASC, created_at ASC',
        [judge.active_session_id]
      ),
      appDb.all<{ plan_json: string; duration_ms: number }>(
        'SELECT plan_json, duration_ms FROM task_plans ORDER BY created_at DESC LIMIT 15'
      ),
      dataService.listKnownOwners(),
      dataService.listKnownAreas(),
      dataService.listPlaces(),
      dataService.serializeAllForClient(judge.role, judge.owner_id, judge.current_time_vn),
      appDb.all('SELECT * FROM bookings ORDER BY created_at DESC'),
      confirmationGate.listAuditLogs(),
      llmGateway.exportEvaluationLog(judge.run_id)
    ]);

    const messages = await Promise.all(
      msgRows.map(async (m) => ({
        id: m.id,
        session_id: m.session_id,
        turn: Number(m.turn),
        role: m.role,
        content: m.content,
        payload: await reserializeMessagePayload(
          m.payload_json,
          judge.role,
          judge.owner_id,
          judge.current_time_vn
        ),
        created_at: m.created_at
      }))
    );

    const plans = planRows.map((r) => ({
      ...(JSON.parse(r.plan_json) as TaskPlan),
      duration_ms: Number(r.duration_ms)
    }));

    const activeByArea = new Map<string, number>();
    for (const l of listingsPreview) {
      if (l.status === 'active') {
        activeByArea.set(l.area, (activeByArea.get(l.area) ?? 0) + 1);
      }
    }
    const districtMap = new Map<string, { code: string; name: string; city: string; active_count: number }>();
    for (const d of HCMC_DISTRICTS) {
      districtMap.set(d.name, {
        code: d.code,
        name: d.name,
        city: d.city,
        active_count: activeByArea.get(d.name) ?? 0
      });
    }
    for (const areaName of areas) {
      if (!districtMap.has(areaName)) {
        districtMap.set(areaName, {
          code: areaName.slice(0, 3).toUpperCase(),
          name: areaName,
          city: 'TP.HCM',
          active_count: activeByArea.get(areaName) ?? 0
        });
      }
    }
    const districts = Array.from(districtMap.values()).sort(
      (a, b) => b.active_count - a.active_count || a.name.localeCompare(b.name, 'vi')
    );

    const previewFilter = await dataService.filterAndDedupe(brief, judge.current_time_vn);
    let liveMatchCount = previewFilter.items.length;
    const previewCommute =
      brief.criteria.commute_target.status !== 'missing'
        ? brief.criteria.commute_target.value
        : null;
    if (previewCommute?.max_distance_km != null && previewCommute.found && liveMatchCount > 0) {
      const anchorPlace =
        previewCommute.lat != null && previewCommute.lng != null
          ? {
              id: 'USER_GPS',
              name: previewCommute.label || 'Vị trí hiện tại của bạn',
              aliases: [],
              lat: previewCommute.lat,
              lng: previewCommute.lng
            }
          : previewCommute.place_id
            ? places.find((p) => p.id === previewCommute.place_id) ?? null
            : null;
      if (anchorPlace) {
        const dists = await dataService.computeDistances(
          previewFilter.items.map((i) => i.listing),
          anchorPlace
        );
        liveMatchCount = previewFilter.items.filter((i) => {
          const d = dists[i.listing.id];
          return d !== null && d !== undefined && d <= previewCommute.max_distance_km!;
        }).length;
      }
    }

    return {
      judge,
      settings: llmGateway.getSafeSettings(),
      brief,
      messages,
      plans,
      audit_logs: auditLogs,
      bookings,
      evaluation_log: evaluationLog,
      meta: {
        storage_mode: appDb.storageMode,
        db_engine: appDb.dialect === 'postgres' ? 'postgresql+postgis' : 'sqlite',
        owners,
        areas,
        districts,
        places,
        total_listings: listingsPreview.length,
        active_listings: listingsPreview.filter((l) => l.status === 'active').length,
        live_match_count: liveMatchCount
      }
    };
  });

  app.get('/api/listings', async () => {
    const judge = await getJudgeState();
    return {
      role: judge.role,
      owner_id: judge.owner_id,
      listings: await dataService.serializeAllForClient(
        judge.role,
        judge.owner_id,
        judge.current_time_vn
      )
    };
  });

  app.post<{
    Body: { message: string; action_payload?: Record<string, unknown> };
  }>('/api/chat', async (request, reply) => {
    const message = typeof request.body?.message === 'string' ? request.body.message.trim() : '';
    if (!message) {
      return reply.status(400).send({ error: 'Nội dung tin nhắn không được để trống.' });
    }
    const judge = await getJudgeState();
    return orchestrator.handleTurn({
      session_id: judge.active_session_id,
      message,
      action_payload: request.body.action_payload,
      role: judge.role,
      owner_id: judge.owner_id,
      current_time_vn: judge.current_time_vn,
      task_id: judge.task_id
    });
  });

  // ─── Search Brief Management ───
  app.get('/api/brief', async () => {
    const judge = await getJudgeState();
    return briefMachine.getBrief(judge.current_time_vn);
  });

  app.patch<{
    Body: { field: BriefFieldKey; value: unknown; status?: 'confirmed' | 'inferred' };
  }>('/api/brief', async (request, reply) => {
    const { field, value, status } = request.body ?? {};
    if (!field) {
      return reply.status(400).send({ error: 'Thiếu trường field.' });
    }
    const judge = await getJudgeState();

    let resolvedValue: unknown = value;
    if (field === 'commute_target' && value != null) {
      const rawLabel =
        typeof value === 'string'
          ? value.trim()
          : typeof value === 'object' && 'label' in value
            ? String((value as { label?: string }).label ?? '').trim()
            : '';
      const rawPlaceId =
        typeof value === 'object' && 'place_id' in value
          ? ((value as { place_id?: string | null }).place_id ?? null)
          : null;
      const rawMaxDistanceKm =
        typeof value === 'object' && 'max_distance_km' in value
          ? (value as { max_distance_km?: number | null }).max_distance_km
          : undefined;
      const rawLat =
        typeof value === 'object' && 'lat' in value
          ? (value as { lat?: number | null }).lat
          : undefined;
      const rawLng =
        typeof value === 'object' && 'lng' in value
          ? (value as { lng?: number | null }).lng
          : undefined;

      if (
        typeof rawLat === 'number' &&
        typeof rawLng === 'number' &&
        Number.isFinite(rawLat) &&
        Number.isFinite(rawLng)
      ) {
        resolvedValue = {
          place_id: 'USER_GPS',
          label: rawLabel || 'Vị trí hiện tại của bạn',
          found: true,
          lat: rawLat,
          lng: rawLng,
          ...(rawMaxDistanceKm !== undefined ? { max_distance_km: rawMaxDistanceKm } : {})
        };
      } else {
        const places = await dataService.listPlaces();
        const matchedPlace =
          (rawPlaceId ? places.find((p) => p.id === rawPlaceId) : null) ??
          (rawLabel ? await dataService.resolvePlace(rawLabel) : null);
        resolvedValue = matchedPlace
          ? {
              place_id: matchedPlace.id,
              label: matchedPlace.name,
              found: true,
              ...(rawMaxDistanceKm !== undefined ? { max_distance_km: rawMaxDistanceKm } : {})
            }
          : {
              place_id: null,
              label: rawLabel,
              found: false,
              ...(rawMaxDistanceKm !== undefined ? { max_distance_km: rawMaxDistanceKm } : {})
            };
      }
    }

    return briefMachine.updateCriterionFromUser(
      field,
      resolvedValue,
      status ?? 'confirmed',
      judge.current_time_vn,
      'ui:user_edit'
    );
  });

  app.delete<{ Params: { field: BriefFieldKey } }>('/api/brief/:field', async (request) => {
    const judge = await getJudgeState();
    return briefMachine.deleteCriterion(request.params.field, judge.current_time_vn);
  });

  app.delete('/api/brief', async () => {
    const judge = await getJudgeState();
    return briefMachine.clearAllCriteria(judge.current_time_vn);
  });

  // ─── Backend Confirmation Gate Endpoints ───
  app.post<{
    Params: { id: string };
    Body: { params: ConfirmationParams };
  }>('/api/confirmations/:id/revise', async (request, reply) => {
    const judge = await getJudgeState();
    try {
      return await confirmationGate.revisePending(
        request.params.id,
        request.body.params,
        judge.current_time_vn
      );
    } catch (err) {
      if (err instanceof ConfirmationError) {
        return reply.status(err.statusCode).send({ code: err.code, error: err.message });
      }
      return reply.status(400).send({ error: 'Không thể cập nhật tham số xác nhận.' });
    }
  });

  app.post<{
    Params: { id: string };
    Body: { confirm_token: string; params: ConfirmationParams };
  }>('/api/confirmations/:id/confirm', async (request, reply) => {
    const judge = await getJudgeState();
    try {
      const result = await confirmationGate.verifyAndExecute({
        confirmation_id: request.params.id,
        confirm_token: request.body.confirm_token,
        params: request.body.params,
        role: judge.role,
        nowIso: judge.current_time_vn
      });

      const latestPlanRow = await appDb.get<{ plan_id: string; plan_json: string }>(
        'SELECT plan_id, plan_json FROM task_plans ORDER BY created_at DESC LIMIT 1'
      );
      if (latestPlanRow) {
        const parsedPlan = JSON.parse(latestPlanRow.plan_json) as TaskPlan;
        const s9 = parsedPlan.subtasks.find((s) => s.id === 'S9');
        if (s9 && s9.status === 'waiting_confirmation') {
          s9.status = 'done';
          s9.note = `Executed booking=${result.booking_id ?? '-'} msg=${result.message_id ?? '-'}`;
          await appDb.run('UPDATE task_plans SET plan_json = ? WHERE plan_id = ?', [
            JSON.stringify(parsedPlan),
            latestPlanRow.plan_id
          ]);
        }
      }

      const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
      const session = await appDb.get<{ turn_count: number }>(
        'SELECT turn_count FROM sessions WHERE id = ?',
        [judge.active_session_id]
      );
      const turnNo = Number(session?.turn_count ?? 1);
      const confirmSummary =
        `Đã đặt lịch xem nhà và gửi tin nhắn cho chủ nhà thành công! ` +
        `Mã lịch hẹn của bạn là **${result.booking_id ?? 'N/A'}**.`;
      await appDb.run(
        `INSERT INTO messages (id, session_id, turn, seq, role, content, payload_json, created_at)
         VALUES (?, ?, ?, ?, 'assistant', ?, NULL, ?)`,
        [
          msgId,
          judge.active_session_id,
          turnNo,
          turnNo * 10 + 5,
          maskPhonesInText(confirmSummary),
          judge.current_time_vn
        ]
      );

      return result;
    } catch (err) {
      if (err instanceof ConfirmationError) {
        return reply.status(err.statusCode).send({ code: err.code, error: err.message });
      }
      return reply.status(400).send({ error: 'Xác nhận thất bại.' });
    }
  });

  // ─── Model Settings (BYOK RAM-Only) ───
  app.get('/api/settings', async () => llmGateway.getSafeSettings());

  app.post<{
    Body: { base_url: string; model: string; api_key?: string };
  }>('/api/settings', async (request, reply) => {
    try {
      return llmGateway.setSettings(request.body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cấu hình model không hợp lệ.';
      return reply.status(400).send({ error: msg });
    }
  });

  app.post<{
    Body?: { base_url?: string; model?: string; api_key?: string };
  }>('/api/settings/test', async (request) => {
    return llmGateway.testConnection(request.body);
  });

  app.delete('/api/settings/key', async () => {
    return llmGateway.clearKey();
  });

  // ─── Judge Controls ───
  app.patch<{
    Body: {
      role?: UserRole;
      owner_id?: string;
      current_time_vn?: string;
      task_id?: string;
    };
  }>('/api/judge/state', async (request, reply) => {
    const cur = await getJudgeState();
    const nextRole = request.body?.role ?? cur.role;
    const nextOwner = request.body?.owner_id ?? cur.owner_id;
    const nextTime = request.body?.current_time_vn ?? cur.current_time_vn;
    const nextTask = (request.body?.task_id ?? cur.task_id).trim() || cur.task_id;

    if (!['guest', 'renter', 'owner'].includes(nextRole)) {
      return reply.status(400).send({ error: 'Role không hợp lệ.' });
    }
    if (Number.isNaN(new Date(nextTime).getTime())) {
      return reply.status(400).send({ error: 'Định dạng thời gian không hợp lệ.' });
    }

    await appDb.run(
      `UPDATE judge_state
       SET role = ?, owner_id = ?, current_time_vn = ?, task_id = ?
       WHERE id = 1`,
      [nextRole, nextOwner, nextTime, nextTask]
    );

    return getJudgeState();
  });

  app.post<{
    Body: { mode: 'append' | 'replace'; data: DatasetPayload };
  }>('/api/judge/import', async (request, reply) => {
    const mode = request.body?.mode === 'replace' ? 'replace' : 'append';
    const data = request.body?.data;
    if (!data || (!Array.isArray(data.listings) && !Array.isArray(data.places))) {
      return reply.status(400).send({
        error: 'File JSON không đúng định dạng (cần trường places và/hoặc listings).'
      });
    }
    const counts = await appDb.importDataset(data, mode);
    const [listings, places] = await Promise.all([
      dataService.listRawListings(false),
      dataService.listPlaces()
    ]);
    return {
      ok: true,
      mode,
      imported: counts,
      total_listings: listings.length,
      total_places: places.length
    };
  });

  app.post('/api/judge/new-session', async () => {
    const cur = await getJudgeState();
    const newSessionId = `sess_${crypto.randomBytes(4).toString('hex')}`;
    await appDb.run(
      `INSERT INTO sessions (id, turn_count, stage, last_shown_ids_json, created_at, updated_at)
       VALUES (?, 0, 'discovery', '[]', ?, ?)`,
      [newSessionId, cur.current_time_vn, cur.current_time_vn]
    );
    await appDb.run('UPDATE judge_state SET active_session_id = ? WHERE id = 1', [newSessionId]);

    return {
      ok: true,
      active_session_id: newSessionId,
      brief: await briefMachine.getBrief(cur.current_time_vn)
    };
  });

  app.post('/api/judge/reset', async () => {
    await appDb.resetAll(DEFAULT_VN_TIME);
    return {
      ok: true,
      judge: await getJudgeState()
    };
  });

  app.get('/api/logs/export', async () => {
    const judge = await getJudgeState();
    return llmGateway.exportEvaluationLog(judge.run_id);
  });
}
