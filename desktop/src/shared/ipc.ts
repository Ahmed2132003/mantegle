// IPC contracts shared by main, preload and renderer. Types and constants only (no runtime logic).

/** Channel-name constants. P12B defines no channels yet; later parts add theirs here. */
export const IPC_CHANNELS = {} as const;

/** Read-only API exposed by the preload script as `window.mantegle`. */
export interface MantegleApi {
  readonly platform: NodeJS.Platform;
}

declare global {
  interface Window {
    mantegle?: MantegleApi;
  }
}
