export interface StandaloneMutationEvent {
  docId: string;
  revision: number | null;
  invalidatedIds: string[];
}

export interface StandaloneSaveResult {
  saved: boolean;
  cancelled?: boolean;
  filename?: string;
  mode?: 'overwrite' | 'picker' | 'download';
}

export interface StandaloneHost {
  readonly active: true;
  readonly initialTitle: string | null;
  readonly initialActiveDocId: string | null;
  readonly suggestedFilename: string;
  isDirty(): boolean;
  setActiveDocId(docId: string | null): void;
  setTitle(title: string | null): void;
  onDirtyChange(cb: (dirty: boolean) => void): () => void;
  onMutation(cb: (event: StandaloneMutationEvent) => void): () => void;
  buildHtml(): string;
  save(opts?: { saveAs?: boolean }): Promise<StandaloneSaveResult>;
  markSaved(): void;
}

declare global {
  interface Window {
    __bimboStandalone?: StandaloneHost;
    __bimboStandaloneDeferred?: boolean;
  }
}

export function getStandaloneHost(): StandaloneHost | null {
  if (typeof window === 'undefined') return null;
  return window.__bimboStandalone ?? null;
}

export function registerStandaloneHost(host: StandaloneHost): void {
  if (typeof window !== 'undefined') {
    window.__bimboStandalone = host;
  }
}
