import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { db, IS_SERVERLESS } from './db.ts';
import { uploadMediaToCloudBlob } from './cloudSync.ts';
import {
  getGeminiModelMethods,
  resolveLatestElevenLabsVoice,
  resolveLatestModel,
} from './modelRegistry.ts';
import { SECRET_SETTING_KEYS, decryptSecretValue } from './secretVault.ts';
import { runWithFailover } from './aiRouter.ts';

const execFileAsync = promisify(execFile);

let cachedLocalFfmpeg: boolean | null = null;
export function isLocalFfmpegAvailable(): boolean {
  if (IS_SERVERLESS || process.env.DISABLE_LOCAL_FFMPEG_VIDEO === '1') return false;
  if (cachedLocalFfmpeg !== null) return cachedLocalFfmpeg;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
    cachedLocalFfmpeg = true;
  } catch {
    cachedLocalFfmpeg = false;
  }
  return cachedLocalFfmpeg;
}

export const UPLOADS_ROOT = IS_SERVERLESS
  ? '/tmp/komkrit-uploads'
  : process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.resolve(process.cwd(), 'uploads');
const IMAGES_DIR = path.join(UPLOADS_ROOT, 'images');
const VIDEOS_DIR = path.join(UPLOADS_ROOT, 'videos');
const AUDIO_DIR = path.join(UPLOADS_ROOT, 'audio');

