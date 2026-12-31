import React, { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertCircle, ExternalLink, MessageSquare, X } from 'lucide-react';
import type { BomItem, KbDoc, UiLang } from '../types';
import { formatCategory, formatDocType, formatVariation, getCopy } from '../lib/i18n';
import { inferCanonicalVariation } from '../lib/validation';

interface DocViewerModalProps {
  doc: KbDoc | null;
  bomItems: BomItem[];
  lang: UiLang;
  onClose: () => void;
  onAskAbout: (doc: KbDoc) => void;
}

export const DocViewerModal: React.FC<DocViewerModalProps> = ({
  doc,
  bomItems,
  lang,
  onClose,
  onAskAbout,
}) => {
  const [fileStatus, setFileStatus] = useState<'idle' | 'checking' | 'ok' | 'missing'>('idle');
  const fileUrl = doc?.fileUrl || '';

  useEffect(() => {
    if (!fileUrl) {
      setFileStatus('missing');
      return;
    }
    let cancelled = false;
    setFileStatus('checking');
    fetch(fileUrl, { method: 'HEAD' })
      .then((res) => {
        if (!cancelled) setFileStatus(res.ok ? 'ok' : 'missing');
      })
      .catch(() => {
        if (!cancelled) setFileStatus('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [fileUrl]);

  if (!doc) return null;
  const t = getCopy(lang);
  const linkedBom = bomItems.filter((item) => item.docId === doc.id);
  const isImage = doc.mimeType.startsWith('image/') && Boolean(doc.fileUrl);
  const isPdf = doc.mimeType === 'application/pdf' && Boolean(doc.fileUrl);
  const isSpreadsheet =
    Boolean(doc.fileUrl) &&
    (/\.(xlsx|xls|xlsm|csv|tsv)$/i.test(doc.sourceFileName) ||
      doc.mimeType.includes('spreadsheet') ||
      doc.mimeType.includes('excel'));
  const displayVariation = inferCanonicalVariation(doc.variation, doc.docType, doc.title);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200 bg-slate-50/70">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-1">
              <span>{formatCategory(doc.category, lang)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatDocType(doc.docType, lang)}</span>
              {doc.modelCode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-slate-700" dir="ltr">
                    {doc.modelCode}
                  </span>
                </>
              )}
              {displayVariation && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[#1b2b6e]">
                    {formatVariation(displayVariation, lang)}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-lg font-semibold text-slate-900 dir-auto truncate">
              {doc.title}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onAskAbout(doc);
                onClose();
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-sky-700 text-white text-xs font-medium hover:bg-sky-800 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              {t.askAboutDoc}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t.closeBtn}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {doc.summary && (
            <p className="text-sm leading-relaxed text-slate-700 dir-auto">{doc.summary}</p>
          )}

          {/* Direct download bar for Excel / Spreadsheet files */}
          {isSpreadsheet && fileStatus === 'ok' && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border border-slate-200 rounded-lg bg-slate-50">
              <span className="text-xs font-medium text-slate-700 truncate dir-auto">
                {doc.sourceFileName}
              </span>
              <a
                href={doc.fileUrl}
                target="_blank"
                rel="noopener noreferrer"
                download={doc.sourceFileName}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1e6b34] text-white text-xs font-medium hover:bg-[#175529] whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {lang === 'ar' ? 'تحميل ملف Excel الأصلي' : 'Download Original File'}
              </a>
            </div>
          )}

          {/* Friendly notice when original binary file is not stored on this server instance */}
          {(isImage || isPdf || isSpreadsheet) && fileStatus === 'missing' && (
            <div className="flex items-start gap-3 px-4 py-3.5 border border-amber-200 rounded-lg bg-amber-50/80 text-xs text-amber-900">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {lang === 'ar'
                    ? 'نسخة المعاينة للملف الأصلي (PDF/صورة) غير متاحة على هذا السيرفر حالياً'
                    : 'Original PDF/image preview file is not stored on this server instance'}
                </p>
                <p className="text-amber-800 leading-relaxed">
                  {lang === 'ar'
                    ? 'كل البيانات المستخرجة من المخطط (التوصيلات وجدول الـ BOM) محفوظة كاملة بالأسفل وتعمل في الدعم الذكي بشكل طبيعي. لإظهار نسخة PDF الأصلية مجدداً، يمكنك إعادة رفع الملف من صفحة الإدارة.'
                    : 'All extracted wiring notes, terminals, and BOM items remain safely stored below and work in AI support. Re-upload the file from Admin if you need the original PDF preview here.'}
                </p>
              </div>
            </div>
          )}

          {/* Source file preview for images / PDFs */}
          {(isImage || isPdf) && fileStatus === 'ok' && (
            <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 bg-white">
                <span className="text-xs font-medium text-slate-700">{t.previewTitle}</span>
                <a
                  href={doc.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:text-sky-900 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {t.openOriginal}
                </a>
              </div>
              {isImage ? (
                <div className="p-4 flex justify-center bg-slate-100/70">
                  <img
                    src={doc.fileUrl}
                    alt={doc.title}
                    referrerPolicy="no-referrer"
                    onError={() => setFileStatus('missing')}
                    className="max-h-[420px] w-auto object-contain rounded border border-slate-200 bg-white"
                  />
                </div>
              ) : (
                <iframe
                  title={doc.title}
                  src={doc.fileUrl}
                  className="w-full h-[380px] bg-white"
                />
              )}
            </div>
          )}

          {/* Extracted technical content */}
          {doc.extractedText && (
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-2">
                {t.fieldContent}
              </h3>
              <div className="border border-slate-200 rounded-lg p-4 bg-white tech-prose dir-auto">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {doc.extractedText}
                </ReactMarkdown>
              </div>
            </div>
          )}

          {/* Linked BOM rows */}
          {linkedBom.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-slate-500 mb-2">
                {t.extractedBomCount} · <span className="tabular-nums">{linkedBom.length}</span>
              </h3>
              <div className="border border-slate-200 rounded-lg overflow-x-auto bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2.5 px-3 text-start font-semibold whitespace-nowrap">{t.colPartNo}</th>
                      <th className="py-2.5 px-3 text-start font-semibold whitespace-nowrap">{t.colDesc}</th>
                      <th className="py-2.5 px-3 text-start font-semibold whitespace-nowrap">{t.colSpec}</th>
                      <th className="py-2.5 px-3 text-start font-semibold whitespace-nowrap">{t.colMfg}</th>
                      <th className="py-2.5 px-3 text-end font-semibold whitespace-nowrap">{t.colQty}</th>
                      <th className="py-2.5 px-3 text-start font-semibold whitespace-nowrap">{t.colTag}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {linkedBom.map((item) => (
                      <tr key={item.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
                        <td className="py-2 px-3 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                          {item.partNumber}
                        </td>
                        <td className="py-2 px-3 text-slate-800 dir-auto">{item.description}</td>
                        <td className="py-2 px-3 text-slate-600 dir-auto">{item.specification || '—'}</td>
                        <td className="py-2 px-3 text-slate-600 whitespace-nowrap">{item.manufacturer || '—'}</td>
                        <td className="py-2 px-3 text-end font-mono tabular-nums text-slate-900 whitespace-nowrap" dir="ltr">
                          {item.qty} {item.unit}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap" dir="ltr">
                          {item.referenceTag || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {doc.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 pt-2 border-t border-slate-100">
              {doc.tags.map((tag, idx) => (
                <React.Fragment key={tag}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span dir="ltr">{tag}</span>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
