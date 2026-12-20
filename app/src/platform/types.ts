export interface PlatformLifecycle {
  startServer(remote?: boolean, modelsDir?: string | null): Promise<string>;
}

export interface PlatformMetadata {
  isTauri: boolean;
}

export interface Platform {
  lifecycle: PlatformLifecycle;
  metadata: PlatformMetadata;
}
