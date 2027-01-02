export type LivePassRoomMode = "meeting" | "webinar";
export type LivePassTransportMode = "hybrid" | "sfu" | "p2p";

export interface LivePassQaItem {
  id: string;
  author: string;
  question: string;
  votes: number;
  answered: boolean;
  createdAtMs: number;
}

export interface LivePassPollOption {
  id: string;
  label: string;
  votes: number;
}

export interface LivePassPoll {
  id: string;
  question: string;
  options: LivePassPollOption[];
  closed: boolean;
}

export function slugifyLivePassRoom(title: string): string {
  const clean = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return clean || "live-room";
}

export function buildLivePassGuestUrl(
  slug: string,
  inviteToken?: string,
  baseUrl = "https://live.skillpass.space"
): string {
  const safeBase = baseUrl.replace(/\/+$/, "");
  const safeSlug = encodeURIComponent(slugifyLivePassRoom(slug));
  const token = (inviteToken || "").trim();
  return token
    ? `${safeBase}/r/${safeSlug}?t=${encodeURIComponent(token)}`
    : `${safeBase}/r/${safeSlug}`;
}

export function selectLivePassTransport(opts: {
  configuredMode: LivePassTransportMode;
  roomMode: LivePassRoomMode;
  participantCount: number;
  sfuAvailable: boolean;
}): "sfu" | "p2p" {
  if (opts.configuredMode === "p2p") return "p2p";
  if (opts.configuredMode === "sfu") return opts.sfuAvailable ? "sfu" : "p2p";
  // Hybrid auto-routing: webinars or >4 participants always prefer LiveKit SFU
  if (opts.sfuAvailable && (opts.roomMode === "webinar" || opts.participantCount > 4)) {
    return "sfu";
  }
  return "p2p";
}

export function tallyLivePoll(poll: LivePassPoll): {
  totalVotes: number;
  rows: Array<{ id: string; label: string; votes: number; pct: number }>;
} {
  const totalVotes = poll.options.reduce((sum, o) => sum + Math.max(0, o.votes), 0);
  const rows = poll.options.map((o) => {
    const v = Math.max(0, o.votes);
    const pct = totalVotes > 0 ? Math.round((v / totalVotes) * 100) : 0;
    return { id: o.id, label: o.label, votes: v, pct };
  });
  return { totalVotes, rows };
}

export function sortLiveQaItems(items: LivePassQaItem[]): LivePassQaItem[] {
  return [...items].sort((a, b) => {
    if (a.answered !== b.answered) return a.answered ? 1 : -1;
    if (b.votes !== a.votes) return b.votes - a.votes;
    return a.createdAtMs - b.createdAtMs;
  });
}

export function formatLiveMeetingSummaryMarkdown(input: {
  title: string;
  mode: LivePassRoomMode;
  guestUrl: string;
  transcriptLines: string[];
  qaItems: LivePassQaItem[];
  polls: LivePassPoll[];
}): string {
  const lines: string[] = [
    `# ${input.title}`,
    "",
    `- **Mode:** ${input.mode === "webinar" ? "Webinar / Presentation" : "Meeting"}`,
    `- **LivePass Link:** ${input.guestUrl}`,
  ];
  if (input.transcriptLines.length > 0) {
    lines.push("", "## Transcript", ...input.transcriptLines.map((l) => `- ${l}`));
  }
  if (input.qaItems.length > 0) {
    lines.push(
      "",
      "## Q&A",
      ...sortLiveQaItems(input.qaItems).map(
        (q) => `- [${q.answered ? "x" : " "}] (${q.votes}) **${q.author}:** ${q.question}`
      )
    );
  }
  if (input.polls.length > 0) {
    lines.push("", "## Polls");
    for (const p of input.polls) {
      const t = tallyLivePoll(p);
      lines.push(`### ${p.question} (${t.totalVotes} votes)`);
      for (const r of t.rows) {
        lines.push(`- ${r.label}: ${r.votes} (${r.pct}%)`);
      }
    }
  }
  return lines.join("\n") + "\n";
}
