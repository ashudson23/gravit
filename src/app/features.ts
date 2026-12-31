import { APP_FEATURES, resolveFeatures, type AppFeatures } from "../../features.config.ts";

export {
  APP_FEATURES,
  FEATURE_ENV_KEYS,
  resolveFeatures,
  type AppFeatures,
} from "../../features.config.ts";

export const ALL_FEATURES: AppFeatures = {
  pwaInstallDialog: true,
  introDialog: true,
  libraries: true,
  symbols: true,
  tooltipVideos: true,
  helpMenu: true,
  brandingQueryParam: true,
  appName: null,
  legacyIcon: false,
};

function defaultFeatures(): AppFeatures {
  const env = (import.meta as unknown as { env?: Record<string, unknown> }).env ?? {};
  // Unit tests keep all features enabled unless explicitly overridden
  const base = env.MODE === "test" || env.VITEST ? ALL_FEATURES : APP_FEATURES;
  return resolveFeatures(base, env);
}

/** Active feature flags for the current build/run */
export const features: AppFeatures = defaultFeatures();

/** Test helper: overrides one or more feature flags in place */
export function setFeatures(overrides: Partial<AppFeatures>): void {
  Object.assign(features, overrides);
}

/** Test helper: restores feature flags to the current environment defaults */
export function resetFeatures(): void {
  Object.assign(features, defaultFeatures());
}
