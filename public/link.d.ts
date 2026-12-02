// public/link.js の型（src/link.test.ts から読むため）
export declare const normalizeUrl: (s: string) => string | null;
export declare const linkMarkdown: (url: string, name?: string) => string | null;
export declare const appendLink: (body: string | null | undefined, url: string, name?: string) => string | null;
