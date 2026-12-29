/**
 * HL-017: staff screen to add properties and create/revoke tenant invites.
 * Reached from the landlord dashboard. Uses GET/POST /orgs/{orgId}/properties,
 * POST .../invites and POST .../invites/{inviteId}/revoke.
 *
 * The invite code is shown once, straight after it's created (only its hash
 * is stored), so the page keeps it in memory with a copy button until the
 * page is left.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Field, ErrorSummary } from '../components/Field';

type InviteStatus = 'active' | 'revoked' | 'expired' | 'used_up';

interface InviteView {
  readonly inviteId: string;
  readonly maxUses: number;
  readonly uses: number;
  readonly usesLeft: number;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly status: InviteStatus;
}

interface PropertyView {
  readonly propertyId: string;
  readonly addressLines: readonly string[];
  readonly postcode: string;
  readonly unitRef?: string;
  readonly createdAt: string;
  readonly invites: readonly InviteView[];
}

const STATUS_BADGE: Record<InviteStatus, { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'badge--active' },
  revoked: { label: 'Revoked', cls: 'badge--off' },
  expired: { label: 'Expired', cls: 'badge--ended' },
  used_up: { label: 'Used', cls: 'badge--done' },
};

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });

function messageOf(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const body = err.body as { errors?: Array<{ message: string }> } | undefined;
    if (body?.errors?.length) return body.errors.map((e) => e.message).join('. ');
    if (err.status === 401) return 'Your session has expired. Please sign in again.';
    if (err.message && !err.message.startsWith('HTTP')) return err.message;
  }
  return fallback;
}

export function PropertiesPage({ orgId }: { orgId: string }) {
  const [properties, setProperties] = useState<PropertyView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>();
  // Codes created on this visit, by inviteId. Never stored server-side in plaintext.
  const [newCodes, setNewCodes] = useState<Record<string, string>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ properties: PropertyView[] }>(`/orgs/${orgId}/properties`);
      setProperties(result.properties);
      setLoadError(undefined);
    } catch (err) {
      setLoadError(messageOf(err, 'We could not load your properties.'));
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function createInvite(propertyId: string) {
    setBusyKey(`create:${propertyId}`);
    setRowError((e) => ({ ...e, [propertyId]: '' }));
    try {
      const result = await api.post<{ inviteId: string; code: string }>(`/orgs/${orgId}/properties/${propertyId}/invites`, {});
      setNewCodes((c) => ({ ...c, [result.inviteId]: result.code }));
      await load();
    } catch (err) {
      setRowError((e) => ({ ...e, [propertyId]: messageOf(err, 'We could not create an invite.') }));
    } finally {
      setBusyKey(undefined);
    }
  }

  async function revoke(propertyId: string, inviteId: string) {
    if (!window.confirm('Revoke this invite? Anyone holding the code will no longer be able to use it.')) return;
    setBusyKey(`revoke:${inviteId}`);
    setRowError((e) => ({ ...e, [propertyId]: '' }));
    try {
      await api.post(`/orgs/${orgId}/properties/${propertyId}/invites/${inviteId}/revoke`, {});
      await load();
    } catch (err) {
      setRowError((e) => ({ ...e, [propertyId]: messageOf(err, 'We could not revoke the invite.') }));
    } finally {
      setBusyKey(undefined);
    }
  }

  return (
    <main className="page page--wide page--compact">
      <div className="stack-5">
        <div className="toolbar">
          <div className="stack-1">
            <h1 className="s-h1">Properties</h1>
            <p className="s-meta">
              {loading ? 'Loading…' : `${properties.length} propert${properties.length === 1 ? 'y' : 'ies'}`}
            </p>
          </div>
          <div className="toolbar__filters">
            <Link to={`/landlord/dashboard?orgId=${orgId}`} className="btn btn--secondary">
              Back to open cases
            </Link>
          </div>
        </div>

        <AddPropertyForm orgId={orgId} onAdded={load} />

        {loadError && <ErrorSummary title="There is a problem">{loadError}</ErrorSummary>}

        {!loading && !loadError && properties.length === 0 && (
          <div className="empty-state">
            <p className="empty-state__title">No properties yet</p>
            <p className="empty-state__text">Add a property above, then create an invite code to give to its tenant.</p>
          </div>
        )}

        {properties.map((p) => (
          <section key={p.propertyId} className="card stack-3" aria-labelledby={`prop-${p.propertyId}`}>
            <div className="toolbar">
              <div className="stack-1">
                <h2 className="s-h2" id={`prop-${p.propertyId}`}>
                  {p.addressLines.filter(Boolean).join(', ')}
                </h2>
                <p className="s-meta">
                  {p.postcode}
                  {p.unitRef ? ` · Unit ${p.unitRef}` : ''}
                </p>
              </div>
              <div className="toolbar__filters">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void createInvite(p.propertyId)}
                  aria-busy={busyKey === `create:${p.propertyId}`}
                  disabled={busyKey !== undefined}
                >
                  {busyKey === `create:${p.propertyId}` ? 'Creating…' : 'Create invite'}
                </button>
              </div>
            </div>

            {rowError[p.propertyId] && <p className="error-message">{rowError[p.propertyId]}</p>}

            {p.invites.length === 0 ? (
              <p className="s-meta">No invites yet.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Invite code</th>
                    <th scope="col">Status</th>
                    <th scope="col">Uses left</th>
                    <th scope="col">Expires</th>
                    <th scope="col">
                      <span className="visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.invites.map((i) => {
                    const code = newCodes[i.inviteId];
                    const badge = STATUS_BADGE[i.status];
                    return (
                      <tr key={i.inviteId}>
                        <td>{code ? <CodeWithCopy code={code} /> : <span className="s-meta">Shown only when created</span>}</td>
                        <td>
                          <span className={`badge ${badge.cls}`}>
                            <span className="badge__marker marker--dot" aria-hidden="true" />
                            {badge.label}
                          </span>
                        </td>
                        <td>
                          {i.usesLeft} of {i.maxUses}
                        </td>
                        <td>{DATE_FMT.format(new Date(i.expiresAt))}</td>
                        <td>
                          {i.status === 'active' && (
                            <button
                              type="button"
                              className="btn btn--secondary"
                              onClick={() => void revoke(p.propertyId, i.inviteId)}
                              aria-busy={busyKey === `revoke:${i.inviteId}`}
                              disabled={busyKey !== undefined}
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        ))}
      </div>
    </main>
  );
}

function CodeWithCopy({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <span style={{ display: 'inline-flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="mono" style={{ fontSize: '1.1em', fontWeight: 600 }}>
        {code}
      </span>
      <button type="button" className="btn btn--secondary" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy code'}
      </button>
      <span className="visually-hidden" aria-live="polite">
        {copied ? 'Invite code copied' : ''}
      </span>
    </span>
  );
}

function AddPropertyForm({ orgId, onAdded }: { orgId: string; onAdded: () => Promise<void> }) {
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [town, setTown] = useState('');
  const [postcode, setPostcode] = useState('');
  const [unitRef, setUnitRef] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | undefined>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!line1.trim()) next['line1'] = 'Enter the first line of the address';
    if (!/^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i.test(postcode.trim())) next['postcode'] = 'Enter a real UK postcode, like SW1A 1AA';
    setErrors(next);
    setAdded(undefined);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    setFormError(undefined);
    try {
      await api.post(`/orgs/${orgId}/properties`, {
        addressLines: [line1, line2, town].map((l) => l.trim()).filter(Boolean),
        postcode: postcode.trim(),
        ...(unitRef.trim() ? { unitRef: unitRef.trim() } : {}),
      });
      setAdded(line1.trim());
      setLine1('');
      setLine2('');
      setTown('');
      setPostcode('');
      setUnitRef('');
      await onAdded();
    } catch (err) {
      setFormError(
        err instanceof ApiError && err.status === 400 && /role/.test(err.message)
          ? 'Only an organisation admin can add properties.'
          : messageOf(err, 'We could not add the property.'),
      );
    } finally {
      setBusy(false);
    }
  }

  const text = (label: string, key: string, value: string, set: (v: string) => void, opts: { optional?: boolean; autoComplete?: string; short?: boolean } = {}) => (
    <Field label={label} error={errors[key]} {...(opts.optional ? { optional: true } : {})}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          type="text"
          className={`input${opts.short ? ' input--short' : ''}`}
          value={value}
          onChange={(e) => set(e.target.value)}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          {...(opts.autoComplete ? { autoComplete: opts.autoComplete } : {})}
        />
      )}
    </Field>
  );

  return (
    <form className="card stack-4" onSubmit={submit} noValidate aria-labelledby="add-property-title">
      <h2 className="s-h2" id="add-property-title">
        Add a property
      </h2>
      {formError && <ErrorSummary title="There is a problem">{formError}</ErrorSummary>}
      {added && (
        <p className="notice" role="status">
          Added {added}. Create an invite for it below.
        </p>
      )}
      <div>
        {text('Address line 1', 'line1', line1, setLine1, { autoComplete: 'address-line1' })}
        {text('Address line 2', 'line2', line2, setLine2, { optional: true, autoComplete: 'address-line2' })}
        {text('Town or city', 'town', town, setTown, { optional: true, autoComplete: 'address-level2' })}
        {text('Postcode', 'postcode', postcode, setPostcode, { autoComplete: 'postal-code', short: true })}
        {text('Unit reference', 'unitRef', unitRef, setUnitRef, { optional: true, short: true })}
      </div>
      <div className="btn-row">
        <button type="submit" className="btn btn--primary" aria-busy={busy}>
          {busy ? 'Adding…' : 'Add property'}
        </button>
      </div>
    </form>
  );
}
