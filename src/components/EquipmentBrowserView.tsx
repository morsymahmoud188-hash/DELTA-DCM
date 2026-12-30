import React, { useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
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
  MessageSquare,
  Search,
  Square,
  TableProperties,
  Upload,
} from 'lucide-react';
import {
  EQUIPMENT_FAMILIES,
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
import { exportBomToCsv, toCanonicalFamily } from '../lib/validation';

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
  const [bomSearch, setBomSearch] = useState('');

  // Scoped AI chat state (inside a specific Family -> Model)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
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

    docs.forEach((d) => {
      const fam = toCanonicalFamily(d.category);
      const entry = map.get(fam);
      if (!entry) return;
      entry.docs.push(d);
      const m = d.modelCode.trim();
      if (m) entry.models.add(m);
    });

    const docToFam = new Map<string, EquipmentFamilyId>();
    docs.forEach((d) => docToFam.set(d.id, toCanonicalFamily(d.category)));

    bomItems.forEach((b) => {
      const fam = docToFam.get(b.docId) ?? toCanonicalFamily(b.category);
      const entry = map.get(fam);
      if (entry) entry.bomCount += 1;
    });

    return map;
  }, [docs, bomItems]);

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
      const mDocs = entry.docs.filter(
        (d) => d.modelCode.trim().toLowerCase() === modelCode.toLowerCase(),
      );
      const docIds = new Set(mDocs.map((d) => d.id));
      const mBomCount = bomItems.filter((b) => docIds.has(b.docId)).length;
      const wiringCount = mDocs.filter((d) => d.docType === 'wiring_diagram').length;
      const manualsCount = mDocs.filter(
        (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
      ).length;
      const bomDocsCount = mDocs.filter((d) => d.docType === 'bom').length;

      return {
        modelCode,
        isGeneral: false,
        docsCount: mDocs.length,
        bomCount: mBomCount,
        bomDocsCount,
        wiringCount,
        manualsCount,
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
        manualsCount: uncategorizedDocs.filter(
          (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
        ).length,
      });
    }

    if (!q) return list;
    return list.filter((m) => m.modelCode.toLowerCase().includes(q));
  }, [selectedFamily, familyMeta, statsByFamily, bomItems, searchTerm, lang]);

  // Scoped docs & BOM items inside Level 3 (selectedFamily -> selectedModel)
  const modelDocs = useMemo(() => {
    if (!selectedFamily || !selectedModel) return [];
    const entry = statsByFamily.get(selectedFamily);
    if (!entry) return [];
    const isGeneralLabel =
      selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)';
    if (isGeneralLabel) {
      return entry.docs.filter((d) => !d.modelCode.trim());
    }
    return entry.docs.filter(
      (d) => d.modelCode.trim().toLowerCase() === selectedModel.toLowerCase(),
    );
  }, [selectedFamily, selectedModel, statsByFamily]);

  const modelDocIds = useMemo(() => new Set(modelDocs.map((d) => d.id)), [modelDocs]);

  const modelBomItems = useMemo(() => {
    const q = bomSearch.trim().toLowerCase();
    return bomItems
      .filter((b) => modelDocIds.has(b.docId))
      .filter((b) => {
        if (!q) return true;
        return `${b.partNumber} ${b.description} ${b.specification} ${b.manufacturer} ${b.referenceTag}`
          .toLowerCase()
          .includes(q);
      });
  }, [bomItems, modelDocIds, bomSearch]);

  const wiringDocs = useMemo(
    () => modelDocs.filter((d) => d.docType === 'wiring_diagram'),
    [modelDocs],
  );
  const manualDocs = useMemo(
    () =>
      modelDocs.filter(
        (d) => d.docType === 'manual' || d.docType === 'datasheet' || d.docType === 'note',
      ),
    [modelDocs],
  );

  // Group wiring diagrams by variation (keeping standard preset order first, then custom, then unspecified)
  const wiringGroups = useMemo(() => {
    const map = new Map<string, KbDoc[]>();
    wiringDocs.forEach((doc) => {
      const key = String(doc.variation || '').trim();
      const existing = map.get(key) ?? [];
      existing.push(doc);
      map.set(key, existing);
    });
    const presetOrder = new Map<string, number>(
      VARIATION_PRESETS.map((p, idx) => [p.value.toLowerCase(), idx]),
    );
    return Array.from(map.entries())
      .map(([key, items]) => ({ key, items }))
      .sort((a, b) => {
        if (!a.key && b.key) return 1;
        if (a.key && !b.key) return -1;
        const ia = presetOrder.get(a.key.toLowerCase());
        const ib = presetOrder.get(b.key.toLowerCase());
        if (ia !== undefined && ib !== undefined) return ia - ib;
        if (ia !== undefined) return -1;
        if (ib !== undefined) return 1;
        return a.key.localeCompare(b.key);
      });
  }, [wiringDocs]);

  const visibleWiringGroups = useMemo(() => {
    if (selectedVariation === '__all__') return wiringGroups;
    return wiringGroups.filter((g) => g.key === selectedVariation);
  }, [wiringGroups, selectedVariation]);

  const openFamily = (fam: EquipmentFamilyId) => {
    setSelectedFamily(fam);
    setSelectedModel(null);
    setSelectedVariation('__all__');
    setSearchTerm('');
    setChatMessages([]);
  };

  const openModel = (modelCode: string) => {
    setSelectedModel(modelCode);
    setSubTab('bom');
    setSelectedVariation('__all__');
    setBomSearch('');
    setChatMessages([]);
  };

  const handleExportModelBom = () => {
    const csv = exportBomToCsv(modelBomItems);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `delta-dcm-${selectedFamily}-${selectedModel}-bom.csv`.replace(/\s+/g, '-');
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
          modelFilter:
            selectedModel === 'General' || selectedModel === 'عام (بدون موديل محدد)'
              ? ''
              : selectedModel,
          docs: modelDocs.map((d) => ({
            id: d.id,
            title: d.title,
            category: d.category,
            docType: d.docType,
            modelCode: d.modelCode,
            variation: d.variation || '',
            summary: d.summary,
            sourceFileName: d.sourceFileName,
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

      if (!res.ok) throw new Error('Unable to reach AI technical support service.');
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
          const payload = JSON.parse(line.slice(5).trim());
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
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Unexpected error.';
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
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Clean Architectural Banner */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center gap-3">
            <p className="text-xs font-semibold text-[#1e6b34]">{t.appFullTitle}</p>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#1b2b6e] tracking-tight leading-tight [text-wrap:balance]">
              {t.equipmentTitle}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
              {t.equipmentSub}
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500 tabular-nums">
              <span>
                <strong className="text-slate-900 font-semibold">{EQUIPMENT_FAMILIES.length}</strong>{' '}
                {lang === 'ar' ? 'أنواع ماكينات' : 'Equipment Families'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-900 font-semibold">{docs.length}</strong>{' '}
                {t.docsLoaded}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-900 font-semibold">{bomItems.length}</strong>{' '}
                {t.partsLoaded}
              </span>
            </div>
          </div>

          <div className="lg:col-span-5 relative min-h-[190px] bg-slate-900 overflow-hidden">
            <img
              src={ASSETS.heroHvac}
              alt="Delta DCM HVAC systems plant"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover lg:absolute lg:inset-0"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-slate-950/15 to-transparent" />
            <div className="absolute bottom-4 inset-x-4 text-white text-xs text-slate-200">
              {lang === 'ar'
                ? 'اختر الماكينة ← الموديل ← BOM / Wiring Diagram / AI'
                : 'Family → Model → BOM / Wiring Diagram / AI'}
            </div>
          </div>
        </div>

        {/* 8 Exact Equipment Families Grid */}
        {loadingDb ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="h-36 bg-white border border-slate-200 rounded-xl animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {EQUIPMENT_FAMILIES.map((fam) => {
              const st = statsByFamily.get(fam.id);
              const modelCount = st?.models.size ?? 0;
              const docCount = st?.docs.length ?? 0;
              const bomCount = st?.bomCount ?? 0;
              return (
                <button
                  key={fam.id}
                  type="button"
                  onClick={() => openFamily(fam.id)}
                  className="group text-start bg-white border border-slate-200 hover:border-sky-500 rounded-xl p-5 flex flex-col justify-between gap-5 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2 w-full">
                    <div className="min-w-0">
                      <span className="font-mono text-xs text-sky-700 font-semibold block mb-1" dir="ltr">
                        {fam.shortCode}
                      </span>
                      <h2 className="text-base font-bold text-slate-900 leading-snug">
                        {lang === 'ar' ? fam.labelAr : fam.labelEn}
                      </h2>
                      <p className="text-xs text-slate-500 mt-1">
                        {lang === 'ar' ? fam.subtitleAr : fam.subtitleEn}
                      </p>
                    </div>
                    <Chevron className="w-4 h-4 text-slate-400 group-hover:text-sky-700 shrink-0 mt-1 transition-colors" />
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums w-full">
                    {modelCount > 0 && (
                      <>
                        <span>
                          <strong className="text-slate-800">{modelCount}</strong> {t.modelsCount}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>
                      <strong className="text-slate-800">{docCount}</strong> {t.docsLoaded}
                    </span>
                    {bomCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          <strong className="text-slate-800">{bomCount}</strong> BOM
                        </span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // --- LEVEL 2: Models inside Selected Equipment Family ---
  if (!selectedModel) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Breadcrumb */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <button
            type="button"
            onClick={() => setSelectedFamily(null)}
            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium"
          >
            <BackArrow className="w-3.5 h-3.5" />
            {t.backToFamilies}
          </button>
          <span aria-hidden="true">/</span>
          <span className="text-slate-900 font-semibold">
            {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
          </span>
        </div>

        {/* Header + Search + Upload */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight mb-1">
              {t.modelsTitle} {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
            </h1>
            <p className="text-sm text-slate-600">
              {lang === 'ar' ? familyMeta?.subtitleAr : familyMeta?.subtitleEn}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-60">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={lang === 'ar' ? 'ابحث برقم الموديل...' : 'Search model...'}
                className="w-full ps-9 pe-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-sky-600"
              />
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={() => onUploadInto({ family: selectedFamily })}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {t.addNewModelBtn}
              </button>
            )}
          </div>
        </div>

        {/* Models Grid */}
        {modelsInFamily.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-800">{t.noModelsYet}</p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => onUploadInto({ family: selectedFamily })}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                <Upload className="w-3.5 h-3.5" />
                {t.addNewModelBtn}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {modelsInFamily.map((m) => (
              <button
                key={m.modelCode}
                type="button"
                onClick={() => openModel(m.modelCode)}
                className="group text-start bg-white border border-slate-200 hover:border-sky-500 rounded-xl p-6 flex flex-col justify-between gap-5 transition-colors"
              >
                <div className="flex items-start justify-between gap-2 w-full">
                  <div>
                    <span className="text-xs text-slate-500 block mb-1" dir="ltr">
                      {selectedFamily}
                    </span>
                    <h2 className="text-xl font-bold font-mono text-slate-900" dir="ltr">
                      {m.modelCode}
                    </h2>
                  </div>
                  <Chevron className="w-4 h-4 text-slate-400 group-hover:text-sky-700 mt-1" />
                </div>

                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums w-full">
                  <span>
                    <strong className="text-slate-800">{m.bomCount}</strong> BOM
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    <strong className="text-slate-800">{m.wiringCount}</strong> Wiring
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    <strong className="text-slate-800">{m.manualsCount}</strong> Manuals
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // --- LEVEL 3: Inside Specific Model (Sub-tabs: BOM / Wiring / Manuals / Ask AI) ---
  const modelSubTabs: { id: ModelSubTab; label: string; count?: number; icon: React.ReactNode }[] = [
    {
      id: 'bom',
      label: t.subTabBom,
      count: modelBomItems.length,
      icon: <TableProperties className="w-3.5 h-3.5" />,
    },
    {
      id: 'wiring',
      label: t.subTabWiring,
      count: wiringDocs.length,
      icon: <FileCode2 className="w-3.5 h-3.5" />,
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

  const uploadPresetDocType: KbDocType =
    subTab === 'wiring' ? 'wiring_diagram' : subTab === 'manuals' ? 'manual' : 'bom';

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <button
          type="button"
          onClick={() => {
            setSelectedModel(null);
            setSelectedFamily(null);
          }}
          className="text-slate-600 hover:text-slate-900 font-medium"
        >
          {t.backToFamilies}
        </button>
        <span aria-hidden="true">/</span>
        <button
          type="button"
          onClick={() => setSelectedModel(null)}
          className="text-slate-600 hover:text-slate-900 font-medium"
        >
          {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
        </button>
        <span aria-hidden="true">/</span>
        <span className="text-slate-900 font-mono font-semibold" dir="ltr">
          {selectedModel}
        </span>
      </div>

      {/* Model Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-sky-700 font-medium mb-1">
            {lang === 'ar' ? familyMeta?.labelAr : familyMeta?.labelEn}
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold font-mono text-slate-900 tracking-tight" dir="ltr">
            {selectedModel}
          </h1>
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
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 whitespace-nowrap shrink-0 w-fit"
          >
            <Upload className="w-3.5 h-3.5" />
            {t.addModelPrompt}
          </button>
        )}
      </div>

      {/* Sub-Tabs Strictly INSIDE the Model */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto w-fit max-w-full">
        {modelSubTabs.map((tabItem) => (
          <button
            key={tabItem.id}
            type="button"
            onClick={() => setSubTab(tabItem.id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === tabItem.id
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tabItem.icon}
            <span>{tabItem.label}</span>
            {typeof tabItem.count === 'number' && (
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                ({tabItem.count})
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Sub-tab 1: Bill of Materials */}
      {subTab === 'bom' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input
                type="text"
                value={bomSearch}
                onChange={(e) => setBomSearch(e.target.value)}
                placeholder={t.searchBom}
                className="w-full ps-9 pe-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-sky-600"
              />
            </div>

            {modelBomItems.length > 0 && (
              <button
                type="button"
                onClick={handleExportModelBom}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 w-fit"
              >
                <Download className="w-3.5 h-3.5" />
                {t.exportCsv}
              </button>
            )}
          </div>

          {modelBomItems.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <TableProperties className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">{t.emptyTabTitle}</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {isAdmin
                  ? t.emptyTabDesc
                  : lang === 'ar'
                    ? 'لم تُنشر بيانات هذا القسم بعد. يمكنك سؤال الدعم الذكي أو العودة لاحقاً.'
                    : 'No records have been published in this section yet.'}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    onUploadInto({
                      family: selectedFamily,
                      modelCode: isGeneralSelected ? '' : selectedModel,
                      docType: 'bom',
                    })
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {lang === 'ar' ? 'رفع Bill of Materials' : 'Upload Bill of Materials'}
                </button>
              )}
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-3 px-4 text-start font-semibold whitespace-nowrap">{t.colPartNo}</th>
                      <th className="py-3 px-4 text-start font-semibold whitespace-nowrap">{t.colDesc}</th>
                      <th className="py-3 px-4 text-start font-semibold whitespace-nowrap">{t.colSpec}</th>
                      <th className="py-3 px-4 text-start font-semibold whitespace-nowrap">{t.colMfg}</th>
                      <th className="py-3 px-4 text-end font-semibold whitespace-nowrap">{t.colQty}</th>
                      <th className="py-3 px-4 text-start font-semibold whitespace-nowrap">{t.colTag}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modelBomItems.map((item) => (
                      <tr key={item.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900 whitespace-nowrap" dir="ltr">
                          {item.partNumber}
                        </td>
                        <td className="py-2.5 px-4 text-slate-800 dir-auto min-w-[200px]">
                          {item.description}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 dir-auto min-w-[180px]">
                          {item.specification || '—'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                          {item.manufacturer || '—'}
                        </td>
                        <td className="py-2.5 px-4 text-end font-mono tabular-nums text-slate-900 whitespace-nowrap" dir="ltr">
                          {item.qty} <span className="text-slate-500">{item.unit}</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap" dir="ltr">
                          {item.referenceTag || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Wiring Diagrams (Organized by Variation) */}
      {subTab === 'wiring' && (
        <div className="space-y-5">
          {wiringDocs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 sm:p-10 text-center space-y-5">
              <div className="space-y-2">
                <FileCode2 className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">{t.emptyTabTitle}</p>
                <p className="text-xs text-slate-500 max-w-lg mx-auto">
                  {isAdmin
                    ? lang === 'ar'
                      ? 'ارفع مخطط الوايرنج لكل تجهيز (Variation) على حدة، وسيظهر هنا مرتباً تحت الموديل مباشرة.'
                      : 'Upload a wiring diagram for each machine variation separately and it will appear neatly grouped under this model.'
                    : lang === 'ar'
                      ? 'لم تُنشر مخططات الوايرنج لهذا الموديل بعد.'
                      : 'No wiring diagrams have been published for this model yet.'}
                </p>
              </div>

              {isAdmin && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-w-3xl mx-auto text-start">
                    {[
                      'Condenser',
                      'Condenser + Hot Gas',
                      'Condenser + Crankcase Heater',
                      'Condenser + Hot Gas + Crankcase Heater',
                      'Condenser + Evaporator Fan',
                      'Condenser + Hot Gas + Crankcase Heater + Evaporator Fan',
                    ].map((presetVal) => (
                      <button
                        key={presetVal}
                        type="button"
                        onClick={() =>
                          onUploadInto({
                            family: selectedFamily,
                            modelCode: isGeneralSelected ? '' : selectedModel,
                            docType: 'wiring_diagram',
                            variation: presetVal,
                          })
                        }
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white hover:border-[#1b2b6e] text-xs text-slate-800 transition-colors"
                      >
                        <span className="font-medium leading-snug">{formatVariation(presetVal, lang)}</span>
                        <Upload className="w-3.5 h-3.5 text-[#1b2b6e] shrink-0" />
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onUploadInto({
                        family: selectedFamily,
                        modelCode: isGeneralSelected ? '' : selectedModel,
                        docType: 'wiring_diagram',
                      })
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1b2b6e] text-white text-xs font-medium hover:bg-[#142052]"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {lang === 'ar' ? 'رفع Wiring Diagram (تلقائي)' : 'Upload Wiring Diagram (Auto)'}
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              {/* Variation Switcher Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedVariation('__all__')}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      selectedVariation === '__all__'
                        ? 'bg-[#1b2b6e] text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {t.allVariations}{' '}
                    <span className="font-mono tabular-nums opacity-80">({wiringDocs.length})</span>
                  </button>

                  {wiringGroups.map((group) => (
                    <button
                      key={group.key || '__standard__'}
                      type="button"
                      onClick={() => setSelectedVariation(group.key)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        selectedVariation === group.key
                          ? 'bg-[#1b2b6e] text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {formatVariation(group.key, lang)}{' '}
                      <span className="font-mono tabular-nums opacity-80">({group.items.length})</span>
                    </button>
                  ))}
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
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1e6b34] text-white text-xs font-medium hover:bg-[#175529] whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {selectedVariation === '__all__'
                      ? lang === 'ar'
                        ? 'إضافة Variation / وايرنج'
                        : 'Add Variation / Wiring'
                      : t.uploadVariationBtn}
                  </button>
                )}
              </div>

              {/* Grouped Wiring Diagram Sections */}
              <div className="space-y-6">
                {visibleWiringGroups.map((group) => (
                  <section key={group.key || '__standard__'} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-bold text-[#1b2b6e]">
                          {formatVariation(group.key, lang)}
                        </h2>
                        <span className="text-xs text-slate-500 font-mono tabular-nums">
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
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#1b2b6e] hover:underline whitespace-nowrap"
                        >
                          <Upload className="w-3 h-3" />
                          {t.uploadVariationBtn}
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {group.items.map((doc) => {
                        const hasImg = doc.mimeType.startsWith('image/') && Boolean(doc.fileUrl);
                        return (
                          <article
                            key={doc.id}
                            className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col hover:border-slate-300 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectDoc(doc)}
                              className="h-44 w-full bg-slate-100 border-b border-slate-200 overflow-hidden block"
                            >
                              <img
                                src={hasImg ? doc.fileUrl : ASSETS.scxPanel}
                                alt={doc.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <div className="p-5 flex-1 flex flex-col justify-between gap-3">
                              <div>
                                <p className="text-xs text-slate-500 mb-1">
                                  {formatVariation(doc.variation, lang)}
                                </p>
                                <h3 className="text-sm font-semibold text-slate-900 mb-1 dir-auto">
                                  {doc.title}
                                </h3>
                                <p className="text-xs text-slate-600 line-clamp-2 dir-auto">
                                  {doc.summary}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => onSelectDoc(doc)}
                                className="text-xs font-medium text-[#1b2b6e] hover:underline text-start"
                              >
                                {t.viewDetails}
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Sub-tab 3: Manuals & Specs */}
      {subTab === 'manuals' && (
        <div>
          {manualDocs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <FileText className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">{t.emptyTabTitle}</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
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
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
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
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                >
                  <div>
                    <p className="text-xs text-slate-500 mb-1.5">
                      {formatDocType(doc.docType, lang)}
                    </p>
                    <h3 className="text-[15px] font-semibold text-slate-900 mb-1.5 dir-auto">
                      {doc.title}
                    </h3>
                    <p className="text-xs text-slate-600 line-clamp-3 dir-auto">
                      {doc.summary || doc.extractedText.slice(0, 180)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectDoc(doc)}
                    className="text-xs font-medium text-sky-700 hover:text-sky-900 text-start"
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
      {subTab === 'ask' && (
        <div className="bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden min-h-[420px]">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-700">
              {lang === 'ar' ? 'إجابات مخصصة حصراً لبيانات:' : 'Scoped strictly to:'}{' '}
              <strong className="font-mono text-slate-900" dir="ltr">
                {selectedFamily} / {selectedModel}
              </strong>
            </p>
            <span className="text-xs text-slate-500 tabular-nums">
              {modelDocs.length} {t.docsLoaded} · {modelBomItems.length} BOM
            </span>
          </div>

          <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[500px]">
            {chatMessages.length === 0 ? (
              <div className="py-10 text-center space-y-4">
                <p className="text-sm text-slate-600">
                  {lang === 'ar'
                    ? `اسأل أي سؤال فني عن ${selectedFamily} ${selectedModel} (توصيلات، أكواد قطع BOM، حساسات، أعطال).`
                    : `Ask any technical question about ${selectedFamily} ${selectedModel} (wiring, BOM parts, sensors, faults).`}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {[
                    lang === 'ar'
                      ? `اعرض الـ Bill of Materials لموديل ${selectedModel}`
                      : `List BOM parts for ${selectedModel}`,
                    lang === 'ar'
                      ? `ما هي نقاط توصيل الـ Wiring لموديل ${selectedModel}؟`
                      : `What are the wiring terminals for ${selectedModel}?`,
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendScopedQuestion(q)}
                      className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white hover:border-sky-300 text-xs text-slate-700"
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
                    className={`rounded-xl px-4 py-3 max-w-[90%] text-sm ${
                      msg.role === 'user'
                        ? 'bg-slate-900 text-white'
                        : msg.error
                          ? 'bg-red-50 border border-red-200 text-red-900 w-full'
                          : 'bg-slate-50 border border-slate-200 text-slate-900 w-full'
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
                          <p className="text-xs text-slate-500">{t.thinkingText}</p>
                        )}
                        {msg.sources && msg.sources.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200">
                            {msg.sources.map((s) => (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => {
                                  const found = modelDocs.find((d) => d.id === s.id);
                                  if (found) onSelectDoc(found);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-700 hover:border-sky-400"
                              >
                                <BookOpen className="w-3 h-3" />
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

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendScopedQuestion(chatInput);
            }}
            className="p-3 border-t border-slate-200 bg-slate-50 flex items-center gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={t.askPlaceholder}
              className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-sky-600 dir-auto"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {t.stopBtn}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 disabled:bg-slate-300"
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
