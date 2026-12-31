import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Check, Share2 } from 'lucide-react';
import {
  auth,
  PRIMARY_ADMIN_EMAIL,
  testFirestoreConnection,
} from './lib/firebase';
import {
  fetchPublicKb,
  listActiveBomItems,
  listActiveKbDocs,
  listAllKbDocsForAdmin,
} from './lib/kbService';
import { getCopy } from './lib/i18n';
import type {
  AppView,
  BomItem,
  KbDoc,
  UploadPreset,
  UiLang,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { EquipmentBrowserView } from './components/EquipmentBrowserView';
import { SupportChatView } from './components/SupportChatView';
import { AdminUploadStudio } from './components/AdminUploadStudio';
import { DocViewerModal } from './components/DocViewerModal';

export default function App() {
  const [lang, setLang] = useState<UiLang>(() => {
    try {
      const saved = localStorage.getItem('delta_dcm_lang');
      return saved === 'en' ? 'en' : 'ar';
    } catch {
      return 'ar';
    }
  });
  const [view, setView] = useState<AppView>('equipment');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [adminDocs, setAdminDocs] = useState<KbDoc[]>([]);
  const [bomItems, setBomItems] = useState<BomItem[]>([]);
  const [loadingDb, setLoadingDb] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [selectedDoc, setSelectedDoc] = useState<KbDoc | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState('');
  const [uploadPreset, setUploadPreset] = useState<UploadPreset | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const t = getCopy(lang);
  const isAdmin = Boolean(
    user &&
      user.emailVerified &&
      user.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase(),
  );

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('delta_dcm_lang', lang);
    } catch {
      // ignore
    }
  }, [lang]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!authReady || !isAdmin) return;
    testFirestoreConnection();
  }, [authReady, isAdmin]);

  const loadKnowledgeBase = useCallback(async () => {
    setLoadingDb(true);
    setLoadError('');
    try {
      let activeDocs: KbDoc[] = [];
      let activeBom: BomItem[] = [];
      try {
        const publicData = await fetchPublicKb();
        activeDocs = publicData.docs;
        activeBom = publicData.bomItems;
      } catch {
        [activeDocs, activeBom] = await Promise.all([
          listActiveKbDocs(),
          listActiveBomItems(),
        ]);
      }
      setDocs(activeDocs);
      setBomItems(activeBom);
      if (isAdmin) {
        try {
          const allDocs = await listAllKbDocsForAdmin();
          setAdminDocs(allDocs);
        } catch (adminErr) {
          console.warn('Admin listing fell back to active docs:', adminErr);
          setAdminDocs(activeDocs);
        }
      } else {
        setAdminDocs(activeDocs);
      }
    } catch (err) {
      console.error('Failed loading knowledge base:', err);
      setLoadError(
        lang === 'ar'
          ? 'تعذّر تحميل بيانات قاعدة المعرفة حالياً.'
          : 'Unable to load knowledge base records right now.',
      );
    } finally {
      setLoadingDb(false);
    }
  }, [isAdmin, lang]);

  useEffect(() => {
    if (!authReady) return;
    loadKnowledgeBase();
  }, [authReady, loadKnowledgeBase]);

  const handleShareLink = async () => {
    const shareUrl = window.location.origin;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setCopiedLink(false);
    }
  };

  const handleSelectDocById = (docId: string) => {
    const found =
      docs.find((d) => d.id === docId) || adminDocs.find((d) => d.id === docId);
    if (found) setSelectedDoc(found);
  };

  const handleAskAboutDoc = (doc: KbDoc) => {
    const prompt =
      lang === 'ar'
        ? `بناءً على المستند "${doc.title}"${doc.modelCode ? ` (${doc.modelCode})` : ''}، اشرح لي أهم تفاصيل التوصيل والمكونات والمواصفات الفنية.`
        : `Based on "${doc.title}"${doc.modelCode ? ` (${doc.modelCode})` : ''}, summarize the key wiring connections, components, and technical specifications.`;
    setPendingPrompt(prompt);
    setView('support');
  };

  const handleUploadInto = (preset: UploadPreset) => {
    setUploadPreset(preset);
    setView('admin');
  };

  const navItems: { id: AppView; label: string }[] = isAdmin
    ? [
        { id: 'equipment', label: t.navEquipment },
        { id: 'support', label: t.navSupport },
        { id: 'admin', label: t.navAdmin },
      ]
    : [
        { id: 'equipment', label: t.navEquipment },
        { id: 'support', label: t.navSupport },
      ];

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        {/* Strict 3-Zone Top Bar */}
        <header className="sticky top-0 z-40 h-16 bg-white/95 backdrop-blur-sm border-b border-slate-200">
          <div className="max-w-6xl h-full mx-auto px-3 sm:px-6 flex items-center justify-between gap-3 md:gap-8">
            {/* Zone 1: Official Delta DCM Brand Logo */}
            <button
              type="button"
              onClick={() => setView('equipment')}
              className="flex items-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1b2b6e]/40 rounded"
              aria-label={t.appFullTitle}
            >
              <img
                src="/assets/aistudio/DCM_Logo-00_85d067ad.png"
                alt="Delta DCM Logo"
                referrerPolicy="no-referrer"
                className="h-8 sm:h-9 w-auto object-contain"
              />
            </button>

            {/* Zone 2: Clean Single-Line Nav Links */}
            <nav className="flex items-center gap-4 sm:gap-7">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  className={`text-xs sm:text-sm font-medium py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                    view === item.id
                      ? 'text-[#1b2b6e] border-[#1e6b34]'
                      : 'text-slate-600 border-transparent hover:text-[#1b2b6e]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            {/* Zone 3: Single Primary Action */}
            <div className="shrink-0">
              <button
                type="button"
                onClick={handleShareLink}
                title={t.shareBtn}
                aria-label={t.shareBtn}
                className="inline-flex items-center gap-2 px-2.5 sm:px-4 py-2 rounded-lg bg-[#1b2b6e] text-white text-xs font-medium hover:bg-[#142052] transition-colors whitespace-nowrap shrink-0"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{t.copiedBtn}</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{t.shareBtn}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </header>

        {loadError && (
          <div className="bg-red-50 border-b border-red-200 px-4 py-2 text-center text-xs text-red-800">
            {loadError}
          </div>
        )}

        {/* Active View */}
        <main className="flex-1">
          {view === 'equipment' && (
            <EquipmentBrowserView
              lang={lang}
              docs={docs}
              bomItems={bomItems}
              loadingDb={loadingDb}
              isAdmin={isAdmin}
              onSelectDoc={setSelectedDoc}
              onUploadInto={handleUploadInto}
            />
          )}

          {view === 'support' && (
            <SupportChatView
              lang={lang}
              docs={docs}
              bomItems={bomItems}
              loadingDb={loadingDb}
              isAdmin={isAdmin}
              initialPrompt={pendingPrompt}
              onConsumePrompt={() => setPendingPrompt('')}
              onSelectDocById={handleSelectDocById}
              onGoToUpload={() => setView('admin')}
              onToggleLang={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
            />
          )}

          {view === 'admin' && (
            <AdminUploadStudio
              lang={lang}
              user={user}
              authReady={authReady}
              isAdmin={isAdmin}
              adminDocs={adminDocs}
              preset={uploadPreset}
              onConsumePreset={() => setUploadPreset(null)}
              onRefresh={loadKnowledgeBase}
              onSelectDoc={setSelectedDoc}
            />
          )}
        </main>

        {/* Quiet Footer */}
        {view !== 'support' && (
          <footer className="border-t border-slate-200 bg-white py-5">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-3">
              <span>{t.footerText}</span>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => setView('admin')}
                  className="text-slate-400 hover:text-[#1b2b6e] transition-colors"
                >
                  {isAdmin
                    ? t.navAdmin
                    : lang === 'ar'
                      ? 'دخول الإدارة'
                      : 'Admin'}
                </button>
                <button
                  type="button"
                  onClick={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
                  className="text-slate-600 hover:text-slate-900 font-medium"
                >
                  {lang === 'ar' ? 'Switch to English' : 'التبديل للعربية'}
                </button>
              </div>
            </div>
          </footer>
        )}

        {/* Document & Diagram Viewer Modal */}
        <DocViewerModal
          doc={selectedDoc}
          bomItems={bomItems}
          lang={lang}
          onClose={() => setSelectedDoc(null)}
          onAskAbout={handleAskAboutDoc}
        />
      </div>
    </ErrorBoundary>
  );
}
