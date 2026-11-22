import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, Eye, Send, Plus, Trash2, Copy, ChevronUp, ChevronDown, ChevronRight, ChevronLeft, Check,
  Circle, X, CircleDot, ListChecks, ToggleLeft, Type as TypeIcon, AlertTriangle,
  Users, Globe, Lock, UserCheck, ShieldAlert, Shuffle, CheckSquare, Square, Hash, FileText,
  Code as CodeIcon, Target, Layers, GripVertical, Bold, Italic, Underline, List, Image as ImageIcon,
  Save, Loader2, Settings as SettingsIcon, ListTree, ArrowLeftRight, ListOrdered, MousePointerClick,
  Upload, TextCursorInput, Tag, Library, Search, BookmarkPlus, Sparkles, Clock, Calculator, CalendarClock,
  MapPin, Crosshair, Navigation, BatteryCharging, Headphones, Link as LinkIcon,
} from "lucide-react";
import { api } from "@/lib/api";
import { csvCell } from "@shared/csvSafe";
import { useT } from "@/lib/i18n";
import { Skeleton } from "@/components/ui";
import { MathText } from "@/lib/richtext";
import { parseTableFile, IMPORT_ACCEPT } from "@/lib/importTable";
import { DEFAULT_GRADE_BANDS } from "@shared/grades";
import { tryEvalExpr } from "@shared/expr";
import { GeofenceMap } from "@/components/GeofenceMap";
import { MediaStimulus } from "@/components/MediaStimulus";
import type { Exam, GeofenceCenter, LockdownConfig, Question, QuestionType, RubricCriterion } from "@shared/types";
import { clsx } from "clsx";
import { ContentSkeleton } from "@/components/Skeletons";

type SaveStatus = "idle" | "saving" | "saved";
type Tab = "structure" | "settings" | "proctoring";

const G = { accent: "var(--color-brand-500)", deep: "#111110" };

// label/desc hold i18n KEYS, not literal strings — these constants live
// outside any component (no useT() available here), so callers translate
// with t(rule.labelKey) / t(rule.descKey) at render time.
const LOCKDOWN_RULES: { key: Exclude<keyof LockdownConfig, "violationLimit">; labelKey: string; descKey: string }[] = [
  { key: "fullscreen", labelKey: "eb.lockFullscreen", descKey: "eb.lockFullscreenDesc" },
  { key: "blockCopyPaste", labelKey: "eb.lockCopyPaste", descKey: "eb.lockCopyPasteDesc" },
  { key: "blockShortcuts", labelKey: "eb.lockShortcuts", descKey: "eb.lockShortcutsDesc" },
  { key: "tabSwitchDetection", labelKey: "eb.lockTabSwitch", descKey: "eb.lockTabSwitchDesc" },
  { key: "blockSecondScreen", labelKey: "eb.lockSecondScreen", descKey: "eb.lockSecondScreenDesc" },
  { key: "webcam", labelKey: "eb.lockWebcam", descKey: "eb.lockWebcamDesc" },
  { key: "faceMonitoring", labelKey: "eb.lockFaceMonitoring", descKey: "eb.lockFaceMonitoringDesc" },
  { key: "requireIdentity", labelKey: "eb.lockIdentity", descKey: "eb.lockIdentityDesc" },
  { key: "requireIdDocument", labelKey: "eb.lockIdDocument", descKey: "eb.lockIdDocumentDesc" },
  { key: "audioMonitoring", labelKey: "eb.lockAudioMonitoring", descKey: "eb.lockAudioMonitoringDesc" },
  { key: "requireRoomScan", labelKey: "eb.lockRoomScan", descKey: "eb.lockRoomScanDesc" },
  { key: "requireExamCode", labelKey: "eb.lockExamCode", descKey: "eb.lockExamCodeDesc" },
  { key: "requireAgreement", labelKey: "eb.lockAgreement", descKey: "eb.lockAgreementDesc" },
];

const TYPE_META: Record<QuestionType, { labelKey: string; shortKey: string; icon: typeof Circle }> = {
  mcq: { labelKey: "eb.typeMcq", shortKey: "eb.typeMcqShort", icon: ListChecks },
  multi_select: { labelKey: "eb.typeMultiSelect", shortKey: "eb.typeMultiSelectShort", icon: CheckSquare },
  true_false: { labelKey: "eb.typeTrueFalse", shortKey: "eb.typeTrueFalseShort", icon: ToggleLeft },
  short: { labelKey: "eb.typeShort", shortKey: "eb.typeShortShort", icon: TypeIcon },
  numeric: { labelKey: "eb.typeNumeric", shortKey: "eb.typeNumericShort", icon: Hash },
  essay: { labelKey: "eb.typeEssay", shortKey: "eb.typeEssayShort", icon: FileText },
  code: { labelKey: "eb.typeCode", shortKey: "eb.typeCodeShort", icon: CodeIcon },
  matching: { labelKey: "eb.typeMatching", shortKey: "eb.typeMatchingShort", icon: ArrowLeftRight },
  ordering: { labelKey: "eb.typeOrdering", shortKey: "eb.typeOrderingShort", icon: ListOrdered },
  cloze: { labelKey: "eb.typeCloze", shortKey: "eb.typeClozeShort", icon: TextCursorInput },
  hotspot: { labelKey: "eb.typeHotspot", shortKey: "eb.typeHotspotShort", icon: MousePointerClick },
  file_upload: { labelKey: "eb.typeFileUpload", shortKey: "eb.typeFileUploadShort", icon: Upload },
  parameterized: { labelKey: "eb.typeParameterized", shortKey: "eb.typeParameterizedShort", icon: Calculator },
  media_comprehension: { labelKey: "eb.typeMediaComprehension", shortKey: "eb.typeMediaComprehensionShort", icon: Headphones },
};

const DIFFICULTIES = [
  { id: "easy", labelKey: "eb.diffEasy", color: "#16A34A" },
  { id: "medium", labelKey: "eb.diffMedium", color: "#E9B949" },
  { id: "hard", labelKey: "eb.diffHard", color: "#DC2626" },
] as const;

const fmtDur = (m: number) => (m >= 60 ? `${Math.round((m / 60) * 10) / 10} hr` : `${m} min`);

export function ExamBuilder() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const t = useT();
  const [exam, setExam] = useState<Exam | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("structure");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [preview, setPreview] = useState(false);
  const [publishErrors, setPublishErrors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [audienceMsg, setAudienceMsg] = useState<string | null>(null);
  const [classesAll, setClassesAll] = useState<{ id: string; name: string; members: number }[]>([]);
  const [assignedClasses, setAssignedClasses] = useState<{ id: string; name: string; members: number; scheduledStart: string | null }[]>([]);
  const [pickClass, setPickClass] = useState("");
  const [pickWhen, setPickWhen] = useState("");
  const [bankOpen, setBankOpen] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [mediaEnabled, setMediaEnabled] = useState(false);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pending = useRef<Record<string, Record<string, unknown>>>({});

  useEffect(() => {
    api.get<{ exam: Exam; questions: Question[]; aiEnabled?: boolean }>(`/admin/exams/${examId}`)
      .then((d) => { setExam(d.exam); setQuestions(d.questions); setActiveId(d.questions[0]?.id ?? null); setAiOn(!!d.aiEnabled); })
      .catch((e) => setError(e.message));
    api.get<{ classes: { id: string; name: string; members: number }[] }>("/admin/classes")
      .then((d) => setClassesAll(d.classes)).catch(() => {});
    api.get<{ classes: typeof assignedClasses }>(`/admin/exams/${examId}/classes`)
      .then((d) => setAssignedClasses(d.classes)).catch(() => {});
    api.get<{ enabled: boolean }>("/admin/media/status").then((d) => setMediaEnabled(d.enabled)).catch(() => {});
  }, [examId]);

  const assignClass = async () => {
    if (!pickClass) return;
    setAudienceMsg(null);
    try {
      await api.post(`/admin/classes/${pickClass}/assign-exam`, {
        examId,
        scheduledStart: pickWhen ? new Date(pickWhen).toISOString() : null,
      });
      setPickClass(""); setPickWhen("");
      const d = await api.get<{ classes: typeof assignedClasses }>(`/admin/exams/${examId}/classes`);
      setAssignedClasses(d.classes);
    } catch (e) { setAudienceMsg((e as Error).message); }
  };

  const flag = (fn: () => Promise<unknown>) => {
    setStatus("saving");
    return fn().then(() => setStatus("saved")).catch(() => setStatus("idle"));
  };
  const debounce = (key: string, fn: () => void, ms = 600) => {
    setStatus("saving");
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(fn, ms);
  };
  const queueSave = (key: string, url: string, partial: Record<string, unknown>) => {
    pending.current[key] = { ...(pending.current[key] ?? {}), ...partial };
    debounce(key, () => {
      const body = pending.current[key];
      delete pending.current[key];
      void flag(() => api.patch(url, body));
    });
  };
  // Force-flush every pending debounced write immediately (used by Save Draft / Save Question).
  const flushSaves = async () => {
    const keys = Object.keys(pending.current);
    if (keys.length === 0) { setStatus("saved"); return; }
    for (const key of keys) {
      clearTimeout(timers.current[key]);
      const body = pending.current[key];
      delete pending.current[key];
      const url = key === "exam" ? `/admin/exams/${examId}` : `/admin/questions/${key}`;
      await flag(() => api.patch(url, body));
    }
  };

  const patchExam = (partial: Partial<Exam>) => {
    setExam((e) => (e ? { ...e, ...partial } : e));
    queueSave("exam", `/admin/exams/${examId}`, partial);
  };
  const patchQuestion = (id: string, partial: Partial<Question>) => {
    setQuestions((qs) => qs.map((q) => (q.id === id ? { ...q, ...partial } : q)));
    queueSave(id, `/admin/questions/${id}`, partial);
  };

  const addQuestion = async (sectionId: string | null) => {
    const { question } = await api.post<{ question: Question }>(`/admin/exams/${examId}/questions`, { type: "mcq" });
    let q = question;
    if (sectionId) { await api.patch(`/admin/questions/${question.id}`, { sectionId }); q = { ...question, sectionId }; }
    setQuestions((qs) => [...qs, q]);
    setActiveId(q.id);
    setTab("structure");
    setStatus("saved");
    setPublishErrors([]);
  };

  // Pick-from-bank: clone selected bank questions into this exam.
  const cloneFromBank = async (ids: string[]) => {
    if (!ids.length) return;
    const { created } = await api.post<{ created: Question[] }>(`/admin/exams/${examId}/questions/clone`, { questionIds: ids });
    setQuestions((qs) => [...qs, ...created]);
    if (created[0]) { setActiveId(created[0].id); setTab("structure"); }
    setBankOpen(false);
    setStatus("saved");
  };

  const changeType = async (id: string, type: QuestionType) => {
    const { question } = await api.patch<{ question: Question }>(`/admin/questions/${id}`, { type });
    setQuestions((qs) => qs.map((q) => (q.id === id ? question : q)));
  };

  const duplicate = async (q: Question) => {
    const { question } = await api.post<{ question: Question }>(`/admin/exams/${examId}/questions`, { type: q.type });
    const carry: Partial<Question> = {
      prompt: q.prompt, options: q.options, correctAnswer: q.correctAnswer, acceptedAnswers: q.acceptedAnswers,
      correctAnswers: q.correctAnswers, tolerance: q.tolerance, points: q.points, difficulty: q.difficulty, sectionId: q.sectionId,
      tags: q.tags, matchPairs: q.matchPairs, sequence: q.sequence, blanks: q.blanks, imageUrl: q.imageUrl, hotspots: q.hotspots,
      rubric: q.rubric, codeLanguage: q.codeLanguage, starterCode: q.starterCode, testCases: q.testCases,
    };
    await api.patch(`/admin/questions/${question.id}`, carry);
    const dup = { ...question, ...carry };
    setQuestions((qs) => {
      const idx = qs.findIndex((x) => x.id === q.id);
      const copy = [...qs];
      copy.splice(idx + 1, 0, dup);
      return copy;
    });
    setActiveId(dup.id);
  };

  const remove = async (id: string) => {
    setQuestions((qs) => {
      const next = qs.filter((q) => q.id !== id);
      if (activeId === id) setActiveId(next[0]?.id ?? null);
      return next;
    });
    await api.del(`/admin/questions/${id}`);
  };

  // Reorder a question within its display group (swap with the previous/next sibling).
  const moveInGroup = (groupItems: Question[], id: string, dir: -1 | 1) => {
    const gi = groupItems.findIndex((q) => q.id === id);
    const target = groupItems[gi + dir];
    if (!target) return;
    setQuestions((qs) => {
      const copy = [...qs];
      const a = copy.findIndex((q) => q.id === id);
      const b = copy.findIndex((q) => q.id === target.id);
      [copy[a], copy[b]] = [copy[b], copy[a]];
      void api.post(`/admin/exams/${examId}/questions/reorder`, { orderedIds: copy.map((q) => q.id) });
      return copy;
    });
  };

  const addSection = () => {
    const sections = exam?.sections ?? [];
    patchExam({ sections: [...sections, { id: Math.random().toString(36).slice(2, 8), title: `Section ${sections.length + 1}` }] });
  };
  const renameSection = (sid: string, title: string) =>
    patchExam({ sections: (exam?.sections ?? []).map((s) => (s.id === sid ? { ...s, title } : s)) });
  const deleteSection = (sid: string) =>
    patchExam({ sections: (exam?.sections ?? []).filter((s) => s.id !== sid) });
  const setSectionDraw = (sid: string, n: number | undefined) =>
    patchExam({ sections: (exam?.sections ?? []).map((s) => (s.id === sid ? { ...s, drawCount: n && n > 0 ? n : undefined } : s)) });
  const setSectionTime = (sid: string, n: number | undefined) =>
    patchExam({ sections: (exam?.sections ?? []).map((s) => (s.id === sid ? { ...s, timeLimitMinutes: n && n > 0 ? n : undefined } : s)) });

  const csvRef = useRef<HTMLInputElement>(null);
  const exportCsv = () => {
    const esc = (v: string) => csvCell(v); // importing the file again undoes the protection (see csvUnformula)
    const header = "type,prompt,options,correctAnswer,points";
    const lines = questions.map((q) => [q.type, q.prompt, (q.options ?? []).join("|"), q.correctAnswer ?? "", String(q.points)].map((c) => esc(String(c))).join(","));
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${exam?.code || "exam"}-questions.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let rows: Record<string, string>[];
    try { rows = await parseTableFile(file); }
    catch { alert(t("eb.importReadError")); return; }
    if (!rows.length) { alert(t("eb.importNoRows")); return; }
    const mapped = rows.map((r) => ({
      type: r.type,
      prompt: r.prompt ?? r.question ?? r.stem ?? r["question stem"] ?? "",
      options: r.options,
      correctAnswer: r.correctanswer ?? r["correct answer"] ?? r.answer ?? "",
      points: r.points,
    }));
    try {
      const { created } = await api.post<{ created: number }>(`/admin/exams/${examId}/questions/import`, { questions: mapped });
      const d = await api.get<{ questions: Question[] }>(`/admin/exams/${examId}`);
      setQuestions(d.questions);
      alert(t("eb.importedCount", { n: created }));
    } catch (err) { alert((err as Error).message); }
  };

  const publish = async () => {
    setPublishErrors([]);
    await flushSaves();
    const publishing = exam?.status !== "published";
    const res = await fetch(`/api/admin/exams/${examId}/publish`, {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify({ publish: publishing }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.exam) {
      setExam(data.exam);
      // Publishing (not unpublishing) heads straight to the Scheduler so the
      // admin sets the start/close window right after the exam goes live.
      if (publishing) navigate("/admin/scheduler");
    }
    else if (data?.errors) setPublishErrors(data.errors);
    else setPublishErrors([data?.error ?? "Could not publish."]);
  };

  if (error) return <div className="flex min-h-screen items-center justify-center text-rose-400">{error}</div>;
  if (!exam) return <BuilderSkeleton />;

  // ---- group questions by section for the structure tree ----
  const sections = exam.sections ?? [];
  const groups: { id: string | null; title: string; instructions?: string; drawCount?: number; timeLimitMinutes?: number; items: Question[] }[] = [
    ...sections.map((s) => ({ id: s.id, title: s.title, instructions: s.instructions, drawCount: s.drawCount, timeLimitMinutes: s.timeLimitMinutes, items: questions.filter((q) => q.sectionId === s.id) })),
  ];
  const orphans = questions.filter((q) => !q.sectionId || !sections.some((s) => s.id === q.sectionId));
  if (orphans.length || sections.length === 0) groups.push({ id: null, title: sections.length ? t("eb.generalGroup") : t("eb.questionsGroup"), items: orphans });

  const active = questions.find((q) => q.id === activeId) ?? null;
  const activeGroup = groups.find((g) => g.items.some((q) => q.id === activeId));
  const activeIndexInGroup = activeGroup ? activeGroup.items.findIndex((q) => q.id === activeId) : -1;

  const totalMarks = questions.reduce((s, q) => s + (q.points || 0), 0);

  return (
    <div className="flex h-screen flex-col bg-[var(--bg)]">
      {/* Top bar */}
      <header className="sticky top-0 z-30 shrink-0 border-b border-[var(--border)] bg-[var(--card)]">
        <div className="flex h-14 items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/admin/exams" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--card-2)] hover:text-[var(--fg)]" title={t("eb.backToExams")}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <h1 className="truncate text-base font-bold tracking-tight">{t("eb.title")}</h1>
            <span className={clsx("hidden shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold sm:inline",
              exam.status === "published" ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500")}>
              {exam.status === "published" ? t("eb.published") : t("eb.draftMode")}
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-2.5">
            <span className="hidden text-xs text-[var(--muted)] sm:inline">
              {status === "saving" ? t("eb.saving") : status === "saved" ? t("eb.allSaved") : ""}
            </span>
            <button className="btn btn-ghost h-9" onClick={() => setPreview((p) => !p)}>
              <Eye className="h-4 w-4" /> {preview ? t("eb.edit") : t("eb.preview")}
            </button>
            <button className="btn btn-outline h-9" onClick={flushSaves}><Save className="h-4 w-4" /> {t("eb.saveDraft")}</button>
            <button className="btn btn-primary h-9" onClick={publish}>
              <Send className="h-4 w-4" /> {exam.status === "published" ? t("eb.unpublish") : t("eb.publishExam")}
            </button>
          </div>
        </div>
      </header>

      {publishErrors.length > 0 && (
        <div className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-6 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-rose-400"><AlertTriangle className="h-4 w-4" /> {t("eb.cantPublish")}</div>
          <ul className="mt-1 list-disc pl-6 text-xs text-rose-400">{publishErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}

      {preview ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-3xl"><PreviewView exam={exam} questions={questions} /></div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Left panel */}
          <aside className="flex w-[300px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--card)]">
            {/* Tabs */}
            <div className="flex shrink-0 gap-4 border-b border-[var(--border)] px-4">
              {([["structure", t("eb.tabStructure")], ["settings", t("eb.tabSettings")], ["proctoring", t("eb.tabProctoring")]] as const).map(([id, label]) => (
                <button key={id} onClick={() => setTab(id)}
                  className={clsx("relative -mb-px border-b-2 py-3 text-[13px] font-semibold transition",
                    tab === id ? "border-brand-500 text-[var(--fg)]" : "border-transparent text-[var(--muted)] hover:text-[var(--fg)]")}>
                  {label}
                </button>
              ))}
            </div>

            {/* Structure tree (always shown — it's the navigator) */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <StructureTree
                groups={groups}
                activeId={activeId}
                onSelect={(id) => { setActiveId(id); setTab("structure"); }}
                onAddQuestion={addQuestion}
                onAddSection={addSection}
                onRenameSection={renameSection}
                onDeleteSection={deleteSection}
                onSectionDraw={setSectionDraw}
                onSectionTime={setSectionTime}
                onMove={moveInGroup}
                onDelete={remove}
              />
              <button onClick={() => setBankOpen(true)} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-brand-500/40 py-2 text-xs font-semibold text-brand-400 hover:bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]">
                <Library className="h-3.5 w-3.5" /> {t("eb.pickFromBank")}
              </button>
              <div className="mt-3 flex items-center gap-2 border-t border-[var(--border)] pt-3">
                <button className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--fg)]" onClick={() => csvRef.current?.click()} title={t("eb.importTooltip")}><FileText className="h-3.5 w-3.5" /> {t("eb.import")}</button>
                <span className="h-3 w-px bg-[var(--border)]" />
                <button className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-40" onClick={exportCsv} disabled={questions.length === 0}><FileText className="h-3.5 w-3.5" /> {t("eb.exportCsv")}</button>
                <span className="h-3 w-px bg-[var(--border)]" />
                <a href="/templates/MCQ-Import-Template.docx" download className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--fg)]" title={t("eb.downloadTemplateTooltip")}><FileText className="h-3.5 w-3.5" /> {t("eb.templateLink")}</a>
                <input ref={csvRef} type="file" accept={IMPORT_ACCEPT} className="hidden" onChange={importCsv} />
              </div>
            </div>

            {/* Footer summary */}
            <div className="shrink-0 border-t border-[var(--border)] px-4 py-3 text-[11px] text-[var(--muted)]">
              {questions.length} question{questions.length === 1 ? "" : "s"} · {totalMarks} marks · {fmtDur(exam.durationMinutes)}
            </div>
          </aside>

          {/* Center workspace */}
          <main className="relative min-h-0 flex-1 overflow-y-auto bg-[var(--bg)]">
            {tab === "settings" ? (
              <div className="mx-auto max-w-3xl px-6 py-6">
                <SettingsPanel
                  exam={exam} questions={questions} patchExam={patchExam}
                  classesAll={classesAll} assignedClasses={assignedClasses} pickClass={pickClass}
                  setPickClass={setPickClass} pickWhen={pickWhen} setPickWhen={setPickWhen}
                  assignClass={assignClass} audienceMsg={audienceMsg}
                />
              </div>
            ) : tab === "proctoring" ? (
              <div className="mx-auto max-w-3xl px-6 py-6"><ProctoringPanel exam={exam} patchExam={patchExam} /></div>
            ) : active ? (
              <div className="mx-auto max-w-3xl px-6 py-6 pb-24">
                <QuestionEditor
                  key={active.id}
                  q={active}
                  exam={exam}
                  sectionTitle={activeGroup?.title ?? t("eb.generalGroup")}
                  numberInGroup={activeIndexInGroup + 1}
                  patch={(p) => patchQuestion(active.id, p)}
                  patchExam={patchExam}
                  onChangeType={(t) => changeType(active.id, t)}
                  onDuplicate={() => duplicate(active)}
                  onDelete={() => remove(active.id)}
                  sections={sections}
                  aiEnabled={aiOn}
                  allQuestions={questions}
                  mediaEnabled={mediaEnabled}
                  patchQuestionById={patchQuestion}
                />
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <ListTree className="h-9 w-9 text-[var(--muted)]" />
                <p className="mt-3 text-sm font-semibold">{t("eb.noQuestionSelected")}</p>
                <p className="mt-1 max-w-xs text-sm text-[var(--muted)]">{t("eb.noQuestionHint")}</p>
                <button onClick={() => addQuestion(sections[0]?.id ?? null)} className="btn btn-primary mt-4 h-9"><Plus className="h-4 w-4" /> {t("eb.addQuestion")}</button>
              </div>
            )}

            {/* Floating save bar (structure view) */}
            {tab === "structure" && active && (
              <div className="pointer-events-none sticky bottom-5 z-10 flex justify-end px-6">
                <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] p-1 shadow-lg">
                  <button onClick={flushSaves} className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in oklch, var(--color-brand-500) 14%, transparent)] px-4 py-1.5 text-sm font-semibold text-brand-400">
                    {status === "saving" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {status === "saving" ? t("eb.saving") : t("eb.saveQuestion")}
                  </button>
                </div>
              </div>
            )}
          </main>
        </div>
      )}

      {bankOpen && (
        <PickFromBankModal
          excludeExamId={examId!}
          onClose={() => setBankOpen(false)}
          onAdd={cloneFromBank}
        />
      )}
    </div>
  );
}

