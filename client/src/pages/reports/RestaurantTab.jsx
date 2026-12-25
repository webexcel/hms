import { useState, useMemo } from 'react';
import dayjs from 'dayjs';
import { Bar } from 'react-chartjs-2';
import { formatDate } from '../../utils/formatters';
import { fmt, pct, downloadCsv, Tile, Section, Empty, tableCls, R, Change, Insights, ShareBar, useReport, kTick } from './parts';

// Restaurant orders for the chosen dates: sales, best and worst sellers, busy hours and days,
// how bills were paid, cancellations and orders still unpaid. Data: GET /reports/restaurant.

const PAY_LABELS = { cash: 'Cash', upi: 'UPI', card: 'Card', other: 'Other', room_bill: 'Added to room bill', unpaid: 'Not paid yet', cancelled: 'Cancelled', paid: 'Paid' };
const PAY_COLORS = { cash: '#16a34a', upi: '#2563eb', card: '#7c3aed', other: '#64748b', room_bill: '#f59e0b', unpaid: '#dc2626' };
const hourLabel = (h) => dayjs().hour(h).format('h A');

function SalesChart({ labels, bars, line, barLabel, lineLabel }) {
  const data = useMemo(() => ({
    labels,
    datasets: [
      { type: 'bar', label: barLabel, data: bars, backgroundColor: '#f59e0b', borderRadius: 4, yAxisID: 'y' },
      ...(line ? [{ type: 'line', label: lineLabel, data: line, borderColor: '#2563eb', backgroundColor: '#2563eb', tension: 0.3, pointRadius: labels.length > 40 ? 0 : 3, yAxisID: 'y1' }] : []),
    ],
  }), [labels, bars, line, barLabel, lineLabel]);
  const options = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { callbacks: { label: (c) => (c.dataset.yAxisID === 'y1' ? `${c.dataset.label}: ${c.raw}` : `${c.dataset.label}: ${fmt(c.raw)}`) } },
    },
    scales: {
      y: { beginAtZero: true, ticks: { callback: kTick } },
      ...(line ? { y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, ticks: { precision: 0 } } } : {}),
    },
  }), [line]);
  return <div style={{ height: 260, padding: 12 }}><Bar data={data} options={options} /></div>;
}

