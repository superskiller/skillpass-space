import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  Check,
  Clock,
  Copy,
  Edit3,
  Eye,
  FolderOpen,
  GitBranch,
  Hand,
  Loader2,
  MessageCircle,
  Minus,
  OctagonX,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { useI18n, type TemplateParams } from "../i18n/I18nContext";
import type {
  AgentDto,
  AutomationActionStepDto,
  AutomationConditionDto,
  AutomationDto,
  AutomationRunDto,
  ConnectChannelDto,
  ProjectDto,
} from "../types/api";

interface AutoPassViewProps {
  isMobile?: boolean;
  onShowToast: (msg: string) => void;
}

type TriggerKind = "watch" | "event" | "schedule" | "manual";
type FilterMode = "all" | "active" | "paused" | TriggerKind;

const TRIGGER_OPTIONS: Array<{
  id: TriggerKind;
  titleHu: string;
  titleEn: string;
  descHu: string;
  descEn: string;
  badgeHu: string;
  badgeEn: string;
}> = [
  {
    id: "watch",
    titleHu: "Mappa / Tárhely figyelő",
    titleEn: "Folder / Storage Watcher",
    descHu: "Folyamatosan ellenőrzi a kijelölt mappát vagy szabad lemezhelyet (30 mp-ként).",
    descEn: "Continuously monitors the selected folder or free disk space (every 30s).",
    badgeHu: "Figyelő",
    badgeEn: "Watcher",
  },
  {
    id: "event",
    titleHu: "Esemény alapú (Fájl / Telegram)",
    titleEn: "Event-Driven (Files / Telegram)",
    descHu: "Azonnal elindul, ha SafeCopy másolás kész vagy Telegram bot üzenet érkezik.",
    descEn: "Runs immediately when a SafeCopy transfer completes or a Telegram bot message arrives.",
    badgeHu: "Esemény",
    badgeEn: "Event",
  },
  {
    id: "schedule",
    titleHu: "Időzített ismétlés",
    titleEn: "Scheduled Interval",
    descHu: "Megadott percenként, óránként vagy naponta automatikusan lefut.",
    descEn: "Runs automatically every N minutes, hours, or days.",
    badgeHu: "Időzített",
    badgeEn: "Scheduled",
  },
  {
    id: "manual",
    titleHu: "Kézi gombnyomásra",
    titleEn: "Manual Trigger",
    descHu: "Akkor fut le, amikor a „Futtatás most” gombra kattintasz.",
    descEn: "Runs only when you click the \"Run\" button.",
    badgeHu: "Kézi",
    badgeEn: "Manual",
  },
];

const INTERVAL_PRESETS = [
  { mins: 5, labelHu: "5 perc", labelEn: "5 min" },
  { mins: 15, labelHu: "15 perc", labelEn: "15 min" },
  { mins: 30, labelHu: "30 perc", labelEn: "30 min" },
  { mins: 60, labelHu: "Óránként", labelEn: "Hourly" },
  { mins: 360, labelHu: "6 óránként", labelEn: "Every 6h" },
  { mins: 720, labelHu: "12 óránként", labelEn: "Every 12h" },
  { mins: 1440, labelHu: "Naponta", labelEn: "Daily" },
  { mins: 10080, labelHu: "Hetente", labelEn: "Weekly" },
];

const COOLDOWN_PRESETS = [
  { mins: 5, labelHu: "5 perc", labelEn: "5 min" },
  { mins: 15, labelHu: "15 perc", labelEn: "15 min" },
  { mins: 60, labelHu: "1 óra", labelEn: "1 hour" },
  { mins: 360, labelHu: "6 óra", labelEn: "6 hours" },
  { mins: 1440, labelHu: "1 nap", labelEn: "1 day" },
];

const CONDITION_TYPES = [
  {
    id: "folder_size_exceeds",
    labelHu: "Mappa mérete meghaladja",
    labelEn: "Folder size exceeds",
    defaultOp: "gt",
    defaultVal: "500",
    unitHu: "MB",
    unitEn: "MB",
  },
  {
    id: "folder_file_count",
    labelHu: "Fájlok száma a mappában",
    labelEn: "File count in folder",
    defaultOp: "gt",
    defaultVal: "100",
    unitHu: "db",
    unitEn: "files",
  },
  {
    id: "disk_low_space",
    labelHu: "Szabad lemezhely kevesebb mint",
    labelEn: "Free disk space less than",
    defaultOp: "lt",
    defaultVal: "15",
    unitHu: "GB",
    unitEn: "GB",
  },
  {
    id: "path_exists",
    labelHu: "Útvonal / fájl létezik",
    labelEn: "Path / file exists",
    defaultOp: "eq",
    defaultVal: "true",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "transfer_completed",
    labelHu: "Átvitel neve tartalmazza",
    labelEn: "Transfer name contains",
    defaultOp: "contains",
    defaultVal: "",
    unitHu: "szöveg",
    unitEn: "text",
  },
  {
    id: "monitor_cpu_pct",
    labelHu: "CPU terhelés (%)",
    labelEn: "CPU usage (%)",
    defaultOp: "gt",
    defaultVal: "88",
    unitHu: "%",
    unitEn: "%",
  },
  {
    id: "monitor_ram_pct",
    labelHu: "RAM memória használat (%)",
    labelEn: "RAM usage (%)",
    defaultOp: "gt",
    defaultVal: "85",
    unitHu: "%",
    unitEn: "%",
  },
  {
    id: "monitor_temp_c",
    labelHu: "Gép hőmérséklet (°C)",
    labelEn: "Machine temperature (°C)",
    defaultOp: "gt",
    defaultVal: "80",
    unitHu: "°C",
    unitEn: "°C",
  },
  {
    id: "monitor_disk_free_pct",
    labelHu: "Minimum szabad lemez (%)",
    labelEn: "Free disk percentage (%)",
    defaultOp: "lt",
    defaultVal: "15",
    unitHu: "%",
    unitEn: "%",
  },
  {
    id: "monitor_watched_app",
    labelHu: "Okos figyelt app fut",
    labelEn: "Watched app is running",
    defaultOp: "contains",
    defaultVal: "Docker",
    unitHu: "app",
    unitEn: "app",
  },
  {
    id: "telegram_command",
    labelHu: "Telegram bot parancs (pl. /status)",
    labelEn: "Telegram bot command (e.g. /status)",
    defaultOp: "eq",
    defaultVal: "/status",
    unitHu: "parancs",
    unitEn: "cmd",
  },
  {
    id: "telegram_text_contains",
    labelHu: "Telegram üzenet tartalmazza",
    labelEn: "Telegram message contains",
    defaultOp: "contains",
    defaultVal: "",
    unitHu: "szöveg",
    unitEn: "text",
  },
  {
    id: "telegram_chat_id",
    labelHu: "Telegram Chat / Csoport ID",
    labelEn: "Telegram Chat / Group ID",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "ID",
    unitEn: "ID",
  },
  {
    id: "telegram_sender",
    labelHu: "Telegram küldő (@username / név)",
    labelEn: "Telegram sender (@username / name)",
    defaultOp: "contains",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "telegram_channel_id",
    labelHu: "ConnectPass Telegram csatorna ID",
    labelEn: "ConnectPass Telegram channel ID",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "contact_created",
    labelHu: "ContactsPass: új személy létrehozva",
    labelEn: "ContactsPass: person created",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "contact_updated",
    labelHu: "ContactsPass: személy adatlap frissítve",
    labelEn: "ContactsPass: person updated",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "company_created",
    labelHu: "ContactsPass: új cég létrehozva",
    labelEn: "ContactsPass: company created",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "company_updated",
    labelHu: "ContactsPass: cég adatlap frissítve",
    labelEn: "ContactsPass: company updated",
    defaultOp: "eq",
    defaultVal: "",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "contact_has_tag",
    labelHu: "Kontakt tartalmazza a címkét (#tag)",
    labelEn: "Contact has tag",
    defaultOp: "contains",
    defaultVal: "vip",
    unitHu: "címke",
    unitEn: "tag",
  },
  {
    id: "contact_in_group",
    labelHu: "Kontakt a csoportban van",
    labelEn: "Contact belongs to group",
    defaultOp: "contains",
    defaultVal: "",
    unitHu: "csoport",
    unitEn: "group",
  },
  {
    id: "company_type_is",
    labelHu: "Cég típusa megegyezik (client/supplier/partner)",
    labelEn: "Company type equals (client/supplier/partner)",
    defaultOp: "eq",
    defaultVal: "client",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "contact_crm_stage_is",
    labelHu: "CRM státusz megegyezik (lead/proposal/active/vip)",
    labelEn: "CRM stage equals (lead/proposal/active/vip)",
    defaultOp: "eq",
    defaultVal: "vip",
    unitHu: "",
    unitEn: "",
  },
  {
    id: "contact_custom_field_matches",
    labelHu: "Kontakt egyedi mező egyezik (kulcs=érték)",
    labelEn: "Contact custom field matches (key=value)",
    defaultOp: "contains",
    defaultVal: "",
    unitHu: "kulcs=érték",
    unitEn: "key=value",
  },
];

const ACTION_TYPES = [
  { id: "notify_in_app", labelHu: "Értesítés küldése", labelEn: "Send Notification", shortHu: "Értesítés", shortEn: "Notify" },
  { id: "telegram_reply", labelHu: "Telegram bot válasz", labelEn: "Telegram Bot Reply", shortHu: "Telegram", shortEn: "Telegram" },
  { id: "connectpass_alert", labelHu: "ConnectPass riasztás", labelEn: "ConnectPass Alert", shortHu: "ConnectPass", shortEn: "ConnectPass" },
  { id: "talk_message", labelHu: "TalkPass üzenet", labelEn: "TalkPass Message", shortHu: "TalkPass", shortEn: "TalkPass" },
  { id: "audit_log", labelHu: "BLAKE3 Audit napló", labelEn: "BLAKE3 Audit Log", shortHu: "Audit", shortEn: "Audit" },
  { id: "create_task", labelHu: "ProjectPass feladat", labelEn: "ProjectPass Task", shortHu: "Új feladat", shortEn: "New Task" },
  { id: "create_note", labelHu: "NotesPass jegyzet", labelEn: "NotesPass Note", shortHu: "Új jegyzet", shortEn: "New Note" },
  { id: "sync_now", labelHu: "Azonnali P2P Sync", labelEn: "Instant P2P Sync", shortHu: "P2P Sync", shortEn: "P2P Sync" },
  { id: "queue_job", labelHu: "QueuePass feladat", labelEn: "QueuePass Job", shortHu: "QueuePass", shortEn: "QueuePass" },
  { id: "agent_prompt", labelHu: "AgentPass AI elemzés", labelEn: "AgentPass AI Analysis", shortHu: "AI Agent", shortEn: "AI Agent" },
  { id: "cloud_probe", labelHu: "CloudPass ellenőrzés", labelEn: "CloudPass Check", shortHu: "Cloud teszt", shortEn: "Cloud Check" },
  { id: "terminate_app", labelHu: "Alkalmazás leállítása", labelEn: "Stop Running App", shortHu: "App stop", shortEn: "Stop App" },
  { id: "contact_add_tag", labelHu: "Kontakt címke hozzáadása", labelEn: "Add Contact Tag", shortHu: "+Címke", shortEn: "+Tag" },
  { id: "contact_remove_tag", labelHu: "Kontakt címke eltávolítása", labelEn: "Remove Contact Tag", shortHu: "-Címke", shortEn: "-Tag" },
  { id: "contact_assign_group", labelHu: "Kontakt besorolása csoportba", labelEn: "Assign Contact Group", shortHu: "Csoportba", shortEn: "Group" },
  { id: "contact_assign_company", labelHu: "Személy céghez kötése", labelEn: "Assign Person to Company", shortHu: "Céghez", shortEn: "Company" },
  { id: "contact_set_crm_stage", labelHu: "CRM státusz frissítése", labelEn: "Set CRM Stage", shortHu: "CRM fázis", shortEn: "Stage" },
];

