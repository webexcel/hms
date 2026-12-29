import { useCallback, useEffect, useState } from 'react';
import realDayjs from 'dayjs';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { workingDate, rememberWorkingDate } from '../../utils/clock';

export const OPEN_WORKING_DATE = 'open-working-date';
const CHECK_EVERY = 60000;
const fmt = (d) => realDayjs(d).format('DD MMM YYYY');
const nextDay = (d) => realDayjs(d).add(1, 'day').format('YYYY-MM-DD');

/** Amber bar while staff are entering a past day, and the dialog that sets that day. */
export default function WorkingDate() {
  const { user } = useAuth();
  const canChange = ['admin', 'manager'].includes(user?.role);
  const [closedReport, setClosedReport] = useState(null);
  const [changedTo, setChangedTo] = useState(undefined); // changed on another computer
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const check = useCallback(async (first) => {
    try {
      const { data } = await api.get('/settings/working-date');
      const server = data.working_date || null;
      setClosedReport(data.closed_report || null);
      if (server === workingDate) { setChangedTo(undefined); return; }
      // Opening the app: just load again on the right date. Later on: ask, they may be typing.
      if (first && rememberWorkingDate(server)) window.location.reload();
      else setChangedTo(server);
    } catch { /* next check */ }
  }, []);

  useEffect(() => {
    check(true);
    const timer = setInterval(() => check(false), CHECK_EVERY);
    const onFocus = () => check(false);
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [check]);

  useEffect(() => {
    const show = () => { setDate(workingDate || realDayjs().format('YYYY-MM-DD')); setError(''); setOpen(true); };
    window.addEventListener(OPEN_WORKING_DATE, show);
    return () => window.removeEventListener(OPEN_WORKING_DATE, show);
  }, []);

  const save = async (value) => {
    setSaving(true);
    setError('');
    try {
      const { data } = await api.put('/settings/working-date', { date: value });
      rememberWorkingDate(data.working_date);
      window.location.reload();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not change the date');
      setOpen(true);
      setSaving(false);
    }
  };

  const today = realDayjs().format('YYYY-MM-DD');
  const next = workingDate ? nextDay(workingDate) : null;

  return (
    <>
      {changedTo !== undefined && (
        <div className="d-print-none d-flex align-items-center gap-2 flex-wrap" role="alert"
          style={{ background: '#fee2e2', color: '#991b1b', padding: '8px 16px', fontSize: 13, fontWeight: 600 }}>
          <i className="bi bi-exclamation-triangle-fill"></i>
          <span>The working date is now {changedTo ? fmt(changedTo) : "today's date"}. Reload before you enter anything more.</span>
          <button className="btn btn-sm btn-danger ms-auto" onClick={() => { rememberWorkingDate(changedTo); window.location.reload(); }}>Reload</button>
        </div>
      )}

      {workingDate && changedTo === undefined && (
        <div className="d-print-none d-flex align-items-center gap-2 flex-wrap" role="status"
          style={{ background: '#fef3c7', color: '#78350f', borderBottom: '1px solid #fcd34d', padding: '8px 16px', fontSize: 13 }}>
          <i className="bi bi-calendar-event"></i>
          {closedReport
            ? <span><strong>{fmt(workingDate)}</strong> is closed ({closedReport}). Don't enter more money on this day.</span>
            : <span>Working date <strong>{fmt(workingDate)}</strong>: everything you enter is saved on this day.</span>}
          {canChange && (
            <span className="ms-auto d-flex gap-2">
              {closedReport && (
                <button className="btn btn-sm btn-warning" disabled={saving} onClick={() => save(next)}>
                  Go to {next >= today ? 'today' : fmt(next)}
                </button>
              )}
              <button className="btn btn-sm btn-outline-dark" disabled={saving}
                onClick={() => window.dispatchEvent(new Event(OPEN_WORKING_DATE))}>Change date</button>
            </span>
          )}
        </div>
      )}

      {open && canChange && (
        <div className="modal d-block" tabIndex="-1" role="dialog" aria-modal="true" aria-labelledby="workingDateTitle"
          style={{ background: 'rgba(15,23,42,.5)' }} onClick={(e) => { if (e.target === e.currentTarget && !saving) setOpen(false); }}>
          <div className="modal-dialog modal-dialog-centered">
            <div className="modal-content">
              <div className="modal-header">
                <h5 className="modal-title" id="workingDateTitle">Working date</h5>
                <button type="button" className="btn-close" aria-label="Close" disabled={saving} onClick={() => setOpen(false)}></button>
              </div>
              <div className="modal-body">
                <label className="form-label" htmlFor="workingDateInput">Day you are entering</label>
                <input id="workingDateInput" type="date" className="form-control" value={date} max={today}
                  onChange={(e) => setDate(e.target.value)} />
                <p className="text-muted mt-2 mb-0" style={{ fontSize: 13 }}>
                  Check-ins, check-outs, bills, payments and orders entered by all staff are saved on this day.
                  Bookings are not marked No Show until you return to today's date.
                </p>
                {error && <div className="alert alert-danger mt-3 mb-0 py-2" style={{ fontSize: 13 }}>{error}</div>}
              </div>
              <div className="modal-footer">
                {workingDate && <button className="btn btn-outline-secondary me-auto" disabled={saving} onClick={() => save(null)}>Return to today</button>}
                <button className="btn btn-primary" disabled={saving || !date} onClick={() => save(date)}>{saving ? 'Saving…' : 'Set date'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
