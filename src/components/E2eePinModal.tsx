import { AlertTriangle, Eye, EyeOff, KeyRound, Loader2, Lock, ShieldCheck, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { validatePinFormat } from '../lib/e2ee';

export type PinModalMode = 'setup' | 'unlock' | 'change';

interface E2eePinModalProps {
  mode: PinModalMode;
  onSetupPin: (pin: string) => Promise<void>;
  onUnlockPin: (pin: string) => Promise<void>;
  onResetWithNewPin: (newPin: string) => Promise<void>;
  onChangePin: (currentPin: string, newPin: string) => Promise<void>;
  onClose?: () => void;
  onSignOut?: () => void;
}

export function E2eePinModal({
  mode,
  onSetupPin,
  onUnlockPin,
  onResetWithNewPin,
  onChangePin,
  onClose,
  onSignOut,
}: E2eePinModalProps) {
  const [resetFlow, setResetFlow] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showDigits, setShowDigits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sanitizeDigits = (raw: string) => raw.replace(/\D/g, '').slice(0, 12);

  const isSettingNewPin = mode === 'setup' || mode === 'change' || resetFlow;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'change') {
      const curErr = validatePinFormat(currentPin);
      if (curErr) {
        setError(`Current ${curErr.toLowerCase()}`);
        return;
      }
    }

    const pinErr = validatePinFormat(pin);
    if (pinErr) {
      setError(pinErr);
      return;
    }

    if (isSettingNewPin && pin !== confirmPin) {
      setError('PINs do not match.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'setup') {
        await onSetupPin(pin);
      } else if (mode === 'change') {
        await onChangePin(currentPin, pin);
        onClose?.();
      } else if (resetFlow) {
        await onResetWithNewPin(pin);
      } else {
        await onUnlockPin(pin);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === 'setup'
      ? 'Create your encryption PIN'
      : mode === 'change'
        ? 'Change encryption PIN'
        : resetFlow
          ? 'Reset encryption key'
          : 'Unlock encrypted messages';

  const subtitle =
    mode === 'setup'
      ? 'Messages are end-to-end encrypted. Pick a 4-digit PIN (or longer) to back up your encryption key so you can read your history on other PCs.'
      : mode === 'change'
        ? 'Your existing message history stays intact — only your encrypted key backup PIN will be updated.'
        : resetFlow
          ? 'Enter a new 4-digit PIN (or longer) to generate a fresh encryption key. Previously encrypted messages will no longer be readable, while new messages will work normally.'
          : 'Enter your Murmur encryption PIN to unlock your encrypted messages on this device.';

  const submitLabel = busy
    ? mode === 'unlock' && !resetFlow
      ? 'Unlocking…'
      : 'Encrypting key…'
    : mode === 'setup'
      ? 'Save PIN & continue'
      : mode === 'change'
        ? 'Update PIN'
        : resetFlow
          ? 'Reset key & save PIN'
          : 'Unlock messages';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="e2ee-pin-modal-title"
      onClick={(e) => {
        if (mode === 'change' && onClose && e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[rgba(255,248,240,0.1)] bg-[#1E1C1A] p-6 text-[#EAE6E1] shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                resetFlow
                  ? 'bg-[#C96D61]/15 text-[#E5A39B]'
                  : 'bg-[#6E9E87]/15 text-[#8EC2A8]'
              }`}
            >
              {resetFlow ? (
                <AlertTriangle className="h-5 w-5" />
              ) : mode === 'change' ? (
                <KeyRound className="h-5 w-5" />
              ) : mode === 'setup' ? (
                <ShieldCheck className="h-5 w-5" />
              ) : (
                <Lock className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 id="e2ee-pin-modal-title" className="font-display text-base font-semibold">
                {title}
              </h2>
              <p className="mt-0.5 text-[11px] uppercase tracking-wider text-[#6E9E87]">
                End-to-End Encrypted
              </p>
            </div>
          </div>

          {mode === 'change' && onClose && (
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#9E9890] transition-colors hover:bg-[#262422] hover:text-[#EAE6E1] disabled:opacity-50"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[#9E9890]">{subtitle}</p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3.5">
          {mode === 'change' && (
            <div>
              <label
                htmlFor="e2ee-current-pin"
                className="block text-xs font-medium text-[#9E9890]"
              >
                Current PIN
              </label>
              <input
                id="e2ee-current-pin"
                type={showDigits ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                disabled={busy}
                value={currentPin}
                onChange={(e) => setCurrentPin(sanitizeDigits(e.target.value))}
                placeholder="Enter current PIN"
                className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 font-mono text-sm tracking-[0.25em] text-[#EAE6E1] placeholder:tracking-normal placeholder:text-[#76716A] outline-none transition-colors focus:border-[#6E9E87]"
              />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="e2ee-pin-input" className="block text-xs font-medium text-[#9E9890]">
                {mode === 'change' || resetFlow ? 'New PIN (4–12 digits)' : 'PIN (4–12 digits)'}
              </label>
              <button
                type="button"
                onClick={() => setShowDigits((s) => !s)}
                className="inline-flex items-center gap-1 text-[11px] text-[#76716A] transition-colors hover:text-[#EAE6E1]"
              >
                {showDigits ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                <span>{showDigits ? 'Hide' : 'Show'}</span>
              </button>
            </div>
            <input
              id="e2ee-pin-input"
              type={showDigits ? 'text' : 'password'}
              inputMode="numeric"
              autoComplete="off"
              autoFocus={mode !== 'change'}
              disabled={busy}
              value={pin}
              onChange={(e) => setPin(sanitizeDigits(e.target.value))}
              placeholder="••••"
              className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 font-mono text-sm tracking-[0.25em] text-[#EAE6E1] placeholder:tracking-[0.25em] placeholder:text-[#76716A] outline-none transition-colors focus:border-[#6E9E87]"
            />
          </div>

          {isSettingNewPin && (
            <div>
              <label
                htmlFor="e2ee-confirm-pin"
                className="block text-xs font-medium text-[#9E9890]"
              >
                Confirm PIN
              </label>
              <input
                id="e2ee-confirm-pin"
                type={showDigits ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="off"
                disabled={busy}
                value={confirmPin}
                onChange={(e) => setConfirmPin(sanitizeDigits(e.target.value))}
                placeholder="••••"
                className="mt-1.5 h-10 w-full rounded-lg border border-[rgba(255,248,240,0.1)] bg-[#161514] px-3 font-mono text-sm tracking-[0.25em] text-[#EAE6E1] placeholder:tracking-[0.25em] placeholder:text-[#76716A] outline-none transition-colors focus:border-[#6E9E87]"
              />
            </div>
          )}

          {error && (
            <p className="rounded-lg bg-[#C96D61]/15 px-3 py-2 text-xs text-[#E5A39B]" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || pin.length < 4}
            className={`mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${
              resetFlow
                ? 'bg-[#C96D61] text-[#161514] hover:bg-[#D57D71]'
                : 'bg-[#6E9E87] text-[#161514] hover:bg-[#82B19A]'
            }`}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{submitLabel}</span>
          </button>
        </form>

        <div className="mt-4 flex items-center justify-between gap-2 text-xs text-[#76716A]">
          {mode === 'unlock' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setResetFlow((prev) => !prev);
                setPin('');
                setConfirmPin('');
                setError(null);
              }}
              className="transition-colors hover:text-[#EAE6E1]"
            >
              {resetFlow ? 'Back to PIN unlock' : 'Forgot PIN?'}
            </button>
          ) : mode === 'setup' ? (
            <span>Stored locally on this PC after setup</span>
          ) : (
            <span />
          )}

          {mode !== 'change' && onSignOut && (
            <button
              type="button"
              disabled={busy}
              onClick={onSignOut}
              className="transition-colors hover:text-[#EAE6E1]"
            >
              Sign out
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
