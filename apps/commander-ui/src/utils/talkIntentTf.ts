import { getActiveUiLang, translatePair } from "../i18n/I18nContext";

export type TalkIntentKind =
  | "append_to_task"
  | "edit_task"
  | "create_task"
  | "create_project"
  | "create_project_and_task"
  | "assign_task"
  | "invoke_agent"
  | "general_chat";

export type TalkTaskActionMode = "append" | "edit" | "create" | "mention_only";

export interface TalkActiveTrigger {
  sigil: "@" | "+" | "#";
  query: string;
  startIdx: number;
  endIdx: number;
  quoted: boolean;
}

export interface TalkRankedEntity<T = unknown> {
  id: string;
  label: string;
  score: number;
  meta?: T;
}

export interface TalkIntentPrediction {
  intent: TalkIntentKind;
  confidence: number;
  summaryHu: string;
  projectName: string;
  matchedProjectId: string;
  taskTitle: string;
  matchedTaskId: string;
  suggestedTaskMode: "append" | "edit" | "create";
  suggestedAgentName: string;
  people: string[];
  dueDate: string;
  priority: "low" | "medium" | "high" | "critical" | "";
  status: "todo" | "in_progress" | "review" | "done" | "blocked" | "";
  usedTfModel: boolean;
}

const INTENT_CLASSES: TalkIntentKind[] = [
  "append_to_task",
  "edit_task",
  "create_task",
  "create_project",
  "create_project_and_task",
  "assign_task",
  "invoke_agent",
  "general_chat",
];

// Compact Hungarian + English stem vocabulary for on-device TF.js Dense classifier
const VOCAB_FEATURES = [
  "projekt",
  "project",
  "feladat",
  "task",
  "teendo",
  "hozzair",
  "append",
  "comment",
  "megjegyzes",
  "modosit",
  "szerkeszt",
  "edit",
  "update",
  "atir",
  "status",
  "allapot",
  "csinal",
  "hozz",
  "letre",
  "indits",
  "keszits",
  "uj",
  "abba",
  "bele",
  "felelos",
  "assign",
  "kioszt",
  "addat",
  "agent",
  "ai",
  "elemez",
  "bont",
  "summarize",
  "draft",
  "hatarido",
  "holnap",
  "surg",
  "kritik",
  "kesz",
  "szia",
  "hello",
  "koszi",
] as const;

const TRAINING_SAMPLES: Array<{ text: string; label: number }> = [
  // 0: append_to_task
  { text: "ird hozza a feladathoz ezt a megjegyzest", label: 0 },
  { text: "hozzairas a #talkpass feladathoz", label: 0 },
  { text: "append comment to existing task note", label: 0 },
  { text: "add this note to the task update", label: 0 },
  { text: "megjegyzes kiegeszites a feladathoz", label: 0 },

  // 1: edit_task
  { text: "modositsd a feladat statuszat folyamatbanra", label: 1 },
  { text: "szerkeszd a #feladat hataridejet holnapra", label: 1 },
  { text: "edit task priority to high and update status", label: 1 },
  { text: "atirni a feladat cimet es allapotat keszre", label: 1 },
  { text: "update task description and due date", label: 1 },

  // 2: create_task
  { text: "ebbol legyen egy uj feladat holnapra", label: 2 },
  { text: "hozz letre egy teendot felelossel", label: 2 },
  { text: "keszits uj feladatot magas prioritassal", label: 2 },
  { text: "create task due tomorrow with high priority", label: 2 },
  { text: "#ujfeladat rogzitese a projektbe", label: 2 },

  // 3: create_project
  { text: "csinalj egy uj projektet marketing neven", label: 3 },
  { text: "inditsunk uj projektet az ugyfelnek", label: 3 },
  { text: "legyen egy uj projekt ehhez a mappahoz", label: 3 },
  { text: "create a new project for website launch", label: 3 },
  { text: "+ujprojekt inditasa", label: 3 },

  // 4: create_project_and_task
  { text: "csinalj egy uj projektet es abba legyen ez a feladat", label: 4 },
  { text: "hozz letre projektet es bele egy teendot holnapra", label: 4 },
  { text: "indits projektet amiben ez a feladat szerepel", label: 4 },
  { text: "create a project and add this task to it", label: 4 },
  { text: "+projekt #feladat hozzuk letre egyben", label: 4 },

  // 5: assign_task
  { text: "addat @anna reszere ezt a feladatot feleloskent", label: 5 },
  { text: "kiosztas felelos @istvan a #feladat", label: 5 },
  { text: "assign task to @peter please", label: 5 },
  { text: "legyen o a felelos ennel a teendonel", label: 5 },

  // 6: invoke_agent
  { text: "@agent elemezd es bontsd reszfeladatokra", label: 6 },
  { text: "ai agent keszitsen valasz piszkozatot", label: 6 },
  { text: "ask agent to summarize and draft subtasks", label: 6 },
  { text: "bevonni az agentet a feladat elemzesebe", label: 6 },

  // 7: general_chat
  { text: "szia mindenki koszi szepen a segitseget", label: 7 },
  { text: "mikor kezdodik a megbeszeles", label: 7 },
  { text: "hello team sounds good see you soon", label: 7 },
  { text: "rendben atneztem nagyon jo lett", label: 7 },
];

