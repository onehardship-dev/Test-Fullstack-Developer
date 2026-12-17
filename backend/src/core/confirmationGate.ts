import crypto from 'node:crypto';
import type { AppDatabase, SqlExecutor } from '../db/database.js';
import type {
  AuditLogEntry,
  ConfirmationParams,
  PendingConfirmation,
  UserRole
} from '../types.js';
import { maskPhonesInText } from './phoneMasker.js';

export class ConfirmationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function hashConfirmationParams(params: ConfirmationParams): string {
  const canonical = JSON.stringify(canonicalizeValue(params));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function addMinutesIso(nowIso: string, minutes: number): string {
  const ms = new Date(nowIso).getTime() + minutes * 60 * 1000;
  return new Date(ms).toISOString();
}

export class ConfirmationGate {
  constructor(private readonly db: AppDatabase) {}

  private sanitizeParams(params: ConfirmationParams): ConfirmationParams {
    return {
      ...params,
      masked_phone: maskPhonesInText(params.masked_phone),
      message_text: maskPhonesInText(params.message_text.trim())
    };
  }

  private async insertPending(
    exec: SqlExecutor,
    rawParams: ConfirmationParams,
    nowIso: string
  ): Promise<PendingConfirmation> {
    const params = this.sanitizeParams(rawParams);
    const id = `conf_${crypto.randomBytes(6).toString('hex')}`;
    const confirmToken = crypto.randomBytes(24).toString('hex');
    const paramsHash = hashConfirmationParams(params);
    const expiresAt = addMinutesIso(nowIso, 30);

    await exec.run(
      `INSERT INTO pending_confirmations
       (id, confirm_token, params_hash, status, params_json, created_at, expires_at)
       VALUES (?, ?, ?, 'PENDING', ?, ?, ?)`,
      [id, confirmToken, paramsHash, JSON.stringify(params), nowIso, expiresAt]
    );

    return {
      id,
      confirm_token: confirmToken,
      params_hash: paramsHash,
      status: 'PENDING',
      params,
      created_at: nowIso,
      expires_at: expiresAt,
      executed_at: null
    };
  }

  public async createPending(
    rawParams: ConfirmationParams,
    nowIso: string
  ): Promise<PendingConfirmation> {
    return this.insertPending(this.db, rawParams, nowIso);
  }

  /**
   * Revising parameters invalidates the previous token (SUPERSEDED) and issues a brand-new token
   * bound to the new parameter hash so the user MUST re-confirm explicitly.
   */
  public async revisePending(
    oldConfirmationId: string,
    updatedParams: ConfirmationParams,
    nowIso: string
  ): Promise<PendingConfirmation> {
    return this.db.transaction(async (tx) => {
      const existing = await tx.get<{ status: string }>(
        'SELECT status FROM pending_confirmations WHERE id = ?',
        [oldConfirmationId]
      );

      if (!existing) {
        throw new ConfirmationError('NOT_FOUND', 'Không tìm thấy yêu cầu xác nhận.', 404);
      }
      if (existing.status !== 'PENDING') {
        throw new ConfirmationError(
          'INVALID_STATE',
          `Không thể sửa yêu cầu ở trạng thái ${existing.status}.`,
          409
        );
      }

      await tx.run(`UPDATE pending_confirmations SET status = 'SUPERSEDED' WHERE id = ?`, [
        oldConfirmationId
      ]);

      return this.insertPending(tx, updatedParams, nowIso);
    });
  }

  public async getLatestPending(): Promise<PendingConfirmation | null> {
    const row = await this.db.get<{
      id: string;
      confirm_token: string;
      params_hash: string;
      status: PendingConfirmation['status'];
      params_json: string;
      created_at: string;
      expires_at: string;
      executed_at: string | null;
    }>(
      `SELECT * FROM pending_confirmations
       WHERE status = 'PENDING'
       ORDER BY created_at DESC
       LIMIT 1`
    );

    if (!row) return null;
    return {
      id: row.id,
      confirm_token: row.confirm_token,
      params_hash: row.params_hash,
      status: row.status,
      params: JSON.parse(row.params_json) as ConfirmationParams,
      created_at: row.created_at,
      expires_at: row.expires_at,
      executed_at: row.executed_at
    };
  }

