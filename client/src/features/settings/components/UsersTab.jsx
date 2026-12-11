import React from 'react';
import { capitalize } from '../../../utils/formatters';
import { useAuth } from '../../../context/AuthContext';

export default function UsersTab({
  users, openAddUser, openEditUser,
  toggleUserActive, getRoleBadgeClass,
  roleDescriptions,
}) {
  const { user: me } = useAuth();
  return (
    <div className="tab-pane fade show active" id="users">
      <div className="card mb-4">
        <div className="card-header d-flex justify-content-between align-items-center">
          <h5 className="mb-0"><i className="bi bi-people me-2"></i>System Users</h5>
          <button
            className="btn btn-primary btn-sm"
            onClick={openAddUser}
          >
            <i className="bi bi-plus-lg me-1"></i>Add User
          </button>
        </div>
        <div className="card-body p-0">
          <div className="table-responsive">
            <table className="table table-hover mb-0">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Username</th>
                  <th>Contact</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.length > 0 ? users.map(u => (
                  <tr key={u.id} style={{ opacity: u.is_active ? 1 : 0.55 }}>
                    <td>
                      <div className="d-flex align-items-center gap-2">
                        <div className={`user-avatar-sm ${getRoleBadgeClass(u.role)}`}>
                          {(u.full_name || u.username || '?').charAt(0).toUpperCase()}
                        </div>
                        <strong>{u.full_name || u.username}</strong>
                        {me?.id === u.id && <span className="badge bg-light text-dark border">You</span>}
                      </div>
                    </td>
                    <td><code>{u.username}</code></td>
                    <td style={{ fontSize: 13 }}>
                      <div>{u.email || '-'}</div>
                      {u.phone && <div className="text-muted">{u.phone}</div>}
                    </td>
                    <td>
                      <span className={`badge ${getRoleBadgeClass(u.role)}`}>
                        {capitalize(u.role?.replace('_', ' '))}
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${u.is_active ? 'bg-success' : 'bg-secondary'}`}>
                        {u.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn btn-sm btn-outline-primary me-1" title="Edit user / reset password"
                        onClick={() => openEditUser(u)}>
                        <i className="bi bi-pencil"></i>
                      </button>
                      {me?.id !== u.id && (
                        u.is_active ? (
                          <button className="btn btn-sm btn-outline-danger" title="Deactivate (block login)"
                            onClick={() => toggleUserActive(u)}>
                            <i className="bi bi-person-x"></i>
                          </button>
                        ) : (
                          <button className="btn btn-sm btn-outline-success" title="Activate (allow login)"
                            onClick={() => toggleUserActive(u)}>
                            <i className="bi bi-person-check"></i>
                          </button>
                        )
                      )}
                    </td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan="6" className="text-center text-muted">No users found</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Roles */}
      <div className="card">
        <div className="card-header">
          <h5 className="mb-0"><i className="bi bi-shield-lock me-2"></i>User Roles</h5>
        </div>
        <div className="card-body">
          <div className="row g-3">
            {Object.entries(roleDescriptions).map(([key, role]) => {
              const count = users.filter(u => u.role === key).length;
              return (
                <div key={key} className="col-md-6">
                  <div className="role-card">
                    <div className="role-header">
                      <h6><i className={`bi bi-shield-fill ${role.icon} me-2`}></i>{role.label}</h6>
                      <span className="badge bg-light text-dark">{count} user{count !== 1 ? 's' : ''}</span>
                    </div>
                    <p className="text-muted small mb-0">{role.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
