/**
 * Pre-run feature flags
 */
export interface AppFeatures {
  /** PWA dialog & menu action */
  pwaInstallDialog: boolean;
  /** Gravit Next (not the Gravit you know) intro dialog */
  introDialog: boolean;
  /** Libraries feature */
  libraries: boolean;
  /** Symbols feature */
  symbols: boolean;
  /** legacy videos in rich tooltips */
  tooltipVideos: boolean;
  /** Help menu */
  helpMenu: boolean;
  /** Legacy app toggle feature */
  brandingQueryParam: boolean;
  /** App title override */
  appName: string | null;
  /** Legacy Icons */
  legacyIcon: boolean;
}

export const APP_FEATURES: AppFeatures = {
  pwaInstallDialog: false,
  introDialog: false,
  libraries: false,
  symbols: false,
  tooltipVideos: false,
  helpMenu: false,
  brandingQueryParam: false,
  appName: "Gravit",
  legacyIcon: true,
};

export const FEATURE_ENV_KEYS: Record<keyof AppFeatures, string> = {
  pwaInstallDialog: "VITE_FEATURE_PWA_INSTALL_DIALOG",
  introDialog: "VITE_FEATURE_INTRO_DIALOG",
  libraries: "VITE_FEATURE_LIBRARIES",
  symbols: "VITE_FEATURE_SYMBOLS",
  tooltipVideos: "VITE_FEATURE_TOOLTIP_VIDEOS",
  helpMenu: "VITE_FEATURE_HELP_MENU",
  brandingQueryParam: "VITE_FEATURE_BRANDING_QUERY_PARAM",
  appName: "VITE_FEATURE_APP_NAME",
  legacyIcon: "VITE_FEATURE_LEGACY_ICON",
};

type BooleanFeatureKey = Exclude<keyof AppFeatures, "appName">;

const BOOLEAN_FEATURE_KEYS: readonly BooleanFeatureKey[] = [
  "pwaInstallDialog",
  "introDialog",
  "libraries",
  "symbols",
  "tooltipVideos",
  "helpMenu",
  "brandingQueryParam",
  "legacyIcon",
];

function parseFlag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return undefined;
}

function parseAppName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  return trimmed;
}

export function resolveFeatures(base: AppFeatures, env: Record<string, unknown> = {}): AppFeatures {
  const resolved: AppFeatures = { ...base };
  for (const key of BOOLEAN_FEATURE_KEYS) {
    const override = parseFlag(env[FEATURE_ENV_KEYS[key]]);
    if (override !== undefined) resolved[key] = override;
  }
  const appName = parseAppName(env[FEATURE_ENV_KEYS.appName]);
  if (appName !== undefined) resolved.appName = appName;
  return resolved;
}
