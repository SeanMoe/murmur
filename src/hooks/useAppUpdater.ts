import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauriDesktop } from '../lib/tauri';

export type UpdaterStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'installing' | 'error';

export interface AppUpdaterState {
  currentVersion: string | null;
  availableVersion: string | null;
  status: UpdaterStatus;
  progressPercent: number | null;
  error: string | null;
  dismissed: boolean;
  checkNow: () => Promise<void>;
  installUpdate: () => Promise<void>;
  dismiss: () => void;
}

type PendingUpdate = NonNullable<
  Awaited<ReturnType<typeof import('@tauri-apps/plugin-updater').check>>
>;

const INITIAL_CHECK_DELAY_MS = 3_000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

interface UseAppUpdaterOptions {
  onBeforeInstall?: () => Promise<void>;
}

export function useAppUpdater(options?: UseAppUpdaterOptions): AppUpdaterState {
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [status, setStatus] = useState<UpdaterStatus>('idle');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const pendingUpdateRef = useRef<PendingUpdate | null>(null);
  const statusRef = useRef<UpdaterStatus>('idle');
  const onBeforeInstallRef = useRef(options?.onBeforeInstall);
  statusRef.current = status;
  onBeforeInstallRef.current = options?.onBeforeInstall;

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    void import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((ver) => {
        if (!cancelled) setCurrentVersion(ver);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const runCheck = useCallback(async (manual: boolean) => {
    if (!isTauriDesktop()) return;
    if (
      statusRef.current === 'downloading' ||
      statusRef.current === 'installing' ||
      statusRef.current === 'checking'
    ) {
      return;
    }

    if (manual) {
      setStatus('checking');
      setError(null);
      setDismissed(false);
    }

    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      if (update) {
        if (pendingUpdateRef.current && pendingUpdateRef.current !== update) {
          void pendingUpdateRef.current.close().catch(() => undefined);
        }
        pendingUpdateRef.current = update;
        setAvailableVersion(update.version);
        setStatus('available');
        setDismissed(false);
        setError(null);
      } else if (manual) {
        setStatus('up-to-date');
        window.setTimeout(() => {
          setStatus((prev) => (prev === 'up-to-date' ? 'idle' : prev));
        }, 2500);
      }
    } catch (err) {
      if (manual) {
        setStatus('error');
        setError(err instanceof Error ? err.message : 'Could not check for updates.');
      }
    }
  }, []);

  const checkNow = useCallback(async () => {
    await runCheck(true);
  }, [runCheck]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    const initialTimer = window.setTimeout(() => {
      void runCheck(false);
    }, INITIAL_CHECK_DELAY_MS);
    const interval = window.setInterval(() => {
      void runCheck(false);
    }, PERIODIC_CHECK_INTERVAL_MS);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      if (pendingUpdateRef.current) {
        void pendingUpdateRef.current.close().catch(() => undefined);
        pendingUpdateRef.current = null;
      }
    };
  }, [runCheck]);

  const installUpdate = useCallback(async () => {
    const update = pendingUpdateRef.current;
    if (!update || statusRef.current === 'downloading' || statusRef.current === 'installing') {
      return;
    }

    setError(null);
    setStatus('downloading');
    setProgressPercent(0);

    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await update.download((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          setProgressPercent(totalBytes > 0 ? 0 : null);
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            setProgressPercent(Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else if (event.event === 'Finished') {
          setProgressPercent(100);
          setStatus('installing');
        }
      });

      setStatus('installing');
      // Cleanly leave any active voice call before the Windows installer exits the app
      if (onBeforeInstallRef.current) {
        await onBeforeInstallRef.current().catch(() => undefined);
      }

      await update.install();

      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : 'Update failed. Try again later.');
    }
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
  }, []);

  return {
    currentVersion,
    availableVersion,
    status,
    progressPercent,
    error,
    dismissed,
    checkNow,
    installUpdate,
    dismiss,
  };
}
