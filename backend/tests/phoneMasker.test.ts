import { describe, expect, it } from 'vitest';
import {
  containsUnmaskedVnPhone,
  maskPhoneNumber,
  maskPhonesInText,
  serializeListingForClient,
  serializeListingForModel
} from '../src/core/phoneMasker.js';
import type { RawListing } from '../src/types.js';

const SAMPLE_LISTING: RawListing = {
  id: 'L999',
  title: 'Căn hộ 2PN test',
  area: 'Bình Thạnh',
  address_hint: 'Phan Đăng Lưu',
  lat: 10.8012,
  lng: 106.7003,
  price_vnd: 11500000,
  price_updated_at: '2026-12-10',
  bedrooms: 2,
  size_m2: 62,
  pet_policy: 'cat_ok',
  description:
    'Giá 11.500.000đ. Gọi 090 123 4567 hoặc 091.234.5678 hoặc +84 938 456 789 để xem nhà.',
  contact: {
    owner_id: 'U045',
    name: 'Anh Minh',
    phone: '0901234567'
  },
  viewing_slots: ['2026-12-19T09:00:00+07:00'],
  posted_at: '2026-12-08T08:30:00+07:00',
  status: 'active'
};

describe('Phone Masking & Role-Based Serialization', () => {
  it('masks standard, spaced, dotted, and +84 phone formats keeping first 3 & last 3 digits', () => {
    expect(maskPhoneNumber('0901234567')).toBe('090****567');
    expect(maskPhoneNumber('+84 938 456 789')).toBe('093****789');

    const maskedText = maskPhonesInText(SAMPLE_LISTING.description);
    expect(maskedText).toContain('11.500.000đ');
    expect(maskedText).toContain('090****567');
    expect(maskedText).toContain('091****678');
    expect(maskedText).toContain('093****789');
    expect(containsUnmaskedVnPhone(maskedText)).toBe(false);
  });

  it('hides full phone for guest, renter, and another owner; reveals only for matching owner', () => {
    const forGuest = serializeListingForClient(SAMPLE_LISTING, 'guest', '', {
      is_stale_price: false
    });
    expect(forGuest.contact.phone).toBe('090****567');
    expect(forGuest.contact.phone_masked).toBe(true);
    expect(containsUnmaskedVnPhone(forGuest.description)).toBe(false);

    const forRenter = serializeListingForClient(SAMPLE_LISTING, 'renter', 'U045', {
      is_stale_price: false
    });
    expect(forRenter.contact.phone).toBe('090****567');
    expect(containsUnmaskedVnPhone(forRenter.description)).toBe(false);

    const forOtherOwner = serializeListingForClient(SAMPLE_LISTING, 'owner', 'U012', {
      is_stale_price: false
    });
    expect(forOtherOwner.contact.phone).toBe('090****567');
    expect(containsUnmaskedVnPhone(forOtherOwner.description)).toBe(false);

    const forOwnListingOwner = serializeListingForClient(SAMPLE_LISTING, 'owner', 'U045', {
      is_stale_price: false
    });
    expect(forOwnListingOwner.contact.phone).toBe('0901234567');
    expect(forOwnListingOwner.contact.phone_masked).toBe(false);
    expect(forOwnListingOwner.description).toContain('090 123 4567');
  });

  it('NEVER exposes unmasked phone numbers to the LLM serialization path', () => {
    const forModel = serializeListingForModel(SAMPLE_LISTING, { is_stale_price: false });
    const serialized = JSON.stringify(forModel);
    expect(forModel.masked_phone).toBe('090****567');
    expect(containsUnmaskedVnPhone(serialized)).toBe(false);
  });
});
