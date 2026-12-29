/**
 * HL-008: "Download evidence pack". Asks the API to build the pack (a ZIP
 * with a PDF, photos, the ledger, daily anchors and an offline checker),
 * then starts the download from the short-lived link it returns. The API
 * needs the sign-in token, so this can't be a plain link.
 */
import { useState } from 'react';
import { api, ApiError } from '../lib/api';

interface PackResponse {
  readonly downloadUrl: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly missingAttachments: readonly string[];
}

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function EvidencePackButton({
  caseId,
  label = 'Download evidence pack',
  variant = 'secondary',
  block = false,
  audience,
}: {
  caseId: string;
  label?: string;
  variant?: 'primary' | 'secondary';
  block?: boolean;
  audience: 'tenant' | 'staff';
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState<PackResponse | undefined>();

  async function download() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const pack = await api.get<PackResponse>(`/cases/${caseId}/evidence-pack`);
      setDone(pack);
      window.location.assign(pack.downloadUrl);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? "We couldn't find this case." : "We couldn't make the evidence pack. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack-2">
      <button
        type="button"
        className={`btn btn--${variant}${block ? ' btn--block' : ''}`}
        onClick={() => void download()}
        aria-busy={busy}
        disabled={busy}
      >
        {busy ? 'Preparing pack…' : label}
      </button>
      {error && (
        <p className="t-hint" role="alert">
          {error}
        </p>
      )}
      {done && !error && (
        <p className="t-hint" role="status">
          {`Your download (${done.fileName}, ${sizeLabel(done.sizeBytes)}) should start now. `}
          {audience === 'tenant'
            ? 'It has a PDF of your case, your photos, and a checker anyone can open to confirm nothing has been changed.'
            : 'It has a PDF with the duty-by-duty table and timeline, the photos and documents, the sealed ledger, daily anchors, and verify.html, an offline checker for third parties.'}
          {done.missingAttachments.length > 0 && ` ${done.missingAttachments.length} file(s) could not be included; the pack says which.`}
        </p>
      )}
    </div>
  );
}
