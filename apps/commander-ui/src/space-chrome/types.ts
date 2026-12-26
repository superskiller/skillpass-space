import type { SpaceAppId } from "../types/api";

export type SpaceDeckTab = "apps" | "sync" | "storage" | "marketplace";

export type SpaceRuntimeKind = "desktop" | "mobile" | "web";

export interface SpaceChromeCapabilities {
  runtime: SpaceRuntimeKind;
  localDisk: boolean;
  p2pSync: boolean;
  osClipboard: boolean;
  nativeWebviewPopout: boolean;
  appUpdates: boolean;
  storeMobileRestricted: boolean;
}

export type EcosystemCommerceKind = "none" | "physical_goods" | "digital_goods";
export type EcosystemEmbedMode = "iframe" | "native_window" | "external";

export interface EcosystemWebMenuItem {
  id: string;
  labelHu: string;
  labelEn: string;
  url: string;
  icon?: string;
}

export interface EcosystemWebApp {
  id: string;
  name: string;
  nameHu?: string;
  nameEn?: string;
  domain: string;
  url: string;
  tagHu: string;
  tagEn: string;
  category: "ecosystem" | "webshop" | "custom";
  commerceKind: EcosystemCommerceKind;
  embedMode: EcosystemEmbedMode;
  chromeless?: boolean;
  isFirstParty?: boolean;
  isCurrentHost?: boolean;
  menus?: EcosystemWebMenuItem[];
}

export interface WebPassTab {
  id: string;
  title: string;
  url: string;
  history: string[];
  historyIndex: number;
  status: "probing" | "loading" | "ready" | "blocked";
  blockReason?: string;
  isFirstParty?: boolean;
  isCheckout?: boolean;
  webAppId?: string;
  chromeless?: boolean;
}

export interface DevPluginManifestPreview {
  id: string;
  kind: "app" | "widget" | "workspace" | "webshop";
  name: string;
  version: string;
  entryUrl?: string;
  permissions: string[];
  commerceKind?: EcosystemCommerceKind;
}

export interface PassModuleQuickMeta {
  id: SpaceAppId;
  label: string;
  webSupported: boolean;
}
