import rawIndex from '../data/scxWorkbookIndex.json';
import type { BomItem, EquipmentFamilyId, KbDoc } from '../types';

export interface WorkbookBomDraft {
  partNumber: string;
  description: string;
  qty: string;
  unit: string;
  manufacturer: string;
  referenceTag: string;
}

export interface WorkbookModelBom {
  sheetName: string;
  productPn: string;
  sheetDate: string;
  items: WorkbookBomDraft[];
}

export interface ModelElectricalSpec {
  modelCode: string;
  compressorCount?: string;
  compressorModel?: string;
  compressorFla?: string;
  compressorContactor?: string;
  compressorOverload?: string;
  condFanCount?: string;
  condFanDiameterMm?: string;
  condFanPowerW?: string;
  condFanFlaEach?: string;
  condFanFlaTotal?: string;
  condFanContactor?: string;
  condFanOverload?: string;
  compCableSizeMm2?: string;
  busbarSize?: string;
  busbarLengthCm?: string;
  totalCompFla?: string;
  totalCondFanFla?: string;
  totalFla?: string;
  mainBreakerCode?: string;
  mainBreakerRange?: string;
}

export interface GamakMotorRow {
  kw: string;
  hp: string;
  connection: string;
  fla: string;
  fla125: string;
  contactorA: string;
  overloadA: string;
  cableMm2: string;
  starContactorA: string;
}

export interface AxialFanRow {
  diameterMm: string;
  fla: string;
  contactorA: string;
  overloadA: string;
}

export interface HeaterRow {
  powerW: string;
  voltageV: string;
  resistanceOhm: string;
}

interface ScxWorkbookIndex {
  scxBoms: Record<string, WorkbookModelBom>;
  electricalByModel: Record<string, ModelElectricalSpec>;
  mccbNote: string;
  gamakMotors: GamakMotorRow[];
  axialFans: AxialFanRow[];
  heaters: HeaterRow[];
}

const INDEX = rawIndex as ScxWorkbookIndex;

export const GAMAK_MOTORS: GamakMotorRow[] = INDEX.gamakMotors || [];
export const AXIAL_FANS: AxialFanRow[] = INDEX.axialFans || [];
export const HEATERS: HeaterRow[] = INDEX.heaters || [];
export const MCCB_NOTE: string = INDEX.mccbNote || '';

export const STANDARD_MCCB_MODELS = new Set(['10006', '12006']);

export function isStandardMccbModel(modelCode: string): boolean {
  return STANDARD_MCCB_MODELS.has(modelCode.trim());
}

/** Matches main 3-pole MCCB/breaker line items while keeping 1P 10A control MCBs intact */
export function isMainMccbRow(partNumber: string, description: string): boolean {
  const text = `${partNumber} ${description}`;
  if (/1p\s*10a|cb1p|domae\s*12480/i.test(text)) return false;
  return /\bmccb\b|cb3p|3p\s*(?:1\d{2}|[2-9]\d{2}|1\d{3})a|lv5\d{5}|\bnsx\d{3}\b|modelcvs|main\s*(?:circuit\s*)?breaker/i.test(
    text,
  );
}

/** Returns the display label for the main breaker (MCCB) based on model standard */
export function getMainBreakerDisplay(
  modelCode: string,
  spec: ModelElectricalSpec | null,
  lang: 'ar' | 'en',
): string {
  if (isStandardMccbModel(modelCode) && spec?.mainBreakerCode) {
    return spec.mainBreakerCode;
  }
  return lang === 'ar' ? 'حسب الطلب' : 'On Request';
}

/** Returns the exact Electrical Sizing & Protection specs for SCX & CHX models */
export function getModelElectricalSpecs(
  family: EquipmentFamilyId,
  modelCode: string,
): ModelElectricalSpec | null {
  if (family !== 'SCX' && family !== 'CHX') return null;
  const clean = modelCode.trim();
  return INDEX.electricalByModel[clean] ?? null;
}

