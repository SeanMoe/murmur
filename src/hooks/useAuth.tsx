import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { auth, googleProvider } from '../lib/firebase';
import { ensureUserProfile, updateDisplayName } from '../services/hearthApi';
import type { UserProfile } from '../types/hearth';

interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  profile: UserProfile | null;
  authError: string | null;
  signingIn: boolean;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  saveDisplayName: (name: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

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

  const signInWithGoogle = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError(null);
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Pop-up was blocked by your browser. Allow pop-ups for this site and retry.');
      } else {
        setAuthError('Sign-in did not complete. Please try again.');
      }
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
  };

  const saveDisplayName = async (nextName: string) => {
    if (!user) return;
    const saved = await updateDisplayName(user.uid, nextName);
    setProfile((prev) => (prev ? { ...prev, displayName: saved } : prev));
  };

  return (
    <AuthContext.Provider
      value={{
        authReady,
        user,
        profile,
        authError,
        signingIn,
        signInWithGoogle,
        signOut,
        saveDisplayName,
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
