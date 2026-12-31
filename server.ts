import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import multer from 'multer';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import * as XLSX from 'xlsx';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Uploads directory for previewing diagrams & reference files (with writable tmpdir fallback)
let uploadsDir = path.resolve(process.cwd(), 'data', 'uploads');
try {
  fs.mkdirSync(uploadsDir, { recursive: true });
} catch {
  uploadsDir = path.join(os.tmpdir(), 'delta-dcm-uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
}

app.use(express.json({ limit: '6mb' }));

// Lazily initialized server-side Gemini client so startup never warns/throws before key injection
let cachedAi: GoogleGenAI | null = null;
let cachedKey = '';
function getCleanApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
}
function getAiClient(): GoogleGenAI {
  const key = getCleanApiKey();
  if (!cachedAi || cachedKey !== key) {
    cachedKey = key;
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAi;
}

const ALLOWED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.pdf',
  '.xlsx',
  '.xls',
  '.xlsm',
  '.csv',
  '.tsv',
  '.txt',
  '.json',
  '.md',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function safeErrorDetails(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API key check required. Please verify your Gemini API key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'AI quota reached temporarily. Please wait a moment and try again.',
    };
  }
  return {
    status: 500,
    message: raw || 'Server error processing request.',
  };
}

function getSafeMimeType(fileName: string, providedMime: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  if (ext === '.xlsm') return 'application/vnd.ms-excel.sheet.macroEnabled.12';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.tsv') return 'text/tab-separated-values';
  if (ext === '.json') return 'application/json';
  if (ext === '.md') return 'text/markdown';
  if (ext === '.txt') return 'text/plain';
  return providedMime || 'application/octet-stream';
}

