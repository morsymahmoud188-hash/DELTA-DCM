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
    subtitleEn: 'Controllers & Automation Series',
    subtitleAr: 'سلسلة وحدات SCX والتحكم',
    shortCode: 'SCX',
    suggestedModels: ['3006', '4006'],
  },
  {
    id: 'CHX',
    labelEn: 'CHX',
    labelAr: 'CHX',
    subtitleEn: 'CHX Chiller Series',
    subtitleAr: 'سلسلة وحدات CHX',
    shortCode: 'CHX',
    suggestedModels: [],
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
    subtitleEn: 'UX Unit Series',
    subtitleAr: 'سلسلة وحدات UX',
    shortCode: 'UX',
    suggestedModels: [],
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
    subtitleEn: 'Central AHU Systems',
    subtitleAr: 'وحدات مناولة الهواء (AHU)',
    shortCode: 'AHU',
    suggestedModels: [],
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

export type KbDocType =
  | 'wiring_diagram'
  | 'bom'
  | 'manual'
  | 'datasheet'
  | 'note';

export type KbStatus = 'active' | 'archived';

export const KB_DOC_TYPES: { value: KbDocType; labelEn: string; labelAr: string }[] = [
  { value: 'bom', labelEn: 'Bill of Materials', labelAr: 'Bill of Materials (جدول الكميات)' },
  { value: 'wiring_diagram', labelEn: 'Wiring Diagram', labelAr: 'Wiring Diagram (مخطط التوصيل)' },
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
    value: 'Condenser',
    labelEn: 'Condenser',
    labelAr: 'كوندنسر',
  },
  {
    value: 'Condenser + Hot Gas',
    labelEn: 'Condenser + Hot Gas',
    labelAr: 'كوندنسر + هوت جاز',
  },
  {
    value: 'Condenser + Crankcase Heater',
    labelEn: 'Condenser + Crankcase Heater',
    labelAr: 'كوندنسر + كرانك كيس هيتر',
  },
  {
    value: 'Condenser + Hot Gas + Crankcase Heater',
    labelEn: 'Condenser + Hot Gas + Crankcase Heater',
    labelAr: 'كوندنسر + هوت جاز + كرانك كيس هيتر',
  },
  {
    value: 'Condenser + Evaporator Fan',
    labelEn: 'Condenser + Evaporator Fan',
    labelAr: 'كوندنسر + مروحة المبخر',
  },
  {
    value: 'Condenser + Hot Gas + Evaporator Fan',
    labelEn: 'Condenser + Hot Gas + Evaporator Fan',
    labelAr: 'كوندنسر + هوت جاز + مروحة المبخر',
  },
  {
    value: 'Condenser + Crankcase Heater + Evaporator Fan',
    labelEn: 'Condenser + Crankcase Heater + Evaporator Fan',
    labelAr: 'كوندنسر + كرانك كيس هيتر + مروحة المبخر',
  },
  {
    value: 'Condenser + Hot Gas + Crankcase Heater + Evaporator Fan',
    labelEn: 'Condenser + Hot Gas + Crankcase Heater + Evaporator Fan',
    labelAr: 'كوندنسر + هوت جاز + كرانك كيس هيتر + مروحة المبخر',
  },
];

export interface UploadPreset {
  family: EquipmentFamilyId;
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
  category: EquipmentFamilyId;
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

export type ModelSubTab = 'bom' | 'wiring' | 'manuals' | 'ask';

export type UiLang = 'ar' | 'en';