const TEMPLATE_VARS = [
  { token: "{{folder}}", labelHu: "+ Mappa", labelEn: "+ Folder" },
  { token: "{{size_mb}}", labelHu: "+ Méret (MB)", labelEn: "+ Size (MB)" },
  { token: "{{file_count}}", labelHu: "+ Fájlszám", labelEn: "+ File count" },
  { token: "{{free_gb}}", labelHu: "+ Szabad GB", labelEn: "+ Free GB" },
  { token: "{{transfer_name}}", labelHu: "+ Átvitel neve", labelEn: "+ Transfer name" },
  { token: "{{cpu_pct}}", labelHu: "+ CPU %", labelEn: "+ CPU %" },
  { token: "{{ram_pct}}", labelHu: "+ RAM %", labelEn: "+ RAM %" },
  { token: "{{temp_c}}", labelHu: "+ °C", labelEn: "+ °C" },
  { token: "{{message_text}}", labelHu: "+ Telegram szöveg", labelEn: "+ Telegram text" },
  { token: "{{command}}", labelHu: "+ Bot parancs", labelEn: "+ Bot command" },
  { token: "{{command_args}}", labelHu: "+ Parancs paraméter", labelEn: "+ Command args" },
  { token: "{{sender_name}}", labelHu: "+ Küldő", labelEn: "+ Sender" },
  { token: "{{chat_id}}", labelHu: "+ Chat ID", labelEn: "+ Chat ID" },
  { token: "{{monitor_summary}}", labelHu: "+ Gép állapot", labelEn: "+ Machine status" },
  { token: "{{last_agent_reply}}", labelHu: "+ AI válasz", labelEn: "+ AI reply" },
  { token: "{{contact_name}}", labelHu: "+ Kontakt neve", labelEn: "+ Contact name" },
  { token: "{{contact_email}}", labelHu: "+ Kontakt email", labelEn: "+ Contact email" },
  { token: "{{contact_tags}}", labelHu: "+ Kontakt címkék", labelEn: "+ Contact tags" },
  { token: "{{contact_groups}}", labelHu: "+ Kontakt csoportok", labelEn: "+ Contact groups" },
  { token: "{{company_name}}", labelHu: "+ Cégnév", labelEn: "+ Company name" },
  { token: "{{company_type}}", labelHu: "+ Cég típusa", labelEn: "+ Company type" },
];

type TrfFn = (huTpl: string, enTpl: string, params: TemplateParams) => string;

function formatMinutes(
  mins: number,
  tr: (hu: string, en: string) => string,
  trf: TrfFn
): string {
  if (mins >= 10080 && mins % 10080 === 0) {
    const w = mins / 10080;
    return w === 1 ? tr("Hetente", "Weekly") : trf("{0} hetente", "Every {0} weeks", [w]);
  }
  if (mins >= 1440 && mins % 1440 === 0) {
    const d = mins / 1440;
    return d === 1 ? tr("Naponta", "Daily") : trf("{0} naponta", "Every {0} days", [d]);
  }
  if (mins >= 60 && mins % 60 === 0) {
    const h = mins / 60;
    return h === 1 ? tr("Óránként", "Hourly") : trf("{0} óránként", "Every {0} hours", [h]);
  }
  return trf("{0} percenként", "Every {0} min", [mins]);
}

function shortConditionLabel(
  c: AutomationConditionDto,
  tr: (hu: string, en: string) => string,
  trf: TrfFn
): string {
  const ct = CONDITION_TYPES.find((x) => x.id === c.kind);
  const opSym =
    c.operator === "gt" ? ">" : c.operator === "lt" ? "<" : c.operator === "contains" ? "~" : "=";
  if (c.kind === "path_exists") return tr("Fájl/mappa létezik", "File/folder exists");
  if (c.kind === "transfer_completed") {
    return c.value
      ? trf("Átvitel ~ \"{0}\"", "Transfer ~ \"{0}\"", [c.value])
      : tr("Bármely befejezett átvitel", "Any completed transfer");
  }
  const unit = ct?.unitHu ? ` ${tr(ct.unitHu, ct.unitEn)}` : "";
  return `${ct ? tr(ct.labelHu, ct.labelEn) : c.kind} ${opSym} ${c.value}${unit}`;
}

function shortActionLabel(
  a: AutomationActionStepDto,
  tr: (hu: string, en: string) => string
): string {
  const found = ACTION_TYPES.find((x) => x.id === a.kind);
  return found ? tr(found.shortHu, found.shortEn) : a.kind;
}

function describeSentence(
  params: {
    triggerKind: TriggerKind;
    eventType?: string;
    watchPath: string;
    intervalMin: number;
    cooldownMin: number;
    conditionLogic: "all" | "any";
    conditions: AutomationConditionDto[];
    actions: AutomationActionStepDto[];
  },
  tr: (hu: string, en: string) => string,
  trf: TrfFn
): string {
  const watchLabel = params.watchPath.trim() || tr("kiválasztott", "selected");
  const whenPart =
    params.triggerKind === "watch"
      ? trf(
          "30 másodpercenként figyeli a(z) „{0}” útvonalat ({1}p türelmi idővel)",
          'Monitors "{0}" every 30s ({1}m cooldown)',
          [watchLabel, params.cooldownMin]
        )
      : params.triggerKind === "event"
        ? params.eventType === "telegram_message" || params.eventType === "connect_message"
          ? tr(
              "Amikor új Telegram / ConnectPass bot üzenet érkezik",
              "When a new Telegram / ConnectPass bot message arrives"
            )
          : tr(
              "Amikor egy SafeCopy másolás / átvitel befejeződik",
              "When a SafeCopy copy / transfer completes"
            )
        : params.triggerKind === "schedule"
          ? trf("Időzítve: {0}", "Scheduled: {0}", [
              formatMinutes(Math.max(1, params.intervalMin), tr, trf),
            ])
          : tr("Kézi indításkor", "When triggered manually");

  const condPart =
    params.conditions.length > 0
      ? ` — ${tr("HA", "IF")} ${params.conditions
          .map((c) => shortConditionLabel(c, tr, trf))
          .join(params.conditionLogic === "any" ? ` ${tr("VAGY", "OR")} ` : ` ${tr("ÉS", "AND")} `)}`
      : "";

  const actPart =
    params.actions.length > 0
      ? ` ➔ ${tr("AKKOR:", "THEN:")} ${params.actions.map((a) => shortActionLabel(a, tr)).join(" → ")}`
      : "";

  return `${whenPart}${condPart}${actPart}.`;
}

interface RecipePreset {
  id: string;
  emoji: string;
  title: string;
  desc: string;
  name: string;
  triggerKind: TriggerKind;
  eventType: string;
  intervalMin: number;
  cooldownMin: number;
  conditionLogic: "all" | "any";
  conditions: AutomationConditionDto[];
  actions: AutomationActionStepDto[];
}

