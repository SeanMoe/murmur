import { ArrowDownToLine, ArrowRight, KeyRound, Loader2, Mail, Palette, Volume2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { AppUpdaterState } from '../hooks/useAppUpdater';
import { useAuth } from '../hooks/useAuth';
import { isTauriDesktop } from '../lib/tauri';
import type { AppTheme } from '../lib/theme';

const BACKDROP_URL = '/src/assets/images/signin_ambient_backdrop_1797795196083.jpg';

interface SignInScreenProps {
  theme: AppTheme;
  onToggleTheme: () => void;
  updater?: AppUpdaterState;
}

export function SignInScreen({ theme, onToggleTheme, updater }: SignInScreenProps) {
  const {
    signInWithGoogle,
    sendEmailSignInLink,
    completeEmailSignInLink,
    resetEmailSignIn,
    emailLinkSentTo,
    waitingForOneClickLink,
    pendingBrowserLink,
    signingIn,
    authError,
  } = useAuth();

  const [email, setEmail] = useState(emailLinkSentTo || '');
  const [pastedLink, setPastedLink] = useState('');
  const [showManualPaste, setShowManualPaste] = useState(false);
  const isDesktop = isTauriDesktop();

  const handleSendLink = async (e: FormEvent) => {
    e.preventDefault();
    await sendEmailSignInLink(email);
  };

  const handleVerifyLink = async (e: FormEvent) => {
    e.preventDefault();
    await completeEmailSignInLink(pendingBrowserLink || pastedLink, email || emailLinkSentTo || '');
  };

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
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-xl font-semibold tracking-tight text-[#EAE6E1] whitespace-nowrap shrink-0">
              Murmur
            </span>
            {updater?.currentVersion && (
              <span className="font-mono text-xs tabular-nums text-[#76716A]">
                v{updater.currentVersion}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {updater && updater.availableVersion && !updater.dismissed && (
              <button
                type="button"
                disabled={updater.status === 'downloading' || updater.status === 'installing'}
                onClick={() => void updater.installUpdate()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#1E1C1A]/90 px-3 py-1.5 text-xs font-medium text-[#8EC2A8] transition-colors hover:bg-[#262422] disabled:opacity-60"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
                <span>
                  {updater.status === 'downloading'
                    ? updater.progressPercent !== null
                      ? `Updating ${updater.progressPercent}%…`
                      : 'Downloading…'
                    : updater.status === 'installing'
                      ? 'Installing…'
                      : `Install v${updater.availableVersion}`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A]/80 px-3 py-1.5 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
              title="Switch color scheme"
            >
              <Palette className="h-3.5 w-3.5" />
              <span>{theme === 'midnight' ? 'Midnight' : 'Hearth'}</span>
            </button>
          </div>
        </header>

        <main className="my-auto max-w-xl py-10">
          <h1 className="font-display text-4xl font-semibold leading-[1.12] tracking-tight text-[#EAE6E1] [text-wrap:balance] sm:text-5xl">
            Simple group chats with a voice room always open.
          </h1>
          <p className="mt-5 max-w-md text-base leading-relaxed text-[#9E9890]">
            Named groups for your close friends, simple reactions, and a drop-in voice room built
            straight into each chat—no servers and far fewer notifications.
          </p>

          <div className="mt-8 max-w-sm space-y-4">
            {pendingBrowserLink ? (
              <form
                onSubmit={(e) => void handleVerifyLink(e)}
                className="space-y-3 rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A]/90 p-4 backdrop-blur-sm"
              >
                <div className="text-xs font-medium text-[#EAE6E1]">
                  Confirm your email to finish signing in
                </div>
                <input
                  type="email"
                  required
                  autoFocus
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#161514] px-3 text-sm text-[#EAE6E1] placeholder:text-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={signingIn || !email.trim()}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-[#EAE6E1] px-4 text-sm font-semibold text-[#161514] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <KeyRound className="h-4 w-4" />
                    <span>{signingIn ? 'Verifying…' : 'Complete sign-in'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetEmailSignIn}
                    className="h-10 rounded-lg px-3 text-xs font-medium text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : emailLinkSentTo ? (
              <form
                onSubmit={(e) => void handleVerifyLink(e)}
                className="space-y-3 rounded-xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A]/90 p-4 backdrop-blur-sm"
              >
                <div className="flex items-start gap-2.5">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[#6E9E87]" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#EAE6E1]">
                      Sign-in link sent to{' '}
                      <span className="font-mono text-[#6E9E87]">{emailLinkSentTo}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[#9E9890]">
                      {isDesktop && waitingForOneClickLink
                        ? 'Open the email and click the sign-in link—Murmur will sign you in automatically.'
                        : 'Click the link in your email, or paste the sign-in link URL below.'}
                    </p>
                  </div>
                </div>

                {isDesktop && waitingForOneClickLink && (
                  <div className="flex items-center gap-2 rounded-lg border border-[rgba(255,248,240,0.08)] bg-[#161514]/80 px-3 py-2 text-xs text-[#9E9890]">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#6E9E87]" />
                    <span>Waiting for you to click the email link…</span>
                  </div>
                )}

                {(!isDesktop || !waitingForOneClickLink || showManualPaste) ? (
                  <>
                    <input
                      type="url"
                      required
                      autoFocus={!waitingForOneClickLink}
                      placeholder="Paste sign-in link from your email…"
                      value={pastedLink}
                      onChange={(e) => setPastedLink(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#161514] px-3 font-mono text-xs text-[#EAE6E1] placeholder:font-sans placeholder:text-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
                    />

                    <button
                      type="submit"
                      disabled={signingIn || !pastedLink.trim()}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#EAE6E1] px-4 text-sm font-semibold text-[#161514] transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <KeyRound className="h-4 w-4" />
                      <span>{signingIn ? 'Verifying…' : 'Verify & sign in'}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowManualPaste(true)}
                    className="text-[11px] text-[#76716A] underline-offset-2 transition-colors hover:text-[#EAE6E1] hover:underline"
                  >
                    Opened on another device? Paste link manually
                  </button>
                )}

                <div className="flex items-center justify-between pt-0.5 text-[11px] text-[#9E9890]">
                  <button
                    type="button"
                    disabled={signingIn}
                    onClick={() => void sendEmailSignInLink(emailLinkSentTo)}
                    className="transition-colors hover:text-[#EAE6E1] disabled:opacity-50"
                  >
                    Resend link
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPastedLink('');
                      resetEmailSignIn();
                    }}
                    className="transition-colors hover:text-[#EAE6E1]"
                  >
                    Use a different email
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={(e) => void handleSendLink(e)} className="space-y-2.5">
                <label htmlFor="signin-email" className="block text-xs font-medium text-[#9E9890]">
                  Passwordless email sign-in
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="signin-email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="h-11 min-w-0 flex-1 rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#1E1C1A]/90 px-3.5 text-sm text-[#EAE6E1] placeholder:text-[#76716A] outline-none transition-colors focus:border-[#7B8FA1]"
                  />
                  <button
                    type="submit"
                    disabled={signingIn || !email.trim()}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#EAE6E1] px-4 text-sm font-semibold text-[#161514] transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7B8FA1] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
                  >
                    <span>{signingIn ? 'Sending…' : 'Send link'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
                <p className="text-[11px] text-[#76716A]">
                  No passwords—we email a one-time sign-in link whenever you authenticate.
                </p>
              </form>
            )}

            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-[rgba(255,248,240,0.08)]" />
              <span className="text-[11px] uppercase tracking-wider text-[#76716A]">or</span>
              <div className="h-px flex-1 bg-[rgba(255,248,240,0.08)]" />
            </div>

            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border border-[rgba(255,248,240,0.12)] bg-[#1E1C1A]/80 px-5 text-sm font-medium text-[#EAE6E1] transition-colors hover:border-[rgba(255,248,240,0.22)] hover:bg-[#262422] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7B8FA1] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EAE6E1"
                  d="M21.35 11.1H12v2.9h5.35c-.23 1.5-1.75 4.4-5.35 4.4-3.22 0-5.85-2.66-5.85-5.94S8.78 6.52 12 6.52c1.83 0 3.06.78 3.76 1.45l2.56-2.46C16.68 3.98 14.55 3 12 3 7.03 3 3 7.03 3 12s4.03 9 9 9c5.19 0 8.63-3.65 8.63-8.79 0-.59-.06-1.04-.14-1.49z"
                />
              </svg>
              <span>{signingIn ? 'Signing in…' : 'Continue with Google'}</span>
            </button>
          </div>

          {authError && (
            <p className="mt-4 max-w-md text-sm text-[#C96D61]" role="alert">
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