function persistUploadedFile(originalName: string, buffer: Buffer): string {
  const rawExt = path.extname(originalName).toLowerCase();
  const ext = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : '';
  if (!ext) return '';
  const safeName = `dcm_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
  const fullPath = path.join(uploadsDir, safeName);
  fs.writeFileSync(fullPath, buffer);
  return `/api/files/${safeName}`;
}

// Health endpoint
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'Delta DCM AI Technical Support' });
});

// --- Read-only Firestore REST fallback for active public KB docs & BOM rows ---
interface FirebasePublicConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

let cachedFirebaseConfig: FirebasePublicConfig | null = null;
function getFirebasePublicConfig(): FirebasePublicConfig | null {
  if (cachedFirebaseConfig) return cachedFirebaseConfig;
  const candidates = [
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (raw?.projectId && raw?.firestoreDatabaseId) {
        cachedFirebaseConfig = {
          projectId: String(raw.projectId),
          firestoreDatabaseId: String(raw.firestoreDatabaseId),
        };
        return cachedFirebaseConfig;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function decodeFirestoreValue(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return String(value.stringValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) {
    const ms = Date.parse(String(value.timestampValue));
    if (Number.isNaN(ms)) return null;
    const seconds = Math.floor(ms / 1000);
    const nanoseconds = (ms - seconds * 1000) * 1_000_000;
    return { seconds, nanoseconds };
  }
  if ('arrayValue' in value) {
    const vals = value.arrayValue?.values;
    return Array.isArray(vals) ? vals.map(decodeFirestoreValue) : [];
  }
  if ('mapValue' in value) {
    const fields = value.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDocument(doc: any): Record<string, any> | null {
  if (!doc?.name || !doc?.fields) return null;
  const parts = String(doc.name).split('/');
  const id = parts[parts.length - 1];
  const obj: Record<string, any> = { id };
  for (const [key, val] of Object.entries(doc.fields)) {
    obj[key] = decodeFirestoreValue(val);
  }
  return obj;
}

async function queryActiveCollectionRest(
  cfg: FirebasePublicConfig,
  collectionId: 'kb_docs' | 'bom_items',
  rowLimit: number,
): Promise<Record<string, any>[]> {
  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    cfg.projectId,
  )}/databases/${encodeURIComponent(cfg.firestoreDatabaseId)}/documents:runQuery`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'EQUAL',
            value: { stringValue: 'active' },
          },
        },
        limit: rowLimit,
      },
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Firestore REST returned HTTP ${response.status} for ${collectionId}`);
  }

  const rows = (await response.json()) as any[];
  if (!Array.isArray(rows)) return [];
  return rows
    .map((entry) => decodeFirestoreDocument(entry?.document))
    .filter((doc): doc is Record<string, any> => doc !== null);
}

app.get('/api/public-kb', async (_req, res) => {
  try {
    const cfg = getFirebasePublicConfig();
    if (!cfg) {
      res.status(503).json({ error: 'Firebase configuration is unavailable on the server.' });
      return;
    }
    const [rawDocs, rawBom] = await Promise.all([
      queryActiveCollectionRest(cfg, 'kb_docs', 100),
      queryActiveCollectionRest(cfg, 'bom_items', 500),
    ]);

    const docs = rawDocs.sort((a, b) => {
      const ta = Number(a.updatedAt?.seconds ?? 0);
      const tb = Number(b.updatedAt?.seconds ?? 0);
      return tb - ta;
    });
    const bomItems = rawBom.sort((a, b) =>
      String(a.partNumber || '').localeCompare(String(b.partNumber || '')),
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json({ docs, bomItems });
  } catch (err) {
    console.error('public-kb error:', err);
    res.status(502).json({ error: 'Unable to fetch active knowledge base records.' });
  }
});

// Serve stored uploaded files safely (read-only)
app.get('/api/files/:fileName', (req, res) => {
  const fileName = req.params.fileName || '';
  if (!/^[a-zA-Z0-9_\-]+\.(png|jpg|jpeg|webp|pdf|xlsx|xls|xlsm|csv|tsv|txt|json|md)$/.test(fileName)) {
    res.status(400).json({ error: 'Invalid file identifier.' });
    return;
  }
  const target = path.resolve(uploadsDir, fileName);
  if (!target.startsWith(uploadsDir) || !fs.existsSync(target)) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(target);
});

// Extract structured engineering specs, terminal tables, and BOM rows via Gemini
app.post('/api/extract-document', upload.single('file'), async (req, res) => {
  try {
    if (!getCleanApiKey()) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No file was uploaded.' });
      return;
    }

    const originalName = path.basename(file.originalname || 'document.txt').slice(0, 180);
    const mimeType = getSafeMimeType(originalName, file.mimetype);
    const ext = path.extname(originalName).toLowerCase();
    const fileUrl = persistUploadedFile(originalName, file.buffer);

    const isImage = mimeType.startsWith('image/');
    const isPdf = mimeType === 'application/pdf';
    const isExcel = ['.xlsx', '.xls', '.xlsm'].includes(ext);
    const isText =
      !isExcel &&
      (mimeType.startsWith('text/') ||
        mimeType === 'application/json' ||
        ['.csv', '.tsv', '.txt', '.md', '.json'].includes(ext));

    if (!isImage && !isPdf && !isExcel && !isText) {
      res.status(400).json({
        error: 'Supported formats: PNG, JPG, WEBP, PDF, XLSX, XLS, XLSM, CSV, TSV, TXT, MD, JSON.',
      });
      return;
    }

    const extractionPrompt = [
      'You are an expert HVAC & BMS/SCX electrical controls engineer for Delta DCM.',
      `Analyze the attached engineering document (filename: "${originalName}").`,
      'AUTO-ROUTING RULES (CRITICAL):',
      '- Classify "category" STRICTLY as one of the 8 Delta DCM equipment families: "SCX", "CHX", "CHW", "UW", "UX", "Fan Coil Units", "Air Handling Units", "UCEH" (Headway / الهيد واي), OR "General" when the file is general multi-model/cross-equipment reference data (such as a general Excel sheet, price/spec comparison, or master catalog). Use both the filename and any sheet names / header text.',
      '- Extract the exact "modelCode" ONLY as the clean model number/code (for example, for "SCX-3006" or "SCX 3006 Wiring" return modelCode: "3006"; for "SCX-4006" return "4006"). If the file is general data covering multiple models or families, return modelCode: "".',
      '- Set "docType" accurately: "wiring_diagram" for electrical schematics/wiring diagrams/terminal layouts, "bom" for Bill of Materials/parts lists, "layout" for machine dimensional drawings/general arrangement/footprint/unit layout plans, "manual" for manuals/guides, "datasheet" for spec sheets/general Excel technical data tables, "note" for field notes.',
      '- Extract "variation" (configuration variant) when the schematic, BOM, or filename indicates a condenser/option combination. Look for:',
      '  * Condenser Only (كوندنسر فقط / condensing unit / condenser fan with no hot gas and no crankcase heater)',
      '  * Condenser + Hot Gas (كوندنسر + هوت جاز / HGV / hot gas bypass / hot gas solenoid)',
      '  * Condenser + Hot Gas + Crankcase Heater (كوندنسر + هوت جاز + كرانك كيس هيتر / CCH / oil heater)',
      '  Return one of: "Condenser Only", "Condenser + Hot Gas", "Condenser + Hot Gas + Crankcase Heater". If another combination is explicitly printed, join options with " + ". If no variation applies (for example general Excel data, layout, or manual), return "".',
      'TECHNICAL EXTRACTION:',
      'For wiring diagrams: extract EVERY visible controller model, terminal block number, DI/DO/AI/AO mapping, wire color/label, relay/contactor/breaker tag, power supply voltage (e.g. 24VAC, 230VAC, 380V 3Ph), sensors, actuators, valve/damper interlocks, and sequence of operation.',
      'For Excel / Bill of Materials (BOM) files: extract EVERY part number, description, technical specification, manufacturer, quantity, unit, and panel reference tag into bomItems (up to 150 rows) if it is a BOM, and summarize all sheets clearly in extractedText.',
      'Return strict JSON matching the schema. Do not invent facts that are not present in the document.',
    ].join('\n');

    const schema = {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Clean concise title for the document.' },
        category: {
          type: 'string',
          enum: ['SCX', 'CHX', 'CHW', 'UW', 'UX', 'Fan Coil Units', 'Air Handling Units', 'UCEH', 'General'],
        },
        docType: {
          type: 'string',
          enum: ['wiring_diagram', 'bom', 'layout', 'manual', 'datasheet', 'note'],
        },
        modelCode: {
          type: 'string',
          description: 'Exact short model number/code (e.g. "3006", "4006", or unit model ID from filename/title block).',
        },
        variation: {
          type: 'string',
          description: 'Optional equipment variation: "Condenser Only", "Condenser + Hot Gas", or "Condenser + Hot Gas + Crankcase Heater". Empty string if none.',
        },
        summary: { type: 'string', description: 'Clear 1-3 sentence technical summary.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 8 short technical tags (e.g. SCX, 24VAC, Modbus, VFD, CHW).',
        },
        extractedText: {
          type: 'string',
          description:
            'Comprehensive structured Markdown text capturing all terminal assignments, wiring notes, specs, sequences, alarms, and tables.',
        },
        bomItems: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              partNumber: { type: 'string' },
              description: { type: 'string' },
              specification: { type: 'string' },
              manufacturer: { type: 'string' },
              qty: { type: 'string' },
              unit: { type: 'string' },
              referenceTag: { type: 'string' },
            },
            required: ['partNumber', 'description'],
          },
        },
      },
      required: ['title', 'category', 'docType', 'modelCode', 'variation', 'summary', 'tags', 'extractedText', 'bomItems'],
    };

    let inputContent: any;
    let rawTextContent = '';

    if (isImage) {
      inputContent = [
        {
          type: 'image',
          mime_type: mimeType,
          data: file.buffer.toString('base64'),
        },
        {
          type: 'text',
          text: extractionPrompt,
        },
      ];
    } else if (isPdf) {
      inputContent = [
        {
          type: 'document',
          mime_type: 'application/pdf',
          data: file.buffer.toString('base64'),
        },
        {
          type: 'text',
          text: extractionPrompt,
        },
      ];
    } else if (isExcel) {
      const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: true });
      const sheetBlocks: string[] = [];
      for (const sheetName of workbook.SheetNames.slice(0, 12)) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false }).trim();
        if (!csv) continue;
        sheetBlocks.push(`### Sheet: ${sheetName}\n\n${csv}`);
      }
      rawTextContent = sheetBlocks.join('\n\n---\n\n');
      const truncatedForAnalysis = rawTextContent.slice(0, 90000);
      inputContent = `${extractionPrompt}\n\n--- EXCEL WORKBOOK (${workbook.SheetNames.length} sheet(s): ${workbook.SheetNames.join(', ')}) ---\n${truncatedForAnalysis}`;
    } else {
      rawTextContent = file.buffer.toString('utf8');
      const truncatedForAnalysis = rawTextContent.slice(0, 90000);
      inputContent = `${extractionPrompt}\n\n--- FILE CONTENT ---\n${truncatedForAnalysis}`;
    }

    const extractModelCandidates = ['gemini-3.5-flash-lite', 'gemini-helium'];
    let interaction: any = null;
    let lastExtractErr: unknown = null;

    for (const modelName of extractModelCandidates) {
      try {
        interaction = await getAiClient().interactions.create({
          model: modelName,
          input: inputContent,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema,
          },
        });
        break;
      } catch (modelErr: any) {
        lastExtractErr = modelErr;
        const msg = String(modelErr?.message || '');
        if (msg.includes('NOT_FOUND') || msg.includes('404')) {
          continue;
        }
        throw modelErr;
      }
    }

    if (!interaction) {
      throw lastExtractErr || new Error('No compatible AI model responded.');
    }

    const jsonStr = (interaction.output_text || '{}').trim();
    let parsed: any = {};
    try {
      parsed = JSON.parse(jsonStr);
    } catch {
      parsed = {
        title: originalName.replace(/\.[^.]+$/, ''),
        category: 'General',
        docType: isImage ? 'wiring_diagram' : 'manual',
        modelCode: '',
        summary: 'Uploaded engineering document.',
        tags: [],
        extractedText: interaction.output_text || rawTextContent,
        bomItems: [],
      };
    }

    // For text/CSV/JSON/Excel files, preserve full raw sheet/text content for AI search
    let finalExtractedText = String(parsed.extractedText || '').trim();
    if ((isText || isExcel) && rawTextContent.trim()) {
      const combined = finalExtractedText
        ? `${finalExtractedText}\n\n---\n### Raw Source Content\n\n${rawTextContent.trim()}`
        : rawTextContent.trim();
      finalExtractedText = combined.slice(0, 175000);
    } else {
      finalExtractedText = finalExtractedText.slice(0, 175000);
    }

    res.json({
      title: String(parsed.title || originalName.replace(/\.[^.]+$/, '')).slice(0, 160),
      category: parsed.category || 'General',
      docType: parsed.docType || (isImage ? 'wiring_diagram' : 'note'),
      modelCode: String(parsed.modelCode || '').slice(0, 80),
      variation: String(parsed.variation || '').slice(0, 100),
      summary: String(parsed.summary || '').slice(0, 1200),
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 10) : [],
      extractedText: finalExtractedText,
      bomItems: Array.isArray(parsed.bomItems) ? parsed.bomItems.slice(0, 200) : [],
      sourceFileName: originalName,
      mimeType,
      fileUrl,
    });
  } catch (err) {
    const info = safeErrorDetails(err);
    console.error('extract-document error:', err);
    res.status(info.status).json({ error: info.message });
  }
});

