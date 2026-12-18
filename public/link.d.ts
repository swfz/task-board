// public/link.js の型（src/link.test.ts から読むため）
export declare const normalizeUrl: (s: string) => string | null;
export declare const linkMarkdown: (url: string, name?: string) => string | null;
export declare const appendLink: (body: string | null | undefined, url: string, name?: string) => string | null;
export interface FoundLink {
  url: string;
  name: string;
}
export interface CollectedLink extends FoundLink {
  sources: string[];
}
export declare const extractLinks: (text: string) => FoundLink[];
export declare const collectLinks: (
  sources: { source: string; texts: string[] }[],
  prefer?: string | null,
) => CollectedLink[];
export declare const renameLink: (body: string | null | undefined, url: string, name?: string) => string | null;
export declare const renamableUrls: (body: string | null | undefined) => Set<string>;
export declare const linkKind: (url: string) => { kind: string; label: string };
export declare const linkTitle: (url: string) => string;