function getRecipes(tr: (hu: string, en: string) => string): RecipePreset[] {
  return [
    {
      id: "folder_size",
      emoji: "📁",
      title: tr("Nagy mappa figyelő", "Large Folder Watcher"),
      desc: tr(
        "Szól és TalkPass-ba ír, ha egy mappa 500 MB fölé nő.",
        "Notifies you and posts to TalkPass when a folder grows above 500 MB."
      ),
      name: tr("Mappa méret riasztás (> 500 MB)", "Folder size alert (> 500 MB)"),
      triggerKind: "watch",
      eventType: "folder_size_exceeds",
      intervalMin: 60,
      cooldownMin: 15,
      conditionLogic: "all",
      conditions: [{ kind: "folder_size_exceeds", path: "", operator: "gt", value: "500" }],
      actions: [
        {
          kind: "notify_in_app",
          config: {
            message: tr(
              "Figyelem: {{folder}} mérete {{size_mb}} MB ({{file_count}} fájl)!",
              "Warning: {{folder}} size is {{size_mb}} MB ({{file_count}} files)!"
            ),
          },
        },
        {
          kind: "talk_message",
          config: {
            message: tr(
              "📦 AutoPass: {{folder}} elérte a(z) {{size_mb}} MB méretet.",
              "📦 AutoPass: {{folder}} reached {{size_mb}} MB."
            ),
          },
        },
      ],
    },
    {
      id: "transfer_done",
      emoji: "✅",
      title: tr("Másolás kész értesítő", "Transfer Complete Notifier"),
      desc: tr(
        "Azonnal jelez, amint egy nagyobb SafeCopy másolás lefutott.",
        "Alerts immediately as soon as a large SafeCopy transfer finishes."
      ),
      name: tr(
        "Másolás elkészült ➔ Értesítés & TalkPass",
        "Transfer Complete ➔ Notify & TalkPass"
      ),
      triggerKind: "event",
      eventType: "transfer_completed",
      intervalMin: 60,
      cooldownMin: 5,
      conditionLogic: "all",
      conditions: [{ kind: "transfer_completed", path: "", operator: "contains", value: "" }],
      actions: [
        {
          kind: "notify_in_app",
          config: {
            message: tr(
              "✅ Másolás kész: {{transfer_name}} ({{file_count}} fájl, {{size_mb}} MB)",
              "✅ Copy complete: {{transfer_name}} ({{file_count}} files, {{size_mb}} MB)"
            ),
          },
        },
        {
          kind: "talk_message",
          config: {
            message: tr(
              "✅ Átvitel befejezve: {{transfer_name}} ({{size_mb}} MB)",
              "✅ Transfer completed: {{transfer_name}} ({{size_mb}} MB)"
            ),
          },
        },
      ],
    },
    {
      id: "disk_low",
      emoji: "💾",
      title: tr("Kevés tárhely riasztás", "Low Disk Space Alert"),
      desc: tr(
        "Figyelmeztet és ProjectPass teendőt nyit 15 GB szabad hely alatt.",
        "Warns and opens a ProjectPass task when free space drops below 15 GB."
      ),
      name: tr(
        "Kevés tárhely figyelmeztetés (< 15 GB)",
        "Low disk space warning (< 15 GB)"
      ),
      triggerKind: "watch",
      eventType: "disk_low_space",
      intervalMin: 60,
      cooldownMin: 60,
      conditionLogic: "all",
      conditions: [{ kind: "disk_low_space", path: "/", operator: "lt", value: "15" }],
      actions: [
        {
          kind: "notify_in_app",
          config: {
            message: tr(
              "⚠️ Kevés szabad hely ({{free_gb}} GB maradt)!",
              "⚠️ Low free disk space ({{free_gb}} GB remaining)!"
            ),
          },
        },
        {
          kind: "create_task",
          config: {
            project_id: "",
            title: tr(
              "Lemezterület felszabadítása ({{free_gb}} GB szabad)",
              "Free up disk space ({{free_gb}} GB free)"
            ),
          },
        },
      ],
    },
    {
      id: "hourly_sync",
      emoji: "🔄",
      title: tr("Óránkénti P2P + Cloud", "Hourly P2P + Cloud"),
      desc: tr(
        "Minden órában lefuttatja a P2P szinkront és Cloud ellenőrzést.",
        "Runs P2P sync and Cloud connection check every hour."
      ),
      name: tr("Óránkénti P2P Sync + Cloud próba", "Hourly P2P Sync + Cloud Check"),
      triggerKind: "schedule",
      eventType: "schedule",
      intervalMin: 60,
      cooldownMin: 15,
      conditionLogic: "all",
      conditions: [],
      actions: [
        { kind: "sync_now", config: {} },
        { kind: "cloud_probe", config: {} },
      ],
    },
    {
      id: "agent_audit",
      emoji: "🤖",
      title: tr("Napi AI Agent riport", "Daily AI Agent Report"),
      desc: tr(
        "12 óránként összefoglalót kér a választott AgentPass agenttől.",
        "Requests a summary from the selected AgentPass agent every 12 hours."
      ),
      name: tr("Ütemezett AgentPass összefoglaló", "Scheduled AgentPass Summary"),
      triggerKind: "schedule",
      eventType: "schedule",
      intervalMin: 720,
      cooldownMin: 15,
      conditionLogic: "all",
      conditions: [],
      actions: [
        {
          kind: "agent_prompt",
          config: {
            agent_id: "",
            project_id: "",
            prompt: tr(
              "Készíts rövid, lényegretörő összefoglalót a projektek aktuális állapotáról és a közelgő határidőkről!",
              "Create a concise summary of the current project statuses and upcoming deadlines!"
            ),
          },
        },
      ],
    },
    {
      id: "daily_note",
      emoji: "📝",
      title: tr("Napi jegyzet emlékeztető", "Daily Focus Note"),
      desc: tr(
        "Minden nap létrehoz egy tiszta napi fókusz jegyzetet NotesPass-ban.",
        "Creates a clean daily focus note in NotesPass every day."
      ),
      name: tr("Napi NotesPass fókusz jegyzet", "Daily NotesPass Focus Note"),
      triggerKind: "schedule",
      eventType: "schedule",
      intervalMin: 1440,
      cooldownMin: 60,
      conditionLogic: "all",
      conditions: [],
      actions: [
        {
          kind: "create_note",
          config: {
            title: tr(
              "Napi teendők & fókusz — {{folder}}",
              "Daily tasks & focus — {{folder}}"
            ),
          },
        },
      ],
    },
    {
      id: "monitor_thermal_cpu",
      emoji: "🌡️",
      title: tr("MonitorPass CPU + Hőfok elágazás", "MonitorPass CPU + Thermal Branch"),
      desc: tr(
        "ÉS feltétellel jelez ConnectPass-on és Audit láncba ír magas CPU és hőfok esetén.",
        "Triggers ConnectPass + BLAKE3 Audit log when BOTH CPU and temperature exceed thresholds."
      ),
      name: tr(
        "Magas CPU ÉS Hőmérséklet ➔ ConnectPass + Audit",
        "High CPU AND Temp ➔ ConnectPass + Audit"
      ),
      triggerKind: "schedule",
      eventType: "monitor_cpu_pct",
      intervalMin: 5,
      cooldownMin: 15,
      conditionLogic: "all",
      conditions: [
        { kind: "monitor_cpu_pct", path: "", operator: "gt", value: "88" },
        { kind: "monitor_temp_c", path: "", operator: "gt", value: "78" },
      ],
      actions: [
        {
          kind: "connectpass_alert",
          config: {
            branch_label: tr("Riasztási ág", "Alert Branch"),
            message: tr(
              "⚠️ Magas CPU ({{cpu_pct}}%) és hőfok ({{temp_c}} °C) észlelve!",
              "⚠️ High CPU ({{cpu_pct}}%) and temperature ({{temp_c}} °C) detected!"
            ),
          },
        },
        {
          kind: "audit_log",
          config: {
            branch_label: tr("Megfelelőségi napló", "Audit Trail Branch"),
            message: tr(
              "MonitorPass terhelési csúcs naplózva: CPU {{cpu_pct}}%, Temp {{temp_c}} °C",
              "MonitorPass load spike recorded: CPU {{cpu_pct}}%, Temp {{temp_c}} °C"
            ),
          },
        },
      ],
    },
    {
      id: "monitor_ram_disk_or",
      emoji: "🔀",
      title: tr("RAM VAGY Tárhely kritikus ág", "RAM OR Low Disk Multi-Branch"),
      desc: tr(
        "VAGY elágazás: azonnali TalkPass figyelmeztetés + ProjectPass teendő.",
        "OR branch: instant TalkPass team notice + ProjectPass cleanup task."
      ),
      name: tr(
        "RAM (>88%) VAGY Lemez (<12%) ➔ TalkPass & Feladat",
        "RAM (>88%) OR Disk (<12%) ➔ TalkPass & Task"
      ),
      triggerKind: "schedule",
      eventType: "monitor_ram_pct",
      intervalMin: 15,
      cooldownMin: 30,
      conditionLogic: "any",
      conditions: [
        { kind: "monitor_ram_pct", path: "", operator: "gt", value: "88" },
        { kind: "monitor_disk_free_pct", path: "", operator: "lt", value: "12" },
      ],
      actions: [
        {
          kind: "talk_message",
          config: {
            branch_label: tr("Csapat értesítés", "Team Notice"),
            message: tr(
              "🔀 Erőforrás-küszöb átlépve: RAM {{ram_pct}}%, Szabad lemez {{free_pct}}%",
              "🔀 Resource threshold exceeded: RAM {{ram_pct}}%, Free disk {{free_pct}}%"
            ),
          },
        },
        {
          kind: "create_task",
          config: {
            branch_label: tr("Karbantartási feladat", "Cleanup Task"),
            title: tr(
              "Gép tárhely / RAM felszabadítása (RAM: {{ram_pct}}%, Lemez: {{free_pct}}%)",
              "Free machine RAM / disk space (RAM: {{ram_pct}}%, Disk: {{free_pct}}%)"
            ),
          },
        },
      ],
    },
    {
      id: "tg_status_bot",
      emoji: "✈️",
      title: tr("Telegram /status Bot → Gép állapot", "Telegram /status Bot → Machine Status"),
      desc: tr(
        "Ha a Telegram bot megkapja a /status parancsot, azonnal visszaküldi a gép CPU/RAM/lemez állapotát.",
        "When the Telegram bot receives /status, replies immediately with live CPU/RAM/disk status."
      ),
      name: tr("Telegram /status → MonitorPass Válaszbot", "Telegram /status → MonitorPass Reply Bot"),
      triggerKind: "event",
      eventType: "telegram_message",
      intervalMin: 5,
      cooldownMin: 0,
      conditionLogic: "all",
      conditions: [{ kind: "telegram_command", path: "", operator: "eq", value: "/status" }],
      actions: [
        {
          kind: "telegram_reply",
          config: {
            branch_label: tr("Élő riport", "Live Report"),
            message: tr(
              "🤖 Szia {{sender_name}}!\n{{monitor_summary}}",
              "🤖 Hi {{sender_name}}!\n{{monitor_summary}}"
            ),
          },
        },
      ],
    },
    {
      id: "tg_task_bot",
      emoji: "📌",
      title: tr("Telegram /task Bot → ProjectPass feladat", "Telegram /task Bot → ProjectPass Task"),
      desc: tr(
        "A /task <szöveg> Telegram üzenetből automatikusan feladatot hoz létre és visszaigazol.",
        "Creates a ProjectPass task from '/task <text>' Telegram messages and confirms back."
      ),
      name: tr("Telegram /task → ProjectPass + Visszaigazolás", "Telegram /task → ProjectPass + Confirmation"),
      triggerKind: "event",
      eventType: "telegram_message",
      intervalMin: 5,
      cooldownMin: 0,
      conditionLogic: "all",
      conditions: [{ kind: "telegram_command", path: "", operator: "eq", value: "/task" }],
      actions: [
        {
          kind: "create_task",
          config: {
            branch_label: tr("Új feladat", "Create Task"),
            title: tr("Telegram ({{sender_name}}): {{command_args}}", "Telegram ({{sender_name}}): {{command_args}}"),
          },
        },
        {
          kind: "telegram_reply",
          config: {
            branch_label: tr("Visszaigazolás", "Confirm Reply"),
            message: tr(
              "✅ Feladat rögzítve a ProjectPass-ban:\n„{{command_args}}”",
              "✅ Task created in ProjectPass:\n\"{{command_args}}\""
            ),
          },
        },
      ],
    },
    {
      id: "tg_ai_bot",
      emoji: "🧠",
      title: tr("Telegram AI Agent Asszisztens Bot", "Telegram AI Agent Assistant Bot"),
      desc: tr(
        "A /ai <kérdés> üzenetre az AgentPass elemzi a kérést, majd a választ elküldi Telegramra.",
        "Runs an AgentPass agent for '/ai <prompt>' messages and sends the AI answer back to Telegram."
      ),
      name: tr("Telegram /ai → AgentPass AI Válaszbot", "Telegram /ai → AgentPass Reply Bot"),
      triggerKind: "event",
      eventType: "telegram_message",
      intervalMin: 5,
      cooldownMin: 0,
      conditionLogic: "all",
      conditions: [{ kind: "telegram_command", path: "", operator: "eq", value: "/ai" }],
      actions: [
        {
          kind: "agent_prompt",
          config: {
            branch_label: tr("AI Elemzés", "AI Analysis"),
            agent_id: "",
            project_id: "",
            prompt: tr(
              "Válaszolj röviden és pontosan {{sender_name}} Telegram kérésére: {{command_args}}",
              "Answer concisely to {{sender_name}}'s Telegram request: {{command_args}}"
            ),
          },
        },
        {
          kind: "telegram_reply",
          config: {
            branch_label: tr("Telegram Válasz", "Telegram Reply"),
            message: "{{last_agent_reply}}",
          },
        },
      ],
    },
    {
      id: "signpass_overdue_reminder",
      emoji: "✍️",
      title: tr("SignPass Lejárt Aláírási Emlékeztető", "SignPass Overdue Signature Reminder"),
      desc: tr(
        "Automatikus e-mail emlékeztető a még aláíratlan SignPass borítékokra ConnectPass (Mailgun EU) segítségével.",
        "Automated email reminder for pending SignPass envelopes via ConnectPass (Mailgun EU)."
      ),
      name: tr("SignPass Aláírási Emlékeztető", "SignPass Signature Reminder"),
      triggerKind: "schedule",
      eventType: "signpass_overdue",
      intervalMin: 60,
      cooldownMin: 1440,
      conditionLogic: "all",
      conditions: [],
      actions: [
        {
          kind: "connect_send",
          config: {
            branch_label: tr("Emlékeztető E-mail", "Reminder Email"),
            message: tr(
              "Emlékeztető: egy SignPass dokumentum még aláírásra vár. Nyisd meg a SignPass Kezdőlapot a részletekért.",
              "Reminder: a SignPass document is still awaiting signature. Open SignPass Home for details."
            ),
          },
        },
      ],
    },
  ];
}

