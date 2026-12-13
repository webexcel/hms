import { useState, useEffect } from 'react';
import { Modal } from 'react-bootstrap';
import toast from 'react-hot-toast';
import { useApi } from '../../../hooks/useApi';

/** Admin: hall name, capacity, GST, session rates and the extras list. */
export default function BanquetSettingsModal({ show, onHide, config, onSaved }) {
  const { put } = useApi();
  const [c, setC] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (show && config) setC(JSON.parse(JSON.stringify(config))); }, [show, config]);
  if (!c) return null;

  const setSession = (i, k, v) => setC({ ...c, sessions: c.sessions.map((s, j) => (j === i ? { ...s, [k]: v } : s)) });
  const setExtra = (i, k, v) => setC({ ...c, extras: c.extras.map((e, j) => (j === i ? { ...e, [k]: v } : e)) });

  const save = async () => {
    try {
      setSaving(true);
      const res = await put('/banquet/config', c, { silent: true });
      toast.success(res.data?.message || 'Saved');
      onSaved?.(res.data?.config);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal show={show} onHide={onHide} centered size="lg">
      <Modal.Header closeButton><Modal.Title as="h5"><i className="bi bi-gear me-2"></i>Banquet Hall Settings</Modal.Title></Modal.Header>
      <Modal.Body>
        <div className="row g-2 mb-3">
          <div className="col-md-5">
            <label className="form-label small fw-semibold">Hall Name</label>
            <input className="form-control" value={c.hall_name} onChange={e => setC({ ...c, hall_name: e.target.value })} />
          </div>
          <div className="col-md-3">
            <label className="form-label small fw-semibold">Capacity (guests)</label>
            <input type="number" className="form-control" value={c.capacity} onChange={e => setC({ ...c, capacity: e.target.value })} />
          </div>
          <div className="col-md-2">
            <label className="form-label small fw-semibold">GST %</label>
            <input type="number" className="form-control" value={c.gst_rate} onChange={e => setC({ ...c, gst_rate: e.target.value })} />
          </div>
          <div className="col-md-2">
            <label className="form-label small fw-semibold">SAC Code</label>
            <input className="form-control" value={c.sac_code} onChange={e => setC({ ...c, sac_code: e.target.value })} />
          </div>
        </div>

        <h6 className="fw-semibold">Sessions <small className="text-muted fw-normal">(hall rent, before GST)</small></h6>
        <table className="table table-sm align-middle">
          <thead><tr className="small text-muted"><th>Name</th><th>Time</th><th style={{ width: 130 }}>Rate ₹</th><th className="text-center" title="Blocks every other session that day">Whole day</th><th></th></tr></thead>
          <tbody>
            {c.sessions.map((s, i) => (
              <tr key={i}>
                <td><input className="form-control form-control-sm" value={s.label} onChange={e => setSession(i, 'label', e.target.value)} /></td>
                <td><input className="form-control form-control-sm" value={s.time} placeholder="9 AM - 1 PM" onChange={e => setSession(i, 'time', e.target.value)} /></td>
                <td><input type="number" className="form-control form-control-sm" value={s.rate} onChange={e => setSession(i, 'rate', e.target.value)} /></td>
                <td className="text-center"><input type="checkbox" className="form-check-input" checked={!!s.full_day} onChange={e => setSession(i, 'full_day', e.target.checked)} /></td>
                <td><button className="btn btn-sm btn-link text-danger p-0" onClick={() => setC({ ...c, sessions: c.sessions.filter((_, j) => j !== i) })}><i className="bi bi-trash"></i></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn btn-sm btn-outline-secondary mb-3" onClick={() => setC({ ...c, sessions: [...c.sessions, { label: '', time: '', rate: '' }] })}><i className="bi bi-plus me-1"></i>Add session</button>
        <div className="small text-muted mb-3">Renaming a session keeps old bookings, but they will show the old name. Bookings already made keep their price.</div>

        <h6 className="fw-semibold">Extras <small className="text-muted fw-normal">(decoration, sound, projector... before GST)</small></h6>
        <table className="table table-sm align-middle">
          <tbody>
            {c.extras.map((e, i) => (
              <tr key={i}>
                <td><input className="form-control form-control-sm" value={e.name} onChange={ev => setExtra(i, 'name', ev.target.value)} /></td>
                <td style={{ width: 130 }}><input type="number" className="form-control form-control-sm" value={e.rate} onChange={ev => setExtra(i, 'rate', ev.target.value)} /></td>
                <td style={{ width: 30 }}><button className="btn btn-sm btn-link text-danger p-0" onClick={() => setC({ ...c, extras: c.extras.filter((_, j) => j !== i) })}><i className="bi bi-trash"></i></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn btn-sm btn-outline-secondary" onClick={() => setC({ ...c, extras: [...c.extras, { name: '', rate: '' }] })}><i className="bi bi-plus me-1"></i>Add extra</button>
      </Modal.Body>
      <Modal.Footer>
        <button className="btn btn-outline-secondary" onClick={onHide}>Close</button>
        <button className="btn btn-primary" disabled={saving} onClick={save}>Save</button>
      </Modal.Footer>
    </Modal>
  );
}
