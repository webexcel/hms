import { useState, useEffect, useCallback } from 'react';
import { useApi } from '../../../hooks/useApi';
import toast from 'react-hot-toast';

export const INITIAL_MENU_FORM = {
  name: '',
  category: 'main_course',
  price: '',
  is_veg: true,
  description: '',
};

// Full menu master (add / edit rate / delete) — admin only, used in Settings.
export function useMenuMaster() {
  const [menuItems, setMenuItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [menuForm, setMenuForm] = useState(INITIAL_MENU_FORM);
  const [editingMenuId, setEditingMenuId] = useState(null);
  const [menuFilter, setMenuFilter] = useState('all');

  const api = useApi();

  const fetchMenu = useCallback(async () => {
    try {
      const res = await api.get('/restaurant/menu');
      setMenuItems(res.data?.data || res.data || []);
    } catch {
      toast.error('Failed to load menu');
    } finally {
      setLoading(false);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fetchMenu(); }, [fetchMenu]);

  const handleSaveMenuItem = async () => {
    if (!menuForm.name || !menuForm.price || !menuForm.category) {
      toast.error('Name, category and price are required');
      return;
    }
    try {
      if (editingMenuId) {
        await api.put(`/restaurant/menu/${editingMenuId}`, menuForm);
        toast.success('Menu item updated');
      } else {
        await api.post('/restaurant/menu', menuForm);
        toast.success('Menu item added');
      }
      setMenuForm(INITIAL_MENU_FORM);
      setEditingMenuId(null);
      fetchMenu();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to save menu item');
    }
  };

  const handleEditMenuItem = (item) => {
    setMenuForm({
      name: item.name,
      category: item.category,
      price: item.price,
      is_veg: item.is_veg,
      description: item.description || '',
    });
    setEditingMenuId(item.id);
  };

  const handleCancelEdit = () => {
    setEditingMenuId(null);
    setMenuForm(INITIAL_MENU_FORM);
  };

  const handleDeleteMenuItem = async (id) => {
    if (!window.confirm('Delete this menu item?')) return;
    try {
      await api.del(`/restaurant/menu/${id}`);
      toast.success('Menu item deleted');
      fetchMenu();
    } catch {
      toast.error('Failed to delete menu item');
    }
  };

  const handleToggleAvailability = async (itemId, currentStatus) => {
    try {
      await api.put(`/restaurant/menu/${itemId}/availability`, { is_available: !currentStatus });
      toast.success('Availability updated');
      fetchMenu();
    } catch {
      toast.error('Failed to update availability');
    }
  };

  const filteredMenuItems =
    menuFilter === 'all' ? menuItems : menuItems.filter((m) => m.category === menuFilter);

  return {
    loading,
    menuItems,
    filteredMenuItems,
    menuFilter,
    setMenuFilter,
    menuForm,
    setMenuForm,
    editingMenuId,
    handleSaveMenuItem,
    handleEditMenuItem,
    handleCancelEdit,
    handleDeleteMenuItem,
    handleToggleAvailability,
  };
}
