import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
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

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-full items-center justify-center bg-[#161514] px-6 text-[#EAE6E1]">
          <div className="max-w-md rounded-xl border border-[rgba(255,248,240,0.08)] bg-[#1E1C1A] p-6">
            <h1 className="text-lg font-semibold tracking-tight text-[#EAE6E1]">
              Unable to load Murmur
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[#9E9890]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 rounded-lg bg-[#7B8FA1] px-4 py-2 text-sm font-medium text-[#161514] transition-colors hover:bg-[#90A4B6]"
            >
              Reload app
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