/* ─────────────────────────── Structure tree ─────────────────────────── */
function StructureTree({
  groups, activeId, onSelect, onAddQuestion, onAddSection, onRenameSection, onDeleteSection, onSectionDraw, onSectionTime, onMove, onDelete,
}: {
  groups: { id: string | null; title: string; instructions?: string; drawCount?: number; timeLimitMinutes?: number; items: Question[] }[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onAddQuestion: (sectionId: string | null) => void;
  onAddSection: () => void;
  onRenameSection: (sid: string, title: string) => void;
  onDeleteSection: (sid: string) => void;
  onSectionDraw: (sid: string, n: number | undefined) => void;
  onSectionTime: (sid: string, n: number | undefined) => void;
  onMove: (groupItems: Question[], id: string, dir: -1 | 1) => void;
  onDelete: (id: string) => void;
}) {
  const t = useT();
  return (
    <div className="space-y-3">
      {groups.map((g) => {
        const pts = g.items.reduce((s, q) => s + (q.points || 0), 0);
        return (
          <div key={g.id ?? "__none"} className="rounded-xl border border-[var(--border)] bg-[var(--card-2)]/40">
            <div className="flex items-center gap-1.5 px-2.5 pt-2.5">
              <Layers className="h-3.5 w-3.5 shrink-0 text-brand-400" />
              {g.id ? (
                <input
                  className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-bold outline-none focus:ring-0"
                  value={g.title}
                  onChange={(e) => onRenameSection(g.id!, e.target.value)}
                  placeholder={t("eb.sectionTitlePlaceholder")}
                />
              ) : (
                <span className="flex-1 text-[13px] font-bold">{g.title}</span>
              )}
              {g.id && (
                <button onClick={() => onDeleteSection(g.id!)} title={t("eb.deleteSectionTooltip")} className="rounded p-1 text-[var(--muted)] hover:text-rose-500"><X className="h-3.5 w-3.5" /></button>
              )}
            </div>
            <p className="px-2.5 pb-1.5 pl-7 text-[11px] text-[var(--muted)]">{t("eb.questionsMarks", { n: g.items.length, pts })}</p>
            {g.id && g.items.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 pb-2 pl-7 text-[11px] text-[var(--muted)]">
                <label className="flex items-center gap-1.5" title={t("eb.drawPoolTooltip")}>
                  <Shuffle className="h-3 w-3" /> {t("eb.draw")}
                  <input type="number" min={0} max={g.items.length} value={g.drawCount ?? ""} placeholder={t("eb.allPlaceholder")}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onSectionDraw(g.id!, e.target.value === "" ? undefined : Math.max(0, Math.min(g.items.length, Number(e.target.value))))}
                    className="h-6 w-12 rounded border border-[var(--border)] bg-[var(--card-2)] px-1 text-center text-[11px] outline-none" />
                  {t("eb.ofCount", { n: g.items.length })}
                </label>
                <label className="flex items-center gap-1.5" title={t("eb.sectionTimeTooltip")}>
                  <Clock className="h-3 w-3" /> {t("eb.time")}
                  <input type="number" min={0} value={g.timeLimitMinutes ?? ""} placeholder="—"
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onSectionTime(g.id!, e.target.value === "" ? undefined : Math.max(0, Number(e.target.value)))}
                    className="h-6 w-12 rounded border border-[var(--border)] bg-[var(--card-2)] px-1 text-center text-[11px] outline-none" />
                  {t("eb.minUnit")}
                </label>
              </div>
            )}

            <div className="space-y-1 px-1.5 pb-1.5">
              {g.items.map((q, i) => {
                const M = TYPE_META[q.type];
                const isActive = q.id === activeId;
                return (
                  <div key={q.id}
                    onClick={() => onSelect(q.id)}
                    className={clsx("group/q flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition",
                      isActive ? "bg-[var(--card)] shadow-sm ring-1 ring-brand-500/40" : "hover:bg-[var(--card)]")}>
                    <span className="hidden text-[var(--muted)] group-hover/q:block"><GripVertical className="h-3.5 w-3.5" /></span>
                    <span className={clsx("flex h-5 w-5 shrink-0 items-center justify-center rounded text-[11px] font-bold", isActive ? "bg-brand-500 text-[var(--brand-ink)]" : "bg-[var(--card-2)] text-[var(--muted)] group-hover/q:hidden")}>{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{q.prompt || <span className="text-[var(--muted)]">{t("eb.untitledQuestion")}</span>}</span>
                    <span className="hidden shrink-0 items-center gap-0.5 group-hover/q:flex">
                      <button onClick={(e) => { e.stopPropagation(); onMove(g.items, q.id, -1); }} disabled={i === 0} className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronUp className="h-3.5 w-3.5" /></button>
                      <button onClick={(e) => { e.stopPropagation(); onMove(g.items, q.id, 1); }} disabled={i === g.items.length - 1} className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronDown className="h-3.5 w-3.5" /></button>
                      <button onClick={(e) => { e.stopPropagation(); onDelete(q.id); }} className="rounded p-0.5 text-[var(--muted)] hover:text-rose-500"><Trash2 className="h-3.5 w-3.5" /></button>
                    </span>
                    <span className={clsx("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold group-hover/q:hidden", isActive ? "bg-[color-mix(in oklch, var(--color-brand-500) 16%, transparent)] text-brand-400" : "bg-[var(--card-2)] text-[var(--muted)]")}>{t(M.shortKey)}</span>
                  </div>
                );
              })}
              <button onClick={() => onAddQuestion(g.id)} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--border)] py-1.5 text-xs font-semibold text-brand-400 hover:bg-[var(--card)]">
                <Plus className="h-3.5 w-3.5" /> {t("eb.addQuestion")}
              </button>
            </div>
          </div>
        );
      })}

      <button onClick={onAddSection} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border)] py-2.5 text-sm font-semibold text-[var(--muted)] hover:text-[var(--fg)]">
        <Layers className="h-4 w-4" /> {t("eb.addNewSection")}
      </button>
    </div>
  );
}