/** Formats electrical specs into concise Markdown so model-scoped AI answers precisely */
export function buildElectricalSummaryMarkdown(
  family: EquipmentFamilyId,
  spec: ModelElectricalSpec,
): string {
  const rows: string[] = [
    `### Electrical Sizing & Protection Data (${family} ${spec.modelCode})`,
    '| Parameter | Value |',
    '| --- | --- |',
  ];
  if (spec.compressorCount || spec.compressorModel) {
    rows.push(
      `| Compressors | ${spec.compressorCount || '—'} × ${spec.compressorModel || '—'} |`,
    );
  }
  if (spec.compressorFla) rows.push(`| Compressor FLA (A) | ${spec.compressorFla} |`);
  if (spec.compressorContactor) rows.push(`| Compressor Contactor CC (A) | ${spec.compressorContactor} |`);
  if (spec.compressorOverload) rows.push(`| Compressor Overload OLC (A) | ${spec.compressorOverload} |`);
  if (spec.compCableSizeMm2) rows.push(`| Compressor Cable Size (mm²) | ${spec.compCableSizeMm2} |`);
  if (spec.condFanCount || spec.condFanDiameterMm) {
    rows.push(
      `| Condenser Fans | ${spec.condFanCount || '—'} × ${spec.condFanDiameterMm || '—'}mm (${spec.condFanPowerW || '—'}W) |`,
    );
  }
  if (spec.condFanFlaEach) rows.push(`| Fan FLA Each / Total (A) | ${spec.condFanFlaEach} / ${spec.condFanFlaTotal || '—'} |`);
  if (spec.condFanContactor) rows.push(`| Fan Contactor CCF (A) | ${spec.condFanContactor} |`);
  if (spec.condFanOverload) rows.push(`| Fan Overload OLF (A) | ${spec.condFanOverload} |`);
  if (spec.busbarSize) {
    rows.push(`| Copper Busbar | ${spec.busbarSize} mm (Total Length: ${spec.busbarLengthCm || '—'} cm) |`);
  }
  if (spec.totalFla) rows.push(`| Total FLA (A) | ${spec.totalFla} (Comp: ${spec.totalCompFla || '—'} + Fans: ${spec.totalCondFanFla || '—'}) |`);
  if (isStandardMccbModel(spec.modelCode) && (spec.mainBreakerCode || spec.mainBreakerRange)) {
    rows.push(
      `| Main Breaker (MCCB) | ${spec.mainBreakerCode || '—'}${spec.mainBreakerRange && spec.mainBreakerRange !== spec.mainBreakerCode ? ` (${spec.mainBreakerRange}A)` : ''} |`,
    );
  } else {
    rows.push('| Main Breaker (MCCB) | On Request |');
  }
  return rows.join('\n');
}

/** Synthesizes structured BomItem[] from the bundled SCX Control BOM Excel workbook for a model */
export function getWorkbookBomItemsForModel(
  family: EquipmentFamilyId,
  modelCode: string,
): { meta: WorkbookModelBom | null; items: BomItem[] } {
  if (family !== 'SCX') return { meta: null, items: [] };
  const clean = modelCode.trim();
  const entry = INDEX.scxBoms[clean];
  if (!entry) return { meta: null, items: [] };
  const filteredRows = isStandardMccbModel(clean)
    ? entry.items
    : entry.items.filter((r) => !isMainMccbRow(r.partNumber, r.description));
  const items: BomItem[] = filteredRows.map((r, idx) => ({
    id: `wb_${clean}_${idx}`,
    docId: `wb_doc_scx_${clean}`,
    category: 'SCX',
    partNumber: r.partNumber,
    description: r.description,
    specification: `Sheet: ${entry.sheetName}`,
    manufacturer: r.manufacturer,
    qty: r.qty,
    unit: r.unit,
    referenceTag: r.referenceTag,
    status: 'active',
    createdBy: 'workbook',
  }));
  return { meta: entry, items };
}

/** Count of distributed workbook BOM items for a model (fast O(1) lookup for Level 2 cards) */
export function getWorkbookBomCount(family: EquipmentFamilyId, modelCode: string): number {
  if (family !== 'SCX') return 0;
  return INDEX.scxBoms[modelCode.trim()]?.items.length ?? 0;
}

