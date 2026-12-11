import React from 'react';
import { useMenuMaster, MenuForm, MenuTable } from '../../restaurant';

// Admin-only menu master: add items, set rates, delete. Restaurant staff
// only get the availability switch on the Restaurant page.
const MenuMasterTab = () => {
  const m = useMenuMaster();

  if (m.loading) {
    return (
      <div className="text-center py-5">
        <div className="spinner-border text-primary" role="status">
          <span className="visually-hidden">Loading...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="row g-4">
      <MenuForm
        menuForm={m.menuForm}
        setMenuForm={m.setMenuForm}
        editingMenuId={m.editingMenuId}
        handleSaveMenuItem={m.handleSaveMenuItem}
        handleCancelEdit={m.handleCancelEdit}
      />
      <MenuTable
        menuItems={m.menuItems}
        filteredMenuItems={m.filteredMenuItems}
        menuFilter={m.menuFilter}
        setMenuFilter={m.setMenuFilter}
        handleEditMenuItem={m.handleEditMenuItem}
        handleDeleteMenuItem={m.handleDeleteMenuItem}
        handleToggleAvailability={m.handleToggleAvailability}
      />
    </div>
  );
};

export default MenuMasterTab;