// Keyword scoring helper to select the most relevant KB docs & BOM rows
function tokenizeQuery(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-_.]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function scoreText(text: string, tokens: string[]): number {
  if (!tokens.length || !text) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) {
      score += tok.length >= 4 ? 3 : 1;
    }
  }
  return score;
}

// Streaming Technical Support Chat Endpoint (SSE)
app.post('/api/support-chat', async (req, res) => {
  try {
    if (!getCleanApiKey()) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }

    const {
      question,
      history = [],
      categoryFilter = 'All',
      modelFilter = '',
      docs = [],
      bomItems = [],
    } = req.body || {};
    const cleanQuestion = String(question || '').trim();
    if (!cleanQuestion) {
      res.status(400).json({ error: 'Question cannot be empty.' });
      return;
    }

    const qTokens = tokenizeQuery(cleanQuestion);
    const cleanModelFilter = String(modelFilter || '').trim().toLowerCase();

    // Filter docs optionally by equipment family & model
    const eligibleDocs = Array.isArray(docs)
      ? docs.filter((d: any) => {
          const catOk = categoryFilter === 'All' || d.category === categoryFilter;
          const modelOk =
            !cleanModelFilter ||
            String(d.modelCode || '').trim().toLowerCase() === cleanModelFilter;
          return catOk && modelOk;
        })
      : [];
    const allowedDocIds = new Set(eligibleDocs.map((d: any) => d.id));
    const eligibleBom = Array.isArray(bomItems)
      ? bomItems.filter((b: any) => {
          if (cleanModelFilter) return allowedDocIds.has(b.docId);
          return categoryFilter === 'All' || b.category === categoryFilter;
        })
      : [];

    // Rank docs by relevance (fallback: include recent docs if no exact keyword hit)
    const rankedDocs = eligibleDocs
      .map((d: any) => ({
        doc: d,
        score:
          scoreText(
            `${d.title || ''} ${d.modelCode || ''} ${d.category || ''} ${(d.tags || []).join(' ')} ${d.summary || ''} ${String(d.extractedText || '').slice(0, 6000)}`,
            qTokens,
          ) + (categoryFilter !== 'All' && d.category === categoryFilter ? 2 : 0),
      }))
      .sort((a: any, b: any) => b.score - a.score)
      .slice(0, 8);

    const rankedBom = eligibleBom
      .map((b: any) => ({
        item: b,
        score: scoreText(
          `${b.partNumber || ''} ${b.description || ''} ${b.specification || ''} ${b.manufacturer || ''} ${b.referenceTag || ''} ${b.category || ''}`,
          qTokens,
        ),
      }))
      .sort((a: any, b: any) => b.score - a.score)
      .slice(0, 60);

    // Build compact structured grounding context
    const docBlocks = rankedDocs.map(({ doc: d }: any, idx: number) => {
      const content = String(d.extractedText || '').slice(0, 14000);
      return [
        `[DOC ${idx + 1}] Title: ${d.title}`,
        `Category: ${d.category} | Type: ${d.docType} | Model: ${d.modelCode || 'N/A'} | Variation: ${d.variation || 'Standard'} | File: ${d.sourceFileName || 'Manual Entry'}`,
        d.summary ? `Summary: ${d.summary}` : '',
        content ? `Content:\n${content}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    });

    const bomBlock =
      rankedBom.length > 0
        ? [
            '### Bill of Materials (BOM) Entries',
            '| Category | Part Number | Description | Specification | Manufacturer | Qty | Unit | Ref Tag |',
            '| --- | --- | --- | --- | --- | --- | --- | --- |',
            ...rankedBom.map(
              ({ item: b }: any) =>
                `| ${b.category || ''} | ${b.partNumber || ''} | ${b.description || ''} | ${b.specification || ''} | ${b.manufacturer || ''} | ${b.qty || ''} | ${b.unit || ''} | ${b.referenceTag || ''} |`,
            ),
          ].join('\n')
        : '';

    const availableCats = Array.from(new Set(eligibleDocs.map((d: any) => d.category))).join(', ');

    const contextString =
      docBlocks.length > 0 || bomBlock
        ? `${docBlocks.join('\n\n---\n\n')}${bomBlock ? `\n\n---\n\n${bomBlock}` : ''}`
        : 'NO DOCUMENTS HAVE BEEN UPLOADED TO THE KNOWLEDGE BASE YET.';

    const systemInstruction = [
      'You are "Delta DCM AI Technical Support", an authoritative HVAC & BMS/SCX field technical support engineer.',
      'Your knowledge covers ONLY what is provided in the Delta DCM Knowledge Base below (Bills of Materials, SCX wiring diagrams, Chillers, Fan Coil Units / FCUs, Air Handling Units / AHUs, and manuals).',
      'LANGUAGE RULE:',
      '- Respond in the same language as the user question (clear, practical Arabic if asked in Arabic — keeping English technical terms like SCX, Chiller, AHU, FCU, DO1, DI1, 24VAC, part numbers, and terminal codes in English — or English if asked in English).',
      'STRICT GROUNDING RULES:',
      '1. Answer strictly from the provided Knowledge Base Documents and BOM table.',
      '2. Always cite the exact source document title, model code, terminal block/channel IDs, wire tags, part numbers, quantities, and specs whenever available.',
      '3. When listing BOM components, I/O points, or wiring terminals, format them cleanly as Markdown tables.',
      '4. Do NOT fabricate, guess, or hallucinate part numbers, wiring terminals, voltages, breaker ratings, or equipment specs that are not explicitly present in the provided records.',
      '5. If the Knowledge Base does not contain the answer (or is empty), state clearly and politely that this information is not yet available in the uploaded Delta DCM database, mention which categories are currently loaded, and suggest contacting the Delta DCM engineering team or uploading the missing BOM/wiring diagram in the Knowledge Upload Studio.',
      '6. Keep answers clear, well-structured, direct, and actionable for technicians on site.',
      `Currently matched categories in scope: ${availableCats || 'None yet'}.`,
      `Total docs available: ${eligibleDocs.length} | Total BOM rows available: ${eligibleBom.length}.`,
    ].join('\n');

    const recentHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .map((m: any) => `${m.role === 'assistant' ? 'Support Engineer' : 'User'}: ${String(m.content || '').slice(0, 1200)}`)
          .join('\n')
      : '';

    const fullPrompt = [
      '=== DELTA DCM KNOWLEDGE BASE ===',
      contextString,
      '=== END KNOWLEDGE BASE ===',
      recentHistory ? `\n=== CONVERSATION CONTEXT ===\n${recentHistory}\n=== END CONTEXT ===` : '',
      `\n=== CURRENT TECHNICAL QUESTION ===\n${cleanQuestion}`,
    ]
      .filter(Boolean)
      .join('\n');

    // Prepare SSE stream (disable reverse-proxy buffering on Render/Nginx/Cloudflare)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sources = rankedDocs
      .filter(({ score }: any, idx: number) => score > 0 || idx < 2)
      .slice(0, 4)
      .map(({ doc: d }: any) => ({
        id: d.id,
        title: d.title,
        category: d.category,
        modelCode: d.modelCode || '',
        docType: d.docType,
      }));

    res.write(`data: ${JSON.stringify({ type: 'sources', sources })}\n\n`);

    const chatModelCandidates = ['gemini-3.5-flash-lite', 'gemini-helium'];
    let stream: any = null;
    let lastModelErr: unknown = null;

    for (const modelName of chatModelCandidates) {
      try {
        stream = await getAiClient().interactions.create({
          model: modelName,
          system_instruction: systemInstruction,
          input: fullPrompt,
          stream: true,
          store: false,
        });
        break;
      } catch (modelErr: any) {
        lastModelErr = modelErr;
        const msg = String(modelErr?.message || '');
        if (msg.includes('NOT_FOUND') || msg.includes('404')) {
          continue;
        }
        throw modelErr;
      }
    }

    if (!stream) {
      throw lastModelErr || new Error('No compatible AI model responded.');
    }

    let emittedAnyText = false;
    for await (const event of stream) {
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        emittedAnyText = true;
        res.write(`data: ${JSON.stringify({ type: 'delta', text: event.delta.text })}\n\n`);
      }
    }

    if (!emittedAnyText) {
      res.write(
        `data: ${JSON.stringify({
          type: 'error',
          error: 'No response was returned by the AI model. Please verify GEMINI_API_KEY and try again.',
        })}\n\n`,
      );
      res.end();
      return;
    }

    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  } catch (err) {
    const info = safeErrorDetails(err);
    console.error('support-chat error:', err);
    if (!res.headersSent) {
      res.status(info.status).json({ error: info.message });
    } else {
      res.write(`data: ${JSON.stringify({ type: 'error', error: info.message })}\n\n`);
      res.end();
    }
  }
});

// Guarantee /api/* always responds with JSON (never falls through to index.html)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.path.startsWith('/api/')) {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'File exceeds the 15MB upload limit.' });
      return;
    }
    const info = safeErrorDetails(err);
    res.status(info.status).json({ error: info.message });
    return;
  }
  next(err);
});

// Mount Vite middleware in development or static dist in production
async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const candidateDistA = path.resolve(__dirname, 'dist');
    const candidateDistB = path.resolve(process.cwd(), 'dist');
    const distPath = fs.existsSync(path.join(candidateDistA, 'index.html'))
      ? candidateDistA
      : candidateDistB;
    app.use(express.static(distPath));
    app.use((req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(503).send('Application build (dist/index.html) is missing. Please run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Delta DCM AI Technical Support running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
