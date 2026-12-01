import { useState } from 'react';
import type { AccountColumn } from '../domain/account';
import { isValidLedgerHideMonth } from '../domain/bankProjectionPeriod';

type Props = {
  columns: AccountColumn[];
  onApply: (hideMonths: Record<string, string>) => void;
  onClose: () => void;
};

export function BankColumnVisibilityDialog({ columns, onApply, onClose }: Props) {
  const [hideMonths, setHideMonths] = useState(() => Object.fromEntries(
    columns.map(({ id, hiddenFromMonth }) => [id, hiddenFromMonth ?? '']),
  ));
  const invalidMonth = Object.values(hideMonths).some((month) => month !== '' && !isValidLedgerHideMonth(month));
  const updateMonth = (id: string, month: string) => setHideMonths((current) => ({ ...current, [id]: month }));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <form
        className="modal-container bank-column-visibility-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bank-column-visibility-heading"
        aria-describedby="bank-column-visibility-help"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalidMonth) onApply(hideMonths);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
          if (event.key === 'Tab') {
            const controls = event.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)');
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <h2 id="bank-column-visibility-heading">Manage ledger columns</h2>
        <p id="bank-column-visibility-help">
          Hide a column and exclude it from projections starting in the selected month. Saved values are kept.
        </p>
        <div className="modal-form">
          {columns.map(({ id, name }, index) => {
            const hideMonth = hideMonths[id];
            const inputId = `bank-column-hide-month-${index}`;
            const isInvalid = hideMonth !== '' && !isValidLedgerHideMonth(hideMonth);
            return (
              <div className="bank-column-visibility-row" key={id}>
                <label className="field" htmlFor={inputId}>
                  <strong>{name}</strong>
                  <span>Hide from month</span>
                  <input
                    id={inputId}
                    type="month"
                    value={hideMonth}
                    min="0001-01"
                    max="9999-12"
                    placeholder="YYYY-MM"
                    autoFocus={index === 0}
                    aria-invalid={isInvalid}
                    aria-describedby={isInvalid ? 'bank-column-visibility-error' : undefined}
                    onChange={(event) => updateMonth(id, event.target.value)}
                  />
                </label>
                <button
                  className="secondary-action"
                  type="button"
                  disabled={!hideMonth}
                  aria-label={`Clear hide month for ${name}`}
                  onClick={(event) => {
                    updateMonth(id, '');
                    event.currentTarget.previousElementSibling?.querySelector('input')?.focus();
                  }}
                >
                  Clear
                </button>
              </div>
            );
          })}
        </div>
        {invalidMonth ? <p id="bank-column-visibility-error" role="alert">Enter a month with a four-digit year.</p> : null}
        <div className="modal-actions">
          <button className="secondary-action" type="button" onClick={onClose}>Cancel</button>
          <button className="primary-action" type="submit" disabled={invalidMonth}>Apply</button>
        </div>
      </form>
    </div>
  );
}
