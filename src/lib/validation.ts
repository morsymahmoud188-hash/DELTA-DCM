import type { ExtractedBomDraft, KbCategory, KbDocType, KbStatus } from '../types';

export const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

export const LIMITS = {
  idMax: 128,
  titleMin: 2,
  titleMax: 160,
  modelCodeMax: 80,
  variationMax: 100,
  summaryMax: 1200,
  extractedTextMax: 180000,
  sourceFileNameMax: 200,
  mimeTypeMax: 100,
  fileUrlMax: 300,
  tagsMaxCount: 10,
  tagMaxLen: 40,
  partCountMax: 50000,
  partNumberMin: 1,
  partNumberMax: 80,
  descriptionMin: 1,
  descriptionMax: 300,
  specificationMax: 400,
  manufacturerMax: 100,
  qtyMax: 40,
  unitMax: 40,
  referenceTagMax: 80,
} as const;

const VALID_CATEGORIES = new Set<KbCategory>([
  'SCX',
  'CHX',
  'CHW',
  'UW',
  'UX',
  'Fan Coil Units',
  'Air Handling Units',
  'UCEH',
  'General',
  'Chiller',
  'Fan Coil',
  'AHU',
  'BOM',
  'Wiring',
]);

const VALID_DOC_TYPES = new Set<KbDocType>([
  'wiring_diagram',
  'bom',
  'layout',
  'manual',
  'datasheet',
  'note',
]);

export function sanitizeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/** Normalizes a variation string into clean canonical form when matching known HVAC components */
export function normalizeVariation(value: unknown): string {
  const raw = sanitizeString(String(value ?? ''), LIMITS.variationMax);
  if (!raw) return '';
  const tokens = raw
    .split(/[+,&/|]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return raw;

  let hasCondenser = false;
  let hasHotGas = false;
  let hasCch = false;
  let hasEvapFan = false;
  let allRecognized = true;

  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (
      lower === 'condenser' ||
      lower === 'condenser only' ||
      lower === 'only condenser' ||
      lower === 'كوندنسر' ||
      lower === 'كوندنسر فقط'
    ) {
      hasCondenser = true;
    } else if (
      lower === 'hot gas' ||
      lower === 'hotgas' ||
      lower === 'hg' ||
      lower === 'hgv' ||
      lower === 'هوت جاز'
    ) {
      hasHotGas = true;
    } else if (
      lower === 'crankcase heater' ||
      lower === 'crank case heater' ||
      lower === 'cch' ||
      lower === 'كرانك كيس هيتر' ||
      lower === 'سخان كرانك كيس'
    ) {
      hasCch = true;
    } else if (
      lower === 'evaporator fan' ||
      lower === 'evap fan' ||
      lower === 'مروحة المبخر' ||
      lower === 'مروحه المبخر'
    ) {
      hasEvapFan = true;
    } else {
      allRecognized = false;
      break;
    }
  }

  if (allRecognized && (hasCondenser || hasHotGas || hasCch || hasEvapFan)) {
    if (hasCondenser && !hasHotGas && !hasCch && !hasEvapFan) {
      return 'Condenser Only';
    }
    const parts: string[] = [];
    if (hasCondenser) parts.push('Condenser');
    if (hasHotGas) parts.push('Hot Gas');
    if (hasCch) parts.push('Crankcase Heater');
    if (hasEvapFan) parts.push('Evaporator Fan');
    return parts.join(' + ').slice(0, LIMITS.variationMax);
  }
  return raw;
}

/**
 * Resolves a doc into one of the 3 canonical configuration keys.
 * For wiring diagrams, also inspects the title so plain "HG" schematics
 * are not misfiled under "Condenser + Hot Gas + Crankcase Heater".
 */
