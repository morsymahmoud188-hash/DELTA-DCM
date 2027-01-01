import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore/lite';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  generateSafeId,
  normalizeCategory,
  sanitizeBomDraft,
  sanitizeKbDocPayload,
} from './validation';
import type { BomItem, ExtractedBomDraft, KbCategory, KbDoc, KbDocType, KbStatus } from '../types';

const KB_COLLECTION = 'kb_docs';
const BOM_COLLECTION = 'bom_items';

export async function fetchPublicKb(): Promise<{ docs: KbDoc[]; bomItems: BomItem[] }> {
  const res = await fetch('/api/public-kb', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error('Unexpected response format from /api/public-kb');
  }
  const data = (await res.json()) as { docs?: unknown; bomItems?: unknown };
  if (!Array.isArray(data?.docs) || !Array.isArray(data?.bomItems)) {
    throw new Error('Invalid payload from /api/public-kb');
  }
  return {
    docs: data.docs as KbDoc[],
    bomItems: data.bomItems as BomItem[],
  };
}

export async function listActiveKbDocs(): Promise<KbDoc[]> {
  try {
    const q = query(
      collection(db, KB_COLLECTION),
      where('status', '==', 'active'),
      limit(100),
    );
    const snap = await getDocs(q);
    const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<KbDoc, 'id'>) }));
    return rows.sort((a, b) => {
      const ta = (a.updatedAt as any)?.seconds ?? 0;
      const tb = (b.updatedAt as any)?.seconds ?? 0;
      return tb - ta;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, KB_COLLECTION);
  }
}

export async function listAllKbDocsForAdmin(): Promise<KbDoc[]> {
  try {
    const q = query(collection(db, KB_COLLECTION), orderBy('updatedAt', 'desc'), limit(200));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<KbDoc, 'id'>) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, KB_COLLECTION);
  }
}

export async function listActiveBomItems(): Promise<BomItem[]> {
  try {
    const q = query(
      collection(db, BOM_COLLECTION),
      where('status', '==', 'active'),
      limit(500),
    );
    const snap = await getDocs(q);
    const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BomItem, 'id'>) }));
    return rows.sort((a, b) => a.partNumber.localeCompare(b.partNumber));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, BOM_COLLECTION);
  }
}

export async function createKbDocWithBom(params: {
  uid: string;
  title: string;
  category: KbCategory;
  docType: KbDocType;
  modelCode: string;
  variation?: string;
  summary: string;
  extractedText: string;
  sourceFileName: string;
  mimeType: string;
  fileUrl: string;
  tags: string[];
  bomItems: ExtractedBomDraft[];
}): Promise<string> {
  const docId = generateSafeId('kb');
  const cleanBom = params.bomItems
    .map((item) => sanitizeBomDraft(item))
    .filter((x): x is ExtractedBomDraft => x !== null)
    .slice(0, 200);

  const cleanDoc = sanitizeKbDocPayload({
    title: params.title,
    category: params.category,
    docType: params.docType,
    modelCode: params.modelCode,
    variation: params.variation,
    summary: params.summary,
    extractedText: params.extractedText,
    sourceFileName: params.sourceFileName,
    mimeType: params.mimeType,
    fileUrl: params.fileUrl,
    tags: params.tags,
    partCount: cleanBom.length,
    status: 'active',
    createdBy: params.uid,
  });

  try {
    // Write parent kb_doc first so exists() check on bom_items succeeds cleanly
    const parentBatch = writeBatch(db);
    parentBatch.set(doc(db, KB_COLLECTION, docId), {
      ...cleanDoc,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await parentBatch.commit();

    // Commit linked BOM rows in chunks of 400 (Firestore batch limit is 500)
    if (cleanBom.length > 0) {
      const bomCategory = normalizeCategory(cleanDoc.category);
      const batch = writeBatch(db);
      for (let i = 0; i < cleanBom.length; i++) {
        const item = cleanBom[i];
        const itemId = generateSafeId('bom');
        batch.set(doc(db, BOM_COLLECTION, itemId), {
          docId,
          category: bomCategory,
          partNumber: item.partNumber,
          description: item.description,
          specification: item.specification,
          manufacturer: item.manufacturer,
          qty: item.qty,
          unit: item.unit,
          referenceTag: item.referenceTag,
          status: 'active',
          createdBy: params.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${KB_COLLECTION}/${docId}`);
  }
}

export async function updateKbDocStatus(docId: string, nextStatus: KbStatus): Promise<void> {
  try {
    await updateDoc(doc(db, KB_COLLECTION, docId), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });

    // Keep linked BOM items visibility synced
    const q = query(collection(db, BOM_COLLECTION), where('docId', '==', docId), limit(300));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.forEach((d) => {
        batch.update(d.ref, { status: nextStatus, updatedAt: serverTimestamp() });
      });
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${KB_COLLECTION}/${docId}`);
  }
}

export async function deleteKbDocAndBom(docId: string): Promise<void> {
  try {
    const q = query(collection(db, BOM_COLLECTION), where('docId', '==', docId), limit(300));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(doc(db, KB_COLLECTION, docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${KB_COLLECTION}/${docId}`);
  }
}
