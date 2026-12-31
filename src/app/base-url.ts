/**
 * Resolves a public path against Vite's configured `BASE_URL`
 * so subpath (eg GHPages `/gravit/`) work the same
 */
export function withBaseUrl(relativePath: string): string {
  const rawBase = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL;
  const base = rawBase && rawBase.length ? rawBase : "/";
  const normalized = base.endsWith("/") ? base : `${base}/`;
  return normalized + relativePath.replace(/^\/+/, "");
}
