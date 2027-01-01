import React, { useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  LayoutGrid,
  MessageSquare,
  Search,
  Square,
  TableProperties,
  Upload,
} from 'lucide-react';
import { SpotlightCard } from './SpotlightCard';
import { VoiceMicButton } from './VoiceMicButton';
import {
  EQUIPMENT_FAMILIES,
  SCX_SHARED_WIRING_GROUPS,
  VARIATION_PRESETS,
  type BomItem,
  type ChatMessage,
  type ChatSourceRef,
  type EquipmentFamilyId,
  type KbDoc,
  type KbDocType,
  type ModelSubTab,
  type UploadPreset,
  type UiLang,
} from '../types';
import { ASSETS, formatDocType, formatVariation, getCopy } from '../lib/i18n';
import {
  deduplicateDocs,
  exportBomToCsv,
  inferCanonicalVariation,
  toCanonicalFamily,
} from '../lib/validation';
import {
  AXIAL_FANS,
  GAMAK_MOTORS,
  HEATERS,
  getBuiltInAhuWiringDocs,
  getElectricalSpecVirtualDoc,
  getGeneralReferenceVirtualDoc,
  getMainBreakerDisplay,
  getModelElectricalSpecs,
  getWorkbookBomCount,
  getWorkbookBomItemsForModel,
  getWorkbookTotalBomCountForFamily,
  getWorkbookVirtualBomDoc,
  isStandardMccbModel,
} from '../lib/excelCatalog';

const FAMILY_MEDIA: Record<
  EquipmentFamilyId,
  { img: string; surfaceClass: string; glow: string }