/** Total distributed workbook BOM rows across a family (for Level 1 cards) */
export function getWorkbookTotalBomCountForFamily(family: EquipmentFamilyId): number {
  if (family !== 'SCX') return 0;
  return Object.values(INDEX.scxBoms).reduce((sum, entry) => sum + entry.items.length, 0);
}

/** Build a virtual KbDoc representing the SCX model's Excel BOM sheet (for variation grouping & AI context) */
export function getWorkbookVirtualBomDoc(
  family: EquipmentFamilyId,
  modelCode: string,
): KbDoc | null {
  if (family !== 'SCX') return null;
  const clean = modelCode.trim();
  const entry = INDEX.scxBoms[clean];
  if (!entry) return null;
  const rows = isStandardMccbModel(clean)
    ? entry.items
    : entry.items.filter((r) => !isMainMccbRow(r.partNumber, r.description));
  return {
    id: `wb_doc_scx_${clean}`,
    title: `SCX ${clean} — Control Bill of Materials (${entry.sheetName})`,
    category: 'SCX',
    docType: 'bom',
    modelCode: clean,
    variation: 'Condenser Only',
    summary: entry.productPn || `Control Bill of Materials (${rows.length} active line items).`,
    extractedText: rows
      .map((i) => `${i.referenceTag || '-'}: ${i.partNumber} | ${i.description} | Qty: ${i.qty} ${i.unit} | ${i.manufacturer || ''}`)
      .join('\n'),
    sourceFileName: 'Control Bill of Materials',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileUrl: '',
    tags: ['SCX', clean, 'BOM', 'Control'],
    partCount: rows.length,
    status: 'active',
    createdBy: 'workbook',
  };
}

/** Build a virtual KbDoc containing the model's Electrical Sizing & Protection data for AI chat */
export function getElectricalSpecVirtualDoc(
  family: EquipmentFamilyId,
  modelCode: string,
): KbDoc | null {
  const spec = getModelElectricalSpecs(family, modelCode);
  if (!spec) return null;
  return {
    id: `wb_elec_${family}_${modelCode.trim()}`,
    title: `${family} ${modelCode.trim()} — Electrical Data, Busbar & MCCB Sizing`,
    category: family,
    docType: 'datasheet',
    modelCode: modelCode.trim(),
    variation: '',
    summary: `Compressor: ${spec.compressorCount || '—'}× ${spec.compressorModel || '—'} · Breaker: ${getMainBreakerDisplay(modelCode, spec, 'en')} · Busbar: ${spec.busbarSize || '—'}`,
    extractedText: buildElectricalSummaryMarkdown(family, spec),
    sourceFileName: 'Technical Specification',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileUrl: '',
    tags: [family, modelCode.trim(), 'Electrical Data', 'MCCB', 'Busbar'],
    partCount: 0,
    status: 'active',
    createdBy: 'workbook',
  };
}

