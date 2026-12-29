/**
 * HL-007: the staff screen (admins only). Invite a colleague by email with
 * a role (Cognito emails them a temporary password; they set up an
 * authenticator app at first sign-in), and change existing members' roles.
 */
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Field, ErrorSummary } from '../components/Field';
import { memberName, ROLE_HINTS, ROLE_LABELS, useStaffList, type StaffRole } from '../lib/staff';

const ROLES: readonly StaffRole[] = ['staff', 'viewer', 'admin'];

const messageOf = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

export function StaffPage({ orgId }: { orgId: string }) {
  const { list, reload } = useStaffList(orgId);
  const [error, setError] = useState<string | undefined>();
  const [busyId, setBusyId] = useState<string | undefined>();

  async function changeRole(userId: string, role: StaffRole) {
    setBusyId(userId);
    setError(undefined);
    try {
      await api.post(`/orgs/${orgId}/staff/${userId}/role`, { role });
      reload();
    } catch (err) {
      setError(messageOf(err, 'We could not change the role.'));
    } finally {
      setBusyId(undefined);
    }
  }

  const isAdmin = list?.you.role === 'admin';

  return (
    <main className="page page--wide page--compact">
      <div className="stack-5">
        <div className="toolbar">
          <div className="stack-1">
            <h1 className="s-h1">Staff and roles</h1>
            <p className="s-meta">Who can see and work your organisation's cases.</p>
          </div>
          <div className="toolbar__filters">
            <Link to={`/landlord/dashboard?orgId=${orgId}`} className="btn btn--secondary">
              Back to cases
            </Link>
          </div>
        </div>

        {list && !isAdmin && <p className="error-message">Only an admin can invite staff or change roles.</p>}
        {isAdmin && <InviteForm orgId={orgId} onInvited={reload} />}
        {error && <p className="error-message">{error}</p>}

        <div className="card card--flush">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col">Role</th>
                </tr>
              </thead>
              <tbody>
                {(list?.staff ?? []).map((s) => (
                  <tr key={s.userId}>
                    <td>{memberName(list, s.userId)}</td>
                    <td>
                      {isAdmin && s.userId !== list?.you.userId ? (
                        <div className="field__control select-wrap">
                          <select
                            className="select"
                            aria-label={`Role for ${memberName(list, s.userId)}`}
                            value={s.role}
                            disabled={busyId === s.userId}
                            onChange={(e) => void changeRole(s.userId, e.target.value as StaffRole)}
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABELS[r]}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        ROLE_LABELS[s.role]
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </main>
  );
}

function InviteForm({ orgId, onInvited }: { orgId: string; onInvited: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('staff');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();
  const [done, setDone] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setDone(undefined);
    setFormError(undefined);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFieldError('Enter an email address, like name@example.com');
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    try {
      const res = await api.post<{ emailSent: boolean }>(`/orgs/${orgId}/staff-invites`, { email: email.trim(), role });
      setDone(
        res.emailSent
          ? `Invite sent to ${email.trim()}. They'll get an email with a temporary password, then set up an authenticator app when they first sign in.`
          : `${email.trim()} already has a landlord account, so they've been added without a new email. They'll see this organisation when they next sign in.`,
      );
      setEmail('');
      onInvited();
    } catch (err) {
      setFormError(messageOf(err, 'We could not send the invite.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack-4" onSubmit={submit} noValidate aria-labelledby="invite-title">
      <h2 className="s-h2" id="invite-title">
        Invite someone
      </h2>
      {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}
      <Field label="Email address" error={fieldError}>
        {({ id, describedBy, invalid }) => (
          <input id={id} type="email" className="input" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid} />
        )}
      </Field>
      <fieldset className="stack-2" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field__label">Role</legend>
        {ROLES.map((r) => (
          <label key={r} className="choice" style={{ minHeight: 52 }}>
            <input type="radio" name="invite-role" value={r} checked={role === r} onChange={() => setRole(r)} />
            <span>
              <strong>{ROLE_LABELS[r]}</strong>
              <span className="s-meta" style={{ display: 'block' }}>
                {ROLE_HINTS[r]}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="btn-row">
        <button type="submit" className="btn btn--primary" aria-busy={busy}>
          {busy ? 'Sending…' : 'Send invite'}
        </button>
      </div>
    </form>
  );
}
