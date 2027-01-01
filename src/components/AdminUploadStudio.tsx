import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { signInWithPopup, signOut } from 'firebase/auth';
import {
  Archive,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  FilePlus2,
  Loader2,
  LogOut,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { VisitorAnalyticsPanel } from './VisitorAnalyticsPanel';
import { auth, googleProvider, PRIMARY_ADMIN_EMAIL } from '../lib/firebase';
import {
  createKbDocWithBom,
  deleteKbDocAndBom,
  updateKbDocStatus,
} from '../lib/kbService';
import { formatCategory, formatDocType, formatVariation, getCopy } from '../lib/i18n';
import {
  findDuplicateDocIds,
  getDocDedupKey,
  inferCanonicalVariation,
  parseDelimitedBom,
  toCanonicalFamily,
} from '../lib/validation';
import {
  EQUIPMENT_FAMILIES,
  KB_DOC_TYPES,
  UPLOAD_CATEGORIES,
  VARIATION_PRESETS,
  type EquipmentFamilyId,
  type ExtractedBomDraft,
  type ExtractionResult,
  type KbDoc,
  type KbDocType,
  type UploadCategoryId,
  type UploadPreset,
  type UiLang,
} from '../types';

interface AdminUploadStudioProps {
  lang: UiLang;
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  adminDocs: KbDoc[];
  preset?: UploadPreset | null;
  onConsumePreset?: () => void;
  onRefresh: () => Promise<void>;
  onSelectDoc: (doc: KbDoc) => void;
}

type AdminTab = 'upload' | 'paste_bom' | 'manual' | 'analytics';

interface BulkQueueItem {
  localId: string;
  fileName: string;
  status: 'analyzing' | 'ready' | 'publishing' | 'published' | 'error';
  error?: string;
  result?: ExtractionResult;
  tagsInput: string;
  expanded?: boolean;
}

export const AdminUploadStudio: React.FC<AdminUploadStudioProps> = ({
  lang,
  user,
  authReady,
  isAdmin,
  adminDocs,
  preset,
  onConsumePreset,
  onRefresh,
  onSelectDoc,
}) => {
  const t = getCopy(lang);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const pendingPresetRef = useRef<UploadPreset | null>(null);

  const [tab, setTab] = useState<AdminTab>('upload');
  const [authError, setAuthError] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const signInInFlightRef = useRef(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishingAll, setIsPublishingAll] = useState(false);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [isCleaningDuplicates, setIsCleaningDuplicates] = useState(false);

  // Multi-file bulk upload & auto-routing queue
  const [queue, setQueue] = useState<BulkQueueItem[]>([]);

  // Paste BOM state
  const [bomRawText, setBomRawText] = useState('');
  const [bomTitle, setBomTitle] = useState('');
  const [bomCategory, setBomCategory] = useState<UploadCategoryId>('SCX');
  const [bomModel, setBomModel] = useState('');
  const [bomVariation, setBomVariation] = useState('');

  // Manual note state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteCategory, setNoteCategory] = useState<UploadCategoryId>('SCX');
  const [noteDocType, setNoteDocType] = useState<KbDocType>('note');
  const [noteModel, setNoteModel] = useState('');
  const [noteVariation, setNoteVariation] = useState('');
  const [noteSummary, setNoteSummary] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [noteContent, setNoteContent] = useState('');

  // Pre-selected Family / Model / Sub-tab / Variation when opened from Equipment Browser
  const [activePreset, setActivePreset] = useState<UploadPreset | null>(null);

  useEffect(() => {
    if (!preset) return;
    setActivePreset(preset);
    setBomCategory(preset.family);
    setNoteCategory(preset.family);
    if (preset.modelCode) {
      setBomModel(preset.modelCode);
      setNoteModel(preset.modelCode);
    }
    setBomVariation(preset.variation || '');
    setNoteVariation(preset.variation || '');
    if (preset.docType) {
      setNoteDocType(preset.docType);
    }
    onConsumePreset?.();
  }, [preset, onConsumePreset]);

  const suggestedModelsForFamily = (fam: UploadCategoryId): string[] => {
    if (fam === 'General') return [];
    const meta = EQUIPMENT_FAMILIES.find((f) => f.id === fam);
    const set = new Set<string>(meta?.suggestedModels ?? []);
    adminDocs.forEach((d) => {
      if (d.category !== 'General' && toCanonicalFamily(d.category) === fam && d.modelCode.trim()) {
        set.add(d.modelCode.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  };

  const handleSignIn = async () => {
    if (signInInFlightRef.current) return;
    signInInFlightRef.current = true;
    setIsSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/cancelled-popup-request') {
        setAuthError(
          lang === 'ar'
            ? 'تم إلغاء نافذة تسجيل الدخول لأن هناك نافذة أخرى مفتوحة بالفعل. انتظر لحظة ثم اضغط مرة واحدة فقط أو افتح الرابط في تبويب مستقل.'
            : 'A sign-in popup is already open or was interrupted. Click once or open the app in a separate tab.',
        );
      } else if (code === 'auth/popup-blocked') {
        setAuthError(
          lang === 'ar'
            ? 'المتصفح منع نافذة تسجيل الدخول المنبثقة. اسمح بالنوافذ المنبثقة لهذا الموقع أو افتح التطبيق في تبويب جديد بالمتصفح.'
            : 'The browser blocked the sign-in popup. Allow popups or open the app in a new tab.',
        );
      } else if (code === 'auth/popup-closed-by-user') {
        setAuthError(
          lang === 'ar'
            ? 'تم إغلاق نافذة تسجيل الدخول قبل الإكمال. اضغط الزر مرة أخرى لإكمال الدخول.'
            : 'Sign-in popup was closed before completing. Click again to sign in.',
        );
      } else {
        setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    } finally {
      signInInFlightRef.current = false;
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const clearFeedback = () => {
    setStatusMessage('');
    setErrorMessage('');
  };

  const extractSingleFile = async (
    file: File,
    localId: string,
    presetOverride?: UploadPreset | null,
  ) => {
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/extract-document', {
        method: 'POST',
        body: formData,
      });
      const contentType = res.headers.get('content-type') || '';
      const rawBody = await res.text();
      let data: any = null;
      if (contentType.includes('application/json') || rawBody.trim().startsWith('{')) {
        try {
          data = JSON.parse(rawBody);
        } catch {
          data = null;
        }
      }
      if (!data) {
        let htmlErrMsg: string;
        if (res.status === 413) {
          htmlErrMsg =
            lang === 'ar'
              ? 'حجم الملف أكبر من الحد المسموح به على السيرفر (413). صغّر حجم الصورة أو ارفع الملف بصيغة أخف.'
              : 'File is too large for the server proxy (HTTP 413). Compress the image or upload a smaller file.';
        } else if (res.status === 502 || res.status === 503 || res.status === 504) {
          htmlErrMsg =
            lang === 'ar'
              ? `السيرفر استغرق وقتاً طويلاً أو يعيد التشغيل حالياً (خطأ ${res.status}). انتظر لحظة وأعد المحاولة.`
              : `The server timed out or is restarting (HTTP ${res.status}). Wait a moment and retry.`;
        } else if (res.status === 401 || res.status === 403) {
          htmlErrMsg =
            lang === 'ar'
              ? `انتهت جلسة الدخول للرابط أو تم حجب الكوكيز (خطأ ${res.status}). حدّث الصفحة أو استخدم رابط موقعك المباشر.`
              : `Session expired or cookies were blocked (HTTP ${res.status}). Refresh or open your direct app URL.`;
        } else {
          htmlErrMsg =
            lang === 'ar'
              ? `الرابط الحالي لم يصل إلى خدمة التحليل الخلفية (أرجع صفحة HTML — كود ${res.status}). تأكد أنك ترفع من رابط موقعك المباشر على Render أو رابط التطوير المباشر بعد عمل Refresh.`
              : `This URL did not reach the backend API (returned HTML, HTTP ${res.status}). Open the live Web Service or Development URL and refresh.`;
        }
        throw new Error(htmlErrMsg);
      }
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to analyze file.');
      }

      const effectivePreset = presetOverride ?? activePreset;
      const rawCategory = String(data.category || '').trim();
      const detectedCategory: UploadCategoryId =
        effectivePreset?.family ||
        (rawCategory.toLowerCase() === 'general' ? 'General' : toCanonicalFamily(rawCategory || 'SCX'));
      const detectedDocType = effectivePreset?.docType || data.docType || 'wiring_diagram';
      const detectedModel = effectivePreset?.modelCode || String(data.modelCode || '').trim();
      const detectedVariation = effectivePreset?.variation ?? String(data.variation || '').trim();
      const tags = Array.isArray(data.tags) ? data.tags : [];

      setQueue((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                status: 'ready',
                tagsInput: tags.join(', '),
                result: {
                  title: data.title || file.name.replace(/\.[^.]+$/, ''),
                  category: detectedCategory,
                  docType: detectedDocType,
                  modelCode: detectedModel,
                  variation: detectedVariation,
                  summary: data.summary || '',
                  tags,
                  extractedText: data.extractedText || '',
                  bomItems: Array.isArray(data.bomItems) ? data.bomItems : [],
                  sourceFileName: data.sourceFileName || file.name,
                  mimeType: data.mimeType || file.type || 'application/octet-stream',
                  fileUrl: data.fileUrl || '',
                },
              }
            : item,
        ),
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Extraction error.';
      const isNetworkErr =
        /failed to fetch|networkerror|load failed/i.test(rawMsg);
      const displayMsg = isNetworkErr
        ? lang === 'ar'
          ? 'انقطع الاتصال بالسيرفر أثناء تحليل الملف أو انتهت مهلة الطلب. تأكد من الإنترنت أو جرّب إعادة التحليل بعد لحظة (ولو على Render فقد يكون السيرفر يعيد التشغيل أو يصحو من السكون).'
          : 'Connection to the server was lost or timed out while analyzing the file. Check your internet and retry in a moment.'
        : rawMsg;
      setQueue((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                status: 'error',
                error: displayMsg,
              }
            : item,
        ),
      );
    }
  };

  // Accept 1 or MANY files at once and process sequentially to respect API limits
  const handleFilesSelected = async (
    fileList: FileList | File[],
    presetOverride?: UploadPreset | null,
  ) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    clearFeedback();
    const effectivePreset = presetOverride ?? pendingPresetRef.current ?? activePreset;
    pendingPresetRef.current = null;

    const newItems: { file: File; localId: string }[] = files.map((file, idx) => ({
      file,
      localId: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
    }));

    setQueue((prev) => [
      ...newItems.map(({ file, localId }) => ({
        localId,
        fileName: file.name,
        status: 'analyzing' as const,
        tagsInput: '',
        expanded: false,
      })),
      ...prev,
    ]);

    setTimeout(() => {
      queueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);

    for (const { file, localId } of newItems) {
      await extractSingleFile(file, localId, effectivePreset);
    }
  };

  const updateQueueResult = (localId: string, patch: Partial<ExtractionResult>) => {
    setQueue((prev) =>
      prev.map((item) =>
        item.localId === localId && item.result
          ? { ...item, result: { ...item.result, ...patch } }
          : item,
      ),
    );
  };

  const updateQueueBomRow = (
    localId: string,
    rowIdx: number,
    field: keyof ExtractedBomDraft,
    value: string,
  ) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.localId !== localId || !item.result) return item;
        const nextRows = item.result.bomItems.map((r, i) =>
          i === rowIdx ? { ...r, [field]: value } : r,
        );
        return { ...item, result: { ...item.result, bomItems: nextRows } };
      }),
    );
  };

  const addQueueBomRow = (localId: string) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.localId !== localId || !item.result) return item;
        return {
          ...item,
          result: {
            ...item.result,
            bomItems: [
              ...item.result.bomItems,
              {
                partNumber: '',
                description: '',
                specification: '',
                manufacturer: '',
                qty: '1',
                unit: 'PCS',
                referenceTag: '',
              },
            ],
          },
        };
      }),
    );
  };

  const removeQueueBomRow = (localId: string, rowIdx: number) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.localId !== localId || !item.result) return item;
        return {
          ...item,
          result: {
            ...item.result,
            bomItems: item.result.bomItems.filter((_, i) => i !== rowIdx),
          },
        };
      }),
    );
  };

  const publishQueueItem = async (item: BulkQueueItem): Promise<boolean> => {
    if (!user || !item.result) return false;
    setQueue((prev) =>
      prev.map((q) => (q.localId === item.localId ? { ...q, status: 'publishing', error: undefined } : q)),
    );
    try {
      await createKbDocWithBom({
        uid: user.uid,
        title: item.result.title,
        category: item.result.category,
        docType: item.result.docType,
        modelCode: item.result.modelCode,
        variation: item.result.variation,
        summary: item.result.summary,
        extractedText: item.result.extractedText,
        sourceFileName: item.result.sourceFileName,
        mimeType: item.result.mimeType,
        fileUrl: item.result.fileUrl,
        tags: item.tagsInput.split(',').map((s) => s.trim()).filter(Boolean),
        bomItems: item.result.bomItems,
      });
      setQueue((prev) =>
        prev.map((q) => (q.localId === item.localId ? { ...q, status: 'published' } : q)),
      );
      return true;
    } catch (err) {
      setQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId
            ? {
                ...q,
                status: 'error',
                error: err instanceof Error ? err.message : 'Failed to save.',
              }
            : q,
        ),
      );
      return false;
    }
  };

  const handlePublishSingle = async (item: BulkQueueItem) => {
    if (!item.result) return;
    clearFeedback();
    const ok = await publishQueueItem(item);
    if (ok) {
      await onRefresh();
      const targetLabel =
        item.result.category === 'General'
          ? formatCategory('General', lang)
          : `${item.result.category}${item.result.modelCode ? ` / ${item.result.modelCode}` : ''}`;
      setStatusMessage(
        lang === 'ar'
          ? `تم حفظ ونشر "${item.result.title}" بنجاح داخل ${targetLabel}.`
          : `Saved and published "${item.result.title}" under ${targetLabel}.`,
      );
    } else {
      setErrorMessage(
        lang === 'ar'
          ? `تعذّر حفظ "${item.fileName}". راجع رسالة الخطأ بالأسفل ثم أعد المحاولة.`
          : `Failed to save "${item.fileName}". Check the error below and retry.`,
      );
    }
  };

  const handlePublishAllReady = async () => {
    const readyItems = queue.filter((q) => q.status === 'ready' && q.result);
    if (readyItems.length === 0) return;
    clearFeedback();
    setIsPublishingAll(true);
    let okCount = 0;
    for (const item of readyItems) {
      const ok = await publishQueueItem(item);
      if (ok) okCount += 1;
    }
    setIsPublishingAll(false);
    await onRefresh();
    if (okCount > 0) {
      setStatusMessage(
        lang === 'ar'
          ? `تم توزيع وحفظ ${okCount} ملف تلقائياً داخل الماكينات والموديلات الخاصة بها.`
          : `Auto-sorted and published ${okCount} file(s) into their matching equipment models.`,
      );
    }
  };

  const parsedBomPreview = parseDelimitedBom(bomRawText);

  const handleSavePastedBom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    clearFeedback();
    if (!bomTitle.trim()) {
      setErrorMessage(lang === 'ar' ? 'يرجى إدخال عنوان جدول الـ BOM.' : 'Please enter a title.');
      return;
    }
    if (parsedBomPreview.length === 0) {
      setErrorMessage(
        lang === 'ar'
          ? 'لم يتم التعرف على صفوف BOM. الصق البيانات مفصولة بفاصلة أو Tab من Excel.'
          : 'No valid BOM rows detected. Paste CSV or Excel tab-separated rows.',
      );
      return;
    }
    setIsSaving(true);
    try {
      const mdTable = [
        '| Part Number | Description | Specification | Manufacturer | Qty | Unit | Ref Tag |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...parsedBomPreview.map(
          (r) =>
            `| ${r.partNumber} | ${r.description} | ${r.specification} | ${r.manufacturer} | ${r.qty} | ${r.unit} | ${r.referenceTag} |`,
        ),
      ].join('\n');

      await createKbDocWithBom({
        uid: user.uid,
        title: bomTitle.trim(),
        category: bomCategory,
        docType: 'bom',
        modelCode: bomModel.trim(),
        variation: bomVariation.trim(),
        summary: `Bill of Materials containing ${parsedBomPreview.length} structured line items.`,
        extractedText: mdTable,
        sourceFileName: 'pasted-bom.csv',
        mimeType: 'text/csv',
        fileUrl: '',
        tags: ['BOM', bomCategory, bomModel.trim()].filter(Boolean),
        bomItems: parsedBomPreview,
      });
      setBomRawText('');
      setBomTitle('');
      setBomModel('');
      setBomVariation('');
      setStatusMessage(
        lang === 'ar'
          ? `تم حفظ ${parsedBomPreview.length} بند BOM بنجاح.`
          : `Published ${parsedBomPreview.length} BOM line items.`,
      );
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save BOM table.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveManualNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    clearFeedback();
    if (!noteTitle.trim() || !noteContent.trim()) {
      setErrorMessage(
        lang === 'ar'
          ? 'يرجى كتابة العنوان والمحتوى الفني.'
          : 'Please enter both title and technical content.',
      );
      return;
    }
    setIsSaving(true);
    try {
      await createKbDocWithBom({
        uid: user.uid,
        title: noteTitle.trim(),
        category: noteCategory,
        docType: noteDocType,
        modelCode: noteModel.trim(),
        variation: noteVariation.trim(),
        summary: noteSummary.trim() || noteContent.trim().slice(0, 220),
        extractedText: noteContent.trim(),
        sourceFileName: 'manual-entry.md',
        mimeType: 'text/markdown',
        fileUrl: '',
        tags: noteTags.split(',').map((s) => s.trim()).filter(Boolean),
        bomItems: [],
      });
      setNoteTitle('');
      setNoteModel('');
      setNoteVariation('');
      setNoteSummary('');
      setNoteTags('');
      setNoteContent('');
      setStatusMessage(
        lang === 'ar'
          ? 'تم نشر الملاحظة الفنية في قاعدة البيانات.'
          : 'Technical note published to knowledge base.',
      );
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save note.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoadStarterKit = async () => {
    if (!user) return;
    clearFeedback();
    setIsSaving(true);
    try {
      await createKbDocWithBom({
        uid: user.uid,
        title: 'SCX 3006 — Sample Wiring Diagram Schedule',
        category: 'SCX',
        docType: 'wiring_diagram',
        modelCode: '3006',
        summary:
          'Sample reference schedule for SCX 3006 showing typical 24VAC power, DO/DI fan feedback, 2-way valve AO, and sensors.',
        extractedText: [
          '### SCX 3006 Sample Terminal Schedule',
          '| Terminal | Type | Signal | Connected Field Device | Notes |',
          '| --- | --- | --- | --- | --- |',
          '| G / G0 | PWR | 24VAC | Control Transformer T1 | 100VA Class 2 |',
          '| DO1 | DO | Relay 24VAC | Supply Fan Contactor K1 (A1) | Enable interlock via smoke detector |',
          '| DI1 | DI | Dry Contact | Supply Fan Status Relay | Aux contact NO |',
          '| AO1 | AO | 0-10VDC | CHW 2-Way Valve Actuator | Proportional cooling control |',
          '| AI1 | AI | NTC 10kΩ | Supply Air Temp Sensor | Duct probe |',
        ].join('\n'),
        sourceFileName: 'starter-scx-3006.md',
        mimeType: 'text/markdown',
        fileUrl: '',
        tags: ['SCX', '3006', 'Wiring', 'Template'],
        bomItems: [
          {
            partNumber: 'SCX-3006-CTRL',
            description: 'SCX 3006 Main Controller (Template)',
            specification: '24VAC, Modbus RTU',
            manufacturer: 'Delta DCM',
            qty: '1',
            unit: 'PCS',
            referenceTag: 'U1',
          },
        ],
      });
      await createKbDocWithBom({
        uid: user.uid,
        title: 'SCX 4006 — Sample Reference BOM',
        category: 'SCX',
        docType: 'bom',
        modelCode: '4006',
        summary: 'Starter BOM template for SCX 4006.',
        extractedText: '### SCX 4006 Sample BOM Notes\n- Starter reference template.',
        sourceFileName: 'starter-scx-4006-bom.md',
        mimeType: 'text/markdown',
        fileUrl: '',
        tags: ['SCX', '4006', 'BOM', 'Template'],
        bomItems: [
          {
            partNumber: 'SCX-4006-CTRL',
            description: 'SCX 4006 Controller (Template)',
            specification: '24VAC, DIN-rail mount',
            manufacturer: 'Delta DCM',
            qty: '1',
            unit: 'PCS',
            referenceTag: 'U1',
          },
        ],
      });
      setStatusMessage(
        lang === 'ar'
          ? 'تم تحميل ملفات مرجعية للتجربة داخل SCX 3006 و 4006.'
          : 'Starter reference templates added under SCX 3006 and 4006.',
      );
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load starter kit.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleStatus = async (doc: KbDoc) => {
    setBusyDocId(doc.id);
    clearFeedback();
    try {
      await updateKbDocStatus(doc.id, doc.status === 'active' ? 'archived' : 'active');
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update status.');
    } finally {
      setBusyDocId(null);
    }
  };

  const handleDelete = async (doc: KbDoc) => {
    if (!window.confirm(t.confirmDelete)) return;
    setBusyDocId(doc.id);
    clearFeedback();
    try {
      await deleteKbDocAndBom(doc.id);
      await onRefresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete document.');
    } finally {
      setBusyDocId(null);
    }
  };

  const duplicateDocIds = React.useMemo(() => findDuplicateDocIds(adminDocs), [adminDocs]);
  const existingDocKeys = React.useMemo(
    () => new Set(adminDocs.map((d) => getDocDedupKey(d))),
    [adminDocs],
  );

  const handleRemoveDuplicates = async () => {
    const idsToDelete = Array.from(duplicateDocIds);
    if (idsToDelete.length === 0) return;
    const confirmMsg =
      lang === 'ar'
        ? `سيتم حذف ${idsToDelete.length} مستند مكرر والاحتفاظ تلقائياً بأفضل نسخة (الأكثر بنود BOM والأحدث). هل تريد المتابعة؟`
        : `Delete ${idsToDelete.length} duplicate document(s) and keep the best copy (most BOM rows / newest)?`;
    if (!window.confirm(confirmMsg)) return;
    setIsCleaningDuplicates(true);
    clearFeedback();
    let deleted = 0;
    try {
      for (const id of idsToDelete) {
        await deleteKbDocAndBom(id);
        deleted += 1;
      }
      await onRefresh();
      setStatusMessage(
        lang === 'ar'
          ? `تم تنظيف وحذف ${deleted} مستند مكرر بنجاح.`
          : `Removed ${deleted} duplicate document(s).`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to clean up duplicate documents.',
      );
    } finally {
      setIsCleaningDuplicates(false);
    }
  };

  const readyCount = queue.filter((q) => q.status === 'ready').length;
  const analyzingCount = queue.filter((q) => q.status === 'analyzing').length;
  const publishedCount = queue.filter((q) => q.status === 'published').length;

  if (!authReady) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-20 text-center text-sm text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
        {lang === 'ar' ? 'جارٍ التحقق من الجلسة...' : 'Checking session...'}
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16">
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <img
            src="/assets/aistudio/DCM_Logo-00_85d067ad.png"
            alt="Delta DCM Logo"
            referrerPolicy="no-referrer"
            className="h-12 w-auto object-contain mx-auto mb-2"
          />
          <h1 className="text-xl font-bold text-slate-900">{t.signInHeading}</h1>
          <p className="text-sm text-slate-600 leading-relaxed">{t.signInDesc}</p>
          <p className="text-xs font-mono text-slate-500" dir="ltr">
            Admin: {PRIMARY_ADMIN_EMAIL}
          </p>
          {authError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
              {authError}
            </p>
          )}
          <div className="pt-2 space-y-3">
            <button
              type="button"
              disabled={isSigningIn}
              onClick={handleSignIn}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#1b2b6e] text-white text-sm font-medium hover:bg-[#142052] disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
            >
              {isSigningIn && <Loader2 className="w-4 h-4 animate-spin" />}
              {isSigningIn
                ? lang === 'ar'
                  ? 'جارٍ فتح نافذة Google...'
                  : 'Opening Google sign-in...'
                : t.signInBtn}
            </button>
            <p className="text-xs text-slate-500">
              {lang === 'ar'
                ? 'إذا لم تظهر نافذة Google داخل المعاينة، '
                : 'If the Google popup is blocked inside the preview, '}
              <a
                href={typeof window !== 'undefined' ? window.location.href : '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#1b2b6e] hover:underline font-medium"
              >
                {lang === 'ar' ? 'افتح التطبيق في تبويب جديد' : 'open the app in a new tab'}
              </a>
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16">
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-slate-900">{t.notAdminTitle}</h1>
          <p className="text-sm text-slate-600 leading-relaxed">{t.notAdminDesc}</p>
          <p className="text-xs font-mono text-slate-500" dir="ltr">
            {user.email}
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="w-4 h-4" />
            {t.signOutBtn}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight mb-1">
            {t.adminTitle}
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl">{t.adminSub}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setTab('analytics');
              clearFeedback();
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1b2b6e] text-white text-xs font-semibold hover:bg-[#142052] whitespace-nowrap transition-colors"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            {lang === 'ar' ? 'إحصائيات الزوار والـ Gmail' : 'Visitors & Gmail'}
          </button>
          {adminDocs.length === 0 && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleLoadStarterKit}
              className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {t.loadSampleBtn}
            </button>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            {t.signOutBtn}
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {statusMessage && (
        <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm rounded-lg px-4 py-3">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="bg-red-50 border border-red-200 text-red-900 text-sm rounded-lg px-4 py-3">
          {errorMessage}
        </div>
      )}

      {/* Mode Switch Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit max-w-full overflow-x-auto">
        <button
          type="button"
          onClick={() => {
            setTab('upload');
            clearFeedback();
          }}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            tab === 'upload'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Upload className="w-3.5 h-3.5" />
          {lang === 'ar' ? 'رفع جماعي ذكي (كل الوايرنج)' : 'Bulk Smart Upload'}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('paste_bom');
            clearFeedback();
          }}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            tab === 'paste_bom'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
          {t.tabPasteBom}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('manual');
            clearFeedback();
          }}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            tab === 'manual'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          {t.tabManualNote}
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('analytics');
            clearFeedback();
          }}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
            tab === 'analytics'
              ? 'bg-white text-[#1b2b6e] shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          {lang === 'ar' ? 'إحصائيات الزوار' : 'Visitor Analytics'}
        </button>
      </div>

      {/* Tab 1: Multi-File Bulk Smart Wiring Upload & Auto-Routing */}
      {tab === 'upload' && (
        <div className="space-y-6">
          {/* Quick General Excel Preset Strip */}
          {!activePreset && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3">
              <div className="text-xs text-slate-600">
                <strong className="text-slate-900 font-semibold">
                  {lang === 'ar'
                    ? 'عايز ترفع ملفات Excel كبيانات عامة لكل المكن؟'
                    : 'Uploading General Excel data for all equipment?'}
                </strong>{' '}
                {lang === 'ar'
                  ? 'اضغط هنا لتوجيه كل ملف Excel أو PDF ترفعه تحت قسم البيانات العامة (General).'
                  : 'Click here to route uploaded Excel or PDF files directly under General Data.'}
              </div>
              <button
                type="button"
                onClick={() => {
                  const generalPreset: UploadPreset = {
                    family: 'General',
                    docType: 'datasheet',
                    modelCode: '',
                    variation: '',
                  };
                  pendingPresetRef.current = generalPreset;
                  setActivePreset(generalPreset);
                  fileInputRef.current?.click();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1e6b34] text-white text-xs font-medium hover:bg-[#175529] whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {lang === 'ar' ? 'رفع Excel / بيانات عامة' : 'Upload General Excel'}
              </button>
            </div>
          )}

          {/* Active Preset Notice */}
          {activePreset && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100 border border-slate-200 rounded-lg px-4 py-2.5 text-xs text-slate-700">
              <span>
                {lang === 'ar' ? 'التوجيه المسبق:' : 'Preset target:'}{' '}
                <strong className="font-mono text-slate-900" dir="ltr">
                  {activePreset.family === 'General'
                    ? formatCategory('General', lang)
                    : `${activePreset.family}${activePreset.modelCode ? ` / ${activePreset.modelCode}` : ''}`}
                </strong>
                {activePreset.docType && ` · ${formatDocType(activePreset.docType, lang)}`}
                {activePreset.variation && ` · ${formatVariation(activePreset.variation, lang)}`}
              </span>
              <button
                type="button"
                onClick={() => setActivePreset(null)}
                className="text-sky-700 hover:underline font-medium"
              >
                {lang === 'ar'
                  ? 'إلغاء (دع الذكاء الاصطناعي يوزع تلقائياً)'
                  : 'Clear (auto-route each file)'}
              </button>
            </div>
          )}

          {/* Multi-file Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files?.length) {
                handleFilesSelected(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors ${
              isDragging
                ? 'border-[#1b2b6e] bg-slate-100'
                : 'border-slate-300 bg-white hover:border-[#1b2b6e]/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".png,.jpg,.jpeg,.webp,.pdf,.xlsx,.xls,.xlsm,.csv,.tsv,.txt,.md,.json"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  handleFilesSelected(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <div className="space-y-2">
              <Upload className="w-8 h-8 text-[#1b2b6e] mx-auto" />
              <p className="text-sm font-semibold text-slate-900">
                {lang === 'ar'
                  ? 'ارفع ملفاً واحداً أو كل ملفات الـ Wiring معاً (دفعة واحدة)'
                  : 'Drop one or ALL wiring diagrams & BOM files together'}
              </p>
              <p className="text-xs text-slate-500 max-w-xl mx-auto">
                {lang === 'ar'
                  ? 'سيقرأ الذكاء الاصطناعي كل مخطط تلقائياً ويحدد نوع الماكينة (SCX, CHX, CHW, UW, UX, Fan Coil, AHU, UCEH) والموديل (مثل 3006 أو 4006) ويضع كل ملف في مكانه.'
                  : 'Each file is read automatically to detect its Equipment Family (SCX, CHX, CHW, UW, UX, Fan Coil, AHU, UCEH) and exact Model Code (e.g. 3006, 4006).'}
              </p>
              <p className="text-[11px] text-slate-400">{t.dropzoneFormats}</p>
            </div>
          </div>

          {/* Bulk Auto-Sort Review Queue */}
          {queue.length > 0 && (
            <div ref={queueRef} className="bg-white border-2 border-[#1b2b6e]/25 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-700 space-x-2 rtl:space-x-reverse tabular-nums">
                  <strong className="text-sm text-slate-900">
                    {lang === 'ar' ? 'قائمة التوزيع التلقائي' : 'Auto-Routing Queue'}
                  </strong>
                  <span aria-hidden="true">·</span>
                  <span>
                    {analyzingCount > 0
                      ? lang === 'ar'
                        ? `جارٍ تحليل ${analyzingCount}...`
                        : `Analyzing ${analyzingCount}...`
                      : lang === 'ar'
                        ? `${readyCount} جاهز للنشر`
                        : `${readyCount} ready`}
                  </span>
                  {publishedCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-700 font-medium">
                        {publishedCount} {lang === 'ar' ? 'تم حفظه' : 'published'}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {publishedCount > 0 && analyzingCount === 0 && readyCount === 0 && (
                    <button
                      type="button"
                      onClick={() => setQueue([])}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      {lang === 'ar' ? 'مسح القائمة' : 'Clear List'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readyCount === 0 || isPublishingAll}
                    onClick={handlePublishAllReady}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1e6b34] text-white text-xs font-medium hover:bg-[#175529] disabled:opacity-40 whitespace-nowrap"
                  >
                    {isPublishingAll && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {lang === 'ar'
                      ? `توزيع وحفظ الكل (${readyCount})`
                      : `Auto-Assign & Publish All (${readyCount})`}
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-200">
                {queue.map((item) => {
                  const res = item.result;
                  const isImg = res?.mimeType.startsWith('image/') && Boolean(res.fileUrl);

                  return (
                    <div key={item.localId} className="p-4 space-y-4">
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                          {isImg && res ? (
                            <img
                              src={res.fileUrl}
                              alt={res.title}
                              referrerPolicy="no-referrer"
                              className="w-12 h-12 rounded border border-slate-200 object-cover bg-slate-100 shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded border border-slate-200 bg-slate-100 flex items-center justify-center text-[10px] font-mono text-slate-500 shrink-0">
                              {item.fileName.split('.').pop()?.toUpperCase() || 'FILE'}
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            {res ? (
                              <input
                                type="text"
                                value={res.title}
                                disabled={item.status === 'published'}
                                onChange={(e) =>
                                  updateQueueResult(item.localId, { title: e.target.value })
                                }
                                className="w-full max-w-md px-2 py-1 text-sm font-semibold text-slate-900 border border-transparent hover:border-slate-300 focus:border-[#1b2b6e] focus:outline-none rounded disabled:bg-transparent"
                              />
                            ) : (
                              <p className="text-sm font-medium text-slate-800 truncate" dir="ltr">
                                {item.fileName}
                              </p>
                            )}
                            <p className="text-xs text-slate-500 font-mono truncate px-2" dir="ltr">
                              {item.fileName}
                              {res && res.bomItems.length > 0 && ` · ${res.bomItems.length} BOM rows`}
                            </p>
                            {res &&
                              item.status !== 'published' &&
                              existingDocKeys.has(getDocDedupKey(res)) && (
                                <p className="text-[11px] font-medium text-amber-700 px-2 mt-0.5">
                                  {lang === 'ar'
                                    ? 'تنبيه: يوجد مستند بنفس الاسم والموديل محفوظ بالفعل'
                                    : 'Note: A document with this title & model already exists'}
                                </p>
                              )}
                          </div>
                        </div>

                        {/* Routing Controls (Editable!) */}
                        {item.status === 'analyzing' ? (
                          <div className="inline-flex items-center gap-2 text-xs text-slate-600 shrink-0">
                            <Loader2 className="w-4 h-4 animate-spin text-[#1b2b6e]" />
                            {t.analyzing}
                          </div>
                        ) : item.status === 'error' ? (
                          <div className="flex items-start gap-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 max-w-md">
                            <span className="leading-relaxed break-words">{item.error}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setQueue((prev) => prev.filter((q) => q.localId !== item.localId))
                              }
                              className="p-1 text-red-400 hover:text-red-700 shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : res ? (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <select
                              value={res.category}
                              disabled={item.status === 'published'}
                              onChange={(e) =>
                                updateQueueResult(item.localId, {
                                  category: e.target.value as UploadCategoryId,
                                })
                              }
                              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:border-[#1b2b6e] disabled:bg-slate-50"
                            >
                              {UPLOAD_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {formatCategory(c, lang)}
                                </option>
                              ))}
                            </select>

                            <input
                              type="text"
                              list={`qmodel_${item.localId}`}
                              value={res.modelCode}
                              disabled={item.status === 'published'}
                              onChange={(e) =>
                                updateQueueResult(item.localId, { modelCode: e.target.value })
                              }
                              placeholder={lang === 'ar' ? 'الموديل (3006)' : 'Model (3006)'}
                              className="w-28 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1b2b6e] disabled:bg-slate-50"
                              dir="ltr"
                            />
                            <datalist id={`qmodel_${item.localId}`}>
                              {suggestedModelsForFamily(res.category).map((m) => (
                                <option key={m} value={m} />
                              ))}
                            </datalist>

                            <select
                              value={res.docType}
                              disabled={item.status === 'published'}
                              onChange={(e) =>
                                updateQueueResult(item.localId, {
                                  docType: e.target.value as KbDocType,
                                })
                              }
                              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:border-[#1b2b6e] disabled:bg-slate-50"
                            >
                              {KB_DOC_TYPES.map((dt) => (
                                <option key={dt.value} value={dt.value}>
                                  {lang === 'ar' ? dt.labelAr : dt.labelEn}
                                </option>
                              ))}
                            </select>

                            <input
                              type="text"
                              list={`qvar_${item.localId}`}
                              value={res.variation || ''}
                              disabled={item.status === 'published'}
                              onChange={(e) =>
                                updateQueueResult(item.localId, { variation: e.target.value })
                              }
                              placeholder={
                                lang === 'ar' ? 'Variation (كوندنسر...)' : 'Variation (Condenser...)'
                              }
                              title={t.fieldVariation}
                              className="w-48 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#1b2b6e] disabled:bg-slate-50"
                            />
                            <datalist id={`qvar_${item.localId}`}>
                              {VARIATION_PRESETS.map((vp) => (
                                <option key={vp.value} value={vp.value}>
                                  {lang === 'ar' ? vp.labelAr : vp.labelEn}
                                </option>
                              ))}
                            </datalist>

                            {item.status === 'published' ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 px-2">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {lang === 'ar' ? 'تم الحفظ' : 'Saved'}
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={item.status === 'publishing'}
                                  onClick={() => handlePublishSingle(item)}
                                  className="px-3.5 py-1.5 rounded-md bg-[#1e6b34] text-white text-xs font-medium hover:bg-[#175529] disabled:opacity-50 whitespace-nowrap"
                                >
                                  {item.status === 'publishing'
                                    ? lang === 'ar'
                                      ? 'جارٍ الحفظ...'
                                      : 'Saving...'
                                    : lang === 'ar'
                                      ? 'حفظ ونشر'
                                      : 'Save & Publish'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setQueue((prev) =>
                                      prev.map((q) =>
                                        q.localId === item.localId
                                          ? { ...q, expanded: !q.expanded }
                                          : q,
                                      ),
                                    )
                                  }
                                  className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                                  title={lang === 'ar' ? 'تعديل التفاصيل' : 'Edit details'}
                                >
                                  {item.expanded ? (
                                    <ChevronUp className="w-4 h-4" />
                                  ) : (
                                    <ChevronDown className="w-4 h-4" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setQueue((prev) =>
                                      prev.filter((q) => q.localId !== item.localId),
                                    )
                                  }
                                  className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>

                      {/* Expandable Full Details & Extracted BOM Editor */}
                      {item.expanded && res && item.status !== 'published' && (
                        <div className="pt-3 border-t border-slate-100 space-y-4 bg-slate-50/60 p-4 rounded-lg">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <label className="block space-y-1">
                              <span className="text-xs font-medium text-slate-700">
                                {t.fieldSummary}
                              </span>
                              <textarea
                                rows={2}
                                value={res.summary}
                                onChange={(e) =>
                                  updateQueueResult(item.localId, { summary: e.target.value })
                                }
                                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg dir-auto"
                              />
                            </label>
                            <label className="block space-y-1">
                              <span className="text-xs font-medium text-slate-700">
                                {t.fieldTags}
                              </span>
                              <input
                                type="text"
                                value={item.tagsInput}
                                onChange={(e) =>
                                  setQueue((prev) =>
                                    prev.map((q) =>
                                      q.localId === item.localId
                                        ? { ...q, tagsInput: e.target.value }
                                        : q,
                                    ),
                                  )
                                }
                                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                                dir="ltr"
                              />
                            </label>
                          </div>

                          <label className="block space-y-1">
                            <span className="text-xs font-medium text-slate-700">
                              {t.fieldContent}
                            </span>
                            <textarea
                              rows={6}
                              value={res.extractedText}
                              onChange={(e) =>
                                updateQueueResult(item.localId, { extractedText: e.target.value })
                              }
                              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                              dir="ltr"
                            />
                          </label>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-slate-700">
                                {t.extractedBomCount}:{' '}
                                <span className="tabular-nums">{res.bomItems.length}</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => addQueueBomRow(item.localId)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1b2b6e]"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                {lang === 'ar' ? 'إضافة صف' : 'Add Row'}
                              </button>
                            </div>
                            {res.bomItems.length > 0 && (
                              <div className="border border-slate-200 rounded-lg overflow-x-auto bg-white">
                                <table className="w-full text-xs">
                                  <tbody>
                                    {res.bomItems.map((row, idx) => (
                                      <tr key={idx} className="border-b border-slate-100 last:border-0">
                                        <td className="p-1.5">
                                          <input
                                            value={row.partNumber}
                                            onChange={(e) =>
                                              updateQueueBomRow(
                                                item.localId,
                                                idx,
                                                'partNumber',
                                                e.target.value,
                                              )
                                            }
                                            className="w-28 px-2 py-1 border border-slate-200 rounded font-mono"
                                            dir="ltr"
                                          />
                                        </td>
                                        <td className="p-1.5">
                                          <input
                                            value={row.description}
                                            onChange={(e) =>
                                              updateQueueBomRow(
                                                item.localId,
                                                idx,
                                                'description',
                                                e.target.value,
                                              )
                                            }
                                            className="w-40 px-2 py-1 border border-slate-200 rounded"
                                          />
                                        </td>
                                        <td className="p-1.5">
                                          <input
                                            value={row.qty}
                                            onChange={(e) =>
                                              updateQueueBomRow(
                                                item.localId,
                                                idx,
                                                'qty',
                                                e.target.value,
                                              )
                                            }
                                            className="w-14 px-2 py-1 border border-slate-200 rounded font-mono"
                                            dir="ltr"
                                          />
                                        </td>
                                        <td className="p-1.5">
                                          <button
                                            type="button"
                                            onClick={() => removeQueueBomRow(item.localId, idx)}
                                            className="p-1 text-slate-400 hover:text-red-600"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Paste Excel / CSV BOM */}
      {tab === 'paste_bom' && (
        <form
          onSubmit={handleSavePastedBom}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldTitle}</span>
              <input
                type="text"
                required
                value={bomTitle}
                onChange={(e) => setBomTitle(e.target.value)}
                placeholder="SCX 3006 BOM"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldCategory}</span>
              <select
                value={bomCategory}
                onChange={(e) => setBomCategory(e.target.value as UploadCategoryId)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1b2b6e]"
              >
                {UPLOAD_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {formatCategory(c, lang)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldModel}</span>
              <input
                type="text"
                list="bom-models-list"
                value={bomModel}
                onChange={(e) => setBomModel(e.target.value)}
                placeholder="3006"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
                dir="ltr"
              />
              <datalist id="bom-models-list">
                {suggestedModelsForFamily(bomCategory).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldVariation}</span>
              <input
                type="text"
                list="bom-variations-list"
                value={bomVariation}
                onChange={(e) => setBomVariation(e.target.value)}
                placeholder={lang === 'ar' ? 'كوندنسر + هوت جاز...' : 'Condenser + Hot Gas...'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
              />
              <datalist id="bom-variations-list">
                {VARIATION_PRESETS.map((vp) => (
                  <option key={vp.value} value={vp.value}>
                    {lang === 'ar' ? vp.labelAr : vp.labelEn}
                  </option>
                ))}
              </datalist>
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              {lang === 'ar'
                ? 'الصق صفوف Excel أو CSV هنا (Part Number, Description, Specification, Manufacturer, Qty, Unit, Ref Tag)'
                : 'Paste Excel / Google Sheets or CSV rows here'}
            </span>
            <textarea
              rows={7}
              value={bomRawText}
              onChange={(e) => setBomRawText(e.target.value)}
              placeholder={`Part Number,Description,Specification,Manufacturer,Qty,Unit,Ref Tag\nMCB-C16,Circuit Breaker 1P,16A Curve C 6kA,Schneider,2,PCS,QF1/QF2`}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
              dir="ltr"
            />
          </label>

          {parsedBomPreview.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-700">
                <span className="tabular-nums">{parsedBomPreview.length}</span>{' '}
                {lang === 'ar' ? 'صف جاهز للحفظ' : 'rows ready to publish'}
              </div>
              <table className="w-full text-xs">
                <tbody>
                  {parsedBomPreview.slice(0, 8).map((r, i) => (
                    <tr key={i} className="border-b border-slate-100 last:border-0">
                      <td className="py-1.5 px-3 font-mono text-slate-900" dir="ltr">{r.partNumber}</td>
                      <td className="py-1.5 px-3 text-slate-700">{r.description}</td>
                      <td className="py-1.5 px-3 text-slate-500">{r.specification || '—'}</td>
                      <td className="py-1.5 px-3 text-slate-600">{r.manufacturer || '—'}</td>
                      <td className="py-1.5 px-3 text-end font-mono tabular-nums" dir="ltr">
                        {r.qty} {r.unit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isSaving || parsedBomPreview.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1b2b6e] text-white text-xs font-medium hover:bg-[#142052] disabled:opacity-50"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t.saveToDb}
            </button>
          </div>
        </form>
      )}

      {/* Tab 3: Manual Engineering Note */}
      {tab === 'manual' && (
        <form
          onSubmit={handleSaveManualNote}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldTitle}</span>
              <input
                type="text"
                required
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldModel}</span>
              <input
                type="text"
                list="note-models-list"
                value={noteModel}
                onChange={(e) => setNoteModel(e.target.value)}
                placeholder="3006"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
                dir="ltr"
              />
              <datalist id="note-models-list">
                {suggestedModelsForFamily(noteCategory).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldCategory}</span>
              <select
                value={noteCategory}
                onChange={(e) => setNoteCategory(e.target.value as UploadCategoryId)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1b2b6e]"
              >
                {UPLOAD_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {formatCategory(c, lang)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldDocType}</span>
              <select
                value={noteDocType}
                onChange={(e) => setNoteDocType(e.target.value as KbDocType)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1b2b6e]"
              >
                {KB_DOC_TYPES.map((dt) => (
                  <option key={dt.value} value={dt.value}>
                    {lang === 'ar' ? dt.labelAr : dt.labelEn}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldVariation}</span>
              <input
                type="text"
                list="note-variations-list"
                value={noteVariation}
                onChange={(e) => setNoteVariation(e.target.value)}
                placeholder={lang === 'ar' ? 'كوندنسر + هوت جاز...' : 'Condenser + Hot Gas...'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
              />
              <datalist id="note-variations-list">
                {VARIATION_PRESETS.map((vp) => (
                  <option key={vp.value} value={vp.value}>
                    {lang === 'ar' ? vp.labelAr : vp.labelEn}
                  </option>
                ))}
              </datalist>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{t.fieldTags}</span>
              <input
                type="text"
                value={noteTags}
                onChange={(e) => setNoteTags(e.target.value)}
                placeholder="SCX, 3006, Wiring"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e]"
                dir="ltr"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">{t.fieldSummary}</span>
            <input
              type="text"
              value={noteSummary}
              onChange={(e) => setNoteSummary(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e] dir-auto"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">{t.fieldContent}</span>
            <textarea
              required
              rows={7}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#1b2b6e] dir-auto"
            />
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1b2b6e] text-white text-xs font-medium hover:bg-[#142052] disabled:opacity-50"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {t.saveToDb}
            </button>
          </div>
        </form>
      )}

      {/* Tab 4: Private Admin Visitor & Gmail Analytics */}
      {tab === 'analytics' && <VisitorAnalyticsPanel lang={lang} />}

      {/* Existing Saved Documents Management Table */}
      <div className="space-y-3 pt-4 border-t border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            {t.manageTitle} (<span className="tabular-nums">{adminDocs.length}</span>)
          </h2>

          {duplicateDocIds.size > 0 && (
            <button
              type="button"
              disabled={isCleaningDuplicates}
              onClick={handleRemoveDuplicates}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700 disabled:opacity-50 whitespace-nowrap"
            >
              {isCleaningDuplicates ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              {lang === 'ar'
                ? `حذف المكرر تلقائياً (${duplicateDocIds.size})`
                : `Remove Duplicates (${duplicateDocIds.size})`}
            </button>
          )}
        </div>

        {adminDocs.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">{t.emptyDbTitle}</p>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 text-start font-semibold">{t.fieldTitle}</th>
                  <th className="py-2.5 px-4 text-start font-semibold">{t.fieldCategory}</th>
                  <th className="py-2.5 px-4 text-start font-semibold">
                    {lang === 'ar' ? 'الموديل' : 'Model'}
                  </th>
                  <th className="py-2.5 px-4 text-start font-semibold">{t.fieldDocType}</th>
                  <th className="py-2.5 px-4 text-start font-semibold">{t.colVariation}</th>
                  <th className="py-2.5 px-4 text-end font-semibold">BOM</th>
                  <th className="py-2.5 px-4 text-start font-semibold">
                    {lang === 'ar' ? 'الحالة' : 'Status'}
                  </th>
                  <th className="py-2.5 px-4 text-end font-semibold">
                    {lang === 'ar' ? 'إجراءات' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {adminDocs.map((doc) => {
                  const busy = busyDocId === doc.id;
                  const isDup = duplicateDocIds.has(doc.id);
                  const displayVar = inferCanonicalVariation(doc.variation, doc.docType, doc.title);
                  return (
                    <tr
                      key={doc.id}
                      className={`border-b border-slate-100 last:border-0 ${
                        isDup ? 'bg-amber-50/70 hover:bg-amber-50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-2.5 px-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectDoc(doc)}
                            className="font-medium text-slate-900 hover:text-[#1b2b6e] text-start dir-auto"
                          >
                            {doc.title}
                          </button>
                          {isDup && (
                            <span className="text-[10px] font-semibold text-amber-800 bg-amber-200/70 px-1.5 py-0.5 rounded">
                              {lang === 'ar' ? 'مكرر' : 'Duplicate'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {formatCategory(doc.category, lang)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-800 whitespace-nowrap" dir="ltr">
                        {doc.modelCode || '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {formatDocType(doc.docType, lang)}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                        {displayVar ? formatVariation(displayVar, lang) : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-end font-mono tabular-nums text-slate-700">
                        {doc.partCount}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap text-slate-600">
                        {doc.status === 'active' ? t.statusActive : t.statusArchived}
                      </td>
                      <td className="py-2.5 px-4 text-end whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleToggleStatus(doc)}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 disabled:opacity-40"
                          >
                            {doc.status === 'active' ? (
                              <>
                                <Archive className="w-3.5 h-3.5" />
                                {t.archiveBtn}
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3.5 h-3.5" />
                                {t.restoreBtn}
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleDelete(doc)}
                            className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {t.deleteBtn}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
