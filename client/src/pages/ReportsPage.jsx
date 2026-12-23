import { useState, useEffect, useCallback, useMemo } from 'react';
import dayjs from 'dayjs';
import { Link } from 'react-router-dom';
import {
  Chart, CategoryScale, LinearScale, BarElement, BarController, LineElement, LineController, PointElement, Tooltip, Legend,
} from 'chart.js';
import { Bar } from 'react-chartjs-2';
import PageTemplate from '../components/templates/PageTemplate';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { useApi } from '../hooks/useApi';
import { formatCurrency, formatDate } from '../utils/formatters';

Chart.register(CategoryScale, LinearScale, BarElement, BarController, LineElement, LineController, PointElement, Tooltip, Legend);

// Reports on real data for any date range: occupancy, room revenue (ADR / RevPAR), money collected,
// bookings by source, GST on closed bills and bills still owing. Each section exports to CSV.

const TABS = [
  { key: 'summary', label: 'Summary', icon: 'bi-speedometer2' },
  { key: 'occupancy', label: 'Occupancy', icon: 'bi-door-closed' },
  { key: 'collections', label: 'Collections', icon: 'bi-cash-stack' },
  { key: 'sources', label: 'Sources & Room Types', icon: 'bi-diagram-3' },
  { key: 'gst', label: 'GST', icon: 'bi-receipt' },
  { key: 'outstanding', label: 'Outstanding', icon: 'bi-exclamation-circle' },
];

const PRESETS = [
  { key: 'today', label: 'Today', range: () => [dayjs(), dayjs()] },
  { key: 'yesterday', label: 'Yesterday', range: () => [dayjs().subtract(1, 'day'), dayjs().subtract(1, 'day')] },
  { key: 'week', label: 'Last 7 days', range: () => [dayjs().subtract(6, 'day'), dayjs()] },
  { key: 'month', label: 'This month', range: () => [dayjs().startOf('month'), dayjs()] },
  { key: 'last_month', label: 'Last month', range: () => [dayjs().subtract(1, 'month').startOf('month'), dayjs().subtract(1, 'month').endOf('month')] },
];

const fmt = (n) => formatCurrency(Math.round((parseFloat(n) || 0) * 100) / 100);
const pct = (n) => `${(parseFloat(n) || 0).toFixed(1)}%`;
const METHOD_LABELS = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer' };
const ITEM_LABELS = { room_charge: 'Room charges', restaurant: 'Restaurant', laundry: 'Laundry', minibar: 'Minibar', service: 'Services / misc', tax: 'Tax', discount: 'Discount' };

// ── CSV export ─────────────────────────────────────────────────────
function downloadCsv(filename, header, rows) {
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
function Tile({ label, value, sub, color, icon }) {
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

function Section({ title, sub, onExport, children }) {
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

function Empty({ text }) {
  return <div className="text-center text-muted py-4"><i className="bi bi-inbox d-block mb-1" style={{ fontSize: 24 }}></i>{text}</div>;
}

const tableCls = 'table table-sm table-hover align-middle mb-0';
const R = { textAlign: 'right', whiteSpace: 'nowrap' };

// ── Tabs ───────────────────────────────────────────────────────────
function DailyChart({ daily }) {
  const data = useMemo(() => ({
    labels: daily.map(d => dayjs(d.date).format('DD MMM')),
    datasets: [
      { type: 'bar', label: 'Room revenue', data: daily.map(d => d.room_revenue), backgroundColor: '#3b82f6', borderRadius: 4, yAxisID: 'y' },
      { type: 'line', label: 'Occupancy %', data: daily.map(d => d.occupancy_pct), borderColor: '#f59e0b', backgroundColor: '#f59e0b', tension: 0.3, pointRadius: daily.length > 40 ? 0 : 3, yAxisID: 'y1' },
    ],
  }), [daily]);
  const options = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { callbacks: { label: (c) => (c.dataset.yAxisID === 'y1' ? `Occupancy: ${pct(c.raw)}` : `Room revenue: ${fmt(c.raw)}`) } },
    },
    scales: {
      y: { beginAtZero: true, ticks: { callback: (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v) } },
      y1: { beginAtZero: true, max: 100, position: 'right', grid: { drawOnChartArea: false }, ticks: { callback: (v) => `${v}%` } },
    },
  }), []);
  return <div style={{ height: 300, padding: 12 }}><Bar data={data} options={options} /></div>;
}

