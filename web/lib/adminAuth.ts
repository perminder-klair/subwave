'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AdminReadTimeoutError, runAdminRead } from './admin-read';
import { LOCK_WINDOW_MS, adminLockedUntil, attemptsLeft, wrongPasswordCopy } from './admin-lock';
import { basicToken } from './admin-credentials';

const API_URL = process.env.NEXT_PUBLIC_API_URL || '/api';
const STORAGE_KEY = 'subwave_admin_auth';

export interface SignInResult {
  ok: boolean;
  error?: string;
  /** The controller refused these credentials, rather than failing to answer. */
  rejected?: boolean;
}

export interface AdminAuth {
  auth: string | null;
  needsAuth: boolean;
  hydrated: boolean;
  lockedUntil: number | null;
  signIn: (user: string, pass: string) => Promise<SignInResult>;
  signOut: () => void;
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
}

interface AuthSnapshot {
  auth: string | null;
  needsAuth: boolean;
  hydrated: boolean;
  lockedUntil: number | null;
}

const SERVER_SNAPSHOT: AuthSnapshot = { auth: null, needsAuth: false, hydrated: false, lockedUntil: null };
let authSnapshot: AuthSnapshot = SERVER_SNAPSHOT;
// True only when the snapshot's non-null token is known to have been read
// from or successfully written to localStorage. If storage is unavailable,
// the in-memory snapshot remains a deliberate session-only fallback.
let authSnapshotPersisted = false;
let browserStoreStarted = false;
const authListeners = new Set<() => void>();
let lockTimer: ReturnType<typeof setTimeout> | null = null;

// A publish that doesn't name a lock ends it: only holdForLock() starts one.
function publishAuth({ lockedUntil = null, ...rest }: Omit<AuthSnapshot, 'lockedUntil'> & { lockedUntil?: number | null }): void {
  const next: AuthSnapshot = { ...rest, lockedUntil };
  if (
    next.auth === authSnapshot.auth
    && next.needsAuth === authSnapshot.needsAuth
    && next.hydrated === authSnapshot.hydrated
    && next.lockedUntil === authSnapshot.lockedUntil
  ) return;
  authSnapshot = next;
  for (const listener of authListeners) listener();
}

// The lock refuses every admin read, so showing the sign-in form unmounts
// AdminShell's QueryClient and its pollers, which would otherwise spin on 429s
// behind a "can't reach the controller" error. The token stays: a lock says
// nothing about it, and it is tried again the moment the lock lifts. A wrong
// one takes the ordinary 401 path from there.
function holdForLock(lockedUntil: number): void {
  publishAuth({ ...authSnapshot, needsAuth: true, lockedUntil });
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = setTimeout(() => {
    lockTimer = null;
    if (authSnapshot.lockedUntil !== lockedUntil) return;
    publishAuth({ ...authSnapshot, needsAuth: authSnapshot.auth == null, lockedUntil: null });
  }, Math.max(0, lockedUntil - Date.now()));
}

type StoredAuth = { available: true; auth: string | null } | { available: false; auth: null };

function readStoredAuthState(): StoredAuth {
  if (typeof window === 'undefined') return { available: false, auth: null };
  try {
    return { available: true, auth: localStorage.getItem(STORAGE_KEY) };
  } catch {
    return { available: false, auth: null };
  }
}

function readStoredAuth(): string | null {
  return readStoredAuthState().auth;
}

function startBrowserStore(): void {
  if (typeof window === 'undefined' || browserStoreStarted) return;
  browserStoreStarted = true;
  const stored = readStoredAuthState();
  authSnapshotPersisted = stored.available && stored.auth != null;
  publishAuth({ auth: stored.auth, needsAuth: false, hydrated: true });
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return;
    authSnapshotPersisted = event.newValue != null;
    publishAuth({
      auth: event.newValue,
      needsAuth: event.newValue == null,
      hydrated: true,
    });
  });
}