/* ─────────────────────────── Question editor ─────────────────────────── */
function QuestionEditor({
  q, exam, sectionTitle, numberInGroup, patch, patchExam, onChangeType, onDuplicate, onDelete, sections, aiEnabled, allQuestions, mediaEnabled, patchQuestionById,
}: {
  q: Question; exam: Exam; sectionTitle: string; numberInGroup: number;
  patch: (p: Partial<Question>) => void; patchExam: (p: Partial<Exam>) => void;
  onChangeType: (t: QuestionType) => void; onDuplicate: () => void; onDelete: () => void;
  sections: { id: string; title: string }[]; aiEnabled: boolean; allQuestions: Question[]; mediaEnabled: boolean;
  patchQuestionById: (id: string, p: Partial<Question>) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const [rubricLib, setRubricLib] = useState<{ id: string; name: string; criteria: RubricCriterion[] }[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<{ difficulty: "easy" | "medium" | "hard"; confidence: number; rationale: string } | null>(null);
  const [aiErr, setAiErr] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const suggestDifficulty = async () => {
    setAiBusy(true); setAiErr(null);
    try {
      const r = await api.post<{ difficulty: "easy" | "medium" | "hard"; confidence: number; rationale: string }>(`/admin/questions/${q.id}/assess-difficulty`);
      setAiResult(r);
    } catch (e) { setAiErr((e as Error).message); }
    finally { setAiBusy(false); }
  };

  useEffect(() => { api.get<{ rubrics: typeof rubricLib }>("/admin/rubric-library").then((d) => setRubricLib(d.rubrics)).catch(() => {}); }, []);

  // Lightweight rich-text helpers — wrap the current textarea selection.
  const wrap = (before: string, after = before) => {
    const ta = promptRef.current; if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd, v = q.prompt;
    const sel = v.slice(s, e) || "text";
    const next = v.slice(0, s) + before + sel + after + v.slice(e);
    patch({ prompt: next });
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(s + before.length, s + before.length + sel.length); });
  };
  const prefixLine = (prefix: string) => {
    const ta = promptRef.current; if (!ta) return;
    const s = ta.selectionStart, v = q.prompt;
    const lineStart = v.lastIndexOf("\n", s - 1) + 1;
    patch({ prompt: v.slice(0, lineStart) + prefix + v.slice(lineStart) });
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(s + prefix.length, s + prefix.length); });
  };

  const rubric = q.rubric ?? [];
  const rubricSum = rubric.reduce((s, c) => s + c.maxPoints, 0);
  const addCriterion = () => patch({ rubric: [...rubric, { id: Math.random().toString(36).slice(2, 8), label: "Criterion", maxPoints: 5 }] });
  const editCriterion = (id: string, p: Partial<{ label: string; maxPoints: number }>) => patch({ rubric: rubric.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  const removeCriterion = (id: string) => patch({ rubric: rubric.filter((c) => c.id !== id) });
  const applyRubricTemplate = (id: string) => {
    const t = rubricLib.find((r) => r.id === id);
    if (t) patch({ rubric: t.criteria.map((c) => ({ ...c, id: Math.random().toString(36).slice(2, 8) })) });
  };
  const saveRubricTemplate = async () => {
    if (!rubric.length) return;
    const name = window.prompt(t("eb.nameRubricTemplate"));
    if (!name?.trim()) return;
    try {
      const { rubric: saved } = await api.post<{ rubric: { id: string; name: string; criteria: RubricCriterion[] } }>("/admin/rubric-library", { name: name.trim(), criteria: rubric });
      setRubricLib((l) => [...l, saved]);
    } catch (e) { alert((e as Error).message); }
  };

  const isChoice = q.type === "mcq" || q.type === "multi_select" || q.type === "true_false";
  const t = useT();

  return (
    <div className="space-y-4">
      {/* Breadcrumb + actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
          <span>{sectionTitle}</span> <ChevronRight className="h-3.5 w-3.5" /> <span className="font-semibold text-[var(--fg)]">{t("eb.questionNumber", { n: numberInGroup })}</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onDuplicate} title={t("eb.duplicateQuestion")} className="rounded-lg p-2 text-[var(--muted)] hover:bg-[var(--card-2)] hover:text-[var(--fg)]"><Copy className="h-4 w-4" /></button>
          <button onClick={onDelete} title={t("eb.deleteQuestion")} className="rounded-lg p-2 text-[var(--muted)] hover:bg-rose-500/15 hover:text-rose-500"><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>

      {/* Editor card */}
      <div className="card rounded-2xl p-6">
        {/* Type / difficulty / points */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label={t("eb.questionType")}>
            <select className="input h-10" value={q.type} onChange={(e) => onChangeType(e.target.value as QuestionType)}>
              {(Object.keys(TYPE_META) as QuestionType[])
                .filter((qt) => qt !== "media_comprehension" || mediaEnabled || q.type === "media_comprehension")
                .map((qt) => <option key={qt} value={qt}>{t(TYPE_META[qt].labelKey)}</option>)}
            </select>
          </Field>
          <Field label={t("eb.difficulty")}>
            <select className="input h-10" value={q.difficulty ?? "medium"} onChange={(e) => patch({ difficulty: e.target.value as Question["difficulty"] })}>
              {DIFFICULTIES.map((d) => <option key={d.id} value={d.id}>{t(d.labelKey)}</option>)}
            </select>
          </Field>
          <Field label={t("eb.points")}>
            <input className="input h-10" type="number" min={0} step={0.5} value={q.points} disabled={rubric.length > 0}
              onChange={(e) => patch({ points: Number(e.target.value) })} />
          </Field>
        </div>

        {/* AI difficulty checker */}
        {aiEnabled && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={suggestDifficulty} disabled={aiBusy || !q.prompt.trim()}
              title={!q.prompt.trim() ? t("eb.addPromptFirst") : t("eb.estimateDifficultyAI")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--muted)] transition hover:border-brand-500/40 hover:text-brand-400 disabled:opacity-50">
              {aiBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} {t("eb.suggestDifficultyAI")}
            </button>
            {aiResult && (
              <span className="inline-flex items-center gap-2 rounded-lg bg-[var(--card-2)] px-2.5 py-1.5 text-xs">
                <span className={clsx("rounded-full px-2 py-0.5 font-bold capitalize",
                  aiResult.difficulty === "easy" ? "bg-emerald-500/15 text-emerald-500" : aiResult.difficulty === "medium" ? "bg-amber-500/15 text-amber-500" : "bg-rose-500/15 text-rose-500")}>{aiResult.difficulty}</span>
                <span className="text-[var(--muted)]">{t("eb.confidentPct", { n: Math.round(aiResult.confidence * 100) })}</span>
                {aiResult.difficulty !== (q.difficulty ?? "medium")
                  ? <button type="button" onClick={() => patch({ difficulty: aiResult.difficulty })} className="font-semibold text-brand-400 hover:underline">{t("eb.apply")}</button>
                  : <span className="inline-flex items-center gap-0.5 text-emerald-500"><Check className="h-3 w-3" /> {t("eb.matches")}</span>}
              </span>
            )}
            {aiResult?.rationale && <span className="w-full text-[11px] italic text-[var(--muted)]">“{aiResult.rationale}”</span>}
            {aiErr && <span className="w-full text-[11px] text-rose-400">{aiErr}</span>}
          </div>
        )}

        {/* Question text */}
        <div className="mt-5">
          <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.questionText")}</span>
          <div className="overflow-hidden rounded-lg border border-[var(--border)]">
            <div className="flex items-center gap-0.5 border-b border-[var(--border)] bg-[var(--card-2)] px-2 py-1.5">
              <TbBtn title={t("eb.tbBold")} onClick={() => wrap("**")}><Bold className="h-4 w-4" /></TbBtn>
              <TbBtn title={t("eb.tbItalic")} onClick={() => wrap("*")}><Italic className="h-4 w-4" /></TbBtn>
              <TbBtn title={t("eb.tbUnderline")} onClick={() => wrap("<u>", "</u>")}><Underline className="h-4 w-4" /></TbBtn>
              <span className="mx-1 h-4 w-px bg-[var(--border)]" />
              <TbBtn title={t("eb.tbBulletList")} onClick={() => prefixLine("- ")}><List className="h-4 w-4" /></TbBtn>
              <TbBtn title={t("eb.tbCode")} onClick={() => wrap("`")}><CodeIcon className="h-4 w-4" /></TbBtn>
              <TbBtn title={t("eb.tbImage")} onClick={() => { const url = prompt(t("eb.imageUrlPrompt")); if (url) wrap(`![](${url})`, ""); }}><ImageIcon className="h-4 w-4" /></TbBtn>
            </div>
            <textarea
              ref={promptRef}
              className="min-h-[110px] w-full resize-y bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-[var(--muted)]"
              value={q.prompt}
              placeholder={t("eb.typeQuestionHere")}
              onChange={(e) => patch({ prompt: e.target.value })}
            />
          </div>
        </div>

        {/* Answer area by type */}
        {isChoice ? (
          <ChoiceOptionsEditor q={q} patch={patch} shuffleOptions={exam.shuffleOptions !== false} onShuffleOptionsChange={(v) => patchExam({ shuffleOptions: v })} />
        ) : q.type === "short" ? (
          <ShortAnswerEditor q={q} patch={patch} />
        ) : q.type === "numeric" ? (
          <NumericAnswerEditor q={q} patch={patch} />
        ) : q.type === "matching" ? (
          <MatchingEditor q={q} patch={patch} />
        ) : q.type === "ordering" ? (
          <OrderingEditor q={q} patch={patch} />
        ) : q.type === "cloze" ? (
          <ClozeEditor q={q} patch={patch} />
        ) : q.type === "hotspot" ? (
          <HotspotEditor q={q} patch={patch} />
        ) : q.type === "parameterized" ? (
          <ParameterizedEditor q={q} patch={patch} />
        ) : q.type === "media_comprehension" ? (
          <MediaComprehensionEditor q={q} patch={patch} examId={exam.id} allQuestions={allQuestions} patchQuestionById={patchQuestionById}
            shuffleOptions={exam.shuffleOptions !== false} onShuffleOptionsChange={(v) => patchExam({ shuffleOptions: v })} />
        ) : (
          <div className="mt-5 rounded-lg border border-dashed border-[var(--border)] px-3 py-3 text-sm text-[var(--muted)]">
            {q.type === "code" ? t("eb.codeAnswerDesc")
              : q.type === "file_upload" ? t("eb.fileUploadDesc")
              : t("eb.essayDesc")} {q.type === "code" ? t("eb.gradedManuallyRunner") : t("eb.gradedManually")}
          </div>
        )}

        {/* Advanced */}
        <div className="mt-5 rounded-lg border border-[var(--border)]">
          <button onClick={() => setAdvanced((a) => !a)} className="flex w-full items-center justify-between px-3 py-2.5 text-sm font-semibold">
            <span className="inline-flex items-center gap-2"><SettingsIcon className="h-4 w-4 text-brand-400" /> {t("eb.advancedLogicSettings")}</span>
            <ChevronDown className={clsx("h-4 w-4 text-[var(--muted)] transition", advanced && "rotate-180")} />
          </button>
          {advanced && (
            <div className="space-y-4 border-t border-[var(--border)] p-3">
              <Field label={t("eb.section")}>
                <select className="input h-10" value={q.sectionId ?? ""} onChange={(e) => patch({ sectionId: e.target.value || null })}>
                  <option value="">{t("eb.noSectionGeneral")}</option>
                  {sections.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
              </Field>

              <TagsField q={q} patch={patch} />

              <Field label={t("eb.explanationLabel")}>
                <textarea className="input min-h-[60px] w-full resize-y" value={q.explanation ?? ""} placeholder={t("eb.explanationPlaceholder")} onChange={(e) => patch({ explanation: e.target.value })} />
              </Field>

              {q.type === "code" && <CodeQuestionFields q={q} patch={patch} />}

              {(q.type === "essay" || q.type === "code" || q.type === "file_upload" || (q.type === "media_comprehension" && q.answerFormat === "essay")) && (
                <div className="rounded-lg border border-[var(--border)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.gradingRubric")}{rubric.length > 0 ? t("eb.ptsTotal", { n: rubricSum }) : ""}</span>
                    <div className="flex items-center gap-2">
                      {rubricLib.length > 0 && (
                        <select className="input h-7 w-auto text-xs" value="" onChange={(e) => { if (e.target.value) applyRubricTemplate(e.target.value); }}>
                          <option value="">{t("eb.loadTemplate")}</option>
                          {rubricLib.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                        </select>
                      )}
                      {rubric.length > 0 && (
                        <button type="button" onClick={saveRubricTemplate} title={t("eb.saveRubricTooltip")} className="inline-flex items-center gap-1 text-xs text-[var(--muted)] hover:text-brand-400"><BookmarkPlus className="h-3.5 w-3.5" /> {t("eb.save")}</button>
                      )}
                      <button type="button" onClick={addCriterion} className="inline-flex items-center gap-1 text-xs text-brand-400 hover:underline"><Plus className="h-3.5 w-3.5" /> {t("eb.criterion")}</button>
                    </div>
                  </div>
                  {rubric.length === 0 ? (
                    <p className="mt-2 text-[11px] text-[var(--muted)]">{t("eb.noRubricHint", { n: q.points })}</p>
                  ) : (
                    <div className="mt-2 space-y-1.5">
                      {rubric.map((c) => (
                        <div key={c.id} className="flex items-center gap-2">
                          <input value={c.label} onChange={(e) => editCriterion(c.id, { label: e.target.value })} className="input h-8 flex-1 text-sm" placeholder={t("eb.criterion")} />
                          <input type="number" min={0} value={c.maxPoints} onChange={(e) => editCriterion(c.id, { maxPoints: Math.max(0, Number(e.target.value) || 0) })} className="input h-8 w-20 text-sm" />
                          <span className="text-xs text-[var(--muted)]">{t("eb.ptsUnit")}</span>
                          <button type="button" onClick={() => removeCriterion(c.id)} className="text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TbBtn({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" title={title} onClick={onClick} className="rounded p-1.5 text-[var(--muted)] hover:bg-[var(--card)] hover:text-[var(--fg)]">{children}</button>;
}

/* ─────────────────────────── Settings panel ─────────────────────────── */
function SettingsPanel({
  exam, questions, patchExam, classesAll, assignedClasses, pickClass, setPickClass, pickWhen, setPickWhen, assignClass, audienceMsg,
}: {
  exam: Exam; questions: Question[]; patchExam: (p: Partial<Exam>) => void;
  classesAll: { id: string; name: string; members: number }[];
  assignedClasses: { id: string; name: string; members: number; scheduledStart: string | null }[];
  pickClass: string; setPickClass: (v: string) => void;
  pickWhen: string; setPickWhen: (v: string) => void;
  assignClass: () => void; audienceMsg: string | null;
}) {
  const open = exam.enrollment === "open";
  const t = useT();
  return (
    <div className="space-y-4">
      {/* Details */}
      <div className="card rounded-2xl p-6">
        <h2 className="text-sm font-bold">{t("eb.examDetails")}</h2>
        <input className="mt-3 w-full border-0 border-b border-[var(--border)] bg-transparent pb-1.5 text-2xl font-bold outline-none focus:border-brand-500"
          value={exam.title} placeholder={t("eb.untitledExam")} onChange={(e) => patchExam({ title: e.target.value })} />
        <textarea className="mt-3 w-full resize-y rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm outline-none focus:border-brand-500"
          rows={2} value={exam.description} placeholder={t("eb.descriptionPlaceholder")} onChange={(e) => patchExam({ description: e.target.value })} />
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <Field label={t("eb.examCode")}><input className="input h-9" value={exam.code} placeholder="CS101-F2026" onChange={(e) => patchExam({ code: e.target.value })} /></Field>
          <Field label={t("eb.subject")}><input className="input h-9" value={exam.subject ?? ""} placeholder={t("eb.egSubject")} onChange={(e) => patchExam({ subject: e.target.value })} /></Field>
          <Field label={t("eb.durationMin")}><input className="input h-9" type="number" min={1} value={exam.durationMinutes} onChange={(e) => patchExam({ durationMinutes: Number(e.target.value) })} /></Field>
          <Field label={t("eb.passMarkPct")}><input className="input h-9" type="number" min={0} max={100} value={exam.passingScore} onChange={(e) => patchExam({ passingScore: Number(e.target.value) })} /></Field>
          <Field label={t("eb.proctoring")}>
            <button onClick={() => { const on = !exam.proctored; patchExam(on ? { proctored: true } : { proctored: false, lockdown: { ...exam.lockdown, violationLimit: 0 } }); }}
              className={clsx("flex h-9 items-center justify-between rounded-lg border px-3 text-sm font-medium", exam.proctored ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 10%, transparent)] text-brand-400" : "border-[var(--border)] text-[var(--muted)]")}>
              {exam.proctored ? t("eb.on") : t("eb.off")}
              <span className={clsx("ml-2 inline-flex h-4 w-7 items-center rounded-full p-0.5 transition", exam.proctored ? "bg-brand-500" : "bg-[var(--border)]")}>
                <span className={clsx("h-3 w-3 rounded-full bg-white transition", exam.proctored && "translate-x-3")} />
              </span>
            </button>
          </Field>
          <Field label={t("eb.practiceExam")}>
            <button onClick={() => patchExam({ practice: !exam.practice })}
              className={clsx("flex h-9 items-center justify-between rounded-lg border px-3 text-sm font-medium", exam.practice ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 10%, transparent)] text-brand-400" : "border-[var(--border)] text-[var(--muted)]")}>
              {exam.practice ? t("eb.on") : t("eb.off")}
              <span className={clsx("ml-2 inline-flex h-4 w-7 items-center rounded-full p-0.5 transition", exam.practice ? "bg-brand-500" : "bg-[var(--border)]")}>
                <span className={clsx("h-3 w-3 rounded-full bg-white transition", exam.practice && "translate-x-3")} />
              </span>
            </button>
          </Field>
        </div>
        <p className="mt-3 text-xs text-[var(--muted)]">{t("eb.practiceExamHint")}</p>
        <CoverImageField exam={exam} patch={patchExam} />
      </div>

      {/* Scheduling — same availableFrom/availableUntil fields the Scheduler page reads/writes, so either place stays in sync */}
      <div className="card rounded-2xl p-6">
        <div className="flex items-center gap-2 text-sm font-bold"><CalendarClock className="h-4 w-4 text-brand-400" /> {t("eb.schedulingWindow")}</div>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.schedulingWindowHint")}</p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("eb.startTime")}>
            <input type="datetime-local" className="input h-9" value={toLocalInput(exam.availableFrom)}
              onChange={(e) => patchExam({ availableFrom: e.target.value ? new Date(e.target.value).toISOString() : null })} />
          </Field>
          <Field label={t("eb.closingTime")}>
            <input type="datetime-local" className="input h-9" value={toLocalInput(exam.availableUntil)}
              onChange={(e) => patchExam({ availableUntil: e.target.value ? new Date(e.target.value).toISOString() : null })} />
          </Field>
        </div>
      </div>

      {/* Audience */}
      <div className="card rounded-2xl p-6">
        <div className="flex items-center gap-2 text-sm font-bold"><Users className="h-4 w-4 text-brand-400" /> {t("eb.audience")}</div>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.audienceHint")}</p>
        <button onClick={() => patchExam({ enrollment: open ? "assigned" : "open" })} className="mt-3 flex w-full items-center justify-between gap-4 rounded-xl border border-[var(--border)] p-4 text-left transition hover:bg-[var(--card-2)]">
          <div className="flex items-start gap-3">
            {open ? <Globe className="mt-0.5 h-4 w-4 text-brand-400" /> : <Lock className="mt-0.5 h-4 w-4 text-amber-500" />}
            <div>
              <p className="text-sm font-medium">{t("eb.openToAll")}</p>
              <p className="text-xs text-[var(--muted)]">{open ? t("eb.openHintOn") : t("eb.openHintOff")}</p>
            </div>
          </div>
          <span className={clsx("inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition", open ? "bg-brand-500" : "bg-[var(--border)]")}>
            <span className={clsx("h-5 w-5 rounded-full bg-white transition", open && "translate-x-5")} />
          </span>
        </button>
        {exam.enrollment === "assigned" && (
          <div className="mt-4 border-t border-[var(--border)] pt-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.assignToClass")}</p>
            {audienceMsg && <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">{audienceMsg}</p>}
            {assignedClasses.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {assignedClasses.map((c) => (
                  <div key={c.id} className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2.5 text-sm">
                    <div>
                      <span className="font-medium">{c.name}</span>
                      <span className="ml-1.5 text-xs text-[var(--muted)]">{t("eb.studentsCount", { n: c.members })}</span>
                      {c.scheduledStart && (
                        <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                          {new Date(c.scheduledStart).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                        </p>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs text-emerald-500"><UserCheck className="h-3.5 w-3.5" /> {t("eb.assigned")}</span>
                  </div>
                ))}
              </div>
            )}
            {classesAll.length === 0 ? (
              <p className="mt-2 text-sm text-[var(--muted)]">{t("eb.noClassesYet")}</p>
            ) : (
              <div className="mt-2 space-y-2">
                <select className="input h-9 w-full" value={pickClass} onChange={(e) => setPickClass(e.target.value)}>
                  <option value="">{t("eb.selectClass")}</option>
                  {classesAll.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.members})</option>)}
                </select>
                <div className="flex items-center gap-2">
                  <input type="datetime-local" className="input h-9 flex-1 text-sm" value={pickWhen} onChange={(e) => setPickWhen(e.target.value)} title={t("eb.scheduleClassTooltip")} />
                  <button onClick={assignClass} disabled={!pickClass} className="btn btn-primary h-9 shrink-0 disabled:opacity-50"><Users className="h-4 w-4" /> {t("eb.assign")}</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Question delivery */}
      <div className="card rounded-2xl p-6">
        <div className="flex items-center gap-2 text-sm font-bold"><Shuffle className="h-4 w-4 text-brand-400" /> {t("eb.questionDelivery")}</div>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.questionDeliveryHint")}</p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {([["shuffleQuestions", t("eb.shuffleQuestionOrder"), t("eb.shuffleQuestionOrderDesc")], ["shuffleOptions", t("eb.shuffleAnswerOptions"), t("eb.shuffleAnswerOptionsDesc")]] as const).map(([key, label, desc]) => {
            const on = (exam as unknown as Record<string, unknown>)[key] !== false;
            return (
              <button key={key} onClick={() => patchExam({ [key]: !on } as Partial<Exam>)}
                className={clsx("flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition", on ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
                <div><p className="text-sm font-medium">{label}</p><p className="text-xs text-[var(--muted)]">{desc}</p></div>
                <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", on ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", on && "translate-x-4")} /></span>
              </button>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4 text-sm">
          <Shuffle className="h-4 w-4 text-[var(--muted)]" /> {t("eb.serve")}
          <input type="number" min={0} className="input h-8 w-20" placeholder={t("eb.allPlaceholder")} value={exam.questionsPerAttempt ?? ""} onChange={(e) => patchExam({ questionsPerAttempt: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) })} />
          {t("eb.ofQuestionsPerAttempt", { n: questions.length })} <span className="text-xs text-[var(--muted)]">{t("eb.blankMeansAll")}</span>
        </div>
      </div>

      {/* Exam blueprint */}
      <BlueprintEditor exam={exam} questions={questions} patchExam={patchExam} />

      {/* Marking scheme */}
      <div className="card rounded-2xl p-6">
        <div className="flex items-center gap-2 text-sm font-bold"><Target className="h-4 w-4 text-brand-400" /> {t("eb.markingScheme")}</div>
        <div className="mt-3 space-y-2">
          <button onClick={() => patchExam({ partialCredit: !exam.partialCredit })}
            className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.partialCredit ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
            <div><p className="text-sm font-medium">{t("eb.partialCreditMulti")}</p><p className="text-xs text-[var(--muted)]">{t("eb.partialCreditDesc")}</p></div>
            <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.partialCredit ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.partialCredit && "translate-x-4")} /></span>
          </button>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] p-3 text-sm">
            <AlertTriangle className="h-4 w-4 text-amber-500" /> {t("eb.negativeMarking")}
            <input type="number" min={0} max={100} step={5} className="input h-8 w-20" value={Math.round((exam.negativeMarking ?? 0) * 100)} onChange={(e) => patchExam({ negativeMarking: Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100 })} />
            {t("eb.forWrongObjective")} <span className="text-xs text-[var(--muted)]">{t("eb.zeroIsOff")}</span>
          </div>
        </div>
      </div>

      {/* Grading scheme & release */}
      <GradingSchemeCard exam={exam} patchExam={patchExam} />

      {/* Study materials / resources */}
      <div className="card rounded-2xl p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold"><FileText className="h-4 w-4 text-brand-400" /> {t("eb.studyMaterials")}</div>
          <button onClick={() => patchExam({ resources: [...(exam.resources ?? []), { label: "", url: "" }] })} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:underline"><Plus className="h-3.5 w-3.5" /> {t("eb.addLink")}</button>
        </div>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.studyMaterialsHint")}</p>
        <div className="mt-3 space-y-2">
          {(exam.resources ?? []).length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{t("eb.noResourcesYet")}</p>
          ) : (exam.resources ?? []).map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <input className="input h-9 w-40" value={r.label} placeholder={t("eb.linkLabel")} onChange={(e) => patchExam({ resources: (exam.resources ?? []).map((x, idx) => idx === i ? { ...x, label: e.target.value } : x) })} />
              <input className="input h-9 flex-1" value={r.url} placeholder="https://…" onChange={(e) => patchExam({ resources: (exam.resources ?? []).map((x, idx) => idx === i ? { ...x, url: e.target.value } : x) })} />
              <button onClick={() => patchExam({ resources: (exam.resources ?? []).filter((_, idx) => idx !== i) })} className="text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}

/* ─────────────────────────── Proctoring panel ─────────────────────────── */
function ProctoringPanel({ exam, patchExam }: { exam: Exam; patchExam: (p: Partial<Exam>) => void }) {
  const t = useT();
  return (
    <div className="card rounded-2xl p-6">
      <div className="flex items-center gap-2 text-sm font-bold"><ShieldAlert className="h-4 w-4 text-brand-400" /> {t("eb.lockdownIntegrity")}</div>
      <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.lockdownIntegrityDesc")}</p>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {LOCKDOWN_RULES.map(({ key, labelKey, descKey }) => {
          const on = !!exam.lockdown?.[key];
          return (
            <button key={key} onClick={() => patchExam({ lockdown: { ...exam.lockdown, [key]: !on } })}
              className={clsx("flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition", on ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
              <div><p className="text-sm font-medium">{t(labelKey)}</p><p className="text-xs text-[var(--muted)]">{t(descKey)}</p></div>
              <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", on ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", on && "translate-x-4")} /></span>
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4 text-sm">
        <AlertTriangle className="h-4 w-4 text-amber-500" /> {t("eb.autoSubmitAfter")}
        <input type="number" min={0} className="input h-8 w-16" value={exam.lockdown?.violationLimit ?? 0} onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, violationLimit: Number(e.target.value) } })} />
        {t("eb.integrityViolations")} <span className="text-xs text-[var(--muted)]">{t("eb.zeroSubmitFirst")}</span>
      </div>

      {/* Safe Exam Browser */}
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, requireSafeExamBrowser: !exam.lockdown?.requireSafeExamBrowser } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.requireSafeExamBrowser ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div>
            <p className="text-sm font-medium">{t("eb.requireSEB")}</p>
            <p className="text-xs text-[var(--muted)]">{t("eb.requireSEBDesc")}</p>
            <p className="mt-1 text-xs font-medium text-amber-500">{t("eb.sebPlatforms")}</p>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.requireSafeExamBrowser ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.requireSafeExamBrowser && "translate-x-4")} /></span>
        </button>
        {exam.lockdown?.requireSafeExamBrowser && (
          <div className="mt-3 space-y-3">
            <div>
              <label className="text-xs font-medium">{t("eb.configKeys")}</label>
              <p className="mb-1 text-xs text-[var(--muted)]">{t("eb.configKeysHint")}</p>
              <textarea className="input min-h-[64px] w-full font-mono text-xs" placeholder="e.g. 6b7a…f3c2" value={(exam.lockdown?.sebConfigKeys ?? []).join("\n")} onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, sebConfigKeys: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) } })} />
            </div>
            <div>
              <label className="text-xs font-medium">{t("eb.browserExamKeys")} <span className="text-[var(--muted)]">{t("eb.optional")}</span></label>
              <textarea className="input min-h-[48px] w-full font-mono text-xs" placeholder="optional" value={(exam.lockdown?.sebBrowserExamKeys ?? []).join("\n")} onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, sebBrowserExamKeys: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean) } })} />
            </div>
            <div>
              <label className="text-xs font-medium">{t("eb.launchLink")}</label>
              <input className="input h-9 w-full text-xs" placeholder="sebs://oriole.jevislab.com/exam.seb" value={exam.lockdown?.sebLaunchUrl ?? ""} onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, sebLaunchUrl: e.target.value } })} />
            </div>
            {(exam.lockdown?.sebConfigKeys ?? []).length === 0 && (exam.lockdown?.sebBrowserExamKeys ?? []).length === 0 && (
              <p className="flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-500"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t("eb.addConfigKeyWarning")}</p>
            )}
          </div>
        )}
      </div>

      {/* Oriole Exam Browser (the Windows app) */}
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, requireOrioleBrowser: !exam.lockdown?.requireOrioleBrowser } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.requireOrioleBrowser ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div>
            <p className="text-sm font-medium">Require the Oriole Exam Browser</p>
            <p className="text-xs text-[var(--muted)]">The exam can only be taken in the Oriole Exam Browser (the Windows app installed on your lab computers): it locks the computer to the exam and blocks screenshots, other windows and second screens. If Safe Exam Browser is also required, either one is accepted.</p>
            <p className="mt-1 text-xs font-medium text-amber-500">Windows only. The app must be installed on every computer first.</p>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.requireOrioleBrowser ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.requireOrioleBrowser && "translate-x-4")} /></span>
        </button>
      </div>

      {/* Geofencing */}
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, requireGeofence: !exam.lockdown?.requireGeofence } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.requireGeofence ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-[var(--muted)]" />
            <div>
              <p className="text-sm font-medium">{t("eb.requireGeofence")}</p>
              <p className="text-xs text-[var(--muted)]">{t("eb.requireGeofenceDesc")}</p>
            </div>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.requireGeofence ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.requireGeofence && "translate-x-4")} /></span>
        </button>
        {exam.lockdown?.requireGeofence && <GeofencePanel exam={exam} patchExam={patchExam} />}
      </div>

      {/* Calculator */}
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, calculatorEnabled: !exam.lockdown?.calculatorEnabled } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.calculatorEnabled ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-[var(--muted)]" />
            <div>
              <p className="text-sm font-medium">{t("eb.calculatorEnabled")}</p>
              <p className="text-xs text-[var(--muted)]">{t("eb.calculatorEnabledDesc")}</p>
            </div>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.calculatorEnabled ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.calculatorEnabled && "translate-x-4")} /></span>
        </button>
        {exam.lockdown?.calculatorEnabled && <CalculatorPanel exam={exam} patchExam={patchExam} />}
      </div>

      {/* Power Management (Screen Wake Lock) */}
      <div className="mt-4 border-t border-[var(--border)] pt-4">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, wakeLockEnabled: !exam.lockdown?.wakeLockEnabled } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.wakeLockEnabled ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div className="flex items-center gap-2">
            <BatteryCharging className="h-4 w-4 text-[var(--muted)]" />
            <div>
              <p className="text-sm font-medium">{t("eb.wakeLockEnabled")}</p>
              <p className="text-xs text-[var(--muted)]">{t("eb.wakeLockEnabledDesc")}</p>
            </div>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.wakeLockEnabled ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.wakeLockEnabled && "translate-x-4")} /></span>
        </button>
        {exam.lockdown?.wakeLockEnabled && (
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs font-medium">{t("eb.wakeLockFailureAction")}</label>
              <select className="input mt-1 h-9 w-full text-sm" value={exam.lockdown?.wakeLockFailureAction ?? "warn"}
                onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, wakeLockFailureAction: e.target.value as LockdownConfig["wakeLockFailureAction"] } })}>
                <option value="continue">{t("eb.wakeLockFailureContinue")}</option>
                <option value="warn">{t("eb.wakeLockFailureWarn")}</option>
                <option value="notify_invigilator">{t("eb.wakeLockFailureNotify")}</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium">{t("eb.wakeLockResumeAction")}</label>
              <select className="input mt-1 h-9 w-full text-sm" value={exam.lockdown?.wakeLockResumeAction ?? "continue"}
                onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, wakeLockResumeAction: e.target.value as LockdownConfig["wakeLockResumeAction"] } })}>
                <option value="continue">{t("eb.wakeLockResumeContinue")}</option>
                <option value="pause">{t("eb.wakeLockResumePause")}</option>
                <option value="auto_submit">{t("eb.wakeLockResumeAutoSubmit")}</option>
                <option value="flag">{t("eb.wakeLockResumeFlag")}</option>
              </select>
            </div>
            <p className="sm:col-span-2 text-xs text-[var(--muted)]">{t("eb.wakeLockResumeHint")}</p>
          </div>
        )}
      </div>
    </div>
  );
}