function buildInsights(d) {
  const s = d.summary;
  const out = [];
  if (!s.orders && !s.cancelled) return out;
  if (s.cancelled_after_payment) {
    const paid = d.cancelled.filter(c => c.was_paid);
    const cash = paid.filter(c => c.payment_method === 'cash');
    out.push({
      level: 'bad',
      text: `${s.cancelled_after_payment} order${s.cancelled_after_payment > 1 ? 's were' : ' was'} cancelled after being paid (${fmt(paid.reduce((t, c) => t + c.total, 0))}${cash.length ? `, ${fmt(cash.reduce((t, c) => t + c.total, 0))} of it cash` : ''}). Make sure the money was really given back or the order re-entered — see "Cancelled orders" below.`,
    });
  }
  if (s.cancel_rate_pct >= 10) out.push({ level: 'warn', text: `${pct(s.cancel_rate_pct)} of orders were cancelled (${s.cancelled} of ${s.orders + s.cancelled}). More than 1 in 20 is worth asking about.` });
  if (s.unpaid) out.push({ level: 'bad', text: `${s.unpaid} order${s.unpaid > 1 ? 's are' : ' is'} still not paid and not on a room bill: ${fmt(s.unpaid_value)}.` });
  if (s.typed_items) out.push({ level: 'warn', text: `${s.typed_items} item${s.typed_items > 1 ? 's were' : ' was'} typed in by hand instead of picked from the menu (${fmt(s.typed_items_value)}). Those prices aren't checked against the menu.` });
  const below = d.by_item.filter(i => i.below_menu > 0);
  if (below.length) out.push({ level: 'warn', text: `Sold below today's menu price: ${below.slice(0, 4).map(i => `${i.name} (${i.below_menu}×)`).join(', ')}. Either the price was raised since, or it was charged less.` });
  if (s.change_pct != null) {
    out.push({ level: s.change_pct >= 0 ? 'good' : 'warn', text: `Sales are ${s.change_pct >= 0 ? 'up' : 'down'} ${pct(Math.abs(s.change_pct))} on the period before (${fmt(d.previous.sales)} → ${fmt(s.sales)}).` });
  }
  const top = d.by_item.slice(0, 3);
  if (top.length) {
    const share = top.reduce((t, i) => t + i.share_pct, 0);
    out.push({ level: 'info', text: `Best sellers: ${top.map(i => `${i.name} (${i.qty})`).join(', ')} — ${pct(share)} of food sales.` });
  }
  if (s.busiest_hour != null) {
    const sorted = [...d.hours].sort((a, b) => b.orders - a.orders).filter(h => h.orders);
    const totalOrders = d.hours.reduce((t, h) => t + h.orders, 0);
    const top2 = sorted.slice(0, 2);
    out.push({ level: 'info', text: `Busiest time: ${top2.map(h => `${hourLabel(h.hour)}–${hourLabel((h.hour + 1) % 24)}`).join(' and ')} (${top2.reduce((t, h) => t + h.orders, 0)} of ${totalOrders} orders). Plan kitchen staff around it.` });
  }
  const dowsWithDays = d.dows.filter(w => w.days);
  if (s.orders && dowsWithDays.length >= 7) {
    const best = [...dowsWithDays].sort((a, b) => b.avg_sales - a.avg_sales)[0];
    const worst = [...dowsWithDays].sort((a, b) => a.avg_sales - b.avg_sales)[0];
    if (best.avg_sales > 0) out.push({ level: 'info', text: `${best.label} is the best day (${fmt(best.avg_sales)} a day on average); ${worst.label} the slowest (${fmt(worst.avg_sales)}).` });
  }
  if (d.not_sold.length) out.push({ level: 'info', text: `${d.not_sold.length} menu item${d.not_sold.length > 1 ? 's were' : ' was'} not ordered at all in these dates. Consider dropping some, or offering them as a combo.` });
  const room = d.payments.amount.room_bill;
  if (s.sales && room / s.sales < 0.1 && d.payments.count.room_bill <= 2) out.push({ level: 'info', text: `Room service is only ${pct((room / s.sales) * 100)} of sales. A menu card in rooms or a WhatsApp menu could bring more in-house guests to order.` });
  return out;
}

