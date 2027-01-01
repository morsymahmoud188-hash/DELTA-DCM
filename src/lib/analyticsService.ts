import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore/lite';
import { db, handleFirestoreError, OperationType } from './firebase';

export interface SiteVisitStats {
  totalViews: number;
  uniqueViews: number;
  updatedAt?: { seconds: number; nanoseconds: number } | Date | null;
}

export interface VisitorAccountRecord {
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string;
  visitCount: number;
  firstSeenAt?: { seconds: number; nanoseconds: number } | Date | null;
  lastSeenAt?: { seconds: number; nanoseconds: number } | Date | null;
}

const SESSION_VIEW_KEY = 'dcm_visit_recorded_v1';
const DEVICE_UNIQUE_KEY = 'dcm_unique_device_v1';

/** Records one anonymous visit per browser session (plus unique device flag) using strict blind increment. */
export async function recordAnonymousVisit(): Promise<void> {
  try {
    if (sessionStorage.getItem(SESSION_VIEW_KEY) === '1') return;
    sessionStorage.setItem(SESSION_VIEW_KEY, '1');
  } catch {
    return;
  }

  let isNewDevice = false;
  try {
    if (localStorage.getItem(DEVICE_UNIQUE_KEY) !== '1') {
      isNewDevice = true;
      localStorage.setItem(DEVICE_UNIQUE_KEY, '1');
    }
  } catch {
    isNewDevice = false;
  }

  const ref = doc(db, 'site_stats', 'visits');
  try {
    const payload: Record<string, unknown> = {
      totalViews: increment(1),
      updatedAt: serverTimestamp(),
    };
    if (isNewDevice) {
      payload.uniqueViews = increment(1);
    }
    await updateDoc(ref, payload);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'not-found' || msg.includes('No document to update') || msg.includes('NOT_FOUND')) {
      try {
        await setDoc(ref, {
          totalViews: 1,
          uniqueViews: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore race condition if another visitor created the counter doc simultaneously
      }
    }
  }
}

/** Records a verified Google/Gmail signed-in visitor once per browser session. */
export async function recordSignedInVisit(user: User): Promise<void> {
  if (!user.emailVerified || !user.email) return;
  const sessionKey = `dcm_signed_visit_${user.uid}`;
  try {
    if (sessionStorage.getItem(sessionKey) === '1') return;
    sessionStorage.setItem(sessionKey, '1');
  } catch {
    // continue gracefully even if sessionStorage is restricted
  }

  const ref = doc(db, 'visitor_accounts', user.uid);
  const safeDisplayName = String(user.displayName || '').trim().slice(0, 120);
  const safePhotoUrl = String(user.photoURL || '').trim().slice(0, 500);
  const safeEmail = String(user.email || '').trim().slice(0, 160);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: safeEmail,
        displayName: safeDisplayName,
        photoUrl: safePhotoUrl,
        visitCount: 1,
        firstSeenAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: safeDisplayName,
        photoUrl: safePhotoUrl,
        visitCount: increment(1),
        lastSeenAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.warn('Could not record signed-in visitor:', err);
  }
}

/** Admin-only fetch of aggregate visit counters and signed-in Gmail visitors. */
export async function fetchVisitorAnalytics(): Promise<{
  stats: SiteVisitStats;
  accounts: VisitorAccountRecord[];
}> {
  let stats: SiteVisitStats = { totalViews: 0, uniqueViews: 0, updatedAt: null };
  try {
    const statsSnap = await getDoc(doc(db, 'site_stats', 'visits'));
    if (statsSnap.exists()) {
      const data = statsSnap.data() as Partial<SiteVisitStats>;
      stats = {
        totalViews: Number(data.totalViews) || 0,
        uniqueViews: Number(data.uniqueViews) || 0,
        updatedAt: data.updatedAt ?? null,
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'site_stats/visits');
  }

  const accounts: VisitorAccountRecord[] = [];
  try {
    const q = query(
      collection(db, 'visitor_accounts'),
      orderBy('lastSeenAt', 'desc'),
      limit(200),
    );
    const snap = await getDocs(q);
    snap.forEach((d) => {
      const data = d.data() as Partial<VisitorAccountRecord>;
      accounts.push({
        uid: String(data.uid || d.id),
        email: String(data.email || ''),
        displayName: String(data.displayName || ''),
        photoUrl: String(data.photoUrl || ''),
        visitCount: Number(data.visitCount) || 1,
        firstSeenAt: data.firstSeenAt ?? null,
        lastSeenAt: data.lastSeenAt ?? null,
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'visitor_accounts');
  }

  return { stats, accounts };
}
