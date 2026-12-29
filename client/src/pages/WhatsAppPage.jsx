import { useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import toast from 'react-hot-toast';
import { Modal } from 'react-bootstrap';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import ChatsTab from '../features/whatsapp/ChatsTab';
import { refreshWhatsAppStatus } from '../features/whatsapp/useWhatsAppStatus';

const STATUS = {
  queued: { bg: '#e0e7ff', fg: '#3730a3', label: 'Queued' },
  sent: { bg: '#dcfce7', fg: '#166534', label: 'Sent' },
  delivered: { bg: '#dcfce7', fg: '#166534', label: 'Delivered' },
  read: { bg: '#cffafe', fg: '#155e75', label: 'Read' },
  failed: { bg: '#fee2e2', fg: '#991b1b', label: 'Failed' },
};
const TRIGGER = { auto: 'Automatic', manual: 'Sent by staff', resend: 'Resent', test: 'Test', bot: 'Automatic reply' };
const fmtPhone = (p) => (p && /^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : p);

function Badge({ status }) {
  const s = STATUS[status] || { bg: '#f1f5f9', fg: '#475569', label: status };
  return <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>{s.label}</span>;
}

function NotConnected() {
  return (
    <div className="alert alert-warning d-flex gap-3 align-items-start">
      <i className="bi bi-exclamation-triangle-fill fs-4"></i>
      <div>
        <strong>WhatsApp is not connected on this server.</strong> Nothing is being sent.
        <div style={{ fontSize: 13 }} className="mt-1">
          Add <code>WHATSAPP_PHONE_ID</code> and <code>WHATSAPP_ACCESS_TOKEN</code> (from Meta WhatsApp Manager) to the
          server's <code>.env</code> and restart it. Then turn WhatsApp on in the Settings tab here.
        </div>
      </div>
    </div>
  );
}

// ─── Messages tab ──────────────────────────────────────────────────
function MessagesTab({ types }) {
  const { get, post } = useApi();
  const [filters, setFilters] = useState({ status: '', type: '', search: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page, limit: 50 });
    Object.entries(filters).forEach(([k, v]) => { if (v) q.set(k, v); });
    try {
      const r = await get(`/whatsapp/messages?${q}`, { silent: true });
      setData(r.data);
    } catch { setData({ messages: [], total: 0, counts: {} }); }
  }, [get, filters, page]);

  useEffect(() => { load(); }, [load]);
  // Queued messages change within seconds — refresh while any are waiting
  useEffect(() => {
    if (!data?.messages?.some(m => m.status === 'queued')) return undefined;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [data, load]);

  const set = (k, v) => { setFilters(f => ({ ...f, [k]: v })); setPage(1); };
  const resend = async (m) => {
    setBusy(m.id);
    try {
      await post(`/whatsapp/messages/${m.id}/resend`, {});
      toast.success('Queued again');
      setOpen(null);
      load();
    } catch { /* toast shown */ }
    setBusy(null);
  };

  const counts = data?.counts || {};
  const all = Object.values(counts).reduce((s, n) => s + n, 0);
  const pages = data ? Math.max(1, Math.ceil(data.total / (data.limit || 50))) : 1;

  return (
    <>
      <div className="d-flex flex-wrap gap-2 mb-3">
        {[['', 'All', all], ['sent', 'Sent', counts.sent || 0], ['queued', 'Queued', counts.queued || 0], ['failed', 'Failed', counts.failed || 0]].map(([v, l, n]) => (
          <button key={l} className={`btn btn-sm ${filters.status === v ? 'btn-dark' : 'btn-outline-secondary'}`} onClick={() => set('status', v)}>
            {l} <span className="ms-1" style={{ opacity: 0.7 }}>{n}</span>
          </button>
        ))}
        <select className="form-select form-select-sm" style={{ width: 210 }} value={filters.type} onChange={e => set('type', e.target.value)}>
          <option value="">All message types</option>
          {types.map(t => <option key={t.type} value={t.type}>{t.label}</option>)}
          <option value="test">Test message</option>
        </select>
        <input type="date" className="form-control form-control-sm" style={{ width: 150 }} value={filters.from} onChange={e => set('from', e.target.value)} title="From" />
        <input type="date" className="form-control form-control-sm" style={{ width: 150 }} value={filters.to} onChange={e => set('to', e.target.value)} title="To" />
        <input className="form-control form-control-sm" style={{ width: 220 }} placeholder="Name, number or reservation" value={filters.search} onChange={e => set('search', e.target.value)} />
        <button className="btn btn-sm btn-outline-secondary" onClick={load} title="Refresh"><i className="bi bi-arrow-clockwise"></i></button>
      </div>

      <div className="card">
        <div className="table-responsive">
          <table className="table table-hover mb-0 align-middle" style={{ fontSize: 13 }}>
            <thead className="table-light">
              <tr><th>When</th><th>Message</th><th>To</th><th>Reservation</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {!data && <tr><td colSpan={6} className="text-center text-muted py-4">Loading…</td></tr>}
              {data?.messages?.length === 0 && <tr><td colSpan={6} className="text-center text-muted py-4">No messages</td></tr>}
              {data?.messages?.map(m => (
                <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(m)}>
                  <td style={{ whiteSpace: 'nowrap' }}>{dayjs(m.created_at || m.createdAt).format('DD MMM, hh:mm A')}</td>
                  <td>
                    {m.label}
                    <div style={{ fontSize: 11, color: '#64748b' }}>
                      {TRIGGER[m.trigger] || m.trigger}{m.creator ? ` · ${m.creator.full_name || m.creator.username}` : ''}
                      {m.template_name ? ` · template ${m.template_name}` : ' · plain text'}
                    </div>
                  </td>
                  <td>{m.recipient_name || '-'}<div style={{ fontSize: 11, color: '#64748b' }}>{fmtPhone(m.recipient_phone)}</div></td>
                  <td>{m.reservation?.reservation_number || '-'}</td>
                  <td>
                    <Badge status={m.status} />
                    {m.error && <div style={{ fontSize: 11, color: '#b91c1c', maxWidth: 280 }} className="text-truncate" title={m.error}>{m.error}</div>}
                  </td>
                  <td className="text-end" onClick={e => e.stopPropagation()}>
                    {m.status === 'failed' && (
                      <button className="btn btn-sm btn-outline-success" disabled={busy === m.id} onClick={() => resend(m)}>
                        <i className="bi bi-arrow-repeat me-1"></i>Resend
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="card-footer d-flex justify-content-between align-items-center" style={{ fontSize: 13 }}>
            <span className="text-muted">{data.total} messages</span>
            <div className="btn-group">
              <button className="btn btn-sm btn-outline-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
              <span className="btn btn-sm btn-outline-secondary disabled">{page} / {pages}</span>
              <button className="btn btn-sm btn-outline-secondary" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</button>
            </div>
          </div>
        )}
      </div>

      <Modal show={!!open} onHide={() => setOpen(null)} centered>
        {open && (
          <>
            <Modal.Header closeButton><Modal.Title style={{ fontSize: 16 }}>{open.label}</Modal.Title></Modal.Header>
            <Modal.Body style={{ fontSize: 13 }}>
              <div className="mb-2"><Badge status={open.status} /> <span className="text-muted ms-2">{TRIGGER[open.trigger]} · {open.attempts} attempt{open.attempts === 1 ? '' : 's'}</span></div>
              <div><strong>To:</strong> {open.recipient_name || '-'} ({fmtPhone(open.recipient_phone)})</div>
              <div><strong>Created:</strong> {dayjs(open.created_at || open.createdAt).format('DD MMM YYYY, hh:mm:ss A')}</div>
              {open.sent_at && <div><strong>Sent:</strong> {dayjs(open.sent_at).format('DD MMM YYYY, hh:mm:ss A')}</div>}
              <div><strong>Sent as:</strong> {open.template_name ? `Template "${open.template_name}"` : 'Plain text'}</div>
              {open.error && <div className="alert alert-danger py-2 mt-2 mb-0">{open.error}</div>}
              {open.body && (
                <>
                  <div className="mt-3 mb-1 text-muted">Message (plain-text version)</div>
                  <pre style={{ whiteSpace: 'pre-wrap', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: 10, fontFamily: 'inherit', fontSize: 13 }}>{open.body}</pre>
                </>
              )}
            </Modal.Body>
            {open.status === 'failed' && (
              <Modal.Footer>
                <button className="btn btn-success btn-sm" disabled={busy === open.id} onClick={() => resend(open)}>
                  <i className="bi bi-arrow-repeat me-1"></i>Resend
                </button>
              </Modal.Footer>
            )}
          </>
        )}
      </Modal>
    </>
  );
}

// ─── Settings tab ──────────────────────────────────────────────────
function SettingsTab({ settings, setSettings, canEdit }) {
  const { put, post } = useApi();
  const [form, setForm] = useState(() => ({
    enabled: settings.enabled,
    auto_reply: settings.auto_reply,
    food_orders: settings.food_orders,
    food_from: settings.food_from,
    food_to: settings.food_to,
    language: settings.language,
    staff_numbers: settings.staff_numbers.join(', '),
    types: settings.types.map(t => ({ type: t.type, enabled: t.enabled, template: t.template })),
  }));
  const [saving, setSaving] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [showTpl, setShowTpl] = useState(null);

  const setType = (type, k, v) => setForm(f => ({ ...f, types: f.types.map(t => (t.type === type ? { ...t, [k]: v } : t)) }));
  const save = async () => {
    setSaving(true);
    try {
      const r = await put('/whatsapp/settings', form);
      setSettings(r.data);
      refreshWhatsAppStatus();
      toast.success('WhatsApp settings saved');
    } catch { /* toast shown */ }
    setSaving(false);
  };
  const test = async () => {
    try {
      await post('/whatsapp/test', { phone: testPhone });
      toast.success('Test queued — check the Messages tab');
    } catch { /* toast shown */ }
  };

  return (
    <>
      <div className="card mb-3">
        <div className="card-body">
          <div className="d-flex justify-content-between align-items-center flex-wrap gap-3">
            <div>
              <div className="form-check form-switch" style={{ fontSize: 16 }}>
                <input className="form-check-input" type="checkbox" id="wa-on" checked={form.enabled} disabled={!canEdit}
                  onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} />
                <label className="form-check-label fw-bold" htmlFor="wa-on">Send WhatsApp messages automatically</label>
              </div>
              <small className="text-muted">Turn off to stop every automatic message. Staff can still send by hand.</small>
              <div className="form-check form-switch mt-3" style={{ fontSize: 16 }}>
                <input className="form-check-input" type="checkbox" id="wa-auto-reply" checked={form.auto_reply} disabled={!canEdit}
                  onChange={e => setForm(f => ({ ...f, auto_reply: e.target.checked }))} />
                <label className="form-check-label fw-bold" htmlFor="wa-auto-reply">Reply to guests with a menu</label>
              </div>
              <small className="text-muted">A guest who starts a chat gets three buttons: Room service, My bill, Talk to reception. Someone writing from the website gets a welcome message instead. Common questions (check-in, check-out, location, parking, Wi-Fi, booking) are answered automatically.</small>
              <div className="form-check form-switch mt-3" style={{ fontSize: 16 }}>
                <input className="form-check-input" type="checkbox" id="wa-food" checked={form.food_orders} disabled={!canEdit || !settings.food_page_ready}
                  onChange={e => setForm(f => ({ ...f, food_orders: e.target.checked }))} />
                <label className="form-check-label fw-bold" htmlFor="wa-food">Guests can order food</label>
              </div>
              <small className="text-muted">
                {settings.food_page_ready
                  ? 'Room service sends checked-in guests a link to the restaurant menu. Needs the menu reply above. Orders appear in Restaurant.'
                  : 'Add PUBLIC_API_URL to the server settings (.env) first.'}
              </small>
              {form.food_orders && (
                <div className="d-flex align-items-center gap-2 mt-2" style={{ fontSize: 13 }}>
                  <label htmlFor="wa-food-from">Orders from</label>
                  <input id="wa-food-from" type="time" className="form-control form-control-sm" style={{ width: 120 }} value={form.food_from} disabled={!canEdit}
                    onChange={e => setForm(f => ({ ...f, food_from: e.target.value }))} />
                  <label htmlFor="wa-food-to">to</label>
                  <input id="wa-food-to" type="time" className="form-control form-control-sm" style={{ width: 120 }} value={form.food_to} disabled={!canEdit}
                    onChange={e => setForm(f => ({ ...f, food_to: e.target.value }))} />
                  <span className="text-muted">Leave both empty for all day</span>
                </div>
              )}
            </div>
            <div style={{ fontSize: 12 }} className="text-muted text-end">
              Phone number ID {settings.phone_number_id || '-'}<br />Business ID {settings.business_id || '-'}
            </div>
          </div>
          <div className="row g-3 mt-1">
            <div className="col-md-8">
              <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Staff numbers for alerts (new OTA booking; shift report if no manager has a phone)</label>
              <input className="form-control form-control-sm" value={form.staff_numbers} disabled={!canEdit} placeholder="e.g. 9876543210, 9123456780"
                onChange={e => setForm(f => ({ ...f, staff_numbers: e.target.value }))} />
            </div>
            <div className="col-md-4">
              <label className="form-label" style={{ fontSize: 12, fontWeight: 600 }}>Template language code</label>
              <input className="form-control form-control-sm" value={form.language} disabled={!canEdit} placeholder="en"
                onChange={e => setForm(f => ({ ...f, language: e.target.value }))} />
            </div>
          </div>
        </div>
      </div>

      <div className="card mb-3">
        <div className="card-header"><strong>Messages</strong></div>
        <div className="alert alert-info m-3 mb-0 py-2" style={{ fontSize: 12 }}>
          <strong>Template name</strong>: the name of the template Meta approved for this message (WhatsApp Manager → Message templates).
          With no template, the message goes as plain text, and WhatsApp only delivers that to someone who messaged the hotel in the last 24 hours.
          Click <i className="bi bi-file-text"></i> for the text to submit to Meta.
        </div>
        <div className="table-responsive">
          <table className="table mb-0 align-middle" style={{ fontSize: 13 }}>
            <thead className="table-light"><tr><th style={{ width: 60 }}>On</th><th>Message</th><th>Sent when</th><th style={{ width: 260 }}>Template name</th><th></th></tr></thead>
            <tbody>
              {settings.types.map(t => {
                const f = form.types.find(x => x.type === t.type);
                return (
                  <tr key={t.type}>
                    <td>
                      <div className="form-check form-switch m-0">
                        <input className="form-check-input" type="checkbox" checked={f.enabled} disabled={!canEdit} onChange={e => setType(t.type, 'enabled', e.target.checked)} />
                      </div>
                    </td>
                    <td>{t.label}<div style={{ fontSize: 11, color: '#64748b' }}>To {t.audience === 'guest' ? 'guest' : 'staff'}</div></td>
                    <td style={{ fontSize: 12, color: '#475569' }}>{t.when}</td>
                    <td>
                      <input className="form-control form-control-sm" value={f.template} disabled={!canEdit} placeholder="plain text"
                        onChange={e => setType(t.type, 'template', e.target.value.replace(/\s/g, '_').toLowerCase())} />
                    </td>
                    <td><button className="btn btn-sm btn-link" title="Template text to submit to Meta" onClick={() => setShowTpl(t)}><i className="bi bi-file-text"></i></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <div className="card-footer">
            <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        )}
      </div>

      {canEdit && (
        <div className="card">
          <div className="card-body">
            <strong>Send a test</strong>
            <div className="text-muted mb-2" style={{ fontSize: 12 }}>Sends Meta's ready-made "hello_world" template, which needs no approval.</div>
            <div className="d-flex gap-2" style={{ maxWidth: 420 }}>
              <input className="form-control form-control-sm" placeholder="Your mobile number" value={testPhone} onChange={e => setTestPhone(e.target.value)} />
              <button className="btn btn-success btn-sm text-nowrap" onClick={test} disabled={!testPhone.trim()}><i className="bi bi-whatsapp me-1"></i>Send test</button>
            </div>
          </div>
        </div>
      )}

      <Modal show={!!showTpl} onHide={() => setShowTpl(null)} centered size="lg">
        {showTpl && (
          <>
            <Modal.Header closeButton><Modal.Title style={{ fontSize: 16 }}>Template for “{showTpl.label}”</Modal.Title></Modal.Header>
            <Modal.Body style={{ fontSize: 13 }}>
              <ol className="ps-3">
                <li>In Meta WhatsApp Manager → Message templates → Create template, choose category <strong>Utility</strong>.</li>
                <li>Name it, for example <code>{showTpl.type}</code>, language <strong>English</strong> (code <code>{form.language || 'en'}</code>).</li>
                <li>Paste the body below. Keep the {'{{1}}'} … {'{{' + showTpl.param_count + '}}'} placeholders in this order — the PMS fills them.</li>
                <li>After Meta approves it, type the template name in this row and save.</li>
              </ol>
              <pre style={{ whiteSpace: 'pre-wrap', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: 12, fontFamily: 'inherit' }}>{showTpl.suggested}</pre>
            </Modal.Body>
            <Modal.Footer>
              <button className="btn btn-outline-secondary btn-sm" onClick={() => { navigator.clipboard?.writeText(showTpl.suggested); toast.success('Copied'); }}>
                <i className="bi bi-clipboard me-1"></i>Copy text
              </button>
            </Modal.Footer>
          </>
        )}
      </Modal>
    </>
  );
}

export default function WhatsAppPage() {
  useDocumentTitle('WhatsApp');
  const { get } = useApi();
  const { user } = useAuth();
  const canEdit = ['admin', 'manager'].includes(user?.role);
  const [tab, setTab] = useState('chats');
  const [settings, setSettings] = useState(null);

  useEffect(() => {
    get('/whatsapp/settings').then(r => setSettings(r.data)).catch(() => {});
  }, [get]);

  if (!settings) return <div className="page-content text-muted">Loading…</div>;

  return (
    <div className="page-content">
      {!settings.connected && <NotConnected />}
      {settings.connected && !settings.enabled && (
        <div className="alert alert-secondary py-2" style={{ fontSize: 13 }}>
          Automatic messages are <strong>off</strong>. {canEdit ? 'Turn them on in the Settings tab.' : 'A manager can turn them on.'}
        </div>
      )}
      <ul className="nav nav-tabs mb-3">
        <li className="nav-item"><button className={`nav-link ${tab === 'chats' ? 'active' : ''}`} onClick={() => setTab('chats')}><i className="bi bi-whatsapp me-1"></i>Chats</button></li>
        <li className="nav-item"><button className={`nav-link ${tab === 'messages' ? 'active' : ''}`} onClick={() => setTab('messages')}><i className="bi bi-send me-1"></i>Sent messages</button></li>
        <li className="nav-item"><button className={`nav-link ${tab === 'settings' ? 'active' : ''}`} onClick={() => setTab('settings')}><i className="bi bi-sliders me-1"></i>Settings</button></li>
      </ul>
      {tab === 'chats' && <ChatsTab />}
      {tab === 'messages' && <MessagesTab types={settings.types} />}
      {tab === 'settings' && <SettingsTab settings={settings} setSettings={setSettings} canEdit={canEdit} />}
    </div>
  );
}