  public async getById(id: string): Promise<PendingConfirmation | null> {
    const row = await this.db.get<{
      id: string;
      confirm_token: string;
      params_hash: string;
      status: PendingConfirmation['status'];
      params_json: string;
      created_at: string;
      expires_at: string;
      executed_at: string | null;
    }>('SELECT * FROM pending_confirmations WHERE id = ?', [id]);

    if (!row) return null;
    return {
      id: row.id,
      confirm_token: row.confirm_token,
      params_hash: row.params_hash,
      status: row.status,
      params: JSON.parse(row.params_json) as ConfirmationParams,
      created_at: row.created_at,
      expires_at: row.expires_at,
      executed_at: row.executed_at
    };
  }

  private async appendAudit(
    exec: SqlExecutor,
    input: {
      confirmation_id: string;
      role: UserRole;
      params: ConfirmationParams;
      status: 'EXECUTED' | 'REJECTED';
      reason: string | null;
      nowIso: string;
    }
  ): Promise<string> {
    const auditId = `aud_${crypto.randomBytes(6).toString('hex')}`;
    await exec.run(
      `INSERT INTO audit_logs
       (id, confirmation_id, action_type, listing_id, role, params_hash, params_snapshot_json, status, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        auditId,
        input.confirmation_id,
        input.params.action_type,
        input.params.listing_id,
        input.role,
        hashConfirmationParams(input.params),
        JSON.stringify(input.params),
        input.status,
        input.reason,
        input.nowIso
      ]
    );
    return auditId;
  }

  public async verifyAndExecute(input: {
    confirmation_id: string;
    confirm_token: string;
    params: ConfirmationParams;
    role: UserRole;
    nowIso: string;
  }): Promise<{
    booking_id: string | null;
    message_id: string | null;
    audit_id: string;
    executed_at: string;
    confirmation: PendingConfirmation;
  }> {
    const submittedParams = this.sanitizeParams(input.params);
    const submittedHash = hashConfirmationParams(submittedParams);

    const existing = await this.getById(input.confirmation_id);
    if (!existing) {
      await this.appendAudit(this.db, {
        confirmation_id: input.confirmation_id,
        role: input.role,
        params: submittedParams,
        status: 'REJECTED',
        reason: 'CONFIRMATION_NOT_FOUND',
        nowIso: input.nowIso
      });
      throw new ConfirmationError('NOT_FOUND', 'Yêu cầu xác nhận không tồn tại.', 404);
    }

    if (existing.status !== 'PENDING') {
      await this.appendAudit(this.db, {
        confirmation_id: input.confirmation_id,
        role: input.role,
        params: submittedParams,
        status: 'REJECTED',
        reason: `TOKEN_ALREADY_${existing.status}`,
        nowIso: input.nowIso
      });
      throw new ConfirmationError(
        'TOKEN_NOT_USABLE',
        `Token xác nhận không còn hiệu lực (${existing.status}). Mỗi token chỉ dùng một lần.`,
        409
      );
    }

    if (!safeTokenEquals(existing.confirm_token, input.confirm_token)) {
      await this.appendAudit(this.db, {
        confirmation_id: input.confirmation_id,
        role: input.role,
        params: submittedParams,
        status: 'REJECTED',
        reason: 'TOKEN_MISMATCH',
        nowIso: input.nowIso
      });
      throw new ConfirmationError('TOKEN_MISMATCH', 'Token xác nhận không khớp.', 403);
    }

    if (new Date(input.nowIso).getTime() > new Date(existing.expires_at).getTime()) {
      await this.db.run(`UPDATE pending_confirmations SET status = 'EXPIRED' WHERE id = ?`, [
        existing.id
      ]);
      await this.appendAudit(this.db, {
        confirmation_id: input.confirmation_id,
        role: input.role,
        params: submittedParams,
        status: 'REJECTED',
        reason: 'TOKEN_EXPIRED',
        nowIso: input.nowIso
      });
      throw new ConfirmationError('TOKEN_EXPIRED', 'Token xác nhận đã hết hạn.', 410);
    }

    if (submittedHash !== existing.params_hash) {
      await this.appendAudit(this.db, {
        confirmation_id: input.confirmation_id,
        role: input.role,
        params: submittedParams,
        status: 'REJECTED',
        reason: 'PARAMS_MODIFIED_WITHOUT_RECONFIRM',
        nowIso: input.nowIso
      });
      throw new ConfirmationError(
        'PARAMS_MISMATCH',
        'Tham số đã thay đổi so với bản đã ký xác nhận. Vui lòng cập nhật tham số để cấp token mới và xác nhận lại.',
        409
      );
    }

    const executed = await this.db.transaction(async (tx) => {
      const updateResult = await tx.run(
        `UPDATE pending_confirmations
         SET status = 'CONSUMED', executed_at = ?
         WHERE id = ? AND status = 'PENDING'`,
        [input.nowIso, existing.id]
      );

      if (updateResult.changes !== 1) {
        throw new ConfirmationError('ALREADY_CONSUMED', 'Token xác nhận đã được sử dụng.', 409);
      }

      let bookingId: string | null = null;
      let messageId: string | null = null;

      if (
        existing.params.action_type === 'book_viewing' ||
        existing.params.action_type === 'book_viewing_and_message'
      ) {
        bookingId = `bk_${crypto.randomBytes(5).toString('hex')}`;
        await tx.run(
          `INSERT INTO bookings (id, confirmation_id, listing_id, viewing_slot, status, created_at)
           VALUES (?, ?, ?, ?, 'CONFIRMED', ?)`,
          [bookingId, existing.id, existing.params.listing_id, existing.params.viewing_slot, input.nowIso]
        );
      }

      if (
        existing.params.action_type === 'send_owner_message' ||
        existing.params.action_type === 'book_viewing_and_message'
      ) {
        messageId = `msg_${crypto.randomBytes(5).toString('hex')}`;
        await tx.run(
          `INSERT INTO sent_messages
           (id, confirmation_id, listing_id, owner_name, masked_phone, message_text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            messageId,
            existing.id,
            existing.params.listing_id,
            existing.params.owner_name,
            existing.params.masked_phone,
            existing.params.message_text,
            input.nowIso
          ]
        );
      }

