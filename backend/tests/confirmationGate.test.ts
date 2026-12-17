import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { ConfirmationError, ConfirmationGate } from '../src/core/confirmationGate.js';
import type { ConfirmationParams } from '../src/types.js';

const NOW = '2026-12-17T13:35:00+07:00';

const BASE_PARAMS: ConfirmationParams = {
  action_type: 'book_viewing_and_message',
  listing_id: 'L001',
  listing_title: 'Căn hộ 2PN gần chợ Bà Chiểu',
  owner_name: 'Anh Minh',
  masked_phone: '090****567',
  viewing_slot: '2026-12-19T09:00:00+07:00',
  message_text: 'Chào anh Minh, mình muốn hẹn xem căn 2PN vào 09:00 thứ 7 19/12.'
};

describe('Backend Confirmation Gate', () => {
  let appDb: AppDatabase;
  let gate: ConfirmationGate;

  beforeEach(async () => {
    appDb = new AppDatabase({ storageMode: 'mock', sqlitePath: ':memory:' });
    await appDb.init();
    gate = new ConfirmationGate(appDb);
  });

  afterEach(async () => {
    await appDb.close();
  });

  it('executes with exact params & valid one-time token, records audit log, and blocks replay', async () => {
    const pending = await gate.createPending(BASE_PARAMS, NOW);
    expect(pending.status).toBe('PENDING');

    const res = await gate.verifyAndExecute({
      confirmation_id: pending.id,
      confirm_token: pending.confirm_token,
      params: BASE_PARAMS,
      role: 'renter',
      nowIso: NOW
    });

    expect(res.booking_id).toBeTruthy();
    expect(res.message_id).toBeTruthy();
    expect(res.audit_id).toBeTruthy();

    await expect(
      gate.verifyAndExecute({
        confirmation_id: pending.id,
        confirm_token: pending.confirm_token,
        params: BASE_PARAMS,
        role: 'renter',
        nowIso: NOW
      })
    ).rejects.toThrow(ConfirmationError);

    const audits = await gate.listAuditLogs();
    expect(audits).toHaveLength(2);
    expect(audits.some((a) => a.status === 'EXECUTED')).toBe(true);
    expect(audits.some((a) => a.status === 'REJECTED')).toBe(true);
  });

  it('rejects execution if params were modified without re-confirmation, and allows after revise()', async () => {
    const pending = await gate.createPending(BASE_PARAMS, NOW);
    const modifiedParams: ConfirmationParams = {
      ...BASE_PARAMS,
      viewing_slot: '2026-12-19T15:00:00+07:00'
    };

    await expect(
      gate.verifyAndExecute({
        confirmation_id: pending.id,
        confirm_token: pending.confirm_token,
        params: modifiedParams,
        role: 'renter',
        nowIso: NOW
      })
    ).rejects.toThrow(/Tham số đã thay đổi/);

    const revised = await gate.revisePending(pending.id, modifiedParams, NOW);
    expect(revised.id).not.toBe(pending.id);
    expect(revised.confirm_token).not.toBe(pending.confirm_token);
    expect((await gate.getById(pending.id))?.status).toBe('SUPERSEDED');

    await expect(
      gate.verifyAndExecute({
        confirmation_id: pending.id,
        confirm_token: pending.confirm_token,
        params: BASE_PARAMS,
        role: 'renter',
        nowIso: NOW
      })
    ).rejects.toThrow(ConfirmationError);

    const res = await gate.verifyAndExecute({
      confirmation_id: revised.id,
      confirm_token: revised.confirm_token,
      params: modifiedParams,
      role: 'renter',
      nowIso: NOW
    });
    expect(res.booking_id).toBeTruthy();
  });
});
