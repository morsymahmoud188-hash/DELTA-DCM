import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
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
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
      const compactDocs = docs.map((d) => ({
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
      <div className="border-b border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
            {(['All', ...KB_CATEGORIES, ...(docs.some((d) => d.category === 'General') ? (['General'] as const) : [])] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setScope(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  scope === cat
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {formatCategory(cat, lang)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-500 shrink-0">
            <span className="tabular-nums whitespace-nowrap">
              <strong className="text-slate-800 font-semibold">{docs.length}</strong> {t.docsLoaded}
              <span aria-hidden="true" className="mx-1.5">·</span>
              <strong className="text-slate-800 font-semibold">{bomItems.length}</strong> {t.partsLoaded}
            </span>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setMessages([]);
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.clearChat}
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={onGoToUpload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                {t.navAdmin}
              </button>
            )}
            <button
              type="button"
              onClick={onToggleLang}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {lang === 'ar' ? 'English' : 'عربي'}
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 flex flex-col">
        {showWelcome ? (
          <div className="space-y-8 flex-1 flex flex-col justify-center">
            {/* Architectural Split Hero */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
                <div>
                  <p className="text-xs font-medium text-sky-700 mb-3">
                    {t.appFullTitle}
                  </p>
                  <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight leading-tight mb-3 [text-wrap:balance]">
                    {t.heroHeading}
                  </h1>
                  <p className="text-sm sm:text-[15px] text-slate-600 leading-relaxed max-w-2xl">
                    {t.heroSub}
                  </p>
                </div>

                {/* Empty KB callout or starter questions */}
                {!loadingDb && docs.length === 0 ? (
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-5">
                    <h2 className="text-sm font-semibold text-slate-900 mb-1.5">
                      {t.emptyDbTitle}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed mb-4">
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
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {t.goToUpload}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {t.starterQuestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => sendQuestion(q)}
                        className="text-start p-3 rounded-lg border border-slate-200 bg-slate-50/60 hover:bg-white hover:border-sky-300 text-xs sm:text-[13px] text-slate-700 hover:text-slate-900 transition-colors leading-snug"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5 relative min-h-[220px] lg:min-h-full bg-slate-900 overflow-hidden">
                {!heroImgError ? (
                  <>
                    <img
                      src={ASSETS.heroHvac}
                      alt="Delta DCM chiller plant room and building automation control panel"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgError(true)}
                      className="w-full h-full object-cover lg:absolute lg:inset-0"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/15 to-transparent" />
                  </>
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-slate-800 to-slate-950 flex items-center justify-center p-8 text-slate-300 text-sm">
                    Delta DCM HVAC & BMS
                  </div>
                )}
                <div className="absolute bottom-4 inset-x-4 text-white">
                  <p className="text-xs text-slate-200">
                    SCX · CHX · CHW · UW · UX · Fan Coil · AHU · UCEH
                  </p>
                </div>
              </div>
            </div>

            {/* Domain Quick Strip */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex items-stretch">
                <div className="w-28 sm:w-36 shrink-0 bg-slate-100 relative overflow-hidden">
                  <img
                    src={ASSETS.scxPanel}
                    alt="SCX 3006 and 4006 wiring control cabinet"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-4 flex flex-col justify-center">
                  <p className="text-xs text-slate-500 mb-1">
                    {lang === 'ar' ? 'SCX · CHX · CHW · UCEH' : 'SCX · CHX · CHW · UCEH'}
                  </p>
                  <h3 className="text-sm font-semibold text-slate-900 mb-1">
                    {lang === 'ar' ? 'Wiring Diagrams ومخططات التحكم' : 'Wiring Diagrams & Controls'}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {lang === 'ar'
                      ? 'اسأل عن أرقام الأطراف، مخارج DI/DO/AI/AO، الحساسات، والريليهات لأي موديل.'
                      : 'Query terminal blocks, DI/DO/AI/AO schedules, sensors, and relays by model.'}
                  </p>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex items-stretch">
                <div className="w-28 sm:w-36 shrink-0 bg-slate-100 relative overflow-hidden">
                  <img
                    src={ASSETS.chillerDiagram}
                    alt="UW, UX, Fan Coil Units, and Air Handling Units schematic"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-4 flex flex-col justify-center">
                  <p className="text-xs text-slate-500 mb-1">
                    {lang === 'ar' ? 'UW · UX · Fan Coil · AHU' : 'UW · UX · Fan Coil · AHU'}
                  </p>
                  <h3 className="text-sm font-semibold text-slate-900 mb-1">
                    {lang === 'ar' ? 'جداول Bill of Materials لكل موديل' : 'Per-Model Bill of Materials'}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {lang === 'ar'
                      ? 'استخرج أكواد القطع والكميات والمواصفات مباشرة من ملفات الموديل المرفوعة.'
                      : 'Look up part numbers, quantities, and ratings straight from each model BOM.'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Active Conversation Thread */
          <div className="flex-1 space-y-5 pb-6 max-w-4xl w-full mx-auto">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`rounded-xl px-4 py-3.5 max-w-[92%] sm:max-w-[85%] ${
                      isUser
                        ? 'bg-slate-900 text-white'
                        : msg.error
                          ? 'bg-red-50 border border-red-200 text-red-900 w-full'
                          : 'bg-white border border-slate-200 text-slate-900 w-full'
                    }`}
                  >
                    {isUser ? (
                      <p className="text-sm leading-relaxed whitespace-pre-wrap dir-auto">
                        {msg.content}
                      </p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-slate-800">{t.appFullTitle}</span>
                          {msg.content && !msg.error && (
                            <button
                              type="button"
                              onClick={() => handleCopy(msg.id, msg.content)}
                              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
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
                          <p className="text-sm text-slate-500">{t.thinkingText}</p>
                        )}

                        {msg.sources && msg.sources.length > 0 && !msg.error && (
                          <div className="pt-3 border-t border-slate-100">
                            <p className="text-xs text-slate-500 mb-2">{t.sourcesLabel}</p>
                            <div className="flex flex-wrap gap-2">
                              {msg.sources.map((src) => (
                                <button
                                  key={src.id}
                                  type="button"
                                  onClick={() => onSelectDocById(src.id)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-sky-50 hover:border-sky-300 text-xs text-slate-700 hover:text-sky-900 transition-colors"
                                >
                                  <BookOpen className="w-3 h-3 shrink-0" />
                                  <span className="truncate max-w-[200px] dir-auto">{src.title}</span>
                                  {src.modelCode && (
                                    <span className="font-mono text-[11px] text-slate-500" dir="ltr">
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
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Persistent Bottom Composer */}
      <div className="sticky bottom-0 border-t border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendQuestion(input);
            }}
            className="flex items-end gap-2 bg-slate-50 border border-slate-300 focus-within:border-sky-600 focus-within:ring-2 focus-within:ring-sky-600/15 rounded-xl p-2 transition-all"
          >
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              placeholder={t.askPlaceholder}
              className="flex-1 bg-transparent resize-none border-0 focus:outline-none text-sm text-slate-900 placeholder:text-slate-400 px-2 py-1.5 max-h-36 dir-auto"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {t.stopBtn}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 disabled:bg-slate-300 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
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
