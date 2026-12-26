export const SUPPORT_ROOT_PROJECT_NAME = "Support Ticket Project";
export const SUPPORT_SUBPROJECT_NAME = "SkillPass Space app";

export interface MinimalProjectLike {
  id: string;
  name: string;
  parent_id?: string;
}

export interface CreateSupportProjectPayload {
  name: string;
  description?: string;
  color?: string;
  department?: string;
  tags?: string[];
  parent_id?: string;
}

export async function ensureSupportTicketSubproject<T extends MinimalProjectLike>(
  projects: T[],
  createProject: (payload: CreateSupportProjectPayload) => Promise<T>
): Promise<{ rootProject: T; subProject: T; createdAny: boolean }> {
  let createdAny = false;
  let rootProject = projects.find(
    (p) =>
      p.name.trim().toLowerCase() === SUPPORT_ROOT_PROJECT_NAME.toLowerCase() &&
      !(p.parent_id || "").trim()
  );
  if (!rootProject) {
    rootProject = await createProject({
      name: SUPPORT_ROOT_PROJECT_NAME,
      description: "Centralized support ticket intake project for SkillPass Space and companion apps.",
      color: "#2563eb",
      department: "support",
      tags: ["support", "tickets"],
      parent_id: "",
    });
    createdAny = true;
  }

  let subProject = projects.find(
    (p) =>
      p.name.trim().toLowerCase() === SUPPORT_SUBPROJECT_NAME.toLowerCase() &&
      (p.parent_id || "").trim() === rootProject!.id
  );
  if (!subProject) {
    subProject = await createProject({
      name: SUPPORT_SUBPROJECT_NAME,
      description: "Support tickets, annotated screenshots, and opt-in diagnostics from SkillPass Space app.",
      color: "#0ea5e9",
      department: "support",
      tags: ["skillpass-space", "support", "app"],
      parent_id: rootProject.id,
    });
    createdAny = true;
  }

  return { rootProject, subProject, createdAny };
}

export interface SupportDiagnosticsPayload {
  appVersion: string;
  activeModule?: string;
  osName?: string;
  osVersion?: string;
  arch?: string;
  cpuBrand?: string;
  cpuCores?: number;
  cpuUsagePct?: number;
  ramUsedGb?: number;
  ramTotalGb?: number;
  gpu?: string;
  thermalC?: number | null;
  onlinePeers?: number;
  totalPeers?: number;
  updateLatestVersion?: string | null;
  updateAvailable?: boolean;
  volumes: Array<{
    name: string;
    freeGb: number;
    totalGb: number;
  }>;
  userAgent?: string;
}

export function formatSupportDiagnosticsMarkdown(diag: SupportDiagnosticsPayload): string {
  const lines: string[] = [
    "### Technical Diagnostics (shared with user consent)",
    `- **App version:** v${diag.appVersion.replace(/^v+/i, "")}`,
  ];
  if (diag.activeModule) lines.push(`- **Active module:** ${diag.activeModule}`);
  if (diag.osName || diag.arch) {
    lines.push(
      `- **OS:** ${[diag.osName, diag.osVersion, diag.arch].filter(Boolean).join(" ")}`
    );
  }
  if (diag.cpuBrand) {
    const coreTxt = diag.cpuCores ? ` (${diag.cpuCores} cores)` : "";
    const pctTxt = typeof diag.cpuUsagePct === "number" ? ` · ${diag.cpuUsagePct.toFixed(0)}% load` : "";
    lines.push(`- **CPU:** ${diag.cpuBrand}${coreTxt}${pctTxt}`);
  }
  if (typeof diag.ramTotalGb === "number" && diag.ramTotalGb > 0) {
    const used = typeof diag.ramUsedGb === "number" ? diag.ramUsedGb.toFixed(1) : "?";
    lines.push(`- **Memory (RAM):** ${used} GB / ${diag.ramTotalGb.toFixed(1)} GB`);
  }
  if (diag.gpu) lines.push(`- **GPU / Accelerator:** ${diag.gpu}`);
  if (typeof diag.thermalC === "number") lines.push(`- **Thermal:** ${diag.thermalC.toFixed(1)} °C`);
  if (typeof diag.totalPeers === "number") {
    lines.push(`- **P2P network:** ${diag.onlinePeers ?? 0}/${diag.totalPeers} online peers`);
  }
  if (diag.updateLatestVersion) {
    lines.push(
      `- **Update status:** latest v${diag.updateLatestVersion.replace(/^v+/i, "")}${diag.updateAvailable ? " (update available)" : " (up to date)"}`
    );
  }
  if (diag.volumes.length > 0) {
    lines.push("- **Storage volumes (free / total):**");
    for (const v of diag.volumes.slice(0, 8)) {
      lines.push(`  - ${v.name}: ${v.freeGb.toFixed(1)} GB free / ${v.totalGb.toFixed(1)} GB`);
    }
  }
  if (diag.userAgent) lines.push(`- **Runtime environment:** ${diag.userAgent.slice(0, 140)}`);
  return lines.join("\n");
}

export function mapProjectTaskStatusToTicketStatus(
  status?: string | null
): "open" | "in_progress" | "resolved" {
  const s = (status || "").trim().toLowerCase();
  if (s === "done" || s === "completed" || s === "resolved" || s === "closed") {
    return "resolved";
  }
  if (s === "in_progress" || s === "doing" || s === "review" || s === "working") {
    return "in_progress";
  }
  return "open";
}
