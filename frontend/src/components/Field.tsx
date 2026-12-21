/**
 * Form field anatomy — visual system section 05. Order is always
 * label → hint → error → control. Instructions live in the hint, never in
 * placeholder text, because placeholders vanish while typing.
 */
import { useId, type ReactNode } from 'react';

export function Field({
  label,
  hint,
  error,
  optional,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  optional?: boolean;
  children: (props: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field${error ? ' field--error' : ''}`}>
      <label className="field__label" htmlFor={id}>
        {label}
        {optional && <span className="field__optional"> (optional)</span>}
      </label>
      {hint && (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field__error error-message" id={errorId}>
          <span className="visually-hidden">Error: </span>
          {error}
        </p>
      )}
      <div className="field__control">{children({ id, describedBy, invalid: Boolean(error) })}</div>
    </div>
  );
}

export function Checkbox({
  checked,
  onChange,
  children,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <label className="checkbox">
      <input type="checkbox" className="checkbox__input" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="checkbox__box" aria-hidden="true" />
      <span className="checkbox__text">
        {children}
        {hint && <span className="checkbox__hint">{hint}</span>}
      </span>
    </label>
  );
}

export function ErrorSummary({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="error-summary" role="alert">
      <p className="error-summary__title">{title}</p>
      {children && <div className="error-summary__body">{children}</div>}
    </div>
  );
}

export function Stepper({ current, total, label }: { current: number; total: number; label: string }) {
  return (
    <div className="stepper">
      <p className="stepper__label">
        Step {current} of {total}
        <span className="visually-hidden">: {label}</span>
      </p>
      <div className="stepper__bar" style={{ ['--steps' as string]: total }} aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={`stepper__seg${i < current ? ' stepper__seg--done' : ''}`} />
        ))}
      </div>
    </div>
  );
}
