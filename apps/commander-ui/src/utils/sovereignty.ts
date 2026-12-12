import type {
  EffectiveSovereigntyEndpoints,
  NetworkSovereigntyMode,
  NetworkSovereigntyProfile,
} from "../types/api";

export const SOVEREIGNTY_STORAGE_KEY = "skillpass-network-sovereignty-v1";
export const LEGACY_MODE_STORAGE_KEY = "skillpass-network-mode";

export const EU_COSMOS_ENDPOINTS: EffectiveSovereigntyEndpoints = {
  mode: "eu_cosmos",
  relay_url: "https://relay.skillpass.space",
  pkarr_url: "https://pkarr.skillpass.space/pkarr",
  dns_origin: "dns.skillpass.space",
  ice_api_url: "https://app.skillpass.space/api/v1/ice-servers",
  stun_url: "stun:turn.skillpass.space:3478",
  turn_url: null,
  signal_ws_url: "wss://signal.skillpass.space/call",
  registry_url: "https://registry.skillpass.space/index.json",
  updates_url: "https://updates.skillpass.space/releases.json",
  models_base_url: "https://models.skillpass.space",
  zero_lock_in: true,
};

export const STANDARD_BIGTECH_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/";
export const STANDARD_BIGTECH_HF_URL = "https://huggingface.co/";

function pickCustom(val: string | null | undefined, euFallback: string): string {
  const trimmed = (val || "").trim();
  if (!trimmed) return euFallback;
  const low = trimmed.toLowerCase();
  if (low === "off" || low === "none") return "";
  return trimmed.replace(/\/+$/, "");
}

export function normalizeSovereigntyMode(raw?: string | null): NetworkSovereigntyMode {
  const clean = (raw || "").trim().toLowerCase().replace(/-/g, "_");
  if (clean === "standard" || clean === "bigtech" || clean === "open") return "standard";
  if (clean === "local_only" || clean === "local" || clean === "offline") return "local_only";
  if (clean === "custom_self_hosted" || clean === "custom" || clean === "self_hosted" || clean === "byo") {
    return "custom_self_hosted";
  }
  return "eu_cosmos";
}

export function resolveEffectiveEndpoints(
  profile?: Partial<NetworkSovereigntyProfile> | null
): EffectiveSovereigntyEndpoints {
  const mode = normalizeSovereigntyMode(profile?.mode);
  if (mode === "local_only") {
    return {
      mode,
      relay_url: "",
      pkarr_url: "",
      dns_origin: "",
      ice_api_url: "",
      stun_url: "",
      turn_url: null,
      signal_ws_url: "",
      registry_url: "",
      updates_url: "",
      models_base_url: "",
      zero_lock_in: true,
    };
  }
  if (mode === "standard") {
    return {
      mode,
      relay_url: "",
      pkarr_url: "",
      dns_origin: "",
      ice_api_url: "",
      stun_url: "stun:stun.l.google.com:19302",
      turn_url: null,
      signal_ws_url: EU_COSMOS_ENDPOINTS.signal_ws_url,
      registry_url: "https://superskiller.github.io/marketplace-registry/index.json",
      updates_url: "https://api.github.com/repos/superskiller/skillpass-space/releases?per_page=20",
      models_base_url: "https://huggingface.co",
      zero_lock_in: true,
    };
  }
  if (mode === "custom_self_hosted") {
    const turnTrimmed = (profile?.turn_url || "").trim();
    const customReg = (profile?.registry_url || "").trim();
    const customUpd = (profile?.updates_url || "").trim();
    return {
      mode,
      relay_url: pickCustom(profile?.relay_url, EU_COSMOS_ENDPOINTS.relay_url),
      pkarr_url: pickCustom(profile?.pkarr_url, EU_COSMOS_ENDPOINTS.pkarr_url),
      dns_origin: pickCustom(profile?.dns_origin, EU_COSMOS_ENDPOINTS.dns_origin),
      ice_api_url: pickCustom(profile?.ice_api_url, EU_COSMOS_ENDPOINTS.ice_api_url),
      stun_url: pickCustom(profile?.stun_url, EU_COSMOS_ENDPOINTS.stun_url),
      turn_url:
        turnTrimmed && !["off", "none"].includes(turnTrimmed.toLowerCase()) ? turnTrimmed : null,
      signal_ws_url: pickCustom(profile?.signal_ws_url, EU_COSMOS_ENDPOINTS.signal_ws_url),
      registry_url:
        customReg && !["off", "none"].includes(customReg.toLowerCase())
          ? customReg
          : ["off", "none"].includes(customReg.toLowerCase())
            ? ""
            : EU_COSMOS_ENDPOINTS.registry_url,
      updates_url:
        customUpd && !["off", "none"].includes(customUpd.toLowerCase())
          ? customUpd
          : ["off", "none"].includes(customUpd.toLowerCase())
            ? ""
            : EU_COSMOS_ENDPOINTS.updates_url,
      models_base_url: pickCustom(profile?.models_base_url, EU_COSMOS_ENDPOINTS.models_base_url),
      zero_lock_in: true,
    };
  }
  return { ...EU_COSMOS_ENDPOINTS };
}

export function readCachedSovereignty(): NetworkSovereigntyProfile {
  try {
    const raw = window.localStorage.getItem(SOVEREIGNTY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NetworkSovereigntyProfile>;
      return {
        ...parsed,
        mode: normalizeSovereigntyMode(parsed?.mode),
      };
    }
    const legacyMode = window.localStorage.getItem(LEGACY_MODE_STORAGE_KEY);
    if (legacyMode) {
      return { mode: normalizeSovereigntyMode(legacyMode) };
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return { mode: "eu_cosmos" };
}

export function writeCachedSovereignty(profile: NetworkSovereigntyProfile): void {
  try {
    const normalized: NetworkSovereigntyProfile = {
      ...profile,
      mode: normalizeSovereigntyMode(profile.mode),
    };
    window.localStorage.setItem(SOVEREIGNTY_STORAGE_KEY, JSON.stringify(normalized));
    window.localStorage.setItem(LEGACY_MODE_STORAGE_KEY, normalized.mode);
    window.dispatchEvent(
      new CustomEvent("skillpass-sovereignty-changed", { detail: normalized })
    );
  } catch {
    // ignore storage errors
  }
}

export function resolveWhisperWorkerUrls(profile?: Partial<NetworkSovereigntyProfile> | null): {
  wasmBaseUrl: string;
  modelsRemoteHost: string;
  offlineOnly: boolean;
} {
  const eff = resolveEffectiveEndpoints(profile ?? readCachedSovereignty());
  if (eff.mode === "local_only") {
    return {
      wasmBaseUrl: `${EU_COSMOS_ENDPOINTS.models_base_url}/transformers/4.3.2/dist/`,
      modelsRemoteHost: `${EU_COSMOS_ENDPOINTS.models_base_url}/hf/`,
      offlineOnly: true,
    };
  }
  if (eff.mode === "standard") {
    return {
      wasmBaseUrl: STANDARD_BIGTECH_WASM_URL,
      modelsRemoteHost: STANDARD_BIGTECH_HF_URL,
      offlineOnly: false,
    };
  }
  const base = (eff.models_base_url || EU_COSMOS_ENDPOINTS.models_base_url).replace(/\/+$/, "");
  return {
    wasmBaseUrl: `${base}/transformers/4.3.2/dist/`,
    modelsRemoteHost: `${base}/hf/`,
    offlineOnly: false,
  };
}