export function inferCanonicalVariation(
  rawVariation: string | undefined,
  docType?: KbDocType,
  title?: string,
): string {
  const cleanVar = String(rawVariation || '').trim();
  const cleanTitle = String(title || '').trim();

  if (docType === 'wiring_diagram' && cleanTitle) {
    const tLower = cleanTitle.toLowerCase();
    const titleHasCch =
      /\bcch\b/.test(tLower) ||
      tLower.includes('crankcase') ||
      tLower.includes('crank case') ||
      tLower.includes('oil heater');
    const titleHasHg =
      /\bhg\b/.test(tLower) ||
      /\bhgv\b/.test(tLower) ||
      tLower.includes('hot gas') ||
      tLower.includes('hotgas');
    const titleMentionsVariant =
      titleHasCch || titleHasHg || tLower.includes('condenser');

    if (titleMentionsVariant) {
      if (titleHasCch) {
        return 'Condenser + Hot Gas + Crankcase Heater';
      }
      if (titleHasHg) {
        return 'Condenser + Hot Gas';
      }
      return 'Condenser Only';
    }
  }

  if (!cleanVar) {
    return docType === 'wiring_diagram' ? 'Condenser Only' : '';
  }

  const lower = cleanVar.toLowerCase();
  if (lower.includes('hot gas') && (lower.includes('crankcase') || lower.includes('cch'))) {
    return 'Condenser + Hot Gas + Crankcase Heater';
  }
  if (lower.includes('crankcase') || lower.includes('cch')) {
    return 'Condenser + Hot Gas + Crankcase Heater';
  }
  if (lower.includes('hot gas') || lower.includes('hgv') || /\bhg\b/.test(lower)) {
    return 'Condenser + Hot Gas';
  }
  if (
    lower === 'condenser' ||
    lower === 'condenser only' ||
    lower.includes('condenser + evaporator')
  ) {
    return 'Condenser Only';
  }
  return cleanVar;
}

/** Normalized key identifying duplicate uploads of the same technical document */
export function getDocDedupKey(doc: {
  category: KbCategory;
  docType: KbDocType;
  modelCode?: string;
  title?: string;
}): string {
  const fam = doc.category === 'General' ? 'General' : toCanonicalFamily(doc.category);
  const normModel = String(doc.modelCode || '')
    .toLowerCase()
    .replace(/[\s\-_/~&,]+/g, '');
  const normTitle = String(doc.title || '')
    .toLowerCase()
    .replace(/[\s\-_/~&,.:;()]+/g, '');
  return `${fam}::${doc.docType}::${normModel}::${normTitle}`;
}

function getTimestampSeconds(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) return Math.floor(val.getTime() / 1000);
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    return Number((val as { seconds?: number }).seconds) || 0;
  }
  return 0;
}

/** Chooses the best copy between two duplicate docs (prefers more BOM items, then existing fileUrl, then newer) */
export function pickPreferredDoc<
  T extends {
    id: string;
    partCount?: number;
    fileUrl?: string;
    updatedAt?: unknown;
    status?: KbStatus;
  },
>(a: T, b: T): T {
  const aActive = a.status === 'active' ? 1 : 0;
  const bActive = b.status === 'active' ? 1 : 0;
  if (aActive !== bActive) return aActive > bActive ? a : b;

  const aParts = Number(a.partCount) || 0;
  const bParts = Number(b.partCount) || 0;
  if (aParts !== bParts) return aParts > bParts ? a : b;

  const aFile = a.fileUrl ? 1 : 0;
  const bFile = b.fileUrl ? 1 : 0;
  if (aFile !== bFile) return aFile > bFile ? a : b;

  const aTime = getTimestampSeconds(a.updatedAt);
  const bTime = getTimestampSeconds(b.updatedAt);
  if (aTime !== bTime) return aTime > bTime ? a : b;

  return a.id >= b.id ? a : b;
}

/** Returns IDs of redundant duplicate documents so only the best copy is kept */
export function findDuplicateDocIds<
  T extends {
    id: string;
    category: KbCategory;
    docType: KbDocType;
    modelCode?: string;
    title?: string;
    partCount?: number;
    fileUrl?: string;
    updatedAt?: unknown;
    status?: KbStatus;
  },
>(docs: T[]): Set<string> {
  const bestByKey = new Map<string, T>();
  const duplicateIds = new Set<string>();
  for (const d of docs) {
    const key = getDocDedupKey(d);
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, d);
      continue;
    }
    const winner = pickPreferredDoc(existing, d);
    const loser = winner.id === existing.id ? d : existing;
    bestByKey.set(key, winner);
    duplicateIds.add(loser.id);
  }
  return duplicateIds;
}

/** Filters a list down to one best copy per unique document key */
export function deduplicateDocs<
  T extends {
    id: string;
    category: KbCategory;
    docType: KbDocType;
    modelCode?: string;
    title?: string;
    partCount?: number;
    fileUrl?: string;
    updatedAt?: unknown;
    status?: KbStatus;
  },
>(docs: T[]): T[] {
  const dupIds = findDuplicateDocIds(docs);
  return docs.filter((d) => !dupIds.has(d.id));
}

