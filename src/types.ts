export type KbCategory =
  | 'SCX'
  | 'CHX'
  | 'CHW'
  | 'UW'
  | 'UX'
  | 'Fan Coil Units'
  | 'Air Handling Units'
  | 'UCEH'
  | 'General'
  // Legacy compatibility for older docs
  | 'Chiller'
  | 'Fan Coil'
  | 'AHU'
  | 'BOM'
  | 'Wiring';

export type EquipmentFamilyId =
  | 'SCX'
  | 'CHX'
  | 'CHW'
  | 'UW'
  | 'UX'
  | 'Fan Coil Units'
  | 'Air Handling Units'
  | 'UCEH';

export interface EquipmentFamilyMeta {
  id: EquipmentFamilyId;
  labelEn: string;
  labelAr: string;
  subtitleEn: string;
  subtitleAr: string;
  shortCode: string;
  suggestedModels: string[];
}

export const EQUIPMENT_FAMILIES: EquipmentFamilyMeta[] = [
  {
    id: 'SCX',
    labelEn: 'SCX',
    labelAr: 'SCX',
    subtitleEn: 'Split Units (with AHU) · Controls & Wiring',
    subtitleAr: 'وحدات سبليت مع AHU (Split)',
    shortCode: 'SCX',
    suggestedModels: [
      '356',
      '506',
      '656',
      '906',
      '1006',
      '1206',
      '1406',
      '1806',
      '2006',
      '2406',
      '3006',
      '4006',
      '4806',
      '6006',
      '8006',
      '10006',
      '12006',
    ],
  },
  {
    id: 'CHX',
    labelEn: 'CHX',
    labelAr: 'CHX',
    subtitleEn: 'CHX Chiller Series',
    subtitleAr: 'سلسلة وحدات CHX',
    shortCode: 'CHX',
    suggestedModels: [
      '656',
      '1006',
      '1206',
      '1406',
      '1806',
      '2006',
      '2406',
      '3006',
      '4006',
      '4806',
      '6006',
      '8006',
      '10006',
      '12006',
    ],
  },
  {
    id: 'CHW',
    labelEn: 'CHW',
    labelAr: 'CHW',
    subtitleEn: 'Chilled Water Units',
    subtitleAr: 'وحدات المياه المثلجة CHW',
    shortCode: 'CHW',
    suggestedModels: [],
  },
  {
    id: 'UW',
    labelEn: 'UW',
    labelAr: 'UW',
    subtitleEn: 'UW Unit Series',
    subtitleAr: 'سلسلة وحدات UW',
    shortCode: 'UW',
    suggestedModels: [],
  },
  {
    id: 'UX',
    labelEn: 'UX',
    labelAr: 'UX',
    subtitleEn: 'Packaged Units · Shared SCX Wiring',
    subtitleAr: 'وحدات باكدج (Packaged) — نفس وايرنج SCX',
    shortCode: 'UX',
    suggestedModels: [
      '356',
      '506',
      '656',
      '906',
      '1006',
      '1206',
      '1406',
      '1806',
      '2006',
      '2406',
      '3006',
      '4006',
      '4806',
      '6006',
      '8006',
      '10006',
      '12006',
    ],
  },
  {
    id: 'Fan Coil Units',
    labelEn: 'Fan Coil Units',
    labelAr: 'Fan Coil Units',
    subtitleEn: 'FCU Terminal Units',
    subtitleAr: 'وحدات الفان كويل (FCU)',
    shortCode: 'FCU',
    suggestedModels: [],
  },
  {
    id: 'Air Handling Units',
    labelEn: 'Air Handling Units',
    labelAr: 'Air Handling Units',
    subtitleEn: 'Central AHU, DX, VRF/Chilled Water & Plug Fan',
    subtitleAr: 'وحدات مناولة الهواء (AHU) — DX / VRF & Chilled Water / Plug Fan',
    shortCode: 'AHU',
    suggestedModels: [
      'Plug Fan',
      'Air handling unit with DX unit',
      'Air handling unit for VRF and chilled water system',
    ],
  },
  {
    id: 'UCEH',
    labelEn: 'UCEH',
    labelAr: 'UCEH (الهيد واي)',
    subtitleEn: 'Headway / UCEH Series',
    subtitleAr: 'وحدات الهيد واي UCEH',
    shortCode: 'UCEH',
    suggestedModels: [],
  },
];

