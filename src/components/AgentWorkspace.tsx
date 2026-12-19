import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, FileText, Film, ImagePlus, Loader2, Paperclip, Plus, SendHorizontal, Trash2, Upload, X } from 'lucide-react';
import { api } from '../api';
import {
  CATEGORIES,
  CategoryId,
  ChatAttachment,
  WsCapabilities,
  WsEvent,
  WsFlowStep,
  WsListItem,
  WsSnapshot,
  Workspace,
} from '../types';
import { renderRichMarkdown } from './RichContent';
import { Button, Card, ConfirmDialog, Field, Input, Modal, Notice, Select, StatusText, Tabs, Textarea } from './ui';

interface Props {
  /** Open a workspace for an existing post / campaign (from other screens). */
  request: { kind: 'post' | 'workflow'; id: number } | null;
  onRequestHandled: () => void;
  onRefreshAll: () => Promise<void>;
  onOpenSettings: () => void;
  onPreviewPost: (postId: number) => void;
  /** Whether the CEO Agent tab is currently visible (component stays mounted in background). */
  isVisible?: boolean;
  /** Reports total number of concurrently running CEO chats to AdminLayout. */
  onRunningCountChange?: (count: number) => void;
}

const AGENT_LABEL: Record<string, string> = {
  ceo: 'CEO',
  research: 'Deep Research',
  factcheck: 'Fact-check',
  script: 'Video Script',
  analytics: 'Analytics',
  writer: 'นักเขียน',
  visual: 'ภาพ',
  video: 'Production',
  audio: 'เสียง',
  qa: 'ตรวจคุณภาพ',
  publisher: 'เผยแพร่',
};

const TOOL_LABEL: Record<string, string> = {
  research: 'ค้นคว้าข้อมูล',
  write_draft: 'เขียนฉบับร่าง',
  revise_draft: 'แก้ไขฉบับร่าง',
  generate_cover: 'สร้างรูปปก',
  generate_inline_image: 'สร้างภาพประกอบ',
  generate_video: 'สร้างวิดีโอ',
  generate_voice: 'สร้างเสียงบรรยาย',
  attach_media: 'แนบสื่อจากคลัง',
  qa_check: 'ตรวจคุณภาพ',
  fact_check: 'ตรวจข้อเท็จจริง',
  video_script: 'เขียนสคริปต์วิดีโอ',
  produce_clips: 'ผลิตคลิป เสียง และคำบรรยาย',
  analyze_performance: 'วิเคราะห์ผลงาน',
  optimize_seo: 'เตรียมข้อมูลค้นหา',
  save_post: 'บันทึกบทความ',
  publish_channels: 'โพสต์ลงช่องทาง',
  find_posts: 'ค้นหาบทความ',
  load_post: 'โหลดบทความ',
  import_campaign: 'นำเข้าแคมเปญ',
  delete_post: 'เตรียมลบบทความ',
};

const STARTERS = [
  'ช่วยเขียนบทความเรื่อง AI ช่วยครูลดงานเอกสาร',
  'ร่างข่าวประชาสัมพันธ์เกี่ยวกับโครงการภาษาและอาชีพไทย-เมียนมา',
  'สรุปแนวโน้มการศึกษายุคใหม่สำหรับผู้ปกครองเป็นบทความสั้น',
];

const STATUS_TEXT: Record<Workspace['status'], { text: string; tone: 'neutral' | 'ok' | 'warn' }> = {
  drafting: { text: 'ฉบับร่าง', tone: 'neutral' },
  ready: { text: 'พร้อมเผยแพร่', tone: 'warn' },
  published: { text: 'เผยแพร่แล้ว', tone: 'ok' },
  archived: { text: 'เก็บถาวร', tone: 'neutral' },
};

type PanelTab = 'content' | 'media' | 'review' | 'publish';

function mergeEvents(prev: WsEvent[], next: WsEvent[]): WsEvent[] {
  if (next.length === 0) return prev;
  const seen = new Set(prev.map((e) => e.id));
  return [...prev, ...next.filter((e) => !seen.has(e.id))];
}

