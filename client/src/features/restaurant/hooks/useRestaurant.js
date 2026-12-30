import { useState, useEffect, useCallback } from 'react';
import { now } from '../../../utils/clock';
import { useApi } from '../../../hooks/useApi';
import { capitalize } from '../../../utils/formatters';
import toast from 'react-hot-toast';
import { GUEST_ORDERS_CHANGED, recheckGuestOrders } from '../components/GuestOrdersButton';

const INITIAL_ORDER_FORM = {
  room_id: '',
  items: [{ menu_item_id: '', quantity: 1 }],
  guest_name: '',
};

// Every category the menu_items table allows: an item in a category missing here cannot be ordered
export const CATEGORIES = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'starters', label: 'Starters' },
  { value: 'soups', label: 'Soups' },
  { value: 'salads', label: 'Salads' },
  { value: 'main_course', label: 'Main Course' },
  { value: 'rice_biryani', label: 'Rice & Biryani' },
  { value: 'indian_breads', label: 'Indian Breads' },
  { value: 'indian_curries', label: 'Indian Curries' },
  { value: 'gravy', label: 'Gravy' },
  { value: 'chinese', label: 'Chinese' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snacks', label: 'Snacks' },
  { value: 'evening_snacks', label: 'Evening Snacks' },
  { value: 'desserts', label: 'Desserts' },
  { value: 'juices_shakes', label: 'Juices & Shakes' },
  { value: 'hot_beverages', label: 'Hot Beverages' },
  { value: 'beverages', label: 'Beverages' },
];