/** Build a hidden virtual KbDoc carrying Gamak Motors, Axial Fans, and Heaters strictly for AI Q&A */
export function getGeneralReferenceVirtualDoc(): KbDoc {
  const motorLines = GAMAK_MOTORS.map(
    (m) =>
      `| ${m.kw} kW | ${m.hp} HP | ${m.connection} | ${m.fla} A | ${m.fla125} A | ${m.contactorA} A | ${m.overloadA} A | ${m.cableMm2} mm² |`,
  ).join('\n');
  const fanLines = AXIAL_FANS.map(
    (f) => `| ${f.diameterMm} mm | ${f.fla} A | ${f.contactorA} A | ${f.overloadA} A |`,
  ).join('\n');
  const heaterLines = HEATERS.map(
    (h) => `| ${h.powerW} W | ${h.voltageV} V | ${h.resistanceOhm} Ω |`,
  ).join('\n');

  const extractedText = [
    '### Gamak Motors Electrical Sizing (AHU / SU)',
    '| kW | HP | Conn | FLA | x1.25 | Contactor | Overload | Cable |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    motorLines,
    '',
    '### Condenser Axial Fans Sizing',
    '| Diameter | FLA | Contactor | Overload |',
    '| --- | --- | --- | --- |',
    fanLines,
    '',
    '### Electric Heaters Reference',
    '| Power | Voltage | Resistance |',
    '| --- | --- | --- |',
    heaterLines,
    '',
    '### Unit Architecture & Shared Wiring (SCX vs UX)',
    '- **UX** = **Packaged Units** (`ماكينات باكدج`). Exact same 17 models as SCX: `356, 506, 656, 906, 1006, 1206, 1406, 1806, 2006, 2406, 3006, 4006, 4806, 6006, 8006, 10006, 12006`.',
    '- **SCX** (paired with **AHU / Air Handling Units**) = **Split Units** (`ماكينات سبليت`).',
    '- **Shared Wiring**: UX units use the **exact same wiring diagrams** as the corresponding SCX models (and follow the same SCX shared wiring groups: 656/906/1006/1206, 1406/1806/2006, 2406/3006, 4006, 4806/6006, 8006, 10006/12006).',
    '- **Separate BOM**: UX Bill of Materials (BOM) is separate from SCX and will be uploaded separately — do NOT copy SCX BOM items onto UX.',
  ].join('\n');

  return {
    id: 'wb_ref_general_electrical',
    title: 'General Electrical Reference (Motors, Axial Fans & Heaters)',
    category: 'General',
    docType: 'datasheet',
    modelCode: '',
    variation: '',
    summary: 'Internal electrical sizing data for Gamak motors, axial fans, and electric heaters.',
    extractedText,
    sourceFileName: 'Technical Reference',
    mimeType: 'text/plain',
    fileUrl: '',
    tags: ['Gamak', 'Motors', 'AHU', 'SU', 'Axial Fans', 'Heaters'],
    partCount: 0,
    status: 'active',
    createdBy: 'workbook',
  };
}

/** Compact electrical spec docs for all SCX/CHX models so SupportChatView AI answers accurately */
export function getAllElectricalSpecVirtualDocs(): KbDoc[] {
  const out: KbDoc[] = [];
  for (const modelCode of Object.keys(INDEX.electricalByModel)) {
    const scxDoc = getElectricalSpecVirtualDoc('SCX', modelCode);
    if (scxDoc) out.push(scxDoc);
    const chxDoc = getElectricalSpecVirtualDoc('CHX', modelCode);
    if (chxDoc) out.push(chxDoc);
  }
  return out;
}

/** All SCX workbook BOM virtual docs (filtered by MCCB rule) for main SupportChatView grounding */
export function getAllWorkbookBomVirtualDocs(): KbDoc[] {
  return Object.keys(INDEX.scxBoms)
    .map((modelCode) => getWorkbookVirtualBomDoc('SCX', modelCode))
    .filter((d): d is KbDoc => Boolean(d));
}

export const AHU_COPRA_MODEL = 'COPRA Plug Fan';
export const AHU_DX_VARIATION = 'Air handling unit with DX unit';
export const AHU_CHILLED_VRF_VARIATION = 'Air handling unit for VRF and chilled water system';