export const KB_CATEGORIES: EquipmentFamilyId[] = EQUIPMENT_FAMILIES.map((f) => f.id);

export type UploadCategoryId = EquipmentFamilyId | 'General';

export const UPLOAD_CATEGORIES: UploadCategoryId[] = [...KB_CATEGORIES, 'General'];

/** SCX models sharing identical wiring diagrams while keeping separate per-model BOMs and Layouts */
export const SCX_SHARED_WIRING_GROUPS: string[][] = [
  ['656', '906', '1006', '1206'],
  ['1406', '1806', '2006'],
  ['2406', '3006'],
  ['4006'],
  ['4806', '6006'],
  ['8006'],
  ['10006', '12006'],
];

export type KbDocType =
  | 'wiring_diagram'
  | 'bom'
  | 'layout'
  | 'manual'
  | 'datasheet'
  | 'note';

export type KbStatus = 'active' | 'archived';

export const KB_DOC_TYPES: { value: KbDocType; labelEn: string; labelAr: string }[] = [
  { value: 'bom', labelEn: 'Bill of Materials', labelAr: 'Bill of Materials (جدول الكميات)' },
  { value: 'wiring_diagram', labelEn: 'Wiring Diagram', labelAr: 'Wiring Diagram (مخطط التوصيل)' },
  { value: 'layout', labelEn: 'Machine Layout', labelAr: 'Layout (اللي أوت وأبعاد الوحدة)' },
  { value: 'manual', labelEn: 'Technical Manual', labelAr: 'كتيب فني (Manual)' },
  { value: 'datasheet', labelEn: 'Datasheet / Spec', labelAr: 'مواصفات فنية (Datasheet)' },
  { value: 'note', labelEn: 'Field Note / FAQ', labelAr: 'ملاحظة هندسية / أعطال' },
];

export interface VariationPreset {
  value: string;
  labelEn: string;
  labelAr: string;
}

export const VARIATION_PRESETS: VariationPreset[] = [
  {
    value: 'Condenser Only',
    labelEn: 'Condenser Only',
    labelAr: 'Condenser Only (كوندنسر فقط)',
  },
  {
    value: 'Condenser + Hot Gas',
    labelEn: 'Condenser + Hot Gas',
    labelAr: 'Condenser + Hot Gas (كوندنسر + هوت جاز)',
  },
  {
    value: 'Condenser + Hot Gas + Crankcase Heater',
    labelEn: 'Condenser + Hot Gas + Crankcase Heater',
    labelAr: 'Condenser + Hot Gas + Crankcase Heater (كوندنسر + هوت جاز + كرانك كيس هيتر)',
  },
];

export interface UploadPreset {
  family: UploadCategoryId;
  modelCode?: string;
  docType?: KbDocType;
  variation?: string;
}

export interface KbDoc {
  id: string;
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
  createdAt?: { seconds: number; nanoseconds: number } | Date | null;
  updatedAt?: { seconds: number; nanoseconds: number } | Date | null;
  createdBy: string;
}

export interface BomItem {
  id: string;
  docId: string;
  category: KbCategory;
  partNumber: string;
  description: string;
  specification: string;
  manufacturer: string;
  qty: string;
  unit: string;
  referenceTag: string;
  status: KbStatus;
  createdAt?: { seconds: number; nanoseconds: number } | Date | null;
  updatedAt?: { seconds: number; nanoseconds: number } | Date | null;
  createdBy: string;
}

export interface ExtractedBomDraft {
  partNumber: string;
  description: string;
  specification: string;
  manufacturer: string;
  qty: string;
  unit: string;
  referenceTag: string;
}

export interface ExtractionResult {
  title: string;
  category: UploadCategoryId;
  docType: KbDocType;
  modelCode: string;
  variation: string;
  summary: string;
  tags: string[];
  extractedText: string;
  bomItems: ExtractedBomDraft[];
  sourceFileName: string;
  mimeType: string;
  fileUrl: string;
}

export interface ChatSourceRef {
  id: string;
  title: string;
  category: KbCategory;
  modelCode: string;
  docType: KbDocType;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  sources?: ChatSourceRef[];
  error?: boolean;
}

export type AppView = 'equipment' | 'support' | 'admin';

export type ModelSubTab = 'bom' | 'wiring' | 'layout' | 'manuals' | 'ask';

export type UiLang = 'ar' | 'en';