export function normalizeSmartQuotes(raw: string): string {
  return raw
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A]/g, "'");
}

export function normalizeHu(raw: string): string {
  return normalizeSmartQuotes(raw)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function vectorizeText(text: string): number[] {
  const norm = normalizeHu(text).replace(/\s+/g, "");
  const normSpaced = normalizeHu(text);
  return VOCAB_FEATURES.map((stem) =>
    normSpaced.includes(stem) || norm.includes(stem) ? 1 : 0
  );
}

type TfModule = typeof import("@tensorflow/tfjs");
let tfRef: TfModule | null = null;
let modelRef: import("@tensorflow/tfjs").LayersModel | null = null;
let initPromise: Promise<boolean> | null = null;

export async function initTalkIntentModel(): Promise<boolean> {
  if (modelRef) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const tf = await import("@tensorflow/tfjs");
      try {
        await tf.setBackend("cpu");
      } catch {
        // Fallback to active default backend if cpu already set
      }
      await tf.ready();

      const xsData = TRAINING_SAMPLES.map((s) => vectorizeText(s.text));
      const ysData = TRAINING_SAMPLES.map((s) => {
        const row = new Array(INTENT_CLASSES.length).fill(0);
        row[s.label] = 1;
        return row;
      });

      const xs = tf.tensor2d(xsData, [xsData.length, VOCAB_FEATURES.length]);
      const ys = tf.tensor2d(ysData, [ysData.length, INTENT_CLASSES.length]);

      const model = tf.sequential();
      model.add(
        tf.layers.dense({
          inputShape: [VOCAB_FEATURES.length],
          units: 32,
          activation: "relu",
        })
      );
      model.add(tf.layers.dense({ units: 18, activation: "relu" }));
      model.add(tf.layers.dense({ units: INTENT_CLASSES.length, activation: "softmax" }));

      model.compile({
        optimizer: tf.train.adam(0.055),
        loss: "categoricalCrossentropy",
      });

      await model.fit(xs, ys, {
        epochs: 42,
        shuffle: true,
        verbose: 0,
      });

      xs.dispose();
      ys.dispose();

      tfRef = tf;
      modelRef = model;
      return true;
    } catch {
      return false;
    }
  })();

  return initPromise;
}

/**
 * Quote-safe, macOS smart-quote-safe active trigger detector for `@`, `+`, and `#`.
 * - Normalizes `“”„«»` to ASCII `"` before matching while preserving exact original string indices.
 * - Stops cleanly at closing quotes so `+"SkillPass Space APP” #TalkPass` triggers `#TalkPass`,
 *   NOT `+"SkillPass Space APP" #`.
 * - Never bleeds across another sigil (`@`, `+`, `#`) when unquoted.
 */