/** Built-in COPRA Plug Fan AHU wiring diagrams backed by the uploaded PDF files in /public/assets/aistudio/ */
export function getBuiltInAhuWiringDocs(): KbDoc[] {
  return [
    {
      id: 'wb_ahu_copra_dx_wiring',
      title: 'Direct Expansion (DX) Unit — Power Supply & Run Signals (COPRA)',
      category: 'Air Handling Units',
      docType: 'wiring_diagram',
      modelCode: AHU_COPRA_MODEL,
      variation: AHU_DX_VARIATION,
      summary: 'COPRA DX Model wiring: 380V 3-phase power (L3, L2, L1, PE) and Modbus run signals (Terminal 1: A, Terminal 2: B).',
      extractedText: [
        '### Direct Expansion (DX) Unit — Power & Control Terminals (COPRA_DX-Model_v2)',
        '**Category**: Air Handling Units → **COPRA Plug Fan** → **Air handling unit with DX unit**',
        '',
        '#### Power Supply (380 V)',
        '| Order (Left to Right) | Terminal | Description |',
        '| --- | --- | --- |',
        '| 1 | **L3** | Phase L3 (380 V) |',
        '| 2 | **L2** | Phase L2 (380 V) |',
        '| 3 | **L1** | Phase L1 (380 V) |',
        '| 4 | **PE** | Protective Earth (Ground) |',
        '',
        '#### Run Signals (Modbus)',
        '| Terminal Number | Label | Signal Type |',
        '| --- | --- | --- |',
        '| **1** | **A** | Modbus A (RS-485) |',
        '| **2** | **B** | Modbus B (RS-485) |',
        '',
        '> Note: Direct Expansion (DX) Unit uses **Modbus** run signals only (terminals **1 = A**, **2 = B**). There are NO 0-10V analog signal terminals on this DX model.',
      ].join('\n'),
      sourceFileName: 'COPRA_DX-Model_v2.pdf',
      mimeType: 'application/pdf',
      fileUrl: '/assets/aistudio/COPRA_DX-Model_v2_3391aadd.pdf',
      tags: ['AHU', 'Air Handling Units', 'COPRA Plug Fan', 'DX', 'Direct Expansion', 'COPRA', '380V', 'Modbus', 'L1', 'L2', 'L3', 'PE', 'Wiring'],
      partCount: 0,
      status: 'active',
      createdBy: 'workbook',
    },
    {
      id: 'wb_ahu_copra_chilled_vrf_wiring',
      title: 'CHILLED WATER UNIT - VRV / VRF — Power Supply & Run Signals (COPRA)',
      category: 'Air Handling Units',
      docType: 'wiring_diagram',
      modelCode: AHU_COPRA_MODEL,
      variation: AHU_CHILLED_VRF_VARIATION,
      summary: 'COPRA Chilled Water / VRF (VRV) wiring: 380V 3-phase power (L3, L2, L1, PE), Analog Signal (1: GND, 2: 0-10V), and Modbus (3: A, 4: B).',
      extractedText: [
        '### CHILLED WATER UNIT - VRV / VRF — Power & Control Terminals (COPRA_Chilled-Model_v2)',
        '**Category**: Air Handling Units → **COPRA Plug Fan** → **Air handling unit for VRF and chilled water system**',
        '',
        '#### Power Supply (380 V)',
        '| Order (Left to Right) | Terminal | Description |',
        '| --- | --- | --- |',
        '| 1 | **L3** | Phase L3 (380 V) |',
        '| 2 | **L2** | Phase L2 (380 V) |',
        '| 3 | **L1** | Phase L1 (380 V) |',
        '| 4 | **PE** | Protective Earth (Ground) |',
        '',
        '#### Run Signals (Analog + Modbus)',
        '| Terminal Number | Label | Group / Signal Type |',
        '| --- | --- | --- |',
        '| **1** | **GND** | Analog Signal (Ground / Common) |',
        '| **2** | **0-10V** | Analog Signal (0–10 V Control Input) |',
        '| **3** | **A** | Modbus A (RS-485) |',
        '| **4** | **B** | Modbus B (RS-485) |',
        '',
        '> Note: Chilled Water / VRF (VRV) model has **4 run signal terminals**: Analog (`1: GND`, `2: 0-10V`) and Modbus (`3: A`, `4: B`).',
      ].join('\n'),
      sourceFileName: 'COPRA_Chilled-Model_v2.pdf',
      mimeType: 'application/pdf',
      fileUrl: '/assets/aistudio/COPRA_Chilled-Model_v2_ecee6958.pdf',
      tags: ['AHU', 'Air Handling Units', 'COPRA Plug Fan', 'VRF', 'VRV', 'Chilled Water', 'COPRA', '380V', '0-10V', 'GND', 'Analog', 'Modbus', 'L1', 'L2', 'L3', 'PE', 'Wiring'],
      partCount: 0,
      status: 'active',
      createdBy: 'workbook',
    },
  ];
}