export function useRestaurant() {
  const [orders, setOrders] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [stats, setStats] = useState({ totalOrders: 0, totalPosted: 0, pendingOrders: 0 });
  const [loading, setLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState('all');
  const [activeTab, setActiveTab] = useState(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    return ['orders', 'bills', 'menu'].includes(t) ? t : 'orders';
  });

  const [orderForm, setOrderForm] = useState(INITIAL_ORDER_FORM);
  // Orders without a room are walk-in bills: they must be paid with a mode so Format A counts them
  const [walkInPaymentMethod, setWalkInPaymentMethod] = useState('cash');

  const [menuFilter, setMenuFilter] = useState('all');

  const api = useApi();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [ordersRes, menuRes, roomsRes] = await Promise.all([
        api.get('/restaurant/orders'),
        api.get('/restaurant/menu'),
        api.get('/rooms?status=occupied&limit=100'),
      ]);
      const ordersList = ordersRes.data?.data || ordersRes.data || [];
      setOrders(ordersList);
      setMenuItems(menuRes.data?.data || menuRes.data || []);
      setRooms(roomsRes.data?.data || roomsRes.data || []);

      const todayOrders = ordersList.filter((o) => {
        const orderDate = new Date(o.created_at || o.createdAt).toDateString();
        return orderDate === now().toDateString();
      });
      const revenue = todayOrders.reduce((sum, o) => sum + (parseFloat(o.total) || 0), 0);
      const active = ordersList.filter((o) => o.status === 'pending');

      setStats({
        totalOrders: todayOrders.length,
        totalPosted: revenue,
        pendingOrders: active.length,
      });
    } catch {
      toast.error('Failed to load restaurant data');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchData();
  }, []);

  // A guest ordered from WhatsApp: refresh the list only, so an order being typed is not disturbed
  useEffect(() => {
    const refresh = () => {
      api.get('/restaurant/orders').then((res) => {
        const list = res.data?.data || res.data || [];
        setOrders(list);
        setStats((s) => ({ ...s, pendingOrders: list.filter((o) => o.status === 'pending').length }));
      }).catch(() => {});
    };
    window.addEventListener(GUEST_ORDERS_CHANGED, refresh);
    return () => window.removeEventListener(GUEST_ORDERS_CHANGED, refresh);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Order Form Handlers ----

  const handleRoomChange = (e) => {
    const roomId = e.target.value;
    const room = rooms.find((r) => String(r.id) === roomId);
    setOrderForm({ ...orderForm, room_id: roomId, guest_name: room?.guest_name || '' });
  };

  const handleAddItem = () => {
    setOrderForm({
      ...orderForm,
      items: [...orderForm.items, { menu_item_id: '', quantity: 1 }],
    });
  };

  const handleRemoveItem = (index) => {
    if (orderForm.items.length <= 1) return;
    setOrderForm({
      ...orderForm,
      items: orderForm.items.filter((_, i) => i !== index),
    });
  };

  const handleItemChange = (index, field, value) => {
    const updated = [...orderForm.items];
    updated[index] = { ...updated[index], [field]: value };
    setOrderForm({ ...orderForm, items: updated });
  };

  // Click-to-add: tap a menu item to add or increment in cart
  const handleAddMenuItemToCart = (menuItemId) => {
    const existing = orderForm.items.find(i => String(i.menu_item_id) === String(menuItemId));
    let items;
    if (existing) {
      items = orderForm.items.map(i => String(i.menu_item_id) === String(menuItemId)
        ? { ...i, quantity: (parseInt(i.quantity) || 0) + 1 }
        : i);
    } else {
      const emptyIdx = orderForm.items.findIndex(i => !i.menu_item_id);
      if (emptyIdx >= 0) {
        items = orderForm.items.map((i, idx) => idx === emptyIdx ? { menu_item_id: menuItemId, quantity: 1 } : i);
      } else {
        items = [...orderForm.items, { menu_item_id: menuItemId, quantity: 1 }];
      }
    }
    setOrderForm({ ...orderForm, items });
  };

  const handleDecrementItem = (menuItemId) => {
    const items = orderForm.items
      .map(i => String(i.menu_item_id) === String(menuItemId)
        ? { ...i, quantity: (parseInt(i.quantity) || 0) - 1 }
        : i)
      .filter(i => !i.menu_item_id || parseInt(i.quantity) > 0);
    setOrderForm({ ...orderForm, items: items.length ? items : [{ menu_item_id: '', quantity: 1 }] });
  };

  const getItemPrice = (menuItemId) => {
    const mi = menuItems.find((m) => String(m.id) === String(menuItemId));
    return mi ? parseFloat(mi.price) : 0;
  };

  const calculateSubtotal = () => {
    return orderForm.items.reduce((sum, item) => {
      return sum + getItemPrice(item.menu_item_id) * (parseInt(item.quantity) || 0);
    }, 0);
  };

  const calculateGST = () => 0;
  const calculateTotal = () => calculateSubtotal();

  const isFormValid = () => {
    return orderForm.items.some((item) => item.menu_item_id && (parseInt(item.quantity) || 0) > 0);
  };

  const handlePlaceOrder = async () => {
    if (!isFormValid()) {
      toast.error('Please fill in all required fields');
      return;
    }
    try {
      const validItems = orderForm.items.filter(
        (item) => item.menu_item_id && (parseInt(item.quantity) || 0) > 0
      );
      const isWalkIn = !orderForm.room_id;
      const res = await api.post('/restaurant/orders', {
        room_id: orderForm.room_id || null,
        order_type: isWalkIn ? 'dine_in' : 'room_service',
        items: validItems.map((item) => ({
          menu_item_id: parseInt(item.menu_item_id),
          quantity: parseInt(item.quantity),
        })),
      });
      if (isWalkIn) {
        // Walk-in (no room): record the payment with its mode right away
        const orderId = res.data?.data?.id || res.data?.id;
        if (orderId) {
          await api.put(`/restaurant/orders/${orderId}/pay`, { payment_method: walkInPaymentMethod });
          toast.success(`Walk-in bill placed & paid (${walkInPaymentMethod.toUpperCase()})`);
        } else {
          toast.success('Order placed — mark it paid in Walk-in Bills');
        }
      } else {
        toast.success('Order placed successfully!');
      }
      setOrderForm(INITIAL_ORDER_FORM);
      fetchData();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to place order');
    }
  };

  // Walk-in (no room) order: record payment with its mode so Format A counts it
  const handlePayWalkIn = async (orderId, method) => {
    try {
      await api.put(`/restaurant/orders/${orderId}/pay`, { payment_method: method });
      toast.success(`Marked paid (${method.toUpperCase()})`);
      fetchData();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to record payment');
    }
  };

  // Admin only: cancel a bill/receipt, including paid or posted-to-room ones
  const handleCancelOrder = async (order) => {
    const label = `${order.order_number || 'order'} (₹${Math.round(parseFloat(order.total) || 0).toLocaleString('en-IN')})`;
    const extra = order.payment_status === 'paid'
      ? `\nThe ${String(order.payment_method || 'cash').toUpperCase()} payment will be removed from Cash Ledger / Shift Handover — return the money to the customer if needed.`
      : order.posted_to_room ? '\nThe charge will be removed from the room bill.' : '';
    const reason = window.prompt(`Cancel ${label}?${extra}\n\nReason for cancelling:`);
    if (reason === null) return;
    if (!reason.trim()) { toast.error('Please enter a reason'); return; }
    try {
      const res = await api.put(`/restaurant/orders/${order.id}/cancel`, { reason: reason.trim() });
      toast.success(res.data?.message || 'Bill cancelled');
      fetchData();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to cancel bill');
    }
  };

  const handlePostToRoom = async (orderId) => {
    try {
      await api.put(`/restaurant/orders/${orderId}/post-to-room`);
      toast.success('Order posted to room billing!');
      fetchData();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to post order to room');
    }
  };

  const handleUpdateOrderStatus = async (orderId, status) => {
    try {
      await api.put(`/restaurant/orders/${orderId}/status`, { status });
      toast.success(`Order status updated to ${capitalize(status)}`);
      fetchData();
      recheckGuestOrders();
    } catch {
      toast.error('Failed to update order status');
    }
  };

  // ---- Menu Master Handlers ----

  const handleToggleAvailability = async (itemId, currentStatus) => {
    try {
      await api.put(`/restaurant/menu/${itemId}/availability`, { is_available: !currentStatus });
      toast.success('Availability updated');
      fetchData();
    } catch {
      toast.error('Failed to update availability');
    }
  };

  // ---- Derived Data ----

  const filteredOrders =
    activeFilter === 'all' ? orders : orders.filter((o) => o.status === activeFilter);

  const filteredMenuItems =
    menuFilter === 'all' ? menuItems : menuItems.filter((m) => m.category === menuFilter);

  const availableMenuItems = menuItems.filter((m) => m.is_available);
  const menuByCategory = CATEGORIES.reduce((acc, cat) => {
    const items = availableMenuItems.filter((m) => m.category === cat.value);
    if (items.length > 0) acc.push({ ...cat, items });
    return acc;
  }, []);

  return {
    // State
    loading,
    stats,
    activeTab,
    setActiveTab,
    activeFilter,
    setActiveFilter,
    menuFilter,
    setMenuFilter,
    orderForm,
    rooms,
    menuItems,
    filteredOrders,
    filteredMenuItems,
    menuByCategory,

    // Order handlers
    handleRoomChange,
    handleAddItem,
    handleRemoveItem,
    handleItemChange,
    handleAddMenuItemToCart,
    handleDecrementItem,
    getItemPrice,
    calculateSubtotal,
    calculateGST,
    calculateTotal,
    isFormValid,
    handlePlaceOrder,
    walkInPaymentMethod,
    setWalkInPaymentMethod,
    handlePostToRoom,
    handlePayWalkIn,
    handleCancelOrder,
    handleUpdateOrderStatus,
    fetchData,

    // Menu handlers
    handleToggleAvailability,
  };
}
