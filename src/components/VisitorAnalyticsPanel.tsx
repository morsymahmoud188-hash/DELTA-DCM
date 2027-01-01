import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Eye,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import {
  fetchVisitorAnalytics,
  type SiteVisitStats,
  type VisitorAccountRecord,
} from '../lib/analyticsService';
import type { UiLang } from '../types';

interface VisitorAnalyticsPanelProps {
  lang: UiLang;
}

function formatTs(
  val: { seconds: number; nanoseconds: number } | Date | null | undefined,
  lang: UiLang,
): string {
  if (!val) return '—';
  const d =
    val instanceof Date
      ? val
      : typeof val === 'object' && 'seconds' in val
        ? new Date(val.seconds * 1000)
        : null;
  if (!d || Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export const VisitorAnalyticsPanel: React.FC<VisitorAnalyticsPanelProps> = ({ lang }) => {
  const [stats, setStats] = useState<SiteVisitStats>({
    totalViews: 0,
    uniqueViews: 0,
    updatedAt: null,
  });
  const [accounts, setAccounts] = useState<VisitorAccountRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchVisitorAnalytics();
      setStats(data.stats);
      setAccounts(data.accounts);
    } catch (err) {
      setError(
        lang === 'ar'
          ? 'تعذّر تحميل إحصائيات الزوار حالياً. تأكد من صلاحية الأدمن أو إعادة المحاولة.'
          : 'Unable to load visitor analytics right now. Please try again.',
      );
      console.error('Visitor analytics load error:', err);
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.email.toLowerCase().includes(q) || a.displayName.toLowerCase().includes(q),
    );
  }, [accounts, search]);

  return (
    <div className="space-y-6">
      {/* Header + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#1b2b6e]" />
            {lang === 'ar' ? 'إحصائيات الزيارات وحسابات Gmail' : 'Visitor & Gmail Sign-In Analytics'}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {lang === 'ar'
              ? 'اللوحة دي ظاهرة ليك إنت بس كأدمن — مفيش أي زائر بيشوف الأرقام أو الإيميلات دي.'
              : 'Private admin view — visitors cannot see these counts or email records.'}
          </p>
        </div>

        <button
          type="button"
          onClick={loadAnalytics}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-50 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {lang === 'ar' ? 'تحديث البيانات' : 'Refresh'}
        </button>
      </div>

      {/* Privacy Clarification Banner */}
      <div className="bg-sky-50 border border-sky-200 rounded-xl px-4 py-3 text-xs text-sky-900 leading-relaxed">
        {lang === 'ar'
          ? 'عداد الزيارات والأجهزة الفريدة بيحسب كل واحد فتح اللينك تلقائياً. أما إيميلات Gmail فبتتسجّل وتظهر هنا لكل مستخدم يسجّل الدخول بحساب Google من الموقع (المتصفحات بتمنع كشف الإيميل تلقائياً من غير تسجيل دخول).'
          : 'Total and unique device counters track every visit automatically. Gmail addresses appear below for visitors who sign in with Google on the site (browsers do not expose visitor emails silently).'}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* 3 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {lang === 'ar' ? 'إجمالي الزيارات' : 'Total Views'}
            </p>
            <p className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">
              {loading ? '—' : stats.totalViews.toLocaleString()}
            </p>
            {stats.updatedAt && !loading && (
              <p className="text-[11px] text-slate-400 mt-1">
                {lang === 'ar' ? 'آخر زيارة: ' : 'Latest: '}
                {formatTs(stats.updatedAt, lang)}
              </p>
            )}
          </div>
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center shrink-0">
            <Eye className="w-5 h-5 text-emerald-700" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {lang === 'ar' ? 'الزوار الفريدون (أجهزة)' : 'Unique Devices'}
            </p>
            <p className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">
              {loading ? '—' : stats.uniqueViews.toLocaleString()}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              {lang === 'ar' ? 'متصفح/جهاز مختلف' : 'Distinct browsers'}
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-sky-50 border border-sky-100 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5 text-sky-700" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {lang === 'ar' ? 'مسجّلو الدخول بـ Gmail' : 'Gmail Sign-Ins'}
            </p>
            <p className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 mt-1">
              {loading ? '—' : accounts.length.toLocaleString()}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              {lang === 'ar' ? 'حسابات Google موثّقة' : 'Verified Google accounts'}
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
            <Mail className="w-5 h-5 text-[#1b2b6e]" />
          </div>
        </div>
      </div>

      {/* Signed-In Gmail Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            {lang === 'ar'
              ? `قائمة حسابات Gmail (${filteredAccounts.length})`
              : `Signed-In Gmail Accounts (${filteredAccounts.length})`}
          </h3>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === 'ar' ? 'بحث بالإيميل أو الاسم...' : 'Search email or name...'}
              className="w-full ps-8 pe-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1b2b6e]/20"
            />
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            {lang === 'ar' ? 'جارٍ تحميل الإحصائيات...' : 'Loading analytics...'}
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            {lang === 'ar'
              ? 'لسه مفيش حسابات Gmail مسجّلة دخول مطابقة للبحث.'
              : 'No signed-in Gmail accounts match yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <th className="py-2.5 px-4 text-start font-semibold">
                    {lang === 'ar' ? 'المستخدم' : 'User'}
                  </th>
                  <th className="py-2.5 px-4 text-start font-semibold">
                    {lang === 'ar' ? 'البريد الإلكتروني (Gmail)' : 'Gmail Address'}
                  </th>
                  <th className="py-2.5 px-4 text-end font-semibold whitespace-nowrap">
                    {lang === 'ar' ? 'عدد الزيارات' : 'Visits'}
                  </th>
                  <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">
                    {lang === 'ar' ? 'أول دخول' : 'First Seen'}
                  </th>
                  <th className="py-2.5 px-4 text-start font-semibold whitespace-nowrap">
                    {lang === 'ar' ? 'آخر دخول' : 'Last Seen'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredAccounts.map((acc) => {
                  const initial = (acc.displayName || acc.email || '?').charAt(0).toUpperCase();
                  return (
                    <tr
                      key={acc.uid}
                      className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          {acc.photoUrl ? (
                            <img
                              src={acc.photoUrl}
                              alt={acc.displayName || acc.email}
                              referrerPolicy="no-referrer"
                              className="w-7 h-7 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <span className="w-7 h-7 rounded-full bg-[#1b2b6e]/10 text-[#1b2b6e] font-bold text-[11px] flex items-center justify-center shrink-0">
                              {initial}
                            </span>
                          )}
                          <span className="font-medium text-slate-900 whitespace-nowrap">
                            {acc.displayName || (lang === 'ar' ? 'مستخدم Google' : 'Google User')}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap" dir="ltr">
                        {acc.email}
                      </td>
                      <td className="py-3 px-4 text-end font-mono font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                        {acc.visitCount}
                      </td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                        {formatTs(acc.firstSeenAt, lang)}
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                        {formatTs(acc.lastSeenAt, lang)}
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
