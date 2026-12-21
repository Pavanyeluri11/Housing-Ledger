/**
 * Emergency banner — visual system section 08. Seriousness comes from a
 * heavy top rule, a bold heading and one clear next step. The body stays
 * dark ink on a barely-tinted ground; red is used only for the rule, the
 * icon and the call button. role="region" (not role="alert") so it is not
 * re-announced on every re-render. No animation, no dismiss.
 *
 * PRD Flow C step 2 / section 10: shown above every emergency hazard flow.
 */
import { useId } from 'react';

export function EmergencyBanner({ emergencyPhone }: { emergencyPhone?: string }) {
  const headingId = useId();
  const tel = emergencyPhone?.replace(/[^\d+]/g, '');
  return (
    <section className="emergency" role="region" aria-labelledby={headingId}>
      <div className="emergency__head">
        <span className="emergency__icon" aria-hidden="true">
          !
        </span>
        <h2 className="emergency__title" id={headingId}>
          This may be an emergency
        </h2>
      </div>
      <p>Your landlord must look into this and make it safe within 24 hours of your report. You can carry on reporting below.</p>
      <p className="emergency__strong">If anyone is in danger right now, call 999.</p>
      {tel ? (
        <a className="btn btn--danger btn--block" href={`tel:${tel}`}>
          Call your landlord's emergency line: {emergencyPhone}
        </a>
      ) : (
        <p>Phone your landlord's emergency repairs line as well, straight away.</p>
      )}
    </section>
  );
}

/** Compact strip for staff case headers. */
export function EmergencyStrip({ countdown }: { countdown?: string }) {
  return (
    <div className="emergency-strip" role="region" aria-label="Emergency hazard">
      <span className="emergency-strip__title">
        <span className="emergency-strip__icon" aria-hidden="true">
          !
        </span>
        Emergency hazard
      </span>
      <span>Make safe within 24 hours of report</span>
      {countdown && <strong style={{ color: 'var(--danger)' }}>{countdown}</strong>}
    </div>
  );
}