for (const dir of [UPLOADS_ROOT, IMAGES_DIR, VIDEOS_DIR, AUDIO_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function getSettingValue(key: string, envFallback?: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (row && row.value && row.value.trim()) {
    const raw = row.value.trim();
    const val = SECRET_SETTING_KEYS.has(key) ? decryptSecretValue(raw, key) : raw;
    if (val) return val;
  }
  if (envFallback && process.env[envFallback]?.trim()) {
    return process.env[envFallback]!.trim();
  }
  return '';
}

async function resolveLocalAssetPath(urlOrPath?: string): Promise<string | null> {
  if (!urlOrPath) return null;
  const clean = urlOrPath.trim();
  if (!clean) return null;
  if (clean.startsWith('data:')) {
    const match = clean.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      const mime = match[1];
      const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
      const tmpPath = path.join(IMAGES_DIR, `inline-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`);
      fs.writeFileSync(tmpPath, Buffer.from(match[2], 'base64'));
      return tmpPath;
    }
  }
  if (clean.startsWith('https://') || clean.startsWith('http://')) {
    try {
      const parsed = new URL(clean);
      const base = path.basename(parsed.pathname) || `remote-${Date.now()}.bin`;
      const targetDir = base.endsWith('.mp4') || base.endsWith('.mov')
        ? VIDEOS_DIR
        : base.endsWith('.mp3') || base.endsWith('.wav')
        ? AUDIO_DIR
        : IMAGES_DIR;
      const cachedPath = path.join(targetDir, base);
      if (fs.existsSync(cachedPath)) return cachedPath;
      const dl = await fetch(clean);
      if (dl.ok) {
        fs.writeFileSync(cachedPath, Buffer.from(await dl.arrayBuffer()));
        return cachedPath;
      }
    } catch {
      return null;
    }
  }
  if (clean.startsWith('/uploads/')) {
    const abs = path.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ''));
    if (fs.existsSync(abs)) return abs;
  }
  if (clean.startsWith('/images/')) {
    const pubAbs = path.resolve(process.cwd(), 'public', clean.replace(/^\//, ''));
    if (fs.existsSync(pubAbs)) return pubAbs;
    const distAbs = path.resolve(process.cwd(), 'dist', clean.replace(/^\//, ''));
    if (fs.existsSync(distAbs)) return distAbs;
  }
  if (fs.existsSync(clean)) {
    return clean;
  }
  return null;
}

function guessMimeType(filePath: string, fallback: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.mp3') return 'audio/mpeg';
  return fallback;
}

function normalizeGeminiFileUri(uri?: string): string {
  if (!uri) return '';
  const match = uri.match(/files\/([a-zA-Z0-9_-]+)/);
  if (match) {
    return `https://generativelanguage.googleapis.com/files/${match[1]}`;
  }
  return uri.split('?')[0];
}

async function uploadLocalFileToGemini(
  ai: GoogleGenAI,
  localPath: string,
  defaultMime: string
): Promise<{ uri: string; mimeType: string }> {
  const mimeType = guessMimeType(localPath, defaultMime);
  let uploaded = await ai.files.upload({
    file: localPath,
    config: { mimeType },
  });

  // Poll until file finishes processing
  let attempts = 0;
  while (uploaded.state === 'PROCESSING' && attempts < 45) {
    await new Promise((r) => setTimeout(r, 2000));
    if (uploaded.name) {
      uploaded = await ai.files.get({ name: uploaded.name });
    }
    attempts++;
  }

  if (uploaded.state === 'FAILED') {
    throw new Error(`อัปโหลดไฟล์อ้างอิงไปยัง Gemini Files API ไม่สำเร็จ (${path.basename(localPath)})`);
  }

  const uri = normalizeGeminiFileUri(uploaded.uri);
  if (!uri) {
    throw new Error('ไม่ได้รับ File URI จาก Gemini Files API');
  }
  return { uri, mimeType: uploaded.mimeType || mimeType };
}

async function recordMediaAsset(params: {
  mediaType: 'image' | 'video' | 'audio';
  provider: string;
  model: string;
  prompt: string;
  fileUrl: string;
  mimeType: string;
  aspectRatio?: string;
  durationSec?: number;
  resolution?: string;
  interactionId?: string;
  workflowId?: number | null;
  reviewStatus?: 'pending_review' | 'approved';
  thaiSummary?: string;
}) {
  let finalFileUrl = params.fileUrl;
  if (IS_SERVERLESS && finalFileUrl.startsWith('/uploads/')) {
    const abs = path.join(UPLOADS_ROOT, finalFileUrl.replace(/^\/uploads\//, ''));
    if (fs.existsSync(abs)) {
      const buf = fs.readFileSync(abs);
      const cloudUrl = await uploadMediaToCloudBlob(buf, path.basename(abs), params.mimeType);
      if (cloudUrl) {
        finalFileUrl = cloudUrl;
      } else if (params.mediaType === 'image' && buf.length <= 4 * 1024 * 1024) {
        finalFileUrl = `data:${params.mimeType};base64,${buf.toString('base64')}`;
      }
    }
  }

  const now = new Date().toISOString();
  const reviewStatus = params.reviewStatus || 'pending_review';
  const thaiSummary = params.thaiSummary || '';
  const res = db
    .prepare(
      `INSERT INTO ai_media_assets (
        media_type, provider, model, prompt, file_url, mime_type,
        aspect_ratio, duration_sec, resolution, interaction_id, workflow_id,
        review_status, thai_summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.mediaType,
      params.provider,
      params.model,
      params.prompt,
      finalFileUrl,
      params.mimeType,
      params.aspectRatio || '',
      params.durationSec || 0,
      params.resolution || '',
      params.interactionId || '',
      params.workflowId ?? null,
      reviewStatus,
      thaiSummary,
      now
    );

  return {
    id: Number(res.lastInsertRowid),
    ...params,
    fileUrl: finalFileUrl,
    reviewStatus,
    thaiSummary,
    createdAt: now,
  };
}

// ============================================================================
// 1. REAL AI IMAGE GENERATION (Live Model Discovery: Google Gemini / Imagen / OpenAI)
// ============================================================================
async function generateRealImageOnce(params: {
  prompt: string;
  provider?: 'gemini' | 'openai';
  model?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3';
  imageSize?: '1K' | '2K';
  workflowId?: number | null;
  thaiSummary?: string;
  reviewStatus?: 'pending_review' | 'approved';
}) {
  const prompt = params.prompt?.trim();
  if (!prompt) {
    throw new Error('กรุณาระบุ Prompt สำหรับสร้างรูปภาพ');
  }

  const geminiKey =
    getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
    getSettingValue('gemini_api_key', 'GOOGLE_API_KEY');
  const openaiKey = getSettingValue('openai_api_key', 'OPENAI_API_KEY');

  const chosenProvider =
    params.provider || (geminiKey ? 'gemini' : openaiKey ? 'openai' : 'gemini');

  if (chosenProvider === 'gemini') {
    if (!geminiKey) {
      throw new Error(
        'ยังไม่ได้ตั้งค่า Google Gemini API Key สำหรับสร้างภาพจริง — กรุณาใส่คีย์ในเมนู "ตั้งค่า API Keys & Providers"'
      );
    }

    const model = await resolveLatestModel({
      provider: 'gemini',
      capability: 'image',
      requestedModel: params.model || getSettingValue('gemini_image_model'),
      apiKeyOverride: geminiKey,
    });
    const methods = await getGeminiModelMethods(geminiKey, model);
    const aspectRatio = params.aspectRatio || '16:9';
    const ai = new GoogleGenAI({ apiKey: geminiKey });

    let imgBuffer: Buffer | null = null;
    let ext = 'png';
    let mimeType = 'image/png';
    let interactionId = '';

    if (methods.includes('predict') || /^imagen/i.test(model)) {
      const imResp = await ai.models.generateImages({
        model,
        prompt,
        config: {
          numberOfImages: 1,
          aspectRatio,
          outputMimeType: 'image/png',
        },
      });
      const b64 = imResp?.generatedImages?.[0]?.image?.imageBytes;
      if (b64) {
        imgBuffer = Buffer.from(b64, 'base64');
      }
    } else if (methods.includes('generateContent')) {
      let genResp: any;
      try {
        genResp = await ai.models.generateContent({
          model,
          contents: `${prompt} (Aspect ratio: ${aspectRatio})`,
          config: {
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio },
          } as any,
        });
      } catch {
        genResp = await ai.models.generateContent({
          model,
          contents: `${prompt} (Aspect ratio: ${aspectRatio})`,
          config: {
            responseModalities: ['TEXT', 'IMAGE'],
          } as any,
        });
      }

      const parts: any[] = genResp?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p?.inlineData?.data);
      if (imgPart?.inlineData?.data) {
        mimeType = imgPart.inlineData.mimeType || 'image/png';
        if (mimeType.includes('jpeg') || mimeType.includes('jpg')) ext = 'jpg';
        else if (mimeType.includes('webp')) ext = 'webp';
        imgBuffer = Buffer.from(imgPart.inlineData.data, 'base64');
      }
    } else {
      const interaction = await ai.interactions.create({
        model,
        input: prompt,
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
          image_size: params.imageSize || '1K',
          mime_type: 'image/png',
        } as any,
      });

      interactionId = interaction.id || '';
      const outImg = interaction.output_image as any;
      mimeType = outImg?.mime_type || 'image/png';
      if (mimeType.includes('jpeg') || mimeType.includes('jpg')) {
        ext = 'jpg';
      }

      if (outImg?.data) {
        imgBuffer = Buffer.from(outImg.data, 'base64');
      } else if (outImg?.uri) {
        const r = await fetch(outImg.uri, {
          headers: { 'x-goog-api-key': geminiKey },
        });
        if (!r.ok) {
          throw new Error(`ดาวน์โหลดรูปภาพจาก Gemini URI ไม่สำเร็จ (HTTP ${r.status})`);
        }
        imgBuffer = Buffer.from(await r.arrayBuffer());
      }
    }

    if (!imgBuffer || imgBuffer.length === 0) {
      throw new Error(
        `โมเดล ${model} ไม่ได้ส่งข้อมูลรูปภาพกลับมา กรุณาตรวจสอบสิทธิ์ API Key หรือเลือกโมเดลรูปภาพอื่นจากรายการล่าสุด`
      );
    }

    const filename = `gemini-img-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`;
    const absPath = path.join(IMAGES_DIR, filename);
    fs.writeFileSync(absPath, imgBuffer);
    const fileUrl = `/uploads/images/${filename}`;

    return await recordMediaAsset({
      mediaType: 'image',
      provider: 'gemini',
      model,
      prompt,
      fileUrl,
      mimeType,
      aspectRatio,
      interactionId,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus,
    });
  }

  // OpenAI Image API (Live Model Discovery)
  if (!openaiKey) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า OpenAI API Key สำหรับสร้างภาพจริง — กรุณาใส่คีย์ในเมนู "ตั้งค่า API Keys & Providers"'
    );
  }

  const model = await resolveLatestModel({
    provider: 'openai',
    capability: 'image',
    requestedModel: params.model || getSettingValue('openai_image_model'),
    apiKeyOverride: openaiKey,
  });

  const isLegacyDalle = /^dall-e/i.test(model);
  const legacySize =
    params.aspectRatio === '9:16'
      ? '1024x1792'
      : params.aspectRatio === '1:1'
      ? '1024x1024'
      : '1792x1024';
  const modernSize =
    params.aspectRatio === '9:16'
      ? '1024x1536'
      : params.aspectRatio === '1:1'
      ? '1024x1024'
      : '1536x1024';

  const bodyPayload: Record<string, any> = {
    model,
    prompt,
    n: 1,
    size: isLegacyDalle ? legacySize : modernSize,
  };
  if (isLegacyDalle) {
    bodyPayload.response_format = 'b64_json';
  }

  let data: any = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openaiKey}`,
      },
      body: JSON.stringify(bodyPayload),
    });

    data = (await resp.json()) as any;
    if (resp.ok) break;

    const errMsg = String(data?.error?.message || '');
    if (/response_format/i.test(errMsg) && 'response_format' in bodyPayload) {
      delete bodyPayload.response_format;
      continue;
    }
    if (/size/i.test(errMsg) && bodyPayload.size !== '1024x1024') {
      bodyPayload.size = '1024x1024';
      continue;
    }
    throw new Error(errMsg || `OpenAI Images API Error (HTTP ${resp.status})`);
  }

  const item = data?.data?.[0];
  let imgBuffer: Buffer;
  if (item?.b64_json) {
    imgBuffer = Buffer.from(item.b64_json, 'base64');
  } else if (item?.url) {
    const imgResp = await fetch(item.url);
    imgBuffer = Buffer.from(await imgResp.arrayBuffer());
  } else {
    throw new Error('ไม่ได้รับข้อมูลรูปภาพจาก OpenAI Images API');
  }

  const filename = `openai-img-${Date.now()}-${Math.round(Math.random() * 1e4)}.png`;
  fs.writeFileSync(path.join(IMAGES_DIR, filename), imgBuffer);
  const fileUrl = `/uploads/images/${filename}`;

  return await recordMediaAsset({
    mediaType: 'image',
    provider: 'openai',
    model,
    prompt,
    fileUrl,
    mimeType: 'image/png',
    aspectRatio: params.aspectRatio || '16:9',
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus,
  });
}

// ============================================================================
// 2A. REAL HEYGEN TALKING AVATAR API v3 (Komkrit Custom Avatar & Voices)
// ============================================================================
export interface HeyGenAvatarItem {
  id: string;
  name: string;
  type: 'digital_twin' | 'photo_avatar' | 'avatar' | 'talking_photo';
  ownership?: 'private' | 'public';
  orientation?: string;
  defaultVoiceId?: string;
  previewImageUrl?: string;
  gender?: string;
}

export interface HeyGenVoiceItem {
  id: string;
  name: string;
  language: string;
  ownership?: 'private' | 'public';
  gender?: string;
}

export interface HeyGenCatalog {
  connected: boolean;
  avatars: HeyGenAvatarItem[];
  voices: HeyGenVoiceItem[];
  balanceUsd?: number | null;
  accountName?: string;
  error?: string;
}

export async function fetchHeyGenLiveCatalog(apiKeyOverride?: string): Promise<HeyGenCatalog> {
  const apiKey = apiKeyOverride?.trim() || getSettingValue('heygen_api_key', 'HEYGEN_API_KEY');
  if (!apiKey) {
    return { connected: false, avatars: [], voices: [] };
  }

  const headers = { 'X-Api-Key': apiKey, Accept: 'application/json' };
  try {
    // HeyGen API v3 (v2/avatars and v2/voices were retired with HTTP 410)
    const [privAvResp, pubAvResp, privVoResp, pubVoResp, meResp] = await Promise.all([
      fetch('https://api.heygen.com/v3/avatars/looks?ownership=private&limit=50', {
        headers,
        signal: AbortSignal.timeout(15_000),
      }),
      fetch('https://api.heygen.com/v3/avatars/looks?ownership=public&limit=30', {
        headers,
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null),
      fetch('https://api.heygen.com/v3/voices?type=private&limit=50', {
        headers,
        signal: AbortSignal.timeout(15_000),
      }),
      fetch('https://api.heygen.com/v3/voices?limit=80', {
        headers,
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null),
      fetch('https://api.heygen.com/v3/users/me', {
        headers,
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null),
    ]);

    const privAvJson = (await privAvResp.json().catch(() => ({}))) as any;
    if (!privAvResp.ok) {
      return {
        connected: false,
        avatars: [],
        voices: [],
        error: String(
          privAvJson?.error?.message || privAvJson?.message || `HeyGen API v3 HTTP ${privAvResp.status}`
        ),
      };
    }

    const pubAvJson = pubAvResp && pubAvResp.ok ? ((await pubAvResp.json().catch(() => ({}))) as any) : {};
    const privVoJson = privVoResp.ok ? ((await privVoResp.json().catch(() => ({}))) as any) : {};
    const pubVoJson = pubVoResp && pubVoResp.ok ? ((await pubVoResp.json().catch(() => ({}))) as any) : {};
    const meJson = meResp && meResp.ok ? ((await meResp.json().catch(() => ({}))) as any) : {};

    const avatars: HeyGenAvatarItem[] = [];
    const seenAv = new Set<string>();
    const pushLooks = (list: any[], ownership: 'private' | 'public') => {
      for (const lk of list) {
        const id = String(lk?.id || lk?.look_id || lk?.avatar_id || '').trim();
        if (!id || seenAv.has(id)) continue;
        seenAv.add(id);
        const rawType = String(lk?.avatar_type || 'avatar');
        const orient = lk?.preferred_orientation ? String(lk.preferred_orientation) : '';
        const badge =
          ownership === 'private'
            ? `[ส่วนตัว${orient ? ` • ${orient === 'landscape' ? '16:9' : '9:16'}` : ''}] `
            : '';
        avatars.push({
          id,
          name: `${badge}${String(lk?.name || id)}`,
          type:
            rawType === 'digital_twin' || rawType === 'photo_avatar'
              ? (rawType as 'digital_twin' | 'photo_avatar')
              : 'avatar',
          ownership,
          orientation: orient || undefined,
          defaultVoiceId: lk?.default_voice_id ? String(lk.default_voice_id) : undefined,
          previewImageUrl: lk?.preview_image_url || undefined,
          gender: lk?.gender || undefined,
        });
      }
    };

    pushLooks(Array.isArray(privAvJson?.data) ? privAvJson.data : [], 'private');
    pushLooks(Array.isArray(pubAvJson?.data) ? pubAvJson.data : [], 'public');

    const voices: HeyGenVoiceItem[] = [];
    const seenVo = new Set<string>();
    const pushVoices = (list: any[], ownership: 'private' | 'public') => {
      for (const v of list) {
        const id = String(v?.voice_id || v?.id || '').trim();
        if (!id || seenVo.has(id)) continue;
        seenVo.add(id);
        const lang = String(v?.language || 'Unknown');
        voices.push({
          id,
          name: ownership === 'private' ? `[ส่วนตัว] ${String(v?.name || id)}` : String(v?.name || id),
          language: lang,
          ownership,
          gender: v?.gender || undefined,
        });
      }
    };

    pushVoices(Array.isArray(privVoJson?.data) ? privVoJson.data : [], 'private');
    pushVoices(Array.isArray(pubVoJson?.data) ? pubVoJson.data : [], 'public');

    // Keep Private voices at the very top, then Thai, then Multilingual
    voices.sort((a, b) => {
      const ownDiff = (b.ownership === 'private' ? 1 : 0) - (a.ownership === 'private' ? 1 : 0);
      if (ownDiff !== 0) return ownDiff;
      const rank = (lang: string) => (/thai|^th\b/i.test(lang) ? 2 : /multi/i.test(lang) ? 1 : 0);
      return rank(b.language) - rank(a.language);
    });

    const balanceRaw = meJson?.data?.wallet?.remaining_balance;
    const balanceUsd = typeof balanceRaw === 'number' ? balanceRaw : null;
    const accountName = [meJson?.data?.first_name, meJson?.data?.last_name].filter(Boolean).join(' ').trim() || undefined;

    return { connected: true, avatars, voices, balanceUsd, accountName };
  } catch (err) {
    return {
      connected: false,
      avatars: [],
      voices: [],
      error: (err as Error).message || 'เชื่อมต่อ HeyGen API v3 ไม่สำเร็จ',
    };
  }
}

async function uploadAudioToHeyGen(localPath: string, apiKey: string): Promise<string | null> {
  try {
    const bytes = fs.readFileSync(localPath);
    const ext = path.extname(localPath).toLowerCase();
    const contentType = ext === '.wav' ? 'audio/wav' : 'audio/mpeg';
    const resp = await fetch('https://upload.heygen.com/v1/asset', {
      method: 'POST',
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': contentType,
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(45_000),
    });
    const data = (await resp.json().catch(() => ({}))) as any;
    if (!resp.ok) return null;
    return data?.data?.id ? String(data.data.id) : null;
  } catch {
    return null;
  }
}

export async function generateHeyGenAvatarVideo(params: {
  script: string;
  aspectRatio?: '16:9' | '9:16';
  avatarId?: string;
  voiceId?: string;
  audioFileUrl?: string;
  backgroundColor?: string;
  caption?: boolean;
  workflowId?: number | null;
  thaiSummary?: string;
  reviewStatus?: 'pending_review' | 'approved';
}) {
  const apiKey = getSettingValue('heygen_api_key', 'HEYGEN_API_KEY');
  if (!apiKey) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า HeyGen API Key — กรุณาใส่คีย์ในเมนู "ตั้งค่าระบบ ▸ การเชื่อมต่อ API และรหัสผ่าน"'
    );
  }
  const cleanScript = (params.script || '').trim();
  if (!cleanScript && !params.audioFileUrl) {
    throw new Error('กรุณาระบุบทพูดหรือไฟล์เสียงสำหรับให้ Avatar พูด');
  }

  const aspectRatio = params.aspectRatio || '16:9';
  let avatarId = (params.avatarId || getSettingValue('heygen_avatar_id', 'HEYGEN_AVATAR_ID') || '').trim();
  let voiceId = (params.voiceId || getSettingValue('heygen_voice_id', 'HEYGEN_VOICE_ID') || '').trim();

  // Strip legacy talking_photo: prefix from earlier v2 configs
  if (avatarId.startsWith('talking_photo:')) {
    avatarId = avatarId.slice('talking_photo:'.length);
  }

  // Auto-discover from live HeyGen v3 account if avatar or voice is not explicitly pinned
  if (!avatarId || (!voiceId && !params.audioFileUrl)) {
    const cat = await fetchHeyGenLiveCatalog(apiKey);
    if (!cat.connected) {
      throw new Error(cat.error || 'ไม่สามารถดึงรายชื่อ Avatar จาก HeyGen API v3 ได้');
    }
    if (!avatarId) {
      if (cat.avatars.length === 0) {
        throw new Error('ไม่พบ Avatar ในบัญชี HeyGen ของคุณ กรุณาสร้าง Avatar ใน HeyGen ก่อน');
      }
      const wantOrient = aspectRatio === '9:16' ? 'portrait' : 'landscape';
      const preferred =
        cat.avatars.find((a) => a.ownership === 'private' && a.orientation === wantOrient) ||
        cat.avatars.find((a) => a.ownership === 'private') ||
        cat.avatars[0];
      avatarId = preferred.id;
      if (!voiceId && preferred.defaultVoiceId) {
        voiceId = preferred.defaultVoiceId;
      }
    }
    if (!voiceId && !params.audioFileUrl) {
      const matchedLook = cat.avatars.find((a) => a.id === avatarId);
      if (matchedLook?.defaultVoiceId) {
        voiceId = matchedLook.defaultVoiceId;
      } else if (cat.voices.length > 0) {
        voiceId = cat.voices[0].id;
      } else {
        throw new Error('ไม่พบเสียงพากย์ในบัญชี HeyGen ของคุณ');
      }
    }
  }

  // Prefer external cloned/TTS audio asset (e.g. ElevenLabs) when provided
  let uploadedAssetId: string | null = null;
  let audioPublicUrl = '';
  if (params.audioFileUrl) {
    const localAudio = await resolveLocalAssetPath(params.audioFileUrl);
    if (localAudio && fs.existsSync(localAudio)) {
      uploadedAssetId = await uploadAudioToHeyGen(localAudio, apiKey);
    } else if (/^https:\/\//i.test(params.audioFileUrl)) {
      audioPublicUrl = params.audioFileUrl;
    }
  }

  // Build HeyGen API v3 POST /v3/videos request
  const payload: Record<string, any> = {
    type: 'avatar',
    avatar_id: avatarId,
    title: (params.thaiSummary || cleanScript.slice(0, 60) || 'Komkid Avatar Video').slice(0, 100),
    aspect_ratio: aspectRatio,
    output_format: 'mp4',
  };
  if (uploadedAssetId) {
    payload.audio_asset_id = uploadedAssetId;
  } else if (audioPublicUrl) {
    payload.audio_url = audioPublicUrl;
  } else {
    payload.script = cleanScript.slice(0, 4800);
    payload.voice_id = voiceId;
  }
  if (params.caption) {
    payload.caption = { file_format: 'srt', style: 'default' };
  }

  const submitV3 = async (targetAvatarId: string) => {
    const resp = await fetch('https://api.heygen.com/v3/videos', {
      method: 'POST',
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ ...payload, avatar_id: targetAvatarId }),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await resp.json().catch(() => ({}))) as any;
    return { resp, json };
  };

  let { resp: createResp, json: createJson } = await submitV3(avatarId);

  // If the user pasted an Avatar Group ID instead of a Look ID, auto-resolve to its Look ID and retry once
  if (!createResp.ok) {
    const looksResp = await fetch(
      `https://api.heygen.com/v3/avatars/looks?group_id=${encodeURIComponent(avatarId)}`,
      { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
    ).catch(() => null);
    if (looksResp && looksResp.ok) {
      const looksJson = (await looksResp.json().catch(() => ({}))) as any;
      const looks = Array.isArray(looksJson?.data) ? looksJson.data : [];
      const wantOrient = aspectRatio === '9:16' ? 'portrait' : 'landscape';
      const resolvedLook =
        looks.find((l: any) => l?.id && l.id !== avatarId && l.preferred_orientation === wantOrient) ||
        looks.find((l: any) => l?.id && l.id !== avatarId);
      if (resolvedLook?.id) {
        avatarId = String(resolvedLook.id);
        ({ resp: createResp, json: createJson } = await submitV3(avatarId));
      }
    }
  }

  const videoId = createJson?.data?.id || createJson?.data?.video_id || createJson?.id;
  if (!createResp.ok || !videoId) {
    throw new Error(
      `HeyGen v3 Generate Error (HTTP ${createResp.status}): ${String(
        createJson?.error?.message || createJson?.message || JSON.stringify(createJson).slice(0, 220)
      )}`
    );
  }

  // Poll GET /v3/videos/{video_id} until completed (up to 15 minutes on VPS for 3-5 min HD videos; 45s on serverless)
  const maxPolls = IS_SERVERLESS ? 8 : 180;
  let finalVideoUrl = '';
  for (let i = 0; i < maxPolls; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const stResp = await fetch(
      `https://api.heygen.com/v3/videos/${encodeURIComponent(String(videoId))}`,
      {
        headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      }
    );
    const stJson = (await stResp.json().catch(() => ({}))) as any;
    const status = String(stJson?.data?.status || '');
    if (status === 'completed') {
      const urlCandidate = params.caption
        ? stJson?.data?.captioned_video_url || stJson?.data?.video_url
        : stJson?.data?.video_url;
      if (urlCandidate) {
        finalVideoUrl = String(urlCandidate);
        break;
      }
    }
    if (status === 'failed') {
      throw new Error(
        `HeyGen เรนเดอร์วิดีโอไม่สำเร็จ: ${String(
          stJson?.data?.failure_message ||
            stJson?.data?.failure_code ||
            stJson?.data?.error?.message ||
            stJson?.data?.error ||
            'unknown error'
        )}`
      );
    }
  }

  if (!finalVideoUrl) {
    throw new Error(
      `HeyGen กำลังเรนเดอร์วิดีโอนานเกินเวลาที่กำหนด (Video ID: ${videoId}) — กรุณาตรวจสอบใน HeyGen Dashboard หรือลองใหม่อีกครั้ง`
    );
  }

  const dlResp = await fetch(finalVideoUrl, { signal: AbortSignal.timeout(180_000) });
  if (!dlResp.ok) {
    throw new Error(`ดาวน์โหลดวิดีโอจาก HeyGen ไม่สำเร็จ (HTTP ${dlResp.status})`);
  }
  const mp4Bytes = Buffer.from(await dlResp.arrayBuffer());
  const filename = `heygen-avatar-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  fs.writeFileSync(path.join(VIDEOS_DIR, filename), mp4Bytes);

  return await recordMediaAsset({
    mediaType: 'video',
    provider: 'heygen',
    model: `heygen:${avatarId}`,
    prompt: (cleanScript || params.thaiSummary || 'HeyGen Avatar Video').slice(0, 600),
    fileUrl: `/uploads/videos/${filename}`,
    mimeType: 'video/mp4',
    aspectRatio,
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus,
  });
}

// ============================================================================
// 2. REAL GOOGLE VEO & GEMINI OMNI 1.1 FLASH VIDEO GENERATION
// ============================================================================
async function getVertexAccessToken(): Promise<string> {
  const configuredToken = getSettingValue('vertex_access_token', 'GOOGLE_OAUTH_ACCESS_TOKEN');
  if (configuredToken) return configuredToken;

  // On Google Cloud Run / GCE, automatically fetch Service Account token from GCP Metadata Server
  try {
    const metaRes = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1500),
      }
    );
    if (metaRes.ok) {
      const metaJson: any = await metaRes.json();
      if (metaJson?.access_token) return String(metaJson.access_token);
    }
  } catch {
    // not running on GCP metadata environment
  }

  // Attempt real gcloud ADC / CLI access token if gcloud is authenticated locally
  try {
    const { stdout } = await execFileAsync('gcloud', ['auth', 'application-default', 'print-access-token'], {
      timeout: 6000,
    });
    if (stdout && stdout.trim().length > 20) return stdout.trim();
  } catch {
    // fallback to standard gcloud auth print-access-token
  }

  try {
    const { stdout } = await execFileAsync('gcloud', ['auth', 'print-access-token'], {
      timeout: 6000,
    });
    if (stdout && stdout.trim().length > 20) return stdout.trim();
  } catch {
    // ignore
  }

  return '';
}

export async function generateRealVideo(params: {
  prompt: string;
  engine?: string;
  aspectRatio?: '16:9' | '9:16';
  durationSec?: number;
  resolution?: '360p' | '720p' | '1080p' | '4k';
  firstFrameUrl?: string;
  lastFrameUrl?: string;
  referenceImageUrls?: string[];
  extendVideoUrl?: string;
  stripAudio?: boolean;
  previousInteractionId?: string;
  workflowId?: number | null;
  thaiSummary?: string;
  reviewStatus?: 'pending_review' | 'approved';
}) {
  const prompt = params.prompt?.trim();
  if (!prompt) {
    throw new Error('กรุณาระบุ Prompt สำหรับสร้างวิดีโอจริง');
  }

  const projectId = getSettingValue('vertex_project_id', 'GOOGLE_CLOUD_PROJECT');
  const location = getSettingValue('vertex_location', 'GOOGLE_CLOUD_LOCATION') || 'us-central1';
  const accessToken = projectId ? await getVertexAccessToken() : '';
  const geminiKey =
    getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
    getSettingValue('gemini_api_key', 'GOOGLE_API_KEY');
  const openaiKey = getSettingValue('openai_api_key', 'OPENAI_API_KEY');
  const heygenKey = getSettingValue('heygen_api_key', 'HEYGEN_API_KEY');

  const aspectRatio = params.aspectRatio || '16:9';
  const durationSec = Math.min(10, Math.max(3, Math.round(Number(params.durationSec) || 6)));

  // HeyGen Talking Avatar Video (explicit engine='heygen' or 'heygen:<avatarId>', OR default when HeyGen is configured & engine is auto)
  if (
    params.engine === 'heygen' ||
    params.engine?.startsWith('heygen:') ||
    (!params.engine && Boolean(heygenKey))
  ) {
    const explicitAvatar = params.engine?.startsWith('heygen:')
      ? params.engine.slice('heygen:'.length)
      : undefined;
    return await generateHeyGenAvatarVideo({
      script: prompt,
      aspectRatio,
      avatarId: explicitAvatar,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus || 'approved',
    });
  }

  // Real OpenAI Visual Motion Video Pipeline (OpenAI AI Image + FFmpeg Ken Burns HD MP4)
  // Used automatically when OpenAI is configured on VPS with FFmpeg (or explicitly requested).
  const wantOpenAiMotion =
    params.engine === 'openai-ffmpeg-motion' ||
    (!geminiKey && (!projectId || !accessToken) && Boolean(openaiKey));

  if (wantOpenAiMotion) {
    if (!openaiKey) {
      throw new Error(
        'ยังไม่ได้ใส่ OpenAI API Key สำหรับสร้างวิดีโอจริง — กรุณาตั้งค่าคีย์ในเมนู "ตั้งค่าระบบ"'
      );
    }
    if (!isLocalFfmpegAvailable()) {
      throw new Error(
        'โฮสต์ปัจจุบันไม่มี FFmpeg สำหรับเรนเดอร์วิดีโอ MP4 (รองรับเต็มรูปแบบบนเซิร์ฟเวอร์ VPS / Coolify)'
      );
    }

    let sourceImgPath = await resolveLocalAssetPath(params.firstFrameUrl);
    let imageModelUsed = 'existing-frame';
    if (!sourceImgPath || !fs.existsSync(sourceImgPath)) {
      const imgAsset = await generateRealImage({
        provider: 'openai',
        prompt,
        aspectRatio,
        workflowId: params.workflowId ?? null,
        thaiSummary: params.thaiSummary,
        reviewStatus: params.reviewStatus || 'approved',
      });
      sourceImgPath = await resolveLocalAssetPath(imgAsset.fileUrl);
      imageModelUsed = imgAsset.model || 'openai-image';
    }
    if (!sourceImgPath || !fs.existsSync(sourceImgPath)) {
      throw new Error('ไม่สามารถเตรียมภาพตั้งต้นสำหรับเรนเดอร์วิดีโอได้');
    }

    const isPortrait = aspectRatio === '9:16';
    const outW = isPortrait ? 720 : 1280;
    const outH = isPortrait ? 1280 : 720;
    const fps = 25;
    const totalFrames = durationSec * fps;
    const filename = `openai-motion-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
    const outAbsPath = path.join(VIDEOS_DIR, filename);

    // Smooth cinematic Ken Burns slow zoom + subtle drift at 25fps H.264 with silent stereo track
    const zoompanFilter =
      `scale=${outW * 2}:${outH * 2}:force_original_aspect_ratio=increase,` +
      `crop=${outW * 2}:${outH * 2},` +
      `zoompan=z='min(zoom+0.0007,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${outW}x${outH}:fps=${fps},` +
      `format=yuv420p`;

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-loop',
        '1',
        '-i',
        sourceImgPath,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-t',
        String(durationSec),
        '-vf',
        zoompanFilter,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '22',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-shortest',
        outAbsPath,
      ],
      { timeout: 120_000 }
    );

    return await recordMediaAsset({
      mediaType: 'video',
      provider: 'openai-ffmpeg-motion',
      model: `${imageModelUsed}+ffmpeg`,
      prompt,
      fileUrl: `/uploads/videos/${filename}`,
      mimeType: 'video/mp4',
      aspectRatio,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus,
    });
  }

  if (!geminiKey && (!projectId || !accessToken)) {
    throw new Error(
      'ยังไม่ได้ใส่คีย์สำหรับสร้างวิดีโอจริง — กรุณาไปที่ปุ่ม "เชื่อมต่อคีย์ AI" เพื่อใส่ GEMINI_API_KEY หรือ OPENAI_API_KEY ครับ'
    );
  }

  const requestedEngine =
    params.engine?.trim() ||
    getSettingValue('gemini_video_model') ||
    getSettingValue('vertex_veo_model');

  let engine = '';
  try {
    engine = geminiKey
      ? await resolveLatestModel({
          provider: 'gemini',
          capability: 'video',
          requestedModel: requestedEngine,
          apiKeyOverride: geminiKey,
        })
      : await resolveLatestModel({
          provider: 'vertex_veo',
          capability: 'video',
          requestedModel: requestedEngine,
          apiKeyOverride: accessToken,
        });
  } catch (veoLookupErr) {
    // If Gemini/Vertex key is invalid or lacks Veo permission, seamlessly fall back to OpenAI + FFmpeg on VPS
    if (openaiKey && isLocalFfmpegAvailable()) {
      return await generateRealVideo({ ...params, engine: 'openai-ffmpeg-motion' });
    }
    throw veoLookupErr;
  }

  const geminiMethods = geminiKey ? await getGeminiModelMethods(geminiKey, engine) : [];
  const isLongRunningVeo =
    geminiMethods.includes('predictLongRunning') || /^veo/i.test(engine);

  const resolution = params.resolution || '720p';

  // --------------------------------------------------------------------------
  // ROUTE A: Google Veo / predictLongRunning (Supports BOTH Gemini API Key AND Vertex AI!)
  // --------------------------------------------------------------------------
  if (isLongRunningVeo) {
    const geminiKeyForVeo = geminiKey;

    // A1: Direct Google Veo via GEMINI_API_KEY (@google/genai models.generateVideos) when Vertex GCP is not configured
    if ((!projectId || !accessToken) && geminiKeyForVeo) {
      const ai = new GoogleGenAI({
        apiKey: geminiKeyForVeo,
        httpOptions: { timeout: 600_000 },
      });

      const firstAbs = await resolveLocalAssetPath(params.firstFrameUrl);
      const lastAbs = await resolveLocalAssetPath(params.lastFrameUrl);

      const sourcePayload: Record<string, any> = { prompt };
      if (firstAbs) {
        sourcePayload.image = {
          imageBytes: fs.readFileSync(firstAbs).toString('base64'),
          mimeType: guessMimeType(firstAbs, 'image/png'),
        };
      }

      const configPayload: Record<string, any> = {
        numberOfVideos: 1,
        aspectRatio,
      };
      if (lastAbs) {
        configPayload.lastFrame = {
          imageBytes: fs.readFileSync(lastAbs).toString('base64'),
          mimeType: guessMimeType(lastAbs, 'image/png'),
        };
      }

      let operation = await ai.models.generateVideos({
        model: engine,
        source: sourcePayload,
        config: configPayload,
      } as any);

      const pollIntervalMs = IS_SERVERLESS ? 4000 : 6000;
      const maxPolls = IS_SERVERLESS ? 13 : 90;
      let polls = 0;
      while (!operation.done && polls < maxPolls) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        operation = await ai.operations.getVideosOperation({ operation });
        polls++;
      }

      if (!operation.done) {
        throw new Error('Google Veo กำลังประมวลผลเกินเวลาที่กำหนด กรุณาลองความละเอียด 720p หรือเลือกโมเดลวิดีโอแบบ Fast จากรายการล่าสุด');
      }
      if ((operation as any).error) {
        throw new Error((operation as any).error.message || JSON.stringify((operation as any).error));
      }

      const genVid = operation.response?.generatedVideos?.[0]?.video as any;
      if (!genVid) {
        throw new Error('Google Veo ประมวลผลเสร็จแต่ไม่พบไฟล์วิดีโอในผลลัพธ์');
      }

      const filename = `veo-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
      const outAbsPath = path.join(VIDEOS_DIR, filename);

      if (genVid.videoBytes) {
        fs.writeFileSync(outAbsPath, Buffer.from(genVid.videoBytes, 'base64'));
      } else if (genVid.uri) {
        const dl = await fetch(genVid.uri, {
          headers: { 'x-goog-api-key': geminiKeyForVeo },
        });
        if (!dl.ok) {
          throw new Error(`ดาวน์โหลดไฟล์วิดีโอ Veo ไม่สำเร็จ (HTTP ${dl.status})`);
        }
        fs.writeFileSync(outAbsPath, Buffer.from(await dl.arrayBuffer()));
      } else {
        throw new Error('ไม่พบข้อมูลวิดีโอจาก Google Veo API');
      }

      return recordMediaAsset({
        mediaType: 'video',
        provider: 'google-veo-gemini-api',
        model: engine,
        prompt,
        fileUrl: `/uploads/videos/${filename}`,
        mimeType: 'video/mp4',
        aspectRatio,
        durationSec,
        resolution,
        interactionId: operation.name || '',
        workflowId: params.workflowId ?? null,
        thaiSummary: params.thaiSummary,
        reviewStatus: params.reviewStatus,
      });
    }

    if (!projectId || !accessToken) {
      throw new Error(
        `ยังไม่ได้ใส่คีย์สำหรับสร้างวิดีโอ Google Veo ("${engine}") — กรุณาไปที่ปุ่ม "เชื่อมต่อคีย์ AI" เพื่อใส่ GEMINI_API_KEY (ใช้ได้ทันที) หรือใส่ GCP Project ID + Vertex Token ครับ`
      );
    }

    const instance: Record<string, any> = { prompt };

    const firstAbs = await resolveLocalAssetPath(params.firstFrameUrl);
    if (firstAbs) {
      instance.image = {
        bytesBase64Encoded: fs.readFileSync(firstAbs).toString('base64'),
        mimeType: guessMimeType(firstAbs, 'image/png'),
      };
    }

    const lastAbs = await resolveLocalAssetPath(params.lastFrameUrl);
    if (lastAbs) {
      instance.lastFrame = {
        bytesBase64Encoded: fs.readFileSync(lastAbs).toString('base64'),
        mimeType: guessMimeType(lastAbs, 'image/png'),
      };
    }

    const endpointBase = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${engine}`;
    const startResp = await fetch(`${endpointBase}:predictLongRunning`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        instances: [instance],
        parameters: {
          aspectRatio,
          sampleCount: 1,
          durationSeconds: durationSec >= 7 ? 8 : durationSec >= 5 ? 6 : 4,
          resolution: resolution === '1080p' ? '1080p' : '720p',
          generateAudio: true,
        },
      }),
    });

    const startJson = (await startResp.json()) as any;
    if (!startResp.ok) {
      throw new Error(
        startJson?.error?.message || `Google Veo Vertex AI Error (HTTP ${startResp.status})`
      );
    }

    const operationName = startJson?.name;
    if (!operationName) {
      throw new Error('ไม่ได้รับ Operation Name จาก Google Veo predictLongRunning');
    }

    // Poll fetchPredictOperation until done
    let opDone = false;
    let opResult: any = null;
    for (let poll = 0; poll < 75; poll++) {
      await new Promise((r) => setTimeout(r, 8000));
      const pollResp = await fetch(`${endpointBase}:fetchPredictOperation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ operationName }),
      });
      const pollJson = (await pollResp.json()) as any;
      if (!pollResp.ok) {
        throw new Error(
          pollJson?.error?.message || `Veo Polling Error (HTTP ${pollResp.status})`
        );
      }
      if (pollJson.done) {
        opDone = true;
        opResult = pollJson;
        break;
      }
    }

    if (!opDone || !opResult) {
      throw new Error('Google Veo ใช้เวลาประมวลผลเกินกำหนด (Timeout)');
    }
    if (opResult.error) {
      throw new Error(opResult.error.message || JSON.stringify(opResult.error));
    }

    const vidObj =
      opResult?.response?.videos?.[0] || opResult?.response?.generatedVideos?.[0]?.video;
    if (!vidObj) {
      throw new Error('Google Veo ประมวลผลเสร็จแต่ไม่พบไฟล์วิดีโอในผลลัพธ์');
    }

    const filename = `veo-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
    const outAbsPath = path.join(VIDEOS_DIR, filename);

    if (vidObj.bytesBase64Encoded) {
      fs.writeFileSync(outAbsPath, Buffer.from(vidObj.bytesBase64Encoded, 'base64'));
    } else if (vidObj.gcsUri || vidObj.uri) {
      const rawUri: string = vidObj.gcsUri || vidObj.uri;
      const httpUrl = rawUri.startsWith('gs://')
        ? `https://storage.googleapis.com/${rawUri.slice(5)}`
        : rawUri;
      const dl = await fetch(httpUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!dl.ok) {
        throw new Error(`ดาวน์โหลดไฟล์วิดีโอ Veo จาก ${rawUri} ไม่สำเร็จ (HTTP ${dl.status})`);
      }
      fs.writeFileSync(outAbsPath, Buffer.from(await dl.arrayBuffer()));
    } else {
      throw new Error('ไม่พบ bytesBase64Encoded หรือ URI ในผลลัพธ์จาก Google Veo');
    }

    return recordMediaAsset({
      mediaType: 'video',
      provider: 'google-veo-vertex',
      model: engine,
      prompt,
      fileUrl: `/uploads/videos/${filename}`,
      mimeType: 'video/mp4',
      aspectRatio,
      durationSec,
      resolution,
      interactionId: operationName,
      workflowId: params.workflowId ?? null,
      thaiSummary: params.thaiSummary,
      reviewStatus: params.reviewStatus,
    });
  }

  // --------------------------------------------------------------------------
  // ROUTE B: Google Gemini Video via Official @google/genai Interactions API
  // --------------------------------------------------------------------------
  if (!geminiKey) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า Google Gemini API Key สำหรับสร้างวิดีโอจริง — กรุณาใส่คีย์ในเมนู "ตั้งค่า API Keys & Providers"'
    );
  }

  if (params.lastFrameUrl && !params.firstFrameUrl) {
    throw new Error('การกำหนด Last Frame Transition ต้องระบุ First Frame (ภาพเริ่มต้น) คู่กันเสมอ');
  }

  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: { timeout: 600_000 },
  });

  const inputParts: any[] = [];

  // 1. Optional First Frame (<FIRST_FRAME>)
  const firstAbs = await resolveLocalAssetPath(params.firstFrameUrl);
  let firstUploaded: { uri: string; mimeType: string } | null = null;
  if (firstAbs) {
    firstUploaded = await uploadLocalFileToGemini(ai, firstAbs, 'image/png');
    inputParts.push({
      type: 'image',
      uri: firstUploaded.uri,
      mime_type: firstUploaded.mimeType,
    });
  }

  // 2. Optional Last Frame (<LAST_FRAME>) for Google Flow Frame-to-Frame Transition
  const lastAbs = await resolveLocalAssetPath(params.lastFrameUrl);
  if (lastAbs && firstUploaded) {
    if (lastAbs === firstAbs) {
      inputParts.push({
        type: 'image',
        uri: firstUploaded.uri,
        mime_type: firstUploaded.mimeType,
      });
    } else {
      const lastUploaded = await uploadLocalFileToGemini(ai, lastAbs, 'image/png');
      inputParts.push({
        type: 'image',
        uri: lastUploaded.uri,
        mime_type: lastUploaded.mimeType,
      });
    }
  }

  // 3. Optional Ingredient Reference Images (<IMAGE_REF_0>, ...)
  const refUrls = Array.isArray(params.referenceImageUrls)
    ? params.referenceImageUrls.filter(Boolean)
    : [];
  const uploadedRefCount: number[] = [];
  for (const rUrl of refUrls) {
    const refAbs = await resolveLocalAssetPath(rUrl);
    if (refAbs) {
      const up = await uploadLocalFileToGemini(ai, refAbs, 'image/png');
      inputParts.push({
        type: 'image',
        uri: up.uri,
        mime_type: up.mimeType,
      });
      uploadedRefCount.push(1);
    }
  }

  // 4. Optional Video Extension Source (<VIDEO_0>)
  const extendAbs = await resolveLocalAssetPath(params.extendVideoUrl);
  let tempStrippedVideo: string | null = null;
  try {
    if (extendAbs) {
      let targetVideoPath = extendAbs;
      if (params.stripAudio) {
        tempStrippedVideo = path.join(
          VIDEOS_DIR,
          `temp-stripped-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`
        );
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          extendAbs,
          '-c:v',
          'copy',
          '-an',
          tempStrippedVideo,
        ]);
        targetVideoPath = tempStrippedVideo;
      }
      const extUp = await uploadLocalFileToGemini(ai, targetVideoPath, 'video/mp4');
      inputParts.push({
        type: 'video',
        uri: extUp.uri,
        mime_type: extUp.mimeType,
      });
    }
  } finally {
    if (tempStrippedVideo && fs.existsSync(tempStrippedVideo)) {
      try {
        fs.unlinkSync(tempStrippedVideo);
      } catch {
        // ignore
      }
    }
  }

  // 5. Build Role-Tagged Prompt per Official Gemini Omni 1.1 Flash Spec
  let formattedPrompt = prompt;
  if (!prompt.includes('[# Sources') && !prompt.includes('[# References')) {
    if (extendAbs) {
      const sourcesTag = '[# Sources <VIDEO_0>@Video1]';
      if (uploadedRefCount.length > 0) {
        const startImgIdx = (lastAbs ? 2 : firstAbs ? 1 : 0) + 1;
        const refs = uploadedRefCount
          .map((_, idx) => `<IMAGE_REF_${idx}>@Image${startImgIdx + idx}`)
          .join(' ');
        formattedPrompt = `${sourcesTag} [# References ${refs}] ${prompt}`;
      } else {
        formattedPrompt = `${sourcesTag} ${prompt}`;
      }
    } else if (firstAbs && lastAbs) {
      if (!prompt.includes('<FIRST_FRAME>') && !prompt.includes('<LAST_FRAME>')) {
        formattedPrompt = `<FIRST_FRAME> <LAST_FRAME> ${prompt}`;
      }
    } else if (firstAbs) {
      if (!prompt.includes('<FIRST_FRAME>')) {
        formattedPrompt = `<FIRST_FRAME> ${prompt}`;
      }
    }
  }

  inputParts.push({
    type: 'text',
    text: formattedPrompt,
  });

  const videoResponseFormat: Record<string, any> = {
    type: 'video',
    delivery: 'uri',
    duration: `${durationSec}s`,
    resolution,
  };
  if (!extendAbs) {
    videoResponseFormat.aspect_ratio = aspectRatio;
  }

  const createPayload: Record<string, any> = {
    model: engine,
    input: inputParts,
    response_format: videoResponseFormat,
  };
  if (params.previousInteractionId) {
    createPayload.previous_interaction_id = params.previousInteractionId;
  }

  const interaction = await ai.interactions.create(createPayload as any);
  const outVid = interaction.output_video as any;
  if (!outVid || (!outVid.uri && !outVid.data)) {
    throw new Error(
      'โมเดลวิดีโอไม่ได้ส่งไฟล์วิดีโอกลับมา กรุณาตรวจสอบสิทธิ์โควต้าวิดีโอของ GEMINI_API_KEY หรือปรับ Prompt'
    );
  }

  const filename = `omni-flow-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  const outAbsPath = path.join(VIDEOS_DIR, filename);

  if (outVid.data) {
    fs.writeFileSync(outAbsPath, Buffer.from(outVid.data, 'base64'));
  } else if (outVid.uri) {
    try {
      await ai.files.download({
        file: outVid.uri,
        downloadPath: outAbsPath,
      });
    } catch {
      // Direct authenticated REST fallback if URI requires x-goog-api-key header
      const dlResp = await fetch(outVid.uri, {
        headers: { 'x-goog-api-key': geminiKey },
      });
      if (!dlResp.ok) {
        throw new Error(`ดาวน์โหลดไฟล์วิดีโอจาก Gemini API ไม่สำเร็จ (HTTP ${dlResp.status})`);
      }
      fs.writeFileSync(outAbsPath, Buffer.from(await dlResp.arrayBuffer()));
    }
  }

  return recordMediaAsset({
    mediaType: 'video',
    provider: 'google-gemini-video',
    model: engine,
    prompt,
    fileUrl: `/uploads/videos/${filename}`,
    mimeType: 'video/mp4',
    aspectRatio,
    durationSec,
    resolution,
    interactionId: interaction.id || '',
    workflowId: params.workflowId ?? null,
    thaiSummary: params.thaiSummary,
    reviewStatus: params.reviewStatus,
  });
}

// ============================================================================
// 3. GOOGLE FLOW MULTI-SCENE TIMELINE STITCHER (Real Local FFmpeg Assembly!)
// ============================================================================
export async function stitchFlowScenesWithFfmpeg(params: {
  sceneVideoUrls: string[];
  aspectRatio?: '16:9' | '9:16';
  voiceoverAudioUrl?: string;
  projectTitle?: string;
}): Promise<{ masterVideoUrl: string; clipCount: number }> {
  const resolvedList = await Promise.all(
    params.sceneVideoUrls.map((u) => resolveLocalAssetPath(u))
  );
  const localPaths = resolvedList.filter((p): p is string => Boolean(p && fs.existsSync(p)));

  if (localPaths.length === 0) {
    throw new Error('ยังไม่มีคลิปวิดีโอฉากที่สร้างเสร็จสำหรับนำมาตัดต่อรวม (Assemble Film)');
  }

  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 4000 });
  } catch {
    throw new Error(
      'เซิร์ฟเวอร์ Serverless ปัจจุบันไม่มีโปรแกรม FFmpeg ติดตั้งสำหรับรวมหลายฉาก (สามารถดาวน์โหลดหรือใช้คลิปวิดีโอแต่ละฉากจากคลังสื่อได้ทันทีครับ)'
    );
  }

  const isPortrait = params.aspectRatio === '9:16';
  const targetW = isPortrait ? 720 : 1280;
  const targetH = isPortrait ? 1280 : 720;

  const normalizedFiles: string[] = [];
  const concatListPath = path.join(VIDEOS_DIR, `concat-list-${Date.now()}.txt`);
  const stitchedRawPath = path.join(VIDEOS_DIR, `flow-stitched-${Date.now()}.mp4`);
  const finalFilename = `flow-master-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp4`;
  const finalOutPath = path.join(VIDEOS_DIR, finalFilename);

  try {
    // Normalize each scene clip to uniform resolution, fps, pixel format, and audio stream
    for (let i = 0; i < localPaths.length; i++) {
      const src = localPaths[i];
      const normPath = path.join(VIDEOS_DIR, `temp-norm-${Date.now()}-${i}.mp4`);
      // Probe if source clip has an audio stream
      let hasAudio = false;
      try {
        const { stdout } = await execFileAsync('ffprobe', [
          '-v',
          'error',
          '-select_streams',
          'a',
          '-show_entries',
          'stream=codec_type',
          '-of',
          'csv=p=0',
          src,
        ]);
        hasAudio = stdout.trim().length > 0;
      } catch {
        hasAudio = false;
      }

      const vf = `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p`;

      if (hasAudio) {
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          src,
          '-vf',
          vf,
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '21',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-ac',
          '2',
          normPath,
        ]);
      } else {
        await execFileAsync('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'anullsrc=channel_layout=stereo:sample_rate=44100',
          '-i',
          src,
          '-shortest',
          '-vf',
          vf,
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '21',
          '-c:a',
          'aac',
          '-map',
          '1:v:0',
          '-map',
          '0:a:0',
          normPath,
        ]);
      }
      normalizedFiles.push(normPath);
    }

    const listBody = normalizedFiles
      .map((f) => `file '${f.replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(concatListPath, listBody, 'utf-8');

    const voiceoverAbs = await resolveLocalAssetPath(params.voiceoverAudioUrl);
    if (voiceoverAbs && fs.existsSync(voiceoverAbs)) {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-c',
        'copy',
        stitchedRawPath,
      ]);
      // Mix/replace master voiceover narration with background video audio
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        stitchedRawPath,
        '-i',
        voiceoverAbs,
        '-filter_complex',
        '[0:a]volume=0.25[bg];[1:a]volume=1.0[vo];[bg][vo]amix=inputs=2:duration=longest:dropout_transition=2[aout]',
        '-map',
        '0:v:0',
        '-map',
        '[aout]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        '-shortest',
        finalOutPath,
      ]);
    } else {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        finalOutPath,
      ]);
    }

    const masterAsset = await recordMediaAsset({
      mediaType: 'video',
      provider: 'google-flow-ffmpeg',
      model: 'flow-master-timeline',
      prompt: params.projectTitle || `Google Flow Master Film (${localPaths.length} scenes)`,
      fileUrl: `/uploads/videos/${finalFilename}`,
      mimeType: 'video/mp4',
      aspectRatio: params.aspectRatio || '16:9',
    });

    return {
      masterVideoUrl: masterAsset.fileUrl,
      clipCount: localPaths.length,
    };
  } finally {
    for (const f of [...normalizedFiles, concatListPath, stitchedRawPath]) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  }
}

