import { getActiveUiLang, translatePair } from "../i18n/I18nContext";

export type TalkIntentKind =
  | "create_project_and_task"
  | "create_project"
  | "create_task"
  | "invite_person"
  | "general_chat";

export interface TalkIntentPrediction {
  intent: TalkIntentKind;
  confidence: number;
  summaryHu: string;
  projectName: string;
  taskTitle: string;
  people: string[];
  dueDate: string;
  usedTfModel: boolean;
}

const INTENT_CLASSES: TalkIntentKind[] = [
  "create_project_and_task",
  "create_project",
  "create_task",
  "invite_person",
  "general_chat",
];

// Compact Hungarian + English keyword/stem vocabulary for on-device TF.js Dense classifier
const VOCAB_FEATURES = [
  "projekt",
  "project",
  "feladat",
  "task",
  "teendo",
  "csinal",
  "hozz",
  "letre",
  "indits",
  "keszits",
  "legyen",
  "abba",
  "bele",
  "hozza",
  "meghiv",
  "invite",
  "vedd",
  "ember",
  "kollega",
  "csoport",
  "szia",
  "hello",
  "koszi",
  "mikor",
  "mappa",
  "hatarido",
  "holnap",
  "felelos",
] as const;

const TRAINING_SAMPLES: Array<{ text: string; label: number }> = [
  // 0: create_project_and_task
  { text: "csinalj egy uj projektet es abba legyen ez a feladat", label: 0 },
  { text: "hozz letre projektet es bele egy teendot holnapra", label: 0 },
  { text: "indits projektet amiben ez a feladat szerepel", label: 0 },
  { text: "create a project and add this task to it", label: 0 },
  { text: "legyen uj projekt es benne egy feladat felelossel", label: 0 },
  { text: "keszits projektet ehhez a feladathoz hataridovel", label: 0 },
  { text: "+projekt #feladat hozzuk letre egyben", label: 0 },

  // 1: create_project
  { text: "csinalj egy uj projektet marketing neven", label: 1 },
  { text: "inditsunk uj projektet az ugyfelnek", label: 1 },
  { text: "legyen egy uj projekt ehhez a mappahoz", label: 1 },
  { text: "create a new project for website launch", label: 1 },
  { text: "+ujprojekt inditasa", label: 1 },

  // 2: create_task
  { text: "ebbol legyen egy feladat holnapra", label: 2 },
  { text: "hozz letre egy teendot es add at annak", label: 2 },
  { text: "keszits uj feladatot felelossel es hataridovel", label: 2 },
  { text: "create task due tomorrow with high priority", label: 2 },
  { text: "#ujfeladat rogzitese a projektbe", label: 2 },

  // 3: invite_person
  { text: "hivd meg anat a beszelgetesbe", label: 3 },
  { text: "add hozza petit kollegat a szobahoz", label: 3 },
  { text: "vedd be a csoportba ezt az embert", label: 3 },
  { text: "invite @anna to this team channel", label: 3 },

  // 4: general_chat
  { text: "szia mindenki koszi szepen a segitseget", label: 4 },
  { text: "mikor kezdodik a megbeszeles", label: 4 },
  { text: "hello team sounds good see you soon", label: 4 },
  { text: "rendben atneztem nagyon jo lett", label: 4 },
];

