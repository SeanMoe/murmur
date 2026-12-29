import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isTauriDesktop } from '../lib/tauri';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  updateStatus: string | null;
  updating: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '', updateStatus: null, updating: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    let message = 'Something went wrong while syncing with Murmur.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      if (error.message) message = error.message;
    }
    return { hasError: true, message };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info);
  }

  private handleEmergencyUpdate = async () => {
    if (!isTauriDesktop() || this.state.updating) return;
    this.setState({ updating: true, updateStatus: 'Checking for updates…' });
    try {
      const [{ check }, { relaunch }] = await Promise.all([
        import('@tauri-apps/plugin-updater'),
        import('@tauri-apps/plugin-process'),
      ]);
      const update = await check();
      if (!update) {
        this.setState({ updating: false, updateStatus: 'No newer update published yet.' });
        return;
      }
      this.setState({ updateStatus: `Downloading v${update.version}…` });
      await update.downloadAndInstall();
      await relaunch();
    } catch (err) {
      this.setState({
        updating: false,
        updateStatus: err instanceof Error ? err.message : 'Update check failed.',
      });
    }
  };

  render() {
    if (this.state.hasError) {
      const desktop = isTauriDesktop();
      return (
        <div className="flex h-screen w-full items-center justify-center bg-[#161514] px-6 text-[#EAE6E1]">
          <div className="max-w-md rounded-xl border border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] p-6">
            <h1 className="text-lg font-semibold tracking-tight text-[#EAE6E1]">
              Unable to load Murmur
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[#9E9890]">{this.state.message}</p>
            {this.state.updateStatus && (
              <p className="mt-2 text-xs text-[#8EC2A8]">{this.state.updateStatus}</p>
            )}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-[#7B8FA1] px-4 py-2 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6]"
              >
                Reload app
              </button>
              {desktop && (
                <button
                  type="button"
                  disabled={this.state.updating}
                  onClick={() => void this.handleEmergencyUpdate()}
                  className="rounded-lg bg-[#262422] px-4 py-2 text-sm font-medium text-[#EAE6E1] transition-colors hover:bg-[#2D2A27] disabled:opacity-60"
                >
                  {this.state.updating ? 'Updating…' : 'Check for update'}
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
