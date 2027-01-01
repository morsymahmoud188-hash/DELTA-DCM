import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { motion } from 'framer-motion';
import { Check, LogIn, LogOut, Share2 } from 'lucide-react';
import {
  auth,
  googleProvider,
  PRIMARY_ADMIN_EMAIL,
  testFirestoreConnection,
} from './lib/firebase';
import {
  recordAnonymousVisit,
  recordSignedInVisit,
} from './lib/analyticsService';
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
import { VisitorAnalyticsPanel } from './components/VisitorAnalyticsPanel';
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
  const lastSyncAtRef = useRef(0);

  const [selectedDoc, setSelectedDoc] = useState<KbDoc | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState('');
  const [uploadPreset, setUploadPreset] = useState<UploadPreset | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const signInInFlightRef = useRef(false);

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
    if (!authReady) return;
    recordAnonymousVisit();
  }, [authReady]);

  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) return;
    recordSignedInVisit(user);
  }, [authReady, user]);

  useEffect(() => {
    if (!authReady || !isAdmin) return;
    testFirestoreConnection();
  }, [authReady, isAdmin]);

  const handleQuickGoogleAuth = async () => {
    if (user) {
      await signOut(auth).catch(() => {});
      return;
    }
    if (signInInFlightRef.current) return;
    signInInFlightRef.current = true;
    try {
      await signInWithPopup(auth, googleProvider);
    } catch {
      // user closed popup or cancelled silently
    } finally {
      signInInFlightRef.current = false;
    }
  };

  const loadKnowledgeBase = useCallback(async (options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      setLoadingDb(true);
      setLoadError('');
    }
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
      lastSyncAtRef.current = Date.now();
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
      if (!silent) {
        setLoadError(
          lang === 'ar'
            ? 'تعذّر تحميل بيانات قاعدة المعرفة حالياً.'
            : 'Unable to load knowledge base records right now.',
        );
      }
    } finally {
      if (!silent) {
        setLoadingDb(false);
      }
    }
  }, [isAdmin, lang]);

  useEffect(() => {
    if (!authReady) return;
    loadKnowledgeBase();
  }, [authReady, loadKnowledgeBase]);

  // Silently re-sync latest published data whenever a visitor returns to this tab (throttled to 30s)
  useEffect(() => {
    if (!authReady) return;
    const maybeSync = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncAtRef.current < 30_000) return;
      loadKnowledgeBase({ silent: true });
    };
    window.addEventListener('focus', maybeSync);
    document.addEventListener('visibilitychange', maybeSync);
    return () => {
      window.removeEventListener('focus', maybeSync);
      document.removeEventListener('visibilitychange', maybeSync);
    };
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
        { id: 'analytics', label: lang === 'ar' ? 'الزوار' : 'Visitors' },
      ]
    : [
        { id: 'equipment', label: t.navEquipment },
        { id: 'support', label: t.navSupport },
      ];

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col dcm-page-canvas text-slate-100 dcm-dark">
        {/* Strict 3-Zone Dark Frosted Obsidian Header */}
        <header className="sticky top-0 z-40 bg-[#050b1c]/82 backdrop-blur-xl border-b border-white/10 shadow-[0_12px_36px_-18px_rgba(0,0,0,0.85)]">
          <div className="h-[2px] w-full bg-gradient-to-r from-[#2563eb] via-[#10b981] to-[#2563eb]" />
          <div className="h-16 max-w-6xl mx-auto px-3 sm:px-6 flex items-center justify-between gap-3 md:gap-8">
            {/* Zone 1: Crisp Official Delta DCM Brand Logo */}
            <button
              type="button"
              onClick={() => setView('equipment')}
              className="flex items-center shrink-0 bg-white/95 hover:bg-white rounded-xl px-2.5 py-1 shadow-[0_4px_18px_-4px_rgba(16,185,129,0.28)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              aria-label={t.appFullTitle}
            >
              <img
                src="/assets/aistudio/DCM_Logo-00_85d067ad.png"
                alt="Delta DCM Logo"
                referrerPolicy="no-referrer"
                className="h-7 sm:h-8 w-auto object-contain"
              />
            </button>

            {/* Zone 2: Clean Single-Line Nav Links with Sliding Active Bar */}
            <nav className="flex items-center gap-4 sm:gap-8">
              {navItems.map((item) => {
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setView(item.id)}
                    className={`relative text-xs sm:text-sm font-semibold py-2 whitespace-nowrap shrink-0 transition-colors ${
                      active ? 'text-white' : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {item.label}
                    {active && (
                      <motion.span
                        layoutId="dcm-nav-underline"
                        transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                        className="absolute bottom-0 inset-x-0 h-[2px] rounded-full bg-gradient-to-r from-emerald-400 to-sky-400"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Zone 3: Account + Language Switch + Primary Action */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleQuickGoogleAuth}
                title={
                  user
                    ? `${user.email || ''} — ${lang === 'ar' ? 'تسجيل الخروج' : 'Sign out'}`
                    : lang === 'ar'
                      ? 'دخول بـ Google'
                      : 'Sign in with Google'
                }
                aria-label={
                  user
                    ? lang === 'ar'
                      ? 'تسجيل الخروج'
                      : 'Sign out'
                    : lang === 'ar'
                      ? 'دخول بـ Google'
                      : 'Sign in with Google'
                }
                className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-2 rounded-xl border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] text-slate-100 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {user ? (
                  <>
                    {user.photoURL ? (
                      <img
                        src={user.photoURL}
                        alt={user.displayName || 'Account'}
                        referrerPolicy="no-referrer"
                        className="w-4 h-4 rounded-full object-cover"
                      />
                    ) : (
                      <LogOut className="w-3.5 h-3.5 text-emerald-300" />
                    )}
                    <span className="hidden md:inline max-w-[96px] truncate">
                      {user.displayName?.split(' ')[0] || (lang === 'ar' ? 'حسابي' : 'Account')}
                    </span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-3.5 h-3.5 text-slate-300" />
                    <span className="hidden md:inline">
                      {lang === 'ar' ? 'دخول' : 'Sign in'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
                title={lang === 'ar' ? 'Switch to English' : 'التبديل للعربية'}
                aria-label={lang === 'ar' ? 'Switch to English' : 'التبديل للعربية'}
                className="inline-flex items-center justify-center px-2.5 sm:px-3 py-2 rounded-xl border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] text-slate-100 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {lang === 'ar' ? 'EN' : 'عربي'}
              </button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={handleShareLink}
                title={t.shareBtn}
                aria-label={t.shareBtn}
                className="inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-xl bg-gradient-to-r from-[#10b981] to-[#059669] text-[#03130d] text-xs font-bold hover:brightness-110 shadow-[0_8px_24px_-8px_rgba(16,185,129,0.65)] transition-all whitespace-nowrap shrink-0 cursor-pointer"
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
              </motion.button>
            </div>
          </div>
        </header>

        {loadError && (
          <div className="bg-red-950/75 border-b border-red-400/30 px-4 py-2 text-center text-xs text-red-100">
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
            <div className="bg-slate-50 text-slate-900 min-h-[calc(100vh-4rem)]">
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
            </div>
          )}

          {view === 'analytics' && isAdmin && (
            <div className="bg-slate-50 text-slate-900 min-h-[calc(100vh-4rem)]">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
                <VisitorAnalyticsPanel lang={lang} />
              </div>
            </div>
          )}
        </main>

        {/* Quiet Dark Obsidian Footer */}
        {view !== 'support' && (
          <footer className="border-t border-white/10 bg-[#050b1c]/90 backdrop-blur-md py-6">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-3">
              <span>{t.footerText}</span>
              <div className="flex items-center gap-5">
                <button
                  type="button"
                  onClick={() => setView('admin')}
                  className="text-slate-400 hover:text-emerald-300 transition-colors"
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
                  className="text-slate-200 hover:text-emerald-300 font-semibold transition-colors"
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
