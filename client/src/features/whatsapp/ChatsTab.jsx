import { useCallback, useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useApi } from '../../hooks/useApi';
import { notifyUnreadChanged } from './WhatsAppUnreadButton';

const POLL_MS = 10000;
const fmtPhone = (p) => (/^91\d{10}$/.test(p || '') ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`);
const fmtWhen = (d) => (dayjs(d).isSame(dayjs(), 'day') ? dayjs(d).format('hh:mm A') : dayjs(d).format('DD MMM'));
const TICK = {
  queued: ['bi-clock', 'Waiting to be sent'],
  sent: ['bi-check', 'Sent'],
  delivered: ['bi-check-all', 'Delivered'],
  read: ['bi-check-all text-primary', 'Read'],
  failed: ['bi-exclamation-circle-fill text-danger', 'Failed'],
};

function Bubble({ m }) {
  const out = m.direction === 'out';
  const tick = TICK[m.status];
  return (
    <div className={`d-flex mb-2 ${out ? 'justify-content-end' : ''}`}>
      <div style={{ maxWidth: '78%', background: out ? '#dcfce7' : '#ffffff', color: '#0f172a', border: '1px solid #e2e8f0', borderRadius: 10, padding: '7px 11px', fontSize: 14 }}>
        <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</div>
        <div className="text-end" style={{ fontSize: 11, color: '#64748b' }}>
          {m.by ? `${m.by} · ` : ''}{dayjs(m.at).format('DD MMM, hh:mm A')}
          {out && tick && <i className={`bi ${tick[0]} ms-1`} title={tick[1]}></i>}
        </div>
        {m.status === 'failed' && m.error && <div style={{ fontSize: 12, color: '#b91c1c' }}>{m.error}</div>}
      </div>
    </div>
  );
}

function Thread({ chat, onBack, onChanged }) {
  const { get, post } = useApi();
  const [data, setData] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const bottom = useRef(null);
  const { phone } = chat;

  const load = useCallback(async () => {
    try {
      const r = await get(`/whatsapp/chats/${phone}`, { silent: true });
      setData(r.data);
      return r.data;
    } catch { return null; }
  }, [get, phone]);

  useEffect(() => {
    const tick = () => { if (!document.hidden) load(); };
    tick();
    const t = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [load]);

  // Mark as read what is on screen, not anything that arrives later
  const lastId = data?.last_incoming_id;
  useEffect(() => {
    if (!lastId) return;
    post(`/whatsapp/chats/${phone}/read`, { up_to_id: lastId }, { silent: true })
      .then(() => { notifyUnreadChanged(); onChanged(); })
      .catch(() => {});
  }, [lastId, phone, post, onChanged]);

  const lastKey = data?.messages?.[data.messages.length - 1]?.key;
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [lastKey]);

  const canReply = data?.reply_until && dayjs(data.reply_until).isAfter(dayjs());
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await post(`/whatsapp/chats/${phone}/reply`, { text });
      setText('');
      await load();
      setTimeout(load, 2500); // pick up sent / failed
    } catch { /* toast shown; the text stays in the box */ }
    setSending(false);
  };

  return (
    <div className="card d-flex flex-column" style={{ height: '70vh', minHeight: 380 }}>
      <div className="card-header d-flex align-items-center gap-2">
        <button className="btn btn-sm btn-outline-secondary d-md-none" onClick={onBack} aria-label="Back to chats"><i className="bi bi-arrow-left"></i></button>
        <div>
          <strong>{chat.name || fmtPhone(phone)}</strong>
          <div className="text-muted" style={{ fontSize: 12 }}>
            {fmtPhone(phone)}{chat.rooms.length ? ` · In house, room ${chat.rooms.join(', ')}` : ''}{!chat.guest_id ? ' · Not in the guest list' : ''}
          </div>
        </div>
      </div>
      <div className="flex-grow-1 p-3" style={{ overflowY: 'auto', background: 'rgba(100,116,139,0.10)' }}>
        {!data && <div className="text-muted text-center">Loading…</div>}
        {data?.messages.map(m => <Bubble key={m.key} m={m} />)}
        <div ref={bottom}></div>
      </div>
      <div className="card-footer">
        {data && !canReply ? (
          <div className="text-muted" style={{ fontSize: 13 }}>
            It's been more than 24 hours since the guest wrote. WhatsApp lets you reply once they write again.
          </div>
        ) : (
          <div className="d-flex gap-2 align-items-end">
            <textarea className="form-control" rows={2} maxLength={4096} value={text} disabled={!data} placeholder="Type a reply" aria-label="Reply"
              onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
            <button className="btn btn-success" disabled={!text.trim() || sending || !data} onClick={send}>{sending ? 'Sending…' : 'Send'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ChatsTab() {
  const { get } = useApi();
  const [chats, setChats] = useState(null);
  const [failed, setFailed] = useState(false);
  const [phone, setPhone] = useState(null);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await get('/whatsapp/chats', { silent: true });
      setChats(r.data.chats);
      setFailed(false);
    } catch { setFailed(true); }
  }, [get]);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  if (!chats) return <div className="text-muted">{failed ? 'Could not load chats. Trying again…' : 'Loading…'}</div>;
  if (!chats.length) {
    return (
      <div className="card"><div className="card-body text-center text-muted py-5">
        <i className="bi bi-whatsapp fs-1"></i>
        <div className="mt-2">No guest has written yet. Messages sent to the hotel's WhatsApp number appear here.</div>
      </div></div>
    );
  }

  const q = search.trim().toLowerCase();
  const shown = chats.filter(c => !q || `${c.name || ''} ${c.phone} ${c.rooms.join(' ')}`.toLowerCase().includes(q));
  const current = chats.find(c => c.phone === phone);

  return (
    <div className="row g-3">
      <div className={`col-md-4 ${current ? 'd-none d-md-block' : ''}`}>
        <div className="card" style={{ height: '70vh', minHeight: 380 }}>
          <div className="card-header">
            <input className="form-control form-control-sm" placeholder="Name, number or room" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="list-group list-group-flush" style={{ overflowY: 'auto' }}>
            {shown.map(c => (
              <button key={c.phone} className={`list-group-item list-group-item-action ${c.phone === phone ? 'active' : ''}`} onClick={() => setPhone(c.phone)}>
                <div className="d-flex justify-content-between gap-2">
                  <span className={`text-truncate ${c.unread ? 'fw-bold' : ''}`}>{c.name || fmtPhone(c.phone)}</span>
                  <small className="text-nowrap">{fmtWhen(c.last_at)}</small>
                </div>
                <div className="d-flex justify-content-between gap-2">
                  <small className="text-truncate">{c.rooms.length ? `Room ${c.rooms.join(', ')} · ` : ''}{c.last_message}</small>
                  {c.unread > 0 && <span className="badge rounded-pill bg-success">{c.unread}</span>}
                </div>
              </button>
            ))}
            {!shown.length && <div className="text-muted text-center py-4">No match</div>}
          </div>
        </div>
      </div>
      <div className={`col-md-8 ${current ? '' : 'd-none d-md-block'}`}>
        {current
          ? <Thread key={current.phone} chat={current} onBack={() => setPhone(null)} onChanged={load} />
          : <div className="card" style={{ height: '70vh', minHeight: 380 }}><div className="card-body d-flex align-items-center justify-content-center text-muted">Choose a chat</div></div>}
      </div>
    </div>
  );
}