export const AgentWorkspace: React.FC<Props> = ({
  request,
  onRequestHandled,
  onRefreshAll,
  onOpenSettings,
  onPreviewPost,
  isVisible = true,
  onRunningCountChange,
}) => {
  const [list, setList] = useState<WsListItem[]>([]);
  const [caps, setCaps] = useState<WsCapabilities | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [project, setProject] = useState<Workspace | null>(null);
  const [flow, setFlow] = useState<WsFlowStep[]>([]);
  const [flowOpen, setFlowOpen] = useState(false);
  const [events, setEvents] = useState<WsEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [input, setInput] = useState('');
  const [opts, setOpts] = useState<{ cover: boolean; video: boolean; publish: boolean; channels: boolean }>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('komkid_autopilot_opts') || '{}');
      return { cover: raw.cover !== false, video: raw.video === true, publish: raw.publish !== false, channels: raw.channels === true };
    } catch {
      return { cover: true, video: false, publish: true, channels: false };
    }
  });
  const setOpt = (k: 'cover' | 'video' | 'publish' | 'channels', v: boolean) =>
    setOpts((o) => {
      const next = { ...o, [k]: v };
      try {
        localStorage.setItem('komkid_autopilot_opts', JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [attachingFile, setAttachingFile] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState('');
  const [mobileView, setMobileView] = useState<'chat' | 'content'>('chat');
  const [tab, setTab] = useState<PanelTab>('content');
  const [previewMode, setPreviewMode] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishChannels, setPublishChannels] = useState<string[]>([]);
  const [forcePublish, setForcePublish] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [uploading, setUploading] = useState<'cover' | 'video' | 'audio' | null>(null);

  // local editable copy of the draft (so typing is never overwritten by polling)
  const [form, setForm] = useState({
    title: '',
    subtitle: '',
    excerpt: '',
    content: '',
    slug: '',
    category: 'education' as CategoryId,
    contentType: 'article' as 'news' | 'article' | 'video' | 'course',
    tags: '',
  });
  const dirtyRef = useRef(false);
  const lastEventId = useRef(0);
  const activeIdRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const prevRunningIdsRef = useRef<Set<number>>(new Set());
  const draftInputsRef = useRef<Record<string, string>>({});
  const inputRef = useRef(input);
  inputRef.current = input;
  const requestRef = useRef(request);
  requestRef.current = request;
  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const chatFileRef = useRef<HTMLInputElement>(null);
  const chatImageRef = useRef<HTMLInputElement>(null);
  const uploadKind = useRef<'cover' | 'video' | 'audio'>('cover');

  const persistActiveId = useCallback((id: number | null) => {
    activeIdRef.current = id;
    try {
      if (id !== null) localStorage.setItem('komkid_active_workspace_id', String(id));
      else localStorage.removeItem('komkid_active_workspace_id');
    } catch {
      /* storage unavailable */
    }
  }, []);

  const applySnapshot = useCallback((snap: WsSnapshot, replaceEvents = false) => {
    setProject(snap.project);
    if (snap.flow) setFlow(snap.flow);
    setRunning(snap.running);
    setEvents((prev) => (replaceEvents ? snap.events : mergeEvents(prev, snap.events)));
    const max = snap.events.reduce((m, e) => Math.max(m, e.id), replaceEvents ? 0 : lastEventId.current);
    lastEventId.current = max;
    if (!dirtyRef.current) {
      const d = snap.project.draft;
      setForm({
        title: d.title,
        subtitle: d.subtitle,
        excerpt: d.excerpt,
        content: d.content,
        slug: d.slug,
        category: d.category,
        contentType: d.contentType,
        tags: d.tags.join(', '),
      });
    }
  }, []);

  const openWorkspace = useCallback(
    async (id: number) => {
      draftInputsRef.current[String(activeIdRef.current ?? 'new')] = inputRef.current;
      setError('');
      dirtyRef.current = false;
      lastEventId.current = 0;
      persistActiveId(id);
      setActiveId(id);
      setRunning(false);
      setInput(draftInputsRef.current[String(id)] || '');
      try {
        const snap = await api.getWorkspace(id, 0);
        if (activeIdRef.current !== id) return;
        applySnapshot(snap, true);
        setSaveState('saved');
      } catch (e) {
        if (activeIdRef.current === id) setError((e as Error).message);
      }
    },
    [applySnapshot, persistActiveId]
  );

  const loadList = useCallback(async (silent = false) => {
    try {
      const res = await api.listWorkspaces();
      setList(res.workspaces);
      setCaps(res.capabilities);
      if (silent) setError('');

      const nowRunning = new Set(res.workspaces.filter((w) => w.running).map((w) => w.id));
      let anyFinished = false;
      for (const prevId of prevRunningIdsRef.current) {
        if (!nowRunning.has(prevId)) anyFinished = true;
      }
      prevRunningIdsRef.current = nowRunning;

      if (anyFinished) {
        void onRefreshAll();
        const cur = activeIdRef.current;
        if (cur !== null && !nowRunning.has(cur)) {
          api
            .getWorkspace(cur, lastEventId.current)
            .then((snap) => {
              if (activeIdRef.current === cur) applySnapshot(snap);
            })
            .catch(() => {});
        }
      }

      // Auto-restore the last active chat (or any currently running chat) on first mount
      if (!initializedRef.current) {
        initializedRef.current = true;
        if (activeIdRef.current === null && !requestRef.current) {
          let savedId: number | null = null;
          try {
            const raw = localStorage.getItem('komkid_active_workspace_id');
            if (raw && /^\d+$/.test(raw)) savedId = Number(raw);
          } catch {
            /* ignore */
          }
          const target =
            (savedId !== null && res.workspaces.find((w) => w.id === savedId)) ||
            res.workspaces.find((w) => w.running);
          if (target) {
            void openWorkspace(target.id);
          }
        }
      }
    } catch (e) {
      if (!silent) setError((e as Error).message);
    }
  }, [applySnapshot, onRefreshAll, openWorkspace]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  // Report total concurrently running chats to AdminLayout (sidebar + header badge)
  const runningWorkspaces = useMemo(() => {
    const map = new Map<number, WsListItem>();
    for (const w of list) {
      if (w.running) map.set(w.id, w);
    }
    if (running && activeId !== null && !map.has(activeId)) {
      const existing = list.find((w) => w.id === activeId);
      if (existing) map.set(activeId, { ...existing, running: true });
    }
    return Array.from(map.values());
  }, [list, running, activeId]);

  const totalRunningCount = useMemo(() => {
    const ids = new Set(list.filter((w) => w.running).map((w) => w.id));
    if (running && activeId !== null) ids.add(activeId);
    return ids.size;
  }, [list, running, activeId]);

  useEffect(() => {
    onRunningCountChange?.(totalRunningCount);
  }, [totalRunningCount, onRunningCountChange]);

  // open from other screens (edit a post with the CEO, continue a campaign)
  useEffect(() => {
    if (!request) return;
    (async () => {
      try {
        const snap = await api.createWorkspace(
          request.kind === 'post' ? { fromPostId: request.id } : { fromWorkflowId: request.id }
        );
        await loadList();
        await openWorkspace(snap.project.id);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        onRequestHandled();
      }
    })();
  }, [request]);

  // Background poller for ALL concurrently running chats (keeps running even on other tabs)
  useEffect(() => {
    if (totalRunningCount === 0) return;
    const t = setInterval(() => {
      void loadList(true);
    }, 2500);
    return () => clearInterval(t);
  }, [totalRunningCount, loadList]);

  // while the currently viewed chat is running, follow its live step-by-step events
  useEffect(() => {
    if (!running || activeId === null) return;
    const polledId = activeId;
    const t = setInterval(async () => {
      try {
        const snap = await api.getWorkspace(polledId, lastEventId.current);
        if (activeIdRef.current !== polledId) return;
        applySnapshot(snap);
        if (!snap.running) {
          void loadList();
          void onRefreshAll();
        }
      } catch {
        /* transient network error: keep polling */
      }
    }, 1200);
    return () => clearInterval(t);
  }, [running, activeId, applySnapshot, loadList, onRefreshAll]);

  useEffect(() => {
    if (isVisible) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [events.length, running, isVisible]);

  // auto-save manual edits
  useEffect(() => {
    if (!dirtyRef.current || activeId === null || running) return;
    setSaveState('dirty');
    const t = setTimeout(async () => {
      setSaveState('saving');
      try {
        const snap = await api.updateWorkspace(activeId, {
          draft: {
            title: form.title,
            subtitle: form.subtitle,
            excerpt: form.excerpt,
            content: form.content,
            slug: form.slug,
            category: form.category,
            contentType: form.contentType,
            tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean),
          },
        });
        dirtyRef.current = false;
        setProject(snap.project);
        setSaveState('saved');
        setError('');
      } catch (e) {
        setSaveState('error');
        setError((e as Error).message);
      }
    }, 900);
    return () => clearTimeout(t);
  }, [form, activeId, running]);

  const edit = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    dirtyRef.current = true;
    setForm((f) => ({ ...f, [key]: value }));
  };

  const ensureWorkspace = async (brief: string): Promise<number> => {
    if (activeId !== null) return activeId;
    const snap = await api.createWorkspace({ brief });
    persistActiveId(snap.project.id);
    setActiveId(snap.project.id);
    applySnapshot(snap, true);
    void loadList();
    return snap.project.id;
  };

  const handleAttachFiles = async (fileList: FileList | File[] | null | undefined) => {
    const files = Array.from(fileList || []).slice(0, Math.max(0, 6 - attachments.length));
    if (files.length === 0) return;
    setAttachingFile(true);
    setError('');
    try {
      const uploaded: ChatAttachment[] = [];
      for (const f of files) {
        const info = await api.uploadChatAttachment(f);
        uploaded.push(info);
      }
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 6));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAttachingFile(false);
      if (chatFileRef.current) chatFileRef.current.value = '';
      if (chatImageRef.current) chatImageRef.current.value = '';
    }
  };

  const send = async (text: string) => {
    const rawText = text.trim();
    const pendingAttachments = attachments;
    const message =
      rawText ||
      (pendingAttachments.length > 0
        ? `ใช้ข้อมูลจากไฟล์ที่แนบ (${pendingAttachments.map((a) => a.name).join(', ')}) เพื่อทำงานต่อ`
        : '');
    if (!message || sending || running || attachingFile) return;
    setSending(true);
    setError('');
    try {
      if (dirtyRef.current && activeId !== null) {
        // make sure the team works on exactly what the human sees
        await api.updateWorkspace(activeId, {
          draft: { ...form, tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean) },
        });
        dirtyRef.current = false;
      }
      const id = await ensureWorkspace(message);
      draftInputsRef.current[String(id)] = '';
      draftInputsRef.current['new'] = '';
      setInput('');
      setAttachments([]);
      // First instruction of a piece of work: the CEO runs the whole workflow by itself.
      // Follow-ups ("make it shorter", "publish it") are handled conversationally.
      const startsWork = !project?.draft.content && !form.content.trim();
      const snap = startsWork
        ? await api.autopilotWorkspace(id, {
            brief: message,
            attachments: pendingAttachments.length ? pendingAttachments : undefined,
            cover: opts.cover,
            video: opts.video && Boolean(caps?.video),
            publish: opts.publish,
            requireApproval: !opts.publish,
            channels: opts.channels && opts.publish ? 'all' : undefined,
          })
        : await api.sendWorkspaceMessage(
            id,
            message,
            undefined,
            pendingAttachments.length ? pendingAttachments : undefined
          );
      if (activeIdRef.current === id) {
        applySnapshot(snap);
      }
      void loadList();
      if (!snap.running) {
        void onRefreshAll();
      }
      setMobileView('chat');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const startNew = async () => {
    draftInputsRef.current[String(activeIdRef.current ?? 'new')] = input;
    persistActiveId(null);
    setActiveId(null);
    setProject(null);
    setFlow([]);
    setEvents([]);
    setRunning(false);
    dirtyRef.current = false;
    lastEventId.current = 0;
    setForm({
      title: '',
      subtitle: '',
      excerpt: '',
      content: '',
      slug: '',
      category: 'education',
      contentType: 'article',
      tags: '',
    });
    setInput(draftInputsRef.current['new'] || '');
    setError('');
  };

  const runPublish = async (status: 'draft' | 'published') => {
    if (activeId === null) return;
    setError('');
    try {
      if (dirtyRef.current) {
        await api.updateWorkspace(activeId, {
          draft: { ...form, tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean) },
        });
        dirtyRef.current = false;
      }
      const snap = await api.publishWorkspace(activeId, {
        status,
        channels: status === 'published' ? publishChannels : [],
        force: forcePublish,
      });
      applySnapshot(snap);
      if (!snap.running) {
        void loadList();
        void onRefreshAll();
      }
      setPublishOpen(false);
      setForcePublish(false);
      setMobileView('chat');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const confirm = async (eventId: number) => {
    if (activeId === null) return;
    try {
      const out = await api.confirmWorkspaceAction(activeId, eventId);
      applySnapshot(out);
      onRefreshAll();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const approveArticle = async (revoke = false) => {
    if (activeId === null) return;
    setError('');
    try {
      if (dirtyRef.current) {
        await api.updateWorkspace(activeId, {
          draft: { ...form, tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean) },
        });
        dirtyRef.current = false;
      }
      const snap = await api.approveWorkspaceArticle(activeId, revoke);
      applySnapshot(snap);
      void loadList();
      if (!revoke) {
        setMobileView('chat');
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const removeWorkspace = async () => {
    if (activeId === null) return;
    try {
      await api.deleteWorkspace(activeId);
      setDeleteOpen(false);
      await startNew();
      loadList();
    } catch (e) {
      setError((e as Error).message);
      setDeleteOpen(false);
    }
  };

  const setMedia = async (kind: 'cover' | 'video' | 'audio', url: string | null) => {
    if (activeId === null) return;
    try {
      const snap = await api.updateWorkspace(activeId, { media: { [kind]: url } });
      setProject(snap.project);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file || activeId === null) return;
    const kind = uploadKind.current;
    setUploading(kind);
    try {
      const url = kind === 'video' ? await api.uploadVideo(file) : await api.uploadFile(file);
      await setMedia(kind, url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const pickFile = (kind: 'cover' | 'video' | 'audio') => {
    uploadKind.current = kind;
    if (fileRef.current) {
      fileRef.current.accept = kind === 'cover' ? 'image/*' : kind === 'video' ? 'video/*' : 'audio/*';
      fileRef.current.click();
    }
  };

  const lastAction = useMemo(() => {
    if (!running) return '';
    const a = [...events].reverse().find((e) => e.kind === 'action' && e.data?.tool);
    return a ? TOOL_LABEL[a.data.tool] || a.data.tool : 'กำลังวางแผน';
  }, [events, running]);

  const visibleEvents = events.filter((e) => e.kind !== 'action' || e.agent === 'ceo');
  const pendingConfirm = events.find((e) => e.kind === 'confirm' && !e.data?.done);
  const qa = project?.qa;
  const published = project?.status === 'published';
  const publicUrl = project?.postId && project.draft.slug ? `/articles/${encodeURIComponent(project.draft.slug)}` : '';
  const hasDraft = Boolean(form.title.trim() && form.content.trim());

  // ---------------------------------------------------------------- render
  return (
    <div className="flex h-[calc(100dvh-10.5rem)] lg:h-[calc(100vh-8.5rem)] min-h-[26rem] flex-col gap-3">
      <input ref={fileRef} type="file" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
      <input
        ref={chatFileRef}
        type="file"
        multiple
        accept=".pdf,.docx,.txt,.md,.csv,.json,image/*,video/*,audio/*"
        className="hidden"
        onChange={(e) => void handleAttachFiles(e.target.files)}
      />
      <input
        ref={chatImageRef}
        type="file"
        multiple
        accept="image/*"
        className="hidden"
        onChange={(e) => void handleAttachFiles(e.target.files)}
      />

      {caps && !caps.llm && (
        <Notice tone="error">
          ยังไม่ได้ตั้งค่า API Key ของ AI ค่ายใดเลย ทีมจึงยังทำงานไม่ได้{' '}
          <button onClick={onOpenSettings} className="underline cursor-pointer">
            ตั้งค่าคีย์
          </button>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}

      <div className="flex gap-1 lg:hidden">
        {(['chat', 'content'] as const).map((v) => (
          <Button key={v} size="sm" variant={mobileView === v ? 'primary' : 'secondary'} onClick={() => setMobileView(v)}>
            {v === 'chat' ? 'สั่งงาน CEO' : 'เนื้อหา'}
          </Button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(22rem,0.9fr)_minmax(0,1.3fr)]">
        {/* ------------------------------------------------ conversation */}
        <Card className={`${mobileView === 'chat' ? 'flex' : 'hidden'} min-h-0 flex-col lg:flex`}>
          <div className="border-b border-slate-200 px-4 py-3 space-y-2.5">
            <div className="flex items-center gap-2">
              <Select
                aria-label="เลือกงาน"
                value={activeId ?? ''}
                onChange={(e) => (e.target.value ? openWorkspace(Number(e.target.value)) : startNew())}
                className="flex-1"
              >
                <option value="">+ แชทใหม่ (สั่งงานขนานได้)</option>
                {list.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.running ? '[กำลังทำ] ' : ''}
                    {(w.title || w.brief || `งาน #${w.id}`).slice(0, 46)} ({STATUS_TEXT[w.status].text})
                  </option>
                ))}
              </Select>
              <Button size="sm" onClick={startNew} title="เปิดแชทใหม่เพื่อสั่งงานพร้อมกันหลายแชท">
                <Plus className="h-3.5 w-3.5" /> แชทใหม่
              </Button>
              {activeId !== null && (
                <Button size="sm" variant="ghost" onClick={() => setDeleteOpen(true)} aria-label="ลบงานนี้" title="ลบงานนี้">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>

            {/* Parallel Multi-Chat Switcher Bar */}
            {(runningWorkspaces.length > 0 || list.length > 0) && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {runningWorkspaces.length > 0 && (
                  <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200">
                    รันอยู่ {runningWorkspaces.length} แชท
                  </span>
                )}
                {Array.from(
                  new Map([
                    ...runningWorkspaces.map((w) => [w.id, w] as const),
                    ...list.slice(0, 5).map((w) => [w.id, w] as const),
                  ]).values()
                ).map((w) => {
                  const isCurrent = activeId === w.id;
                  const isBusy = Boolean(w.running || (isCurrent && running));
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => openWorkspace(w.id)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition cursor-pointer max-w-[11rem] ${
                        isCurrent
                          ? 'border-brand-600 bg-brand-50 text-brand-900'
                          : isBusy
                          ? 'border-emerald-300 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-50'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                      }`}
                      title={w.title || w.brief || `งาน #${w.id}`}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-600" />
                      ) : (
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            w.status === 'published' ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                      )}
                      <span className="truncate">{(w.title || w.brief || `งาน #${w.id}`).slice(0, 22)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {events.length === 0 && (
              <div className="py-6">
                <h2 className="text-lg font-semibold text-slate-900">สั่งงานทีม AI</h2>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">
                  CEO จะวางแผน ค้นคว้า เขียน ทำภาพ ตรวจคุณภาพ และเผยแพร่ให้ โดยทุกอย่างอยู่ในงานเดียวกัน
                  ภาพและวิดีโอที่ทำไว้จะถูกแนบไปกับบทความตอนเผยแพร่โดยอัตโนมัติ
                </p>
                {caps && (
                  <p className="mt-3 text-xs text-slate-500">
                    พร้อมใช้งาน: เขียนบทความ
                    {caps.webSearch ? ', ค้นเว็บ' : ''}
                    {caps.image ? ', สร้างภาพ' : ''}
                    {caps.audio ? ', สร้างเสียง' : ''}
                    {caps.heygen
                      ? ', วิดีโอ Avatar (HeyGen)'
                      : caps.video
                      ? ', สร้างวิดีโอ'
                      : ''}
                    {caps.channels.length ? `, โพสต์ ${caps.channels.length} ช่องทาง` : ''}
                    {!caps.video && ' (ยังไม่พร้อม: วิดีโอ)'}
                  </p>
                )}
                <div className="mt-4 space-y-2">
                  {STARTERS.map((s) => (
                    <button
                      key={s}
                      onClick={() => send(s)}
                      className="block w-full rounded-md border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:border-slate-400 cursor-pointer"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {visibleEvents.map((e) => {
              if (e.role === 'user') {
                const msgAtts: ChatAttachment[] = Array.isArray(e.data?.attachments) ? e.data.attachments : [];
                return (
                  <div key={e.id} className="flex justify-end">
                    <div className="max-w-[88%] space-y-2 rounded-lg bg-brand-700 px-3.5 py-2.5 text-sm text-white">
                      {msgAtts.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msgAtts.map((a, idx) =>
                            a.kind === 'image' ? (
                              <a
                                key={`${a.url}-${idx}`}
                                href={a.url}
                                target="_blank"
                                rel="noreferrer"
                                className="block overflow-hidden rounded border border-white/25 bg-black/20"
                                title={a.name}
                              >
                                <img src={a.url} alt={a.name} className="h-20 w-28 object-cover" />
                              </a>
                            ) : (
                              <a
                                key={`${a.url}-${idx}`}
                                href={a.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 rounded bg-white/15 px-2.5 py-1 text-xs text-white hover:bg-white/25"
                              >
                                {a.kind === 'video' ? <Film className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
                                <span className="max-w-[11rem] truncate">{a.name}</span>
                              </a>
                            )
                          )}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{e.content}</div>
                    </div>
                  </div>
                );
              }
              if (e.kind === 'confirm') {
                return (
                  <div key={e.id} className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-slate-800">
                    <div className="font-medium">ต้องการยืนยันจากคุณ</div>
                    <div className="mt-1">{e.content}</div>
                    {!e.data?.done && (
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="danger" onClick={() => confirm(e.id)}>
                          ยืนยัน
                        </Button>
                      </div>
                    )}
                    {e.data?.done && <div className="mt-1 text-xs text-slate-500">ดำเนินการแล้ว</div>}
                  </div>
                );
              }
              if (e.role === 'ceo' && e.kind === 'message') {
                return (
                  <div key={e.id} className="text-sm leading-relaxed text-slate-800">
                    <div className="mb-0.5 text-xs font-medium text-slate-500">CEO</div>
                    <div className="whitespace-pre-wrap">{e.content}</div>
                  </div>
                );
              }
              if (e.role === 'ceo' && e.kind === 'action') {
                return (
                  <div key={e.id} className="text-xs italic text-slate-500">
                    {e.content}
                  </div>
                );
              }
              return (
                <div
                  key={e.id}
                  className={`border-l-2 pl-3 text-xs leading-relaxed ${
                    e.kind === 'error' ? 'border-rose-400 text-rose-800' : 'border-slate-300 text-slate-600'
                  }`}
                >
                  <span className="font-medium">{AGENT_LABEL[e.agent] || e.agent || 'ระบบ'}</span>
                  {e.kind === 'error' ? ' ไม่สำเร็จ: ' : ': '}
                  {e.content}
                </div>
              );
            })}

            {running && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-sm text-emerald-900">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-emerald-600" />
                  <span>ทีมกำลังทำงาน: {lastAction}</span>
                </div>
                <button
                  type="button"
                  onClick={startNew}
                  className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-0.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                >
                  <Plus className="h-3 w-3" /> เปิดแชทใหม่รันพร้อมกัน
                </button>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            className={`border-t p-3 transition-colors ${dragActive ? 'border-brand-500 bg-brand-50/60' : 'border-slate-200'}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              if (e.dataTransfer.files?.length) {
                void handleAttachFiles(e.dataTransfer.files);
              }
            }}
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            {!running &&
              hasDraft &&
              project &&
              flow.find((f) => f.id === 'approve_article')?.status !== 'done' && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-900">
                  <span>บทความพร้อมตรวจสอบ — กดอนุมัติเพื่อให้ CEO ผลิตวิดีโอและทำขั้นถัดไปทันที</span>
                  <Button size="sm" variant="primary" onClick={() => approveArticle(false)}>
                    อนุมัติบทความ & ให้ CEO ทำต่อทันที
                  </Button>
                </div>
              )}
            {(attachments.length > 0 || attachingFile) && (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                {attachments.map((a, idx) => (
                  <div
                    key={`${a.url}-${idx}`}
                    className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 max-w-[15rem]"
                    title={a.note || a.name}
                  >
                    {a.kind === 'image' ? (
                      <img src={a.url} alt={a.name} className="h-7 w-7 rounded object-cover shrink-0" />
                    ) : a.kind === 'video' ? (
                      <Film className="h-4 w-4 text-brand-700 shrink-0" />
                    ) : (
                      <FileText className="h-4 w-4 text-brand-700 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-800">{a.name}</div>
                      {a.note && <div className="truncate text-[10px] text-emerald-700">{a.note}</div>}
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 cursor-pointer shrink-0"
                      aria-label="ลบไฟล์แนบ"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {attachingFile && (
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-brand-200 bg-brand-50 px-2.5 py-1.5 text-xs text-brand-800">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>กำลังอัปโหลดและให้ AI อ่านไฟล์...</span>
                  </div>
                )}
              </div>
            )}
            <div className="flex items-end gap-1.5">
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={running || attachingFile}
                  onClick={() => chatFileRef.current?.click()}
                  title="แนบไฟล์เอกสาร (PDF, Word .docx, TXT, CSV, วิดีโอ)"
                  aria-label="แนบไฟล์เอกสาร"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={running || attachingFile}
                  onClick={() => chatImageRef.current?.click()}
                  title="แนบรูปภาพ (ให้ AI อ่านข้อมูลในภาพ หรือใช้เป็นรูปปก/ภาพประกอบ)"
                  aria-label="แนบรูปภาพ"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>
              </div>
              <Textarea
                value={input}
                rows={2}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData?.files || []);
                  if (files.length > 0) {
                    e.preventDefault();
                    void handleAttachFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                placeholder={
                  project?.draft.content
                    ? 'พิมพ์สั่งต่อ หรือกดแนบไฟล์เอกสาร/รูปภาพ (ลากวาง หรือ Cmd+V วางรูปได้)...'
                    : 'พิมพ์โจทย์ หรือแนบเอกสาร/รูปภาพต้นฉบับให้ทีม AI ทำข่าว...'
                }
                disabled={running}
                className="resize-none"
              />
              <Button
                type="submit"
                variant="primary"
                disabled={(!input.trim() && attachments.length === 0) || sending || running || attachingFile}
                aria-label="ส่ง"
              >
                <SendHorizontal className="h-4 w-4" />
              </Button>
            </div>
            {!project?.draft.content && (
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" className="accent-brand-600" checked={opts.cover && Boolean(caps?.image)} disabled={!caps?.image} onChange={(e) => setOpt('cover', e.target.checked)} />
                  ทำรูปปก
                </label>
                <label className="inline-flex items-center gap-1.5" title={caps?.video ? '' : 'ใช้ไม่ได้ในระบบนี้ (ต้องมีคีย์ Gemini และใช้บน VPS)'}>
                  <input type="checkbox" className="accent-brand-600" checked={opts.video && Boolean(caps?.video)} disabled={!caps?.video} onChange={(e) => setOpt('video', e.target.checked)} />
                  ทำวิดีโอ เสียง คำบรรยาย
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" className="accent-brand-600" checked={opts.publish} onChange={(e) => setOpt('publish', e.target.checked)} />
                  เผยแพร่ให้เองเมื่อผ่านการตรวจ
                </label>
                {caps && caps.channels.length > 0 && (
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" className="accent-brand-600" checked={opts.channels && opts.publish} disabled={!opts.publish} onChange={(e) => setOpt('channels', e.target.checked)} />
                    โพสต์ลง {caps.channels.map((c) => c.name).join(', ')}
                  </label>
                )}
              </div>
            )}
            <p className="mt-1.5 text-xs text-slate-400">
              {project?.draft.content ? 'Enter เพื่อส่ง, Shift+Enter ขึ้นบรรทัดใหม่' : 'พิมพ์โจทย์ประโยคเดียว ทีมจะทำทุกขั้นให้เองจนเสร็จ (Enter เพื่อส่ง)'}
            </p>
          </form>
        </Card>

        {/* ------------------------------------------------ content panel */}
        <Card className={`${mobileView === 'content' ? 'flex' : 'hidden'} min-h-0 flex-col lg:flex`}>
          {!project ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">
              พิมพ์โจทย์ทางซ้าย แล้วดูทีม AI ทำงานตามลำดับที่นี่ ไม่ต้องกรอกอะไรเอง
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-900">
                    {form.title || project.brief.slice(0, 60) || `งาน #${project.id}`}
                  </div>
                  <div className="mt-0.5 flex items-center gap-3">
                    <StatusText tone={STATUS_TEXT[project.status].tone}>{STATUS_TEXT[project.status].text}</StatusText>
                    <span className="text-xs text-slate-400">
                      {saveState === 'saving' ? 'กำลังบันทึก' : saveState === 'dirty' ? 'มีการแก้ไข' : saveState === 'error' ? 'บันทึกไม่สำเร็จ' : 'บันทึกแล้ว'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {publicUrl && (
                    <Button size="sm" variant="ghost" onClick={() => project.postId && onPreviewPost(project.postId)}>
                      <ExternalLink className="h-3.5 w-3.5" /> ดูหน้าบทความ
                    </Button>
                  )}
                  <Button size="sm" disabled={!hasDraft || running} onClick={() => runPublish('draft')}>
                    บันทึกฉบับร่าง
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!hasDraft || running}
                    onClick={() => {
                      setPublishChannels([]);
                      setForcePublish(false);
                      setPublishOpen(true);
                    }}
                  >
                    {published ? 'เผยแพร่การแก้ไข' : 'เผยแพร่'}
                  </Button>
                </div>
              </div>

              {flow.length > 0 && (
                <div className="border-b border-slate-200 px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => setFlowOpen((v) => !v)}
                    className="flex w-full items-center justify-between text-left text-xs text-slate-600 cursor-pointer"
                  >
                    <span>
                      ขั้นตอนงาน {flow.filter((f) => f.status === 'done').length}/{flow.length}
                      {(() => {
                        const cur = flow.find((f) => f.status === 'current');
                        return cur ? ` — ขั้นถัดไป: ${cur.label}` : ' — ครบทุกขั้น';
                      })()}
                    </span>
                    <span className="text-slate-400">{flowOpen ? 'ซ่อน' : 'ดูทั้งหมด'}</span>
                  </button>
                  {flowOpen && (
                    <ol className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                      {flow.map((f) => (
                        <li key={f.id} className="flex items-baseline gap-2 text-xs">
                          <span
                            className={`w-4 shrink-0 text-right tabular-nums ${f.status === 'done' ? 'text-emerald-700' : f.status === 'current' ? 'font-semibold text-slate-900' : 'text-slate-400'}`}
                          >
                            {f.n}
                          </span>
                          <span className={f.status === 'done' ? 'text-slate-700' : f.status === 'current' ? 'font-semibold text-slate-900' : 'text-slate-400'}>
                            {f.label}
                            {f.status === 'done' && f.detail ? ` · ${f.detail}` : ''}
                            {f.status === 'optional' ? ' (ถ้าต้องการ)' : ''}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              <div className="px-4 pt-3">
                <Tabs
                  value={tab}
                  onChange={(t) => setTab(t as PanelTab)}
                  tabs={[
                    { id: 'content', label: 'เนื้อหา' },
                    { id: 'media', label: 'สื่อ' },
                    { id: 'review', label: 'ตรวจสอบ' },
                    { id: 'publish', label: 'เผยแพร่' },
                  ]}
                />
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                {tab === 'content' && !hasDraft && !form.title && (
                  <div className="space-y-3">
                    <p className="text-sm text-slate-600">
                      {running ? 'ทีมกำลังทำงานให้ ความคืบหน้าแต่ละขั้นแสดงด้านล่าง เนื้อหาจะปรากฏที่นี่เมื่อเขียนเสร็จ' : 'ยังไม่มีเนื้อหา พิมพ์โจทย์ในช่องด้านซ้าย ทีมจะทำให้เองทุกขั้น'}
                    </p>
                    <ol className="space-y-1.5">
                      {flow.map((f) => (
                        <li key={f.id} className="flex items-center gap-3 rounded-md border border-slate-200 px-3 py-2 text-sm">
                          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${f.status === 'done' ? 'bg-brand-700 text-white' : f.status === 'current' && running ? 'bg-accent-400 text-brand-900' : 'bg-slate-100 text-slate-500'}`}>
                            {f.status === 'done' ? '✓' : f.n}
                          </span>
                          <span className={f.status === 'done' ? 'text-slate-800' : f.status === 'current' && running ? 'font-medium text-slate-900' : 'text-slate-500'}>{f.label}</span>
                          {f.status === 'current' && running && <Loader2 className="ml-auto h-4 w-4 animate-spin text-brand-600" />}
                          {f.status === 'done' && f.detail && <span className="ml-auto text-xs text-slate-500">{f.detail}</span>}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {tab === 'content' && (hasDraft || form.title) && (
                  <div className="space-y-4">
                    <Field label="ชื่อเรื่อง">
                      <Input value={form.title} maxLength={200} onChange={(e) => edit('title', e.target.value)} disabled={running} />
                    </Field>
                    <Field label="คำโปรย">
                      <Input value={form.subtitle} maxLength={300} onChange={(e) => edit('subtitle', e.target.value)} disabled={running} />
                    </Field>
                    <Field label="สรุปสั้น (ใช้แสดงในรายการและตอนแชร์)">
                      <Textarea rows={2} value={form.excerpt} maxLength={300} onChange={(e) => edit('excerpt', e.target.value)} disabled={running} />
                    </Field>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-700">เนื้อหา (Markdown)</span>
                        <div className="flex gap-1">
                          <Button size="sm" variant={previewMode ? 'secondary' : 'primary'} onClick={() => setPreviewMode(false)}>
                            แก้ไข
                          </Button>
                          <Button size="sm" variant={previewMode ? 'primary' : 'secondary'} onClick={() => setPreviewMode(true)}>
                            ตัวอย่าง
                          </Button>
                        </div>
                      </div>
                      {previewMode ? (
                        <div className="max-h-[32rem] overflow-y-auto rounded-md border border-slate-200 p-5">
                          {project.media.cover && <img src={project.media.cover.url} alt="" className="mb-5 w-full rounded-md border border-slate-200" />}
                          <h1 className="text-2xl font-semibold text-slate-900">{form.title}</h1>
                          {form.subtitle && <p className="mt-1 text-slate-600">{form.subtitle}</p>}
                          <div className="mt-4">{renderRichMarkdown(form.content)}</div>
                        </div>
                      ) : (
                        <Textarea
                          rows={18}
                          value={form.content}
                          maxLength={60000}
                          onChange={(e) => edit('content', e.target.value)}
                          disabled={running}
                          className="font-mono text-[13px] leading-relaxed"
                        />
                      )}
                      <div className="mt-1 text-xs text-slate-400">{form.content.replace(/\s+/g, '').length.toLocaleString()} ตัวอักษร</div>
                    </div>
                  </div>
                )}

                {tab === 'media' && (
                  <div className="space-y-5">
                    <p className="text-sm text-slate-600">
                      สื่อที่แนบตรงนี้คือสิ่งที่จะถูกเผยแพร่พร้อมบทความ ทั้งที่ทีม AI สร้างและที่คุณอัปโหลดเอง
                    </p>
                    {(['cover', 'video', 'audio'] as const).map((kind) => {
                      const item = project.media[kind];
                      const label = kind === 'cover' ? 'รูปปก' : kind === 'video' ? 'วิดีโอ' : 'เสียงบรรยาย';
                      const askAi =
                        kind === 'cover'
                          ? { text: 'สร้างรูปปกด้วย AI', msg: 'สร้างรูปปกให้บทความนี้', ok: caps?.image }
                          : kind === 'video'
                          ? { text: 'สร้างวิดีโอด้วย AI', msg: 'สร้างวิดีโอสั้นประกอบบทความนี้', ok: caps?.video }
                          : { text: 'สร้างเสียงบรรยายด้วย AI', msg: 'สร้างเสียงบรรยายของบทความนี้', ok: caps?.audio };
                      return (
                        <div key={kind} className="rounded-md border border-slate-200 p-3">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-medium text-slate-900">{label}</span>
                            <div className="flex flex-wrap gap-1.5">
                              <Button size="sm" onClick={() => pickFile(kind)} disabled={running || uploading !== null}>
                                <Upload className="h-3.5 w-3.5" /> {uploading === kind ? 'กำลังอัปโหลด' : 'อัปโหลด'}
                              </Button>
                              <Button
                                size="sm"
                                disabled={!askAi.ok || running || !hasDraft}
                                title={askAi.ok ? '' : 'ยังใช้ไม่ได้ในระบบนี้ (ขาดคีย์หรือโฮสต์ไม่รองรับ)'}
                                onClick={() => send(askAi.msg)}
                              >
                                {askAi.text}
                              </Button>
                              {item && (
                                <Button size="sm" variant="ghost" onClick={() => setMedia(kind, null)} disabled={running}>
                                  นำออก
                                </Button>
                              )}
                            </div>
                          </div>
                          {item ? (
                            kind === 'cover' ? (
                              <img src={item.url} alt="" className="max-h-56 rounded-md border border-slate-200" />
                            ) : kind === 'video' ? (
                              <video src={item.url} controls className="max-h-64 rounded-md bg-black" />
                            ) : (
                              <audio src={item.url} controls className="w-full" />
                            )
                          ) : (
                            <p className="text-xs text-slate-500">ยังไม่มี{label}</p>
                          )}
                        </div>
                      );
                    })}
                    {project.media.inline.length > 0 && (
                      <div className="rounded-md border border-slate-200 p-3">
                        <div className="mb-2 text-sm font-medium text-slate-900">ภาพประกอบในเนื้อหา ({project.media.inline.length})</div>
                        <div className="grid grid-cols-3 gap-2">
                          {project.media.inline.map((m) => (
                            <img key={m.url} src={m.url} alt={m.caption || ''} className="aspect-video w-full rounded border border-slate-200 object-cover" />
                          ))}
                        </div>
                      </div>
                    )}
                    <Button size="sm" disabled={!caps?.image || running || !hasDraft} onClick={() => send('สร้างภาพประกอบแทรกในเนื้อหา 1 ภาพ')}>
                      ให้ CEO แทรกภาพประกอบในเนื้อหา
                    </Button>
                  </div>
                )}

                {tab === 'review' && (
                  <div className="space-y-5">
                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">ผลตรวจคุณภาพ</h3>
                        <Button size="sm" disabled={!hasDraft || running} onClick={() => send('ตรวจคุณภาพบทความนี้ให้หน่อย')}>
                          ให้ CEO ตรวจใหม่
                        </Button>
                      </div>
                      {qa?.verdict ? (
                        <div className="space-y-3">
                          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-700">
                            <span>
                              ผล:{' '}
                              <strong>{qa.verdict === 'pass' ? 'ผ่าน' : qa.verdict === 'revise' ? 'ควรแก้ไข' : 'ไม่ควรเผยแพร่'}</strong>
                            </span>
                            {qa.scores && (
                              <>
                                <span>รวม {qa.scores.overall}/100</span>
                                <span>ข้อเท็จจริง {qa.scores.facts}</span>
                                <span>ภาษา {qa.scores.language}</span>
                                <span>แบรนด์ {qa.scores.brand}</span>
                                <span>ความเสี่ยง {qa.scores.risk}</span>
                              </>
                            )}
                          </div>
                          {qa.summary && <p className="text-sm text-slate-600">{qa.summary}</p>}
                          {qa.issues && qa.issues.length > 0 && (
                            <ul className="space-y-1.5">
                              {qa.issues.map((i, idx) => (
                                <li key={idx} className="text-sm text-slate-700">
                                  <span className="mr-2 text-xs font-medium text-slate-500">
                                    {i.severity === 'high' ? 'สำคัญ' : i.severity === 'medium' ? 'ปานกลาง' : 'เล็กน้อย'}
                                  </span>
                                  {i.text}
                                </li>
                              ))}
                            </ul>
                          )}
                          {qa.issues && qa.issues.length > 0 && (
                            <Button size="sm" disabled={running} onClick={() => send('แก้ไขประเด็นที่ QA พบทั้งหมด')}>
                              ให้ CEO แก้ตามผลตรวจ
                            </Button>
                          )}
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500">
                          ยังไม่ได้ตรวจ (หรือเนื้อหาถูกแก้ไขหลังตรวจครั้งล่าสุด) ระบบจะตรวจให้อัตโนมัติตอนเผยแพร่
                        </p>
                      )}
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">Fact-check รายข้ออ้าง</h3>
                        <Button size="sm" disabled={!hasDraft || running} onClick={() => send('ตรวจข้อเท็จจริงบทความนี้ให้หน่อย')}>
                          ให้ CEO ตรวจข้อเท็จจริง
                        </Button>
                      </div>
                      {project.factCheck.verdict ? (
                        <div className="space-y-2 text-sm text-slate-700">
                          <div className="flex flex-wrap gap-x-6 gap-y-1">
                            <span>
                              ผล: <strong>{project.factCheck.verdict === 'pass' ? 'ผ่าน' : project.factCheck.verdict === 'revise' ? 'ควรแก้ไข' : 'ไม่ควรเผยแพร่'}</strong>
                            </span>
                            {project.factCheck.neutrality && <span>ความเป็นกลาง {project.factCheck.neutrality.score}/100</span>}
                          </div>
                          {project.factCheck.summary && <p className="text-slate-600">{project.factCheck.summary}</p>}
                          <ul className="space-y-1.5">
                            {(project.factCheck.claims || []).map((c, i) => (
                              <li key={i} className="border-l-2 border-slate-200 pl-3">
                                <span
                                  className={`mr-2 text-xs font-medium ${c.verdict === 'supported' ? 'text-emerald-700' : c.verdict === 'unsupported' ? 'text-rose-700' : 'text-amber-700'}`}
                                >
                                  {c.verdict === 'supported' ? 'ยืนยันได้' : c.verdict === 'unsupported' ? 'ขัดแย้ง/ไม่มีหลักฐาน' : 'ตรวจสอบไม่ได้'}
                                </span>
                                {c.text}
                                {c.evidence && <div className="text-xs text-slate-500">หลักฐาน: {c.evidence}</div>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500">ยังไม่ได้ตรวจข้อเท็จจริง (หรือเนื้อหาถูกแก้หลังตรวจครั้งล่าสุด) ระบบจะตรวจให้อัตโนมัติตอนเผยแพร่</p>
                      )}
                    </div>

                    <div className="rounded-md border border-slate-200 p-4">
                      <h3 className="text-sm font-semibold text-slate-900">จุดอนุมัติบทความโดยเจ้าของช่อง</h3>
                      <p className="mt-1 text-sm text-slate-600">
                        การผลิตวิดีโอและเสียงมีค่าใช้จ่ายสูง ทีมจะเริ่มได้ต่อเมื่อคุณอนุมัติบทความฉบับนี้ หากแก้ไขเนื้อหาภายหลัง การอนุมัติจะหมดอายุและต้องอนุมัติใหม่
                      </p>
                      <div className="mt-3 flex items-center gap-3">
                        {project.approvals.article && flow.find((f) => f.id === 'approve_article')?.status === 'done' ? (
                          <>
                            <span className="text-sm text-emerald-700">อนุมัติแล้ว</span>
                            <Button size="sm" onClick={() => approveArticle(true)} disabled={running}>
                              ยกเลิกการอนุมัติ
                            </Button>
                          </>
                        ) : (
                          <Button size="sm" variant="primary" disabled={!hasDraft || running} onClick={() => approveArticle(false)}>
                            อนุมัติบทความ & ให้ CEO ทำต่อทันที
                          </Button>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">สคริปต์วิดีโอ</h3>
                        <div className="flex gap-1.5">
                          <Button size="sm" disabled={!hasDraft || running} onClick={() => send('ช่วยเขียนสคริปต์วิดีโอจากบทความนี้')}>
                            ให้ CEO เขียนสคริปต์
                          </Button>
                          <Button
                            size="sm"
                            disabled={!caps?.video || running || project.videoPlan.clips.length === 0 || flow.find((f) => f.id === 'approve_article')?.status !== 'done'}
                            title={caps?.video ? '' : 'ต้องมี Gemini API Key และใช้บนเซิร์ฟเวอร์ VPS'}
                            onClick={() => send('ผลิตคลิปวิดีโอพร้อมเสียงและคำบรรยายตามสคริปต์')}
                          >
                            ผลิตคลิป
                          </Button>
                        </div>
                      </div>
                      {project.videoPlan.clips.length > 0 ? (
                        <ol className="space-y-2 text-sm text-slate-700">
                          {project.videoPlan.clips.map((c, i) => (
                            <li key={i} className="rounded-md border border-slate-200 p-3">
                              <div className="font-medium text-slate-900">
                                คลิป {i + 1}: {c.title} <span className="font-normal text-slate-500">({c.durationSec} วินาที)</span>
                              </div>
                              <div className="mt-1">บทพูด: {c.narration}</div>
                              <div className="text-xs text-slate-500">คำบรรยายบนจอ: {c.subtitle}</div>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="text-sm text-slate-500">ยังไม่มีสคริปต์</p>
                      )}
                      {project.media.subtitles && (
                        <p className="mt-2 text-xs text-slate-500">
                          ไฟล์คำบรรยาย:{' '}
                          <a href={project.media.subtitles.url} target="_blank" rel="noopener noreferrer" className="underline">
                            ดาวน์โหลด .vtt
                          </a>
                        </p>
                      )}
                      {!caps?.video && (
                        <p className="mt-2 text-xs text-slate-500">
                          การผลิตวิดีโอยังใช้ไม่ได้ในระบบนี้: {caps?.serverless ? 'โฮสต์แบบ Serverless จำกัดเวลา' : 'ยังไม่ได้ตั้งค่าคีย์ Gemini'}
                        </p>
                      )}
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">ผลงานและบทเรียน (Analytics)</h3>
                        <Button size="sm" disabled={running || !project.postId} onClick={() => send('วิเคราะห์ผลงานของบทความนี้')}>
                          ให้ CEO วิเคราะห์ผล
                        </Button>
                      </div>
                      {project.learning.summary ? (
                        <div className="space-y-2 text-sm text-slate-700">
                          <p>{project.learning.summary}</p>
                          {(['whatWorked', 'toImprove', 'nextTopics'] as const).map((k) =>
                            project.learning[k] && project.learning[k]!.length > 0 ? (
                              <div key={k}>
                                <div className="text-xs font-medium text-slate-500">{k === 'whatWorked' ? 'ที่ได้ผล' : k === 'toImprove' ? 'ควรปรับปรุง' : 'หัวข้อที่ควรทำต่อ'}</div>
                                <ul className="list-disc pl-5">
                                  {project.learning[k]!.map((x, i) => (
                                    <li key={i}>{x}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null
                          )}
                          <p className="text-xs text-slate-500">บทเรียนนี้ถูกส่งกลับให้ CEO ใช้วางแผนงานถัดไปแล้ว</p>
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500">
                          {project.postId ? 'ยังไม่ได้วิเคราะห์ ใช้ข้อมูลจริงเท่านั้น (ยอดเข้าชม ความคิดเห็น ผลโพสต์ช่องทาง) ต้องรอให้มีผู้อ่านบ้าง' : 'วิเคราะห์ได้หลังเผยแพร่แล้ว'}
                        </p>
                      )}
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">ผลค้นคว้า</h3>
                        <Button size="sm" disabled={running || !(project.brief || form.title)} onClick={() => send(`ค้นคว้าข้อมูลเพิ่มเติมเกี่ยวกับ ${form.title || project.brief}`)}>
                          ให้ CEO ค้นคว้าเพิ่ม
                        </Button>
                      </div>
                      {project.research.summary ? (
                        <div className="space-y-2 text-sm text-slate-700">
                          <p>{project.research.summary}</p>
                          {project.research.facts && project.research.facts.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5">
                              {project.research.facts.map((f, i) => (
                                <li key={i}>{f}</li>
                              ))}
                            </ul>
                          )}
                          {project.research.subQueries && project.research.subQueries.length > 1 && (
                            <div className="text-xs text-slate-500">คำถามที่ค้นคว้า: {project.research.subQueries.join(' / ')}</div>
                          )}
                          {project.research.sources && project.research.sources.length > 0 && (
                            <div className="text-xs text-slate-500">
                              แหล่งอ้างอิง:{' '}
                              {project.research.sources.map((s) => (
                                <a key={s.uri} href={s.uri} target="_blank" rel="noopener noreferrer" className="mr-3 underline">
                                  {s.title || s.uri}
                                </a>
                              ))}
                            </div>
                          )}
                          {project.research.knowledgeUsed && project.research.knowledgeUsed.length > 0 && (
                            <div className="text-xs text-slate-500">ฐานความรู้ที่ใช้: {project.research.knowledgeUsed.join(', ')}</div>
                          )}
                        </div>
                      ) : (
                        <p className="text-sm text-slate-500">ยังไม่มีผลค้นคว้า</p>
                      )}
                    </div>
                  </div>
                )}

                {tab === 'publish' && (
                  <div className="space-y-4">
                    <Field label="ที่อยู่บทความ (slug)" hint={`ตัวอย่าง: /articles/${form.slug || 'ชื่อ-บทความ'}  ใช้ตัวอักษร ตัวเลข และ - เท่านั้น เว้นว่างให้ระบบตั้งให้`}>
                      <Input value={form.slug} maxLength={100} onChange={(e) => edit('slug', e.target.value.toLowerCase())} disabled={running} />
                    </Field>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field label="หมวดหมู่">
                        <Select value={form.category} onChange={(e) => edit('category', e.target.value as CategoryId)} disabled={running}>
                          {CATEGORIES.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.nameTh}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="ประเภทเนื้อหา">
                        <Select value={form.contentType} onChange={(e) => edit('contentType', e.target.value as any)} disabled={running}>
                          <option value="article">บทความ</option>
                          <option value="news">ข่าว</option>
                          <option value="video">วิดีโอ</option>
                          <option value="course">หลักสูตร</option>
                        </Select>
                      </Field>
                    </div>
                    <Field label="แท็ก (คั่นด้วยเครื่องหมายจุลภาค)">
                      <Input value={form.tags} onChange={(e) => edit('tags', e.target.value)} disabled={running} />
                    </Field>
                    {publicUrl && (
                      <p className="text-sm text-slate-700">
                        เผยแพร่ที่{' '}
                        <a href={publicUrl} target="_blank" rel="noopener noreferrer" className="underline">
                          {publicUrl}
                        </a>
                      </p>
                    )}
                    {project.channels.results && Object.keys(project.channels.results).length > 0 && (
                      <div>
                        <h3 className="mb-1 text-sm font-semibold text-slate-900">ผลโพสต์ลงช่องทาง</h3>
                        <ul className="space-y-1 text-sm text-slate-700">
                          {Object.entries(project.channels.results).map(([k, r]) => (
                            <li key={k}>
                              {k}: {r.status === 'published' ? 'สำเร็จ' : 'ไม่สำเร็จ'} — {r.note}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </Card>
      </div>

      <Modal
        open={publishOpen}
        title={published ? 'เผยแพร่การแก้ไข' : 'เผยแพร่บทความ'}
        onClose={() => setPublishOpen(false)}
        footer={
          <>
            <Button onClick={() => setPublishOpen(false)}>ยกเลิก</Button>
            <Button variant="primary" onClick={() => runPublish('published')}>
              ให้ CEO เผยแพร่
            </Button>
          </>
        }
      >
        <div className="space-y-4 text-sm text-slate-700">
          <p>CEO จะดำเนินการตามลำดับนี้ให้ครบในครั้งเดียว</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>ตรวจสื่อ: ถ้ายังไม่มีรูปปกจะสร้างให้ (เมื่อระบบรองรับ)</li>
            <li>Fact-check ทีละข้ออ้าง และตรวจคุณภาพ 4 ด้าน แก้ไขอัตโนมัติถ้าพบประเด็น</li>
            <li>เตรียม slug คำโปรย และแท็กถ้ายังไม่ครบ</li>
            <li>
              บันทึกขึ้นเว็บไซต์ พร้อมแนบ{[project?.media.cover && 'รูปปก', project?.media.video && 'วิดีโอ', project?.media.audio && 'เสียงบรรยาย'].filter(Boolean).join(' ') || 'สื่อทั้งหมดที่ทำไว้'}
            </li>
          </ol>
          {caps && caps.channels.length > 0 && (
            <div>
              <div className="mb-1 font-medium text-slate-900">โพสต์ลงช่องทางอื่นด้วย (ไม่บังคับ)</div>
              {caps.channels.map((c) => (
                <label key={c.key} className="flex items-center gap-2 py-0.5">
                  <input
                    type="checkbox"
                    className="accent-brand-600"
                    checked={publishChannels.includes(c.key)}
                    onChange={(e) =>
                      setPublishChannels((prev) => (e.target.checked ? [...prev, c.key] : prev.filter((x) => x !== c.key)))
                    }
                  />
                  {c.name}
                </label>
              ))}
            </div>
          )}
          {(qa?.verdict === 'block' || project?.factCheck.verdict === 'block') && (
            <label className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-rose-800">
              <input type="checkbox" className="mt-0.5 accent-brand-600" checked={forcePublish} onChange={(e) => setForcePublish(e.target.checked)} />
              <span>ผลตรวจ (QA หรือ Fact-check) ประเมินว่ามีความเสี่ยงสูง ฉันตรวจสอบแล้วและยืนยันให้เผยแพร่ต่อ</span>
            </label>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title="ลบงานนี้"
        message="ลบงานนี้ออกจากรายการพร้อมประวัติการสั่งงาน บทความที่เผยแพร่ไปแล้วจะไม่ถูกลบ"
        confirmLabel="ลบงาน"
        danger
        onConfirm={removeWorkspace}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
};
