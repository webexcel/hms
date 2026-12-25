import { useState, useEffect } from 'react';
import { useApi } from '../../hooks/useApi';
import { formatCurrency } from '../../utils/formatters';

// Pieces shared by the report tabs.

export const fmt = (n) => formatCurrency(Math.round((parseFloat(n) || 0) * 100) / 100);
export const pct = (n) => `${(parseFloat(n) || 0).toFixed(1)}%`;
export const METHOD_LABELS = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer' };
export const ITEM_LABELS = { room_charge: 'Room charges', restaurant: 'Restaurant', laundry: 'Laundry', minibar: 'Minibar', service: 'Services / misc', tax: 'Tax', discount: 'Discount' };

// ── CSV export ─────────────────────────────────────────────────────
export function downloadCsv(filename, header, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [header, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ── Small pieces ───────────────────────────────────────────────────
export function Tile({ label, value, sub, color, icon }) {
  return (
    <div className="col-6 col-md-4 col-xl-3">
      <div className="card h-100 border-0 shadow-sm">
        <div className="card-body py-3">
          <div className="d-flex justify-content-between align-items-start">
            <div className="text-muted text-uppercase" style={{ fontSize: 11, letterSpacing: 0.5 }}>{label}</div>
            {icon && <i className={`bi ${icon}`} style={{ color: color || '#64748b', fontSize: 18 }}></i>}
          </div>
          <div className="fw-bold mt-1" style={{ fontSize: 22, color }}>{value}</div>
          {sub && <div className="text-muted" style={{ fontSize: 12 }}>{sub}</div>}
        </div>
      </div>
    </div>
  );
}

export function Section({ title, sub, onExport, children }) {
  return (
    <div className="card border-0 shadow-sm mb-3">
      <div className="card-header bg-transparent d-flex justify-content-between align-items-center flex-wrap gap-2">
        <div>
          <h6 className="mb-0 fw-semibold">{title}</h6>
          {sub && <small className="text-muted">{sub}</small>}
        </div>
        {onExport && (
          <button className="btn btn-sm btn-outline-secondary" onClick={onExport}>
            <i className="bi bi-download me-1"></i>CSV
          </button>
        )}
      </div>
      <div className="card-body p-0">{children}</div>
    </div>
  );
}

export function Empty({ text }) {
  return <div className="text-center text-muted py-4"><i className="bi bi-inbox d-block mb-1" style={{ fontSize: 24 }}></i>{text}</div>;
}

export const tableCls = 'table table-sm table-hover align-middle mb-0';
export const R = { textAlign: 'right', whiteSpace: 'nowrap' };

// "+12% vs previous period" — red when going up is bad (spending), green when it is good (sales)
export function Change({ pct: p, upIsGood = true, prevLabel = 'previous period' }) {
  if (p == null) return <span className="text-muted">No data for the {prevLabel}</span>;
  const up = p > 0;
  const good = p === 0 ? null : (up === upIsGood);
  const cls = good == null ? 'text-muted' : good ? 'text-success' : 'text-danger';
  return (
    <span className={cls}>
      <i className={`bi ${up ? 'bi-arrow-up-right' : p < 0 ? 'bi-arrow-down-right' : 'bi-dash'} me-1`}></i>
      {Math.abs(p).toFixed(1)}% vs {prevLabel}
    </span>
  );
}

// A list of plain-language findings: { level: 'bad' | 'warn' | 'good' | 'info', text }
const LEVEL = {
  bad: { icon: 'bi-exclamation-octagon-fill', color: '#dc2626' },
  warn: { icon: 'bi-exclamation-triangle-fill', color: '#d97706' },
  good: { icon: 'bi-check-circle-fill', color: '#16a34a' },
  info: { icon: 'bi-lightbulb-fill', color: '#2563eb' },
};
export function Insights({ items }) {
  if (!items.length) return null;
  return (
    <Section title="What stands out" sub="Worked out from the numbers below">
      <ul className="list-unstyled mb-0 p-3 d-grid gap-2">
        {items.map((it, i) => (
          <li key={i} className="d-flex gap-2 align-items-start">
            <i className={`bi ${LEVEL[it.level].icon} mt-1`} style={{ color: LEVEL[it.level].color }}></i>
            <span>{it.text}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// A horizontal bar inside a table cell, for shares
export function ShareBar({ value, color = '#3b82f6' }) {
  return (
    <div className="d-inline-flex align-items-center gap-2 justify-content-end" style={{ minWidth: 110 }}>
      <div className="progress" style={{ width: 60, height: 6 }}>
        <div className="progress-bar" style={{ width: `${Math.min(100, value || 0)}%`, background: color }}></div>
      </div>
      <span style={{ width: 44, textAlign: 'right' }}>{pct(value)}</span>
    </div>
  );
}

// Loads one report endpoint for a date range; reloads when reloadKey changes
export function useReport(path, from, to, reloadKey) {
  const { get } = useApi();
  const [state, setState] = useState({ data: null, loading: true, error: null });
  useEffect(() => {
    let live = true;
    setState(s => ({ ...s, loading: true, error: null }));
    get(`${path}?from=${from}&to=${to}`, { silent: true })
      .then(res => { if (live) setState({ data: res.data, loading: false, error: null }); })
      .catch(err => { if (live) setState({ data: null, loading: false, error: err.response?.data?.message || err.message || 'Could not load' }); });
    return () => { live = false; };
  }, [get, path, from, to, reloadKey]);
  return state;
}

// Axis label: 1500 -> 1.5k, 3000 -> 3k
export const kTick = (v) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : v);
