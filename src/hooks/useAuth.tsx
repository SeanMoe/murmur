import {
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { auth, googleProvider } from '../lib/firebase';
import { REALTIME_WORKER_URL } from '../lib/realtimeClient';
import { isTauriDesktop } from '../lib/tauri';
import { ensureUserProfile, updateUserProfile } from '../services/hearthApi';
import type { UserProfile } from '../types/hearth';

const PENDING_EMAIL_KEY = 'murmur_pending_email_signin';
const PENDING_HANDSHAKE_KEY = 'murmur_pending_email_handshake';

function generateHandshakeId(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  profile: UserProfile | null;
  authError: string | null;
  signingIn: boolean;
  emailLinkSentTo: string | null;
  waitingForOneClickLink: boolean;
  pendingBrowserLink: string | null;
  sendEmailSignInLink: (email: string) => Promise<void>;
  completeEmailSignInLink: (linkInput: string, emailOverride?: string) => Promise<void>;
  resetEmailSignIn: () => void;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  saveProfile: (updates: { displayName: string; photoURL: string }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function formatFirebaseAuthError(error: unknown): string | null {
  const code =
    typeof error === 'object' && error && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';

  if (code === 'auth/popup-closed-by-user') return null;
  if (code === 'auth/popup-blocked') {
    return 'Pop-up was blocked by your browser. Allow pop-ups for this site and retry.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname
        : 'tauri.localhost';
    return `This origin (${host}) is not authorized in Firebase Auth. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/unauthorized-continue-uri' || code === 'auth/invalid-continue-uri') {
    const workerHost = new URL(REALTIME_WORKER_URL).hostname;
    return `The sign-in callback domain (${workerHost}) is not authorized in Firebase Auth. Add "${workerHost}" in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/quota-exceeded') {
    return 'Firebase daily email link quota reached (free Spark plan allows 5 email sign-in links per day).';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error contacting Firebase Auth. Check your connection and try again.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Passwordless email sign-in is not enabled yet. Enable "Email/Password" → "Email link (passwordless sign-in)" in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/invalid-email') {
    return 'Enter a valid email address.';
  }
  if (code === 'auth/invalid-action-code' || code === 'auth/expired-action-code') {
    return 'That sign-in link is invalid or has expired. Request a fresh link and try again.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many sign-in attempts. Wait a moment and try again.';
  }
  console.error('Firebase Auth error:', error);
  return code
    ? `Sign-in did not complete (${code}). Please try again.`
    : 'Sign-in did not complete. Please try again.';
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [emailLinkSentTo, setEmailLinkSentTo] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem(PENDING_EMAIL_KEY);
    } catch {
      return null;
    }
  });
  const [handshakeId, setHandshakeId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem(PENDING_HANDSHAKE_KEY);
    } catch {
      return null;
    }
  });
  const [pendingBrowserLink, setPendingBrowserLink] = useState<string | null>(null);

  // Auto-complete passwordless email link when opened directly in a web browser
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const href = window.location.href;
    if (!isSignInWithEmailLink(auth, href)) return;

    let storedEmail: string | null = null;
    try {
      storedEmail = window.localStorage.getItem(PENDING_EMAIL_KEY);
    } catch {
      storedEmail = null;
    }

    if (!storedEmail) {
      setPendingBrowserLink(href);
      return;
    }

    setSigningIn(true);
    setAuthError(null);
    void signInWithEmailLink(auth, storedEmail, href)
      .then(() => {
        try {
          window.localStorage.removeItem(PENDING_EMAIL_KEY);
          window.localStorage.removeItem(PENDING_HANDSHAKE_KEY);
        } catch {
          // Ignore storage errors
        }
        setEmailLinkSentTo(null);
        setHandshakeId(null);
        setPendingBrowserLink(null);
        window.history.replaceState({}, document.title, window.location.pathname);
      })
      .catch((error: unknown) => {
        setAuthError(formatFirebaseAuthError(error));
      })
      .finally(() => {
        setSigningIn(false);
      });
  }, []);

  // Desktop 1-click email link handoff: poll the Worker until user clicks the email link in their browser
  useEffect(() => {
    if (!emailLinkSentTo || !handshakeId || user) return;

    let cancelled = false;
    let inFlight = false;
    const deadline = Date.now() + 10 * 60 * 1000;

    const pollOnce = async () => {
      if (cancelled || inFlight || Date.now() > deadline) return;
      inFlight = true;
      try {
        const res = await fetch(
          `${REALTIME_WORKER_URL}/api/auth/handoff?h=${encodeURIComponent(handshakeId)}`,
          { cache: 'no-store' },
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { ready?: boolean; link?: string };
        if (data.ready && typeof data.link === 'string' && isSignInWithEmailLink(auth, data.link)) {
          cancelled = true;
          setAuthError(null);
          setSigningIn(true);
          try {
            await signInWithEmailLink(auth, emailLinkSentTo, data.link);
            try {
              window.localStorage.removeItem(PENDING_EMAIL_KEY);
              window.localStorage.removeItem(PENDING_HANDSHAKE_KEY);
            } catch {
              // Ignore storage errors
            }
            setEmailLinkSentTo(null);
            setHandshakeId(null);
            setPendingBrowserLink(null);
          } catch (error: unknown) {
            setAuthError(formatFirebaseAuthError(error));
          } finally {
            setSigningIn(false);
          }
        }
      } catch {
        // Ignore transient network errors while polling
      } finally {
        inFlight = false;
      }
    };

    const interval = window.setInterval(() => {
      void pollOnce();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [emailLinkSentTo, handshakeId, user]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthError(null);
      if (nextUser) {
        try {
          const ensured = await ensureUserProfile({
            uid: nextUser.uid,
            displayName: nextUser.displayName,
            photoURL: nextUser.photoURL,
            email: nextUser.email,
          });
          setProfile(ensured);
        } catch (error) {
          setAuthError(
            error instanceof Error
              ? 'Could not load your profile. Please refresh and try again.'
              : 'Profile setup failed.',
          );
          setProfile(null);
        }
      } else {
        setProfile(null);
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const sendEmailSignInLink = async (rawEmail: string) => {
    const email = rawEmail.trim();
    if (!email || !email.includes('@')) {
      setAuthError('Enter a valid email address.');
      return;
    }
    setAuthError(null);
    setSigningIn(true);
    try {
      const desktop = isTauriDesktop();
      const nextHandshake = desktop ? generateHandshakeId() : null;
      const continueUrl = nextHandshake
        ? `${REALTIME_WORKER_URL}/auth/callback?h=${encodeURIComponent(nextHandshake)}`
        : window.location.origin;

      await sendSignInLinkToEmail(auth, email, {
        url: continueUrl,
        handleCodeInApp: true,
      });
      try {
        window.localStorage.setItem(PENDING_EMAIL_KEY, email);
        if (nextHandshake) {
          window.localStorage.setItem(PENDING_HANDSHAKE_KEY, nextHandshake);
        } else {
          window.localStorage.removeItem(PENDING_HANDSHAKE_KEY);
        }
      } catch {
        // Ignore storage errors
      }
      setEmailLinkSentTo(email);
      setHandshakeId(nextHandshake);
    } catch (error: unknown) {
      setAuthError(formatFirebaseAuthError(error));
    } finally {
      setSigningIn(false);
    }
  };

  const completeEmailSignInLink = async (rawLink: string, emailOverride?: string) => {
    const link = rawLink.trim();
    const email = (emailOverride ?? emailLinkSentTo ?? '').trim();
    if (!email || !email.includes('@')) {
      setAuthError('Enter the email address you requested the sign-in link for.');
      return;
    }
    if (!link || !isSignInWithEmailLink(auth, link)) {
      setAuthError(
        'Paste the full sign-in link copied from your email (it starts with https:// and includes oobCode).',
      );
      return;
    }

    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithEmailLink(auth, email, link);
      try {
        window.localStorage.removeItem(PENDING_EMAIL_KEY);
        window.localStorage.removeItem(PENDING_HANDSHAKE_KEY);
      } catch {
        // Ignore storage errors
      }
      setEmailLinkSentTo(null);
      setHandshakeId(null);
      setPendingBrowserLink(null);
      if (isSignInWithEmailLink(auth, window.location.href)) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    } catch (error: unknown) {
      setAuthError(formatFirebaseAuthError(error));
    } finally {
      setSigningIn(false);
    }
  };

  const resetEmailSignIn = () => {
    try {
      window.localStorage.removeItem(PENDING_EMAIL_KEY);
      window.localStorage.removeItem(PENDING_HANDSHAKE_KEY);
    } catch {
      // Ignore storage errors
    }
    setEmailLinkSentTo(null);
    setHandshakeId(null);
    setPendingBrowserLink(null);
    setAuthError(null);
  };

  const signInWithGoogle = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: unknown) {
      setAuthError(formatFirebaseAuthError(error));
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
  };

  const saveProfile = async (updates: { displayName: string; photoURL: string }) => {
    if (!user) return;
    const saved = await updateUserProfile(user.uid, updates);
    setProfile((prev) =>
      prev ? { ...prev, displayName: saved.displayName, photoURL: saved.photoURL } : prev,
    );
  };

  return (
    <AuthContext.Provider
      value={{
        authReady,
        user,
        profile,
        authError,
        signingIn,
        emailLinkSentTo,
        waitingForOneClickLink: Boolean(emailLinkSentTo && handshakeId),
        pendingBrowserLink,
        sendEmailSignInLink,
        completeEmailSignInLink,
        resetEmailSignIn,
        signInWithGoogle,
        signOut,
        saveProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside FirebaseProvider');
  return ctx;
}
