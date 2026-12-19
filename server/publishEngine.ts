import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.ts';
import { getSettingValue, UPLOADS_ROOT } from './mediaEngine.ts';
import { decryptSecretValue } from './secretVault.ts';
import { ensurePostSlug } from './slug.ts';
import { getUsableToken } from './channelConnect.ts';

export interface DispatchChannelInput {
  channelKey: string;
  title: string;
  content: string;
  category: string;
  coverImage: string;
  videoUrl: string;
  audioUrl?: string;
  workflowId: number | null;
  postId: number | null;
}

export interface DispatchChannelOutcome {
  channelKey: string;
  channelName: string;
  mode: 'live_api' | 'webhook' | 'internal_live' | 'unconfigured';
  status: 'published' | 'failed';
  externalUrl: string;
  responseNote: string;
  createdPostId?: number | null;
}

async function resolveVideoBytes(videoUrl?: string): Promise<Buffer | null> {
  if (!videoUrl) return null;
  const clean = videoUrl.trim();
  if (!clean) return null;
  if (clean.startsWith('/uploads/')) {
    const abs = path.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ''));
    if (fs.existsSync(abs)) return fs.readFileSync(abs);
  }
  if (/^https?:\/\//i.test(clean)) {
    try {
      const resp = await fetch(clean);
      if (resp.ok) {
        return Buffer.from(await resp.arrayBuffer());
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function resolvePublicSiteBase(): string {
  let base = (process.env.PUBLIC_SITE_URL || '').trim().replace(/\/$/, '');
  if (!base) {
    try {
      const row = db.prepare('SELECT config_json FROM site_config WHERE id = 1').get() as
        | { config_json?: string }
        | undefined;
      const cfg = row?.config_json ? JSON.parse(row.config_json) : {};
      const dom = String(cfg?.primaryDomain || '')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/$/, '');
      if (dom && !/^localhost|^127\./i.test(dom)) {
        base = `https://${dom}`;
      }
    } catch {
      /* ignore */
    }
  }
  return base || 'https://komkid.in.th';
}

function resolvePublicMediaUrl(url?: string): string {
  const clean = (url || '').trim();
  if (!clean) return '';
  if (/^https:\/\//i.test(clean)) return clean;
  if (!clean.startsWith('/')) return '';
  const base = resolvePublicSiteBase();
  return base ? `${base}${clean}` : '';
}

function resolveLocalFilePath(url?: string): string | null {
  const clean = (url || '').trim();
  if (!clean) return null;
  if (clean.startsWith('/uploads/')) {
    const abs = path.join(UPLOADS_ROOT, clean.replace(/^\/uploads\//, ''));
    if (fs.existsSync(abs)) return abs;
  }
  if (clean.startsWith('/images/')) {
    const pubAbs = path.resolve(process.cwd(), 'public', clean.replace(/^\//, ''));
    if (fs.existsSync(pubAbs)) return pubAbs;
  }
  return null;
}

export async function dispatchSingleChannelReal(
  input: DispatchChannelInput
): Promise<DispatchChannelOutcome> {
  const cfg = db
    .prepare('SELECT * FROM channel_configs WHERE channel_key = ?')
    .get(input.channelKey) as any;

  const chName = cfg ? String(cfg.channel_name) : input.channelKey;
  const token =
    input.channelKey === 'tiktok' || input.channelKey === 'youtube'
      ? await getUsableToken(input.channelKey) // auto-refreshes short-lived TikTok/YouTube tokens
      : decryptSecretValue(cfg?.access_token, `channel:${input.channelKey}`);
  const targetId = String(cfg?.target_id || '').trim();
  const webhookUrl = String(cfg?.webhook_url || '').trim();
  const now = new Date().toISOString();

  // --------------------------------------------------------------------------
  // 1. WEBSITE / BLOG (Real SQLite Database CRUD Publish)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'website_blog') {
    let targetPostId = input.postId;
    if (!targetPostId) {
      const contentType = input.videoUrl ? 'video' : 'article';
      const pRes = db
        .prepare(
          `INSERT INTO posts (
            title, subtitle, excerpt, content, category, content_type, cover_image,
            video_url, audio_url, tags_json, author, status, is_featured, views, ai_workflow_id, created_at, updated_at
          ) VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, '["คมคิด by KOMKRIT","Omnichannel"]', 'คมกฤช (Komkrit)', 'published', 0, 1, ?, ?, ?)`
        )
        .run(
          input.title.trim(),
          input.content.replace(/[#>*_`]/g, '').slice(0, 180),
          input.content,
          input.category || 'education',
          contentType,
          input.coverImage || '/images/thumb-ai-edu.jpg',
          input.videoUrl || '',
          input.audioUrl || '',
          input.workflowId,
          now,
          now
        );
      targetPostId = Number(pRes.lastInsertRowid);
    }

    return {
      channelKey: 'website_blog',
      channelName: chName,
      mode: 'internal_live',
      status: 'published',
      externalUrl: `/articles/${encodeURIComponent(ensurePostSlug(db, targetPostId as number) || String(targetPostId))}`,
      responseNote: `เผยแพร่ขึ้นฐานข้อมูลเว็บไซต์หลักจริงสำเร็จ (Post #${targetPostId})`,
      createdPostId: targetPostId,
    };
  }

  // --------------------------------------------------------------------------
  // PRIORITY WEBHOOK OVERRIDE (Real n8n / Make / Zapier HTTP POST)
  // --------------------------------------------------------------------------
  if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
    const whResp = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        channelKey: input.channelKey,
        channelName: chName,
        title: input.title,
        content: input.content,
        category: input.category,
        coverImage: input.coverImage,
        videoUrl: input.videoUrl,
        audioUrl: input.audioUrl || '',
        timestamp: now,
      }),
    });

    if (!whResp.ok) {
      const errBody = await whResp.text();
      return {
        channelKey: input.channelKey,
        channelName: chName,
        mode: 'webhook',
        status: 'failed',
        externalUrl: '',
        responseNote: `Webhook ตอบกลับข้อผิดพลาด HTTP ${whResp.status}: ${errBody.slice(0, 160)}`,
      };
    }

    return {
      channelKey: input.channelKey,
      channelName: chName,
      mode: 'webhook',
      status: 'published',
      externalUrl: cfg?.handle_or_url || '',
      responseNote: `ส่งข้อมูลจริงผ่าน Webhook สำเร็จ (HTTP ${whResp.status})`,
    };
  }

  // --------------------------------------------------------------------------
  // 2. EMAIL / NEWSLETTER (Real Resend Email API Delivery to Subscribers)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'email_newsletter') {
    const resendKey = token || getSettingValue('resend_api_key', 'RESEND_API_KEY');
    const fromEmail =
      targetId ||
      getSettingValue('resend_from_email', 'RESEND_FROM_EMAIL') ||
      'onboarding@resend.dev';

    if (!resendKey) {
      return {
        channelKey: 'email_newsletter',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ตั้งค่า Resend API Key (หรือ Webhook URL) สำหรับส่งอีเมลจริง — กรุณากดไอคอนฟันเฟืองของช่องทาง Email / Newsletter เพื่อใส่ API Key',
      };
    }

    const subs = db
      .prepare('SELECT email, name FROM subscribers ORDER BY id ASC')
      .all() as { email: string; name: string }[];

    if (subs.length === 0) {
      return {
        channelKey: 'email_newsletter',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: 'ไม่มีรายชื่ออีเมลสมาชิกในตาราง Subscribers สำหรับจัดส่ง',
      };
    }

    const htmlBody = `
      <div style="font-family: 'Sarabun', sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;">
        <div style="background: #0d2546; color: #ffffff; padding: 24px;">
          <div style="color: #fbbf24; font-weight: bold; font-size: 13px;">คมคิด by KOMKRIT • คิดต่างอย่างสร้างสรรค์</div>
          <h1 style="margin: 8px 0 0; font-size: 22px;">${input.title}</h1>
        </div>
        <div style="padding: 24px; color: #1e293b; line-height: 1.7; white-space: pre-line;">${input.content}</div>
        <div style="background: #f8fafc; padding: 16px 24px; font-size: 12px; color: #64748b;">
          การศึกษาที่ดี สร้างคนที่ดี สร้างสังคมที่ดีได้ • คมคิด by KOMKRIT
        </div>
      </div>
    `;

    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendKey}`,
      },
      body: JSON.stringify({
        from: fromEmail,
        to: subs.map((s) => s.email),
        subject: `[คมคิด by KOMKRIT] ${input.title}`,
        html: htmlBody,
      }),
    });

    const data = (await resp.json()) as any;
    if (!resp.ok) {
      return {
        channelKey: 'email_newsletter',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `Resend Email API Error (HTTP ${resp.status}): ${
          data?.message || JSON.stringify(data).slice(0, 160)
        }`,
      };
    }

    return {
      channelKey: 'email_newsletter',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: '',
      responseNote: `ส่งอีเมลจริงผ่าน Resend API ถึงสมาชิก ${subs.length} คนสำเร็จ (Email ID: ${data?.id || 'OK'})`,
    };
  }

  // --------------------------------------------------------------------------
  // 3. LINE OFFICIAL ACCOUNT (Real LINE Messaging API v2 Broadcast)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'line_oa') {
    if (!token) {
      return {
        channelKey: 'line_oa',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ใส่ LINE Channel Access Token (หรือ Webhook URL) — กรุณาตั้งค่าคีย์จริงก่อนยิง Broadcast',
      };
    }

    const messages: any[] = [
      {
        type: 'text',
        text: `${input.title}\n\n${input.content.slice(0, 4500)}`,
      },
    ];
    const publicCover = resolvePublicMediaUrl(input.coverImage);
    if (publicCover) {
      messages.push({
        type: 'image',
        originalContentUrl: publicCover,
        previewImageUrl: publicCover,
      });
    }

    const lineResp = await fetch('https://api.line.me/v2/bot/message/broadcast', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ messages }),
    });

    if (!lineResp.ok) {
      const errTxt = await lineResp.text();
      return {
        channelKey: 'line_oa',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `LINE Messaging API ปฏิเสธคำขอ (HTTP ${lineResp.status}): ${errTxt.slice(0, 160)}`,
      };
    }

    return {
      channelKey: 'line_oa',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: '',
      responseNote: 'ส่ง Broadcast จริงผ่าน LINE Messaging API สำเร็จ!',
    };
  }

  // --------------------------------------------------------------------------
  // 4. FACEBOOK PAGE (Real Meta Graph API v21.0 — Feed, Photo & Video Support)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'facebook') {
    if (!token || !targetId) {
      return {
        channelKey: 'facebook',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ตั้งค่า Facebook Page ID และ Page Access Token (หรือ Webhook URL) — กรุณาตั้งค่าคีย์จริงก่อนโพสต์',
      };
    }

    const fullMessage = `${input.title}\n\n${input.content}`;
    const resolvedVideo = resolvePublicMediaUrl(input.videoUrl);
    const resolvedPhoto = resolvePublicMediaUrl(input.coverImage);
    const localVideoPath = resolveLocalFilePath(input.videoUrl);
    const localPhotoPath = resolveLocalFilePath(input.coverImage);
    const hasVideo = Boolean(resolvedVideo || localVideoPath);
    const hasPhoto = Boolean(resolvedPhoto || localPhotoPath);

    let fbResp: Response;
    let fbData: any = {};
    let mediaKindLabel = 'ข้อความ';

    if (hasVideo) {
      mediaKindLabel = 'วิดีโอ';
      if (localVideoPath) {
        const bytes = fs.readFileSync(localVideoPath);
        const fd = new FormData();
        fd.append('source', new Blob([bytes], { type: 'video/mp4' }), path.basename(localVideoPath));
        fd.append('title', input.title.slice(0, 250));
        fd.append('description', fullMessage);
        fd.append('access_token', token);
        fbResp = await fetch(`https://graph-video.facebook.com/v21.0/${targetId}/videos`, {
          method: 'POST',
          body: fd,
        });
      } else {
        fbResp = await fetch(`https://graph-video.facebook.com/v21.0/${targetId}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file_url: resolvedVideo,
            title: input.title,
            description: fullMessage,
            access_token: token,
          }),
        });
      }
      fbData = await fbResp.json().catch(() => ({}));
    } else if (hasPhoto) {
      mediaKindLabel = 'รูปภาพ';
      if (localPhotoPath) {
        const bytes = fs.readFileSync(localPhotoPath);
        const ext = path.extname(localPhotoPath).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        const fd = new FormData();
        fd.append('source', new Blob([bytes], { type: mime }), path.basename(localPhotoPath));
        fd.append('caption', fullMessage);
        fd.append('access_token', token);
        fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/photos`, {
          method: 'POST',
          body: fd,
        });
      } else {
        fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: resolvedPhoto,
            caption: fullMessage,
            access_token: token,
          }),
        });
      }
      fbData = await fbResp.json().catch(() => ({}));
    } else {
      fbResp = await fetch(`https://graph.facebook.com/v21.0/${targetId}/feed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: fullMessage,
          access_token: token,
        }),
      });
      fbData = await fbResp.json().catch(() => ({}));
    }

    if (!fbResp.ok) {
      return {
        channelKey: 'facebook',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `Facebook Graph API Error (HTTP ${fbResp.status}): ${
          fbData?.error?.message || 'ตรวจสอบ Page Access Token'
        }`,
      };
    }

    const postIdOut = fbData?.post_id || fbData?.id;
    return {
      channelKey: 'facebook',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: postIdOut ? `https://facebook.com/${postIdOut}` : '',
      responseNote: `โพสต์${mediaKindLabel}ขึ้น Facebook Page จริงสำเร็จ (Post ID: ${postIdOut})`,
    };
  }

  // --------------------------------------------------------------------------
  // 5. INSTAGRAM BUSINESS (Real Instagram Graph API v21.0 2-Step Media Publish)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'instagram') {
    if (!token || !targetId) {
      return {
        channelKey: 'instagram',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ตั้งค่า Instagram Business Account ID และ Graph Access Token (หรือ Webhook URL)',
      };
    }

    const publicImage = resolvePublicMediaUrl(input.coverImage);
    const publicVideo = resolvePublicMediaUrl(input.videoUrl);

    if (!publicImage && !publicVideo) {
      return {
        channelKey: 'instagram',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'Instagram Graph API กำหนดให้ต้องแนบ Public HTTPS Image/Video URL (ตั้ง Primary Domain เช่น komkid.in.th หรือส่งผ่าน Webhook)',
      };
    }

    const containerPayload: Record<string, any> = {
      caption: `${input.title}\n\n${input.content}`.slice(0, 2150),
      access_token: token,
    };
    if (publicVideo) {
      containerPayload.media_type = 'REELS';
      containerPayload.video_url = publicVideo;
    } else {
      containerPayload.image_url = publicImage;
    }

    const step1 = await fetch(`https://graph.facebook.com/v21.0/${targetId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(containerPayload),
    });
    const s1Json = (await step1.json()) as any;
    if (!step1.ok || !s1Json?.id) {
      return {
        channelKey: 'instagram',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `Instagram Media Container Error: ${
          s1Json?.error?.message || `HTTP ${step1.status}`
        }`,
      };
    }

    // Instagram REELS containers process asynchronously; wait until FINISHED before publishing.
    if (publicVideo) {
      for (let i = 0; i < 16; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        try {
          const stResp = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(s1Json.id)}?fields=status_code&access_token=${encodeURIComponent(token)}`
          );
          const stJson = (await stResp.json()) as any;
          if (stJson?.status_code === 'FINISHED') break;
          if (stJson?.status_code === 'ERROR') {
            return {
              channelKey: 'instagram',
              channelName: chName,
              mode: 'live_api',
              status: 'failed',
              externalUrl: '',
              responseNote: 'Instagram ประมวลผลไฟล์วิดีโอ Reels ไม่สำเร็จ (ตรวจสอบความละเอียด/อัตราส่วนวิดีโอ)',
            };
          }
        } catch {
          break;
        }
      }
    }

    const step2 = await fetch(`https://graph.facebook.com/v21.0/${targetId}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: s1Json.id,
        access_token: token,
      }),
    });
    const s2Json = (await step2.json()) as any;
    if (!step2.ok) {
      return {
        channelKey: 'instagram',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `Instagram Publish Error: ${
          s2Json?.error?.message || `HTTP ${step2.status}`
        }`,
      };
    }

    return {
      channelKey: 'instagram',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: cfg?.handle_or_url || 'https://instagram.com',
      responseNote: `โพสต์ขึ้น Instagram จริงสำเร็จ (Media ID: ${s2Json?.id})`,
    };
  }

  // --------------------------------------------------------------------------
  // 6. X / TWITTER (Real X API v2 POST /2/tweets)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'x_twitter') {
    const intentUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(
      `${input.title}\n\n${input.content.slice(0, 190)} #คมคิดbyKOMKRIT`
    )}`;

    if (!token) {
      return {
        channelKey: 'x_twitter',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: intentUrl,
        responseNote:
          'ยังไม่ได้ใส่ X API v2 OAuth2 User Access Token สำหรับโพสต์อัตโนมัติ (สามารถคลิกปุ่ม "เปิดโพสต์บน X.com" เพื่อทวีตด้วยตนเองได้)',
      };
    }

    const tweetText = `${input.title}\n\n${input.content}`.slice(0, 275);
    const xResp = await fetch('https://api.twitter.com/2/tweets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text: tweetText }),
    });

    const xData = (await xResp.json()) as any;
    if (!xResp.ok) {
      return {
        channelKey: 'x_twitter',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: intentUrl,
        responseNote: `X API v2 Error (HTTP ${xResp.status}): ${
          xData?.detail || xData?.title || JSON.stringify(xData).slice(0, 150)
        }`,
      };
    }

    const tweetId = xData?.data?.id;
    return {
      channelKey: 'x_twitter',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: tweetId ? `https://x.com/i/web/status/${tweetId}` : intentUrl,
      responseNote: `โพสต์ขึ้น X (Twitter) จริงผ่าน API v2 สำเร็จ (Tweet ID: ${tweetId})`,
    };
  }

  // --------------------------------------------------------------------------
  // 7. YOUTUBE (Real YouTube Data API v3 Resumable Video Upload)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'youtube') {
    if (!token) {
      return {
        channelKey: 'youtube',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ใส่ Google OAuth2 Access Token (scope: youtube.upload) หรือ Webhook URL สำหรับอัปโหลดวิดีโอขึ้น YouTube จริง',
      };
    }

    const videoBytes = await resolveVideoBytes(input.videoUrl);
    if (!videoBytes || videoBytes.length === 0) {
      return {
        channelKey: 'youtube',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'การอัปโหลดขึ้น YouTube Data API v3 ต้องแนบไฟล์วิดีโอ .mp4 จริง (สามารถสร้างวิดีโอจริงจาก Google Flow / Veo Studio แล้วเลือกแนบได้ทันที)',
      };
    }
    const initResp = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(videoBytes.length),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify({
          snippet: {
            title: input.title.slice(0, 95),
            description: input.content.slice(0, 4800),
            tags: ['คมคิดbyKOMKRIT', 'การศึกษา', 'AI'],
            categoryId: '27', // Education
          },
          status: {
            privacyStatus: 'public',
          },
        }),
      }
    );

    if (!initResp.ok) {
      const errTxt = await initResp.text();
      return {
        channelKey: 'youtube',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `YouTube Upload Init Error (HTTP ${initResp.status}): ${errTxt.slice(0, 160)}`,
      };
    }

    const uploadUrl = initResp.headers.get('location');
    if (!uploadUrl) {
      return {
        channelKey: 'youtube',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: 'ไม่ได้รับ Resumable Upload URL จาก YouTube Data API v3',
      };
    }

    const putResp = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(videoBytes.length),
      },
      body: new Uint8Array(videoBytes),
    });
    const ytJson = (await putResp.json()) as any;
    if (!putResp.ok) {
      return {
        channelKey: 'youtube',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `YouTube Video Upload Error (HTTP ${putResp.status}): ${
          ytJson?.error?.message || 'อัปโหลดไม่สำเร็จ'
        }`,
      };
    }

    return {
      channelKey: 'youtube',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: ytJson?.id ? `https://www.youtube.com/watch?v=${ytJson.id}` : '',
      responseNote: `อัปโหลดวิดีโอ .mp4 ขึ้น YouTube จริงสำเร็จ! (Video ID: ${ytJson?.id})`,
    };
  }

  // --------------------------------------------------------------------------
  // 8. TIKTOK (Real TikTok Content Posting API v2 Direct Video Init & Upload)
  // --------------------------------------------------------------------------
  if (input.channelKey === 'tiktok') {
    if (!token) {
      return {
        channelKey: 'tiktok',
        channelName: chName,
        mode: 'unconfigured',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'ยังไม่ได้ใส่ TikTok Content Posting API v2 Access Token (หรือ Webhook URL) สำหรับโพสต์วิดีโอจริง',
      };
    }

    const videoBytes = await resolveVideoBytes(input.videoUrl);
    if (!videoBytes && !/^https:\/\//i.test(input.videoUrl)) {
      return {
        channelKey: 'tiktok',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote:
          'TikTok Content Posting API ต้องมีไฟล์วิดีโอ .mp4 จริง (สร้างจาก Google Veo / Flow Studio ก่อนส่งเผยแพร่)',
      };
    }

    if (videoBytes && videoBytes.length > 0) {
      let privacyLevel: 'PUBLIC_TO_EVERYONE' | 'SELF_ONLY' = 'PUBLIC_TO_EVERYONE';
      const initTikTokUpload = async (privacy: 'PUBLIC_TO_EVERYONE' | 'SELF_ONLY') => {
        const resp = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: JSON.stringify({
            post_info: {
              title: `${input.title} #คมคิดbyKOMKRIT`.slice(0, 140),
              privacy_level: privacy,
            },
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoBytes.length,
              chunk_size: videoBytes.length,
              total_chunk_count: 1,
            },
          }),
        });
        return { resp, json: (await resp.json()) as any };
      };

      let { resp: initResp, json: initJson } = await initTikTokUpload(privacyLevel);
      if ((!initResp.ok || !initJson?.data?.upload_url) && /unaudited|private/i.test(JSON.stringify(initJson))) {
        privacyLevel = 'SELF_ONLY';
        const retry = await initTikTokUpload('SELF_ONLY');
        initResp = retry.resp;
        initJson = retry.json;
      }

      if (!initResp.ok || !initJson?.data?.upload_url) {
        return {
          channelKey: 'tiktok',
          channelName: chName,
          mode: 'live_api',
          status: 'failed',
          externalUrl: '',
          responseNote: /unaudited|private/i.test(JSON.stringify(initJson))
            ? 'TikTok ไม่อนุญาตให้แอปที่ยังไม่ผ่านการตรวจสอบ (audit) โพสต์แบบสาธารณะ กรุณาส่งแอปขอตรวจสอบกับ TikTok หรือเปลี่ยนบัญชีที่เชื่อมต่อเป็นบัญชีส่วนตัวเพื่อทดสอบ'
            : `TikTok API Init Error (HTTP ${initResp.status}): ${
                initJson?.error?.message || JSON.stringify(initJson).slice(0, 150)
              }`,
        };
      }

      const putResp = await fetch(initJson.data.upload_url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(videoBytes.length),
          'Content-Range': `bytes 0-${videoBytes.length - 1}/${videoBytes.length}`,
        },
        body: new Uint8Array(videoBytes),
      });

      if (!putResp.ok) {
        return {
          channelKey: 'tiktok',
          channelName: chName,
          mode: 'live_api',
          status: 'failed',
          externalUrl: '',
          responseNote: `TikTok Video Upload Error (HTTP ${putResp.status})`,
        };
      }

      return {
        channelKey: 'tiktok',
        channelName: chName,
        mode: 'live_api',
        status: 'published',
        externalUrl: cfg?.handle_or_url || 'https://tiktok.com',
        responseNote:
          privacyLevel === 'SELF_ONLY'
            ? `อัปโหลดวิดีโอขึ้น TikTok สำเร็จ (โหมดส่วนตัว SELF_ONLY ระหว่างรอ TikTok Audit • Publish ID: ${initJson.data.publish_id})`
            : `อัปโหลดวิดีโอขึ้น TikTok จริงสำเร็จ! (Publish ID: ${initJson.data.publish_id})`,
      };
    }

    // PULL_FROM_URL mode
    const pullResp = await fetch(
      'https://open.tiktokapis.com/v2/post/publish/video/init/',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({
          post_info: {
            title: `${input.title} #คมคิดbyKOMKRIT`.slice(0, 140),
            privacy_level: 'PUBLIC_TO_EVERYONE',
          },
          source_info: {
            source: 'PULL_FROM_URL',
            video_url: input.videoUrl,
          },
        }),
      }
    );
    const pullJson = (await pullResp.json()) as any;
    if (!pullResp.ok) {
      return {
        channelKey: 'tiktok',
        channelName: chName,
        mode: 'live_api',
        status: 'failed',
        externalUrl: '',
        responseNote: `TikTok API Error (HTTP ${pullResp.status}): ${
          pullJson?.error?.message || 'ส่งวิดีโอไม่สำเร็จ'
        }`,
      };
    }

    return {
      channelKey: 'tiktok',
      channelName: chName,
      mode: 'live_api',
      status: 'published',
      externalUrl: cfg?.handle_or_url || 'https://tiktok.com',
      responseNote: `โพสต์วิดีโอขึ้น TikTok จริงสำเร็จ (Publish ID: ${pullJson?.data?.publish_id})`,
    };
  }

  return {
    channelKey: input.channelKey,
    channelName: chName,
    mode: 'unconfigured',
    status: 'failed',
    externalUrl: '',
    responseNote: `ไม่พบการตั้งค่า API สำหรับช่องทาง ${chName}`,
  };
}