function SummaryTab({ d }) {
  const s = d.summary;
  const c = d.collections;
  return (
    <>
      <div className="row g-3 mb-3">
        <Tile label="Occupancy" value={pct(s.occupancy_pct)} sub={`${s.room_nights} of ${s.available_room_nights} room-nights`} icon="bi-door-closed" color="#f59e0b" />
        <Tile label="Room revenue" value={fmt(s.room_revenue)} sub="Before GST, nights in range" icon="bi-graph-up" color="#2563eb" />
        <Tile label="ADR" value={fmt(s.adr)} sub="Average rate per occupied room" icon="bi-tag" color="#7c3aed" />
        <Tile label="RevPAR" value={fmt(s.revpar)} sub={`Revenue per room (${d.total_rooms} rooms)`} icon="bi-building" color="#0891b2" />
        <Tile label="Collected at desk" value={fmt(s.collected_desk)} sub={`Cash ${fmt(c.cash)} · UPI ${fmt(c.upi)}`} icon="bi-cash-stack" color="#16a34a" />
        <Tile label="Received from OTAs" value={fmt(s.collected_ota)} sub={c.ota_commission ? `Commission ${fmt(c.ota_commission)}` : 'Payouts recorded'} icon="bi-globe" color="#0284c7" />
        <Tile label="GST on closed bills" value={fmt(s.gst_collected)} sub={`${d.gst.totals.bills} bills`} icon="bi-receipt" color="#475569" />
        <Tile label="Outstanding now" value={fmt(s.outstanding_guest + s.outstanding_ota)} sub={`Guests ${fmt(s.outstanding_guest)} · OTAs ${fmt(s.outstanding_ota)}`} icon="bi-exclamation-circle" color="#dc2626" />
      </div>
      <div className="row g-3 mb-3">
        <Tile label="Check-ins" value={s.arrivals} icon="bi-box-arrow-in-right" />
        <Tile label="Check-outs" value={s.departures} icon="bi-box-arrow-right" />
        <Tile label="Cancelled" value={s.cancelled} icon="bi-x-circle" color={s.cancelled ? '#dc2626' : undefined} />
        <Tile label="No-shows" value={s.no_shows} icon="bi-person-x" color={s.no_shows ? '#dc2626' : undefined} />
      </div>
      <Section title="Day by day" sub="Room revenue (bars) and occupancy (line)">
        {d.daily.some(x => x.occupied || x.room_revenue) ? <DailyChart daily={d.daily} /> : <Empty text="No stays in this range" />}
      </Section>
    </>
  );
}

