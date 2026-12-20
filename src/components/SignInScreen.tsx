import { Volume2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

const BACKDROP_URL = '/src/assets/images/signin_ambient_backdrop_1797795196083.jpg';

export function SignInScreen() {
  const { signInWithGoogle, signingIn, authError } = useAuth();

  return (
    <div className="relative flex min-h-screen w-full overflow-hidden bg-[#161514] text-[#EAE6E1]">
      {/* Full-bleed atmospheric acoustic studio backdrop */}
      <img
        src={BACKDROP_URL}
        alt=""
        referrerPolicy="no-referrer"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
      />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#161514] via-[#161514]/88 to-[#161514]/45" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#161514] via-transparent to-[#161514]/40" />

      <div className="relative z-10 flex w-full flex-col justify-between px-8 py-10 sm:px-14 lg:px-20">
        <header className="flex items-center justify-between">
          <span className="font-display text-xl font-semibold tracking-tight text-[#EAE6E1] whitespace-nowrap shrink-0">
            Murmur
          </span>
        </header>

        <main className="my-auto max-w-xl py-12">
          <h1 className="font-display text-4xl font-semibold leading-[1.12] tracking-tight text-[#EAE6E1] [text-wrap:balance] sm:text-5xl">
            Simple group chats with a voice room always open.
          </h1>
          <p className="mt-5 max-w-md text-base leading-relaxed text-[#9E9890]">
            Named groups for your close friends, simple reactions, and a drop-in voice room built
            straight into each chat—no servers and far fewer notifications.
          </p>

          <div className="mt-9 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="inline-flex h-11 items-center justify-center gap-3 rounded-lg bg-[#EAE6E1] px-6 text-sm font-semibold text-[#161514] transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7B8FA1] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#161514"
                  d="M21.35 11.1H12v2.9h5.35c-.23 1.5-1.75 4.4-5.35 4.4-3.22 0-5.85-2.66-5.85-5.94S8.78 6.52 12 6.52c1.83 0 3.06.78 3.76 1.45l2.56-2.46C16.68 3.98 14.55 3 12 3 7.03 3 3 7.03 3 12s4.03 9 9 9c5.19 0 8.63-3.65 8.63-8.79 0-.59-.06-1.04-.14-1.49z"
                />
              </svg>
              <span>{signingIn ? 'Signing in…' : 'Continue with Google'}</span>
            </button>
          </div>

          {authError && (
            <p className="mt-4 text-sm text-[#C96D61]" role="alert">
              {authError}
            </p>
          )}
        </main>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[rgba(255,248,240,0.08)] pt-6 text-xs text-[#76716A]">
          <span className="inline-flex items-center gap-1.5 text-[#9E9890]">
            <Volume2 className="h-3.5 w-3.5 text-[#6E9E87]" aria-hidden="true" />
            Silent drop-in voice
          </span>
          <span aria-hidden="true">·</span>
          <span>No servers or role trees</span>
          <span aria-hidden="true">·</span>
          <span>Shareable friend codes, no public emails</span>
        </footer>
      </div>
    </div>
  );
}