function normalizeHu(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function vectorizeText(text: string): number[] {
  const norm = normalizeHu(text);
  const vec = VOCAB_FEATURES.map((stem) => (norm.includes(stem) ? 1 : 0));
  // Explicit trigger boosts encoded in trailing positions if present? Wait: length stays fixed at VOCAB_FEATURES.length!
  return vec;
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
        const row = [0, 0, 0, 0, 0];
        row[s.label] = 1;
        return row;
      });

      const xs = tf.tensor2d(xsData, [xsData.length, VOCAB_FEATURES.length]);
      const ys = tf.tensor2d(ysData, [ysData.length, INTENT_CLASSES.length]);

      const model = tf.sequential();
      model.add(
        tf.layers.dense({
          inputShape: [VOCAB_FEATURES.length],
          units: 24,
          activation: "relu",
        })
      );
      model.add(tf.layers.dense({ units: 14, activation: "relu" }));
      model.add(tf.layers.dense({ units: INTENT_CLASSES.length, activation: "softmax" }));

      model.compile({
        optimizer: tf.train.adam(0.06),
        loss: "categoricalCrossentropy",
      });

      await model.fit(xs, ys, {
        epochs: 38,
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

function isoDateDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function extractTalkTokens(text: string): {
  mentions: string[];
  projects: string[];
  tasks: string[];
} {
  const mentions: string[] = [];
  const projects: string[] = [];
  const tasks: string[] = [];

  const rx = /(^|\s)([@+#])(?:"([^"\n]{1,80})"|([\p{L}\p{N}._-]{2,48}))/gu;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const sigil = m[2];
    const val = (m[3] || m[4] || "").trim();
    if (!val) continue;
    if (sigil === "@" && !mentions.includes(val)) mentions.push(val);
    if (sigil === "+" && !projects.includes(val)) projects.push(val);
    if (sigil === "#" && !tasks.includes(val)) tasks.push(val);
  }
  return { mentions, projects, tasks };
}

function extractDueDate(text: string): string {
  const iso = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
  if (iso) return iso[1];
  const norm = normalizeHu(text);
  if (/\bma\b|\btoday\b/.test(norm)) return isoDateDaysFromNow(0);
  if (/\bholnap\b|\btomorrow\b/.test(norm)) return isoDateDaysFromNow(1);
  if (/\bholnaputan\b/.test(norm)) return isoDateDaysFromNow(2);
  if (/\bjovo het\b|\bnext week\b/.test(norm)) return isoDateDaysFromNow(7);
  return "";
}

function extractQuotedOrNamedSlot(text: string, mode: "project" | "task"): string {
  const cleanQuoted = (rx: RegExp) => {
    const m = rx.exec(text);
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
  opts?: { currentProjectName?: string }
): Promise<TalkIntentPrediction | null> {
  const trimmed = text.trim();
  if (trimmed.length < 4) return null;

  const ready = await initTalkIntentModel();
  const tokens = extractTalkTokens(trimmed);
  const dueDate = extractDueDate(trimmed);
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
    let bestIdx = 4;
    let bestScore = probs[4] ?? 0;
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

  // Hybrid reinforcement when explicit Hungarian/English trigger patterns appear cleanly
  const mentionsProject = /projekt|project|\+(?:"[^"]+"|[\p{L}\p{N}_-]+)/u.test(norm) || tokens.projects.length > 0;
  const mentionsTask = /feladat|teendo|task|#(?:"[^"]+"|[\p{L}\p{N}_-]+)/u.test(norm) || tokens.tasks.length > 0;
  const mentionsAction = /csinal|hozz|letre|legyen|create|add|indits|keszit|abba|bele/.test(norm);

  if (mentionsProject && mentionsTask && (mentionsAction || tokens.projects.length > 0)) {
    intent = "create_project_and_task";
    confidence = Math.max(confidence, 0.88);
  } else if (mentionsTask && (mentionsAction || tokens.tasks.length > 0)) {
    intent = "create_task";
    confidence = Math.max(confidence, 0.82);
  } else if (mentionsProject && (mentionsAction || tokens.projects.length > 0)) {
    intent = "create_project";
    confidence = Math.max(confidence, 0.8);
  } else if (tokens.mentions.length > 0 && /meghiv|invite|vedd be|add/.test(norm)) {
    intent = "invite_person";
    confidence = Math.max(confidence, 0.78);
  }

  if (intent === "general_chat" || confidence < 0.52) {
    return null;
  }

  const activeLang = getActiveUiLang();
  const projectName =
    tokens.projects[0] ||
    extractQuotedOrNamedSlot(trimmed, "project") ||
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
    tokens.tasks[0] ||
    extractQuotedOrNamedSlot(trimmed, "task") ||
    (strippedFallbackTitle.length >= 4
      ? strippedFallbackTitle
      : translatePair(activeLang, "Új feladat a beszélgetésből", "New task from conversation"));

  const summaryMap: Record<TalkIntentKind, string> = {
    create_project_and_task: translatePair(
      activeLang,
      "Projekt létrehozása + feladat felvétele",
      "Create project + add task"
    ),
    create_project: translatePair(activeLang, "Új projekt létrehozása", "Create new project"),
    create_task: translatePair(activeLang, "Új feladat felvétele", "Create new task"),
    invite_person: translatePair(activeLang, "Résztvevő meghívása", "Invite participant"),
    general_chat: translatePair(activeLang, "Beszélgetés", "Chat"),
  };

  return {
    intent,
    confidence,
    summaryHu: summaryMap[intent],
    projectName,
    taskTitle,
    people: tokens.mentions,
    dueDate,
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
  const s = raw.trim();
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