function OccupancyTab({ d, range }) {
  const exportCsv = () => downloadCsv(`occupancy_${range}.csv`,
    ['Date', 'Rooms occupied', 'Booked (not arrived)', 'Total rooms', 'Occupancy %', 'Room revenue', 'ADR', 'RevPAR', 'Check-ins', 'Check-outs'],
    d.daily.map(x => [x.date, x.occupied, x.booked, d.total_rooms, x.occupancy_pct, x.room_revenue, x.adr, x.revpar, x.arrivals, x.departures]));
  const t = d.summary;
  return (
    <Section title="Occupancy by night" sub={`A room counts as occupied on a night when a guest stayed in it. ${d.total_rooms} rooms.`} onExport={exportCsv}>
      <div className="table-responsive">
        <table className={tableCls}>
          <thead className="table-light">
            <tr>
              <th>Date</th><th style={R}>Occupied</th><th style={R}>Booked</th><th style={R}>Occupancy</th>
              <th style={R}>Room revenue</th><th style={R}>ADR</th><th style={R}>RevPAR</th><th style={R}>In</th><th style={R}>Out</th>
            </tr>
          </thead>
          <tbody>
            {d.daily.map(x => (
              <tr key={x.date} className={x.future ? 'text-muted' : ''}>
                <td>{formatDate(x.date, 'ddd, DD MMM YYYY')}</td>
                <td style={R}>{x.occupied}</td>
                <td style={R}>{x.booked || '-'}</td>
                <td style={R}>
                  <div className="d-inline-flex align-items-center gap-2">
                    <div className="progress" style={{ width: 60, height: 6 }}>
                      <div className="progress-bar bg-warning" style={{ width: `${Math.min(100, x.occupancy_pct)}%` }}></div>
                    </div>
                    {pct(x.occupancy_pct)}
                  </div>
                </td>
                <td style={R}>{fmt(x.room_revenue)}</td>
                <td style={R}>{x.adr ? fmt(x.adr) : '-'}</td>
                <td style={R}>{fmt(x.revpar)}</td>
                <td style={R}>{x.arrivals || '-'}</td>
                <td style={R}>{x.departures || '-'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="fw-bold">
            <tr>
              <td>Total</td><td style={R}>{t.room_nights}</td><td></td><td style={R}>{pct(t.occupancy_pct)}</td>
              <td style={R}>{fmt(t.room_revenue)}</td><td style={R}>{fmt(t.adr)}</td><td style={R}>{fmt(t.revpar)}</td>
              <td style={R}>{t.arrivals}</td><td style={R}>{t.departures}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Section>
  );
}

function CollectionsTab({ d, range }) {
  const c = d.collections;
  const desk = ['cash', 'upi', 'card', 'bank_transfer'];
  const exportCsv = () => downloadCsv(`collections_${range}.csv`, ['Item', 'Amount'], [
    ...desk.map(m => [METHOD_LABELS[m], c[m]]),
    ['Refunds paid', -c.refunds],
    ['Net collected at desk', c.desk_net],
    ['OTA payouts received', c.ota_payout],
    ['OTA commission', c.ota_commission],
    ['Still with OTA (pending)', c.ota_pending],
    ['Other money received (not on a bill)', c.other_receipts],
    [],
    ['Date', 'Collected at desk'],
    ...d.daily.map(x => [x.date, x.collected]),
  ]);
  return (
    <div className="row g-3">
      <div className="col-lg-6">
        <Section title="Money received" sub="Payments by payment date" onExport={exportCsv}>
          <table className={tableCls}>
            <tbody>
              {desk.map(m => (
                <tr key={m}><td>{METHOD_LABELS[m]}</td><td style={R}>{fmt(c[m])}</td></tr>
              ))}
              <tr><td className="text-danger">Refunds paid</td><td style={R} className="text-danger">− {fmt(c.refunds)}</td></tr>
              <tr className="fw-bold table-light"><td>Net collected at desk</td><td style={R}>{fmt(c.desk_net)}</td></tr>
              <tr><td>OTA payouts received</td><td style={R}>{fmt(c.ota_payout)}</td></tr>
              <tr><td className="text-muted">OTA commission (kept by OTA)</td><td style={R} className="text-muted">{fmt(c.ota_commission)}</td></tr>
              <tr><td className="text-muted">Still with OTA (pending)</td><td style={R} className="text-muted">{fmt(c.ota_pending)}</td></tr>
              <tr><td>Other money received <small className="text-muted">(not on a bill)</small></td><td style={R}>{fmt(c.other_receipts)}</td></tr>
            </tbody>
          </table>
        </Section>
        {d.other_receipts.length > 0 && (
          <Section title="Other money received" sub="Entered in Shift Handover → Other Cash Received">
            <table className={tableCls}>
              <thead className="table-light"><tr><th>Date</th><th>Source</th><th>Mode</th><th style={R}>Amount</th></tr></thead>
              <tbody>
                {d.other_receipts.map(o => (
                  <tr key={o.id}>
                    <td>{formatDate(o.shift_date)}</td>
                    <td>{o.source}{o.received_from ? ` · ${o.received_from}` : ''}{o.notes && <div className="text-muted small">{o.notes}</div>}</td>
                    <td>{METHOD_LABELS[o.payment_method] || o.payment_method}</td>
                    <td style={R}>{fmt(o.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        )}
      </div>
      <div className="col-lg-6">
        <Section title="Collected at desk by day">
          <div className="table-responsive" style={{ maxHeight: 460 }}>
            <table className={tableCls}>
              <thead className="table-light"><tr><th>Date</th><th style={R}>Amount</th></tr></thead>
              <tbody>
                {d.daily.filter(x => x.collected).map(x => (
                  <tr key={x.date}><td>{formatDate(x.date, 'ddd, DD MMM YYYY')}</td><td style={R}>{fmt(x.collected)}</td></tr>
                ))}
                {!d.daily.some(x => x.collected) && <tr><td colSpan={2}><Empty text="Nothing collected in this range" /></td></tr>}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </div>
  );
}

function SourcesTab({ d, range }) {
  const exportSources = () => downloadCsv(`booking_sources_${range}.csv`,
    ['Source', 'Bookings', 'Stayed', 'Upcoming', 'Cancelled / no-show', 'Room nights', 'Room revenue', 'ADR'],
    d.sources.map(s => [s.label, s.bookings, s.stayed, s.upcoming, s.cancelled, s.room_nights, s.room_revenue, s.adr]));
  const exportTypes = () => downloadCsv(`room_types_${range}.csv`,
    ['Room type', 'Rooms', 'Room nights', 'Occupancy %', 'Room revenue', 'ADR'],
    d.room_types.map(t => [t.label, t.rooms, t.room_nights, t.occupancy_pct, t.room_revenue, t.adr]));
  const totalBookings = d.sources.reduce((s, x) => s + x.bookings, 0);
  return (
    <>
      <Section title="Bookings by source" sub="Bookings with check-in in this range" onExport={exportSources}>
        {d.sources.length === 0 ? <Empty text="No bookings in this range" /> : (
          <div className="table-responsive">
            <table className={tableCls}>
              <thead className="table-light">
                <tr><th>Source</th><th style={R}>Bookings</th><th style={R}>Share</th><th style={R}>Stayed</th><th style={R}>Upcoming</th><th style={R}>Cancelled / no-show</th><th style={R}>Room nights</th><th style={R}>Room revenue</th><th style={R}>ADR</th></tr>
              </thead>
              <tbody>
                {d.sources.map(s => (
                  <tr key={s.source}>
                    <td>{s.label}{s.is_ota && <span className="badge bg-info-subtle text-info-emphasis ms-2">OTA</span>}</td>
                    <td style={R}>{s.bookings}</td>
                    <td style={R}>{totalBookings ? pct(s.bookings / totalBookings * 100) : '-'}</td>
                    <td style={R}>{s.stayed}</td>
                    <td style={R}>{s.upcoming || '-'}</td>
                    <td style={R} className={s.cancelled ? 'text-danger' : ''}>{s.cancelled || '-'}</td>
                    <td style={R}>{s.room_nights}</td>
                    <td style={R}>{fmt(s.room_revenue)}</td>
                    <td style={R}>{s.adr ? fmt(s.adr) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section title="Room types" sub="Nights stayed inside this range" onExport={exportTypes}>
        <div className="table-responsive">
          <table className={tableCls}>
            <thead className="table-light">
              <tr><th>Room type</th><th style={R}>Rooms</th><th style={R}>Room nights</th><th style={R}>Occupancy</th><th style={R}>Room revenue</th><th style={R}>ADR</th></tr>
            </thead>
            <tbody>
              {d.room_types.map(t => (
                <tr key={t.room_type}>
                  <td>{t.label}</td><td style={R}>{t.rooms}</td><td style={R}>{t.room_nights}</td>
                  <td style={R}>{pct(t.occupancy_pct)}</td><td style={R}>{fmt(t.room_revenue)}</td><td style={R}>{t.adr ? fmt(t.adr) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

function GstTab({ d, range }) {
  const g = d.gst;
  const t = g.totals;
  const exportBills = () => downloadCsv(`gst_bills_${range}.csv`,
    ['Date', 'Invoice no', 'GST bill no', 'Guest', 'Company', 'Guest GSTIN', 'Room', 'Amount', 'Discount', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Bill total'],
    [
      ...g.bills.map(b => [b.date, b.invoice_number, b.gst_bill_number || '', b.guest, b.company || '', b.guest_gstin || '', b.room, b.gross, b.discount, b.taxable, b.cgst, b.sgst, b.igst, b.grand_total]),
      ['Total', '', '', '', '', '', '', t.gross, t.discount, t.taxable, t.cgst, t.sgst, t.igst, t.grand_total],
    ]);
  const exportRates = () => downloadCsv(`gst_by_rate_${range}.csv`,
    ['GST rate %', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total GST'],
    g.by_rate.map(x => [x.rate, x.taxable, x.cgst, x.sgst, x.igst, x.gst]));
  return (
    <>
      <div className="row g-3 mb-3">
        <Tile label="Bills" value={t.bills} sub="Guests checked out in range" />
        <Tile label="Taxable value" value={fmt(t.taxable)} sub={t.discount ? `After ${fmt(t.discount)} discount` : undefined} />
        <Tile label="CGST + SGST" value={fmt(t.cgst + t.sgst)} sub={`CGST ${fmt(t.cgst)} · SGST ${fmt(t.sgst)}`} />
        <Tile label="Bill total" value={fmt(t.grand_total)} sub={t.igst ? `IGST ${fmt(t.igst)}` : 'Incl. GST'} />
      </div>
      <div className="row g-3">
        <div className="col-lg-7">
          <Section title="GST by rate" sub="Discounts taken off each item in proportion, as on the bill" onExport={exportRates}>
            {g.by_rate.length === 0 ? <Empty text="No closed bills in this range" /> : (
              <table className={tableCls}>
                <thead className="table-light"><tr><th>Rate</th><th style={R}>Taxable value</th><th style={R}>CGST</th><th style={R}>SGST</th><th style={R}>IGST</th><th style={R}>Total GST</th></tr></thead>
                <tbody>
                  {g.by_rate.map(x => (
                    <tr key={x.rate}><td>{x.rate}%</td><td style={R}>{fmt(x.taxable)}</td><td style={R}>{fmt(x.cgst)}</td><td style={R}>{fmt(x.sgst)}</td><td style={R}>{fmt(x.igst)}</td><td style={R}>{fmt(x.gst)}</td></tr>
                  ))}
                </tbody>
                <tfoot className="fw-bold">
                  <tr>
                    <td>Total</td>
                    <td style={R}>{fmt(g.by_rate.reduce((s, x) => s + x.taxable, 0))}</td>
                    <td style={R}>{fmt(g.by_rate.reduce((s, x) => s + x.cgst, 0))}</td>
                    <td style={R}>{fmt(g.by_rate.reduce((s, x) => s + x.sgst, 0))}</td>
                    <td style={R}>{fmt(g.by_rate.reduce((s, x) => s + x.igst, 0))}</td>
                    <td style={R}>{fmt(g.by_rate.reduce((s, x) => s + x.gst, 0))}</td>
                  </tr>
                </tfoot>
              </table>
            )}
          </Section>
        </div>
        <div className="col-lg-5">
          <Section title="Sales by type" sub="Taxable value">
            {g.by_type.length === 0 ? <Empty text="No closed bills in this range" /> : (
              <table className={tableCls}>
                <tbody>
                  {g.by_type.map(x => <tr key={x.type}><td>{ITEM_LABELS[x.type] || x.type}</td><td style={R}>{fmt(x.amount)}</td></tr>)}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      </div>
      <Section title="Bills" sub="Bills of guests who checked out in this range" onExport={exportBills}>
        {g.bills.length === 0 ? <Empty text="No closed bills in this range" /> : (
          <div className="table-responsive" style={{ maxHeight: 520 }}>
            <table className={tableCls}>
              <thead className="table-light" style={{ position: 'sticky', top: 0 }}>
                <tr><th>Date</th><th>Invoice</th><th>Guest</th><th>Room</th><th style={R}>Taxable</th><th style={R}>CGST</th><th style={R}>SGST</th><th style={R}>IGST</th><th style={R}>Total</th></tr>
              </thead>
              <tbody>
                {g.bills.map(b => (
                  <tr key={b.billing_id}>
                    <td>{formatDate(b.date)}</td>
                    <td>{b.invoice_number}{b.gst_bill_number && <div className="text-muted small">GST {b.gst_bill_number}</div>}</td>
                    <td>{b.guest}{(b.company || b.guest_gstin) && <div className="text-muted small">{[b.company, b.guest_gstin].filter(Boolean).join(' · ')}</div>}</td>
                    <td>{b.room}</td>
                    <td style={R}>{fmt(b.taxable)}</td><td style={R}>{fmt(b.cgst)}</td><td style={R}>{fmt(b.sgst)}</td><td style={R}>{fmt(b.igst)}</td>
                    <td style={R} className="fw-semibold">{fmt(b.grand_total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="fw-bold">
                <tr><td colSpan={4}>Total ({t.bills} bills)</td><td style={R}>{fmt(t.taxable)}</td><td style={R}>{fmt(t.cgst)}</td><td style={R}>{fmt(t.sgst)}</td><td style={R}>{fmt(t.igst)}</td><td style={R}>{fmt(t.grand_total)}</td></tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

const STATUS_LABEL = { checked_in: 'In house', checked_out: 'Checked out', no_booking: 'Banquet / other' };

// Days a bill has been owing since the guest left (checked out) or was due to leave (in house)
const daysOverdue = (o) => (o.check_out ? Math.max(0, dayjs().startOf('day').diff(dayjs(o.check_out).startOf('day'), 'day')) : null);

function OutstandingTab({ d }) {
  const [status, setStatus] = useState('checked_out');
  const [who, setWho] = useState('all');
  const counts = useMemo(() => {
    const c = { all: d.outstanding.length, checked_out: 0, checked_in: 0, no_booking: 0 };
    d.outstanding.forEach(o => { c[o.status] = (c[o.status] || 0) + 1; });
    return c;
  }, [d.outstanding]);
  const rows = useMemo(() => d.outstanding
    .filter(o => status === 'all' || o.status === status)
    .filter(o => who === 'all' || o.owed_by === who)
    .map(o => ({ ...o, days: daysOverdue(o) }))
    .sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || b.balance - a.balance), [d.outstanding, status, who]);
  const total = rows.reduce((s, o) => s + o.balance, 0);
  const exportCsv = () => downloadCsv(`outstanding_${status}_${dayjs().format('YYYY-MM-DD')}.csv`,
    ['Invoice', 'Booking', 'Guest', 'Phone', 'Room', 'Status', 'Check-out', 'Days overdue', 'Source', 'Owed by', 'Bill total', 'Paid', 'Balance'],
    rows.map(o => [o.invoice_number, o.reservation_number || '', o.guest, o.phone || '', o.room, STATUS_LABEL[o.status] || o.status, o.check_out || '', o.days ?? '', o.source, o.owed_by === 'ota' ? 'OTA' : 'Guest', o.grand_total, o.paid, o.balance]));
  const overdueBadge = (o) => {
    if (o.days == null) return <span className="text-muted">-</span>;
    if (o.status === 'checked_in') {
      return o.days > 0
        ? <span className="badge bg-warning-subtle text-warning-emphasis">Stay over {o.days}d</span>
        : <span className="text-muted small">Leaves today</span>;
    }
    const cls = o.days >= 7 ? 'bg-danger text-white' : o.days >= 2 ? 'bg-danger-subtle text-danger-emphasis' : 'bg-warning-subtle text-warning-emphasis';
    return <span className={`badge ${cls}`}>{o.days === 0 ? 'Today' : `${o.days} day${o.days > 1 ? 's' : ''}`}</span>;
  };
  return (
    <Section
      title="Bills still owing"
      sub="As of now, whatever the date range. Oldest first."
      onExport={exportCsv}
    >
      <div className="d-flex gap-2 px-3 pt-3 flex-wrap align-items-center">
        <div className="btn-group btn-group-sm">
          {[['checked_out', 'Checked out'], ['checked_in', 'In house'], ['no_booking', 'Banquet / other'], ['all', 'All']].map(([k, l]) => (
            <button key={k} className={`btn ${status === k ? 'btn-primary' : 'btn-outline-secondary'}`} onClick={() => setStatus(k)}>
              {l} <span className={`badge ms-1 ${status === k ? 'bg-light text-primary' : 'bg-secondary'}`}>{counts[k] || 0}</span>
            </button>
          ))}
        </div>
        <div className="btn-group btn-group-sm">
          {[['all', 'Anyone'], ['guest', 'Guest to pay'], ['ota', 'OTA to pay']].map(([k, l]) => (
            <button key={k} className={`btn ${who === k ? 'btn-dark' : 'btn-outline-secondary'}`} onClick={() => setWho(k)}>{l}</button>
          ))}
        </div>
        <span className="ms-auto fw-semibold">{rows.length} bill{rows.length === 1 ? '' : 's'} · {fmt(total)}</span>
      </div>
      {rows.length === 0 ? <Empty text="Nothing outstanding here" /> : (
        <div className="table-responsive mt-2">
          <table className={tableCls}>
            <thead className="table-light">
              <tr><th>Guest</th><th>Room</th><th>Status</th><th>Check-out</th><th>Overdue</th><th>Source</th><th style={R}>Bill total</th><th style={R}>Paid</th><th style={R}>Balance</th><th></th></tr>
            </thead>
            <tbody>
              {rows.map(o => (
                <tr key={o.billing_id}>
                  <td>{o.guest}<div className="text-muted small">{o.invoice_number}{o.phone ? ` · ${o.phone}` : ''}</div></td>
                  <td>{o.room}</td>
                  <td>
                    {o.status === 'checked_in' && <span className="badge bg-primary-subtle text-primary-emphasis">In house</span>}
                    {o.status === 'checked_out' && <span className="badge bg-secondary-subtle text-secondary-emphasis">Checked out</span>}
                    {o.status === 'no_booking' && <span className="badge bg-warning-subtle text-warning-emphasis">Banquet / other</span>}
                  </td>
                  <td>{formatDate(o.check_out)}</td>
                  <td>{overdueBadge(o)}</td>
                  <td>{o.source}{o.owed_by === 'ota' && <span className="badge bg-info-subtle text-info-emphasis ms-1">OTA pays</span>}</td>
                  <td style={R}>{fmt(o.grand_total)}</td>
                  <td style={R}>{fmt(o.paid)}</td>
                  <td style={R} className="fw-semibold text-danger">{fmt(o.balance)}</td>
                  <td style={R}>
                    <Link to={`/billing/${o.billing_id}/invoice`} className="btn btn-sm btn-outline-primary py-0" title="Open the bill">
                      <i className="bi bi-receipt"></i>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ── Page ───────────────────────────────────────────────────────────
const ReportsPage = () => {
  useDocumentTitle('Reports');
  const { get } = useApi();
  const [preset, setPreset] = useState('month');
  const [from, setFrom] = useState(dayjs().startOf('month').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().format('YYYY-MM-DD'));
  const [tab, setTab] = useState('summary');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!from || !to) return;
    setLoading(true);
    setError(null);
    try {
      const res = await get(`/reports/overview?from=${from}&to=${to}`, { silent: true });
      setData(res.data);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not load reports');
    } finally {
      setLoading(false);
    }
  }, [get, from, to]);

  useEffect(() => { load(); }, [load]);

  const pickPreset = (p) => {
    const [a, b] = p.range();
    setPreset(p.key);
    setFrom(a.format('YYYY-MM-DD'));
    setTo(b.format('YYYY-MM-DD'));
  };
  const range = `${from}_to_${to}`;

  return (
    <PageTemplate
      description="Occupancy, revenue, collections, GST and dues for any dates"
      actions={(
        <div className="d-flex gap-2 flex-wrap align-items-center">
          <div className="btn-group btn-group-sm flex-wrap">
            {PRESETS.map(p => (
              <button key={p.key} className={`btn ${preset === p.key ? 'btn-primary' : 'btn-outline-secondary'}`} onClick={() => pickPreset(p)}>{p.label}</button>
            ))}
          </div>
          <div className="input-group input-group-sm" style={{ width: 'auto' }}>
            <span className="input-group-text">From</span>
            <input type="date" className="form-control" value={from} max={to} onChange={e => { setFrom(e.target.value); setPreset('custom'); }} />
            <span className="input-group-text">To</span>
            <input type="date" className="form-control" value={to} min={from} onChange={e => { setTo(e.target.value); setPreset('custom'); }} />
          </div>
          <button className="btn btn-sm btn-outline-secondary" onClick={load} disabled={loading} title="Refresh">
            {loading ? <span className="spinner-border spinner-border-sm"></span> : <i className="bi bi-arrow-clockwise"></i>}
          </button>
        </div>
      )}
    >
      <ul className="nav nav-tabs mb-3 flex-nowrap overflow-auto">
        {TABS.map(t => (
          <li className="nav-item" key={t.key}>
            <button className={`nav-link text-nowrap ${tab === t.key ? 'active' : ''}`} onClick={() => setTab(t.key)}>
              <i className={`bi ${t.icon} me-1`}></i>{t.label}
            </button>
          </li>
        ))}
      </ul>

      {error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center">
          <span>{error}</span>
          <button className="btn btn-sm btn-outline-danger" onClick={load}>Try again</button>
        </div>
      )}
      {!data && loading && <div className="text-center py-5"><div className="spinner-border text-primary"></div></div>}

      {data && (
        <div style={{ opacity: loading ? 0.5 : 1, transition: 'opacity .2s' }}>
          <div className="text-muted small mb-2">
            {formatDate(data.from)}{data.from !== data.to ? ` – ${formatDate(data.to)}` : ''} · {data.days} day{data.days > 1 ? 's' : ''}
          </div>
          {tab === 'summary' && <SummaryTab d={data} />}
          {tab === 'occupancy' && <OccupancyTab d={data} range={range} />}
          {tab === 'collections' && <CollectionsTab d={data} range={range} />}
          {tab === 'sources' && <SourcesTab d={data} range={range} />}
          {tab === 'gst' && <GstTab d={data} range={range} />}
          {tab === 'outstanding' && <OutstandingTab d={data} />}
        </div>
      )}
    </PageTemplate>
  );
};

export default ReportsPage;