export const AutoPassView: React.FC<AutoPassViewProps> = ({ isMobile = false, onShowToast }) => {
  const { tr, bcp47, trf } = useI18n();
  const recipes = useMemo(() => getRecipes(tr), [tr]);

  const initialCache = useMemo(
    () =>
      readViewCache<{
        items: AutomationDto[];
        projects: ProjectDto[];
        agents: AgentDto[];
        connectChannels?: ConnectChannelDto[];
      }>("autopass_v1"),
    []
  );
  const [items, setItems] = useState<AutomationDto[]>(() => initialCache?.items ?? []);
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [agents, setAgents] = useState<AgentDto[]>(() => initialCache?.agents ?? []);
  const [connectChannels, setConnectChannels] = useState<ConnectChannelDto[]>(
    () => initialCache?.connectChannels ?? []
  );
  const [runsByAuto, setRunsByAuto] = useState<Record<string, AutomationRunDto[]>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [runningId, setRunningId] = useState<string | null>(null);

  // Dashboard navigation state
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");
  const [showRecipes, setShowRecipes] = useState(false);

  // Guided Builder Modal state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [activeNode, setActiveNode] = useState<
    { kind: "trigger" } | { kind: "conditions" } | { kind: "action"; index: number } | null
  >(null);
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [showFolderPicker, setShowFolderPicker] = useState<number | "main" | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [triggerKind, setTriggerKind] = useState<TriggerKind>("watch");
  const [eventType, setEventType] = useState("folder_size_exceeds");
  const [intervalMin, setIntervalMin] = useState(60);
  const [cooldownMin, setCooldownMin] = useState(15);
  const [watchPath, setWatchPath] = useState("");
  const [thresholdMb, setThresholdMb] = useState(500);
  const [conditionLogic, setConditionLogic] = useState<"all" | "any">("all");
  const [conditions, setConditions] = useState<AutomationConditionDto[]>([
    { kind: "folder_size_exceeds", path: "", operator: "gt", value: "500" },
  ]);
  const [actions, setActions] = useState<AutomationActionStepDto[]>([
    {
      kind: "notify_in_app",
      config: {
        message: tr(
          "Mappa méret túllépés: {{folder}} ({{size_mb}} MB)",
          "Folder size exceeded: {{folder}} ({{size_mb}} MB)"
        ),
      },
    },
  ]);
  const [targetProjectId, setTargetProjectId] = useState(
    () => initialCache?.projects?.[0]?.id ?? ""
  );
  const [targetAgentId, setTargetAgentId] = useState(() => initialCache?.agents?.[0]?.id ?? "");
  const targetProjectRef = useRef(targetProjectId);
  targetProjectRef.current = targetProjectId;
  const targetAgentRef = useRef(targetAgentId);
  targetAgentRef.current = targetAgentId;

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [autos, prjs, ags, chs] = await Promise.all([
        api.listAutomations(),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.listAgents().catch(() => [] as AgentDto[]),
        api.listConnectChannels().catch(() => [] as ConnectChannelDto[]),
      ]);
      setItems(autos);
      setProjects(prjs);
      setAgents(ags);
      setConnectChannels(chs);
      hasCacheRef.current = true;
      writeViewCache("autopass_v1", { items: autos, projects: prjs, agents: ags, connectChannels: chs });
      if (prjs.length > 0 && !targetProjectRef.current) setTargetProjectId(prjs[0].id);
      if (ags.length > 0 && !targetAgentRef.current) setTargetAgentId(ags[0].id);
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openBlankBuilder = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setTriggerKind("watch");
    setEventType("folder_size_exceeds");
    setIntervalMin(60);
    setCooldownMin(15);
    setWatchPath("");
    setThresholdMb(500);
    setConditionLogic("all");
    setConditions([{ kind: "folder_size_exceeds", path: "", operator: "gt", value: "500" }]);
    setActions([
      {
        kind: "notify_in_app",
        config: {
          message: tr(
            "AutoPass riasztás: {{folder}} ({{size_mb}} MB)",
            "AutoPass alert: {{folder}} ({{size_mb}} MB)"
          ),
        },
      },
    ]);
    setActiveNode(null);
    setCanvasZoom(1);
    setBuilderOpen(true);
  };

  const openRecipeInBuilder = (r: RecipePreset) => {
    setEditingId(null);
    setName(r.name);
    setDescription(r.desc);
    setTriggerKind(r.triggerKind);
    setEventType(r.eventType);
    setIntervalMin(r.intervalMin);
    setCooldownMin(r.cooldownMin);
    setWatchPath("");
    setConditionLogic(r.conditionLogic);
    setConditions(r.conditions.map((c) => ({ ...c })));
    setActions(
      r.actions.map((a) => ({
        kind: a.kind,
        config: {
          ...a.config,
          ...(a.kind === "create_task" || a.kind === "agent_prompt"
            ? { project_id: a.config.project_id || targetProjectId }
            : {}),
          ...(a.kind === "agent_prompt"
            ? { agent_id: a.config.agent_id || targetAgentId }
            : {}),
        },
      }))
    );
    setActiveNode(null);
    setCanvasZoom(1);
    setBuilderOpen(true);
  };

  const populateBuilderFromDto = (a: AutomationDto, asCopy: boolean) => {
    setEditingId(asCopy ? null : a.id);
    setName(asCopy ? trf("{0} (másolat)", "{0} (copy)", [a.name]) : a.name);
    setDescription(a.description);
    setTriggerKind((a.trigger_kind as TriggerKind) || "schedule");
    setEventType(a.event_type || "folder_size_exceeds");
    setIntervalMin(a.interval_minutes || 60);
    setCooldownMin(a.cooldown_minutes ?? 15);
    setWatchPath(a.watch_path || "");
    setThresholdMb(a.threshold_mb || 500);
    setConditionLogic(a.condition_logic === "any" ? "any" : "all");
    setConditions(
      a.conditions && a.conditions.length > 0
        ? a.conditions.map((c) => ({ ...c }))
        : a.trigger_kind === "watch"
          ? [
              {
                kind: a.event_type || "folder_size_exceeds",
                path: a.watch_path || "",
                operator: "gt",
                value: String(a.threshold_mb || 500),
              },
            ]
          : []
    );
    setActions(
      a.actions && a.actions.length > 0
        ? a.actions.map((x) => ({ kind: x.kind, config: { ...x.config } }))
        : [{ kind: a.action_kind || "notify_in_app", config: { ...(a.action_config || {}) } }]
    );
    setActiveNode(null);
    setCanvasZoom(1);
    setBuilderOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      const normalizedConds = conditions.map((c) => ({
        ...c,
        path: c.path.trim() || watchPath.trim(),
      }));
      const firstAction = actions[0] || { kind: "notify_in_app", config: {} };
      const saved = await api.upsertAutomation({
        id: editingId || undefined,
        name: name.trim(),
        description: description.trim(),
        enabled: true,
        trigger_kind: triggerKind,
        schedule_kind: "interval",
        interval_minutes: Math.max(1, Number(intervalMin) || 60),
        event_type: eventType,
        action_kind: firstAction.kind,
        action_config: firstAction.config,
        watch_path: watchPath.trim(),
        threshold_mb: Number(thresholdMb) || 0,
        condition_logic: conditionLogic,
        conditions: normalizedConds,
        actions,
        cooldown_minutes:
          eventType === "telegram_message" || eventType === "connect_message"
            ? Math.max(0, Number(cooldownMin) || 0)
            : Math.max(1, Number(cooldownMin) || 15),
      });
      setItems((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
      setActiveNode(null);
      setBuilderOpen(false);
      onShowToast(
        editingId
          ? tr("Automatizmus frissítve.", "Automation updated.")
          : tr("Új automatizmus elindítva!", "New automation started!")
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleRunNow = async (a: AutomationDto) => {
    setRunningId(a.id);
    try {
      const run = await api.runAutomationNow(a.id);
      onShowToast(`${a.name}: ${run.output}`);
      const [list, fresh] = await Promise.all([
        api.listAutomationRuns(a.id),
        api.listAutomations(),
      ]);
      setRunsByAuto((prev) => ({ ...prev, [a.id]: list }));
      setItems(fresh);
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleEnabled = async (a: AutomationDto) => {
    try {
      const saved = await api.updateAutomation(a.id, {
        ...a,
        enabled: !a.enabled,
      });
      setItems((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      onShowToast(
        saved.enabled
          ? trf("{0} bekapcsolva.", "{0} enabled.", [saved.name])
          : trf("{0} szüneteltetve.", "{0} paused.", [saved.name])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const toggleHistory = async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    try {
      const list = await api.listAutomationRuns(id);
      setRunsByAuto((prev) => ({ ...prev, [id]: list }));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteAutomation(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
      onShowToast(tr("Automatizmus törölve.", "Automation deleted."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const counts = useMemo(() => {
    return {
      all: items.length,
      active: items.filter((i) => i.enabled).length,
      paused: items.filter((i) => !i.enabled).length,
      watch: items.filter((i) => i.trigger_kind === "watch").length,
      event: items.filter((i) => i.trigger_kind === "event").length,
      schedule: items.filter((i) => i.trigger_kind === "schedule").length,
      manual: items.filter((i) => i.trigger_kind === "manual").length,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((a) => {
      if (filterMode === "active" && !a.enabled) return false;
      if (filterMode === "paused" && a.enabled) return false;
      if (
        (filterMode === "watch" ||
          filterMode === "event" ||
          filterMode === "schedule" ||
          filterMode === "manual") &&
        a.trigger_kind !== filterMode
      ) {
        return false;
      }
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        (a.watch_path || "").toLowerCase().includes(q) ||
        a.action_kind.toLowerCase().includes(q)
      );
    });
  }, [items, filterMode, search]);

  const moveStep = (idx: number, delta: -1 | 1) => {
    setActions((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const clone = [...prev];
      const [item] = clone.splice(idx, 1);
      clone.splice(nextIdx, 0, item);
      return clone;
    });
  };

  const appendVarToStep = (idx: number, token: string) => {
    setActions((prev) =>
      prev.map((a, i) => {
        if (i !== idx) return a;
        const key =
          a.kind === "create_task" || a.kind === "create_note" || a.kind === "queue_job"
            ? "title"
            : a.kind === "agent_prompt"
              ? "prompt"
              : "message";
        const cur = String(a.config[key] ?? "");
        const sep = cur && !cur.endsWith(" ") ? " " : "";
        return { ...a, config: { ...a.config, [key]: `${cur}${sep}${token}` } };
      })
    );
  };

  const liveSentence = useMemo(
    () =>
      describeSentence(
        {
          triggerKind,
          eventType,
          watchPath,
          intervalMin,
          cooldownMin,
          conditionLogic,
          conditions,
          actions,
        },
        tr,
        trf
      ),
    [triggerKind, eventType, watchPath, intervalMin, cooldownMin, conditionLogic, conditions, actions, tr, trf]
  );

  const closeStudio = () => {
    setActiveNode(null);
    setBuilderOpen(false);
  };

  const addActionAndInspect = () => {
    const nextIdx = actions.length;
    setActions((prev) => [
      ...prev,
      {
        kind: "connectpass_alert",
        config: {
          branch_label: trf("Ág #{0}", "Branch #{0}", [prev.length + 1]),
          message: tr(
            "MonitorPass riasztás: {{automation_name}}",
            "MonitorPass alert: {{automation_name}}"
          ),
        },
      },
    ]);
    setActiveNode({ kind: "action", index: nextIdx });
  };

  const removeActionAt = (idx: number) => {
    if (actions.length <= 1) return;
    setActions((prev) => prev.filter((_, i) => i !== idx));
    setActiveNode((prev) => {
      if (!prev || prev.kind !== "action") return prev;
      if (prev.index === idx) return { kind: "action", index: Math.max(0, idx - 1) };
      if (prev.index > idx) return { kind: "action", index: prev.index - 1 };
      return prev;
    });
  };

  const moveActionAndTrack = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= actions.length) return;
    moveStep(idx, dir);
    setActiveNode((prev) => {
      if (!prev || prev.kind !== "action") return prev;
      if (prev.index === idx) return { kind: "action", index: target };
      if (prev.index === target) return { kind: "action", index: idx };
      return prev;
    });
  };

  return (
    <div className="suite-page">
      {/* Clean Header */}
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="auto-brand-icon">
            <Zap size={20} color="#fff" />
          </div>
          <div>
            <h2 style={{ margin: 0 }}>
              AutoPass — {tr("Automatizmus Stúdió", "Automation Studio")}
            </h2>
            <div className="muted-sm">
              {tr(
                "Átlátható MIKOR → HA → AKKOR szabályok független háttérfutással, sablonokkal és 1-kattintásos kapcsolóval",
                "Visual WHEN → IF → THEN rules with independent background execution, templates, and 1-click toggles"
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", width: isMobile ? "100%" : undefined }}>
          <div
            className="superapp-search"
            style={{ minWidth: isMobile ? 0 : 200, flex: isMobile ? "1 1 100%" : undefined }}
          >
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Keresés a szabályok közt...", "Search rules...")}
            />
          </div>
          <button
            type="button"
            className={`btn-sm ${showRecipes ? "primary" : ""}`}
            onClick={() => setShowRecipes((v) => !v)}
          >
            <Sparkles size={14} /> {tr("Kész sablonok", "Templates")}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={openBlankBuilder}>
            <Plus size={14} /> {tr("+ Új automatizmus", "+ New Automation")}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={loadAll}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* Filter & Status Bar */}
      <div className="auto-filter-strip">
        {(
          [
            { id: "all", label: `${tr("Összes", "All")} (${counts.all})`, icon: null },
            { id: "active", label: `${tr("Aktív", "Active")} (${counts.active})`, icon: <Activity size={12} color="#10b981" /> },
            { id: "paused", label: `${tr("Szünetel", "Paused")} (${counts.paused})`, icon: <Minus size={12} color="#64748b" /> },
            { id: "watch", label: `${tr("Figyelők", "Watchers")} (${counts.watch})`, icon: <Eye size={12} color="#2563eb" /> },
            { id: "event", label: `${tr("Események", "Events")} (${counts.event})`, icon: <Zap size={12} color="#f59e0b" /> },
            { id: "schedule", label: `${tr("Időzítettek", "Scheduled")} (${counts.schedule})`, icon: <Clock size={12} color="#7c3aed" /> },
            { id: "manual", label: `${tr("Kézi", "Manual")} (${counts.manual})`, icon: <Hand size={12} color="#0ea5e9" /> },
          ] as Array<{ id: FilterMode; label: string; icon: React.ReactNode }>
        ).map((f) => (
          <button
            key={f.id}
            type="button"
            className={`crm-kpi-pill ${filterMode === f.id ? "active" : ""}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
            onClick={() => setFilterMode(f.id)}
          >
            {f.icon}
            <span>{f.label}</span>
          </button>
        ))}
      </div>

      {/* Visual Recipe Gallery (shown when toggled or when user has 0 rules) */}
      {(showRecipes || (!loading && items.length === 0)) && (
        <section className="drive-detail-card" style={{ gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 13.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Sparkles size={15} color="#2563eb" />
              {tr(
                "Válassz egy kész receptet — egy kattintással testreszabhatod",
                "Pick a ready-made recipe — customize it in one click"
              )}
            </strong>
            {items.length > 0 && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => setShowRecipes(false)}
              >
                {tr("Elrejtés", "Hide")}
              </button>
            )}
          </div>
          <div className="auto-recipe-grid">
            {recipes.map((r) => {
              const tOpt = TRIGGER_OPTIONS.find((t) => t.id === r.triggerKind);
              const accent =
                r.triggerKind === "watch"
                  ? "#2563eb"
                  : r.triggerKind === "event"
                    ? "#f59e0b"
                    : r.triggerKind === "schedule"
                      ? "#7c3aed"
                      : "#0ea5e9";
              const iconNode =
                r.triggerKind === "watch" ? (
                  <Eye size={15} />
                ) : r.triggerKind === "event" ? (
                  <Zap size={15} />
                ) : r.triggerKind === "schedule" ? (
                  <Clock size={15} />
                ) : (
                  <Hand size={15} />
                );
              return (
                <button
                  key={r.id}
                  type="button"
                  className="auto-recipe-card"
                  style={{ borderLeft: `3px solid ${accent}` }}
                  onClick={() => openRecipeInBuilder(r)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                    <span
                      className="sp-kit-icon-badge"
                      style={{ background: `${accent}18`, color: accent }}
                    >
                      {iconNode}
                    </span>
                    <strong className="sp-ellipsis" title={r.title} style={{ fontSize: 13.5, flex: 1, textAlign: "left" }}>
                      {r.title}
                    </strong>
                  </div>
                  <div className="muted-sm" style={{ textAlign: "left" }}>{r.desc}</div>
                  <div className="auto-recipe-flow">
                    <span className="auto-flow-pill trigger" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      {tOpt ? tr(tOpt.badgeHu, tOpt.badgeEn) : r.triggerKind}
                    </span>
                    <span className="auto-flow-arrow">→</span>
                    {r.actions.map((act, i) => (
                      <span key={i} className="auto-flow-pill action">
                        {shortActionLabel(act, tr)}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Rules List (Clean Visual Flow Cards) */}
      {loading && items.length === 0 ? (
        <ModuleSkeleton variant="list" />
      ) : filteredItems.length === 0 ? (
        <div className="superapp-empty">
          {tr(
            "Nincs szabály ebben a nézetben. Kattints felül a „+ Új automatizmus” gombra vagy válassz egy sablont!",
            "No rules in this view. Click \"+ New Automation\" above or pick a template!"
          )}
        </div>
      ) : (
        <div className="suite-card-list">
          {filteredItems.map((a) => {
            const runs = runsByAuto[a.id] || [];
            const conds = a.conditions || [];
            const acts =
              a.actions && a.actions.length > 0
                ? a.actions
                : [{ kind: a.action_kind || "notify_in_app", config: a.action_config || {} }];
            const tKind = (a.trigger_kind as TriggerKind) || "schedule";
            const triggerLabel =
              tKind === "watch"
                ? `${tr("Figyelő", "Watcher")}${a.watch_path ? ` · ${a.watch_path.split("/").filter(Boolean).pop() || a.watch_path}` : ""}`
                : tKind === "event"
                  ? tr("SafeCopy átvitel kész", "SafeCopy transfer complete")
                  : tKind === "schedule"
                    ? formatMinutes(a.interval_minutes || 60, tr, trf)
                    : tr("Kézi indítás", "Manual trigger");

            return (
              <article
                key={a.id}
                className={`auto-flow-card ${a.enabled ? "" : "disabled"}`}
              >
                <div className="auto-flow-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={a.enabled}
                      className={`auto-switch ${a.enabled ? "on" : ""}`}
                      onClick={() => void handleToggleEnabled(a)}
                      title={a.enabled ? tr("Szüneteltetés", "Pause") : tr("Bekapcsolás", "Enable")}
                    >
                      <span className="auto-switch-thumb" />
                    </button>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 15 }}>{a.name}</strong>
                        <span className={`pill-badge ${a.enabled ? "online" : ""}`}>
                          {a.enabled ? tr("Aktív", "Active") : tr("Szünetel", "Paused")}
                        </span>
                      </div>
                      {a.description && (
                        <div className="muted-sm" style={{ marginTop: 2 }}>
                          {a.description}
                        </div>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={runningId === a.id}
                      onClick={() => void handleRunNow(a)}
                    >
                      {runningId === a.id ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <Play size={13} />
                      )}{" "}
                      {tr("Futtatás", "Run")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => populateBuilderFromDto(a, false)}
                    >
                      <Edit3 size={13} /> {tr("Szerkesztés", "Edit")}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => populateBuilderFromDto(a, true)}
                      title={tr("Szabály duplikálása", "Duplicate rule")}
                    >
                      <Copy size={14} />
                    </button>
                    <button
                      type="button"
                      className={`btn-sm ${expandedId === a.id ? "primary" : ""}`}
                      onClick={() => void toggleHistory(a.id)}
                    >
                      <Clock size={13} /> {tr("Napló", "Logs")} ({a.run_count})
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void handleDelete(a.id)}
                      title={tr("Törlés", "Delete")}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Visual Make.com-style Circular Node Scenario Strip */}
                <div className="auto-make-mini-flow">
                  <span className="auto-make-mini-node">
                    <span className="auto-make-mini-dot" style={{ background: "#7C3AED" }}>
                      {tKind === "watch" ? (
                        <Eye size={11} />
                      ) : tKind === "event" ? (
                        <Zap size={11} />
                      ) : tKind === "schedule" ? (
                        <Clock size={11} />
                      ) : (
                        <Hand size={11} />
                      )}
                    </span>
                    <span>{triggerLabel}</span>
                  </span>
                  {conds.length > 0 && (
                    <>
                      <span className="auto-flow-arrow">{"→"}</span>
                      <span className="auto-make-mini-node">
                        <span
                          className="auto-make-mini-dot"
                          style={{
                            background: a.condition_logic === "any" ? "#D97706" : "#059669",
                          }}
                        >
                          <GitBranch size={11} />
                        </span>
                        <span>
                          {conds
                            .map((c) => shortConditionLabel(c, tr, trf))
                            .join(a.condition_logic === "any" ? ` ${tr("VAGY", "OR")} ` : ` ${tr("ÉS", "AND")} `)}
                        </span>
                      </span>
                    </>
                  )}
                  <span className="auto-flow-arrow">{"→"}</span>
                  {acts.map((act, ai) => {
                    const brLbl = typeof act.config?.branch_label === "string" ? act.config.branch_label : "";
                    return (
                      <React.Fragment key={ai}>
                        {ai > 0 && <span className="auto-flow-arrow">{"→"}</span>}
                        <span className="auto-make-mini-node">
                          <span
                            className="auto-make-mini-dot"
                            style={{
                              background: act.kind === "terminate_app" ? "#DC2626" : "#0284C7",
                            }}
                          >
                            {act.kind === "terminate_app" ? (
                              <OctagonX size={11} />
                            ) : act.kind === "audit_log" ? (
                              <ShieldCheck size={11} />
                            ) : (
                              <Activity size={11} />
                            )}
                          </span>
                          <span>
                            {brLbl ? `${brLbl}: ${shortActionLabel(act, tr)}` : shortActionLabel(act, tr)}
                          </span>
                        </span>
                      </React.Fragment>
                    );
                  })}
                </div>

                {/* Quiet Status Metadata Line */}
                <div className="muted-sm" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                  {a.watch_path && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <FolderOpen size={12} /> {a.watch_path}
                    </span>
                  )}
                  <span>
                    {tr("Utolsó állapot:", "Last status:")} <strong>{a.last_status}</strong>
                  </span>
                  {a.last_run_ms > 0 && (
                    <span>🕒 {new Date(a.last_run_ms).toLocaleString(bcp47)}</span>
                  )}
                </div>

                {/* Expandable Run Timeline */}
                {expandedId === a.id && (
                  <div className="auto-run-log-list">
                    {runs.length === 0 ? (
                      <div className="muted-sm">
                        {tr(
                          "Még nem futott ez az automatizmus.",
                          "This automation has not run yet."
                        )}
                      </div>
                    ) : (
                      runs.map((r) => (
                        <div
                          key={r.id}
                          className={`auto-run-log-row ${
                            r.status === "ok" || r.status === "success" ? "ok" : "err"
                          }`}
                        >
                          <span style={{ minWidth: 0 }}>
                            <strong>{r.status}</strong> ({r.trigger_source}) — {r.output}
                          </span>
                          <span className="muted-sm" style={{ flexShrink: 0 }}>
                            {r.duration_ms} ms · {new Date(r.started_at_ms).toLocaleTimeString(bcp47)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Fullscreen Visual Scenario Studio Modal */}
      {builderOpen && (
        <div className="modal-backdrop auto-studio-backdrop" onClick={closeStudio}>
          <div
            className="modal-box auto-builder-modal auto-studio-modal"
            data-testid="autopass-studio-modal"
            data-mobile-studio={isMobile ? "true" : undefined}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape" && showFolderPicker === null) {
                if (activeNode) {
                  setActiveNode(null);
                } else {
                  closeStudio();
                }
              }
            }}
          >
            <form onSubmit={handleSave} className="auto-studio-form">
              {/* Studio Header Bar */}
              <div className="auto-studio-topbar">
                <div className="auto-studio-meta">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="pill-badge">
                      {editingId
                        ? tr("Szerkesztés", "Edit")
                        : tr("✨ Új Stúdió folyamat", "✨ New Scenario")}
                    </span>
                    <span className="muted-sm">
                      {tr(
                        "Kattints bármelyik csomópontra a felugró beállításhoz",
                        "Click any node circle to configure in a popup"
                      )}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", width: "100%" }}>
                    <input
                      required
                      className="auto-studio-name-input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={tr(
                        "Szabály neve * (pl. Telegram AI Asszisztens)",
                        "Rule Name * (e.g. Telegram AI Assistant)"
                      )}
                    />
                    <input
                      className="auto-studio-desc-input"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={tr("Rövid megjegyzés (opcionális)", "Short note (optional)")}
                    />
                  </div>
                </div>

                <div className="auto-studio-controls">
                  {!isMobile && (
                    <div className="auto-studio-zoom" title={tr("Vászon nagyítás", "Canvas zoom")}>
                      <button
                        type="button"
                        onClick={() =>
                          setCanvasZoom((z) => Math.max(0.7, Number((z - 0.1).toFixed(2))))
                        }
                        aria-label={tr("Kicsinyítés", "Zoom out")}
                      >
                        <Minus size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setCanvasZoom(1)}
                        title={tr("Alapméret (100%)", "Reset zoom (100%)")}
                      >
                        {`${Math.round(canvasZoom * 100)}%`}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCanvasZoom((z) => Math.min(1.25, Number((z + 0.1).toFixed(2))))
                        }
                        aria-label={tr("Nagyítás", "Zoom in")}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                  )}

                  <button type="button" className="btn-sm" onClick={addActionAndInspect}>
                    <Plus size={13} /> {tr("Új lépés", "Add Step")}
                  </button>
                  <button type="button" className="btn-sm" onClick={closeStudio}>
                    {tr("Mégse", "Cancel")}
                  </button>
                  <button type="submit" className="btn-primary">
                    <Zap size={14} />{" "}
                    {editingId
                      ? tr("Módosítások mentése", "Save Changes")
                      : tr("Automatizmus aktiválása", "Activate Automation")}
                  </button>
                  <button type="button" className="icon-btn" onClick={closeStudio}>
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Plain-Language Live Preview Ribbon */}
              <div className="auto-studio-ribbon">
                <Bell size={15} style={{ flexShrink: 0, color: "#f59e0b" }} />
                <span style={{ flex: 1, minWidth: 0 }}>{liveSentence}</span>
              </div>

              {/* Spacious Interactive Node-Graph Canvas */}
              <div className="auto-studio-canvas" data-testid="autopass-make-canvas">
                <div
                  className="auto-studio-flow"
                  style={{
                    transform: canvasZoom === 1 ? undefined : `scale(${canvasZoom})`,
                    transformOrigin: "center center",
                  }}
                >
                  {/* Node 1: Trigger */}
                  <div className="auto-studio-node-col">
                    <button
                      type="button"
                      data-testid="autopass-node-trigger"
                      className={`auto-studio-node-btn ${
                        activeNode?.kind === "trigger" ? "is-active" : ""
                      }`}
                      onClick={() => setActiveNode({ kind: "trigger" })}
                    >
                      <div className="auto-studio-circle is-trigger">
                        <span className="auto-make-node-badge">{"1"}</span>
                        {triggerKind === "watch" ? (
                          <Eye size={28} />
                        ) : triggerKind === "event" && eventType === "telegram_message" ? (
                          <MessageCircle size={28} />
                        ) : triggerKind === "event" ? (
                          <Zap size={28} />
                        ) : triggerKind === "schedule" ? (
                          <Clock size={28} />
                        ) : (
                          <Hand size={28} />
                        )}
                      </div>
                      <span className="auto-make-node-title">
                        {triggerKind === "event" && eventType === "telegram_message"
                          ? tr("Telegram Bot Üzenet", "Telegram Bot Trigger")
                          : tr(
                              TRIGGER_OPTIONS.find((t) => t.id === triggerKind)?.titleHu || "Trigger",
                              TRIGGER_OPTIONS.find((t) => t.id === triggerKind)?.titleEn || "Trigger"
                            )}
                      </span>
                      <span className="auto-make-node-sub">
                        {triggerKind === "schedule"
                          ? formatMinutes(Math.max(1, intervalMin), tr, trf)
                          : triggerKind === "event" && eventType === "telegram_message"
                            ? tr("Bejövő üzenet", "Incoming message")
                            : watchPath || tr("Kattints a beállításhoz", "Click to configure")}
                      </span>
                      <span className="auto-studio-edit-pill">
                        <Edit3 size={10} /> {tr("Indító", "Trigger")}
                      </span>
                    </button>
                  </div>

                  <div className="auto-studio-pipe">
                    <div className="auto-studio-pipe-line" />
                  </div>

                  {/* Node 2: Conditions / Router */}
                  <div className="auto-studio-node-col">
                    <button
                      type="button"
                      data-testid="autopass-node-conditions"
                      className={`auto-studio-node-btn ${
                        activeNode?.kind === "conditions" ? "is-active" : ""
                      }`}
                      onClick={() => setActiveNode({ kind: "conditions" })}
                    >
                      <div
                        className={`auto-studio-circle is-router ${
                          conditionLogic === "any" ? "is-or" : ""
                        }`}
                      >
                        <span className="auto-make-node-badge">{conditions.length}</span>
                        <GitBranch size={28} />
                      </div>
                      <span className="auto-make-node-title">
                        {conditionLogic === "any"
                          ? tr("VAGY Elágazó", "OR Router")
                          : tr("ÉS Feltételkapu", "AND Gate")}
                      </span>
                      <span className="auto-make-node-sub">
                        {conditions.length > 0
                          ? shortConditionLabel(conditions[0], tr, trf)
                          : tr("Mindig áthalad", "Always pass")}
                      </span>
                      <span className="auto-studio-edit-pill">
                        <Edit3 size={10} /> {tr("Feltételek", "Conditions")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() =>
                        setConditionLogic((prev) => (prev === "all" ? "any" : "all"))
                      }
                      title={tr(
                        "Gyors ÉS / VAGY logika váltása",
                        "Quick toggle AND / OR logic"
                      )}
                    >
                      {conditionLogic === "any"
                        ? tr("Logika: VAGY", "Logic: OR")
                        : tr("Logika: ÉS", "Logic: AND")}
                    </button>
                  </div>

                  <div className="auto-studio-pipe">
                    <div className="auto-studio-pipe-line" />
                  </div>

                  {/* Node 3+: Action Branches */}
                  <div className="auto-studio-branches">
                    {actions.map((act, ai) => {
                      const brLbl =
                        typeof act.config.branch_label === "string" &&
                        act.config.branch_label.trim()
                          ? act.config.branch_label.trim()
                          : trf("Ág #{0}", "Branch #{0}", [ai + 1]);
                      const circleMod =
                        act.kind === "terminate_app"
                          ? "is-danger"
                          : act.kind === "telegram_reply"
                            ? "is-telegram"
                            : act.kind === "agent_prompt"
                              ? "is-agent"
                              : "is-action";
                      return (
                        <div key={ai} className="auto-studio-branch-row">
                          <div className="auto-studio-node-col">
                            <button
                              type="button"
                              data-testid={`autopass-node-action-${ai}`}
                              className={`auto-studio-node-btn ${
                                activeNode?.kind === "action" && activeNode.index === ai
                                  ? "is-active"
                                  : ""
                              }`}
                              onClick={() => setActiveNode({ kind: "action", index: ai })}
                            >
                              <div className={`auto-studio-circle is-action-circle ${circleMod}`}>
                                <span className="auto-make-node-badge">{ai + 1}</span>
                                {act.kind === "terminate_app" ? (
                                  <OctagonX size={24} />
                                ) : act.kind === "telegram_reply" ? (
                                  <MessageCircle size={24} />
                                ) : act.kind === "agent_prompt" ? (
                                  <Bot size={24} />
                                ) : act.kind === "audit_log" ? (
                                  <ShieldCheck size={24} />
                                ) : (
                                  <Workflow size={24} />
                                )}
                              </div>
                              <span className="auto-make-node-title">
                                {shortActionLabel(act, tr)}
                              </span>
                              <span className="auto-make-node-sub">{brLbl}</span>
                              <span className="auto-studio-edit-pill">
                                <Edit3 size={10} /> {tr("Beállítás", "Configure")}
                              </span>
                            </button>
                          </div>

                          <div className="auto-studio-step-tools">
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={ai === 0}
                              onClick={() => moveActionAndTrack(ai, -1)}
                              title={tr("Feljebb", "Move up")}
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={ai === actions.length - 1}
                              onClick={() => moveActionAndTrack(ai, 1)}
                              title={tr("Lejjebb", "Move down")}
                            >
                              <ArrowDown size={12} />
                            </button>
                            {actions.length > 1 && (
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => removeActionAt(ai)}
                                title={tr("Lépés törlése", "Delete step")}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {/* Add New Parallel/Sequential Action Branch */}
                    <div className="auto-studio-branch-row">
                      <div className="auto-studio-node-col">
                        <button
                          type="button"
                          data-testid="autopass-node-add-action"
                          className="auto-studio-node-btn"
                          onClick={addActionAndInspect}
                        >
                          <div className="auto-studio-circle is-action-circle is-add">
                            <Plus size={26} />
                          </div>
                          <span className="auto-make-node-title">
                            {tr("Új lépés / ág", "Add Branch")}
                          </span>
                          <span className="auto-make-node-sub">
                            {tr("Kattints a hozzáadáshoz", "Click to add action")}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </form>

            {/* Focused Node Inspector Sub-Popup */}
            {activeNode && (
              <div
                className="auto-node-popup-backdrop"
                onClick={() => setActiveNode(null)}
              >
                <div
                  className="auto-node-popup"
                  data-testid="autopass-node-popup"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="auto-node-popup-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span className="auto-step-num">
                        {activeNode.kind === "trigger"
                          ? "1"
                          : activeNode.kind === "conditions"
                            ? "2"
                            : `#${activeNode.index + 1}`}
                      </span>
                      <div>
                        <h3 style={{ margin: 0, fontSize: 15 }}>
                          {activeNode.kind === "trigger"
                            ? tr("MIKOR induljon el? (Indító)", "WHEN should it trigger? (Trigger)")
                            : activeNode.kind === "conditions"
                              ? tr(
                                  "HA milyen feltétel teljesül? (Elágazás)",
                                  "IF what condition matches? (Router)"
                                )
                              : trf(
                                  "AKKOR #{0}: {1}",
                                  "THEN #{0}: {1}",
                                  [
                                    activeNode.index + 1,
                                    actions[activeNode.index]
                                      ? shortActionLabel(actions[activeNode.index], tr)
                                      : "",
                                  ]
                                )}
                        </h3>
                        <span className="muted-sm">
                          {tr(
                            "Állítsd be a csomópont részleteit — a változások azonnal frissítik a vásznat.",
                            "Configure this node cleanly — changes update the scenario graph live."
                          )}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setActiveNode(null)}
                    >
                      <X size={16} />
                    </button>
                  </div>

                  <div className="auto-node-popup-body">
                    {/* INSPECTOR 1: TRIGGER */}
                    {activeNode.kind === "trigger" && (
                      <div className="auto-step-box">
                        <div className="auto-trigger-grid">
                          {TRIGGER_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`auto-trigger-card ${
                                triggerKind === opt.id ? "active" : ""
                              }`}
                              onClick={() => {
                                setTriggerKind(opt.id);
                                if (opt.id === "event") setEventType("transfer_completed");
                                if (opt.id === "watch") setEventType("folder_size_exceeds");
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  fontWeight: 700,
                                }}
                              >
                                {opt.id === "watch" && <Eye size={14} />}
                                {opt.id === "event" && <Zap size={14} />}
                                {opt.id === "schedule" && <Clock size={14} />}
                                {opt.id === "manual" && <Hand size={14} />}
                                <span>{tr(opt.titleHu, opt.titleEn)}</span>
                              </div>
                              <span className="muted-sm">{tr(opt.descHu, opt.descEn)}</span>
                            </button>
                          ))}
                        </div>

                        {triggerKind === "watch" && (
                          <div className="task-meta-grid" style={{ marginTop: 6 }}>
                            <label className="task-modal-field">
                              <span>
                                {tr("Figyelt mappa vagy lemez", "Watched folder or drive")}
                              </span>
                              <div style={{ display: "flex", gap: 6 }}>
                                <input
                                  value={watchPath}
                                  onChange={(e) => setWatchPath(e.target.value)}
                                  placeholder={tr(
                                    "/Users/... vagy válassz tallózóval",
                                    "/Users/... or browse"
                                  )}
                                  style={{ flex: 1 }}
                                />
                                <button
                                  type="button"
                                  className="btn-sm"
                                  onClick={() => setShowFolderPicker("main")}
                                >
                                  <FolderOpen size={13} /> {tr("Tallózás", "Browse")}
                                </button>
                              </div>
                            </label>
                            <div className="task-modal-field">
                              <span>
                                {tr(
                                  "Türelmi idő két riasztás közt",
                                  "Cooldown between alerts"
                                )}
                              </span>
                              <div className="auto-preset-pills">
                                {COOLDOWN_PRESETS.map((cp) => (
                                  <button
                                    key={cp.mins}
                                    type="button"
                                    className={`auto-preset-pill ${
                                      cooldownMin === cp.mins ? "active" : ""
                                    }`}
                                    onClick={() => setCooldownMin(cp.mins)}
                                  >
                                    {tr(cp.labelHu, cp.labelEn)}
                                  </button>
                                ))}
                                <input
                                  type="number"
                                  min={1}
                                  value={cooldownMin}
                                  onChange={(e) =>
                                    setCooldownMin(Number(e.target.value) || 15)
                                  }
                                  style={{ width: 68 }}
                                  title={tr("Egyéni perc", "Custom minutes")}
                                />
                              </div>
                            </div>
                          </div>
                        )}

                        {triggerKind === "schedule" && (
                          <div className="task-modal-field" style={{ marginTop: 6 }}>
                            <span>
                              {tr("Milyen gyakran fusson?", "How often should it run?")}
                            </span>
                            <div className="auto-preset-pills">
                              {INTERVAL_PRESETS.map((ip) => (
                                <button
                                  key={ip.mins}
                                  type="button"
                                  className={`auto-preset-pill ${
                                    intervalMin === ip.mins ? "active" : ""
                                  }`}
                                  onClick={() => setIntervalMin(ip.mins)}
                                >
                                  {tr(ip.labelHu, ip.labelEn)}
                                </button>
                              ))}
                              <input
                                type="number"
                                min={1}
                                value={intervalMin}
                                onChange={(e) => setIntervalMin(Number(e.target.value) || 60)}
                                style={{ width: 72 }}
                                title={tr("Egyéni perc", "Custom minutes")}
                              />
                            </div>
                          </div>
                        )}

                        {triggerKind === "event" && (
                          <div className="task-meta-grid" style={{ marginTop: 6 }}>
                            <label className="task-modal-field">
                              <span>{tr("Esemény forrása", "Event source")}</span>
                              <select
                                value={eventType}
                                onChange={(e) => {
                                  const nextEv = e.target.value;
                                  setEventType(nextEv);
                                  if (nextEv === "telegram_message") {
                                    setCooldownMin(0);
                                  }
                                }}
                              >
                                <option value="transfer_completed">
                                  {tr(
                                    "FilePass SafeCopy másolás / áthelyezés elkészült",
                                    "FilePass SafeCopy copy / move completed"
                                  )}
                                </option>
                                <option value="telegram_message">
                                  {tr(
                                    "Telegram / ConnectPass bot bejövő üzenet",
                                    "Telegram / ConnectPass bot incoming message"
                                  )}
                                </option>
                              </select>
                            </label>
                            {eventType === "telegram_message" && (
                              <label className="task-modal-field">
                                <span>
                                  {tr(
                                    "Várakozási idő válaszok közt (perc, 0 = minden üzenet)",
                                    "Cooldown between replies (min, 0 = instant)"
                                  )}
                                </span>
                                <input
                                  type="number"
                                  min={0}
                                  value={cooldownMin}
                                  onChange={(e) =>
                                    setCooldownMin(Math.max(0, Number(e.target.value) || 0))
                                  }
                                />
                              </label>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* INSPECTOR 2: CONDITIONS */}
                    {activeNode.kind === "conditions" && (
                      <div className="auto-step-box">
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <div className="seg-group">
                            <button
                              type="button"
                              className={`seg-btn ${conditionLogic === "all" ? "active" : ""}`}
                              onClick={() => setConditionLogic("all")}
                            >
                              {tr("Mind (ÉS)", "All (AND)")}
                            </button>
                            <button
                              type="button"
                              className={`seg-btn ${conditionLogic === "any" ? "active" : ""}`}
                              onClick={() => setConditionLogic("any")}
                            >
                              {tr("Bármely (VAGY)", "Any (OR)")}
                            </button>
                          </div>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() =>
                              setConditions((prev) => [
                                ...prev,
                                {
                                  kind: "folder_size_exceeds",
                                  path: watchPath,
                                  operator: "gt",
                                  value: "500",
                                },
                              ])
                            }
                          >
                            <Plus size={12} /> {tr("Feltétel hozzáadása", "Add Condition")}
                          </button>
                        </div>

                        {conditions.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Nincs feltétel megadva — az indítás után rögtön fut.",
                              "No conditions set — executes immediately when triggered."
                            )}
                          </div>
                        ) : (
                          conditions.map((cond, idx) => {
                            const ct = CONDITION_TYPES.find((x) => x.id === cond.kind);
                            return (
                              <div key={idx} className="auto-rule-row">
                                <select
                                  value={cond.kind}
                                  onChange={(e) => {
                                    const nextKind = e.target.value;
                                    const found = CONDITION_TYPES.find(
                                      (t) => t.id === nextKind
                                    );
                                    setConditions((prev) =>
                                      prev.map((c, i) =>
                                        i === idx
                                          ? {
                                              ...c,
                                              kind: nextKind,
                                              operator: found?.defaultOp || "gt",
                                              value: found?.defaultVal ?? "",
                                            }
                                          : c
                                      )
                                    );
                                  }}
                                >
                                  {CONDITION_TYPES.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {tr(t.labelHu, t.labelEn)}
                                    </option>
                                  ))}
                                </select>

                                {!cond.kind.startsWith("monitor_") &&
                                  !cond.kind.startsWith("telegram_") &&
                                  cond.kind !== "transfer_completed" && (
                                    <div
                                      style={{
                                        display: "flex",
                                        gap: 4,
                                        flex: 1,
                                        minWidth: 160,
                                      }}
                                    >
                                      <input
                                        value={cond.path}
                                        onChange={(e) =>
                                          setConditions((prev) =>
                                            prev.map((c, i) =>
                                              i === idx ? { ...c, path: e.target.value } : c
                                            )
                                          )
                                        }
                                        placeholder={tr(
                                          "Útvonal (üres = fenti mappa)",
                                          "Path (empty = watched folder above)"
                                        )}
                                        style={{ flex: 1 }}
                                      />
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={() => setShowFolderPicker(idx)}
                                      >
                                        <FolderOpen size={12} />
                                      </button>
                                    </div>
                                  )}

                                <select
                                  value={cond.operator}
                                  onChange={(e) =>
                                    setConditions((prev) =>
                                      prev.map((c, i) =>
                                        i === idx ? { ...c, operator: e.target.value } : c
                                      )
                                    )
                                  }
                                  style={{ width: 96 }}
                                >
                                  <option value="gt">&gt; {tr("nagyobb", "greater")}</option>
                                  <option value="lt">&lt; {tr("kisebb", "less")}</option>
                                  <option value="eq">= {tr("egyenlő", "equals")}</option>
                                  <option value="contains">{tr("tartalmazza", "contains")}</option>
                                </select>

                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <input
                                    value={cond.value}
                                    onChange={(e) =>
                                      setConditions((prev) =>
                                        prev.map((c, i) =>
                                          i === idx ? { ...c, value: e.target.value } : c
                                        )
                                      )
                                    }
                                    placeholder={tr("Érték", "Value")}
                                    style={{ width: 95 }}
                                  />
                                  {ct?.unitHu && (
                                    <span className="muted-sm">{tr(ct.unitHu, ct.unitEn)}</span>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  className="icon-btn"
                                  onClick={() =>
                                    setConditions((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}

                    {/* INSPECTOR 3: ACTION STEP */}
                    {activeNode.kind === "action" &&
                      actions[activeNode.index] &&
                      (() => {
                        const idx = activeNode.index;
                        const act = actions[idx];
                        return (
                          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                            {/* Branch Switcher Strip */}
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              {actions.map((stepItem, stepIdx) => (
                                <button
                                  key={stepIdx}
                                  type="button"
                                  className={`auto-preset-pill ${stepIdx === idx ? "active" : ""}`}
                                  onClick={() =>
                                    setActiveNode({ kind: "action", index: stepIdx })
                                  }
                                >
                                  {`#${stepIdx + 1} ${shortActionLabel(stepItem, tr)}`}
                                </button>
                              ))}
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={addActionAndInspect}
                              >
                                <Plus size={12} /> {tr("Új ág", "New Branch")}
                              </button>
                            </div>

                            <div className="auto-step-card">
                              <div className="auto-rule-row">
                                <span className="pill-badge">{`#${idx + 1}`}</span>
                                <select
                                  value={act.kind}
                                  onChange={(e) =>
                                    setActions((prev) =>
                                      prev.map((a, i) =>
                                        i === idx ? { ...a, kind: e.target.value } : a
                                      )
                                    )
                                  }
                                >
                                  {ACTION_TYPES.map((at) => (
                                    <option key={at.id} value={at.id}>
                                      {tr(at.labelHu, at.labelEn)}
                                    </option>
                                  ))}
                                </select>

                                {(act.kind === "create_task" || act.kind === "agent_prompt") &&
                                  projects.length > 0 && (
                                    <select
                                      value={String(act.config.project_id || targetProjectId)}
                                      onChange={(e) =>
                                        setActions((prev) =>
                                          prev.map((a, i) =>
                                            i === idx
                                              ? {
                                                  ...a,
                                                  config: {
                                                    ...a.config,
                                                    project_id: e.target.value,
                                                  },
                                                }
                                              : a
                                          )
                                        )
                                      }
                                    >
                                      {projects.map((p) => (
                                        <option key={p.id} value={p.id}>
                                          {p.name}
                                        </option>
                                      ))}
                                    </select>
                                  )}

                                {(act.kind === "telegram_reply" ||
                                  act.kind === "connectpass_alert") &&
                                  connectChannels.length > 0 && (
                                    <select
                                      value={String(act.config.channel_id ?? "")}
                                      onChange={(e) =>
                                        setActions((prev) =>
                                          prev.map((a, i) =>
                                            i === idx
                                              ? {
                                                  ...a,
                                                  config: {
                                                    ...a.config,
                                                    channel_id: e.target.value,
                                                  },
                                                }
                                              : a
                                          )
                                        )
                                      }
                                    >
                                      <option value="">
                                        {act.kind === "telegram_reply"
                                          ? tr(
                                              "Bejövő Telegram csatorna (auto)",
                                              "Triggering Telegram channel (auto)"
                                            )
                                          : tr(
                                              "Összes aktív ConnectPass csatorna",
                                              "All active ConnectPass channels"
                                            )}
                                      </option>
                                      {connectChannels
                                        .filter(
                                          (c) =>
                                            act.kind !== "telegram_reply" ||
                                            c.provider === "telegram"
                                        )
                                        .map((c) => (
                                          <option key={c.id} value={c.id}>
                                            {`${c.name} (${c.provider})`}
                                          </option>
                                        ))}
                                    </select>
                                  )}

                                {(act.kind === "contact_add_tag" ||
                                  act.kind === "contact_remove_tag" ||
                                  act.kind === "contact_assign_group" ||
                                  act.kind === "contact_assign_company" ||
                                  act.kind === "contact_set_crm_stage") && (
                                  <input
                                    value={String(act.config.value ?? "")}
                                    onChange={(e) =>
                                      setActions((prev) =>
                                        prev.map((a, i) =>
                                          i === idx
                                            ? {
                                                ...a,
                                                config: {
                                                  ...a.config,
                                                  value: e.target.value,
                                                },
                                              }
                                            : a
                                        )
                                      )
                                    }
                                    placeholder={tr("Érték (címke / csoport / cég / státusz)...", "Value (tag / group / company / stage)...")}
                                    style={{ minWidth: 170 }}
                                  />
                                )}

                                {act.kind === "agent_prompt" && agents.length > 0 && (
                                  <select
                                    value={String(act.config.agent_id || targetAgentId)}
                                    onChange={(e) =>
                                      setActions((prev) =>
                                        prev.map((a, i) =>
                                          i === idx
                                            ? {
                                                ...a,
                                                config: {
                                                  ...a.config,
                                                  agent_id: e.target.value,
                                                },
                                              }
                                            : a
                                        )
                                      )
                                    }
                                  >
                                    {agents.map((ag) => (
                                      <option key={ag.id} value={ag.id}>
                                        {ag.name}
                                      </option>
                                    ))}
                                  </select>
                                )}

                                <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    disabled={idx === 0}
                                    onClick={() => moveActionAndTrack(idx, -1)}
                                    title={tr("Feljebb", "Move up")}
                                  >
                                    <ArrowUp size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    disabled={idx === actions.length - 1}
                                    onClick={() => moveActionAndTrack(idx, 1)}
                                    title={tr("Lejjebb", "Move down")}
                                  >
                                    <ArrowDown size={12} />
                                  </button>
                                  {actions.length > 1 && (
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      onClick={() => removeActionAt(idx)}
                                      title={tr("Lépés törlése", "Delete step")}
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div
                                style={{
                                  display: "flex",
                                  gap: 8,
                                  flexWrap: "wrap",
                                  alignItems: "center",
                                }}
                              >
                                <input
                                  value={String(act.config.branch_label ?? "")}
                                  onChange={(e) =>
                                    setActions((prev) =>
                                      prev.map((a, i) =>
                                        i === idx
                                          ? {
                                              ...a,
                                              config: { ...a.config, branch_label: e.target.value },
                                            }
                                          : a
                                      )
                                    )
                                  }
                                  placeholder={tr(
                                    "Elágazás neve (pl. Kritikus ág)",
                                    "Branch label (e.g. Critical branch)"
                                  )}
                                  style={{ flex: "1 1 180px", fontSize: 12 }}
                                />
                                {act.kind === "terminate_app" && (
                                  <input
                                    value={String(act.config.app_name ?? "")}
                                    onChange={(e) =>
                                      setActions((prev) =>
                                        prev.map((a, i) =>
                                          i === idx
                                            ? {
                                                ...a,
                                                config: { ...a.config, app_name: e.target.value },
                                              }
                                            : a
                                        )
                                      )
                                    }
                                    placeholder={tr(
                                      "Leállítandó app neve (pl. Docker)",
                                      "App to stop (e.g. Docker)"
                                    )}
                                    style={{ flex: "1 1 180px", fontSize: 12 }}
                                  />
                                )}
                                {act.kind === "telegram_reply" && (
                                  <input
                                    value={String(act.config.chat_id ?? "")}
                                    onChange={(e) =>
                                      setActions((prev) =>
                                        prev.map((a, i) =>
                                          i === idx
                                            ? {
                                                ...a,
                                                config: { ...a.config, chat_id: e.target.value },
                                              }
                                            : a
                                        )
                                      )
                                    }
                                    placeholder={tr(
                                      "Chat ID (üres = válasz ugyanoda {{chat_id}})",
                                      "Chat ID (empty = reply in same chat)"
                                    )}
                                    style={{ flex: "1 1 180px", fontSize: 12 }}
                                  />
                                )}
                              </div>

                              {act.kind !== "sync_now" &&
                                act.kind !== "cloud_probe" &&
                                act.kind !== "terminate_app" && (
                                  <>
                                    <textarea
                                      rows={4}
                                      className="path-input"
                                      style={{ resize: "vertical", minHeight: 86, lineHeight: 1.45 }}
                                      value={String(
                                        act.config.message ??
                                          act.config.title ??
                                          act.config.prompt ??
                                          ""
                                      )}
                                      onChange={(e) => {
                                        const key =
                                          act.kind === "create_task" ||
                                          act.kind === "create_note" ||
                                          act.kind === "queue_job"
                                            ? "title"
                                            : act.kind === "agent_prompt"
                                              ? "prompt"
                                              : "message";
                                        setActions((prev) =>
                                          prev.map((a, i) =>
                                            i === idx
                                              ? {
                                                  ...a,
                                                  config: { ...a.config, [key]: e.target.value },
                                                }
                                              : a
                                          )
                                        );
                                      }}
                                      placeholder={tr(
                                        "Üzenet, feladat címe vagy AI prompt...",
                                        "Message, task title, or AI prompt..."
                                      )}
                                    />
                                    <div className="auto-var-chips">
                                      <span className="muted-sm">{tr("Beszúrás:", "Insert:")}</span>
                                      {TEMPLATE_VARS.map((v) => (
                                        <button
                                          key={v.token}
                                          type="button"
                                          className="auto-var-chip"
                                          onClick={() => appendVarToStep(idx, v.token)}
                                        >
                                          {tr(v.labelHu, v.labelEn)}
                                        </button>
                                      ))}
                                    </div>
                                  </>
                                )}
                            </div>
                          </div>
                        );
                      })()}
                  </div>

                  <div className="auto-node-popup-foot">
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setActiveNode({ kind: "trigger" })}
                    >
                      {tr("1. Indító", "1. Trigger")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setActiveNode({ kind: "conditions" })}
                    >
                      {tr("2. Feltételek", "2. Conditions")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setActiveNode({ kind: "action", index: 0 })}
                    >
                      {tr("3. Műveletek", "3. Actions")}
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ marginLeft: "auto" }}
                      onClick={() => setActiveNode(null)}
                    >
                      <Check size={14} /> {tr("Kész", "Done")}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showFolderPicker !== null && (
        <div className="auto-folder-layer">
          <FolderPickerModal
            title={tr(
              "Mappa kiválasztása AutoPass figyeléshez",
              "Select folder for AutoPass watcher"
            )}
            initialUri={watchPath || undefined}
            returnFormat="path"
            onSelect={(chosen) => {
              if (showFolderPicker === "main") {
                setWatchPath(chosen);
                setConditions((prev) =>
                  prev.map((c, i) => (i === 0 && !c.path ? { ...c, path: chosen } : c))
                );
              } else if (typeof showFolderPicker === "number") {
                const targetIdx = showFolderPicker;
                setConditions((prev) =>
                  prev.map((c, i) => (i === targetIdx ? { ...c, path: chosen } : c))
                );
              }
              setShowFolderPicker(null);
            }}
            onClose={() => setShowFolderPicker(null)}
          />
        </div>
      )}
    </div>
  );
};
