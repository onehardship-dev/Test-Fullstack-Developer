import { removeVietnameseDiacritics } from './geoAndDedupe.js';

export interface DistrictCatalogItem {
  code: string;
  name: string;
  city: string;
  aliases: string[];
}

export const HCMC_DISTRICTS: DistrictCatalogItem[] = [
  { code: 'Q1', name: 'Quận 1', city: 'TP.HCM', aliases: ['quan 1', 'q1', 'q.1', 'q 1'] },
  { code: 'Q3', name: 'Quận 3', city: 'TP.HCM', aliases: ['quan 3', 'q3', 'q.3', 'q 3'] },
  { code: 'Q4', name: 'Quận 4', city: 'TP.HCM', aliases: ['quan 4', 'q4', 'q.4', 'q 4'] },
  { code: 'Q5', name: 'Quận 5', city: 'TP.HCM', aliases: ['quan 5', 'q5', 'q.5', 'q 5'] },
  { code: 'Q6', name: 'Quận 6', city: 'TP.HCM', aliases: ['quan 6', 'q6', 'q.6', 'q 6'] },
  { code: 'Q7', name: 'Quận 7', city: 'TP.HCM', aliases: ['quan 7', 'q7', 'q.7', 'q 7', 'phu my hung'] },
  { code: 'Q8', name: 'Quận 8', city: 'TP.HCM', aliases: ['quan 8', 'q8', 'q.8', 'q 8'] },
  { code: 'Q10', name: 'Quận 10', city: 'TP.HCM', aliases: ['quan 10', 'q10', 'q.10', 'q 10'] },
  { code: 'Q11', name: 'Quận 11', city: 'TP.HCM', aliases: ['quan 11', 'q11', 'q.11', 'q 11'] },
  { code: 'Q12', name: 'Quận 12', city: 'TP.HCM', aliases: ['quan 12', 'q12', 'q.12', 'q 12'] },
  { code: 'BT', name: 'Bình Thạnh', city: 'TP.HCM', aliases: ['binh thanh', 'q binh thanh', 'quan binh thanh'] },
  { code: 'PN', name: 'Phú Nhuận', city: 'TP.HCM', aliases: ['phu nhuan', 'q phu nhuan', 'quan phu nhuan'] },
  { code: 'TB', name: 'Tân Bình', city: 'TP.HCM', aliases: ['tan binh', 'q tan binh', 'quan tan binh'] },
  { code: 'TP', name: 'Tân Phú', city: 'TP.HCM', aliases: ['tan phu', 'q tan phu', 'quan tan phu'] },
  { code: 'GV', name: 'Gò Vấp', city: 'TP.HCM', aliases: ['go vap', 'q go vap', 'quan go vap'] },
  { code: 'BTA', name: 'Bình Tân', city: 'TP.HCM', aliases: ['binh tan', 'q binh tan', 'quan binh tan'] },
  {
    code: 'TD',
    name: 'Thủ Đức',
    city: 'TP.HCM',
    aliases: ['thu duc', 'tp thu duc', 'thanh pho thu duc', 'quan 2', 'q2', 'q.2', 'quan 9', 'q9', 'q.9', 'thao dien']
  },
  { code: 'BC', name: 'Bình Chánh', city: 'TP.HCM', aliases: ['binh chanh', 'huyen binh chanh'] },
  { code: 'NB', name: 'Nhà Bè', city: 'TP.HCM', aliases: ['nha be', 'huyen nha be'] },
  { code: 'HM', name: 'Hóc Môn', city: 'TP.HCM', aliases: ['hoc mon', 'huyen hoc mon'] },
  { code: 'CC', name: 'Củ Chi', city: 'TP.HCM', aliases: ['cu chi', 'huyen cu chi'] },
  { code: 'CG', name: 'Cần Giờ', city: 'TP.HCM', aliases: ['can gio', 'huyen can gio'] }
];

export function extractDistrictsFromText(text: string, extraKnownAreas: string[] = []): string[] {
  const norm = removeVietnameseDiacritics(text);
  const found: string[] = [];

  for (const d of HCMC_DISTRICTS) {
    const matched = d.aliases.some((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(norm);
    });
    if (matched && !found.includes(d.name)) {
      found.push(d.name);
    }
  }

  for (const area of extraKnownAreas) {
    if (found.includes(area)) continue;
    const normArea = removeVietnameseDiacritics(area);
    const escaped = normArea.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(norm)) {
      found.push(area);
    }
  }

  return found;
}
