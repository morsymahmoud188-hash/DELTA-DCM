import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { motion } from 'framer-motion';
import {
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  RotateCcw,
  Square,
  Upload,
} from 'lucide-react';
import {
  KB_CATEGORIES,
  type BomItem,
  type ChatMessage,
  type ChatSourceRef,
  type KbCategory,
  type KbDoc,
  type UiLang,
} from '../types';
import { ASSETS, formatCategory, getCopy } from '../lib/i18n';
import {
  getAllElectricalSpecVirtualDocs,
  getAllWorkbookBomVirtualDocs,
  getBuiltInAhuWiringDocs,
  getGeneralReferenceVirtualDoc,
} from '../lib/excelCatalog';
import { VoiceMicButton } from './VoiceMicButton';

interface SupportChatViewProps {
  lang: UiLang;
  docs: KbDoc[];
  bomItems: BomItem[];
  loadingDb: boolean;
  isAdmin: boolean;
  initialPrompt: string;
  onConsumePrompt: () => void;
  onSelectDocById: (docId: string) => void;
  onGoToUpload: () => void;
  onToggleLang: () => void;
}

const CHAT_STORAGE_KEY = 'delta_dcm_support_chat_v1';

export const SupportChatView: React.FC<SupportChatViewProps> = ({
  lang,
  docs,
  bomItems,
  loadingDb,
  isAdmin,
  initialPrompt,
  onConsumePrompt,
  onSelectDocById,
  onGoToUpload,
  onToggleLang,
}) => {
  const t = getCopy(lang);
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(CHAT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.slice(-30);
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [input, setInput] = useState('');
  const [scope, setScope] = useState<KbCategory | 'All'>('All');
  const [isStreaming, setIsStreaming] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [heroImgError, setHeroImgError] = useState(false);
  const [voiceLang, setVoiceLang] = useState<UiLang>(lang);
  const [voiceError, setVoiceError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setVoiceLang(lang);
  }, [lang]);

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {
      // ignore storage errors
    }
  }, [messages]);

  useEffect(() => {
    if (messages.length > 0) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, isStreaming]);

  useEffect(() => {
    if (initialPrompt) {
      setInput(initialPrompt);
      onConsumePrompt();
      textareaRef.current?.focus();
    }
  }, [initialPrompt, onConsumePrompt]);

  const sendQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || isStreaming) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: question,
      timestamp: new Date().toISOString(),
    };
    const assistantId = `a_${Date.now() + 1}`;
    const placeholderMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      sources: [],
    };

    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, placeholderMsg]);
    setInput('');
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const aiDocs = [
        ...docs,
        ...getBuiltInAhuWiringDocs(),
        getGeneralReferenceVirtualDoc(),
        ...getAllElectricalSpecVirtualDocs(),
        ...getAllWorkbookBomVirtualDocs(),
      ];
      const compactDocs = aiDocs.map((d) => ({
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
      }));
      const compactBom = bomItems.map((b) => ({
        docId: b.docId,
        category: b.category,
        partNumber: b.partNumber,
        description: b.description,
        specification: b.specification,
        manufacturer: b.manufacturer,
        qty: b.qty,
        unit: b.unit,
        referenceTag: b.referenceTag,
      }));

      const res = await fetch('/api/support-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          question,
          history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          categoryFilter: scope,
          docs: compactDocs,
          bomItems: compactBom,
        }),
      });

      if (!res.ok) {
        let errMessage = 'Unable to reach technical support service.';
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
      if (!reader) throw new Error('Streaming response unavailable.');

      const decoder = new TextDecoder();
      let buffer = '';
      let accText = '';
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
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, sources } : m)),
              );
            } else if (payload.type === 'delta' && typeof payload.text === 'string') {
              accText += payload.text;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: accText, sources } : m,
                ),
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

      if (!accText.trim()) {
        throw new Error(
          lang === 'ar'
            ? 'لم يصل رد من نموذج الذكاء الاصطناعي. تحقق من إعداد GEMINI_API_KEY في الاستضافة ثم أعد المحاولة.'
            : 'No response was received from the AI model. Verify GEMINI_API_KEY in hosting settings and try again.',
        );
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && !m.content
              ? { ...m, content: lang === 'ar' ? 'تم إيقاف الإجابة.' : 'Response stopped.' }
              : m,
          ),
        );
      } else {
        const rawMsg = err instanceof Error ? err.message : 'Unexpected error.';
        const isNetworkErr =
          /failed to fetch|networkerror|load failed/i.test(rawMsg);
        const msg = isNetworkErr
          ? lang === 'ar'
            ? 'تعذّر الاتصال بالسيرفر لإرسال السؤال (انقطع الاتصال أو السيرفر يعيد التشغيل). تأكد من الإنترنت ثم أعد المحاولة بعد لحظة.'
            : 'Could not reach the server to send your question. Check your connection and try again in a moment.'
          : rawMsg;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, content: msg, error: true } : m,
          ),
        );
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendQuestion(input);
    }
  };

  const showWelcome = messages.length === 0;

  return (
    <div className="flex flex-col min-h-[calc(100vh-64px)]">
      {/* Workspace Toolbar: Scope Filter + Counts + Language */}
      <div className="border-b border-white/10 bg-[#050b1c]/80 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-white/[0.05] border border-white/10 rounded-xl overflow-x-auto max-w-full">
            {(['All', ...KB_CATEGORIES, ...(isAdmin && docs.some((d) => d.category === 'General') ? (['General'] as const) : [])] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setScope(cat)}
                className={`relative px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  scope === cat
                    ? 'text-white'
                    : 'text-slate-300/80 hover:text-white'
                }`}
              >
                {scope === cat && (
                  <motion.span
                    layoutId="dcm-chat-scope-pill"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-lg bg-gradient-to-r from-[#1d4ed8] to-[#059669] shadow-[0_6px_18px_-6px_rgba(16,185,129,0.55)]"
                  />
                )}
                <span className="relative z-10">{formatCategory(cat, lang)}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-300/80 shrink-0">
            <span className="tabular-nums whitespace-nowrap">
              <strong className="text-white font-semibold">{docs.length}</strong> {t.docsLoaded}
              {isAdmin && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-slate-500">·</span>
                  <strong className="text-emerald-300 font-semibold">{bomItems.length}</strong> {t.partsLoaded}
                </>
              )}
            </span>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setMessages([]);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.clearChat}
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={onGoToUpload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {t.navAdmin}
              </button>
            )}
            <button
              type="button"
              onClick={onToggleLang}
              className="px-2.5 py-1.5 rounded-lg border border-white/15 bg-white/[0.05] text-xs font-medium text-slate-200 hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'ar' ? 'English' : 'عربي'}
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-7 flex flex-col">
        {showWelcome ? (
          <div className="space-y-6 flex-1 flex flex-col justify-center">
            {/* Flagship Atmospheric Welcome Showcase */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
              className="relative rounded-3xl overflow-hidden shadow-[0_32px_80px_-28px_rgba(0,0,0,0.85)] border border-white/15"
            >
              <div className="relative grid grid-cols-1 lg:grid-cols-12 items-stretch min-h-[360px] bg-[#040a1a]">
                {!heroImgError && (
                  <>
                    <img
                      src={ASSETS.heroHvac}
                      alt="Delta DCM chiller plant room and building automation control panel"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgError(true)}
                      className="dcm-kenburns w-full h-full object-cover absolute inset-0 opacity-45"
                    />
                    <div className="absolute inset-0 bg-gradient-to-br from-[#040919]/92 via-[#09183e]/72 to-[#052e20]/62" />
                    <div
                      className="absolute inset-0 opacity-20 pointer-events-none"
                      style={{
                        backgroundImage:
                          'linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)',
                        backgroundSize: '42px 42px',
                      }}
                    />
                  </>
                )}

                <div className="relative z-10 lg:col-span-7 p-7 sm:p-11 flex flex-col justify-between gap-7">
                  <div>
                    <p className="text-xs font-bold text-emerald-300 mb-3 tracking-wide uppercase">
                      {t.appFullTitle}
                    </p>
                    <h1 className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight leading-[1.12] mb-4 [text-wrap:balance]">
                      {t.heroHeading}
                    </h1>
                    <p className="text-sm sm:text-base text-slate-200/90 leading-relaxed max-w-xl">
                      {lang === 'ar'
                        ? 'اسأل سؤال محدد وهتوصلك الإجابة المباشرة على قد سؤالك فوراً — أرقام أطراف، توصيلات، مكونات، أو مواصفات.'
                        : 'Ask a focused technical question and get a concise, exact answer — terminal numbers, wiring points, or specs.'}
                    </p>
                  </div>

                  {!loadingDb && docs.length === 0 ? (
                    <div className="bg-white/[0.08] backdrop-blur-md border border-white/15 rounded-2xl p-5">
                      <h2 className="text-sm font-semibold text-white mb-1.5">
                        {t.emptyDbTitle}
                      </h2>
                      <p className="text-xs sm:text-sm text-slate-200 leading-relaxed mb-4">
                        {isAdmin
                          ? t.emptyDbDesc
                          : lang === 'ar'
                            ? 'لم تُنشر ملفات فنية بعد في قاعدة البيانات. فور رفعها ستظهر هنا ويمكنك السؤال عنها مباشرة.'
                            : 'No technical documents have been published yet. Once uploaded by the administrator, you can ask questions right here.'}
                      </p>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={onGoToUpload}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 transition-colors whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          {t.goToUpload}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <VoiceMicButton
                          lang={lang}
                          voiceLang={voiceLang}
                          variant="hero"
                          label={t.voiceAskBtn}
                          onTranscript={(text, isFinal) => {
                            setVoiceError('');
                            setInput(text);
                            if (isFinal && text.trim().length > 2) {
                              void sendQuestion(text);
                            }
                          }}
                          onError={(msg) => setVoiceError(msg)}
                        />
                        <div className="inline-flex items-center p-1 rounded-xl bg-white/[0.08] border border-white/15 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() => setVoiceLang('en')}
                            className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                              voiceLang === 'en' ? 'bg-emerald-500 text-white' : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            EN
                          </button>
                          <button
                            type="button"
                            onClick={() => setVoiceLang('ar')}
                            className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                              voiceLang === 'ar' ? 'bg-emerald-500 text-white' : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            عربي
                          </button>
                        </div>
                      </div>
                      {voiceError && (
                        <p className="text-xs text-rose-200 bg-rose-950/60 border border-rose-400/35 rounded-xl px-3.5 py-2 max-w-md">
                          {voiceError}
                        </p>
                      )}
                      <div className="text-xs text-emerald-200/85 font-mono font-medium tracking-wider" dir="ltr">
                        SCX · CHX · CHW · UW · UX · Fan Coil · AHU · UCEH
                      </div>
                    </div>
                  )}
                </div>

                {/* Right Zone: Interactive Starter Questions Glass Panel */}
                {(!loadingDb && docs.length > 0) || loadingDb ? (
                  <div className="relative z-10 lg:col-span-5 p-6 sm:p-8 flex flex-col justify-center gap-2.5 bg-[#040a1a]/55 backdrop-blur-xl border-t lg:border-t-0 lg:border-s border-white/10">
                    <p className="text-xs font-semibold text-emerald-300/90 mb-1">
                      {lang === 'ar' ? 'أسئلة سريعة للتجربة' : 'Quick Questions'}
                    </p>
                    {t.starterQuestions.map((q, idx) => (
                      <motion.button
                        key={q}
                        type="button"
                        initial={{ opacity: 0, x: lang === 'ar' ? -14 : 14 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: 0.4, delay: 0.14 + idx * 0.06, ease: [0.16, 1, 0.3, 1] }}
                        whileHover={{ x: lang === 'ar' ? -4 : 4 }}
                        whileTap={{ scale: 0.985 }}
                        onClick={() => sendQuestion(q)}
                        className="text-start p-3.5 rounded-xl border border-white/15 bg-white/[0.06] hover:bg-emerald-500/15 hover:border-emerald-400/50 text-xs sm:text-[13px] font-medium text-slate-100 hover:text-white transition-colors leading-snug shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      >
                        {q}
                      </motion.button>
                    ))}
                  </div>
                ) : null}
              </div>
            </motion.div>

            {/* Domain Quick Strip — Dark Glass Photography Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <motion.div
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="dcm-glass-tile dcm-card rounded-2xl overflow-hidden flex items-stretch group"
              >
                <div className="w-32 sm:w-40 shrink-0 bg-[#050b1c] relative overflow-hidden">
                  <img
                    src={ASSETS.famUx}
                    alt="BMS control panel wiring terminals"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                  />
                  <div className="absolute inset-0 bg-gradient-to-l from-[#0a132c]/60 to-transparent" />
                </div>
                <div className="p-5 flex flex-col justify-center">
                  <p className="text-[11px] font-mono text-emerald-300 mb-1" dir="ltr">
                    SCX · CHX · CHW · UCEH
                  </p>
                  <h3 className="text-sm sm:text-[15px] font-bold text-white mb-1">
                    {lang === 'ar' ? 'Wiring Diagrams ومخططات التحكم' : 'Wiring Diagrams & Controls'}
                  </h3>
                  <p className="text-xs text-slate-300/85 leading-relaxed">
                    {lang === 'ar'
                      ? 'اسأل عن أرقام الأطراف، مخارج DI/DO/AI/AO، الحساسات، والريليهات لأي موديل.'
                      : 'Query terminal blocks, DI/DO/AI/AO schedules, sensors, and relays by model.'}
                  </p>
                </div>
              </motion.div>

              <motion.div
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.26, ease: [0.16, 1, 0.3, 1] }}
                className="dcm-glass-tile dcm-card rounded-2xl overflow-hidden flex items-stretch group"
              >
                <div className="w-32 sm:w-40 shrink-0 bg-[#050b1c] relative overflow-hidden">
                  <img
                    src={ASSETS.famChw}
                    alt="Chilled water pump skid and industrial HVAC equipment"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                  />
                  <div className="absolute inset-0 bg-gradient-to-l from-[#0a132c]/60 to-transparent" />
                </div>
                <div className="p-5 flex flex-col justify-center">
                  <p className="text-[11px] font-mono text-sky-300 mb-1" dir="ltr">
                    UW · UX · Fan Coil · AHU
                  </p>
                  <h3 className="text-sm sm:text-[15px] font-bold text-white mb-1">
                    {lang === 'ar' ? 'إجابات دقيقة ومواصفات فنية فورية' : 'Exact Specs & Component Lookup'}
                  </h3>
                  <p className="text-xs text-slate-300/85 leading-relaxed">
                    {lang === 'ar'
                      ? 'اسأل عن أي قطعة أو قاطع أو كابل أو طرف توصيل وتوصلك الإجابة المباشرة فوراً.'
                      : 'Ask about any part, breaker, cable size, or terminal and get a direct answer instantly.'}
                  </p>
                </div>
              </motion.div>
            </div>
          </div>
        ) : (
          /* Active Conversation Thread */
          <div className="flex-1 space-y-5 pb-6 max-w-4xl w-full mx-auto">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`rounded-2xl px-4 py-3.5 max-w-[92%] sm:max-w-[85%] ${
                      isUser
                        ? 'bg-gradient-to-br from-[#1d4ed8] to-[#0f3d7a] border border-blue-400/30 text-white shadow-[0_14px_32px_-16px_rgba(37,99,235,0.65)]'
                        : msg.error
                          ? 'bg-red-950/60 border border-red-400/35 text-red-100 w-full backdrop-blur-md'
                          : 'dcm-glass-tile text-slate-100 w-full'
                    }`}
                  >
                    {isUser ? (
                      <p className="text-sm leading-relaxed whitespace-pre-wrap dir-auto">
                        {msg.content}
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="font-semibold text-emerald-300">{t.appFullTitle}</span>
                          {msg.content && !msg.error && (
                            <button
                              type="button"
                              onClick={() => handleCopy(msg.id, msg.content)}
                              className="inline-flex items-center gap-1 text-xs text-slate-300/80 hover:text-white whitespace-nowrap transition-colors"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  {t.copiedAnswer}
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  {t.copyAnswer}
                                </>
                              )}
                            </button>
                          )}
                        </div>

                        {msg.content ? (
                          <div className="tech-prose dir-auto">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>
                              {msg.content}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <p className="text-sm text-emerald-200/80 animate-pulse">{t.thinkingText}</p>
                        )}

                        {msg.sources &&
                          msg.sources.filter((s) => isAdmin || !s.id.startsWith('wb_')).length > 0 &&
                          !msg.error && (
                            <div className="pt-3 border-t border-white/10">
                              <p className="text-xs text-slate-400 mb-2">{t.sourcesLabel}</p>
                              <div className="flex flex-wrap gap-2">
                                {msg.sources
                                  .filter((s) => isAdmin || !s.id.startsWith('wb_'))
                                  .map((src) => (
                                    <button
                                      key={src.id}
                                      type="button"
                                      onClick={() => onSelectDocById(src.id)}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-emerald-500/15 hover:border-emerald-400/50 text-xs text-slate-200 hover:text-white transition-colors"
                                    >
                                      <BookOpen className="w-3 h-3 text-emerald-300 shrink-0" />
                                      <span className="truncate max-w-[200px] dir-auto">{src.title}</span>
                                      {src.modelCode && (
                                        <span className="font-mono text-[11px] text-emerald-300/90" dir="ltr">
                                          ({src.modelCode})
                                        </span>
                                      )}
                                    </button>
                                  ))}
                              </div>
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                </motion.div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Persistent Bottom Composer */}
      <div className="sticky bottom-0 border-t border-white/10 bg-[#050b1c]/90 backdrop-blur-xl">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3 space-y-2">
          {voiceError && !showWelcome && (
            <p className="text-xs text-rose-200 bg-rose-950/60 border border-rose-400/35 rounded-xl px-3.5 py-1.5">
              {voiceError}
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setVoiceError('');
              sendQuestion(input);
            }}
            className="flex items-end gap-2 bg-white/[0.06] border border-white/15 focus-within:border-emerald-400/70 focus-within:ring-2 focus-within:ring-emerald-400/20 rounded-2xl p-2 transition-all shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
          >
            <VoiceMicButton
              lang={lang}
              voiceLang={voiceLang}
              disabled={isStreaming}
              onTranscript={(text, isFinal) => {
                setVoiceError('');
                setInput(text);
                if (isFinal && text.trim().length > 2) {
                  textareaRef.current?.focus();
                }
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
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                if (voiceError) setVoiceError('');
              }}
              onKeyDown={handleKeyDown}
              rows={1}
              placeholder={t.askPlaceholder}
              className="flex-1 bg-transparent resize-none border-0 focus:outline-none text-sm text-white placeholder:text-slate-400 px-2 py-1.5 max-h-36 dir-auto"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 text-white text-xs font-semibold hover:bg-blue-600 transition-colors whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {t.stopBtn}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#059669] to-[#10b981] text-white text-xs font-semibold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition-all whitespace-nowrap shrink-0 shadow-[0_8px_20px_-8px_rgba(16,185,129,0.65)]"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                {t.sendBtn}
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
};
