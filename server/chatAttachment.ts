import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getProviderConfigs } from './aiEngine.ts';
import { resolveLatestModel } from './modelRegistry.ts';

export interface ChatAttachmentPayload {
  url: string;
  name: string;
  kind: 'image' | 'document' | 'video' | 'audio';
  mimeType: string;
  size: number;
  extractedText?: string;
  note?: string;
}

const TEXT_EXTS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.xml', '.html', '.htm']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac']);

export function classifyAttachmentKind(filename: string, mimeType: string): ChatAttachmentPayload['kind'] {
  const ext = path.extname(filename).toLowerCase();
  if (IMAGE_EXTS.has(ext) || mimeType.startsWith('image/')) return 'image';
  if (VIDEO_EXTS.has(ext) || mimeType.startsWith('video/')) return 'video';
  if (AUDIO_EXTS.has(ext) || mimeType.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Pure-Node ZIP entry extractor for .docx (word/document.xml) with zero external packages. */
function extractDocxText(buffer: Buffer): string {
  try {
    // Locate End of Central Directory (PK\x05\x06)
    let eocd = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
      if (buffer.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return '';
    const cdOffset = buffer.readUInt32LE(eocd + 16);
    const cdEntries = buffer.readUInt16LE(eocd + 10);

    let pos = cdOffset;
    const chunks: string[] = [];
    for (let n = 0; n < cdEntries && pos + 46 <= buffer.length; n++) {
      if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
      const compression = buffer.readUInt16LE(pos + 10);
      const compSize = buffer.readUInt32LE(pos + 20);
      const nameLen = buffer.readUInt16LE(pos + 28);
      const extraLen = buffer.readUInt16LE(pos + 30);
      const commentLen = buffer.readUInt16LE(pos + 32);
      const localHeaderOffset = buffer.readUInt32LE(pos + 42);
      const entryName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      pos += 46 + nameLen + extraLen + commentLen;

      if (entryName === 'word/document.xml' || /^word\/header\d*\.xml$/.test(entryName)) {
        if (localHeaderOffset + 30 > buffer.length) continue;
        const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
        const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const raw = buffer.subarray(dataStart, dataStart + compSize);
        let xml = '';
        if (compression === 0) {
          xml = raw.toString('utf8');
        } else if (compression === 8) {
          xml = zlib.inflateRawSync(raw).toString('utf8');
        }
        if (xml) {
          const text = xml
            .replace(/<w:p[^>]*>/g, '\n')
            .replace(/<w:tab\/>/g, ' ')
            .replace(/<w:br[^>]*\/>/g, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          if (text) chunks.push(text);
        }
      }
    }
    return chunks.join('\n\n').slice(0, 18000);
  } catch {
    return '';
  }
}

/** Uses live Claude Vision/PDF or OpenAI Vision to extract Thai/English text and details from an image or PDF. */
async function analyzeBinaryWithAi(
  buffer: Buffer,
  mimeType: string,
  kind: 'image' | 'pdf',
  filename: string
): Promise<string> {
  // Guard max inline payload (8 MB for PDF, 6 MB for image)
  if (buffer.length > (kind === 'pdf' ? 8 * 1024 * 1024 : 6 * 1024 * 1024)) {
    return '';
  }
  const cfg = getProviderConfigs();
  const b64 = buffer.toString('base64');
  const prompt =
    kind === 'pdf'
      ? `อ่านเอกสาร PDF ชื่อ "${filename}" แล้วสรุปและถอดข้อความสำคัญทั้งหมดเป็นภาษาไทยอย่างครบถ้วน (ชื่อโครงการ วันที่ สถานที่ หลักสูตร ตัวเลข รายละเอียด ช่องทางติดต่อ และข้อเท็จจริงสำคัญทุกข้อ) ห้ามแต่งเติมสิ่งที่ไม่มีในเอกสาร`
      : `วิเคราะห์รูปภาพชื่อ "${filename}" อย่างละเอียดเป็นภาษาไทย: 1) ถอดข้อความภาษาไทย/อังกฤษทั้งหมดที่ปรากฏในภาพแบบตรงตัว (OCR) 2) อธิบายเนื้อหา บุคคล สถานที่ และบริบทในภาพ เพื่อนำไปใช้ประกอบการเขียนข่าว/บทความ`;

  // 1) Anthropic Claude (supports BOTH native PDF documents AND images natively!)
  if (cfg.claude.apiKey) {
    try {
      const model = await resolveLatestModel({
        provider: 'claude',
        capability: 'text',
        requestedModel: cfg.claude.model,
        apiKeyOverride: cfg.claude.apiKey,
      });
      const contentBlock =
        kind === 'pdf'
          ? {
              type: 'document',
              source: { type: 'base64', media_type: 'application/pdf', data: b64 },
            }
          : {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mimeType || 'image/jpeg',
                data: b64,
              },
            };
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': cfg.claude.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: 2400,
          messages: [
            {
              role: 'user',
              content: [contentBlock, { type: 'text', text: prompt }],
            },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as any;
        const text = (data?.content || [])
          .filter((c: any) => c?.type === 'text')
          .map((c: any) => String(c.text || ''))
          .join('\n')
          .trim();
        if (text) return text.slice(0, 14000);
      }
    } catch {
      /* fallback to OpenAI */
    }
  }

  // 2) OpenAI Chat Completions (supports images and PDF file inputs on modern GPT models)
  if (cfg.openai.apiKey) {
    try {
      const model = await resolveLatestModel({
        provider: 'openai',
        capability: 'text',
        requestedModel: cfg.openai.model,
        apiKeyOverride: cfg.openai.apiKey,
      });
      const contentParts: any[] =
        kind === 'pdf'
          ? [
              {
                type: 'file',
                file: {
                  filename,
                  file_data: `data:application/pdf;base64,${b64}`,
                },
              },
              { type: 'text', text: prompt },
            ]
          : [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mimeType || 'image/jpeg'};base64,${b64}`,
                },
              },
              { type: 'text', text: prompt },
            ];
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.openai.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: contentParts }],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as any;
        const text = String(data?.choices?.[0]?.message?.content || '').trim();
        if (text) return text.slice(0, 14000);
      }
    } catch {
      /* fallback below */
    }
  }

  return '';
}

export async function extractAttachmentInfo(params: {
  filePath: string;
  originalName: string;
  mimeType: string;
  publicUrl: string;
  size: number;
}): Promise<ChatAttachmentPayload> {
  const kind = classifyAttachmentKind(params.originalName, params.mimeType);
  const ext = path.extname(params.originalName).toLowerCase();
  const buffer = fs.readFileSync(params.filePath);

  let extractedText = '';
  let note = '';

  if (kind === 'document') {
    if (TEXT_EXTS.has(ext) || params.mimeType.startsWith('text/')) {
      extractedText = buffer.toString('utf8').replace(/\0/g, '').trim().slice(0, 18000);
      note = extractedText
        ? `อ่านข้อความจากไฟล์สำเร็จ (${extractedText.length.toLocaleString()} ตัวอักษร)`
        : 'อัปโหลดไฟล์สำเร็จ (ไม่พบข้อความในไฟล์)';
    } else if (ext === '.docx') {
      extractedText = extractDocxText(buffer);
      note = extractedText
        ? `อ่านเนื้อหาเอกสาร Word (.docx) สำเร็จ (${extractedText.length.toLocaleString()} ตัวอักษร)`
        : 'อัปโหลดเอกสาร Word สำเร็จ';
    } else if (ext === '.pdf' || params.mimeType === 'application/pdf') {
      extractedText = await analyzeBinaryWithAi(buffer, 'application/pdf', 'pdf', params.originalName);
      note = extractedText
        ? `อ่านข้อมูลจากเอกสาร PDF ด้วย AI สำเร็จ (${extractedText.length.toLocaleString()} ตัวอักษร)`
        : 'อัปโหลดไฟล์ PDF สำเร็จ (แนะนำไฟล์ขนาดไม่เกิน 8 MB เพื่อให้ AI อ่านเนื้อหาได้)';
    } else {
      note = 'อัปโหลดไฟล์เอกสารสำเร็จ';
    }
  } else if (kind === 'image') {
    extractedText = await analyzeBinaryWithAi(
      buffer,
      params.mimeType || 'image/jpeg',
      'image',
      params.originalName
    );
    note = extractedText
      ? 'อัปโหลดรูปภาพและอ่านข้อมูลในภาพ (OCR/Vision) สำเร็จ'
      : 'อัปโหลดรูปภาพสำเร็จ (พร้อมใช้เป็นรูปปกหรือภาพประกอบ)';
  } else if (kind === 'video') {
    note = 'อัปโหลดวิดีโอสำเร็จ (พร้อมแนบกับบทความหรือโพสต์โซเชียล)';
  } else {
    note = 'อัปโหลดไฟล์เสียงสำเร็จ';
  }

  return {
    url: params.publicUrl,
    name: params.originalName,
    kind,
    mimeType: params.mimeType,
    size: params.size,
    extractedText: extractedText || undefined,
    note,
  };
}
