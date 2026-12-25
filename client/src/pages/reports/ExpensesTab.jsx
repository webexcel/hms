import { useState, useMemo } from 'react';
import dayjs from 'dayjs';
import { Bar } from 'react-chartjs-2';
import { formatDate } from '../../utils/formatters';
import { fmt, pct, downloadCsv, Tile, Section, Empty, tableCls, R, Change, Insights, ShareBar, useReport, kTick } from './parts';

// HR expenses for the chosen dates: where the money went, how it compares with the period before,
// HR's cash in and out, and the entries themselves. Data: GET /reports/expenses.

const PALETTE = ['#2563eb', '#f59e0b', '#16a34a', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#64748b'];

function DailyExpenseChart({ daily, categories }) {
  const top = categories.slice(0, 5).map(c => c.category);
  const hasOther = categories.length > 5;
  const data = useMemo(() => ({
    labels: daily.map(d => dayjs(d.date).format('DD MMM')),
    datasets: [
      ...top.map((c, i) => ({ label: c, data: daily.map(d => d.by_category[c] || 0), backgroundColor: PALETTE[i], borderRadius: 2, stack: 's' })),
      ...(hasOther ? [{
        label: 'Other',
        data: daily.map(d => Object.entries(d.by_category).filter(([k]) => !top.includes(k)).reduce((s, [, v]) => s + v, 0)),
        backgroundColor: '#cbd5e1',
        stack: 's',
      }] : []),
    ],
  }), [daily, top.join('|'), hasOther]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { filter: (c) => c.raw > 0, callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.raw)}` } },
    },
    scales: {
      x: { stacked: true },
      y: { stacked: true, beginAtZero: true, ticks: { callback: kTick } },
    },
  }), []);
  return <div style={{ height: 280, padding: 12 }}><Bar data={data} options={options} /></div>;
}

function buildInsights(d) {
  const s = d.summary;
  const q = d.quality;
  const out = [];
  if (!s.count) return out;
  const top = d.by_category[0];
  if (top) out.push({ level: 'info', text: `${top.category} is the biggest spend: ${fmt(top.amount)} (${pct(top.share_pct)} of all expenses).` });
  const rising = d.by_category.filter(c => c.change_pct != null && c.change_pct >= 25 && c.amount - c.prev_amount >= 1000)
    .sort((a, b) => (b.amount - b.prev_amount) - (a.amount - a.prev_amount));
  rising.slice(0, 3).forEach(c => out.push({ level: 'warn', text: `${c.category} went up ${pct(c.change_pct)}: ${fmt(c.prev_amount)} → ${fmt(c.amount)} compared with the period before.` }));
  const newCats = d.by_category.filter(c => !c.prev_amount && c.amount >= 1000 && d.previous.total > 0);
  newCats.slice(0, 2).forEach(c => out.push({ level: 'info', text: `${c.category} is new this period: ${fmt(c.amount)} (nothing in the period before).` }));
  if (q.misc_count && q.misc_count / s.count >= 0.3) {
    out.push({ level: 'warn', text: `${q.misc_count} of ${s.count} entries (${fmt(q.misc_amount)}) are filed as "Misc". Picking the right category (Vegetables, Groceries, Transport…) would show where this money really goes.` });
  }
  if (q.no_bill === s.count) out.push({ level: 'warn', text: 'No entry has a bill number. Asking for the bill number on larger purchases makes expenses easy to check later.' });
  else if (q.no_bill / s.count > 0.5) out.push({ level: 'warn', text: `${q.no_bill} of ${s.count} entries have no bill number.` });
  if (q.no_payee === s.count) out.push({ level: 'warn', text: 'No entry says who was paid ("Paid to" is empty). Filling it shows how much goes to each shop or person.' });
  if (q.possible_duplicates.length) {
    const n = q.possible_duplicates.reduce((t, x) => t + x.count, 0);
    out.push({ level: 'bad', text: `${q.possible_duplicates.length} possible double entries: same day, category and amount (${n} entries). They are marked in the list below — check they are really separate purchases.` });
  }
  const large = d.entries.filter(e => e.large);
  if (large.length) out.push({ level: 'info', text: `${large.length} large ${large.length === 1 ? 'entry' : 'entries'} (much bigger than the usual ${fmt(s.median_entry)}): ${large.slice(0, 3).map(e => `${e.description} ${fmt(e.amount)}`).join(', ')}${large.length > 3 ? '…' : ''}.` });
  if (d.food_cost.pct != null) {
    const p = d.food_cost.pct;
    out.push({
      level: p > 45 ? 'bad' : (p > 35 || p < 20) ? 'warn' : 'good',
      text: `Kitchen purchases are ${pct(p)} of restaurant sales (${fmt(d.food_cost.purchases)} bought, ${fmt(d.food_cost.sales)} sold). Restaurants usually aim for 28–35%.${p < 20 ? ' This is low — kitchen purchases are probably being filed under Misc, so the real figure is higher.' : ''}`,
    });
  }
  if (q.days_without_report.length) out.push({ level: 'warn', text: `No HR report saved for ${q.days_without_report.length} day${q.days_without_report.length > 1 ? 's' : ''}: ${q.days_without_report.slice(0, 5).map(x => dayjs(x).format('DD MMM')).join(', ')}${q.days_without_report.length > 5 ? '…' : ''}.` });
  if (s.paid_by_fo && s.paid_by_fo === s.total) out.push({ level: 'info', text: 'Every expense was paid from Front Office cash, none from HR\'s own cash.' });
  return out;
}

export default function ExpensesTab({ from, to, reloadKey }) {
  const { data: d, loading, error } = useReport('/reports/expenses', from, to, reloadKey);
  const [catFilter, setCatFilter] = useState('');
  const [search, setSearch] = useState('');
  const range = `${from}_to_${to}`;

  const dupIds = useMemo(() => new Set((d?.quality.possible_duplicates || []).flatMap(x => x.ids)), [d]);
  const insights = useMemo(() => (d ? buildInsights(d) : []), [d]);
  const shown = useMemo(() => {
    if (!d) return [];
    const q = search.trim().toLowerCase();
    return d.entries.filter(e => (!catFilter || e.category === catFilter)
      && (!q || `${e.description} ${e.paid_to || ''} ${e.bill_reference || ''}`.toLowerCase().includes(q)));
  }, [d, catFilter, search]);

  if (error) return <div className="alert alert-danger">{error}</div>;
  if (!d) return <div className="text-center py-5"><div className="spinner-border text-primary"></div></div>;

  const s = d.summary;
  const cf = d.cash_flow;
  const prevLabel = `${formatDate(d.previous.from)} – ${formatDate(d.previous.to)}`;

  const exportCategories = () => downloadCsv(`expenses_by_category_${range}.csv`,
    ['Category', 'Entries', 'Amount', 'Share %', 'Previous period', 'Change %', 'Largest entry'],
    d.by_category.map(c => [c.category, c.count, c.amount, c.share_pct, c.prev_amount, c.change_pct ?? '', c.largest]));
  const exportEntries = () => downloadCsv(`expenses_${range}.csv`,
    ['Date', 'Category', 'Description', 'Paid to', 'Bill no.', 'Paid from', 'Entered by', 'Amount', 'Check'],
    shown.map(e => [e.date, e.category, e.description, e.paid_to || '', e.bill_reference || '', e.paid_by === 'front_office' ? 'Front Office' : 'HR',
      e.entered_by || '', e.amount, [dupIds.has(e.id) ? 'Possible double entry' : '', e.large ? 'Large' : ''].filter(Boolean).join('; ')]));
  const exportDaily = () => downloadCsv(`expenses_by_day_${range}.csv`,
    ['Date', 'Entries', 'Total', ...d.by_category.map(c => c.category)],
    d.daily.map(x => [x.date, x.count, x.total, ...d.by_category.map(c => x.by_category[c.category] || 0)]));

  return (
    <div style={{ opacity: loading ? 0.5 : 1, transition: 'opacity .2s' }}>
      <div className="row g-3 mb-3">
        <Tile label="Total spent" value={fmt(s.total)} sub={<Change pct={s.change_pct} upIsGood={false} prevLabel={prevLabel} />} icon="bi-wallet2" color="#dc2626" />
        <Tile label="Per day" value={fmt(s.per_day)} sub={s.biggest_day ? `Highest: ${fmt(s.biggest_day.total)} on ${dayjs(s.biggest_day.date).format('DD MMM')}` : 'No spending'} icon="bi-calendar3" />
        <Tile label="Entries" value={s.count} sub={`Usual entry ${fmt(s.median_entry)}`} icon="bi-list-ul" />
        <Tile label="Food cost" value={d.food_cost.pct != null ? pct(d.food_cost.pct) : '-'} sub="Kitchen purchases ÷ restaurant sales" icon="bi-basket" color="#16a34a" />
        <Tile label="Paid from Front Office cash" value={fmt(s.paid_by_fo)} sub={`From HR cash ${fmt(s.paid_by_hr)}`} icon="bi-cash" color="#0891b2" />
        <Tile label="Cash from Front Office" value={fmt(cf.from_front_office)} sub="Handed to HR in Shift Handover" icon="bi-arrow-left-right" color="#2563eb" />
        <Tile label="HR cash at end" value={cf.closing_balance != null ? fmt(cf.closing_balance) : '-'} sub={cf.closing_from ? `Closing of ${cf.closing_from}` : 'No HR report in range'} icon="bi-safe" color="#7c3aed" />
        <Tile label="Days without HR report" value={d.quality.days_without_report.length} sub={d.reports.length ? `${d.reports.length} reports saved` : 'None saved'} icon="bi-calendar-x" color={d.quality.days_without_report.length ? '#d97706' : undefined} />
      </div>

      <Insights items={insights} />

      <Section title="Spending by day" sub="Split by category" onExport={exportDaily}>
        {s.count ? <DailyExpenseChart daily={d.daily} categories={d.by_category} /> : <Empty text="No expenses in this range" />}
      </Section>

      <Section title="By category" sub={`Compared with ${prevLabel}`} onExport={exportCategories}>
        <div className="table-responsive">
          <table className={tableCls}>
            <thead className="table-light">
              <tr><th>Category</th><th style={R}>Entries</th><th style={R}>Amount</th><th style={R}>Share</th><th style={R}>Before</th><th style={R}>Change</th><th style={R}>Largest</th></tr>
            </thead>
            <tbody>
              {d.by_category.map((c, i) => (
                <tr key={c.category} role="button" onClick={() => setCatFilter(f => (f === c.category ? '' : c.category))} className={catFilter === c.category ? 'table-primary' : ''}>
                  <td><span className="d-inline-block rounded-circle me-2" style={{ width: 8, height: 8, background: i < 5 ? PALETTE[i] : '#cbd5e1' }}></span>{c.category}</td>
                  <td style={R}>{c.count || '-'}</td>
                  <td style={R}>{fmt(c.amount)}</td>
                  <td style={R}><ShareBar value={c.share_pct} color={i < 5 ? PALETTE[i] : '#94a3b8'} /></td>
                  <td style={R} className="text-muted">{fmt(c.prev_amount)}</td>
                  <td style={R} className={c.change_pct > 0 ? 'text-danger' : c.change_pct < 0 ? 'text-success' : 'text-muted'}>
                    {c.change_pct == null ? (c.amount && d.previous.total ? 'new' : '-') : `${c.change_pct > 0 ? '+' : ''}${c.change_pct.toFixed(0)}%`}
                  </td>
                  <td style={R}>{fmt(c.largest)}</td>
                </tr>
              ))}
              {!d.by_category.length && <tr><td colSpan={7}><Empty text="No expenses" /></td></tr>}
            </tbody>
            {d.by_category.length > 0 && (
              <tfoot className="fw-bold">
                <tr><td>Total</td><td style={R}>{s.count}</td><td style={R}>{fmt(s.total)}</td><td></td><td style={R}>{fmt(d.previous.total)}</td><td style={R}>{s.change_pct == null ? '-' : `${s.change_pct > 0 ? '+' : ''}${s.change_pct.toFixed(0)}%`}</td><td></td></tr>
              </tfoot>
            )}
          </table>
        </div>
      </Section>

      <div className="row g-3">
        <div className="col-lg-6">
          <Section title="HR cash in and out" sub="Money HR received and spent in these dates">
            <table className={tableCls}>
              <tbody>
                {cf.opening_balance != null && <tr className="text-muted"><td>HR cash at start <small>({cf.opening_from})</small></td><td style={R}>{fmt(cf.opening_balance)}</td></tr>}
                <tr><td>Cash from Front Office</td><td style={R}>{fmt(cf.from_front_office)}</td></tr>
                <tr><td>Expenses paid by Front Office</td><td style={R}>{fmt(cf.paid_by_front_office)}</td></tr>
                <tr><td>Cash from bank</td><td style={R}>{fmt(cf.from_bank)}</td></tr>
                <tr><td>GPay received</td><td style={R}>{fmt(cf.from_gpay)}</td></tr>
                <tr className="table-light fw-semibold"><td>Total in</td><td style={R}>{fmt(cf.total_in)}</td></tr>
                <tr><td className="text-danger">Expenses</td><td style={R} className="text-danger">− {fmt(cf.spent)}</td></tr>
                <tr><td className="text-danger">Deposited to bank</td><td style={R} className="text-danger">− {fmt(cf.to_bank)}</td></tr>
                <tr className="table-light fw-bold"><td>Kept by HR (in − out)</td><td style={R}>{fmt(cf.net)}</td></tr>
              </tbody>
            </table>
          </Section>
          {(d.by_payee.length > 0 || d.by_staff.length > 0) && (
            <Section title="Who was paid, who entered it">
              <table className={tableCls}>
                <tbody>
                  {d.by_payee.length > 0 && <tr className="table-light"><th colSpan={3}>Paid to</th></tr>}
                  {d.by_payee.map(p => <tr key={p.paid_to}><td>{p.paid_to}</td><td style={R} className="text-muted">{p.count}×</td><td style={R}>{fmt(p.amount)}</td></tr>)}
                  <tr className="table-light"><th colSpan={3}>Entered by</th></tr>
                  {d.by_staff.map(p => <tr key={p.user}><td>{p.user}</td><td style={R} className="text-muted">{p.count}×</td><td style={R}>{fmt(p.amount)}</td></tr>)}
                </tbody>
              </table>
            </Section>
          )}
        </div>
        <div className="col-lg-6">
          <Section title="HR day reports (Format B)" sub="Saved in these dates">
            <div className="table-responsive" style={{ maxHeight: 420 }}>
              <table className={tableCls}>
                <thead className="table-light"><tr><th>Report</th><th>Date</th><th style={R}>In</th><th style={R}>Spent</th><th style={R}>Closing</th></tr></thead>
                <tbody>
                  {[...d.reports.map(r => ({ ...r, date: r.report_date })), ...d.quality.days_without_report.map(x => ({ date: x, missing: true }))]
                    .sort((x, y) => x.date.localeCompare(y.date))
                    .map(r => (r.missing ? (
                      <tr key={r.date} className="text-warning-emphasis" style={{ background: '#fffbeb' }}>
                        <td><i className="bi bi-exclamation-triangle me-1"></i>Not saved</td>
                        <td>{formatDate(r.date)}</td>
                        <td colSpan={3} className="text-muted small">No HR report for this day</td>
                      </tr>
                    ) : (
                      <tr key={r.report_number}>
                        <td>{r.report_number}</td>
                        <td>{formatDate(r.date)}</td>
                        <td style={R}>{fmt(r.total_in)}</td>
                        <td style={R}>{fmt(r.total_expenses)}</td>
                        <td style={R} className="fw-semibold">{fmt(r.closing_balance)}</td>
                      </tr>
                    )))}
                  {!d.reports.length && !d.quality.days_without_report.length && <tr><td colSpan={5}><Empty text="No HR reports in this range" /></td></tr>}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      </div>

      <Section
        title="All expenses"
        sub={catFilter ? `Showing ${catFilter} only — click the category again to show all` : 'Click a category above to show only that one'}
        onExport={exportEntries}
      >
        <div className="p-2 d-flex gap-2 flex-wrap border-bottom">
          <select className="form-select form-select-sm" style={{ width: 'auto' }} value={catFilter} onChange={e => setCatFilter(e.target.value)}>
            <option value="">All categories</option>
            {d.by_category.filter(c => c.count).map(c => <option key={c.category} value={c.category}>{c.category} ({c.count})</option>)}
          </select>
          <input className="form-control form-control-sm" style={{ maxWidth: 260 }} placeholder="Search description, paid to, bill no." value={search} onChange={e => setSearch(e.target.value)} />
          <span className="ms-auto small text-muted align-self-center">{shown.length} entries · {fmt(shown.reduce((t, e) => t + e.amount, 0))}</span>
        </div>
        <div className="table-responsive" style={{ maxHeight: 520 }}>
          <table className={tableCls}>
            <thead className="table-light" style={{ position: 'sticky', top: 0 }}>
              <tr><th>Date</th><th>Category</th><th>Description</th><th>Paid to / Bill</th><th>Paid from</th><th>Entered by</th><th style={R}>Amount</th></tr>
            </thead>
            <tbody>
              {shown.map(e => (
                <tr key={e.id} style={dupIds.has(e.id) ? { background: '#fef2f2' } : undefined}>
                  <td className="text-nowrap">{formatDate(e.date)}</td>
                  <td>{e.category}</td>
                  <td>
                    {e.description}
                    {dupIds.has(e.id) && <span className="badge bg-danger-subtle text-danger ms-2">Possible double entry</span>}
                    {e.large && <span className="badge bg-warning-subtle text-warning-emphasis ms-2">Large</span>}
                  </td>
                  <td className="small">{e.paid_to || <span className="text-muted">-</span>}{e.bill_reference && <div className="text-muted">Bill {e.bill_reference}</div>}</td>
                  <td className="small">{e.paid_by === 'front_office' ? 'Front Office' : 'HR'}</td>
                  <td className="small text-muted">{e.entered_by || '-'}</td>
                  <td style={R} className="fw-semibold">{fmt(e.amount)}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={7}><Empty text="No expenses match" /></td></tr>}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
