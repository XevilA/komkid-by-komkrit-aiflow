import type { Express, Request, Response } from 'express';
import { IS_SERVERLESS } from './db.ts';
import {
  CATEGORY_IDS,
  appendEvent,
  articleHash,
  computeFlow,
  createProject,
  createProjectFromPost,
  createProjectFromWorkflow,
  deleteProject,
  getEvents,
  getProject,
  listProjects,
  saveProject,
  type Category,
} from './workspaces.ts';
import { confirmAction, getRunningProjectIds, getRunningStartedAt, isProjectRunning, publishProject, runCeo, runAutopilot, hasPublishIntent } from './ceoAgent.ts';
import { getCapabilities } from './agentTools.ts';
import { validateSlug } from './slug.ts';
import type { LlmProviderId } from './aiEngine.ts';
import type { ChatAttachmentPayload } from './chatAttachment.ts';

function cleanAttachments(raw: unknown): ChatAttachmentPayload[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatAttachmentPayload[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const a = item as any;
    const url = safeMediaUrl(a.url);
    if (!url) continue;
    const kind =
      a.kind === 'image' || a.kind === 'video' || a.kind === 'audio' ? a.kind : 'document';
    out.push({
      url,
      name: String(a.name || 'ไฟล์แนบ').slice(0, 160),
      kind,
      mimeType: String(a.mimeType || 'application/octet-stream').slice(0, 100),
      size: Math.max(0, Number(a.size) || 0),
      extractedText: typeof a.extractedText === 'string' ? a.extractedText.slice(0, 18000) : undefined,
      note: typeof a.note === 'string' ? a.note.slice(0, 200) : undefined,
    });
  }
  return out;
}

const PROVIDERS = ['auto', 'gemini', 'claude', 'deepseek', 'openai', 'openai_compatible'];
const CONTENT_TYPES = ['news', 'article', 'video', 'course'];

