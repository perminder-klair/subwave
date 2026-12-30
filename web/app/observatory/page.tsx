'use client';

// Standalone full-bleed Library Observatory. Lives outside the AdminShell grid
// but reuses the admin auth, because the library data behind it is
// admin-gated.
import { useAdminAuth } from '../../lib/adminAuth';
import SignInForm from '../../components/admin/SignInForm';
import ObservatoryApp from '../../components/observatory/ObservatoryApp';
import AdminQueryProvider from '../../components/admin/AdminQueryProvider';

export default function ObservatoryPage() {
  const { auth, needsAuth, hydrated, lockedUntil, signIn, adminFetch } = useAdminAuth();

  if (!hydrated) {
    return (
      <div className="observatory-root" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <span role="status" className="t-caption ad-muted">loading…</span>
      </div>
    );
  }

  if (!auth || needsAuth) {
    // SignInForm owns `busy`, sets aria-busy on its own <form> and disables the
    // submit while a request is in flight, so there's nothing to mirror here.
    return (
      <div className="observatory-root" style={{ justifyContent: 'center' }}>
        <div style={{ width: '100%', maxWidth: 1440, margin: '0 auto', padding: '48px 28px' }}>
          <SignInForm onSubmit={signIn} lockedUntil={lockedUntil} />
        </div>
      </div>
    );
  }

  // Its own query cache, keyed by the credential as AdminShell's is, so a
  // sign-in change drops the old session's cached reads.
  return (
    <AdminQueryProvider key={auth}>
      <ObservatoryApp adminFetch={adminFetch} />
    </AdminQueryProvider>
  );
}