> = {
  SCX: { img: ASSETS.famScx, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(52, 211, 153, 0.24)' },
  CHX: { img: ASSETS.famChx, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(59, 130, 246, 0.24)' },
  CHW: { img: ASSETS.famChw, surfaceClass: 'dcm-blueprint-teal', glow: 'rgba(16, 185, 129, 0.22)' },
  UW: { img: ASSETS.famUw, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(56, 189, 248, 0.22)' },
  UX: { img: ASSETS.famUx, surfaceClass: 'dcm-blueprint-emerald', glow: 'rgba(52, 211, 153, 0.22)' },
  'Fan Coil Units': { img: ASSETS.famFcu, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(96, 165, 250, 0.22)' },
  'Air Handling Units': { img: ASSETS.famAhu, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(52, 211, 153, 0.22)' },
  UCEH: { img: ASSETS.famUceh, surfaceClass: 'dcm-blueprint-surface', glow: 'rgba(59, 130, 246, 0.22)' },
};

interface EquipmentBrowserViewProps {
  lang: UiLang;
  docs: KbDoc[];
  bomItems: BomItem[];
  loadingDb: boolean;
  isAdmin: boolean;
  onSelectDoc: (doc: KbDoc) => void;
  onUploadInto: (preset: UploadPreset) => void;
}

export const EquipmentBrowserView: React.FC<EquipmentBrowserViewProps> = ({
  lang,
  docs,
  bomItems,
  loadingDb,
  isAdmin,
  onSelectDoc,
  onUploadInto,
}) => {
  const t = getCopy(lang);
  const isRtl = lang === 'ar';
  const Chevron = isRtl ? ChevronLeft : ChevronRight;
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  const [selectedFamily, setSelectedFamily] = useState<EquipmentFamilyId | null>(null);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<ModelSubTab>('bom');
  const [selectedVariation, setSelectedVariation] = useState<string>('__all__');
  const [searchTerm, setSearchTerm] = useState('');
  const [heroQuery, setHeroQuery] = useState('');
  const [bomSearch, setBomSearch] = useState('');
  const [generalRefTab, setGeneralRefTab] = useState<'motors' | 'fans' | 'heaters'>('motors');

  // Scoped AI chat state (inside a specific Family -> Model)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [voiceLang, setVoiceLang] = useState<UiLang>(lang);
  const [voiceError, setVoiceError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const familyMeta = useMemo(
    () => EQUIPMENT_FAMILIES.find((f) => f.id === selectedFamily) ?? null,
    [selectedFamily],
  );

  // Group documents & BOM items by canonical equipment family
  const statsByFamily = useMemo(() => {
    const map = new Map<
      EquipmentFamilyId,
      { docs: KbDoc[]; models: Set<string>; bomCount: number }
    >();
    EQUIPMENT_FAMILIES.forEach((f) => {
      map.set(f.id, {
        docs: [],
        models: new Set<string>(f.suggestedModels),
        bomCount: 0,
      });
    });

    const cleanDocs = deduplicateDocs([...docs, ...getBuiltInAhuWiringDocs()]);
    cleanDocs.forEach((d) => {
      if (d.category === 'General') return;
      const fam = toCanonicalFamily(d.category);
      const entry = map.get(fam);
      if (!entry) return;
      entry.docs.push(d);
      const m = d.modelCode.trim();
      if (!m) return;
      // Do not spawn combined SCX/UX range cards (like 656~1206 or 2406&3006); keep individual models instead
      const isCombinedScx = (fam === 'SCX' || fam === 'UX') && /[~\-&,/]/.test(m);
      if (!isCombinedScx) {
        entry.models.add(m);
      }
    });

    // Share live SCX wiring diagrams with UX (identical wiring, zero Firestore duplication, strictly separate BOMs)
    const scxEntry = map.get('SCX');
    const uxEntry = map.get('UX');
    if (scxEntry && uxEntry) {
      const existingUxDocIds = new Set(uxEntry.docs.map((d) => d.id));
      scxEntry.docs.forEach((d) => {
        if (d.docType === 'wiring_diagram' && !existingUxDocIds.has(d.id)) {
          uxEntry.docs.push(d);
          existingUxDocIds.add(d.id);
        }
      });
    }

    const docToFam = new Map<string, EquipmentFamilyId>();
    docs.forEach((d) => {
      if (d.category === 'General') return;
      docToFam.set(d.id, toCanonicalFamily(d.category));
    });

    bomItems.forEach((b) => {
      if (b.category === 'General') return;
      const fam = docToFam.get(b.docId) ?? toCanonicalFamily(b.category);
      const entry = map.get(fam);
      if (entry) entry.bomCount += 1;
    });

    // Include distributed SCX Control BOM workbook items in Level 1 family totals
    EQUIPMENT_FAMILIES.forEach((f) => {
      const entry = map.get(f.id);
      if (entry) {
        entry.bomCount += getWorkbookTotalBomCountForFamily(f.id);
      }
    });

    return map;
  }, [docs, bomItems]);

  const activeDocIdSet = useMemo(() => {
    const s = new Set<string>();
    statsByFamily.forEach((entry) => entry.docs.forEach((d) => s.add(d.id)));
    return s;
  }, [statsByFamily]);

  const uniqueDocsCount = useMemo(
    () => deduplicateDocs([...docs, ...getBuiltInAhuWiringDocs()]).length,
    [docs],
  );
  const totalModelsCount = useMemo(() => {
    let total = 0;
    statsByFamily.forEach((entry) => {
      total += entry.models.size;
    });
    return total;
  }, [statsByFamily]);
  const uniqueBomCount = useMemo(
    () =>
      bomItems.filter((b) => activeDocIdSet.has(b.docId) || b.category === 'General').length +
      getWorkbookTotalBomCountForFamily('SCX'),
    [bomItems, activeDocIdSet],
  );

  const generalDocs = useMemo(
    () => deduplicateDocs(docs.filter((d) => d.category === 'General')),
    [docs],
  );

  /** Finds the shared wiring sibling group for an individual SCX model code */
  const getScxSiblingGroup = (modelCode: string): string[] => {
    const clean = modelCode.trim();
    return SCX_SHARED_WIRING_GROUPS.find((grp) => grp.includes(clean)) ?? [clean];
  };

  /** True if a document belongs to a model (strict for BOM/Layout/Manuals; shared across SCX group for wiring_diagram) */
  const docMatchesModel = (
    fam: EquipmentFamilyId,
    targetModel: string,
    doc: KbDoc,
    purpose: 'exact' | 'wiring' | 'any',
  ): boolean => {
    const docModel = doc.modelCode.trim().toLowerCase();
    const tModel = targetModel.trim().toLowerCase();
    if (!tModel) return false;
    if (docModel === tModel) return true;

    const allowShared =
      (fam === 'SCX' || fam === 'UX') &&
      doc.docType === 'wiring_diagram' &&
      (purpose === 'wiring' || purpose === 'any');
    if (!allowShared) return false;

    const siblings = getScxSiblingGroup(targetModel);
    if (siblings.length <= 1) return false;

    // Match explicit combined modelCodes (e.g. "656~1206", "1406-1806-2006", "2406&3006", "4806 & 6006")
    const haystack = `${doc.modelCode} ${doc.title}`.toLowerCase();
    return siblings.some((sib) => new RegExp(`\\b${sib}\\b`).test(haystack));
  };

  /** True if a doc is a BOM/Layout/Manual directly assigned to an exact individual model within its own family */
  const isModelOwnedDoc = (fam: EquipmentFamilyId, targetModel: string, doc: KbDoc): boolean => {
    if (doc.category === 'General' || toCanonicalFamily(doc.category) !== fam) return false;
    return docMatchesModel(fam, targetModel, doc, 'exact');
  };

  // Models inside currently selected family
  const modelsInFamily = useMemo(() => {
    if (!selectedFamily || !familyMeta) return [];
    const entry = statsByFamily.get(selectedFamily);
    if (!entry) return [];

    const q = searchTerm.trim().toLowerCase();
    const modelNames = Array.from(entry.models).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    );

    // Check if there are docs with no modelCode inside this family
    const uncategorizedDocs = entry.docs.filter((d) => !d.modelCode.trim());

    const list = modelNames.map((modelCode) => {
      const exactDocs = entry.docs.filter((d) => isModelOwnedDoc(selectedFamily, modelCode, d));
      const wiringMatches = entry.docs.filter(
        (d) => d.docType === 'wiring_diagram' && docMatchesModel(selectedFamily, modelCode, d, 'wiring'),
      );
      const exactDocIds = new Set(exactDocs.map((d) => d.id));
      const wbBomCount = getWorkbookBomCount(selectedFamily, modelCode);
      const mBomCount = bomItems.filter((b) => exactDocIds.has(b.docId)).length + wbBomCount;
      const wiringCount = wiringMatches.length;
      const layoutCount = exactDocs.filter((d) => d.docType === 'layout').length;
      const manualsCount =
        exactDocs.filter(
          (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
        ).length + (getModelElectricalSpecs(selectedFamily, modelCode) ? 1 : 0);
      const bomDocsCount =
        exactDocs.filter((d) => d.docType === 'bom').length + (wbBomCount > 0 ? 1 : 0);
      const siblings =
        selectedFamily === 'SCX' || selectedFamily === 'UX'
          ? getScxSiblingGroup(modelCode)
          : [];
      const sibSuffix =
        siblings.length > 1 ? siblings.filter((s) => s !== modelCode).join(', ') : '';
      const sharedWithLabel =
        selectedFamily === 'UX'
          ? sibSuffix
            ? `SCX (${modelCode}, ${sibSuffix})`
            : `SCX ${modelCode}`
          : sibSuffix;

      return {
        modelCode,
        isGeneral: false,
        docsCount: new Set([...exactDocs.map((d) => d.id), ...wiringMatches.map((d) => d.id)]).size,
        bomCount: mBomCount,
        bomDocsCount,
        wiringCount,
        layoutCount,
        manualsCount,
        sharedWithLabel,
      };
    });

    if (uncategorizedDocs.length > 0) {
      const docIds = new Set(uncategorizedDocs.map((d) => d.id));
      list.push({
        modelCode: lang === 'ar' ? 'عام (بدون موديل محدد)' : 'General',
        isGeneral: true,
        docsCount: uncategorizedDocs.length,
        bomCount: bomItems.filter((b) => docIds.has(b.docId)).length,
        bomDocsCount: uncategorizedDocs.filter((d) => d.docType === 'bom').length,
        wiringCount: uncategorizedDocs.filter((d) => d.docType === 'wiring_diagram').length,
        layoutCount: uncategorizedDocs.filter((d) => d.docType === 'layout').length,
        manualsCount: uncategorizedDocs.filter(
          (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
        ).length,
        sharedWithLabel: '',
      });
    }

    if (!q) return list;
    return list.filter((m) => m.modelCode.toLowerCase().includes(q));
  }, [selectedFamily, familyMeta, statsByFamily, bomItems, searchTerm, lang]);

  // Scoped docs & BOM items inside Level 3 (selectedFamily -> selectedModel)
  const modelExactDocs = useMemo(() => {
    if (!selectedFamily || !selectedModel) return [];
    const entry = statsByFamily.get(selectedFamily);
    if (!entry) return [];
    const isGeneralLabel =
      selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)';
    if (isGeneralLabel) {
      return entry.docs.filter((d) => !d.modelCode.trim());
    }
    return entry.docs.filter((d) => isModelOwnedDoc(selectedFamily, selectedModel, d));
  }, [selectedFamily, selectedModel, statsByFamily]);

  const modelDocs = useMemo(() => {
    if (!selectedFamily || !selectedModel) return [];
    const entry = statsByFamily.get(selectedFamily);
    if (!entry) return [];
    const isGeneralLabel =
      selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)';
    if (isGeneralLabel) {
      return entry.docs.filter((d) => !d.modelCode.trim());
    }
    return entry.docs.filter((d) => docMatchesModel(selectedFamily, selectedModel, d, 'any'));
  }, [selectedFamily, selectedModel, statsByFamily]);

  // Distributed workbook BOM & electrical sizing specs for the active model
  const activeElectricalSpec = useMemo(() => {
    if (!selectedFamily || !selectedModel) return null;
    if (selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)') return null;
    return getModelElectricalSpecs(selectedFamily, selectedModel);
  }, [selectedFamily, selectedModel]);

  const workbookBomBundle = useMemo(() => {
    if (!selectedFamily || !selectedModel) return { meta: null, items: [] as BomItem[] };
    if (selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)') {
      return { meta: null, items: [] as BomItem[] };
    }
    return getWorkbookBomItemsForModel(selectedFamily, selectedModel);
  }, [selectedFamily, selectedModel]);

  const workbookVirtualBomDoc = useMemo(() => {
    if (!selectedFamily || !selectedModel) return null;
    if (selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)') return null;
    return getWorkbookVirtualBomDoc(selectedFamily, selectedModel);
  }, [selectedFamily, selectedModel]);

  const electricalVirtualDoc = useMemo(() => {
    if (!selectedFamily || !selectedModel) return null;
    if (selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)') return null;
    return getElectricalSpecVirtualDoc(selectedFamily, selectedModel);
  }, [selectedFamily, selectedModel]);

  // Strict per-model BOM doc IDs (never share BOM across SCX sibling models!)
  const modelBomDocIds = useMemo(() => {
    const ids = new Set(modelExactDocs.map((d) => d.id));
    if (workbookVirtualBomDoc) ids.add(workbookVirtualBomDoc.id);
    return ids;
  }, [modelExactDocs, workbookVirtualBomDoc]);

  const docById = useMemo(() => {
    const map = new Map<string, KbDoc>();
    modelDocs.forEach((d) => map.set(d.id, d));
    if (workbookVirtualBomDoc) map.set(workbookVirtualBomDoc.id, workbookVirtualBomDoc);
    return map;
  }, [modelDocs, workbookVirtualBomDoc]);

  const toCanonicalVariationKey = (
    raw: string | undefined,
    docType?: KbDocType,
    title?: string,
  ): string => inferCanonicalVariation(raw, docType, title);

  const modelBomItems = useMemo(() => {
    const q = bomSearch.trim().toLowerCase();
    const combined = [
      ...bomItems.filter((b) => modelBomDocIds.has(b.docId)),
      ...workbookBomBundle.items,
    ];
    if (!q) return combined;
    return combined.filter((b) =>
      `${b.partNumber} ${b.description} ${b.specification} ${b.manufacturer} ${b.referenceTag}`
        .toLowerCase()
        .includes(q),
    );
  }, [bomItems, modelBomDocIds, workbookBomBundle.items, bomSearch]);

  const wiringDocs = useMemo(
    () => deduplicateDocs(modelDocs.filter((d) => d.docType === 'wiring_diagram')),
    [modelDocs],
  );
  const layoutDocs = useMemo(
    () => modelExactDocs.filter((d) => d.docType === 'layout'),
    [modelExactDocs],
  );
  const manualDocs = useMemo(
    () =>
      modelExactDocs.filter(
        (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
      ),
    [modelExactDocs],
  );

  // Ordered list of variation keys: always the 3 core variations (except AHU unless used) + any custom/unassigned found in docs
  const allVariationKeys = useMemo(() => {
    const core = selectedFamily === 'Air Handling Units' ? [] : VARIATION_PRESETS.map((p) => p.value);
    const extras = new Set<string>();
    let hasUnassigned = false;
    modelDocs.forEach((d) => {
      if (d.docType !== 'bom' && d.docType !== 'wiring_diagram') return;
      if (d.docType === 'bom' && !modelBomDocIds.has(d.id)) return;
      const k = toCanonicalVariationKey(d.variation, d.docType, d.title);
      if (!k) {
        hasUnassigned = true;
      } else if (!core.includes(k)) {
        extras.add(k);
      }
    });
    const list = [...core, ...Array.from(extras).sort((a, b) => a.localeCompare(b))];
    if (hasUnassigned) list.push('');
    return list;
  }, [modelDocs, modelBomDocIds, selectedFamily]);

  // Separate BOM items strictly per variation
  const bomGroups = useMemo(() => {
    const map = new Map<string, { items: BomItem[]; docs: KbDoc[] }>();
    allVariationKeys.forEach((k) => map.set(k, { items: [], docs: [] }));

    modelExactDocs
      .filter((d) => d.docType === 'bom')
      .forEach((d) => {
        const k = toCanonicalVariationKey(d.variation, d.docType, d.title);
        const entry = map.get(k) ?? { items: [], docs: [] };
        entry.docs.push(d);
        map.set(k, entry);
      });

    modelBomItems.forEach((item) => {
      const parentDoc = docById.get(item.docId);
      const k = toCanonicalVariationKey(
        parentDoc?.variation,
        parentDoc?.docType,
        parentDoc?.title,
      );
      const entry = map.get(k) ?? { items: [], docs: [] };
      entry.items.push(item);
      map.set(k, entry);
    });

    return allVariationKeys.map((key) => ({
      key,
      items: map.get(key)?.items ?? [],
      docs: map.get(key)?.docs ?? [],
    }));
  }, [allVariationKeys, modelExactDocs, modelBomItems, docById]);

  const visibleBomGroups = useMemo(() => {
    if (selectedVariation === '__all__') {
      const populated = bomGroups.filter((g) => g.items.length > 0 || g.docs.length > 0);
      return populated.length > 0 ? bomGroups : [];
    }
    return bomGroups.filter((g) => g.key === selectedVariation);
  }, [bomGroups, selectedVariation]);

  // Group wiring diagrams strictly per variation
  const wiringGroups = useMemo(() => {
    const map = new Map<string, KbDoc[]>();
    allVariationKeys.forEach((k) => map.set(k, []));
    wiringDocs.forEach((doc) => {
      const key = toCanonicalVariationKey(doc.variation, doc.docType, doc.title);
      const existing = map.get(key) ?? [];
      existing.push(doc);
      map.set(key, existing);
    });
    return allVariationKeys
      .map((key) => ({ key, items: map.get(key) ?? [] }))
      .filter((g) => g.items.length > 0 || selectedVariation === g.key);
  }, [allVariationKeys, wiringDocs, selectedVariation]);

  const visibleWiringGroups = useMemo(() => {
    if (selectedVariation === '__all__') {
      if (selectedFamily === 'Air Handling Units') {
        const populated = wiringGroups.filter((g) => g.items.length > 0);
        if (populated.length > 0) return populated;
      }
      return wiringGroups;
    }
    return wiringGroups.filter((g) => g.key === selectedVariation);
  }, [wiringGroups, selectedVariation, selectedFamily]);

  const openFamily = (fam: EquipmentFamilyId) => {
    setSelectedFamily(fam);
    setSelectedModel(null);
    setSelectedVariation('__all__');
    setSearchTerm('');
    setChatMessages([]);
  };

  const openModel = (modelCode: string) => {
    setSelectedModel(modelCode);
    setSubTab(isAdmin ? 'bom' : 'wiring');
    setSelectedVariation('__all__');
    setBomSearch('');
    setChatMessages([]);
  };

  // Live instant model finder results for the flagship Hero bar
  const heroMatches = useMemo(() => {
    const q = heroQuery.trim().toLowerCase();
    if (!q) return [];
    const results: { family: EquipmentFamilyId; familyLabel: string; modelCode: string }[] = [];
    EQUIPMENT_FAMILIES.forEach((f) => {
      const entry = statsByFamily.get(f.id);
      if (!entry) return;
      entry.models.forEach((m) => {
        if (
          m.toLowerCase().includes(q) ||
          f.shortCode.toLowerCase().includes(q) ||
          f.labelEn.toLowerCase().includes(q)
        ) {
          results.push({
            family: f.id,
            familyLabel: lang === 'ar' ? f.labelAr : f.labelEn,
            modelCode: m,
          });
        }
      });
    });
    return results.slice(0, 8);
  }, [heroQuery, statsByFamily, lang]);

  const handleExportBomGroup = (items: BomItem[], suffix: string) => {
    const csv = exportBomToCsv(items);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const cleanSuffix = suffix ? `-${suffix}` : '';
    a.download = `delta-dcm-${selectedFamily}-${selectedModel}${cleanSuffix}-bom.csv`
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-');
    a.click();
    URL.revokeObjectURL(url);
  };

  const sendScopedQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || !selectedFamily || !selectedModel || isStreaming) return;

    const userMsg: ChatMessage = {
      id: `mu_${Date.now()}`,
      role: 'user',
      content: question,
      timestamp: new Date().toISOString(),
    };
    const assistantId = `ma_${Date.now() + 1}`;
    setChatMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: 'assistant', content: '', timestamp: new Date().toISOString() },
    ]);
    setChatInput('');
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/support-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          question,
          history: chatMessages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          categoryFilter: selectedFamily,
          // docs & bomItems are already strictly scoped to this model (plus shared SCX wiring diagrams)
          modelFilter: '',
          docs: [
            ...modelDocs,
            ...(workbookVirtualBomDoc ? [workbookVirtualBomDoc] : []),
            ...(electricalVirtualDoc ? [electricalVirtualDoc] : []),
            getGeneralReferenceVirtualDoc(),
          ].map((d) => ({
            id: d.id,
            title: d.title,
            category: d.category,
            docType: d.docType,
            modelCode: d.modelCode,
            variation: d.variation || '',
            summary: d.summary,
            sourceFileName: d.createdBy === 'workbook' ? 'Technical Specification' : d.sourceFileName,
            tags: d.tags,
            extractedText: d.extractedText,
          })),
          bomItems: modelBomItems.map((b) => ({
            docId: b.docId,
            category: b.category,
            partNumber: b.partNumber,
            description: b.description,
            specification: b.specification,
            manufacturer: b.manufacturer,
            qty: b.qty,
            unit: b.unit,
            referenceTag: b.referenceTag,
          })),
        }),
      });

      if (!res.ok) {
        let errMessage = 'Unable to reach AI technical support service.';
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          try {
            const errJson = await res.json();
            if (errJson?.error) errMessage = errJson.error;
          } catch {
            // ignore
          }
        }
        throw new Error(errMessage);
      }
      const resCt = res.headers.get('content-type') || '';
      if (resCt.includes('text/html')) {
        throw new Error(
          lang === 'ar'
            ? 'السيرفر أرجع صفحة HTML بدلاً من رد الذكاء الاصطناعي. تأكد من تشغيل الخادم ومتغير GEMINI_API_KEY.'
            : 'Server returned HTML instead of an AI response stream. Verify the server and GEMINI_API_KEY.',
        );
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('Streaming unavailable.');

      const decoder = new TextDecoder();
      let buffer = '';
      let acc = '';
      let sources: ChatSourceRef[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';
        for (const evt of events) {
          const line = evt.trim();
          if (!line.startsWith('data:')) continue;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr) continue;
          try {
            const payload = JSON.parse(payloadStr);
            if (payload.type === 'sources' && Array.isArray(payload.sources)) {
              sources = payload.sources;
              setChatMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, sources } : m)),
              );
            } else if (payload.type === 'delta' && typeof payload.text === 'string') {
              acc += payload.text;
              setChatMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, content: acc, sources } : m)),
              );
            } else if (payload.type === 'error') {
              throw new Error(payload.error || 'Error generating answer.');
            }
          } catch (innerErr) {
            if (innerErr instanceof SyntaxError) continue;
            throw innerErr;
          }
        }
      }

      if (!acc.trim()) {
        throw new Error(
          lang === 'ar'
            ? 'لم يصل رد من نموذج الذكاء الاصطناعي. تحقق من إعداد GEMINI_API_KEY في الاستضافة ثم أعد المحاولة.'
            : 'No response was received from the AI model. Verify GEMINI_API_KEY in hosting settings and try again.',
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const rawMsg = err instanceof Error ? err.message : 'Unexpected error.';
        const isNetworkErr =
          /failed to fetch|networkerror|load failed/i.test(rawMsg);
        const msg = isNetworkErr
          ? lang === 'ar'
            ? 'تعذّر الاتصال بالسيرفر لإرسال السؤال (انقطع الاتصال أو السيرفر يعيد التشغيل). تأكد من الإنترنت ثم أعد المحاولة بعد لحظة.'
            : 'Could not reach the server to send your question. Check your connection and try again in a moment.'
          : rawMsg;
        setChatMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: msg, error: true } : m)),
        );
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  // --- LEVEL 1: Equipment Families Directory ---
  if (!selectedFamily) {
    const flagshipFamilies = EQUIPMENT_FAMILIES.filter((f) => f.id === 'SCX' || f.id === 'CHX');
    const secondaryFamilies = EQUIPMENT_FAMILIES.filter((f) => f.id !== 'SCX' && f.id !== 'CHX');

    return (
      <div className="space-y-12 pb-16">
        {/* Full-Bleed Dramatic Architectural Hero Showcase */}
        <section className="relative bg-[#040919] overflow-hidden border-b border-white/10 shadow-[0_32px_90px_-30px_rgba(0,0,0,0.85)]">
          <img
            src={ASSETS.heroHvac}
            alt="Delta DCM HVAC systems plant"
            referrerPolicy="no-referrer"
            className="dcm-kenburns w-full h-full object-cover absolute inset-0 opacity-55"
          />
          <div className="absolute inset-0 bg-gradient-to-br from-[#04091a]/92 via-[#091840]/72 to-[#052d1f]/58" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#050a18] via-transparent to-[#050a18]/35" />
          <div
            className="absolute inset-0 opacity-20 pointer-events-none"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.07) 1px, transparent 1px)',
              backgroundSize: '44px 44px',
            }}
          />

          <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-14 sm:pt-20 pb-12 sm:pb-14 space-y-10">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
              className="max-w-3xl space-y-4"
            >
              <p className="text-xs sm:text-sm font-bold text-emerald-300 tracking-wide uppercase">
                {t.appFullTitle}
              </p>
              <h1 className="text-3xl sm:text-5xl lg:text-[54px] font-extrabold tracking-tight leading-[1.1] [text-wrap:balance] bg-gradient-to-r from-white via-slate-100 to-emerald-200 bg-clip-text text-transparent">
                {t.equipmentTitle}
              </h1>
              <p className="text-sm sm:text-base text-slate-200/90 leading-relaxed max-w-2xl">
                {t.equipmentSub}
              </p>
            </motion.div>

            {/* Instant Interactive Quick-Finder Search Bar */}
            <motion.div
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
              className="relative max-w-xl"
            >
              <div className="flex items-center bg-[#08122b]/85 backdrop-blur-xl rounded-2xl p-1.5 shadow-[0_24px_56px_-18px_rgba(0,0,0,0.85)] border border-white/20 focus-within:border-emerald-400/80 focus-within:ring-2 focus-within:ring-emerald-400/25 transition-all">
                <Search className="w-4 h-4 text-emerald-300 ms-3.5 me-2 shrink-0" />
                <input
                  type="text"
                  value={heroQuery}
                  onChange={(e) => setHeroQuery(e.target.value)}
                  placeholder={
                    lang === 'ar'
                      ? 'ابحث سريعاً برقم الموديل (مثال: 3006، 4006، Plug Fan، SCX)...'
                      : 'Quick jump to any model (e.g. 3006, 4006, Plug Fan, SCX)...'
                  }
                  className="flex-1 bg-transparent py-2.5 px-1 text-sm text-white placeholder:text-slate-400 focus:outline-none"
                />
                {heroQuery && (
                  <button
                    type="button"
                    onClick={() => setHeroQuery('')}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap transition-colors"
                  >
                    {lang === 'ar' ? 'مسح' : 'Clear'}
                  </button>
                )}
                <VoiceMicButton
                  lang={lang}
                  voiceLang="en"
                  onTranscript={(text) => {
                    setVoiceError('');
                    setHeroQuery(text.replace(/[^\w\s-]/g, '').trim() || text.trim());
                  }}
                  onError={(msg) => setVoiceError(msg)}
                  className="me-1"
                />
              </div>
              {voiceError && (
                <p className="mt-2 text-xs text-rose-200 bg-rose-950/70 border border-rose-400/35 rounded-xl px-3.5 py-1.5">
                  {voiceError}
                </p>
              )}

              <AnimatePresence>
                {heroMatches.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.985 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute z-30 mt-2 w-full bg-[#091430]/95 backdrop-blur-xl border border-white/20 rounded-2xl shadow-[0_24px_60px_-15px_rgba(0,0,0,0.9)] overflow-hidden max-h-72 overflow-y-auto"
                  >
                    {heroMatches.map((item) => (
                      <button
                        key={`${item.family}_${item.modelCode}`}
                        type="button"
                        onClick={() => {
                          setSelectedFamily(item.family);
                          setSelectedModel(item.modelCode);
                          setSubTab(isAdmin ? 'bom' : 'wiring');
                          setHeroQuery('');
                        }}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-emerald-500/15 border-b border-white/10 last:border-0 transition-colors"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="text-xs font-semibold text-emerald-300">
                            {item.familyLabel}
                          </span>
                          <span aria-hidden="true" className="text-slate-500">·</span>
                          <span className="font-mono text-sm font-bold text-white" dir="ltr">
                            {item.modelCode}
                          </span>
                        </div>
                        <Chevron className="w-4 h-4 text-slate-400" />
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            {/* Glassmorphic KPI Strip (3 balanced cols for visitors, 4 cols with BOM for Admin) */}
            <motion.div
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className={`grid grid-cols-2 ${
                isAdmin ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
              } dcm-glass-panel rounded-2xl divide-y sm:divide-y-0 sm:divide-x rtl:sm:divide-x-reverse divide-white/10 overflow-hidden`}
            >
              <div className="px-6 py-4 flex flex-col">
                <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-white">
                  {EQUIPMENT_FAMILIES.length}
                </span>
                <span className="text-xs text-slate-300/85 mt-0.5">
                  {lang === 'ar' ? 'سلاسل ماكينات' : 'Equipment Families'}
                </span>
              </div>
              <div className="px-6 py-4 flex flex-col">
                <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-emerald-300">
                  {totalModelsCount}
                </span>
                <span className="text-xs text-slate-300/85 mt-0.5">{t.modelsCount}</span>
              </div>
              <div className="px-6 py-4 flex flex-col">
                <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-sky-300">
                  {uniqueDocsCount}
                </span>
                <span className="text-xs text-slate-300/85 mt-0.5">{t.docsLoaded}</span>
              </div>
              {isAdmin && (
                <div className="px-6 py-4 flex flex-col">
                  <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-emerald-300">
                    {uniqueBomCount}
                  </span>
                  <span className="text-xs text-slate-300/85 mt-0.5">{t.partsLoaded}</span>
                </div>
              )}
            </motion.div>
          </div>
        </section>

        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-10">
          {/* Flagship 2-Column Spotlight Showcase (SCX & CHX) */}
          {loadingDb ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {[1, 2].map((i) => (
                <div key={i} className="h-72 dcm-glass-tile rounded-3xl animate-pulse" />
              ))}
            </div>
          ) : (
            <>
              <section className="space-y-5">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                      {lang === 'ar' ? 'السلاسل الرئيسية' : 'Flagship Series'}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300/80 mt-1">
                      {lang === 'ar'
                        ? 'اضغط للدخول إلى كل موديل منفصل ومخططات التوصيل والدعم الذكي.'
                        : 'Select a series to open individual models, wiring diagrams, and AI support.'}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {flagshipFamilies.map((fam, idx) => {
                    const st = statsByFamily.get(fam.id);
                    const modelCount = st?.models.size ?? 0;
                    const docCount = st?.docs.length ?? 0;
                    const bomCount = st?.bomCount ?? 0;
                    const media = FAMILY_MEDIA[fam.id];

                    return (
                      <SpotlightCard
                        key={fam.id}
                        delay={idx * 0.08}
                        glowColor={media.glow}
                        onClick={() => openFamily(fam.id)}
                        className="dcm-spotlight-card group h-72 sm:h-80 rounded-3xl bg-[#07102a] border border-white/15 flex flex-col justify-end w-full"
                      >
                        <img
                          src={media.img}
                          alt={fam.labelEn}
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-108"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-[#040918]/95 via-[#071434]/50 to-transparent group-hover:via-[#071434]/38 transition-colors duration-300" />
                        <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-emerald-400/50 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />

                        <div className="relative z-10 p-6 sm:p-8 flex items-end justify-between gap-4 w-full">
                          <div className="space-y-1.5">
                            <span className="font-mono text-3xl sm:text-4xl font-extrabold text-white tracking-tight block" dir="ltr">
                              {fam.shortCode}
                            </span>
                            <p className="text-sm text-slate-200 font-medium">
                              {lang === 'ar' ? fam.subtitleAr : fam.subtitleEn}
                            </p>
                            <div className="pt-2 flex flex-wrap items-center gap-2 text-xs text-emerald-200 tabular-nums font-medium">
                              {modelCount > 0 && (
                                <>
                                  <span>
                                    <strong className="text-white">{modelCount}</strong> {t.modelsCount}
                                  </span>
                                  <span aria-hidden="true" className="opacity-50">·</span>
                                </>
                              )}
                              <span>
                                <strong className="text-white">{docCount}</strong> {t.docsLoaded}
                              </span>
                              {isAdmin && bomCount > 0 && (
                                <>
                                  <span aria-hidden="true" className="opacity-50">·</span>
                                  <span>
                                    <strong className="text-emerald-300">{bomCount}</strong> BOM
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="w-11 h-11 rounded-2xl bg-white/10 backdrop-blur-md border border-white/25 flex items-center justify-center text-white group-hover:bg-gradient-to-br group-hover:from-emerald-500 group-hover:to-blue-600 group-hover:border-emerald-300/60 transition-all shrink-0 shadow-lg">
                            <Chevron className="w-5 h-5" />
                          </div>
                        </div>
                      </SpotlightCard>
                    );
                  })}
                </div>
              </section>

              {/* Secondary 6 Equipment Families — Dramatic 3x2 Dark-Glass Photo Grid */}
              <section className="space-y-5">
                <h2 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                  {lang === 'ar' ? 'باقي سلاسل الماكينات' : 'Equipment Systems Directory'}
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {secondaryFamilies.map((fam, idx) => {
                    const st = statsByFamily.get(fam.id);
                    const modelCount = st?.models.size ?? 0;
                    const docCount = st?.docs.length ?? 0;
                    const bomCount = st?.bomCount ?? 0;
                    const media = FAMILY_MEDIA[fam.id];

                    return (
                      <SpotlightCard
                        key={fam.id}
                        delay={idx * 0.055}
                        glowColor={media.glow}
                        onClick={() => openFamily(fam.id)}
                        className="dcm-glass-tile dcm-card group rounded-2xl flex flex-col h-full w-full hover:border-emerald-400/50"
                      >
                        <div className={`relative h-44 w-full overflow-hidden ${media.surfaceClass}`}>
                          <img
                            src={media.img}
                            alt={fam.labelEn}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-110"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-[#08122b] via-[#08122b]/25 to-transparent" />
                          <span
                            className="absolute bottom-3 start-4 font-mono text-lg font-extrabold text-white tracking-wider drop-shadow-[0_2px_10px_rgba(0,0,0,0.8)]"
                            dir="ltr"
                          >
                            {fam.shortCode}
                          </span>
                        </div>

                        <div className="p-5 flex-1 flex flex-col justify-between gap-4 w-full relative z-10">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className="text-base font-bold text-white leading-snug group-hover:text-emerald-200 transition-colors">
                                {lang === 'ar' ? fam.labelAr : fam.labelEn}
                              </h3>
                              <p className="text-xs text-slate-300/80 mt-1">
                                {lang === 'ar' ? fam.subtitleAr : fam.subtitleEn}
                              </p>
                            </div>
                            <Chevron className="w-4 h-4 text-slate-400 group-hover:text-emerald-300 shrink-0 mt-1 transition-colors" />
                          </div>

                          <div className="pt-3 border-t border-white/10 flex flex-wrap items-center gap-2 text-xs text-slate-300/80 tabular-nums w-full">
                            {modelCount > 0 && (
                              <>
                                <span>
                                  <strong className="text-white font-semibold">{modelCount}</strong>{' '}
                                  {t.modelsCount}
                                </span>
                                <span aria-hidden="true" className="text-slate-500">·</span>
                              </>
                            )}
                            <span>
                              <strong className="text-white font-semibold">{docCount}</strong>{' '}
                              {t.docsLoaded}
                            </span>
                            {isAdmin && bomCount > 0 && (
                              <>
                                <span aria-hidden="true" className="text-slate-500">·</span>
                                <span>
                                  <strong className="text-emerald-300 font-semibold">{bomCount}</strong> BOM
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </SpotlightCard>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </div>

        {/* Admin-Only General Reference Section (Hidden from Public Visitors) */}
        {!loadingDb && isAdmin && (
          <section className="max-w-6xl mx-auto px-4 sm:px-6 space-y-4 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/10">
              <div>
                <h2 className="text-base font-bold text-white">
                  {lang === 'ar'
                    ? 'بيانات عامة للمكن — خاصة بالإدارة فقط (General Data / Excel)'
                    : 'General Equipment Data — Admin Only (Excel & Reference)'}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {lang === 'ar'
                    ? 'هذا القسم ظاهر لك كأدمن فقط؛ الزوار لا يرون هذه الجداول لكن الذكاء الاصطناعي يجيبهم منها تلقائياً.'
                    : 'Visible only to admin. Visitors do not see these sheets directly, while AI still uses them to answer questions.'}
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  onUploadInto({ family: 'General', docType: 'datasheet', modelCode: '', variation: '' })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {lang === 'ar' ? 'رفع Excel / بيانات عامة' : 'Upload General Excel'}
              </button>
            </div>

            {generalDocs.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {generalDocs.map((doc) => (
                  <article
                    key={doc.id}
                    className="dcm-glass-tile rounded-xl p-5 flex flex-col justify-between gap-3 hover:border-emerald-400/50 transition-colors"
                  >
                    <div>
                      <p className="text-xs text-emerald-300 font-semibold mb-1">
                        {formatDocType(doc.docType, lang)}
                        {doc.sourceFileName ? ` · ${doc.sourceFileName}` : ''}
                      </p>
                      <h3 className="text-sm font-semibold text-white mb-1 dir-auto">
                        {doc.title}
                      </h3>
                      <p className="text-xs text-slate-300/80 line-clamp-2 dir-auto">
                        {doc.summary || doc.extractedText.slice(0, 140)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectDoc(doc)}
                      className="text-xs font-semibold text-sky-300 hover:text-emerald-300 text-start transition-colors"
                    >
                      {t.viewDetails}
                    </button>
                  </article>
                ))}
              </div>
            )}

            {/* Shared Engineering Reference Tables (Admin Only) */}
            <div className="dcm-glass-tile rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-white/10 bg-white/[0.04] flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setGeneralRefTab('motors')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      generalRefTab === 'motors'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white/[0.06] border border-white/10 text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {lang === 'ar' ? `محركات Gamak (${GAMAK_MOTORS.length})` : `Gamak Motors (${GAMAK_MOTORS.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setGeneralRefTab('fans')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      generalRefTab === 'fans'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white/[0.06] border border-white/10 text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {lang === 'ar' ? `مراوح Axial (${AXIAL_FANS.length})` : `Axial Fans (${AXIAL_FANS.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setGeneralRefTab('heaters')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      generalRefTab === 'heaters'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white/[0.06] border border-white/10 text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {lang === 'ar' ? `سخانات Heaters (${HEATERS.length})` : `Heaters (${HEATERS.length})`}
                  </button>
                </div>
                <span className="text-[11px] text-slate-400 font-medium">
                  {lang === 'ar' ? 'مرجع حسابات الكهرباء — مرئي للإدارة فقط' : 'Admin-only reference'}
                </span>
              </div>

              <div className="overflow-x-auto">
                {generalRefTab === 'motors' && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#0b1940] text-slate-100 border-b border-white/10">
                        <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">kW</th>
                        <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">HP</th>
                        <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">Connection</th>
                        <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">FLA (A)</th>
                        <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">×1.25 (A)</th>
                        <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">Contactor (A)</th>
                        <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">O.L (A)</th>
                        <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">Cable (mm²)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {GAMAK_MOTORS.map((m) => (
                        <tr key={`${m.kw}_${m.connection}`} className="border-b border-white/[0.07] last:border-0 odd:bg-transparent even:bg-white/[0.02] hover:bg-emerald-500/10 transition-colors">
                          <td className="py-2 px-4 font-mono font-semibold text-white">{m.kw}</td>
                          <td className="py-2 px-4 font-mono text-slate-300">{m.hp}</td>
                          <td className="py-2 px-4 font-mono text-slate-300">{m.connection}</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-emerald-300">{m.fla}</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-slate-400">{m.fla125}</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-white">{m.contactorA}</td>
                          <td className="py-2 px-4 font-mono text-slate-300">{m.overloadA}</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-sky-300">{m.cableMm2}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {generalRefTab === 'fans' && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#0b1940] text-slate-100 border-b border-white/10">
                        <th className="py-2.5 px-4 text-start font-semibold">Diameter (mm)</th>
                        <th className="py-2.5 px-4 text-end font-semibold">FLA (A)</th>
                        <th className="py-2.5 px-4 text-end font-semibold">Contactor (A)</th>
                        <th className="py-2.5 px-4 text-start font-semibold">Overload (A)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {AXIAL_FANS.map((f) => (
                        <tr key={f.diameterMm} className="border-b border-white/[0.07] last:border-0 odd:bg-transparent even:bg-white/[0.02] hover:bg-emerald-500/10 transition-colors">
                          <td className="py-2 px-4 font-mono font-semibold text-white">{f.diameterMm} mm</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-emerald-300">{f.fla}</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-white">{f.contactorA}</td>
                          <td className="py-2 px-4 font-mono text-slate-300">{f.overloadA}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {generalRefTab === 'heaters' && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#0b1940] text-slate-100 border-b border-white/10">
                        <th className="py-2.5 px-4 text-start font-semibold">Power (W)</th>
                        <th className="py-2.5 px-4 text-end font-semibold">Voltage (V)</th>
                        <th className="py-2.5 px-4 text-end font-semibold">Resistance (Ω)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {HEATERS.map((h) => (
                        <tr key={h.powerW} className="border-b border-white/[0.07] last:border-0 odd:bg-transparent even:bg-white/[0.02] hover:bg-emerald-500/10 transition-colors">
                          <td className="py-2 px-4 font-mono font-semibold text-white">{h.powerW} W</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-slate-300">{h.voltageV} V</td>
                          <td className="py-2 px-4 text-end font-mono tabular-nums text-emerald-300">{h.resistanceOhm} Ω</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    );
  }

  // --- LEVEL 2: Models inside Selected Equipment Family ---
  if (!selectedModel) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Breadcrumb */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <button
            type="button"
            onClick={() => setSelectedFamily(null)}
            className="inline-flex items-center gap-1 text-slate-300 hover:text-emerald-300 font-medium transition-colors"
          >
            <BackArrow className="w-3.5 h-3.5" />
            {t.backToFamilies}
          </button>
          <span aria-hidden="true" className="text-slate-600">/</span>
          <span className="text-white font-semibold">
            {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
          </span>
        </div>

        {/* Header Banner + Search + Upload */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="relative rounded-3xl overflow-hidden border border-white/15 shadow-[0_28px_64px_-26px_rgba(0,0,0,0.85)]"
        >
          <div className={`relative ${FAMILY_MEDIA[selectedFamily].surfaceClass} p-6 sm:p-9 flex flex-col sm:flex-row sm:items-center justify-between gap-5 overflow-hidden`}>
            <img
              src={FAMILY_MEDIA[selectedFamily].img}
              alt={familyMeta?.labelEn || selectedFamily}
              referrerPolicy="no-referrer"
              className="dcm-kenburns absolute inset-0 w-full h-full object-cover opacity-40"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#040a1a]/92 via-[#091840]/76 to-[#052d1f]/55" />
            <div className="relative z-10">
              <p className="text-xs font-mono font-bold text-emerald-300 mb-1.5 tracking-wider" dir="ltr">
                {familyMeta?.shortCode}
              </p>
              <h1 className="text-2xl sm:text-4xl font-extrabold text-white tracking-tight">
                {t.modelsTitle} {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
              </h1>
              <p className="text-sm text-slate-200/90 mt-1.5">
                {lang === 'ar' ? familyMeta?.subtitleAr : familyMeta?.subtitleEn}
              </p>
            </div>

            <div className="relative z-10 flex items-center gap-2.5 shrink-0">
              <div className="relative flex-1 sm:w-64">
                <Search className="w-4 h-4 text-emerald-300 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={lang === 'ar' ? 'ابحث برقم الموديل...' : 'Search model...'}
                  className="w-full ps-9 pe-3 py-2.5 text-sm bg-[#08122b]/80 backdrop-blur-md border border-white/20 rounded-xl focus:outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/25 text-white placeholder:text-slate-400"
                />
              </div>

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onUploadInto({ family: selectedFamily })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {t.addNewModelBtn}
                </button>
              )}
            </div>
          </div>
        </motion.div>

        {/* Models Grid */}
        {modelsInFamily.length === 0 ? (
          <div className="dcm-glass-tile rounded-2xl p-10 text-center space-y-3">
            <p className="text-sm font-medium text-white">{t.noModelsYet}</p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => onUploadInto({ family: selectedFamily })}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500"
              >
                <Upload className="w-3.5 h-3.5" />
                {t.addNewModelBtn}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {modelsInFamily.map((m, idx) => (
              <SpotlightCard
                key={m.modelCode}
                delay={Math.min(idx * 0.035, 0.35)}
                glowColor={FAMILY_MEDIA[selectedFamily].glow}
                onClick={() => openModel(m.modelCode)}
                className="dcm-glass-tile dcm-card group rounded-2xl p-6 flex flex-col justify-between gap-5 w-full hover:border-emerald-400/50"
              >
                <div className="flex items-start justify-between gap-2 w-full relative z-10">
                  <div>
                    <span className="text-xs font-semibold text-emerald-300 block mb-1" dir="ltr">
                      {selectedFamily}
                    </span>
                    <h2 className="text-2xl font-extrabold font-mono text-white group-hover:text-emerald-200 transition-colors" dir="ltr">
                      {m.modelCode}
                    </h2>
                    {m.sharedWithLabel && (
                      <p className="text-[11px] text-slate-400 mt-1" dir="auto">
                        {lang === 'ar'
                          ? `نفس Wiring مع: ${m.sharedWithLabel}${isAdmin ? ' (BOM منفصل)' : ''}`
                          : `Shared wiring with ${m.sharedWithLabel}${isAdmin ? ' (separate BOM)' : ''}`}
                      </p>
                    )}
                  </div>
                  <Chevron className="w-4 h-4 text-slate-400 group-hover:text-emerald-300 mt-1 transition-colors" />
                </div>

                <div className="pt-3 border-t border-white/10 flex flex-wrap items-center gap-2 text-xs text-slate-300/80 tabular-nums w-full relative z-10">
                  {isAdmin && (
                    <>
                      <span>
                        <strong className="text-emerald-300 font-semibold">{m.bomCount}</strong> BOM
                      </span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                    </>
                  )}
                  <span>
                    <strong className="text-white font-semibold">{m.wiringCount}</strong> Wiring
                  </span>
                  <span aria-hidden="true" className="text-slate-500">·</span>
                  <span>
                    <strong className="text-white font-semibold">{m.layoutCount}</strong> Layout
                  </span>
                  <span aria-hidden="true" className="text-slate-500">·</span>
                  <span>
                    <strong className="text-white font-semibold">{m.manualsCount}</strong> Manuals
                  </span>
                </div>
              </SpotlightCard>
            ))}
          </div>
        )}

        {/* Gamak Motor Sizing Reference inside Air Handling Units (Admin Only) */}
        {isAdmin && selectedFamily === 'Air Handling Units' && GAMAK_MOTORS.length > 0 && (
          <section className="dcm-glass-tile rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 bg-white/[0.04] flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white">
                {lang === 'ar'
                  ? 'جدول حسابات محركات AHU / SU — مرئي للإدارة فقط'
                  : 'AHU / SU Motor Sizing Table — Admin Only'}
              </h2>
              <span className="text-xs text-slate-400 font-mono">{GAMAK_MOTORS.length} ratings</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#0b1940] text-slate-100 border-b border-white/10">
                    <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">kW</th>
                    <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">HP</th>
                    <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">Connection</th>
                    <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">FLA (A)</th>
                    <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">×1.25 (A)</th>
                    <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">Contactor (A)</th>
                    <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">O.L (A)</th>
                    <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">Cable (mm²)</th>
                  </tr>
                </thead>
                <tbody>
                  {GAMAK_MOTORS.map((m) => (
                    <tr key={`${m.kw}_${m.connection}`} className="border-b border-white/[0.07] last:border-0 hover:bg-emerald-500/10">
                      <td className="py-2 px-4 font-mono font-semibold text-white">{m.kw}</td>
                      <td className="py-2 px-4 font-mono text-slate-300">{m.hp}</td>
                      <td className="py-2 px-4 font-mono text-slate-300">{m.connection}</td>
                      <td className="py-2 px-4 text-end font-mono tabular-nums text-emerald-300">{m.fla}</td>
                      <td className="py-2 px-4 text-end font-mono tabular-nums text-slate-400">{m.fla125}</td>
                      <td className="py-2 px-4 text-end font-mono tabular-nums text-white">{m.contactorA}</td>
                      <td className="py-2 px-4 font-mono text-slate-300">{m.overloadA}</td>
                      <td className="py-2 px-4 text-end font-mono tabular-nums text-sky-300">{m.cableMm2}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    );
  }

  // --- LEVEL 3: Inside Specific Model (Sub-tabs: BOM / Wiring / Layout / Manuals / Ask AI) ---
  const modelSubTabs: { id: ModelSubTab; label: string; count?: number; icon: React.ReactNode }[] = [
    ...(isAdmin
      ? [
          {
            id: 'bom' as ModelSubTab,
            label: t.subTabBom,
            count: modelBomItems.length,
            icon: <TableProperties className="w-3.5 h-3.5" />,
          },
        ]
      : []),
    {
      id: 'wiring',
      label: t.subTabWiring,
      count: wiringDocs.length,
      icon: <FileCode2 className="w-3.5 h-3.5" />,
    },
    {
      id: 'layout',
      label: t.subTabLayout,
      count: layoutDocs.length,
      icon: <LayoutGrid className="w-3.5 h-3.5" />,
    },
    {
      id: 'manuals',
      label: t.subTabManuals,
      count: manualDocs.length,
      icon: <FileText className="w-3.5 h-3.5" />,
    },
    {
      id: 'ask',
      label: t.subTabAsk,
      icon: <MessageSquare className="w-3.5 h-3.5" />,
    },
  ];

  const isGeneralSelected =
    selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)';

  const activeSubTab: ModelSubTab = !isAdmin && subTab === 'bom' ? 'wiring' : subTab;

  const uploadPresetDocType: KbDocType =
    activeSubTab === 'wiring'
      ? 'wiring_diagram'
      : activeSubTab === 'layout'
        ? 'layout'
        : activeSubTab === 'manuals'
          ? 'manual'
          : 'bom';

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
        <button
          type="button"
          onClick={() => {
            setSelectedModel(null);
            setSelectedFamily(null);
          }}
          className="text-slate-300 hover:text-emerald-300 font-medium transition-colors"
        >
          {t.backToFamilies}
        </button>
        <span aria-hidden="true" className="text-slate-600">/</span>
        <button
          type="button"
          onClick={() => setSelectedModel(null)}
          className="text-slate-300 hover:text-emerald-300 font-medium transition-colors"
        >
          {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
        </button>
        <span aria-hidden="true" className="text-slate-600">/</span>
        <span className="text-white font-mono font-semibold" dir="ltr">
          {selectedModel}
        </span>
      </div>

      {/* Deep-Midnight Model Header + Dark Glass Electrical Sizing Strip */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="dcm-glass-tile rounded-3xl overflow-hidden shadow-[0_28px_64px_-26px_rgba(0,0,0,0.85)]"
      >
        <div className="relative p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4 overflow-hidden bg-[#060f28]">
          <img
            src={FAMILY_MEDIA[selectedFamily].img}
            alt={familyMeta?.labelEn || selectedFamily}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-30"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#04091a]/95 via-[#091840]/80 to-[#052d1f]/60" />

          <div className="relative z-10">
            <p className="text-xs font-bold text-emerald-300 mb-1">
              {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
            </p>
            <h1 className="text-3xl sm:text-4xl font-extrabold font-mono text-white tracking-tight" dir="ltr">
              {selectedModel}
            </h1>
            {selectedFamily === 'UX' && (
              <p className="text-xs text-sky-200/90 mt-1.5 font-medium">
                {lang === 'ar'
                  ? `وحدة باكدج (Packaged Unit) · نفس وايرنج SCX ${selectedModel}`
                  : `Packaged Unit · Same wiring as SCX ${selectedModel}`}
              </p>
            )}
            {selectedFamily === 'SCX' && (
              <p className="text-xs text-emerald-200/90 mt-1.5 font-medium">
                {lang === 'ar'
                  ? 'وحدة سبليت مع AHU (Split Unit)'
                  : 'Split Unit (with AHU)'}
              </p>
            )}
            {isAdmin && workbookBomBundle.meta?.productPn && (
              <p className="text-[11px] font-mono text-slate-300 mt-1 truncate max-w-xl" dir="ltr">
                {workbookBomBundle.meta.productPn.split('||')[0].trim()}
              </p>
            )}
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() =>
                onUploadInto({
                  family: selectedFamily,
                  modelCode: isGeneralSelected ? '' : selectedModel,
                  docType: uploadPresetDocType,
                })
              }
              className="relative z-10 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 w-fit"
            >
              <Upload className="w-3.5 h-3.5" />
              {t.addModelPrompt}
            </button>
          )}
        </div>

        {/* Distributed Electrical Sizing, Busbar & MCCB Spec Strip (SCX & CHX) */}
        {activeElectricalSpec && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x rtl:lg:divide-x-reverse divide-white/10 text-xs bg-[#07102a]/85 border-t border-white/10">
            <div className="p-4">
              <span className="text-slate-400 block mb-1">
                {lang === 'ar' ? 'الكمبريسور' : 'Compressors'}
              </span>
              <strong className="font-mono text-white text-[13px] block dir-ltr">
                {activeElectricalSpec.compressorCount || '—'}× {activeElectricalSpec.compressorModel || '—'}
              </strong>
              <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
                FLA {activeElectricalSpec.compressorFla || '—'}A · CC {activeElectricalSpec.compressorContactor || '—'}A
              </span>
            </div>
            <div className="p-4">
              <span className="text-slate-400 block mb-1">
                {lang === 'ar' ? 'أوفرلود وكابل' : 'Overload & Cable'}
              </span>
              <strong className="font-mono text-white text-[13px] block dir-ltr">
                {activeElectricalSpec.compressorOverload || '—'} A
              </strong>
              <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
                Cable {activeElectricalSpec.compCableSizeMm2 || '—'} mm²
              </span>
            </div>
            <div className="p-4">
              <span className="text-slate-400 block mb-1">
                {lang === 'ar' ? 'مراوح الكوندنسر' : 'Condenser Fans'}
              </span>
              <strong className="font-mono text-white text-[13px] block dir-ltr">
                {activeElectricalSpec.condFanCount || '—'}× {activeElectricalSpec.condFanDiameterMm || '—'} mm
              </strong>
              <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
                {activeElectricalSpec.condFanPowerW || '—'}W · CCF {activeElectricalSpec.condFanContactor || '—'}A
              </span>
            </div>
            <div className="p-4">
              <span className="text-slate-400 block mb-1">
                {lang === 'ar' ? 'القاطع الرئيسي (MCCB)' : 'Main Breaker'}
              </span>
              <strong
                className={`text-[13px] block ${
                  isStandardMccbModel(activeElectricalSpec.modelCode)
                    ? 'font-mono text-emerald-300'
                    : 'text-sky-200'
                }`}
                dir={isStandardMccbModel(activeElectricalSpec.modelCode) ? 'ltr' : 'auto'}
              >
                {getMainBreakerDisplay(activeElectricalSpec.modelCode, activeElectricalSpec, lang)}
              </strong>
              <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
                Total FLA {activeElectricalSpec.totalFla || '—'} A
              </span>
            </div>
            <div className="p-4">
              <span className="text-slate-400 block mb-1">
                {lang === 'ar' ? 'البارة النحاسية (Busbar)' : 'Copper Busbar'}
              </span>
              <strong className="font-mono text-white text-[13px] block dir-ltr">
                {activeElectricalSpec.busbarSize || 'N/A'}
              </strong>
              <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
                {activeElectricalSpec.busbarLengthCm && activeElectricalSpec.busbarLengthCm !== 'N/A'
                  ? `L = ${activeElectricalSpec.busbarLengthCm} cm`
                  : '—'}
              </span>
            </div>
          </div>
        )}
      </motion.section>

      {/* Sub-Tabs Strictly INSIDE the Model with Sliding Pill */}
      <div className="flex items-center gap-1 p-1 bg-white/[0.05] border border-white/10 rounded-xl overflow-x-auto w-fit max-w-full">
        {modelSubTabs.map((tabItem) => (
          <button
            key={tabItem.id}
            type="button"
            onClick={() => setSubTab(tabItem.id)}
            className={`relative inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              activeSubTab === tabItem.id
                ? 'text-white'
                : 'text-slate-300/80 hover:text-white'
            }`}
          >
            {activeSubTab === tabItem.id && (
              <motion.span
                layoutId="dcm-model-subtab"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                className="absolute inset-0 rounded-lg bg-gradient-to-r from-[#1d4ed8] to-[#059669] shadow-[0_6px_18px_-6px_rgba(16,185,129,0.55)]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {tabItem.icon}
              <span>{tabItem.label}</span>
              {typeof tabItem.count === 'number' && (
                <span className="text-[11px] font-mono tabular-nums opacity-80">
                  ({tabItem.count})
                </span>
              )}
            </span>
          </button>
        ))}
      </div>

      {/* Sub-tab 1: Bill of Materials (Admin Only — Separated per Configuration) */}
      {isAdmin && activeSubTab === 'bom' && (
        <div className="space-y-5">
          {/* Machine Configuration Switcher Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 dcm-glass-tile rounded-xl p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedVariation('__all__')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  selectedVariation === '__all__'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white/[0.06] text-slate-200 hover:bg-white/10'
                }`}
              >
                {t.allVariations}{' '}
                <span className="font-mono tabular-nums opacity-80">({modelBomItems.length})</span>
              </button>

              {allVariationKeys.map((varKey) => {
                const groupCount = bomGroups.find((g) => g.key === varKey)?.items.length ?? 0;
                return (
                  <button
                    key={varKey || '__standard__'}
                    type="button"
                    onClick={() => setSelectedVariation(varKey)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      selectedVariation === varKey
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white/[0.06] text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {formatVariation(varKey, lang)}{' '}
                    <span className="font-mono tabular-nums opacity-80">({groupCount})</span>
                  </button>
                );
              })}
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={() =>
                  onUploadInto({
                    family: selectedFamily,
                    modelCode: isGeneralSelected ? '' : selectedModel,
                    docType: 'bom',
                    variation: selectedVariation === '__all__' ? '' : selectedVariation,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {lang === 'ar' ? 'رفع BOM لهذا التجهيز' : 'Upload BOM'}
              </button>
            )}
          </div>

          {/* Search & Export All */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input
                type="text"
                value={bomSearch}
                onChange={(e) => setBomSearch(e.target.value)}
                placeholder={t.searchBom}
                className="w-full ps-9 pe-3 py-2 text-sm bg-white/[0.06] border border-white/15 rounded-xl text-white placeholder:text-slate-400 focus:outline-none focus:border-emerald-400"
              />
            </div>

            {modelBomItems.length > 0 && selectedVariation === '__all__' && (
              <button
                type="button"
                onClick={() => handleExportBomGroup(modelBomItems, 'all')}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-white/15 bg-white/[0.06] text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap shrink-0 w-fit"
              >
                <Download className="w-3.5 h-3.5" />
                {t.exportCsv}
              </button>
            )}
          </div>

          {/* Separate BOM Sections Per Configuration */}
          {visibleBomGroups.length === 0 ? (
            <div className="dcm-glass-tile rounded-2xl p-8 sm:p-10 text-center space-y-5">
              <div className="space-y-2">
                <TableProperties className="w-8 h-8 text-slate-500 mx-auto" />
                <p className="text-sm font-semibold text-white">{t.emptyTabTitle}</p>
                <p className="text-xs text-slate-400 max-w-lg mx-auto">
                  {lang === 'ar'
                    ? 'كل تجهيز (Variation) يحتفظ بجدول الـ Bill of Materials الخاص به بشكل منفصل تماماً. اختر التجهيز لرفع جدول الكميات الخاص به.'
                    : 'Each configuration keeps its own separate Bill of Materials. Choose one below to upload its BOM.'}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-3xl mx-auto text-start">
                {VARIATION_PRESETS.map((vp) => (
                  <button
                    key={vp.value}
                    type="button"
                    onClick={() =>
                      onUploadInto({
                        family: selectedFamily,
                        modelCode: isGeneralSelected ? '' : selectedModel,
                        docType: 'bom',
                        variation: vp.value,
                      })
                    }
                    className="flex items-center justify-between gap-2 px-4 py-3 rounded-xl border border-white/15 bg-white/[0.05] hover:bg-white/10 hover:border-emerald-400/50 text-xs text-slate-200 transition-colors"
                  >
                    <span className="font-medium leading-snug">
                      {lang === 'ar' ? vp.labelAr : vp.labelEn}
                    </span>
                    <Upload className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {visibleBomGroups.map((group) => (
                <section
                  key={group.key || '__standard__'}
                  className="dcm-glass-tile rounded-2xl overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-white/10 bg-white/[0.04] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-white">
                        {formatVariation(group.key, lang)}
                      </h2>
                      <span className="text-xs text-emerald-300 font-mono tabular-nums">
                        ({group.items.length})
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {group.items.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleExportBomGroup(group.items, group.key || 'general')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/15 bg-white/[0.06] text-[11px] font-medium text-slate-200 hover:bg-white/10"
                        >
                          <Download className="w-3 h-3" />
                          {t.exportCsv}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onUploadInto({
                            family: selectedFamily,
                            modelCode: isGeneralSelected ? '' : selectedModel,
                            docType: 'bom',
                            variation: group.key,
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:underline whitespace-nowrap"
                      >
                        <Upload className="w-3 h-3" />
                        {lang === 'ar' ? 'رفع BOM' : 'Upload BOM'}
                      </button>
                    </div>
                  </div>

                  {group.items.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-slate-400">
                      {lang === 'ar'
                        ? `لا يوجد Bill of Materials مرفوع لتجهيز ${formatVariation(group.key, lang)} بعد.`
                        : `No Bill of Materials uploaded for ${formatVariation(group.key, lang)} yet.`}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-[#0b1940] text-slate-100 border-b border-white/10">
                            <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">{t.colPartNo}</th>
                            <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">{t.colDesc}</th>
                            <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">{t.colSpec}</th>
                            <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">{t.colMfg}</th>
                            <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">{t.colQty}</th>
                            <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">{t.colTag}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.items.map((item) => (
                            <tr key={item.id} className="border-b border-white/[0.07] last:border-0 odd:bg-transparent even:bg-white/[0.02] hover:bg-emerald-500/10 transition-colors">
                              <td className="py-2.5 px-4 font-mono font-medium text-emerald-300 whitespace-nowrap" dir="ltr">
                                {item.partNumber}
                              </td>
                              <td className="py-2.5 px-4 text-slate-100 dir-auto min-w-[200px]">
                                {item.description}
                              </td>
                              <td className="py-2.5 px-4 text-slate-300 dir-auto min-w-[180px]">
                                {item.specification || '—'}
                              </td>
                              <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">
                                {item.manufacturer || '—'}
                              </td>
                              <td className="py-2.5 px-4 text-end font-mono tabular-nums text-white whitespace-nowrap" dir="ltr">
                                {item.qty} <span className="text-slate-400">{item.unit}</span>
                              </td>
                              <td className="py-2.5 px-4 font-mono text-sky-300 whitespace-nowrap" dir="ltr">
                                {item.referenceTag || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Wiring Diagrams (Organized by the 3 Core Configurations) */}
      {activeSubTab === 'wiring' && (
        <div className="space-y-5">
          {/* Machine Configuration Switcher Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 dcm-glass-tile rounded-xl p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedVariation('__all__')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  selectedVariation === '__all__'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white/[0.06] text-slate-200 hover:bg-white/10'
                }`}
              >
                {t.allVariations}{' '}
                <span className="font-mono tabular-nums opacity-80">({wiringDocs.length})</span>
              </button>

              {allVariationKeys.map((varKey) => {
                const count = wiringDocs.filter(
                  (d) => toCanonicalVariationKey(d.variation, d.docType, d.title) === varKey,
                ).length;
                return (
                  <button
                    key={varKey || '__standard__'}
                    type="button"
                    onClick={() => setSelectedVariation(varKey)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      selectedVariation === varKey
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white/[0.06] text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {formatVariation(varKey, lang)}{' '}
                    <span className="font-mono tabular-nums opacity-80">({count})</span>
                  </button>
                );
              })}
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={() =>
                  onUploadInto({
                    family: selectedFamily,
                    modelCode: isGeneralSelected ? '' : selectedModel,
                    docType: 'wiring_diagram',
                    variation: selectedVariation === '__all__' ? '' : selectedVariation,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {selectedVariation === '__all__'
                  ? lang === 'ar'
                    ? 'إضافة مخطط وايرنج'
                    : 'Add Wiring Diagram'
                  : t.uploadVariationBtn}
              </button>
            )}
          </div>

          {wiringDocs.length === 0 ? (
            <div className="dcm-glass-tile rounded-2xl p-8 sm:p-10 text-center space-y-5">
              <div className="space-y-2">
                <FileCode2 className="w-8 h-8 text-slate-500 mx-auto" />
                <p className="text-sm font-semibold text-white">{t.emptyTabTitle}</p>
                <p className="text-xs text-slate-400 max-w-lg mx-auto">
                  {isAdmin
                    ? lang === 'ar'
                      ? 'ارفع مخطط الوايرنج لكل تجهيز على حدة ليظهر مرتباً تحت الموديل مباشرة.'
                      : 'Upload a wiring diagram for each configuration separately so it stays grouped under this model.'
                    : lang === 'ar'
                      ? 'لم تُنشر مخططات الوايرنج لهذا الموديل بعد.'
                      : 'No wiring diagrams have been published for this model yet.'}
                </p>
              </div>

              {isAdmin && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-3xl mx-auto text-start">
                  {VARIATION_PRESETS.map((vp) => (
                    <button
                      key={vp.value}
                      type="button"
                      onClick={() =>
                        onUploadInto({
                          family: selectedFamily,
                          modelCode: isGeneralSelected ? '' : selectedModel,
                          docType: 'wiring_diagram',
                          variation: vp.value,
                        })
                      }
                      className="flex items-center justify-between gap-2 px-4 py-3 rounded-xl border border-white/15 bg-white/[0.05] hover:bg-white/10 hover:border-emerald-400/50 text-xs text-slate-200 transition-colors"
                    >
                      <span className="font-medium leading-snug">
                        {lang === 'ar' ? vp.labelAr : vp.labelEn}
                      </span>
                      <Upload className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {visibleWiringGroups.map((group) => (
                <section key={group.key || '__standard__'} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-white">
                        {formatVariation(group.key, lang)}
                      </h2>
                      <span className="text-xs text-emerald-300 font-mono tabular-nums">
                        ({group.items.length})
                      </span>
                    </div>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() =>
                          onUploadInto({
                            family: selectedFamily,
                            modelCode: isGeneralSelected ? '' : selectedModel,
                            docType: 'wiring_diagram',
                            variation: group.key,
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:underline whitespace-nowrap"
                      >
                        <Upload className="w-3 h-3" />
                        {t.uploadVariationBtn}
                      </button>
                    )}
                  </div>

                  {group.items.length === 0 ? (
                    <div className="dcm-glass-tile rounded-xl px-4 py-6 text-center text-xs text-slate-400">
                      {lang === 'ar'
                        ? `لا يوجد مخطط وايرنج مرفوع لتجهيز ${formatVariation(group.key, lang)} بعد.`
                        : `No wiring diagram uploaded for ${formatVariation(group.key, lang)} yet.`}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {group.items.map((doc) => {
                        const hasImg = doc.mimeType.startsWith('image/') && Boolean(doc.fileUrl);
                        const isPdf = doc.mimeType === 'application/pdf' && Boolean(doc.fileUrl);
                        const fallbackImg = FAMILY_MEDIA[selectedFamily]?.img || ASSETS.famUx;
                        return (
                          <article
                            key={doc.id}
                            className="dcm-glass-tile dcm-card rounded-2xl overflow-hidden flex flex-col hover:border-emerald-400/50 group"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectDoc(doc)}
                              className="h-44 w-full bg-[#050b1c] border-b border-white/10 overflow-hidden block relative"
                            >
                              <img
                                src={hasImg ? doc.fileUrl : fallbackImg}
                                alt={doc.title}
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  if (e.currentTarget.src !== fallbackImg) {
                                    e.currentTarget.src = fallbackImg;
                                  }
                                }}
                                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                              />
                              {isPdf && (
                                <span
                                  dir="ltr"
                                  className="absolute bottom-3 start-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#04091a]/85 border border-emerald-400/40 backdrop-blur-sm text-[11px] font-mono font-bold text-emerald-300"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  PDF
                                </span>
                              )}
                            </button>
                            <div className="p-5 flex-1 flex flex-col justify-between gap-3">
                              <div>
                                <p className="text-xs text-emerald-300 font-medium mb-1">
                                  {formatVariation(
                                    toCanonicalVariationKey(doc.variation, doc.docType, doc.title),
                                    lang,
                                  )}
                                </p>
                                <h3 className="text-sm font-bold text-white mb-1 dir-auto">
                                  {doc.title}
                                </h3>
                                <p className="text-xs text-slate-300/80 line-clamp-2 dir-auto">
                                  {doc.summary}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => onSelectDoc(doc)}
                                className="text-xs font-semibold text-sky-300 hover:text-emerald-300 text-start transition-colors"
                              >
                                {t.viewDetails}
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Machine Layout (Dedicated to this Model) */}
      {activeSubTab === 'layout' && (
        <div>
          {layoutDocs.length === 0 ? (
            <div className="dcm-glass-tile rounded-2xl p-10 text-center space-y-3">
              <LayoutGrid className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-sm font-semibold text-white">
                {lang === 'ar'
                  ? `لا يوجد Layout مرفوع لموديل ${selectedModel} بعد`
                  : `No Layout drawing uploaded for ${selectedModel} yet`}
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {isAdmin
                  ? lang === 'ar'
                    ? 'ارفع رسمة الـ Layout (أبعاد وتصميم الوحدة العام) الخاصة بهذا الموديل لتظهر هنا لكل الزوار.'
                    : 'Upload the dimensional Layout / footprint drawing for this model so every visitor can view it here.'
                  : lang === 'ar'
                    ? 'لم يُنشر مخطط الـ Layout الخاص بهذا الموديل بعد.'
                    : 'No layout drawing has been published for this model yet.'}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    onUploadInto({
                      family: selectedFamily,
                      modelCode: isGeneralSelected ? '' : selectedModel,
                      docType: 'layout',
                    })
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {lang === 'ar' ? 'رفع Layout لهذا الموديل' : 'Upload Model Layout'}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {isAdmin && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() =>
                      onUploadInto({
                        family: selectedFamily,
                        modelCode: isGeneralSelected ? '' : selectedModel,
                        docType: 'layout',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {lang === 'ar' ? 'إضافة Layout' : 'Add Layout'}
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {layoutDocs.map((doc) => {
                  const hasImg = doc.mimeType.startsWith('image/') && Boolean(doc.fileUrl);
                  return (
                    <article
                      key={doc.id}
                      className="dcm-glass-tile dcm-card rounded-2xl overflow-hidden flex flex-col hover:border-emerald-400/50 group"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectDoc(doc)}
                        className="h-48 w-full bg-[#050b1c] border-b border-white/10 overflow-hidden block"
                      >
                        <img
                          src={hasImg ? doc.fileUrl : ASSETS.famChw}
                          alt={doc.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            if (e.currentTarget.src !== ASSETS.famChw) {
                              e.currentTarget.src = ASSETS.famChw;
                            }
                          }}
                          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      </button>
                      <div className="p-5 flex-1 flex flex-col justify-between gap-3">
                        <div>
                          <p className="text-xs text-emerald-300 font-medium mb-1">
                            {formatDocType('layout', lang)}
                          </p>
                          <h3 className="text-sm font-bold text-white mb-1 dir-auto">
                            {doc.title}
                          </h3>
                          <p className="text-xs text-slate-300/80 line-clamp-2 dir-auto">
                            {doc.summary}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectDoc(doc)}
                          className="text-xs font-semibold text-sky-300 hover:text-emerald-300 text-start transition-colors"
                        >
                          {t.viewDetails}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Manuals & Specs */}
      {activeSubTab === 'manuals' && (
        <div>
          {manualDocs.length === 0 ? (
            <div className="dcm-glass-tile rounded-2xl p-10 text-center space-y-3">
              <FileText className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-sm font-semibold text-white">{t.emptyTabTitle}</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {isAdmin
                  ? t.emptyTabDesc
                  : lang === 'ar'
                    ? 'لم تُنشر كتيبات أو مواصفات فنية لهذا الموديل بعد.'
                    : 'No manuals or technical specs have been published for this model yet.'}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    onUploadInto({
                      family: selectedFamily,
                      modelCode: isGeneralSelected ? '' : selectedModel,
                      docType: 'manual',
                    })
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {lang === 'ar' ? 'رفع Manual أو مواصفات' : 'Upload Manual / Spec'}
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {manualDocs.map((doc) => (
                <article
                  key={doc.id}
                  className="dcm-glass-tile dcm-card rounded-2xl p-5 flex flex-col justify-between gap-4 hover:border-emerald-400/50"
                >
                  <div>
                    <p className="text-xs text-emerald-300 font-medium mb-1.5">
                      {formatDocType(doc.docType, lang)}
                    </p>
                    <h3 className="text-[15px] font-bold text-white mb-1.5 dir-auto">
                      {doc.title}
                    </h3>
                    <p className="text-xs text-slate-300/80 line-clamp-3 dir-auto">
                      {doc.summary || doc.extractedText.slice(0, 180)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectDoc(doc)}
                    className="text-xs font-semibold text-sky-300 hover:text-emerald-300 text-start transition-colors"
                  >
                    {t.viewDetails}
                  </button>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 4: Ask AI Scoped Strictly to THIS Model */}
      {activeSubTab === 'ask' && (
        <div className="dcm-glass-tile rounded-2xl flex flex-col overflow-hidden min-h-[420px]">
          <div className="px-5 py-3.5 border-b border-white/10 bg-white/[0.04] flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-300">
              {lang === 'ar' ? 'إجابات مخصصة حصراً لبيانات:' : 'Scoped strictly to:'}{' '}
              <strong className="font-mono text-white" dir="ltr">
                {selectedFamily} / {selectedModel}
              </strong>
            </p>
            <span className="text-xs text-slate-400 tabular-nums">
              {modelDocs.length} {t.docsLoaded}
              {isAdmin && ` · ${modelBomItems.length} BOM`}
            </span>
          </div>

          <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[500px]">
            {chatMessages.length === 0 ? (
              <div className="py-10 text-center space-y-4">
                <p className="text-sm text-slate-300">
                  {lang === 'ar'
                    ? `اسأل أي سؤال فني محدد عن ${selectedFamily} ${selectedModel} (أرقام أطراف، توصيلات، حساسات، أو مواصفات).`
                    : `Ask a focused technical question about ${selectedFamily} ${selectedModel} (terminals, wiring, sensors, or specs).`}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {[
                    lang === 'ar'
                      ? `ما هي أرقام أطراف الثرموستات لموديل ${selectedModel}؟`
                      : `What are the thermostat terminal numbers for ${selectedModel}?`,
                    lang === 'ar'
                      ? `ما هي نقاط توصيل الـ Wiring لموديل ${selectedModel}؟`
                      : `What are the wiring terminals for ${selectedModel}?`,
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendScopedQuestion(q)}
                      className="px-3.5 py-2 rounded-xl border border-white/15 bg-white/[0.06] hover:bg-emerald-500/15 hover:border-emerald-400/50 text-xs text-slate-200 hover:text-white transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`rounded-2xl px-4 py-3 max-w-[90%] text-sm ${
                      msg.role === 'user'
                        ? 'bg-gradient-to-br from-[#1d4ed8] to-[#0f3d7a] border border-blue-400/30 text-white'
                        : msg.error
                          ? 'bg-red-950/60 border border-red-400/35 text-red-100 w-full'
                          : 'bg-white/[0.05] border border-white/10 text-slate-100 w-full'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p className="dir-auto whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <div className="space-y-2">
                        {msg.content ? (
                          <div className="tech-prose dir-auto">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>
                              {msg.content}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <p className="text-xs text-emerald-200/80 animate-pulse">{t.thinkingText}</p>
                        )}
                        {msg.sources &&
                          msg.sources.filter((s) => isAdmin || !s.id.startsWith('wb_')).length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-2 border-t border-white/10">
                              {msg.sources
                                .filter((s) => isAdmin || !s.id.startsWith('wb_'))
                                .map((s) => (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => {
                                      const found = modelDocs.find((d) => d.id === s.id);
                                      if (found) onSelectDoc(found);
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-white/[0.06] text-[11px] text-slate-200 hover:border-emerald-400/50 transition-colors"
                                  >
                                    <BookOpen className="w-3 h-3 text-emerald-300" />
                                    <span className="truncate max-w-[180px] dir-auto">{s.title}</span>
                                  </button>
                                ))}
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {voiceError && (
            <p className="mx-3 mb-1 text-xs text-rose-200 bg-rose-950/70 border border-rose-400/35 rounded-xl px-3.5 py-1.5">
              {voiceError}
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setVoiceError('');
              sendScopedQuestion(chatInput);
            }}
            className="p-3 border-t border-white/10 bg-[#050b1c]/85 flex items-center gap-2"
          >
            <VoiceMicButton
              lang={lang}
              voiceLang={voiceLang}
              disabled={isStreaming}
              onTranscript={(text) => {
                setVoiceError('');
                setChatInput(text);
              }}
              onError={(msg) => setVoiceError(msg)}
            />
            <button
              type="button"
              onClick={() => setVoiceLang((prev) => (prev === 'en' ? 'ar' : 'en'))}
              title={lang === 'ar' ? 'تغيير لغة المايك' : 'Switch microphone language'}
              className="h-9 px-2.5 rounded-xl border border-white/15 bg-white/[0.05] hover:bg-white/10 text-[11px] font-mono font-semibold text-slate-200 shrink-0 transition-colors cursor-pointer"
            >
              {voiceLang === 'ar' ? 'AR' : 'EN'}
            </button>
            <input
              type="text"
              value={chatInput}
              onChange={(e) => {
                setChatInput(e.target.value);
                if (voiceError) setVoiceError('');
              }}
              placeholder={t.askPlaceholder}
              className="flex-1 px-3.5 py-2.5 text-sm bg-white/[0.06] border border-white/15 rounded-xl text-white placeholder:text-slate-400 focus:outline-none focus:border-emerald-400 dir-auto"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-700 text-white text-xs font-semibold hover:bg-blue-600"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {t.stopBtn}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#059669] to-[#10b981] text-white text-xs font-semibold hover:brightness-110 disabled:opacity-40"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                {t.sendBtn}
              </button>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
