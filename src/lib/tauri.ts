type TauriCoreModule = typeof import('@tauri-apps/api/core');
type TauriEventModule = typeof import('@tauri-apps/api/event');

export interface NativePttStatus {
  active: boolean;
  listenerError: string | null;
}

interface PttStatePayload {
  active: boolean;
}

let coreModulePromise: Promise<TauriCoreModule> | null = null;
let eventModulePromise: Promise<TauriEventModule> | null = null;

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function loadTauriCore(): Promise<TauriCoreModule> {
  if (!coreModulePromise) {
    coreModulePromise = import('@tauri-apps/api/core');
  }
  return coreModulePromise;
}

function loadTauriEvent(): Promise<TauriEventModule> {
  if (!eventModulePromise) {
    eventModulePromise = import('@tauri-apps/api/event');
  }
  return eventModulePromise;
}

export async function setNativePttBinding(binding: string): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    const { invoke } = await loadTauriCore();
    await invoke('set_ptt_binding', { binding });
  } catch (error) {
    console.warn('Failed to update native PTT binding', error);
  }
}

export async function getNativePttStatus(): Promise<NativePttStatus | null> {
  if (!isTauriDesktop()) return null;
  try {
    const { invoke } = await loadTauriCore();
    return await invoke<NativePttStatus>('get_ptt_status');
  } catch {
    return null;
  }
}

export async function listenNativePttState(
  onState: (active: boolean) => void,
): Promise<() => void> {
  if (!isTauriDesktop()) return () => undefined;
  const { listen } = await loadTauriEvent();
  const unlisten = await listen<PttStatePayload>('ptt-state', (event) => {
    onState(Boolean(event.payload?.active));
  });
  return unlisten;
}

export async function openExternalUrl(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

  if (isTauriDesktop()) {
    try {
      const { invoke } = await loadTauriCore();
      await invoke('open_external_url', { url: parsed.toString() });
      return;
    } catch (error) {
      console.warn('Failed to open external URL via Tauri command:', error);
    }
  }

  window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
}