const CALCULATOR_TYPE_OPTIONS: { value: NonNullable<LockdownConfig["calculatorType"]>; labelKey: string }[] = [
  { value: "basic", labelKey: "eb.calculatorTypeBasic" },
  { value: "scientific", labelKey: "eb.calculatorTypeScientific" },
];
const CALCULATOR_POSITION_OPTIONS: { value: NonNullable<LockdownConfig["calculatorPosition"]>; labelKey: string }[] = [
  { value: "floating", labelKey: "eb.calculatorPositionFloating" },
  { value: "sidebar", labelKey: "eb.calculatorPositionSidebar" },
];
const CALCULATOR_TOGGLES: { key: "calculatorAllowKeyboard" | "calculatorSaveHistory" | "calculatorRememberState"; labelKey: string; descKey: string }[] = [
  { key: "calculatorAllowKeyboard", labelKey: "eb.calculatorAllowKeyboard", descKey: "eb.calculatorAllowKeyboardDesc" },
  { key: "calculatorSaveHistory", labelKey: "eb.calculatorSaveHistory", descKey: "eb.calculatorSaveHistoryDesc" },
  { key: "calculatorRememberState", labelKey: "eb.calculatorRememberState", descKey: "eb.calculatorRememberStateDesc" },
];

function CalculatorPanel({ exam, patchExam }: { exam: Exam; patchExam: (p: Partial<Exam>) => void }) {
  const t = useT();
  return (
    <div className="mt-3 space-y-3">
      <div>
        <label className="text-xs font-medium">{t("eb.calculatorType")}</label>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {CALCULATOR_TYPE_OPTIONS.map((o) => (
            <button key={o.value} onClick={() => patchExam({ lockdown: { ...exam.lockdown, calculatorType: o.value } })}
              className={clsx("rounded-lg border px-2.5 py-1 text-xs transition", (exam.lockdown?.calculatorType ?? "basic") === o.value ? "border-brand-500/50 bg-[color-mix(in oklch, var(--color-brand-500) 12%, transparent)] text-brand-400" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
              {t(o.labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className="text-xs font-medium">{t("eb.calculatorPosition")}</label>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {CALCULATOR_POSITION_OPTIONS.map((o) => (
            <button key={o.value} onClick={() => patchExam({ lockdown: { ...exam.lockdown, calculatorPosition: o.value } })}
              className={clsx("rounded-lg border px-2.5 py-1 text-xs transition", (exam.lockdown?.calculatorPosition ?? "floating") === o.value ? "border-brand-500/50 bg-[color-mix(in oklch, var(--color-brand-500) 12%, transparent)] text-brand-400" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
              {t(o.labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {CALCULATOR_TOGGLES.map(({ key, labelKey, descKey }) => {
          const on = exam.lockdown?.[key] ?? (key !== "calculatorSaveHistory");
          return (
            <button key={key} onClick={() => patchExam({ lockdown: { ...exam.lockdown, [key]: !on } })}
              className={clsx("flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition", on ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
              <div><p className="text-sm font-medium">{t(labelKey)}</p><p className="text-xs text-[var(--muted)]">{t(descKey)}</p></div>
              <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", on ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", on && "translate-x-4")} /></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const RADIUS_OPTIONS = [20, 50, 100, 200, 500, 1000];

function GeofencePanel({ exam, patchExam }: { exam: Exam; patchExam: (p: Partial<Exam>) => void }) {
  const t = useT();
  const centers = exam.lockdown?.geofenceCenters ?? [];
  const [radius, setRadius] = useState(100);
  const [customRadius, setCustomRadius] = useState("");
  const [manualLat, setManualLat] = useState("");
  const [manualLng, setManualLng] = useState("");
  const [manualLabel, setManualLabel] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ label: string; lat: number; lng: number }[]>([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const effectiveRadius = customRadius ? Number(customRadius) || radius : radius;

  const setCenters = (next: GeofenceCenter[]) => patchExam({ lockdown: { ...exam.lockdown, geofenceCenters: next } });
  const addCenter = (lat: number, lng: number, label?: string) => {
    const id = Math.random().toString(36).slice(2, 8);
    setCenters([...centers, { id, label: label?.trim() || `${t("eb.geofenceLocation")} ${centers.length + 1}`, lat, lng, radiusM: effectiveRadius }]);
  };
  const removeCenter = (id: string) => setCenters(centers.filter((c) => c.id !== id));
  const updateCenter = (id: string, partial: Partial<GeofenceCenter>) => setCenters(centers.map((c) => (c.id === id ? { ...c, ...partial } : c)));

  const useCurrentLocation = () => {
    setGeoError(null);
    if (!navigator.geolocation) { setGeoError(t("eb.geoNotSupported")); return; }
    setLocating(true);
    const found = (pos: GeolocationPosition) => { setLocating(false); addCenter(pos.coords.latitude, pos.coords.longitude, t("eb.geofenceCurrentLocation")); };
    navigator.geolocation.getCurrentPosition(
      found,
      (err) => {
        if (err.code === err.PERMISSION_DENIED) { setLocating(false); setGeoError(t("eb.geoPermissionDenied")); return; }
        // GPS timed out or has no fix (common on desktops with no GPS hardware) — retry with
        // low-accuracy mode, which falls back to Wi-Fi/IP-based positioning and is often the
        // only option that actually resolves on a laptop/desktop.
        navigator.geolocation.getCurrentPosition(
          found,
          () => { setLocating(false); setGeoError(t("eb.geoUnavailable")); },
          { enableHighAccuracy: false, timeout: 20_000, maximumAge: 60_000 },
        );
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  const runSearch = async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(searchQuery.trim())}`;
      const r = await fetch(url, { headers: { Accept: "application/json" } });
      const data: { display_name: string; lat: string; lon: string }[] = await r.json();
      setSearchResults(data.map((d) => ({ label: d.display_name, lat: Number(d.lat), lng: Number(d.lon) })));
    } catch { setSearchResults([]); }
    finally { setSearching(false); }
  };

  const addManual = () => {
    const lat = Number(manualLat), lng = Number(manualLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
    addCenter(lat, lng, manualLabel);
    setManualLat(""); setManualLng(""); setManualLabel("");
  };

  return (
    <div className="mt-3 space-y-3">
      <p className="text-xs text-[var(--muted)]">{t("eb.geofenceHint")}</p>

      {/* Radius quick-select */}
      <div>
        <label className="text-xs font-medium">{t("eb.geofenceRadius")}</label>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {RADIUS_OPTIONS.map((r) => (
            <button key={r} onClick={() => { setRadius(r); setCustomRadius(""); }}
              className={clsx("rounded-lg border px-2.5 py-1 text-xs transition", radius === r && !customRadius ? "border-brand-500/50 bg-[color-mix(in oklch, var(--color-brand-500) 12%, transparent)] text-brand-400" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
              {r} m
            </button>
          ))}
          <input className="input h-7 w-24 text-xs" placeholder={t("eb.customRadius")} type="number" min={1} value={customRadius} onChange={(e) => setCustomRadius(e.target.value)} />
        </div>
      </div>

      {/* Map */}
      <div>
        <p className="mb-1 text-xs text-[var(--muted)]">{t("eb.geofenceMapHint")}</p>
        <GeofenceMap centers={centers} onAddAt={(lat, lng) => addCenter(lat, lng)} onMove={(id, lat, lng) => updateCenter(id, { lat, lng })} />
      </div>

      {/* Add via search / current location / manual coords */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label className="text-xs font-medium">{t("eb.geofenceSearchAddress")}</label>
          <div className="mt-1 flex gap-1.5">
            <input className="input h-8 flex-1 text-xs" placeholder={t("eb.geofenceSearchPlaceholder")} value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && runSearch()} />
            <button onClick={runSearch} disabled={searching} className="btn btn-outline h-8 px-2 text-xs">{searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}</button>
          </div>
          {searchResults.length > 0 && (
            <div className="mt-1 max-h-32 space-y-1 overflow-y-auto rounded-lg border border-[var(--border)] p-1.5">
              {searchResults.map((r, i) => (
                <button key={i} onClick={() => { addCenter(r.lat, r.lng, r.label.split(",")[0]); setSearchResults([]); setSearchQuery(""); }}
                  className="block w-full truncate rounded-md px-2 py-1 text-left text-xs hover:bg-[var(--card-2)]">
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="text-xs font-medium">{t("eb.geofenceManualCoords")}</label>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <input className="input h-8 w-24 text-xs" placeholder={t("eb.geofenceLabel")} value={manualLabel} onChange={(e) => setManualLabel(e.target.value)} />
            <input className="input h-8 w-20 text-xs" placeholder="Lat" value={manualLat} onChange={(e) => setManualLat(e.target.value)} />
            <input className="input h-8 w-20 text-xs" placeholder="Lng" value={manualLng} onChange={(e) => setManualLng(e.target.value)} />
            <button onClick={addManual} className="btn btn-outline h-8 px-2 text-xs"><Plus className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      </div>

      <button onClick={useCurrentLocation} disabled={locating} className="btn btn-outline h-8 text-xs">
        {locating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />} {t("eb.geofenceUseCurrentLocation")}
      </button>
      {geoError && <p className="text-xs text-rose-500">{geoError}</p>}

      {/* List of approved centres */}
      <div>
        <label className="text-xs font-medium">{t("eb.geofenceApprovedLocations")} ({centers.length})</label>
        {centers.length === 0 ? (
          <p className="mt-1 flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-500"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t("eb.geofenceNoLocations")}</p>
        ) : (
          <div className="mt-1.5 space-y-1.5">
            {centers.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-2">
                <Navigation className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                <input className="input h-7 flex-1 min-w-[100px] text-xs" value={c.label} onChange={(e) => updateCenter(c.id, { label: e.target.value })} />
                <span className="text-xs text-[var(--muted)]">{c.lat.toFixed(5)}, {c.lng.toFixed(5)}</span>
                <select className="input h-7 w-20 text-xs" value={RADIUS_OPTIONS.includes(c.radiusM) ? c.radiusM : "custom"}
                  onChange={(e) => e.target.value !== "custom" && updateCenter(c.id, { radiusM: Number(e.target.value) })}>
                  {RADIUS_OPTIONS.map((r) => <option key={r} value={r}>{r} m</option>)}
                  <option value="custom">{c.radiusM} m</option>
                </select>
                <button onClick={() => removeCenter(c.id)} className="text-[var(--muted)] hover:text-rose-500"><X className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Minimum GPS accuracy */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3 text-sm">
        <Crosshair className="h-4 w-4 text-amber-500" /> {t("eb.geofenceMinAccuracy")}
        <input type="number" min={1} className="input h-8 w-16" value={exam.lockdown?.geofenceMinAccuracyM ?? 20}
          onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, geofenceMinAccuracyM: Number(e.target.value) } })} />
        {t("eb.geofenceMeters")}
      </div>

      {/* Continuous monitoring (Phase 2) — re-check location during the exam, not just at entry */}
      <div className="border-t border-[var(--border)] pt-3">
        <button onClick={() => patchExam({ lockdown: { ...exam.lockdown, geofenceContinuousMonitoring: !exam.lockdown?.geofenceContinuousMonitoring } })}
          className={clsx("flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.lockdown?.geofenceContinuousMonitoring ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-[var(--muted)]" />
            <div>
              <p className="text-sm font-medium">{t("eb.geofenceContinuous")}</p>
              <p className="text-xs text-[var(--muted)]">{t("eb.geofenceContinuousDesc")}</p>
            </div>
          </div>
          <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.lockdown?.geofenceContinuousMonitoring ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.lockdown?.geofenceContinuousMonitoring && "translate-x-4")} /></span>
        </button>

        {exam.lockdown?.geofenceContinuousMonitoring && (
          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="text-xs font-medium">{t("eb.geofenceCheckInterval")}</label>
                <div className="mt-1 flex items-center gap-1.5">
                  <input type="number" min={20} className="input h-8 w-20 text-xs" value={exam.lockdown?.geofenceCheckIntervalSec ?? 60}
                    onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, geofenceCheckIntervalSec: Math.max(20, Number(e.target.value)) } })} />
                  <span className="text-xs text-[var(--muted)]">{t("eb.geofenceSeconds")}</span>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium">{t("eb.geofenceGracePeriod")}</label>
                <div className="mt-1 flex items-center gap-1.5">
                  <input type="number" min={0} className="input h-8 w-20 text-xs" value={exam.lockdown?.geofenceGraceSeconds ?? 120}
                    onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, geofenceGraceSeconds: Math.max(0, Number(e.target.value)) } })} />
                  <span className="text-xs text-[var(--muted)]">{t("eb.geofenceSeconds")}</span>
                </div>
              </div>
            </div>

            <div>
              <label className="text-xs font-medium">{t("eb.geofenceExitPolicy")}</label>
              <select className="input mt-1 h-9 w-full text-sm" value={exam.lockdown?.geofenceExitPolicy ?? "warn"}
                onChange={(e) => patchExam({ lockdown: { ...exam.lockdown, geofenceExitPolicy: e.target.value as LockdownConfig["geofenceExitPolicy"] } })}>
                <option value="warn">{t("eb.geofencePolicyWarn")}</option>
                <option value="pause">{t("eb.geofencePolicyPause")}</option>
                <option value="lock">{t("eb.geofencePolicyLock")}</option>
                <option value="auto_submit">{t("eb.geofencePolicyAutoSubmit")}</option>
                <option value="terminate">{t("eb.geofencePolicyTerminate")}</option>
              </select>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {{
                  warn: t("eb.geofencePolicyWarnDesc"),
                  pause: t("eb.geofencePolicyPauseDesc"),
                  lock: t("eb.geofencePolicyLockDesc"),
                  auto_submit: t("eb.geofencePolicyAutoSubmitDesc"),
                  terminate: t("eb.geofencePolicyTerminateDesc"),
                }[exam.lockdown?.geofenceExitPolicy ?? "warn"]}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────── Shared helpers ─────────────────────────── */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</span>
      {children}
    </label>
  );
}

const CODE_LANGS = ["python", "javascript", "typescript", "c", "cpp", "java", "go", "ruby", "php", "rust", "csharp", "html", "css"] as const;
const CODE_LANG_LABEL: Record<string, string> = {
  python: "Python", javascript: "JavaScript", typescript: "TypeScript", c: "C", cpp: "C++",
  java: "Java", go: "Go", ruby: "Ruby", php: "PHP", rust: "Rust", csharp: "C#",
  html: "HTML", css: "CSS",
};

function CodeQuestionFields({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const lang = q.codeLanguage ?? "python";
  const isMarkup = lang === "html" || lang === "css";
  const tests = q.testCases ?? [];
  const setTest = (i: number, key: "input" | "expected", val: string) => patch({ testCases: tests.map((tc, idx) => (idx === i ? { ...tc, [key]: val } : tc)) });
  return (
    <div className="space-y-3 rounded-lg border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.language")}</span>
        <select className="input h-8 w-auto" value={lang} onChange={(e) => patch({ codeLanguage: e.target.value })}>
          {CODE_LANGS.map((l) => <option key={l} value={l}>{CODE_LANG_LABEL[l]}</option>)}
        </select>
      </div>
      <label className="block">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.starterCodeOptional")}</span>
        <textarea className="input mt-1 min-h-[70px] resize-y font-mono text-xs" value={q.starterCode ?? ""} onChange={(e) => patch({ starterCode: e.target.value })} placeholder={t("eb.starterCodePlaceholder")} />
      </label>
      {isMarkup ? (
        <p className="text-xs text-[var(--muted)]">{t("eb.markupGradingHint")}</p>
      ) : (
        <div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.sampleTestCases")}{tests.length > 0 ? ` · ${tests.length}` : ""}</span>
            <button type="button" onClick={() => patch({ testCases: [...tests, { input: "", expected: "" }] })} className="inline-flex items-center gap-1 text-xs text-brand-400 hover:underline"><Plus className="h-3.5 w-3.5" /> {t("eb.testCase")}</button>
          </div>
          {tests.length > 0 && (
            <div className="mt-2 space-y-2">
              {tests.map((tc, i) => (
                <div key={i} className="flex items-start gap-2">
                  <textarea className="input min-h-[38px] flex-1 resize-y font-mono text-xs" value={tc.input} onChange={(e) => setTest(i, "input", e.target.value)} placeholder={t("eb.stdinPlaceholder")} />
                  <textarea className="input min-h-[38px] flex-1 resize-y font-mono text-xs" value={tc.expected} onChange={(e) => setTest(i, "expected", e.target.value)} placeholder={t("eb.expectedStdoutPlaceholder")} />
                  <button type="button" title={t("eb.remove")} onClick={() => patch({ testCases: tests.filter((_, idx) => idx !== i) })} className="mt-1 rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--card-2)] hover:text-[var(--fg)]"><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CoverImageField({ exam, patch }: { exam: Exam; patch: (p: Partial<Exam>) => void }) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 1_000_000) { alert(t("eb.coverImageTooLarge")); return; }
    const r = new FileReader();
    r.onload = () => patch({ coverImage: String(r.result) });
    r.readAsDataURL(file);
    e.target.value = "";
  };
  return (
    <div className="mt-5 flex items-center gap-3">
      {exam.coverImage
        ? <img src={exam.coverImage} alt="" className="h-16 w-28 shrink-0 rounded-md object-cover" />
        : <div className="flex h-16 w-28 shrink-0 items-center justify-center rounded-md border border-dashed border-[var(--border)] text-[var(--muted)]"><ImageIcon className="h-5 w-5" /></div>}
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => ref.current?.click()} className="btn btn-outline h-8 text-xs"><Plus className="h-3.5 w-3.5" /> {exam.coverImage ? t("eb.changeCover") : t("eb.addCoverImage")}</button>
        {exam.coverImage && <button type="button" onClick={() => patch({ coverImage: null })} className="btn btn-ghost h-8 text-xs">{t("eb.remove")}</button>}
        <input ref={ref} type="file" accept="image/*" className="hidden" onChange={pick} />
      </div>
    </div>
  );
}

function BuilderSkeleton() {
  return (
    <div className="flex h-screen flex-col bg-[var(--bg)]">
      <header className="shrink-0 border-b border-[var(--border)] bg-[var(--card)]">
        <div className="flex h-14 items-center justify-between px-6"><Skeleton className="h-5 w-32" /><div className="flex gap-2"><Skeleton className="h-9 w-24 rounded-lg" /><Skeleton className="h-9 w-28 rounded-lg" /></div></div>
      </header>
      <div className="flex flex-1">
        <aside className="w-[300px] shrink-0 border-r border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}
        </aside>
        <main className="flex-1 p-6"><Skeleton className="h-8 w-48" /><Skeleton className="mt-4 h-72 w-full max-w-3xl rounded-2xl" /></main>
      </div>
    </div>
  );
}

/* ─────────────────────── Topic tags ─────────────────────── */
function TagsField({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const [raw, setRaw] = useState("");
  const tags = q.tags ?? [];
  const add = (v: string) => { const cleaned = v.trim(); if (cleaned && !tags.includes(cleaned)) patch({ tags: [...tags, cleaned] }); setRaw(""); };
  return (
    <Field label={t("eb.topicTags")}>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 py-1.5">
        {tags.map((tg) => (
          <span key={tg} className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in oklch, var(--color-brand-500) 14%, transparent)] px-2 py-0.5 text-xs font-medium text-brand-400">
            <Tag className="h-3 w-3" />{tg}
            <button type="button" onClick={() => patch({ tags: tags.filter((x) => x !== tg) })}><X className="h-3 w-3" /></button>
          </span>
        ))}
        <input className="min-w-[120px] flex-1 bg-transparent text-sm outline-none" value={raw} placeholder={t("eb.addTopicPlaceholder")}
          onChange={(e) => setRaw(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(raw); } }}
          onBlur={() => add(raw)} />
      </div>
      <p className="mt-1 text-[11px] text-[var(--muted)]">{t("eb.topicTagsHint")}</p>
    </Field>
  );
}

/* ─────────────────────── Matching editor ─────────────────────── */
function MatchingEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const pairs = q.matchPairs ?? [];
  const set = (i: number, key: "left" | "right", val: string) => patch({ matchPairs: pairs.map((p, idx) => (idx === i ? { ...p, [key]: val } : p)) });
  return (
    <div className="mt-5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.matchingPairs")}</span>
      <p className="mb-2 text-[11px] text-[var(--muted)]">{t("eb.matchingPairsHint")}</p>
      <div className="space-y-2">
        {pairs.map((p, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className="input h-9 flex-1" value={p.left} placeholder={t("eb.promptN", { n: i + 1 })} onChange={(e) => set(i, "left", e.target.value)} />
            <ArrowLeftRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
            <input className="input h-9 flex-1" value={p.right} placeholder={t("eb.matchN", { n: i + 1 })} onChange={(e) => set(i, "right", e.target.value)} />
            <button type="button" onClick={() => patch({ matchPairs: pairs.filter((_, idx) => idx !== i) })} disabled={pairs.length <= 1} className="text-[var(--muted)] hover:text-rose-500 disabled:opacity-30"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => patch({ matchPairs: [...pairs, { left: "", right: "" }] })} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addPair")}</button>
    </div>
  );
}

/* ─────────────────────── Ordering editor ─────────────────────── */
function OrderingEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const seq = q.sequence ?? [];
  const set = (i: number, val: string) => patch({ sequence: seq.map((s, idx) => (idx === i ? val : s)) });
  const move = (i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= seq.length) return; const c = [...seq]; [c[i], c[j]] = [c[j], c[i]]; patch({ sequence: c }); };
  return (
    <div className="mt-5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.itemsInOrder")}</span>
      <p className="mb-2 text-[11px] text-[var(--muted)]">{t("eb.itemsInOrderHint")}</p>
      <div className="space-y-2">
        {seq.map((it, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[var(--card-2)] text-[11px] font-bold text-[var(--muted)]">{i + 1}</span>
            <input className="input h-9 flex-1" value={it} placeholder={t("eb.itemN", { n: i + 1 })} onChange={(e) => set(i, e.target.value)} />
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronUp className="h-4 w-4" /></button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === seq.length - 1} className="rounded p-0.5 text-[var(--muted)] hover:text-[var(--fg)] disabled:opacity-30"><ChevronDown className="h-4 w-4" /></button>
            <button type="button" onClick={() => patch({ sequence: seq.filter((_, idx) => idx !== i) })} disabled={seq.length <= 2} className="text-[var(--muted)] hover:text-rose-500 disabled:opacity-30"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => patch({ sequence: [...seq, ""] })} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addItem")}</button>
    </div>
  );
}

/* ─────────────────────── Cloze (fill-in-the-blank) editor ─────────────────────── */
function ClozeBlankRow({ index, value, onChange, onRemove }: { index: number; value: string[]; onChange: (v: string[]) => void; onRemove: () => void }) {
  const t = useT();
  const [raw, setRaw] = useState(value.join(", "));
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-xs font-semibold text-[var(--muted)]">{t("eb.blankN", { n: index + 1 })}</span>
      <input className="input h-9 flex-1" value={raw} placeholder={t("eb.acceptedAnswersPlaceholder")}
        onChange={(e) => setRaw(e.target.value)}
        onBlur={() => onChange(raw.split(",").map((s) => s.trim()).filter(Boolean))} />
      <button type="button" onClick={onRemove} className="text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
    </div>
  );
}
function ClozeEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const blanks = q.blanks ?? [];
  const detected = (q.prompt.match(/___/g) ?? []).length;
  return (
    <div className="mt-5">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.blanksAcceptedAnswers")}</span>
      <p className="mb-2 text-[11px] text-[var(--muted)]">{t("eb.clozeHint")}</p>
      {detected !== blanks.length && (
        <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-500"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t("eb.clozeMismatch", { detected, n: blanks.length })}</p>
      )}
      <div className="space-y-2">
        {blanks.map((b, i) => (
          <ClozeBlankRow key={i} index={i} value={b}
            onChange={(v) => patch({ blanks: blanks.map((x, idx) => (idx === i ? v : x)) })}
            onRemove={() => patch({ blanks: blanks.filter((_, idx) => idx !== i) })} />
        ))}
      </div>
      <button type="button" onClick={() => patch({ blanks: [...blanks, [""]] })} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addBlank")}</button>
    </div>
  );
}

/* ─────────────────────── Parameterized editor ─────────────────────── */
function ParameterizedEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const vars = q.paramVariables ?? [];
  const setVar = (i: number, key: "name" | "min" | "max" | "decimals", val: string) =>
    patch({ paramVariables: vars.map((v, idx) => (idx === i ? { ...v, [key]: key === "name" ? val : Number(val) || 0 } : v)) });
  const addVar = () => patch({ paramVariables: [...vars, { name: "", min: 1, max: 10, decimals: 0 }] });
  const removeVar = (i: number) => patch({ paramVariables: vars.filter((_, idx) => idx !== i) });

  // Live preview from mid-range sample values.
  const sample: Record<string, number> = {};
  for (const v of vars) {
    if (!v.name) continue;
    const f = Math.pow(10, Math.max(0, v.decimals | 0));
    sample[v.name] = Math.round(((v.min + v.max) / 2) * f) / f;
  }
  const previewPrompt = q.prompt.replace(/\{(\w+)\}/g, (m, n) => (n in sample ? String(sample[n]) : m));
  const previewAnswer = q.paramFormula ? tryEvalExpr(q.paramFormula, sample) : null;

  return (
    <div className="mt-5 space-y-4">
      <div>
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.variables")}</span>
        <p className="mb-2 text-[11px] text-[var(--muted)]">{t("eb.variablesHint")}</p>
        <div className="space-y-2">
          {vars.map((v, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <label className="text-[11px] text-[var(--muted)]">{t("eb.varName")}<input className="input mt-1 h-9 w-24" value={v.name} placeholder="d" onChange={(e) => setVar(i, "name", e.target.value)} /></label>
              <label className="text-[11px] text-[var(--muted)]">{t("eb.varMin")}<input className="input mt-1 h-9 w-24" type="number" step="any" value={v.min} onChange={(e) => setVar(i, "min", e.target.value)} /></label>
              <label className="text-[11px] text-[var(--muted)]">{t("eb.varMax")}<input className="input mt-1 h-9 w-24" type="number" step="any" value={v.max} onChange={(e) => setVar(i, "max", e.target.value)} /></label>
              <label className="text-[11px] text-[var(--muted)]">{t("eb.varDecimals")}<input className="input mt-1 h-9 w-20" type="number" min={0} value={v.decimals} onChange={(e) => setVar(i, "decimals", e.target.value)} /></label>
              <button type="button" onClick={() => removeVar(i)} className="mb-1.5 text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={addVar} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addVariable")}</button>
      </div>

      <Field label={t("eb.answerFormula")}>
        <input className="input h-10" value={q.paramFormula ?? ""} placeholder={t("eb.egFormula")} onChange={(e) => patch({ paramFormula: e.target.value })} />
      </Field>
      <p className="-mt-2 text-[11px] text-[var(--muted)]">{t("eb.formulaHint")}</p>

      <Field label={t("eb.tolerance")}>
        <input className="input h-10 w-32" type="number" min={0} step="any" value={q.paramTolerance ?? 0} onChange={(e) => patch({ paramTolerance: Math.max(0, Number(e.target.value) || 0) })} />
      </Field>

      {vars.length > 0 && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card-2)] p-3 text-xs">
          <p className="font-semibold text-[var(--muted)]">{t("eb.previewSampleValues")}</p>
          <p className="mt-1">{previewPrompt || <span className="text-[var(--muted)]">{t("eb.addPromptWithMarkers")}</span>}</p>
          <p className="mt-1 text-[var(--muted)]">{t("eb.correctAnswerLabel")} <span className="font-semibold text-emerald-400">{previewAnswer == null ? t("eb.checkFormula") : String(Math.round(previewAnswer * 1e6) / 1e6)}</span></p>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────── Hotspot editor ─────────────────────── */
function HotspotEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const hotspots = q.hotspots ?? [];
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    if (file.size > 2_000_000) { alert(t("eb.imageTooLarge")); return; }
    const r = new FileReader();
    r.onload = () => patch({ imageUrl: String(r.result) });
    r.readAsDataURL(file);
  };
  const toPct = (cx: number, cy: number) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: clamp(((cx - r.left) / r.width) * 100), y: clamp(((cy - r.top) / r.height) * 100) };
  };
  const onDown = (e: React.MouseEvent) => { if (!q.imageUrl) return; const p = toPct(e.clientX, e.clientY); startRef.current = p; setDraft({ x: p.x, y: p.y, w: 0, h: 0 }); };
  const onMove = (e: React.MouseEvent) => { if (!startRef.current) return; const p = toPct(e.clientX, e.clientY); const s = startRef.current; setDraft({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) }); };
  const onUp = () => { if (draft && draft.w > 1.5 && draft.h > 1.5) patch({ hotspots: [...hotspots, { x: Math.round(draft.x), y: Math.round(draft.y), w: Math.round(draft.w), h: Math.round(draft.h) }] }); startRef.current = null; setDraft(null); };
  return (
    <div className="mt-5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.imageAndRegions")}</span>
        <button type="button" onClick={() => fileRef.current?.click()} className="btn btn-outline h-8 text-xs"><ImageIcon className="h-3.5 w-3.5" /> {q.imageUrl ? t("eb.changeImage") : t("eb.uploadImage")}</button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pick} />
      </div>
      <p className="mb-2 mt-1 text-[11px] text-[var(--muted)]">{t("eb.hotspotHint")}</p>
      {q.imageUrl ? (
        <div ref={boxRef} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}
          className="relative inline-block max-w-full cursor-crosshair select-none overflow-hidden rounded-lg border border-[var(--border)]">
          <img src={q.imageUrl} alt="" draggable={false} className="block max-h-[360px] max-w-full" />
          {hotspots.map((r, i) => (
            <div key={i} className="group absolute border-2 border-emerald-500 bg-emerald-500/20" style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` }}>
              <button type="button" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); patch({ hotspots: hotspots.filter((_, idx) => idx !== i) }); }}
                className="absolute -right-2 -top-2 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-white"><X className="h-2.5 w-2.5" /></button>
            </div>
          ))}
          {draft && <div className="absolute border-2 border-dashed border-emerald-400 bg-emerald-400/10" style={{ left: `${draft.x}%`, top: `${draft.y}%`, width: `${draft.w}%`, height: `${draft.h}%` }} />}
        </div>
      ) : (
        <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-sm text-[var(--muted)]">{t("eb.uploadImageToMark")}</div>
      )}
      {q.imageUrl && <p className="mt-1.5 text-[11px] text-[var(--muted)]">{t("eb.regionsMarked", { n: hotspots.length })}</p>}
    </div>
  );
}

/** MCQ / multi_select / true_false options list. Extracted out of QuestionEditor
 *  so media_comprehension can reuse it verbatim when answerFormat is one of these. */
function ChoiceOptionsEditor({ q, patch, shuffleOptions, onShuffleOptionsChange }: {
  q: Question; patch: (p: Partial<Question>) => void; shuffleOptions: boolean; onShuffleOptionsChange: (v: boolean) => void;
}) {
  const t = useT();
  const options = q.options ?? [];
  const isTF = q.type === "true_false";
  const isMulti = q.type === "multi_select";
  const editOption = (i: number, value: string) => {
    const next = [...options];
    const old = next[i]; next[i] = value;
    const p: Partial<Question> = { options: next };
    if (q.correctAnswer === old) p.correctAnswer = value;
    if ((q.correctAnswers ?? []).includes(old)) p.correctAnswers = (q.correctAnswers ?? []).map((x) => (x === old ? value : x));
    patch(p);
  };
  const addOption = () => patch({ options: [...options, `Option ${options.length + 1}`] });
  const removeOption = (i: number) => {
    const removed = options[i];
    const p: Partial<Question> = { options: options.filter((_, idx) => idx !== i) };
    if (q.correctAnswer === removed) p.correctAnswer = "";
    if ((q.correctAnswers ?? []).includes(removed)) p.correctAnswers = (q.correctAnswers ?? []).filter((x) => x !== removed);
    patch(p);
  };
  const markCorrect = (value: string) => patch({ correctAnswer: value });
  const toggleMultiCorrect = (value: string) => {
    const cur = q.correctAnswers ?? [];
    patch({ correctAnswers: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] });
  };
  return (
    <div className="mt-5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.answerOptions")}</span>
        <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
          <input type="checkbox" className="h-3.5 w-3.5 accent-brand-500" checked={shuffleOptions} onChange={(e) => onShuffleOptionsChange(e.target.checked)} />
          {t("eb.shuffleOptionsLabel")}
        </label>
      </div>
      <div className="mt-2 space-y-2">
        {options.map((opt, i) => {
          const correct = isMulti ? (q.correctAnswers ?? []).includes(opt) && opt !== "" : q.correctAnswer === opt && opt !== "";
          return (
            <div key={i} className={clsx("flex items-center gap-2 rounded-lg border px-2.5 py-2 transition",
              correct ? "border-emerald-500/50 bg-emerald-500/[0.07]" : "border-[var(--border)]")}>
              <GripVertical className="h-4 w-4 shrink-0 text-[var(--border)]" />
              <button type="button" title={correct ? t("eb.correctAnswerTag") : t("eb.markAsCorrect")} onClick={() => (isMulti ? toggleMultiCorrect(opt) : markCorrect(opt))} className="shrink-0">
                {isMulti
                  ? (correct ? <span className="flex h-5 w-5 items-center justify-center rounded bg-emerald-500 text-white"><Check className="h-3.5 w-3.5" /></span> : <Square className="h-5 w-5 text-[var(--muted)] hover:text-brand-400" />)
                  : (correct ? <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white"><Check className="h-3.5 w-3.5" /></span> : <CircleDot className="h-5 w-5 text-[var(--muted)] hover:text-brand-400" />)}
              </button>
              {isTF
                ? <span className="flex-1 text-sm capitalize">{opt}</span>
                : <input className="flex-1 bg-transparent text-sm outline-none" value={opt} onChange={(e) => editOption(i, e.target.value)} placeholder={t("eb.optionPlaceholder", { n: i + 1 })} />}
              {correct && <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold text-emerald-500">{t("eb.correctBadge")}</span>}
              {!isTF && options.length > 2 && (
                <button type="button" onClick={() => removeOption(i)} className="shrink-0 text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
              )}
            </div>
          );
        })}
      </div>
      {(q.type === "mcq" || q.type === "multi_select") && (
        <button type="button" onClick={addOption} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addOption")}</button>
      )}
      {q.type === "multi_select" && <p className="mt-1.5 text-[11px] text-[var(--muted)]">{t("eb.multiSelectHint")}</p>}
    </div>
  );
}

function ShortAnswerEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  const [acceptedRaw, setAcceptedRaw] = useState((q.acceptedAnswers ?? []).join(", "));
  return (
    <div className="mt-5 space-y-3">
      <Field label={t("eb.primaryAcceptedAnswer")}>
        <input className="input h-10" value={q.correctAnswer} placeholder={t("eb.egPlagiarism")} onChange={(e) => patch({ correctAnswer: e.target.value })} />
      </Field>
      <Field label={t("eb.alsoAccept")}>
        <input className="input h-10" value={acceptedRaw} placeholder={t("eb.egPlagiarizing")}
          onChange={(e) => { setAcceptedRaw(e.target.value); patch({ acceptedAnswers: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) }); }} />
      </Field>
      <p className="text-[11px] text-[var(--muted)]">{t("eb.shortAnswerHint")}</p>
    </div>
  );
}

function NumericAnswerEditor({ q, patch }: { q: Question; patch: (p: Partial<Question>) => void }) {
  const t = useT();
  return (
    <div className="mt-5 flex flex-wrap items-end gap-3">
      <Field label={t("eb.correctValueAutoGraded")}><input className="input h-10 w-40" type="number" step="any" value={q.correctAnswer} placeholder={t("eb.egNumeric")} onChange={(e) => patch({ correctAnswer: e.target.value })} /></Field>
      <Field label={t("eb.tolerance")}><input className="input h-10 w-32" type="number" min={0} step="any" value={q.tolerance ?? 0} onChange={(e) => patch({ tolerance: Math.max(0, Number(e.target.value) || 0) })} /></Field>
      <span className="pb-2.5 text-[11px] text-[var(--muted)]">{t("eb.toleranceHint")}</span>
    </div>
  );
}

const MEDIA_KIND_META: { value: NonNullable<Question["mediaKind"]>; labelKey: string; accept: string; upload: "image" | "audio" | "video" | "pdf" | null }[] = [
  { value: "audio", labelKey: "eb.mediaKindAudio", accept: "audio/mpeg,audio/wav,audio/aac,audio/ogg,audio/mp3", upload: "audio" },
  { value: "video", labelKey: "eb.mediaKindVideo", accept: "video/mp4,video/webm,video/quicktime", upload: "video" },
  { value: "image", labelKey: "eb.mediaKindImage", accept: "image/png,image/jpeg,image/gif,image/webp", upload: "image" },
  { value: "pdf", labelKey: "eb.mediaKindPdf", accept: "application/pdf", upload: "pdf" },
  { value: "passage", labelKey: "eb.mediaKindPassage", accept: "", upload: null },
];
const ANSWER_FORMAT_OPTIONS: NonNullable<Question["answerFormat"]>[] = ["mcq", "multi_select", "short", "numeric", "essay", "matching", "cloze"];

/** Editor for the media_comprehension type — stimulus (upload/link/passage) +
 *  playback config + answer format, then delegates the answer-key UI to the
 *  same editor components every native type already uses. */
function MediaComprehensionEditor({ q, patch, examId, allQuestions, shuffleOptions, onShuffleOptionsChange, patchQuestionById }: {
  q: Question; patch: (p: Partial<Question>) => void; examId: string; allQuestions: Question[];
  shuffleOptions: boolean; onShuffleOptionsChange: (v: boolean) => void;
  patchQuestionById: (id: string, p: Partial<Question>) => void;
}) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const kind = q.mediaKind ?? "audio";
  const meta = MEDIA_KIND_META.find((m) => m.value === kind)!;
  const cfg = q.mediaConfig ?? {};

  const otherPassageQuestions = allQuestions.filter((o) => o.id !== q.id && o.type === "media_comprehension" && o.mediaKind === "passage" && o.passageText?.trim());

  const upload = (file: File) => {
    if (!meta.upload) return;
    setUploadErr(null);
    setUploading(true);
    const r = new FileReader();
    r.onload = async () => {
      try {
        const { id } = await api.post<{ id: string }>("/admin/media", { kind: meta.upload, examId, data: String(r.result) });
        patch({ mediaAssetIds: [...(q.mediaAssetIds ?? []), id] });
      } catch (e) { setUploadErr((e as Error).message); }
      finally { setUploading(false); }
    };
    r.onerror = () => { setUploadErr(t("eb.mediaUploadFailed")); setUploading(false); };
    r.readAsDataURL(file);
  };
  const pickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    files.forEach(upload);
  };
  const removeAsset = (id: string) => patch({ mediaAssetIds: (q.mediaAssetIds ?? []).filter((a) => a !== id) });

  const patchConfig = (p: Partial<NonNullable<Question["mediaConfig"]>>) => patch({ mediaConfig: { ...cfg, ...p } });

  return (
    <div className="mt-5 space-y-4">
      {/* Stimulus kind */}
      <div>
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.mediaKindLabel")}</span>
        <div className="flex flex-wrap gap-1.5">
          {MEDIA_KIND_META.map((m) => (
            <button key={m.value} type="button" onClick={() => patch({ mediaKind: m.value, mediaAssetIds: [] })}
              className={clsx("rounded-lg border px-3 py-1.5 text-sm font-medium", kind === m.value ? "border-brand-500/50 bg-[color-mix(in oklch, var(--color-brand-500) 10%, transparent)] text-brand-400" : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]")}>
              {t(m.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* Stimulus source */}
      {kind === "passage" ? (
        <div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.passageText")}</span>
            {otherPassageQuestions.length > 0 && (
              <label className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
                {t("eb.orShareExisting")}
                <select className="input h-7 w-auto text-xs" value={q.passageGroupId ?? ""} onChange={(e) => {
                  const owner = otherPassageQuestions.find((o) => o.id === e.target.value || o.passageGroupId === e.target.value);
                  if (owner) {
                    // Stamp the group id onto both sides — the owner may not have
                    // one yet if this is the first time its passage is being shared.
                    const groupId = owner.passageGroupId ?? owner.id;
                    if (!owner.passageGroupId) patchQuestionById(owner.id, { passageGroupId: groupId });
                    patch({ passageGroupId: groupId, passageText: undefined });
                  } else patch({ passageGroupId: undefined });
                }}>
                  <option value="">{t("eb.newPassage")}</option>
                  {otherPassageQuestions.map((o) => <option key={o.id} value={o.passageGroupId ?? o.id}>{(o.passageText ?? "").slice(0, 40)}…</option>)}
                </select>
              </label>
            )}
          </div>
          {q.passageGroupId ? (
            <p className="mt-1.5 rounded-lg border border-dashed border-[var(--border)] px-3 py-2.5 text-xs text-[var(--muted)]">{t("eb.sharesPassageHint")}</p>
          ) : (
            <textarea className="input mt-1.5 min-h-[140px] w-full resize-y text-sm" value={q.passageText ?? ""}
              placeholder={t("eb.passagePlaceholder")} onChange={(e) => patch({ passageText: e.target.value })} />
          )}
        </div>
      ) : (
        <div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t(meta.labelKey)}</span>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className="btn btn-outline h-8 text-xs disabled:opacity-50">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {t("eb.uploadFile")}
            </button>
            <input ref={fileRef} type="file" accept={meta.accept} multiple={kind === "image"} className="hidden" onChange={pickFiles} />
          </div>
          {uploadErr && <p className="mt-1 text-xs text-rose-400">{uploadErr}</p>}
          {(q.mediaAssetIds ?? []).length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {(q.mediaAssetIds ?? []).map((id) => (
                <li key={id} className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2 text-xs">
                  <span className="truncate text-[var(--muted)]">{id}</span>
                  <button type="button" onClick={() => removeAsset(id)} className="shrink-0 text-[var(--muted)] hover:text-rose-500"><X className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex items-center gap-2">
            <LinkIcon className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
            <input className="input h-8 flex-1 text-xs" placeholder={t("eb.orExternalUrl")} value={q.mediaExternalUrl ?? ""} onChange={(e) => patch({ mediaExternalUrl: e.target.value })} />
          </div>
          {kind !== "image" && <p className="mt-1 text-[11px] text-[var(--muted)]">{t("eb.externalUrlHint")}</p>}
        </div>
      )}

      {/* Playback config */}
      {(kind === "audio" || kind === "video") && (
        <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--border)] p-3 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-3.5 w-3.5 accent-brand-500" checked={cfg.allowSeek !== false} onChange={(e) => patchConfig({ allowSeek: e.target.checked })} /> {t("eb.mediaAllowSeek")}</label>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-3.5 w-3.5 accent-brand-500" checked={!!cfg.autoplay} onChange={(e) => patchConfig({ autoplay: e.target.checked })} /> {t("eb.mediaAutoplay")}</label>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-3.5 w-3.5 accent-brand-500" checked={cfg.preventDownload !== false} onChange={(e) => patchConfig({ preventDownload: e.target.checked })} /> {t("eb.mediaPreventDownload")}</label>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-3.5 w-3.5 accent-brand-500" checked={!!cfg.playbackSpeedControl} onChange={(e) => patchConfig({ playbackSpeedControl: e.target.checked })} /> {t("eb.mediaSpeedControl")}</label>
          <label className="flex items-center gap-2 text-xs">{t("eb.mediaReplayLimit")}
            <input type="number" min={0} className="input h-7 w-16 text-xs" value={cfg.replayLimit ?? 0} onChange={(e) => patchConfig({ replayLimit: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="flex items-center gap-2 text-xs">{t("eb.mediaCountdown")}
            <input type="number" min={0} max={30} className="input h-7 w-16 text-xs" value={cfg.countdownSeconds ?? 0} onChange={(e) => patchConfig({ countdownSeconds: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })} />
          </label>
        </div>
      )}

      {/* Preview */}
      {(kind !== "passage" ? ((q.mediaAssetIds ?? []).length > 0 || q.mediaExternalUrl) : true) && (
        <div>
          <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.preview")}</span>
          <MediaStimulus
            mediaKind={kind}
            mediaUrls={(q.mediaAssetIds ?? []).map((id) => `/api/admin/media/${id}`)}
            mediaExternalUrl={q.mediaExternalUrl}
            mediaConfig={q.mediaConfig}
            passageText={q.passageGroupId ? allQuestions.find((o) => o.passageGroupId === q.passageGroupId && o.passageText)?.passageText : q.passageText}
          />
        </div>
      )}

      {/* Answer format */}
      <div>
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.answerFormatLabel")}</span>
        <select className="input h-10" value={q.answerFormat ?? "mcq"} onChange={(e) => patch({ answerFormat: e.target.value as Question["answerFormat"] })}>
          {ANSWER_FORMAT_OPTIONS.map((f) => <option key={f} value={f}>{t(TYPE_META[f].shortKey)}</option>)}
        </select>
      </div>

      {/* Delegate to the same editor every native type already uses */}
      {(q.answerFormat === "mcq" || q.answerFormat === "multi_select") ? (
        <ChoiceOptionsEditor q={{ ...q, type: q.answerFormat }} patch={patch} shuffleOptions={shuffleOptions} onShuffleOptionsChange={onShuffleOptionsChange} />
      ) : q.answerFormat === "short" ? (
        <ShortAnswerEditor q={q} patch={patch} />
      ) : q.answerFormat === "numeric" ? (
        <NumericAnswerEditor q={q} patch={patch} />
      ) : q.answerFormat === "matching" ? (
        <MatchingEditor q={q} patch={patch} />
      ) : q.answerFormat === "cloze" ? (
        <ClozeEditor q={q} patch={patch} />
      ) : (
        <p className="rounded-lg border border-dashed border-[var(--border)] px-3 py-3 text-sm text-[var(--muted)]">{t("eb.essayDesc")} {t("eb.gradedManually")}</p>
      )}
    </div>
  );
}

/* ─────────────────────── Exam blueprint ─────────────────────── */
function BlueprintEditor({ exam, questions, patchExam }: { exam: Exam; questions: Question[]; patchExam: (p: Partial<Exam>) => void }) {
  const t = useT();
  const bp = exam.blueprint ?? [];
  const allTags = [...new Set(questions.flatMap((q) => q.tags ?? []))].sort();
  const set = (i: number, key: "tag" | "count", val: string | number) => patchExam({ blueprint: bp.map((r, idx) => (idx === i ? { ...r, [key]: val } : r)) });
  const total = bp.reduce((s, r) => s + (r.count || 0), 0);
  return (
    <div className="card rounded-2xl p-6">
      <div className="flex items-center gap-2 text-sm font-bold"><ListChecks className="h-4 w-4 text-brand-400" /> {t("eb.examBlueprint")}</div>
      <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.examBlueprintHint")}</p>
      {allTags.length === 0 ? (
        <p className="mt-3 text-xs text-[var(--muted)]">{t("eb.tagQuestionsFirst")}</p>
      ) : (
        <>
          <div className="mt-3 space-y-2">
            {bp.map((r, i) => {
              const avail = questions.filter((q) => (q.tags ?? []).some((tag) => tag.toLowerCase() === r.tag.toLowerCase())).length;
              return (
                <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <Shuffle className="h-4 w-4 text-[var(--muted)]" /> {t("eb.draw")}
                  <input type="number" min={1} className="input h-8 w-16" value={r.count} onChange={(e) => set(i, "count", Math.max(1, Number(e.target.value) || 1))} /> {t("eb.from")}
                  <select className="input h-8 w-auto" value={r.tag} onChange={(e) => set(i, "tag", e.target.value)}>
                    {allTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                  </select>
                  <span className={clsx("text-xs", r.count > avail ? "text-amber-500" : "text-[var(--muted)]")}>{t("eb.availableCount", { n: avail })}</span>
                  <button type="button" onClick={() => patchExam({ blueprint: bp.filter((_, idx) => idx !== i) })} className="text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => patchExam({ blueprint: [...bp, { tag: allTags[0], count: 1 }] })} className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline"><Plus className="h-4 w-4" /> {t("eb.addBlueprintRule")}</button>
          {bp.length > 0 && <p className="mt-2 text-xs text-[var(--muted)]">{t("eb.assemblesQuestions", { n: total })}{exam.shuffleQuestions === false ? "" : t("eb.inShuffledOrder")}.</p>}
        </>
      )}
    </div>
  );
}

/* ─────────────────────── Grading scheme & release ─────────────────────── */
function pad2(n: number) { return String(n).padStart(2, "0"); }
function toLocalInput(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function GradingSchemeCard({ exam, patchExam }: { exam: Exam; patchExam: (p: Partial<Exam>) => void }) {
  const t = useT();
  const scale = exam.gradeScale ?? { mode: "none" as const, value: 0 };
  const bands = exam.gradeBands ?? [];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const setBand = (i: number, key: "label" | "min", val: string | number) => patchExam({ gradeBands: bands.map((b, idx) => (idx === i ? { ...b, [key]: val } : b)) });
  const recompute = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.post<{ updated: number }>(`/admin/exams/${exam.id}/recompute-results`); setMsg(t("eb.reappliedResults", { n: r.updated })); }
    catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="card rounded-2xl p-6">
      <div className="flex items-center gap-2 text-sm font-bold"><Target className="h-4 w-4 text-brand-400" /> {t("eb.gradingSchemeRelease")}</div>
      <p className="mt-0.5 text-xs text-[var(--muted)]">{t("eb.gradingSchemeReleaseHint")}</p>

      {/* Curve */}
      <div className="mt-4">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.scoreCurve")}</span>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
          <select className="input h-9 w-auto" value={scale.mode} onChange={(e) => patchExam({ gradeScale: { mode: e.target.value as "none" | "add" | "multiply", value: scale.value } })}>
            <option value="none">{t("eb.noCurve")}</option>
            <option value="add">{t("eb.addPoints")}</option>
            <option value="multiply">{t("eb.multiplyByFactor")}</option>
          </select>
          {scale.mode !== "none" && (
            <>
              <input type="number" step={scale.mode === "multiply" ? 0.05 : 1} className="input h-9 w-24" value={scale.value}
                onChange={(e) => patchExam({ gradeScale: { mode: scale.mode, value: Number(e.target.value) || 0 } })} />
              <span className="text-xs text-[var(--muted)]">{scale.mode === "add" ? t("eb.pointsAddedHint") : t("eb.multiplyHint")}</span>
            </>
          )}
        </div>
      </div>

      {/* Letter boundaries */}
      <div className="mt-5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.gradeBoundaries")}{bands.length ? ` · ${bands.length}` : ""}</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => patchExam({ gradeBands: DEFAULT_GRADE_BANDS.map((b) => ({ ...b })) })} className="text-xs text-[var(--muted)] hover:text-brand-400">{t("eb.useDefaultAF")}</button>
            <button type="button" onClick={() => patchExam({ gradeBands: [...bands, { label: "", min: 0 }] })} className="inline-flex items-center gap-1 text-xs text-brand-400 hover:underline"><Plus className="h-3.5 w-3.5" /> {t("eb.band")}</button>
          </div>
        </div>
        {bands.length === 0 ? (
          <p className="mt-1.5 text-[11px] text-[var(--muted)]">{t("eb.noLetterGrades")}</p>
        ) : (
          <div className="mt-2 space-y-1.5">
            {bands.map((b, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <input className="input h-8 w-20" value={b.label} placeholder="A" maxLength={8} onChange={(e) => setBand(i, "label", e.target.value)} />
                <span className="text-xs text-[var(--muted)]">{t("eb.whenScoreGte")}</span>
                <input type="number" min={0} max={100} className="input h-8 w-20" value={b.min} onChange={(e) => setBand(i, "min", Math.max(0, Math.min(100, Number(e.target.value) || 0)))} />
                <span className="text-xs text-[var(--muted)]">%</span>
                <button type="button" onClick={() => patchExam({ gradeBands: bands.filter((_, idx) => idx !== i) })} className="text-[var(--muted)] hover:text-rose-500"><X className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Scheduled release */}
      <div className="mt-5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{t("eb.scheduledResultRelease")}</span>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
          <input type="datetime-local" className="input h-9 w-auto" value={toLocalInput(exam.resultsReleaseAt)}
            onChange={(e) => patchExam({ resultsReleaseAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
          {exam.resultsReleaseAt && <button type="button" onClick={() => patchExam({ resultsReleaseAt: null })} className="text-xs text-[var(--muted)] hover:text-rose-500">{t("eb.clear")}</button>}
        </div>
        <p className="mt-1 text-[11px] text-[var(--muted)]">
          {exam.resultsReleaseAt
            ? t("eb.releaseHeldHint")
            : exam.availableUntil
              ? t("eb.releaseAutoHint", { date: new Date(exam.availableUntil).toLocaleString() })
              : t("eb.releaseImmediateHint")}
        </p>
      </div>

      {/* Anonymous grading */}
      <button type="button" onClick={() => patchExam({ anonymousGrading: !exam.anonymousGrading })}
        className={clsx("mt-5 flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition", exam.anonymousGrading ? "border-brand-500/40 bg-[color-mix(in oklch, var(--color-brand-500) 8%, transparent)]" : "border-[var(--border)] hover:bg-[var(--card-2)]")}>
        <div><p className="text-sm font-medium">{t("eb.anonymousGrading")}</p><p className="text-xs text-[var(--muted)]">{t("eb.anonymousGradingDesc")}</p></div>
        <span className={clsx("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition", exam.anonymousGrading ? "bg-brand-500" : "bg-[var(--border)]")}><span className={clsx("h-4 w-4 rounded-full bg-white transition", exam.anonymousGrading && "translate-x-4")} /></span>
      </button>

      {/* Apply to existing */}
      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-4">
        <button type="button" onClick={recompute} disabled={busy} className="btn btn-outline h-9 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("eb.applySchemeExisting")}
        </button>
        {msg && <span className="text-xs text-[var(--muted)]">{msg}</span>}
      </div>
    </div>
  );
}

/* ─────────────────────── Pick-from-bank modal ─────────────────────── */
type BankQ = Question & { examTitle: string; examCode: string; examStatus: string };
function PickFromBankModal({ excludeExamId, onClose, onAdd }: { excludeExamId: string; onClose: () => void; onAdd: (ids: string[]) => Promise<void> }) {
  const t = useT();
  const [all, setAll] = useState<BankQ[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [type, setType] = useState<"all" | QuestionType>("all");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<{ questions: BankQ[] }>("/admin/questions").then((d) => setAll(d.questions)).catch(() => setAll([])); }, []);
  const filtered = (all ?? []).filter((q) =>
    q.examId !== excludeExamId &&
    (type === "all" || q.type === type) &&
    (!query.trim() || q.prompt.toLowerCase().includes(query.trim().toLowerCase()) || (q.tags ?? []).some((tag) => tag.toLowerCase().includes(query.trim().toLowerCase()))));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const confirm = async () => { if (!sel.size) return; setBusy(true); try { await onAdd([...sel]); } finally { setBusy(false); } };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <h2 className="inline-flex items-center gap-2 text-base font-bold"><Library className="h-5 w-5 text-brand-400" /> {t("eb.pickFromBank")}</h2>
          <button onClick={onClose} className="rounded p-1 text-[var(--muted)] hover:text-[var(--fg)]"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-5 py-3">
          <div className="flex min-w-[180px] flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--card-2)] px-3 py-1.5">
            <Search className="h-4 w-4 text-[var(--muted)]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("eb.searchPromptOrTag")} className="w-full bg-transparent text-sm outline-none" />
          </div>
          <select value={type} onChange={(e) => setType(e.target.value as typeof type)} className="input h-9 w-auto text-sm">
            <option value="all">{t("eb.allTypes")}</option>
            {(Object.keys(TYPE_META) as QuestionType[]).map((qt) => <option key={qt} value={qt}>{t(TYPE_META[qt].shortKey)}</option>)}
          </select>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {!all ? (
            <ContentSkeleton variant="lines" className="p-6" />
          ) : filtered.length === 0 ? (
            <p className="p-6 text-center text-sm text-[var(--muted)]">{t("eb.noMatchingBank")}</p>
          ) : filtered.map((q) => {
            const M = TYPE_META[q.type]; const on = sel.has(q.id);
            return (
              <button key={q.id} onClick={() => toggle(q.id)} className={clsx("flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left transition", on ? "bg-[color-mix(in oklch, var(--color-brand-500) 10%, transparent)] ring-1 ring-brand-500/40" : "hover:bg-[var(--card-2)]")}>
                <span className={clsx("mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded", on ? "bg-brand-500 text-[var(--brand-ink)]" : "border border-[var(--border)] text-transparent")}><Check className="h-3.5 w-3.5" /></span>
                <M.icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{q.prompt || t("eb.noPrompt")}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--muted)]">
                    <span>{t(M.shortKey)}</span> · <span>{q.points} pts</span> · <span className="truncate">{q.examTitle}</span>
                    {(q.tags ?? []).slice(0, 3).map((tag) => <span key={tag} className="rounded-full bg-[var(--card-2)] px-1.5 py-px text-brand-400">{tag}</span>)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between border-t border-[var(--border)] px-5 py-3">
          <span className="text-xs text-[var(--muted)]">{t("eb.selectedCount", { n: sel.size })}</span>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="btn btn-outline h-9">{t("eb.cancel")}</button>
            <button onClick={confirm} disabled={!sel.size || busy} className="btn btn-primary h-9 disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {t("eb.addToExam", { n: sel.size || "" })}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One question at a time with a jump-to grid — mirrors how a candidate
 *  actually takes the exam (src/pages/Session.tsx), instead of dumping every
 *  question onto one endlessly-scrolling page. That also fixes the original
 *  problem: a 200-question exam no longer means scrolling the whole preview
 *  to reach the last one. */
function PreviewView({ exam, questions }: { exam: Exam; questions: Question[] }) {
  const t = useT();
  const [idx, setIdx] = useState(0);
  useEffect(() => { if (idx >= questions.length) setIdx(0); }, [questions.length, idx]);
  const q = questions[idx];

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
      <div className="card overflow-hidden">
        <div className="h-2.5 w-full" style={{ background: G.accent }} />
        <div className="p-6">
          <h2 className="text-2xl font-bold">{exam.title}</h2>
          {exam.description && <p className="mt-1 text-sm text-[var(--muted)]">{exam.description}</p>}
          <p className="mt-2 text-xs text-[var(--muted)]">{exam.durationMinutes} min · {t("eb.passGte")} {exam.passingScore}%{exam.proctored ? t("eb.proctoredTag") : ""}</p>

          {questions.length === 0 || !q ? (
            <p className="mt-6 text-sm text-[var(--muted)]">{t("eb.noQuestionsYet")}</p>
          ) : (
            <div className="mt-6">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Question {idx + 1} of {questions.length}</p>
              <div key={q.id} className="mt-2">
                <p className="text-sm font-medium"><MathText>{q.prompt || t("eb.noPrompt")}</MathText> <span className="text-xs text-[var(--muted)]">· {q.points} pts</span></p>
                <div className="mt-2 space-y-2 pl-4">
                  {q.type === "short" || q.type === "numeric" ? (
                    <div className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--muted)]">{q.type === "numeric" ? t("eb.numericAnswerPlaceholder") : t("eb.shortTextAnswerPlaceholder")}</div>
                  ) : q.type === "essay" || q.type === "code" || q.type === "file_upload" ? (
                    <div className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--muted)]">{q.type === "code" ? t("eb.codeEditorPlaceholder") : q.type === "file_upload" ? t("eb.fileUploadPlaceholder") : t("eb.longFormAnswerPlaceholder")}</div>
                  ) : q.type === "matching" ? (
                    <div className="space-y-1.5">
                      {(q.matchPairs ?? []).map((p, j) => (
                        <div key={j} className="flex items-center gap-2 text-sm"><span className="min-w-[120px] rounded-lg border border-[var(--border)] px-3 py-1.5"><MathText>{p.left}</MathText></span><ArrowLeftRight className="h-3.5 w-3.5 text-[var(--muted)]" /><span className="rounded-lg border border-dashed border-[var(--border)] px-3 py-1.5 text-[var(--muted)]">{p.right}</span></div>
                      ))}
                    </div>
                  ) : q.type === "ordering" ? (
                    <ol className="list-decimal space-y-1 pl-5 text-sm">{(q.sequence ?? []).map((it, j) => <li key={j}>{it}</li>)}</ol>
                  ) : q.type === "cloze" ? (
                    <p className="text-sm text-[var(--muted)]">{t("eb.blanksToFill", { n: (q.blanks ?? []).length })}</p>
                  ) : q.type === "hotspot" ? (
                    q.imageUrl ? <img src={q.imageUrl} alt="" className="max-h-48 rounded-lg border border-[var(--border)]" /> : <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-sm text-[var(--muted)]">{t("eb.noImageYet")}</div>
                  ) : q.type === "parameterized" ? (
                    <div className="space-y-1.5 text-sm text-[var(--muted)]">
                      <input className="input max-w-xs" type="number" placeholder={t("eb.enterNumberPlaceholder")} disabled />
                      <p className="text-[11px]"><span className="text-brand-400">⚙</span> {t("eb.randomizedPerCandidate")}</p>
                    </div>
                  ) : q.type === "media_comprehension" ? (
                    <div className="space-y-2">
                      <MediaStimulus
                        mediaKind={q.mediaKind ?? "passage"}
                        mediaUrls={(q.mediaAssetIds ?? []).map((id) => `/api/admin/media/${id}`)}
                        mediaExternalUrl={q.mediaExternalUrl}
                        mediaConfig={q.mediaConfig}
                        passageText={q.passageGroupId ? questions.find((o) => o.passageGroupId === q.passageGroupId && o.passageText)?.passageText : q.passageText}
                      />
                      <p className="text-[11px] text-[var(--muted)]">{t("eb.answerFormatLabel")}: {q.answerFormat ? t(TYPE_META[q.answerFormat].shortKey) : "—"}</p>
                    </div>
                  ) : (
                    (q.options ?? []).map((opt) => (
                      <div key={opt} className="flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm"><Circle className="h-4 w-4 text-[var(--muted)]" /> <span className="capitalize"><MathText>{opt}</MathText></span></div>
                    ))
                  )}
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-[var(--border)] pt-4">
                <button onClick={() => setIdx((i) => Math.max(0, i - 1))} disabled={idx === 0} className="btn btn-outline h-9 disabled:opacity-40">
                  <ChevronLeft className="h-4 w-4" /> Previous
                </button>
                <button onClick={() => setIdx((i) => Math.min(questions.length - 1, i + 1))} disabled={idx === questions.length - 1} className="btn btn-primary h-9 disabled:opacity-40">
                  Next <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {questions.length > 0 && (
        <aside className="card h-fit p-4">
          <p className="text-xs font-semibold">Jump to question</p>
          <div className="mt-3 grid grid-cols-6 gap-1.5">
            {questions.map((qq, i) => (
              <button
                key={qq.id}
                onClick={() => setIdx(i)}
                className={clsx(
                  "flex h-8 items-center justify-center rounded-lg text-xs font-semibold transition",
                  i === idx ? "bg-brand-600 text-white" : "border border-[var(--border)] text-[var(--muted)] hover:bg-white/[0.03]",
                )}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </aside>
      )}
    </div>
  );
}
