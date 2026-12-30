import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import multer from 'multer';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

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
function getAiClient(): GoogleGenAI {
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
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

// Serve stored uploaded files safely (read-only)
app.get('/api/files/:fileName', (req, res) => {
  const fileName = req.params.fileName || '';
  if (!/^[a-zA-Z0-9_\-]+\.(png|jpg|jpeg|webp|pdf|csv|tsv|txt|json|md)$/.test(fileName)) {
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
    if (!process.env.GEMINI_API_KEY) {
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
    const isText =
      mimeType.startsWith('text/') ||
      mimeType === 'application/json' ||
      ['.csv', '.tsv', '.txt', '.md', '.json'].includes(ext);

    if (!isImage && !isPdf && !isText) {
      res.status(400).json({
        error: 'Supported formats: PNG, JPG, WEBP, PDF, CSV, TSV, TXT, MD, JSON.',
      });
      return;
    }

    const extractionPrompt = [
      'You are an expert HVAC & BMS/SCX electrical controls engineer for Delta DCM.',
      `Analyze the attached engineering document (filename: "${originalName}").`,
      'AUTO-ROUTING RULES (CRITICAL):',
      '- Classify "category" STRICTLY as one of the 8 Delta DCM equipment families: "SCX", "CHX", "CHW", "UW", "UX", "Fan Coil Units", "Air Handling Units", or "UCEH" (Headway / الهيد واي). Use both the filename and any title block / schematic header text.',
      '- Extract the exact "modelCode" ONLY as the clean model number/code (for example, for "SCX-3006" or "SCX 3006 Wiring" return modelCode: "3006"; for "SCX-4006" return "4006"; for other families return the concise unit model code shown in the title block or filename). If multiple models are clearly covered, pick the primary model code.',
      '- Set "docType" accurately: "wiring_diagram" for electrical schematics/wiring diagrams/terminal layouts, "bom" for Bill of Materials/parts lists, "manual" for manuals/guides, "datasheet" for spec sheets, "note" for field notes.',
      '- Extract "variation" (configuration variant) when the schematic or filename indicates a condenser/option combination. Look for:',
      '  * Condenser (كوندنسر / condensing unit / condenser fan)',
      '  * Hot Gas (هوت جاز / HGV / hot gas bypass / hot gas solenoid)',
      '  * Crankcase Heater (كرانك كيس هيتر / CCH / oil heater)',
      '  * Evaporator Fan (مروحة المبخر / evap fan / EF / evaporator blower)',
      '  Join detected options with " + " in this exact order: "Condenser", "Hot Gas", "Crankcase Heater", "Evaporator Fan" (e.g. "Condenser", "Condenser + Hot Gas", "Condenser + Crankcase Heater", "Condenser + Hot Gas + Crankcase Heater", "Condenser + Hot Gas + Crankcase Heater + Evaporator Fan"). If no variation applies, return "".',
      'TECHNICAL EXTRACTION:',
      'For wiring diagrams: extract EVERY visible controller model, terminal block number, DI/DO/AI/AO mapping, wire color/label, relay/contactor/breaker tag, power supply voltage (e.g. 24VAC, 230VAC, 380V 3Ph), sensors, actuators, valve/damper interlocks, and sequence of operation.',
      'For Bill of Materials (BOM) files: extract EVERY part number, description, technical specification, manufacturer, quantity, unit, and panel reference tag into bomItems (up to 150 rows).',
      'Return strict JSON matching the schema. Do not invent facts that are not present in the document.',
    ].join('\n');

    const schema = {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Clean concise title for the document.' },
        category: {
          type: 'string',
          enum: ['SCX', 'CHX', 'CHW', 'UW', 'UX', 'Fan Coil Units', 'Air Handling Units', 'UCEH'],
        },
        docType: {
          type: 'string',
          enum: ['wiring_diagram', 'bom', 'manual', 'datasheet', 'note'],
        },
        modelCode: {
          type: 'string',
          description: 'Exact short model number/code (e.g. "3006", "4006", or unit model ID from filename/title block).',
        },
        variation: {
          type: 'string',
          description: 'Optional equipment variation joined with " + ", e.g. "Condenser", "Condenser + Hot Gas", "Condenser + Crankcase Heater", "Condenser + Hot Gas + Crankcase Heater", or with "Evaporator Fan". Empty string if none.',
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
    } else {
      rawTextContent = file.buffer.toString('utf8');
      const truncatedForAnalysis = rawTextContent.slice(0, 90000);
      inputContent = `${extractionPrompt}\n\n--- FILE CONTENT ---\n${truncatedForAnalysis}`;
    }

    const interaction = await getAiClient().interactions.create({
      model: 'gemini-helium',
      input: inputContent,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      },
    });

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

    // For text/CSV/JSON files, preserve full raw text if longer than AI summary
    let finalExtractedText = String(parsed.extractedText || '').trim();
    if (isText && rawTextContent.trim()) {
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
    if (!process.env.GEMINI_API_KEY) {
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

    // Prepare SSE stream
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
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

    const stream = await getAiClient().interactions.create({
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: fullPrompt,
      stream: true,
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
    });

    for await (const event of stream) {
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        res.write(`data: ${JSON.stringify({ type: 'delta', text: event.delta.text })}\n\n`);
      }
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
