import { useState } from 'react';
import { Icon } from '../lib/icons.jsx';

/* ------------------------------ small UI bits ------------------------------ */

export function Switch({ id, checked, onChange }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  );
}

export function Check({ id, checked, onChange, children, className = '' }) {
  return (
    <label className="check-label" htmlFor={id}>
      <input id={id} type="checkbox" className="check" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={className}>{children}</span>
    </label>
  );
}

export function SecretInput({ id, value, onChange, placeholder, autoComplete = 'off', minLength, required, disabled, ariaInvalid, ariaDescribedBy, ariaLabel }) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-wrap">
      <input
        id={id}
        className="input"
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        spellCheck="false"
        minLength={minLength}
        required={required}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
      />
      <button
        type="button"
        className="icon-btn peek"
        aria-label={show ? 'Hide value' : 'Show value'}
        disabled={disabled}
        onClick={() => setShow((s) => !s)}
      >
        {Icon.eye}
      </button>
    </div>
  );
}