/** Maps any stored or legacy category string to the canonical EquipmentFamilyId */
export function toCanonicalFamily(value: unknown):
  | 'SCX'
  | 'CHX'
  | 'CHW'
  | 'UW'
  | 'UX'
  | 'Fan Coil Units'
  | 'Air Handling Units'
  | 'UCEH' {
  const s = String(value ?? '').trim();
  if (s === 'SCX') return 'SCX';
  if (s === 'CHX') return 'CHX';
  if (s === 'CHW' || s === 'Chiller') return 'CHW';
  if (s === 'UW') return 'UW';
  if (s === 'UX') return 'UX';
  if (s === 'Fan Coil Units' || s === 'Fan Coil') return 'Fan Coil Units';
  if (s === 'Air Handling Units' || s === 'AHU') return 'Air Handling Units';
  if (s === 'UCEH') return 'UCEH';
  const lower = s.toLowerCase();
  if (lower.includes('scx')) return 'SCX';
  if (lower.includes('chx')) return 'CHX';
  if (lower.includes('chw') || lower.includes('chill')) return 'CHW';
  if (lower.includes('uceh') || lower.includes('headway') || lower.includes('هيد واي')) return 'UCEH';
  if (lower.includes('fan') || lower.includes('fcu')) return 'Fan Coil Units';
  if (lower.includes('ahu') || lower.includes('air handl')) return 'Air Handling Units';
  if (lower === 'uw' || lower.startsWith('uw ') || lower.startsWith('uw-')) return 'UW';
  if (lower === 'ux' || lower.startsWith('ux ') || lower.startsWith('ux-')) return 'UX';
  return 'SCX';
}

export function normalizeCategory(value: unknown): KbCategory {
  if (typeof value === 'string' && VALID_CATEGORIES.has(value as KbCategory)) {
    return value as KbCategory;
  }
  return toCanonicalFamily(value);
}

export function normalizeDocType(value: unknown): KbDocType {
  if (typeof value === 'string' && VALID_DOC_TYPES.has(value as KbDocType)) {
    return value as KbDocType;
  }
  const lower = String(value ?? '').toLowerCase();
  if (lower.includes('wir') || lower.includes('diag')) return 'wiring_diagram';
  if (lower.includes('bom') || lower.includes('bill')) return 'bom';
  if (
    lower.includes('layout') ||
    lower.includes('footprint') ||
    lower.includes('dimension') ||
    lower.includes('لي أوت') ||
    lower.includes('لي اوت') ||
    lower.includes('ابعاد') ||
    lower.includes('أبعاد')
  ) {
    return 'layout';
  }
  if (lower.includes('manual') || lower.includes('guide')) return 'manual';
  if (lower.includes('data') || lower.includes('spec')) return 'datasheet';
  return 'note';
}

export function normalizeTags(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of arr) {
    const tag = sanitizeString(String(item ?? ''), LIMITS.tagMaxLen);
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      clean.push(tag);
    }
    if (clean.length >= LIMITS.tagsMaxCount) break;
  }
  return clean;
}

