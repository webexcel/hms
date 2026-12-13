import { useState, useEffect, useCallback } from 'react';
import dayjs from 'dayjs';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { formatCurrency, formatDate } from '../utils/formatters';
import BanquetBookingModal from '../features/banquet/components/BanquetBookingModal';
import BanquetDetailModal from '../features/banquet/components/BanquetDetailModal';
import BanquetSettingsModal from '../features/banquet/components/BanquetSettingsModal';
import { STATUS_STYLE, eventLabel, istToday, sessionOf } from '../features/banquet/banquetUtils';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function BanquetPage() {
  const { get } = useApi();
  const { user } = useAuth();
  const [config, setConfig] = useState(null);
  const [month, setMonth] = useState(() => dayjs(istToday()).startOf('month'));
  const [bookings, setBookings] = useState([]);
  const [statusFilter, setStatusFilter] = useState('active');
  const [newDate, setNewDate] = useState(null); // open booking form for this date ('' = no date)
  const [editing, setEditing] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const gridStart = month.startOf('week');
  const gridEnd = month.endOf('month').endOf('week');

  const load = useCallback(async () => {
    try {
      const res = await get(`/banquet?from=${gridStart.format('YYYY-MM-DD')}&to=${gridEnd.format('YYYY-MM-DD')}`);
      setBookings(res.data?.bookings || []);
    } catch { /* toast shown */ }
  }, [month]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { get('/banquet/config').then(r => setConfig(r.data)).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const today = istToday();
  const byDay = bookings.reduce((m, b) => {
    const d = String(b.event_date).slice(0, 10);
    (m[d] = m[d] || []).push(b);
    return m;
  }, {});
  const sessionOrder = (k) => Math.max(0, (config?.sessions || []).findIndex(s => s.key === k));

  const days = [];
  for (let d = gridStart; !d.isAfter(gridEnd, 'day'); d = d.add(1, 'day')) days.push(d);

  const monthRows = bookings
    .filter(b => dayjs(b.event_date).isSame(month, 'month'))
    .filter(b => (statusFilter === 'all' ? true : statusFilter === 'active' ? b.status !== 'cancelled' : b.status === statusFilter));
  const active = bookings.filter(b => b.status !== 'cancelled' && dayjs(b.event_date).isSame(month, 'month'));
  const sum = (k) => active.reduce((s, b) => s + (parseFloat(b.billing?.[k]) || 0), 0);
  const monthDue = active.reduce((s, b) => s + Math.max(0, parseFloat(b.billing?.balance_due) || 0), 0);

  const dayClick = (d) => {
    const ds = d.format('YYYY-MM-DD');
    if (ds < today) return;
    setEditing(null); setNewDate(ds);
  };

  return (
    <>
      <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
        <div>
          <h5 className="mb-0 fw-bold"><i className="bi bi-building me-2" style={{ color: '#ca8a04' }}></i>{config?.hall_name || 'Banquet Hall'}</h5>
          {config && <small className="text-muted">Up to {config.capacity} guests · Hall rent {config.gst_rate}% GST</small>}
        </div>
        <div className="d-flex gap-2">
          {user?.role === 'admin' && (
            <button className="btn btn-outline-secondary" onClick={() => setShowSettings(true)} disabled={!config}><i className="bi bi-gear me-1"></i>Hall Settings</button>
          )}
          <button className="btn text-white" disabled={!config} style={{ background: 'linear-gradient(135deg, #eab308 0%, #ca8a04 100%)' }}
            onClick={() => { setEditing(null); setNewDate(''); }}>
            <i className="bi bi-plus-lg me-1"></i>New Booking
          </button>
        </div>
      </div>

      <div className="row g-2 mb-3">
        {[
          { label: 'Events this month', value: active.length, color: '#ca8a04' },
          { label: 'Business', value: formatCurrency(sum('grand_total')), color: '#2563eb' },
          { label: 'Received', value: formatCurrency(sum('paid_amount')), color: '#16a34a' },
          { label: 'Still due', value: formatCurrency(monthDue), color: '#dc2626' },
        ].map(t => (
          <div className="col-6 col-md-3" key={t.label}>
            <div className="card border-0 shadow-sm"><div className="card-body py-2">
              <div className="small text-muted">{t.label}</div>
              <div className="fs-5 fw-bold" style={{ color: t.color }}>{t.value}</div>
            </div></div>
          </div>
        ))}
      </div>

      <div className="card border-0 shadow-sm mb-3">
        <div className="card-body">
          <div className="d-flex justify-content-between align-items-center mb-2">
            <button className="btn btn-sm btn-outline-secondary" onClick={() => setMonth(m => m.subtract(1, 'month'))}><i className="bi bi-chevron-left"></i></button>
            <div className="d-flex align-items-center gap-2">
              <strong>{month.format('MMMM YYYY')}</strong>
              {!month.isSame(dayjs(today), 'month') && <button className="btn btn-sm btn-link" onClick={() => setMonth(dayjs(today).startOf('month'))}>Today</button>}
            </div>
            <button className="btn btn-sm btn-outline-secondary" onClick={() => setMonth(m => m.add(1, 'month'))}><i className="bi bi-chevron-right"></i></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
            {WEEKDAYS.map(w => <div key={w} className="text-center small fw-semibold text-muted">{w}</div>)}
            {days.map(d => {
              const ds = d.format('YYYY-MM-DD');
              const list = (byDay[ds] || []).filter(b => b.status !== 'cancelled').sort((a, b) => sessionOrder(a.session) - sessionOrder(b.session));
              const inMonth = d.isSame(month, 'month');
              const past = ds < today;
              return (
                <div key={ds} onClick={() => dayClick(d)}
                  title={past ? '' : 'Click to book this date'}
                  style={{
                    minHeight: 84, borderRadius: 8, padding: 4, cursor: past ? 'default' : 'pointer',
                    border: ds === today ? '2px solid #ca8a04' : '1px solid #e5e7eb',
                    background: !inMonth ? '#fafafa' : past ? '#f9fafb' : '#fff', opacity: inMonth ? 1 : 0.5,
                  }}>
                  <div className="small fw-semibold" style={{ color: past ? '#9ca3af' : '#374151' }}>{d.date()}</div>
                  {list.map(b => {
                    const st = STATUS_STYLE[b.status] || STATUS_STYLE.booked;
                    const owes = (parseFloat(b.billing?.balance_due) || 0) > 0;
                    return (
                      <div key={b.id} onClick={e => { e.stopPropagation(); setDetailId(b.id); }}
                        title={`${b.booking_number} · ${b.customer_name} · ${eventLabel(b.event_type)}`}
                        style={{ background: st.bg, color: st.fg, borderLeft: `3px solid ${owes ? '#dc2626' : '#16a34a'}`, borderRadius: 4, fontSize: 11, padding: '1px 4px', marginTop: 2, cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <strong>{sessionOf(config, b.session)?.label || b.session}</strong> {b.customer_name}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="small text-muted mt-2">
            Click a date to book it, or an event to open it. Left edge: <span style={{ color: '#dc2626' }}>red</span> = money due, <span style={{ color: '#16a34a' }}>green</span> = paid.
          </div>
        </div>
      </div>

      <div className="card border-0 shadow-sm">
        <div className="card-body">
          <div className="d-flex justify-content-between align-items-center mb-2">
            <h6 className="mb-0 fw-semibold">{month.format('MMMM')} bookings</h6>
            <select className="form-select form-select-sm" style={{ width: 160 }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="active">Booked & Done</option>
              <option value="booked">Booked</option>
              <option value="completed">Done</option>
              <option value="cancelled">Cancelled</option>
              <option value="all">All</option>
            </select>
          </div>
          {monthRows.length === 0 ? <div className="text-muted small py-3 text-center">No bookings</div> : (
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead><tr className="small text-muted"><th>#</th><th>Date</th><th>Session</th><th>Customer</th><th>Event</th><th className="text-end">Total</th><th className="text-end">Paid</th><th className="text-end">Balance</th><th>Status</th></tr></thead>
                <tbody>
                  {monthRows.map(b => {
                    const st = STATUS_STYLE[b.status] || STATUS_STYLE.booked;
                    const bal = parseFloat(b.billing?.balance_due) || 0;
                    return (
                      <tr key={b.id} style={{ cursor: 'pointer' }} onClick={() => setDetailId(b.id)}>
                        <td className="small">{b.booking_number}</td>
                        <td>{formatDate(b.event_date, 'ddd DD MMM')}</td>
                        <td>{sessionOf(config, b.session)?.label || b.session}</td>
                        <td>{b.customer_name}<div className="small text-muted">{b.phone}</div></td>
                        <td className="small">{eventLabel(b.event_type)}{b.expected_guests ? ` · ${b.expected_guests}` : ''}</td>
                        <td className="text-end">{b.billing ? formatCurrency(b.billing.grand_total) : '-'}</td>
                        <td className="text-end text-success">{b.billing ? formatCurrency(b.billing.paid_amount) : '-'}</td>
                        <td className={`text-end ${bal > 0 ? 'text-danger fw-semibold' : ''}`}>{b.billing ? formatCurrency(Math.max(0, bal)) : '-'}</td>
                        <td><span className="badge" style={{ background: st.bg, color: st.fg }}>{st.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {config && (
        <BanquetBookingModal
          show={newDate !== null || !!editing}
          onHide={() => { setNewDate(null); setEditing(null); }}
          config={config}
          bookings={bookings}
          booking={editing}
          defaultDate={newDate || ''}
          onSaved={(bk) => {
            setNewDate(null); setEditing(null); load();
            if (bk) {
              if (!dayjs(bk.event_date).isSame(month, 'month')) setMonth(dayjs(bk.event_date).startOf('month'));
              setDetailId(bk.id);
            }
          }}
        />
      )}
      {config && (
        <BanquetDetailModal
          show={!!detailId}
          bookingId={detailId}
          config={config}
          onHide={() => setDetailId(null)}
          onChanged={load}
          onEdit={(bk) => { setDetailId(null); setEditing(bk); }}
        />
      )}
      {config && (
        <BanquetSettingsModal show={showSettings} onHide={() => setShowSettings(false)} config={config}
          onSaved={(c) => { if (c) setConfig(c); setShowSettings(false); }} />
      )}
    </>
  );
}
