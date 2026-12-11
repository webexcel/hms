import React from 'react';
import FormModal from '../../../components/organisms/FormModal';
import { capitalize } from '../../../utils/formatters';

// Add + Edit user (editingUserId set = edit mode)
export default function AddUserModal({
  showUserModal, setShowUserModal,
  userForm, setUserForm,
  handleSaveUser, roles,
  editingUserId, savingUser,
}) {
  const isEdit = !!editingUserId;
  const set = (field) => (e) => setUserForm({ ...userForm, [field]: e.target.value });

  return (
    <FormModal
      show={showUserModal}
      onHide={() => setShowUserModal(false)}
      title={isEdit ? 'Edit User' : 'Add User'}
      submitLabel={isEdit ? 'Save Changes' : 'Create User'}
      loading={savingUser}
      onSubmit={handleSaveUser}
    >
      <div className="row g-3">
        <div className="col-md-6">
          <label className="form-label">Full Name *</label>
          <input type="text" className="form-control" value={userForm.full_name} onChange={set('full_name')} required />
        </div>
        <div className="col-md-6">
          <label className="form-label">Username *</label>
          <input type="text" className="form-control" value={userForm.username} onChange={set('username')}
            autoComplete="off" required />
          <div className="form-text">Used to log in</div>
        </div>
        <div className="col-md-6">
          <label className="form-label">Email</label>
          <input type="email" className="form-control" value={userForm.email} onChange={set('email')} />
        </div>
        <div className="col-md-6">
          <label className="form-label">Phone</label>
          <input type="tel" className="form-control" value={userForm.phone || ''} onChange={set('phone')} />
        </div>
        <div className="col-md-6">
          <label className="form-label">Role *</label>
          <select className="form-select" value={userForm.role} onChange={set('role')} required>
            {roles.map(r => (
              <option key={r} value={r}>{capitalize(r.replace('_', ' '))}</option>
            ))}
          </select>
        </div>
        <div className="col-md-6">
          <label className="form-label">{isEdit ? 'New Password' : 'Password *'}</label>
          <input type="password" className="form-control" value={userForm.password} onChange={set('password')}
            autoComplete="new-password" required={!isEdit}
            placeholder={isEdit ? 'Leave blank to keep current' : ''} />
          <div className="form-text">Min 8 characters, with upper case, lower case and a number</div>
        </div>
      </div>
    </FormModal>
  );
}