      const auditId = await this.appendAudit(tx, {
        confirmation_id: existing.id,
        role: input.role,
        params: existing.params,
        status: 'EXECUTED',
        reason: null,
        nowIso: input.nowIso
      });
      return { bookingId, messageId, auditId };
    });

    return {
      booking_id: executed.bookingId,
      message_id: executed.messageId,
      audit_id: executed.auditId,
      executed_at: input.nowIso,
      confirmation: {
        ...existing,
        status: 'CONSUMED',
        executed_at: input.nowIso
      }
    };
  }

  public async listAuditLogs(): Promise<AuditLogEntry[]> {
    const rows = await this.db.all<{
      id: string;
      confirmation_id: string;
      action_type: string;
      listing_id: string;
      role: UserRole;
      params_hash: string;
      params_snapshot_json: string;
      status: 'EXECUTED' | 'REJECTED';
      reason: string | null;
      created_at: string;
    }>('SELECT * FROM audit_logs ORDER BY created_at DESC');

    return rows.map((r) => ({
      id: r.id,
      confirmation_id: r.confirmation_id,
      action_type: r.action_type,
      listing_id: r.listing_id,
      role: r.role,
      params_hash: r.params_hash,
      params_snapshot: JSON.parse(r.params_snapshot_json) as ConfirmationParams,
      status: r.status,
      reason: r.reason,
      created_at: r.created_at
    }));
  }
}