function subscribeAuth(listener: () => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

// The controller protects /settings, /debug and the admin POSTs with HTTP
// Basic. Every hook instance observes this one store so a 401 from any page
// query reaches AdminShell and unmounts its QueryClient. Same-tab writes
// publish directly; browsers emit `storage` only in other tabs.
export function useAdminAuth(): AdminAuth {
  const snapshot = useSyncExternalStore(
    subscribeAuth,
    () => authSnapshot,
    () => SERVER_SNAPSHOT,
  );

  useEffect(() => {
    startBrowserStore();
  }, []);

  // Verify against the controller BEFORE caching: cached-but-wrong creds look
  // like a successful login and then 401 every later call.
  const signIn = useCallback(async (user: string, pass: string): Promise<SignInResult> => {
    const token = basicToken(user, pass);
    let r: Response;
    try {
      r = await runAdminRead({
        signal: new AbortController().signal,
        request: signal => fetch(`${API_URL}/admin-auth`, {
          cache: 'no-store', signal,
          headers: { Authorization: `Basic ${token}` },
        }),
      });
    } catch (error) {
      return { ok: false, error: error instanceof AdminReadTimeoutError
        ? error.message
        : 'Could not reach the controller. Check the station address and your connection, then retry.' };
    }
    if (r.status === 401) {
      const left = attemptsLeft(r);
      // This guess spent the last try, so the lock is already on. Say so now
      // rather than on the next press.
      if (left === 0) {
        holdForLock(Date.now() + LOCK_WINDOW_MS);
        return { ok: false, error: '', rejected: true };
      }
      return { ok: false, error: wrongPasswordCopy(left), rejected: true };
    }
    const lockedUntil = await adminLockedUntil(r);
    if (lockedUntil) {
      holdForLock(lockedUntil);
      return { ok: false, error: '' };
    }
    if (!r.ok) return { ok: false, error: `The controller answered with an error (${r.status}). Try again in a moment.` };
    try {
      localStorage.setItem(STORAGE_KEY, token);
      authSnapshotPersisted = localStorage.getItem(STORAGE_KEY) === token;
    } catch {
      authSnapshotPersisted = false;
    }
    publishAuth({ auth: token, needsAuth: false, hydrated: true });
    return { ok: true };
  }, []);

  const signOut = useCallback(() => {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    authSnapshotPersisted = false;
    publishAuth({ auth: null, needsAuth: true, hydrated: true });
  }, []);

  const adminFetch = useCallback(async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
    // A component can request during the same commit that starts hydration, so
    // retain the persisted fallback until the external-store effect has run.
    const token = authSnapshot.auth || readStoredAuth();
    if (token) headers.Authorization = `Basic ${token}`;
    // Keeps a rejected fetch from opening the browser's native Basic Auth dialog.
    headers['X-Subwave-Console'] = '1';
    const r = await fetch(`${API_URL}${path}`, { ...init, headers });
    const lockedUntil = await adminLockedUntil(r);
    if (lockedUntil) {
      holdForLock(lockedUntil);
      return r;
    }
    if (r.status === 401) {
      // localStorage is the cross-tab source of truth even before the
      // StorageEvent lands, so read it first and re-read immediately before
      // removing that exact value: a delayed B rejection must not remove an
      // already-committed C. Best-effort — there is no compare-and-delete.
      const stored = readStoredAuthState();
      const memoryOnlyOwner = stored.available
        && stored.auth == null
        && !authSnapshotPersisted
        && authSnapshot.auth === token;
      if ((stored.available && stored.auth === token) || memoryOnlyOwner) {
        if (token && stored.auth === token) {
          try {
            if (localStorage.getItem(STORAGE_KEY) !== token) return r;
            localStorage.removeItem(STORAGE_KEY);
          } catch {
            // Storage became unavailable between check and clear; fall back
            // to the still-matching in-memory owner.
            if (authSnapshot.auth !== token) return r;
          }
        }
        authSnapshotPersisted = false;
        publishAuth({ auth: null, needsAuth: true, hydrated: true });
      } else if (!stored.available && authSnapshot.auth === token) {
        // Private-mode/storage-denied sessions still need ordinary page-owned
        // 401 teardown even though no cross-tab source can be consulted.
        authSnapshotPersisted = false;
        publishAuth({ auth: null, needsAuth: true, hydrated: true });
      }
    } else if (token && authSnapshot.auth === token && authSnapshot.needsAuth && !authSnapshot.lockedUntil) {
      // A late response for credentials already rejected must not undo the
      // shared sign-out; only the store's current token may clear this flag.
      // A public read succeeds straight through the lock, so it can't end one.
      publishAuth({ ...authSnapshot, needsAuth: false });
    }
    return r;
  }, []);

  return { ...snapshot, signIn, signOut, adminFetch };
}

export { API_URL as ADMIN_API_URL };