function safeMediaUrl(v: unknown): string | null {
  const u = String(v ?? '').trim();
  if (!u) return '';
  if (u.length > 2000) return null;
  if (/^https?:\/\//i.test(u) || (u.startsWith('/') && !u.startsWith('//'))) return u;
  return null;
}

function providerOf(v: unknown): LlmProviderId | undefined {
  return typeof v === 'string' && PROVIDERS.includes(v) ? (v as LlmProviderId) : undefined;
}

function snapshot(id: number, after = 0) {
  const project = getProject(id);
  if (!project) return null;
  return { project, flow: computeFlow(project), events: getEvents(id, after, 300), running: isProjectRunning(id) };
}

export function registerWorkspaceRoutes(app: Express) {
  app.get('/api/workspaces/capabilities', (_req, res) => {
    res.json(getCapabilities());
  });

  app.get('/api/workspaces', (_req, res) => {
    const workspaces = listProjects(60).map((w) => ({
      ...w,
      running: isProjectRunning(w.id),
      runningSince: getRunningStartedAt(w.id),
    }));
    res.json({
      workspaces,
      runningCount: getRunningProjectIds().length,
      capabilities: getCapabilities(),
    });
  });

  app.post('/api/workspaces', (req, res) => {
    try {
      const b = req.body || {};
      if (b.fromPostId !== undefined) return void res.status(201).json(snapshot(createProjectFromPost(Number(b.fromPostId)).id));
      if (b.fromWorkflowId !== undefined) {
        return void res.status(201).json(snapshot(createProjectFromWorkflow(Number(b.fromWorkflowId)).id));
      }
      const p = createProject({ title: b.title, brief: b.brief });
      res.status(201).json(snapshot(p.id));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/workspaces/:id', (req, res) => {
    const s = snapshot(Number(req.params.id), Number(req.query.after) || 0);
    if (!s) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    res.json(s);
  });

  // Manual edits by the human: the editor writes to the same shared state the agents use.
  app.put('/api/workspaces/:id', (req, res) => {
    const p = getProject(Number(req.params.id));
    if (!p) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    if (isProjectRunning(p.id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อนแก้ไข' });
    const b = req.body || {};
    const d = b.draft && typeof b.draft === 'object' ? b.draft : {};

    const text = (v: unknown, max: number, label: string) => {
      const s = String(v ?? '');
      if (s.length > max) throw new Error(`${label} ยาวเกิน ${max} ตัวอักษร`);
      return s;
    };
    try {
      let changed = false;
      if (typeof b.brief === 'string') p.brief = text(b.brief, 4000, 'โจทย์');
      if (d.title !== undefined) { p.draft.title = text(d.title, 200, 'ชื่อเรื่อง').trim(); changed = true; }
      if (d.subtitle !== undefined) { p.draft.subtitle = text(d.subtitle, 300, 'คำโปรย').trim(); changed = true; }
      if (d.excerpt !== undefined) { p.draft.excerpt = text(d.excerpt, 300, 'สรุป').trim(); changed = true; }
      if (d.content !== undefined) { p.draft.content = text(d.content, 60000, 'เนื้อหา'); changed = true; }
      if (d.category !== undefined) {
        if (!CATEGORY_IDS.includes(d.category)) throw new Error('หมวดหมู่ไม่ถูกต้อง');
        p.draft.category = d.category as Category;
        changed = true;
      }
      if (d.contentType !== undefined) {
        if (!CONTENT_TYPES.includes(d.contentType)) throw new Error('ประเภทเนื้อหาไม่ถูกต้อง');
        p.draft.contentType = d.contentType;
        changed = true;
      }
      if (d.tags !== undefined) {
        if (!Array.isArray(d.tags)) throw new Error('แท็กต้องเป็นรายการ');
        p.draft.tags = Array.from(new Set(d.tags.map((t: unknown) => String(t).trim().slice(0, 40)).filter(Boolean))).slice(0, 10) as string[];
        changed = true;
      }
      if (d.slug !== undefined) {
        const slug = String(d.slug).trim().normalize('NFC').toLowerCase();
        if (slug) {
          const err = validateSlug(slug);
          if (err) throw new Error(err);
        }
        p.draft.slug = slug;
        changed = true;
      }
      if (b.media && typeof b.media === 'object') {
        for (const key of ['cover', 'video', 'audio'] as const) {
          if (b.media[key] === undefined) continue;
          if (b.media[key] === null || b.media[key] === '') {
            delete p.media[key];
          } else {
            const url = safeMediaUrl(b.media[key]);
            if (url === null) throw new Error(`ที่อยู่ไฟล์ ${key} ต้องเป็น http(s) หรือพาธของเว็บไซต์`);
            p.media[key] = { ...(p.media[key] || {}), url };
          }
          changed = true;
        }
      }
      if (p.draft.title) p.title = p.draft.title;
      if (changed) p.qa = {}; // checks no longer apply to different content
      res.json(snapshot(saveProject(p).id));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/workspaces/:id', (req, res) => {
    const id = Number(req.params.id);
    if (isProjectRunning(id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อนลบ' });
    if (!deleteProject(id)) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    res.json({ ok: true });
  });

  const kickOff = async (res: Response, id: number, job: () => Promise<unknown>) => {
    try {
      if (IS_SERVERLESS) {
        // serverless cannot keep working after the response: do it within this request
        const out = await job();
        return void res.json({ ...snapshot(id), result: out ?? null });
      }
      void job().catch((err) =>
        appendEvent(id, { role: 'ceo', agent: 'ceo', kind: 'error', content: String((err as Error).message).slice(0, 400) })
      );
      // let the job register its run lock before the first poll
      await new Promise((r) => setTimeout(r, 30));
      res.status(202).json(snapshot(id));
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  };

  app.post('/api/workspaces/:id/message', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    const attachments = cleanAttachments(req.body?.attachments);
    const rawMsg = String(req.body?.message ?? '').trim();
    const message = rawMsg || (attachments.length ? `แนบไฟล์ ${attachments.map((a) => a.name).join(', ')} เพื่อใช้เป็นข้อมูลหลักในการทำงาน` : '');
    if (!message) return void res.status(400).json({ error: 'กรุณาพิมพ์คำสั่งหรือแนบไฟล์' });
    if (message.length > 4000) return void res.status(400).json({ error: 'คำสั่งยาวเกิน 4000 ตัวอักษร' });
    if (isProjectRunning(id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อน' });
    await kickOff(res, id, () =>
      runCeo({
        projectId: id,
        message,
        attachments,
        provider: providerOf(req.body?.provider),
        model: typeof req.body?.model === 'string' ? req.body.model.slice(0, 120) : undefined,
        publishAllowed: hasPublishIntent(message),
      })
    );
  });

  // One instruction -> the CEO runs the whole workflow by itself.
  app.post('/api/workspaces/:id/autopilot', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    const attachments = cleanAttachments(req.body?.attachments);
    const rawBrief = String(req.body?.brief ?? '').trim();
    const brief = rawBrief || (attachments.length ? `สร้างเนื้อหาจากไฟล์ที่แนบ: ${attachments.map((a) => a.name).join(', ')}` : '');
    if (!brief) return void res.status(400).json({ error: 'กรุณาพิมพ์โจทย์หรือแนบไฟล์' });
    if (brief.length > 4000) return void res.status(400).json({ error: 'โจทย์ยาวเกิน 4000 ตัวอักษร' });
    if (isProjectRunning(id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อน' });
    const ch = req.body?.channels;
    await kickOff(res, id, () =>
      runAutopilot({
        projectId: id,
        brief,
        attachments,
        provider: providerOf(req.body?.provider),
        cover: req.body?.cover !== false,
        video: req.body?.video === true,
        publish: req.body?.publish !== false,
        requireApproval: req.body?.requireApproval === true,
        channels: ch === 'all' ? 'all' : Array.isArray(ch) ? ch.map(String).slice(0, 12) : undefined,
      })
    );
  });

  app.post('/api/workspaces/:id/publish', async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!getProject(id)) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    if (isProjectRunning(id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อน' });
    const channels = Array.isArray(req.body?.channels) ? req.body.channels.map(String).slice(0, 12) : [];
    await kickOff(res, id, () =>
      publishProject({
        projectId: id,
        status: req.body?.status === 'draft' ? 'draft' : 'published',
        channels,
        force: req.body?.force === true,
        provider: providerOf(req.body?.provider),
      })
    );
  });

  // Owner approval gate: the approval is bound to this exact article text and lapses if it changes.
  // Approving automatically triggers the CEO Agent to continue the next workflow step (video production / QA).
  app.post('/api/workspaces/:id/approve', async (req: Request, res: Response) => {
    const p = getProject(Number(req.params.id));
    if (!p) return void res.status(404).json({ error: 'ไม่พบโปรเจกต์' });
    if (isProjectRunning(p.id)) return void res.status(409).json({ error: 'ทีมกำลังทำงานอยู่ กรุณารอให้เสร็จก่อน' });
    if (req.body?.gate !== 'article') return void res.status(400).json({ error: 'จุดอนุมัติไม่ถูกต้อง' });
    if (req.body?.revoke === true) {
      delete p.approvals.article;
      saveProject(p);
      appendEvent(p.id, { role: 'system', agent: 'ceo', kind: 'message', content: 'เจ้าของช่องยกเลิกการอนุมัติบทความ' });
      return void res.json(snapshot(p.id));
    }
    if (!p.draft.title || !p.draft.content) return void res.status(400).json({ error: 'ยังไม่มีบทความให้อนุมัติ' });
    p.approvals.article = { hash: articleHash(p), at: new Date().toISOString() };
    saveProject(p);
    const caps = getCapabilities();
    const autoContinue = req.body?.autoContinue !== false;
    appendEvent(p.id, {
      role: 'system',
      agent: 'ceo',
      kind: 'message',
      content: autoContinue && caps.llm
        ? 'เจ้าของช่องอนุมัติบทความแล้ว — กำลังให้ CEO ดำเนินการผลิตวิดีโอ เสียง และขั้นถัดไปทันที'
        : 'เจ้าของช่องอนุมัติบทความแล้ว ทีมผลิตวิดีโอ เสียง และคำบรรยายต่อได้',
    });

    if (autoContinue && caps.llm) {
      const hasScript = (p.videoPlan?.clips?.length || 0) > 0;
      const hasVideo = Boolean(p.media?.video?.url);
      const nextMsg =
        !hasVideo && caps.video
          ? hasScript
            ? 'เจ้าของช่องกดอนุมัติบทความแล้ว ให้ดำเนินการต่อทันที: ผลิตคลิปวิดีโอพร้อมเสียงและคำบรรยายตามสคริปต์ที่มีอยู่ (produce_clips) แล้วตรวจคุณภาพ (qa_check) และบันทึกฉบับร่างอัปเดต'
            : 'เจ้าของช่องกดอนุมัติบทความแล้ว ให้ดำเนินการต่อทันที: เขียนสคริปต์วิดีโอ (video_script) และผลิตคลิปวิดีโอพร้อมเสียงและคำบรรยาย (produce_clips) แล้วตรวจคุณภาพ (qa_check) และบันทึกฉบับร่างอัปเดต'
          : 'เจ้าของช่องกดอนุมัติบทความแล้ว ให้ตรวจคุณภาพ (qa_check) เตรียม SEO (optimize_seo) และบันทึกฉบับร่างให้พร้อมเผยแพร่';
      await kickOff(res, p.id, () =>
        runCeo({
          projectId: p.id,
          message: nextMsg,
          publishAllowed: false,
        })
      );
      return;
    }

    res.json(snapshot(p.id));
  });

  app.post('/api/workspaces/:id/confirm', (req, res) => {
    const out = confirmAction(Number(req.params.id), Number(req.body?.eventId));
    res.status(out.ok ? 200 : 400).json({ ...out, ...snapshot(Number(req.params.id)) });
  });
}