export default function RestaurantTab({ from, to, reloadKey }) {
  const { data: d, loading, error } = useReport('/reports/restaurant', from, to, reloadKey);
  const [itemSort, setItemSort] = useState('sales');
  const [orderFilter, setOrderFilter] = useState('');
  const range = `${from}_to_${to}`;
  const insights = useMemo(() => (d ? buildInsights(d) : []), [d]);
  const items = useMemo(() => (d ? [...d.by_item].sort((a, b) => b[itemSort] - a[itemSort]) : []), [d, itemSort]);
  const orders = useMemo(() => (d ? d.orders.filter(o => !orderFilter || o.payment === orderFilter) : []), [d, orderFilter]);

  if (error) return <div className="alert alert-danger">{error}</div>;
  if (!d) return <div className="text-center py-5"><div className="spinner-border text-primary"></div></div>;

  const s = d.summary;
  const prevLabel = `${formatDate(d.previous.from)} – ${formatDate(d.previous.to)}`;
  const totalPay = Object.values(d.payments.amount).reduce((t, v) => t + v, 0);
  const activeHours = d.hours.filter((h, i) => h.orders || (d.hours.slice(0, i).some(x => x.orders) && d.hours.slice(i).some(x => x.orders)));

  const exportItems = () => downloadCsv(`restaurant_items_${range}.csv`,
    ['Item', 'Category', 'Veg', 'Qty', 'Orders', 'Sales', 'Share %', 'Menu price', 'Sold below menu price (qty)'],
    [...items.map(i => [i.name, i.category, i.is_veg == null ? '' : i.is_veg ? 'Veg' : 'Non-veg', i.qty, i.orders, i.sales, i.share_pct, i.menu_price ?? '', i.below_menu || '']),
      [], ['Not ordered'], ...d.not_sold.map(m => [m.name, m.category, '', 0, 0, 0, 0, m.price, ''])]);
  const exportOrders = () => downloadCsv(`restaurant_orders_${range}.csv`,
    ['Order', 'Date', 'Time', 'Type', 'Room', 'Status', 'Payment', 'Items', 'Before tax', 'Tax', 'Total', 'Entered by'],
    orders.map(o => [o.order_number, dayjs(o.time).format('YYYY-MM-DD'), dayjs(o.time).format('HH:mm'), o.type, o.room || '', o.status, PAY_LABELS[o.payment] || o.payment,
      o.items, o.subtotal, o.tax, o.total, o.entered_by || '']));
  const exportDaily = () => downloadCsv(`restaurant_by_day_${range}.csv`, ['Date', 'Orders', 'Sales', 'Cancelled'], d.daily.map(x => [x.date, x.orders, x.sales, x.cancelled]));
  const exportCancelled = () => downloadCsv(`restaurant_cancelled_${range}.csv`,
    ['Order', 'Date', 'Type', 'Room', 'Items', 'Total', 'Was paid', 'Paid by', 'Cancelled by', 'Reason'],
    d.cancelled.map(c => [c.order_number, c.date, c.type, c.room || '', c.items, c.total, c.was_paid ? 'Yes' : 'No', c.payment_method || '', c.cancelled_by || '', c.reason || '']));

  return (
    <div style={{ opacity: loading ? 0.5 : 1, transition: 'opacity .2s' }}>
      <div className="row g-3 mb-3">
        <Tile label="Sales" value={fmt(s.sales)} sub={<Change pct={s.change_pct} prevLabel={prevLabel} />} icon="bi-cup-hot" color="#16a34a" />
        <Tile label="Orders" value={s.orders} sub={`${fmt(s.per_day)} sales a day`} icon="bi-receipt" />
        <Tile label="Average order" value={fmt(s.avg_order)} sub={`${s.items_per_order} items an order`} icon="bi-basket" color="#2563eb" />
        <Tile label="Items sold" value={s.items_sold} sub={s.best_day ? `Best day ${dayjs(s.best_day.date).format('DD MMM')}: ${fmt(s.best_day.sales)}` : ''} icon="bi-bag-check" />
        <Tile label="Cancelled" value={s.cancelled} sub={s.cancelled ? `${fmt(s.cancelled_value)} · ${pct(s.cancel_rate_pct)} of orders` : 'None'} icon="bi-x-circle" color={s.cancelled ? '#dc2626' : undefined} />
        <Tile label="Cancelled after payment" value={s.cancelled_after_payment} sub="Check the money was returned" icon="bi-exclamation-octagon" color={s.cancelled_after_payment ? '#dc2626' : undefined} />
        <Tile label="Not paid yet" value={fmt(s.unpaid_value)} sub={`${s.unpaid} order${s.unpaid === 1 ? '' : 's'}, not on a room bill`} icon="bi-hourglass-split" color={s.unpaid ? '#dc2626' : undefined} />
        <Tile label="GST on orders" value={fmt(s.tax)} sub={`Before tax ${fmt(s.net)}`} icon="bi-percent" color="#475569" />
      </div>

      <Insights items={insights} />

      <Section title="Sales by day" sub="Sales (bars) and number of orders (line); cancelled orders left out" onExport={exportDaily}>
        {s.orders ? (
          <SalesChart labels={d.daily.map(x => dayjs(x.date).format('DD MMM'))} bars={d.daily.map(x => x.sales)} line={d.daily.map(x => x.orders)} barLabel="Sales" lineLabel="Orders" />
        ) : <Empty text="No orders in this range" />}
      </Section>

      <div className="row g-3">
        <div className="col-lg-6">
          <Section title="Busy hours" sub="Orders placed in each hour (hotel time)">
            {s.orders ? <SalesChart labels={activeHours.map(h => hourLabel(h.hour))} bars={activeHours.map(h => h.sales)} line={activeHours.map(h => h.orders)} barLabel="Sales" lineLabel="Orders" /> : <Empty text="No orders" />}
          </Section>
        </div>
        <div className="col-lg-6">
          <Section title="Day of the week" sub="Average sales on each weekday in these dates">
            <table className={tableCls}>
              <thead className="table-light"><tr><th>Day</th><th style={R}>Orders</th><th style={R}>Sales</th><th style={R}>Average a day</th></tr></thead>
              <tbody>
                {[1, 2, 3, 4, 5, 6, 0].map(i => d.dows[i]).map(w => (
                  <tr key={w.dow} className={!w.days ? 'text-muted' : ''}>
                    <td>{w.label}</td><td style={R}>{w.orders}</td><td style={R}>{fmt(w.sales)}</td><td style={R} className="fw-semibold">{w.days ? fmt(w.avg_sales) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        </div>
      </div>

      <div className="row g-3">
        <div className="col-lg-6">
          <Section title="How orders were paid">
            <table className={tableCls}>
              <tbody>
                {Object.keys(PAY_COLORS).filter(k => d.payments.count[k]).map(k => (
                  <tr key={k} role="button" onClick={() => setOrderFilter(f => (f === k ? '' : k))} className={orderFilter === k ? 'table-primary' : ''}>
                    <td><span className="d-inline-block rounded-circle me-2" style={{ width: 8, height: 8, background: PAY_COLORS[k] }}></span>{PAY_LABELS[k]}</td>
                    <td style={R} className="text-muted">{d.payments.count[k]} order{d.payments.count[k] === 1 ? '' : 's'}</td>
                    <td style={R}><ShareBar value={totalPay ? (d.payments.amount[k] / totalPay) * 100 : 0} color={PAY_COLORS[k]} /></td>
                    <td style={R} className="fw-semibold">{fmt(d.payments.amount[k])}</td>
                  </tr>
                ))}
                {!s.orders && <tr><td><Empty text="No orders" /></td></tr>}
              </tbody>
            </table>
          </Section>
        </div>
        <div className="col-lg-6">
          <Section title="By order type and menu section">
            <table className={tableCls}>
              <tbody>
                {d.by_type.map(t => (
                  <tr key={t.type}><td>{t.label}</td><td style={R} className="text-muted">{t.orders} order{t.orders === 1 ? '' : 's'} · avg {fmt(t.avg)}</td><td style={R} className="fw-semibold">{fmt(t.sales)}</td></tr>
                ))}
                {d.by_category.length > 0 && <tr className="table-light"><th colSpan={3}>Menu section</th></tr>}
                {d.by_category.map(c => (
                  <tr key={c.category}><td>{c.category}</td><td style={R}><ShareBar value={c.share_pct} color="#f59e0b" /></td><td style={R}>{fmt(c.sales)}</td></tr>
                ))}
              </tbody>
            </table>
          </Section>
        </div>
      </div>

      <Section
        title="Items"
        sub="What sold, from best to worst. Prices on orders are compared with today's menu."
        onExport={exportItems}
      >
        <div className="p-2 border-bottom d-flex gap-2 align-items-center">
          <span className="small text-muted">Sort by</span>
          <div className="btn-group btn-group-sm">
            <button className={`btn ${itemSort === 'sales' ? 'btn-primary' : 'btn-outline-secondary'}`} onClick={() => setItemSort('sales')}>Sales</button>
            <button className={`btn ${itemSort === 'qty' ? 'btn-primary' : 'btn-outline-secondary'}`} onClick={() => setItemSort('qty')}>Quantity</button>
          </div>
        </div>
        <div className="table-responsive" style={{ maxHeight: 480 }}>
          <table className={tableCls}>
            <thead className="table-light" style={{ position: 'sticky', top: 0 }}>
              <tr><th>#</th><th>Item</th><th>Section</th><th style={R}>Qty</th><th style={R}>Orders</th><th style={R}>Sales</th><th style={R}>Share</th></tr>
            </thead>
            <tbody>
              {items.map((i, n) => (
                <tr key={`${i.name}-${n}`}>
                  <td className="text-muted">{n + 1}</td>
                  <td>
                    {i.is_veg != null && <i className="bi bi-square-fill me-2" style={{ fontSize: 8, color: i.is_veg ? '#16a34a' : '#dc2626' }}></i>}
                    {i.name}
                    {!i.on_menu && <span className="badge bg-warning-subtle text-warning-emphasis ms-2">Typed in</span>}
                    {i.below_menu > 0 && <span className="badge bg-danger-subtle text-danger ms-2">{i.below_menu}× below menu price {fmt(i.menu_price)}</span>}
                  </td>
                  <td className="small text-muted">{i.category}</td>
                  <td style={R}>{i.qty}</td>
                  <td style={R}>{i.orders}</td>
                  <td style={R} className="fw-semibold">{fmt(i.sales)}</td>
                  <td style={R}><ShareBar value={i.share_pct} color="#f59e0b" /></td>
                </tr>
              ))}
              {!items.length && <tr><td colSpan={7}><Empty text="Nothing sold" /></td></tr>}
            </tbody>
          </table>
        </div>
        {d.not_sold.length > 0 && (
          <details className="p-3 border-top">
            <summary className="fw-semibold" role="button">Not ordered at all: {d.not_sold.length} menu items</summary>
            <div className="d-flex flex-wrap gap-2 mt-2">
              {d.not_sold.map(m => <span key={`${m.category}-${m.name}`} className="badge bg-light text-dark border fw-normal">{m.name} <span className="text-muted">· {m.category} · {fmt(m.price)}</span></span>)}
            </div>
          </details>
        )}
      </Section>

      {d.unpaid.length > 0 && (
        <Section title="Orders not paid yet" sub="Not paid and not added to a room bill">
          <table className={tableCls}>
            <thead className="table-light"><tr><th>Order</th><th>Date</th><th>Type</th><th>Status</th><th style={R}>Open for</th><th style={R}>Total</th></tr></thead>
            <tbody>
              {d.unpaid.map(o => (
                <tr key={o.id}>
                  <td>{o.order_number}</td><td>{formatDate(o.date)}</td><td>{o.type}{o.room ? ` · Room ${o.room}` : ''}</td><td className="text-capitalize">{o.status}</td>
                  <td style={R}><span className={`badge ${o.hours_open >= 24 ? 'bg-danger' : 'bg-warning text-dark'}`}>{o.hours_open >= 24 ? `${Math.floor(o.hours_open / 24)} d` : `${o.hours_open} h`}</span></td>
                  <td style={R} className="fw-semibold">{fmt(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Section title="Cancelled orders" sub="Who cancelled and why" onExport={d.cancelled.length ? exportCancelled : undefined}>
        <div className="table-responsive">
          <table className={tableCls}>
            <thead className="table-light"><tr><th>Order</th><th>Date</th><th>Items</th><th>Cancelled by</th><th>Reason</th><th style={R}>Total</th></tr></thead>
            <tbody>
              {d.cancelled.map(c => (
                <tr key={c.id} style={c.was_paid ? { background: '#fef2f2' } : undefined}>
                  <td className="text-nowrap">{c.order_number}{c.was_paid && <div><span className="badge bg-danger">Was paid · {PAY_LABELS[c.payment_method] || c.payment_method}</span></div>}</td>
                  <td className="text-nowrap">{formatDate(c.date)}</td>
                  <td className="small">{c.items}</td>
                  <td className="small">{c.cancelled_by || '-'}</td>
                  <td className="small">{c.reason || '-'}</td>
                  <td style={R} className="fw-semibold">{fmt(c.total)}</td>
                </tr>
              ))}
              {!d.cancelled.length && <tr><td colSpan={6}><Empty text="No cancelled orders" /></td></tr>}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="All orders"
        sub={orderFilter ? `Showing "${PAY_LABELS[orderFilter]}" only — click it again in "How orders were paid" to show all` : 'Click a payment type above to show only those'}
        onExport={exportOrders}
      >
        <div className="table-responsive" style={{ maxHeight: 520 }}>
          <table className={tableCls}>
            <thead className="table-light" style={{ position: 'sticky', top: 0 }}>
              <tr><th>Order</th><th>When</th><th>Type</th><th>Payment</th><th style={R}>Items</th><th style={R}>Total</th><th>Entered by</th></tr>
            </thead>
            <tbody>
              {orders.map(o => (
                <tr key={o.id} className={o.status === 'cancelled' ? 'text-muted text-decoration-line-through' : ''}>
                  <td className="text-nowrap">{o.order_number}</td>
                  <td className="text-nowrap">{dayjs(o.time).format('DD MMM, h:mm A')}</td>
                  <td>{o.type}{o.room ? ` · Room ${o.room}` : ''}</td>
                  <td>
                    <span className="d-inline-block rounded-circle me-1" style={{ width: 7, height: 7, background: PAY_COLORS[o.payment] || '#94a3b8' }}></span>
                    {PAY_LABELS[o.payment] || o.payment}
                  </td>
                  <td style={R}>{o.items}</td>
                  <td style={R} className="fw-semibold">{fmt(o.total)}</td>
                  <td className="small text-muted">{o.entered_by || '-'}</td>
                </tr>
              ))}
              {!orders.length && <tr><td colSpan={7}><Empty text="No orders" /></td></tr>}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