export function detectActiveTrigger(
  rawText: string,
  caretPos: number | null
): TalkActiveTrigger | null {
  const pos = Math.max(0, Math.min(caretPos ?? rawText.length, rawText.length));
  const before = normalizeSmartQuotes(rawText.slice(0, pos));

  // Case 1: Inside an open quoted token: [@+#]"... (no closing quote before caret)
  const quoted = /(?:^|\s)([@+#])"([^"\n]{0,80})$/.exec(before);
  if (quoted) {
    const sigil = quoted[1] as "@" | "+" | "#";
    const query = quoted[2];
    const startIdx = before.length - (query.length + 2);
    return { sigil, query, startIdx, endIdx: pos, quoted: true };
  }

  // Case 2: Unquoted token after whitespace/start — never cross quotes or another sigil
  const unquoted = /(?:^|\s)([@+#])([^\n",.;!?@+#]{0,60})$/.exec(before);
  if (!unquoted) return null;

  const sigil = unquoted[1] as "@" | "+" | "#";
  const query = unquoted[2];
  // If user already typed a closing quote immediately after the sigil's token, no active trigger
  if (query.trimStart().split(/\s+/).filter(Boolean).length > 5) {
    return null;
  }
  const startIdx = before.length - (query.length + 1);
  return { sigil, query, startIdx, endIdx: pos, quoted: false };
}

function isoDateDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Extracts `@`, `+`, and `#` tokens symmetrically across straight and smart quotes.
 */
export function extractTalkTokens(text: string): {
  mentions: string[];
  projects: string[];
  tasks: string[];
} {
  const normalized = normalizeSmartQuotes(text);
  const mentions: string[] = [];
  const projects: string[] = [];
  const tasks: string[] = [];

  const rx = /(^|\s)([@+#])(?:"([^"\n]{1,80})"|([\p{L}\p{N}._-]{2,48}))/gu;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(normalized)) !== null) {
    const sigil = m[2];
    const val = (m[3] || m[4] || "").trim();
    if (!val) continue;
    if (sigil === "@" && !mentions.includes(val)) mentions.push(val);
    if (sigil === "+" && !projects.includes(val)) projects.push(val);
    if (sigil === "#" && !tasks.includes(val)) tasks.push(val);
  }
  return { mentions, projects, tasks };
}

export function formatSymmetricTalkToken(sigil: "@" | "+" | "#", value: string): string {
  const clean = normalizeSmartQuotes(value).replace(/"/g, "").trim();
  if (!clean) return "";
  return /\s/.test(clean) ? `${sigil}"${clean}"` : `${sigil}${clean}`;
}

export function extractDueDate(text: string): string {
  const iso = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
  if (iso) return iso[1];
  const norm = normalizeHu(text);
  if (/\bma\b|\btoday\b/.test(norm)) return isoDateDaysFromNow(0);
  if (/\bholnaputan\b/.test(norm)) return isoDateDaysFromNow(2);
  if (/\bholnap\b|\btomorrow\b/.test(norm)) return isoDateDaysFromNow(1);
  if (/\bjovo het\b|\bnext week\b/.test(norm)) return isoDateDaysFromNow(7);
  const weekdays: Array<[RegExp, number]> = [
    [/\bhetfo\b|\bmonday\b/, 1],
    [/\bkedd\b|\btuesday\b/, 2],
    [/\bszerda\b|\bwednesday\b/, 3],
    [/\bcsutortok\b|\bthursday\b/, 4],
    [/\bpentek\b|\bfriday\b/, 5],
  ];
  for (const [rx, targetDay] of weekdays) {
    if (rx.test(norm)) {
      const now = new Date();
      let delta = (targetDay - now.getDay() + 7) % 7;
      if (delta === 0) delta = 7;
      return isoDateDaysFromNow(delta);
    }
  }
  return "";
}

export function extractPrioritySlot(
  text: string
): "low" | "medium" | "high" | "critical" | "" {
  const norm = normalizeHu(text);
  if (/\bkritikus\b|\bcritical\b|\bblocker\b/.test(norm)) return "critical";
  if (/\bsurgos\b|\bmagas\b|\bhigh\b|\burgent\b|\bp0\b|\bp1\b/.test(norm)) return "high";
  if (/\balacsony\b|\blow\b|\bkésöbb\b|\bkesobb\b/.test(norm)) return "low";
  if (/\bkozepes\b|\bmedium\b/.test(norm)) return "medium";
  return "";
}

export function extractStatusSlot(
  text: string
): "todo" | "in_progress" | "review" | "done" | "blocked" | "" {
  const norm = normalizeHu(text);
  if (/\bblokkolva\b|\bblocked\b|\belakadt\b/.test(norm)) return "blocked";
  if (/\bkesz\b|\bready\b|\bdone\b|\blezarva\b|\bcompleted\b/.test(norm)) return "done";
  if (/\bfolyamatban\b|\bin progress\b|\bdolgozunk\b/.test(norm)) return "in_progress";
  if (/\bellenorzes\b|\breview\b|\bjovahagyas\b/.test(norm)) return "review";
  if (/\bteendo\b|\btodo\b/.test(norm)) return "todo";
  return "";
}

function charTrigrams(raw: string): Map<string, number> {
  const s = `  ${normalizeHu(raw).replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim()}  `;
  const m = new Map<string, number>();
  if (s.length < 3) return m;
  for (let i = 0; i <= s.length - 3; i++) {
    const g = s.slice(i, i + 3);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}

function jsCosineScore(query: string, label: string): number {
  const qNorm = normalizeHu(query).trim();
  const lNorm = normalizeHu(label).trim();
  if (!qNorm) return 0.5;
  if (!lNorm) return 0;
  if (lNorm === qNorm) return 1;
  if (lNorm.startsWith(qNorm)) return 0.94;
  if (lNorm.includes(qNorm)) return 0.86;

  const qg = charTrigrams(qNorm);
  const lg = charTrigrams(lNorm);
  if (qg.size === 0 || lg.size === 0) return 0;
  let dot = 0;
  let q2 = 0;
  let l2 = 0;
  for (const [k, v] of qg) {
    q2 += v * v;
    const lv = lg.get(k);
    if (lv) dot += v * lv;
  }
  for (const [, v] of lg) l2 += v * v;
  const denom = Math.sqrt(q2) * Math.sqrt(l2);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Ranks candidate projects, tasks, people, or agents using on-device TensorFlow.js
 * cosine similarity (`tf.matMul` on L2-normalized trigram vectors) with instant JS fallback.
 */
export function rankEntitiesWithTf<T = unknown>(
  query: string,
  candidates: Array<{ id: string; label: string; meta?: T }>,
  limit = 6
): TalkRankedEntity<T>[] {
  const qTrim = normalizeSmartQuotes(query).trim();
  if (!qTrim) {
    return candidates.slice(0, limit).map((c) => ({ ...c, score: 1 }));
  }
  if (candidates.length === 0) return [];

  let scores: number[] | null = null;
  if (tfRef && candidates.length <= 160) {
    try {
      const tf = tfRef;
      const qVecMap = charTrigrams(qTrim);
      const vocab = new Map<string, number>();
      for (const k of qVecMap.keys()) vocab.set(k, vocab.size);
      const cMaps = candidates.map((c) => charTrigrams(c.label));
      for (const cm of cMaps) {
        for (const k of cm.keys()) {
          if (!vocab.has(k) && vocab.size < 256) vocab.set(k, vocab.size);
        }
      }
      const dims = vocab.size;
      if (dims > 0) {
        const qArr = new Float32Array(dims);
        for (const [k, v] of qVecMap) {
          const idx = vocab.get(k);
          if (idx !== undefined) qArr[idx] = v;
        }
        const mArr = new Float32Array(candidates.length * dims);
        cMaps.forEach((cm, row) => {
          for (const [k, v] of cm) {
            const idx = vocab.get(k);
            if (idx !== undefined) mArr[row * dims + idx] = v;
          }
        });
        scores = tf.tidy(() => {
          const qT = tf.tensor2d(qArr, [1, dims]);
          const qN = qT.div(qT.norm("euclidean", 1, true).maximum(1e-6));
          const mT = tf.tensor2d(mArr, [candidates.length, dims]);
          const mN = mT.div(mT.norm("euclidean", 1, true).maximum(1e-6));
          const sim = tf.matMul(mN, qN.transpose()).squeeze([1]);
          return Array.from(sim.dataSync());
        });
      }
    } catch {
      scores = null;
    }
  }

  const qNorm = normalizeHu(qTrim);
  const scored = candidates.map((c, idx) => {
    const lNorm = normalizeHu(c.label);
    const cos = scores ? scores[idx] ?? 0 : jsCosineScore(qTrim, c.label);
    // Exact / prefix / substring boosts so natural short `#TalkPass` reliably hits existing tasks
    let finalScore = cos;
    if (lNorm === qNorm) finalScore = 1;
    else if (lNorm.startsWith(qNorm)) finalScore = Math.max(finalScore, 0.94);
    else if (lNorm.includes(qNorm)) finalScore = Math.max(finalScore, 0.84);
    return { ...c, score: Number(Math.min(1, Math.max(0, finalScore)).toFixed(2)) };
  });

  return scored
    .filter((item) => item.score >= 0.18 || normalizeHu(item.label).includes(qNorm))
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, limit);
}

function extractQuotedOrNamedSlot(text: string, mode: "project" | "task"): string {
  const normText = normalizeSmartQuotes(text);
  const cleanQuoted = (rx: RegExp) => {
    const m = rx.exec(normText);
    return m ? m[1].trim() : "";
  };
  if (mode === "project") {
    return (
      cleanQuoted(/(?:projekt(?:et)?|project)\s*[:=]\s*"([^"]{2,60})"/i) ||
      cleanQuoted(/(?:projekt(?:et)?|project)\s+([A-Z\u00c1\u00c9\u00cd\u00d3\u00d6\u0150\u00da\u00dc\u0170][^\n,.!?:;]{1,40})/u) ||
      cleanQuoted(/\+"([^"\n]{2,80})"/) ||
      ""
    );
  }
  return (
    cleanQuoted(/(?:feladat(?:ot)?|teend\u0151(?:t)?|task)\s*[:=]\s*"([^"]{2,80})"/i) ||
    cleanQuoted(/#"([^"\n]{2,80})"/) ||
    ""
  );
}

export async function analyzeTalkIntent(
  text: string,
  opts?: {
    currentProjectName?: string;
    projects?: Array<{ id: string; name: string }>;
    tasks?: Array<{ id: string; title: string; projectId?: string }>;
    agents?: Array<{ id: string; name: string }>;
  }
): Promise<TalkIntentPrediction | null> {
  const trimmed = normalizeSmartQuotes(text).trim();
  if (trimmed.length < 4) return null;

  const ready = await initTalkIntentModel();
  const tokens = extractTalkTokens(trimmed);
  const dueDate = extractDueDate(trimmed);
  const priority = extractPrioritySlot(trimmed);
  const status = extractStatusSlot(trimmed);
  const norm = normalizeHu(trimmed);

  let intent: TalkIntentKind = "general_chat";
  let confidence = 0;
  let usedTfModel = false;

  if (ready && tfRef && modelRef) {
    const tf = tfRef;
    const probs = tf.tidy(() => {
      const x = tf.tensor2d([vectorizeText(trimmed)], [1, VOCAB_FEATURES.length]);
      const out = modelRef!.predict(x) as import("@tensorflow/tfjs").Tensor;
      return Array.from(out.dataSync());
    });
    const fallbackIdx = INTENT_CLASSES.indexOf("general_chat");
    let bestIdx = fallbackIdx;
    let bestScore = probs[fallbackIdx] ?? 0;
    for (let i = 0; i < probs.length; i++) {
      if (probs[i] > bestScore) {
        bestScore = probs[i];
        bestIdx = i;
      }
    }
    intent = INTENT_CLASSES[bestIdx];
    confidence = Number(bestScore.toFixed(2));
    usedTfModel = true;
  }

  // Fuzzy match existing projects, tasks & agents
  const projectCandidates = (opts?.projects || []).map((p) => ({ id: p.id, label: p.name }));
  const taskCandidates = (opts?.tasks || []).map((t) => ({ id: t.id, label: t.title, meta: t.projectId }));
  const rawProjectQuery = tokens.projects[0] || extractQuotedOrNamedSlot(trimmed, "project") || "";
  const rawTaskQuery = tokens.tasks[0] || extractQuotedOrNamedSlot(trimmed, "task") || "";
  const matchedProj = rawProjectQuery
    ? rankEntitiesWithTf(rawProjectQuery, projectCandidates, 1).find((x) => x.score >= 0.72) || null
    : null;
  const matchedTask = rawTaskQuery
    ? rankEntitiesWithTf(rawTaskQuery, taskCandidates, 1).find((x) => x.score >= 0.62) || null
    : null;

  const matchedAgent = (opts?.agents || []).find((a) =>
    tokens.mentions.some((m) => normalizeHu(m) === normalizeHu(a.name))
  );

  // Hybrid reinforcement when explicit Hungarian/English patterns appear
  const mentionsProject = /projekt|project|\+(?:"[^"]+"|[\p{L}\p{N}_-]+)/u.test(norm) || tokens.projects.length > 0;
  const mentionsTask = /feladat|teendo|task|#(?:"[^"]+"|[\p{L}\p{N}_-]+)/u.test(norm) || tokens.tasks.length > 0;
  const mentionsAppend = /hozzair|ird hozza|fuzd hozza|append|comment|megjegyzes/.test(norm);
  const mentionsEdit = /modosit|szerkeszt|atir|status|allapot|edit|update|hatarido|priorit/.test(norm);
  const mentionsAction = /csinal|hozz|letre|legyen|create|add|indits|keszit|abba|bele|uj/.test(norm);
  const mentionsAgent = Boolean(matchedAgent) || /\bagent\b|\belemez|\bbontsd|\bsummarize|\bdraft\b/.test(norm);

  if (mentionsAgent && !mentionsProject) {
    intent = "invoke_agent";
    confidence = Math.max(confidence, 0.86);
  } else if (matchedTask && mentionsEdit) {
    intent = "edit_task";
    confidence = Math.max(confidence, 0.88);
  } else if (matchedTask && (mentionsAppend || !mentionsAction)) {
    intent = "append_to_task";
    confidence = Math.max(confidence, 0.84);
  } else if (mentionsProject && mentionsTask && (mentionsAction || tokens.projects.length > 0)) {
    intent = matchedProj && matchedTask ? "append_to_task" : "create_project_and_task";
    confidence = Math.max(confidence, 0.88);
  } else if (mentionsTask && (mentionsAction || tokens.tasks.length > 0)) {
    intent = "create_task";
    confidence = Math.max(confidence, 0.82);
  } else if (mentionsProject && (mentionsAction || tokens.projects.length > 0)) {
    intent = "create_project";
    confidence = Math.max(confidence, 0.8);
  } else if (tokens.mentions.length > 0 && /felelos|assign|kioszt|meghiv|invite/.test(norm)) {
    intent = "assign_task";
    confidence = Math.max(confidence, 0.78);
  }

  if (intent === "general_chat" || confidence < 0.5) {
    return null;
  }

  const activeLang = getActiveUiLang();
  const projectName =
    matchedProj?.label ||
    rawProjectQuery ||
    opts?.currentProjectName ||
    translatePair(activeLang, "Új TalkPass Projekt", "New TalkPass Project");

  const strippedFallbackTitle = trimmed
    .replace(/(^|\s)[@+#](?:"[^"\n]+"|[^\s]+)/g, "")
    .replace(
      /\b(csin\u00e1lj|csinalj|hozz l\u00e9tre|legyen|egy|\u00faj|projektet|projekt|\u00e9s|abba|benne|ez|a|feladat|legyen benne)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);

  const taskTitle =
    matchedTask?.label ||
    rawTaskQuery ||
    (strippedFallbackTitle.length >= 4
      ? strippedFallbackTitle
      : translatePair(activeLang, "Új feladat a beszélgetésből", "New task from conversation"));

  const suggestedTaskMode: "append" | "edit" | "create" =
    intent === "edit_task"
      ? "edit"
      : intent === "append_to_task" || Boolean(matchedTask)
        ? "append"
        : "create";

  const summaryMap: Record<TalkIntentKind, string> = {
    append_to_task: translatePair(activeLang, "Hozzáírás meglévő feladathoz", "Append note to existing task"),
    edit_task: translatePair(activeLang, "Meglévő feladat szerkesztése", "Edit existing task"),
    create_project_and_task: translatePair(
      activeLang,
      "Projekt létrehozása + feladat felvétele",
      "Create project + add task"
    ),
    create_project: translatePair(activeLang, "Új projekt létrehozása", "Create new project"),
    create_task: translatePair(activeLang, "Új feladat felvétele", "Create new task"),
    assign_task: translatePair(activeLang, "Felelős kijelölése / meghívás", "Assign owner / invite"),
    invoke_agent: translatePair(activeLang, "AI Agent bevonása (jóváhagyással)", "Invoke AI Agent (approval required)"),
    general_chat: translatePair(activeLang, "Beszélgetés", "Chat"),
  };

  return {
    intent,
    confidence,
    summaryHu: summaryMap[intent],
    projectName,
    matchedProjectId: matchedProj?.id || "",
    taskTitle,
    matchedTaskId: matchedTask?.id || "",
    suggestedTaskMode,
    suggestedAgentName: matchedAgent?.name || "",
    people: tokens.mentions,
    dueDate,
    priority,
    status,
    usedTfModel,
  };
}

export type TalkSlashCommand =
  | { kind: "task"; title: string; assignee: string }
  | { kind: "edit"; taskId: string; text: string }
  | { kind: "assign"; taskId: string; agent: string }
  | { kind: "handoff"; taskId: string; person: string };

/**
 * Deterministic slash-command parser for TalkPass <-> ProjectPass Swarm M5 (S1).
 * Supports:
 * - `/task <title> [@Agent]`
 * - `/edit #<id> <text>`
 * - `/assign #<id> @<Agent>`
 * - `/handoff #<id> @<Person>`
 */
export function parseTalkSlashCommand(raw: string): TalkSlashCommand | null {
  const s = normalizeSmartQuotes(raw).trim();
  if (!s.startsWith("/")) return null;

  const mTask = /^\/task\s+(.+)$/i.exec(s);
  if (mTask) {
    const rest = mTask[1].trim();
    const assigneeMatch = /@([\p{L}\p{N}._-]{2,48})\s*$/u.exec(rest);
    const assignee = assigneeMatch ? assigneeMatch[1] : "";
    const title = assigneeMatch ? rest.slice(0, assigneeMatch.index).trim() : rest;
    if (!title) return null;
    return { kind: "task", title, assignee };
  }

  const mEdit = /^\/edit\s+#?([\w-]{2,64})\s+(.+)$/i.exec(s);
  if (mEdit) {
    return { kind: "edit", taskId: mEdit[1], text: mEdit[2].trim() };
  }

  const mAssign = /^\/assign\s+#?([\w-]{2,64})\s+@?([\p{L}\p{N}._-]{2,48})$/iu.exec(s);
  if (mAssign) {
    return { kind: "assign", taskId: mAssign[1], agent: mAssign[2] };
  }

  const mHandoff = /^\/handoff\s+#?([\w-]{2,64})\s+@?([\p{L}\p{N}._-]{2,48})$/iu.exec(s);
  if (mHandoff) {
    return { kind: "handoff", taskId: mHandoff[1], person: mHandoff[2] };
  }

  return null;
}
