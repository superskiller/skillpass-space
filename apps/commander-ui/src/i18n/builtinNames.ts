type TrFn = (hu: string, en: string) => string;

/**
 * Dynamically localizes known built-in workspace names (stored in HU or EN) while
 * leaving custom user-created workspace names completely untouched.
 */
export function localizeBuiltinWorkspaceName(name: string, tr: TrFn): string {
  const trimmed = name.trim();
  switch (trimmed) {
    case "Project":
    case "Projekt":
      return tr("Projekt", "Project");
    case "Drive":
    case "Meghajtó":
    case "Meghajtók":
      return tr("Meghajtók", "Drive");
    case "Agent":
    case "Ügynök":
    case "Agentek":
      return tr("Agentek", "Agent");
    case "Default":
    case "Alapértelmezett":
      return tr("Alapértelmezett", "Default");
    case "Kreatív & Ügynökségi Munkatér Sablon":
    case "Creative & Agency Workspace Template":
      return tr("Kreatív & Ügynökségi Munkatér", "Creative & Agency Workspace");
    case "AI Kutató & Tanuló Adatbázis Munkatér":
    case "AI Research & Learning DB Workspace":
      return tr("AI Kutató & Tanuló Adatbázis", "AI Research & Learning DB");
    default:
      return name;
  }
}

/**
 * Dynamically localizes known built-in seeded project names (stored in HU or EN).
 */
export function localizeBuiltinProjectName(name: string, tr: TrFn): string {
  const trimmed = name.trim();
  if (
    trimmed === "Általános · SkillPass Space" ||
    trimmed === "General · SkillPass Space"
  ) {
    return tr("Általános · SkillPass Space", "General · SkillPass Space");
  }
  return name;
}