// ============================================================================
// 4. REAL AI SPEECH / AUDIO TTS GENERATION (Live Model Discovery: Gemini / OpenAI / ElevenLabs)
// ============================================================================
function wrapPcm16InWavHeader(
  pcmData: Buffer,
  sampleRate = 24000,
  numChannels = 1
): Buffer {
  if (pcmData.length >= 4 && pcmData.subarray(0, 4).toString('ascii') === 'RIFF') {
    return pcmData;
  }
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}

async function generateRealAudioOnce(params: {
  text: string;
  provider?: 'gemini' | 'openai' | 'elevenlabs';
  model?: string;
  voice?: string;
  style?: string;
  workflowId?: number | null;
}) {
  const rawText = params.text?.trim();
  if (!rawText) {
    throw new Error('กรุณาระบุข้อความบทพากย์สำหรับสร้างเสียงจริง');
  }
  // Strip stage cue brackets like [น้ำเสียงอบอุ่น] so TTS reads clean spoken text
  const cleanTranscript = rawText.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

  const geminiKey =
    getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
    getSettingValue('gemini_api_key', 'GOOGLE_API_KEY');
  const openaiKey = getSettingValue('openai_api_key', 'OPENAI_API_KEY');
  const elevenKey = getSettingValue('elevenlabs_api_key', 'ELEVENLABS_API_KEY');

  const chosenProvider =
    params.provider ||
    (geminiKey ? 'gemini' : elevenKey ? 'elevenlabs' : openaiKey ? 'openai' : 'gemini');

  if (chosenProvider === 'gemini') {
    if (!geminiKey) {
      throw new Error(
        'ยังไม่ได้ตั้งค่า Google Gemini API Key สำหรับสร้างเสียงพากย์จริง — กรุณาใส่คีย์ในหน้าตั้งค่า API Keys'
      );
    }

    const ttsModel = await resolveLatestModel({
      provider: 'gemini',
      capability: 'tts',
      requestedModel: params.model || getSettingValue('gemini_tts_model'),
      apiKeyOverride: geminiKey,
    });
    const methods = await getGeminiModelMethods(geminiKey, ttsModel);

    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const voiceName = params.voice || 'Kore';
    const deliveryStyle =
      params.style || 'warm, articulate, inspiring Thai educator and executive speaker';

    let audioBuffer: Buffer | null = null;
    let interactionId = '';

    if (methods.includes('generateContent')) {
      const ttsResp = (await ai.models.generateContent({
        model: ttsModel,
        contents: [{ parts: [{ text: cleanTranscript }] }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        } as any,
      })) as any;

      const inline = ttsResp?.candidates?.[0]?.content?.parts?.find(
        (p: any) => p?.inlineData?.data
      )?.inlineData;
      if (inline?.data) {
        const rawBuf = Buffer.from(inline.data, 'base64');
        const rateMatch = String(inline.mimeType || '').match(/rate=(\d+)/i);
        const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
        audioBuffer = wrapPcm16InWavHeader(rawBuf, sampleRate, 1);
      }
    } else {
      const interaction = await ai.interactions.create({
        model: ttsModel,
        input: [
          {
            type: 'user_input',
            content: [
              {
                type: 'text',
                text: cleanTranscript,
                annotations: [
                  {
                    type: 'speech_metadata',
                    speaker: 'Komkrit',
                    style: deliveryStyle,
                  },
                ],
              },
            ],
          },
        ] as any,
        response_format: { type: 'audio' } as any,
        generation_config: {
          speech_config: {
            speakers: [{ speaker: 'Komkrit', voice: voiceName }],
          },
        } as any,
      });

      interactionId = interaction.id || '';
      const outAudio = interaction.output_audio as any;
      if (outAudio?.data) {
        audioBuffer = wrapPcm16InWavHeader(Buffer.from(outAudio.data, 'base64'), 24000, 1);
      }
    }

    if (!audioBuffer || audioBuffer.length === 0) {
      throw new Error(`Google Gemini TTS (${ttsModel}) ไม่ได้ส่งข้อมูลเสียงกลับมา`);
    }

    const filename = `tts-gemini-${Date.now()}-${Math.round(Math.random() * 1e4)}.wav`;
    fs.writeFileSync(path.join(AUDIO_DIR, filename), audioBuffer);
    const fileUrl = `/uploads/audio/${filename}`;

    return recordMediaAsset({
      mediaType: 'audio',
      provider: 'gemini',
      model: `${ttsModel} (${voiceName})`,
      prompt: cleanTranscript.slice(0, 300),
      fileUrl,
      mimeType: 'audio/wav',
      interactionId,
      workflowId: params.workflowId ?? null,
    });
  }

  if (chosenProvider === 'elevenlabs') {
    if (!elevenKey) {
      throw new Error(
        'ยังไม่ได้ตั้งค่า ElevenLabs API Key สำหรับสร้างเสียงพากย์จริง — กรุณาใส่คีย์ในหน้าตั้งค่า API Keys'
      );
    }
    const ttsModel = await resolveLatestModel({
      provider: 'elevenlabs',
      capability: 'tts',
      requestedModel: params.model || getSettingValue('elevenlabs_model'),
      apiKeyOverride: elevenKey,
    });
    const voiceId = await resolveLatestElevenLabsVoice(
      params.voice || getSettingValue('elevenlabs_voice_id'),
      elevenKey
    );

    const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': elevenKey,
      },
      body: JSON.stringify({
        text: cleanTranscript,
        model_id: ttsModel,
      }),
    });

    if (!resp.ok) {
      const errTxt = await resp.text();
      throw new Error(`ElevenLabs TTS API Error (HTTP ${resp.status}): ${errTxt.slice(0, 200)}`);
    }

    const audioBuffer = Buffer.from(await resp.arrayBuffer());
    const filename = `tts-eleven-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp3`;
    fs.writeFileSync(path.join(AUDIO_DIR, filename), audioBuffer);
    const fileUrl = `/uploads/audio/${filename}`;

    return recordMediaAsset({
      mediaType: 'audio',
      provider: 'elevenlabs',
      model: `${ttsModel} (${voiceId})`,
      prompt: cleanTranscript.slice(0, 300),
      fileUrl,
      mimeType: 'audio/mpeg',
      workflowId: params.workflowId ?? null,
    });
  }

  // OpenAI Speech API (Live Model Discovery)
  if (!openaiKey) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า OpenAI API Key สำหรับสร้างเสียงพากย์จริง — กรุณาใส่คีย์ในหน้าตั้งค่า API Keys'
    );
  }
  const ttsModel = await resolveLatestModel({
    provider: 'openai',
    capability: 'tts',
    requestedModel: params.model || getSettingValue('openai_tts_model'),
    apiKeyOverride: openaiKey,
  });
  const voice = params.voice || 'alloy';
  const resp = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiKey}`,
    },
    body: JSON.stringify({
      model: ttsModel,
      voice,
      input: cleanTranscript,
      response_format: 'mp3',
    }),
  });

  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`OpenAI TTS API Error (HTTP ${resp.status}): ${errTxt.slice(0, 200)}`);
  }

  const audioBuffer = Buffer.from(await resp.arrayBuffer());
  const filename = `tts-openai-${Date.now()}-${Math.round(Math.random() * 1e4)}.mp3`;
  fs.writeFileSync(path.join(AUDIO_DIR, filename), audioBuffer);
  const fileUrl = `/uploads/audio/${filename}`;

  return recordMediaAsset({
    mediaType: 'audio',
    provider: 'openai',
    model: `${ttsModel} (${voice})`,
    prompt: cleanTranscript.slice(0, 300),
    fileUrl,
    mimeType: 'audio/mpeg',
    workflowId: params.workflowId ?? null,
  });
}

// ============================================================================
// MEDIA FAILOVER — image / voice generation switch provider automatically when one is down
// ============================================================================
export async function withMediaFailover<T>(
  kind: 'image' | 'audio',
  requested: string | undefined,
  defaultOrder: string[],
  hasKey: Record<string, boolean>,
  run: (provider: string, isRequested: boolean) => Promise<T>
): Promise<T> {
  const failoverOn = getSettingValue('ai_failover_enabled') !== '0';
  const candidates = [...(requested ? [requested] : []), ...defaultOrder]
    .filter((p, i, a) => a.indexOf(p) === i)
    .filter((p) => hasKey[p]);

  // Nothing configured (or failover off): run the originally chosen provider so the user
  // gets the precise "please add your key" message.
  if (candidates.length === 0 || !failoverOn) {
    return run(requested || defaultOrder[0], true);
  }
  const out = await runWithFailover<T>({
    attempts: candidates.map((p) => ({ provider: `${kind}:${p}`, tier: 'standard' as const })),
    call: (a) => {
      const p = a.provider.slice(kind.length + 1);
      return run(p, p === requested);
    },
    timeoutMs: IS_SERVERLESS ? 50000 : 180000,
  });
  return out.result;
}

export async function generateRealImage(
  params: Parameters<typeof generateRealImageOnce>[0]
): Promise<Awaited<ReturnType<typeof generateRealImageOnce>>> {
  const hasKey = {
    gemini: Boolean(
      getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
        getSettingValue('gemini_api_key', 'GOOGLE_API_KEY')
    ),
    openai: Boolean(getSettingValue('openai_api_key', 'OPENAI_API_KEY')),
  };
  return withMediaFailover('image', params.provider, ['gemini', 'openai'], hasKey, (p, isReq) =>
    generateRealImageOnce({
      ...params,
      provider: p as 'gemini' | 'openai',
      // a model id belongs to the provider it was picked for
      model: isReq ? params.model : undefined,
    })
  );
}

export async function generateRealAudio(
  params: Parameters<typeof generateRealAudioOnce>[0]
): Promise<Awaited<ReturnType<typeof generateRealAudioOnce>>> {
  const hasKey = {
    gemini: Boolean(
      getSettingValue('gemini_api_key', 'GEMINI_API_KEY') ||
        getSettingValue('gemini_api_key', 'GOOGLE_API_KEY')
    ),
    elevenlabs: Boolean(getSettingValue('elevenlabs_api_key', 'ELEVENLABS_API_KEY')),
    openai: Boolean(getSettingValue('openai_api_key', 'OPENAI_API_KEY')),
  };
  return withMediaFailover(
    'audio',
    params.provider,
    ['gemini', 'elevenlabs', 'openai'],
    hasKey,
    (p, isReq) =>
      generateRealAudioOnce({
        ...params,
        provider: p as 'gemini' | 'openai' | 'elevenlabs',
        // voice names and model ids are provider-specific
        model: isReq ? params.model : undefined,
        voice: isReq ? params.voice : undefined,
      })
  );
}