export function generateSafeId(prefix = 'doc'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const id = `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '');
  return id.slice(0, LIMITS.idMax);
}

export function sanitizeBomDraft(raw: Partial<ExtractedBomDraft>): ExtractedBomDraft | null {
  const partNumber = sanitizeString(raw.partNumber, LIMITS.partNumberMax);
  const description = sanitizeString(raw.description, LIMITS.descriptionMax);
  if (!partNumber || !description) return null;
  return {
    partNumber,
    description,
    specification: sanitizeString(raw.specification, LIMITS.specificationMax),
    manufacturer: sanitizeString(raw.manufacturer, LIMITS.manufacturerMax),
    qty: sanitizeString(raw.qty, LIMITS.qtyMax) || '1',
    unit: sanitizeString(raw.unit, LIMITS.unitMax) || 'PCS',
    referenceTag: sanitizeString(raw.referenceTag, LIMITS.referenceTagMax),
  };
}

export function sanitizeKbDocPayload(input: {
  title: string;
  category: KbCategory;
  docType: KbDocType;
  modelCode: string;
  variation?: string;
  summary: string;
  extractedText: string;
  sourceFileName: string;
  mimeType: string;
  fileUrl: string;
  tags: string[];
  partCount: number;
  status: KbStatus;
  createdBy: string;
}) {
  const title = sanitizeString(input.title, LIMITS.titleMax);
  if (title.length < LIMITS.titleMin) {
    throw new Error('Title must be at least 2 characters.');
  }
  const safeFileUrl = sanitizeString(input.fileUrl, LIMITS.fileUrlMax);
  const validFileUrl = safeFileUrl.startsWith('/api/files/') ? safeFileUrl : '';
  return {
    title,
    category: normalizeCategory(input.category),
    docType: normalizeDocType(input.docType),
    modelCode: sanitizeString(input.modelCode, LIMITS.modelCodeMax),
    variation: normalizeVariation(input.variation),
    summary: sanitizeString(input.summary, LIMITS.summaryMax),
    extractedText: sanitizeString(input.extractedText, LIMITS.extractedTextMax),
    sourceFileName: sanitizeString(input.sourceFileName, LIMITS.sourceFileNameMax),
    mimeType: sanitizeString(input.mimeType, LIMITS.mimeTypeMax),
    fileUrl: validFileUrl,
    tags: normalizeTags(input.tags),
    partCount: Math.max(0, Math.min(LIMITS.partCountMax, Math.floor(Number(input.partCount) || 0))),
    status: input.status === 'archived' ? ('archived' as KbStatus) : ('active' as KbStatus),
    createdBy: sanitizeString(input.createdBy, LIMITS.idMax),
  };
}

/** Parses pasted CSV or TSV text into structured BOM draft rows */
export function parseDelimitedBom(text: string): ExtractedBomDraft[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const delimiter = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';

  const splitRow = (line: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const rows = lines.map(splitRow);
  const firstLower = rows[0].map((c) => c.toLowerCase());
  const headerIdx = firstLower.some(
    (h) =>
      h.includes('part') ||
      h.includes('code') ||
      h.includes('desc') ||
      h.includes('qty') ||
      h.includes('item') ||
      h.includes('brand') ||
      h.includes('model'),
  )
    ? 0
    : -1;

  const findCol = (keywords: string[]): number => {
    if (headerIdx === -1) return -1;
    return firstLower.findIndex((h) => keywords.some((k) => h.includes(k)));
  };

  const colPart = findCol(['part', 'code', 'model', 'p/n', 'sku', 'رقم']);
  const colDesc = findCol(['desc', 'name', 'item', 'title', 'وصف']);
  const colSpec = findCol(['spec', 'rating', 'detail', 'note', 'مواصف']);
  const colMfg = findCol(['mfg', 'manuf', 'brand', 'maker', 'مارك', 'شرك']);
  const colQty = findCol(['qty', 'quant', 'count', 'كمي']);
  const colUnit = findCol(['unit', 'uom', 'وحد']);
  const colTag = findCol(['tag', 'ref', 'panel', 'sym', 'رمز']);

  const start = headerIdx === 0 ? 1 : 0;
  const out: ExtractedBomDraft[] = [];

  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    if (r.every((c) => !c)) continue;

    let draft: Partial<ExtractedBomDraft>;
    if (headerIdx === 0) {
      draft = {
        partNumber: (colPart >= 0 ? r[colPart] : r[0]) || '',
        description: (colDesc >= 0 ? r[colDesc] : r[1] || r[0]) || '',
        specification: colSpec >= 0 ? r[colSpec] : '',
        manufacturer: colMfg >= 0 ? r[colMfg] : '',
        qty: colQty >= 0 ? r[colQty] : '1',
        unit: colUnit >= 0 ? r[colUnit] : 'PCS',
        referenceTag: colTag >= 0 ? r[colTag] : '',
      };
    } else {
      draft = {
        partNumber: r[0] || '',
        description: r[1] || r[0] || '',
        specification: r[2] || '',
        manufacturer: r[3] || '',
        qty: r[4] || '1',
        unit: r[5] || 'PCS',
        referenceTag: r[6] || '',
      };
    }
    const clean = sanitizeBomDraft(draft);
    if (clean) out.push(clean);
  }

  return out;
}

export function exportBomToCsv(
  items: {
    partNumber: string;
    description: string;
    specification: string;
    manufacturer: string;
    qty: string;
    unit: string;
    referenceTag: string;
    category: string;
  }[],
): string {
  const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = [
    'Category',
    'Part Number',
    'Description',
    'Specification',
    'Manufacturer',
    'Qty',
    'Unit',
    'Reference Tag',
  ].join(',');
  const lines = items.map((item) =>
    [
      esc(item.category),
      esc(item.partNumber),
      esc(item.description),
      esc(item.specification),
      esc(item.manufacturer),
      esc(item.qty),
      esc(item.unit),
      esc(item.referenceTag),
    ].join(','),
  );
  return [header, ...lines].join('\n');
}
