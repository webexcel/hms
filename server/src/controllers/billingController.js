const clock = require('../utils/clock');
const { Op } = require('sequelize');
const PDFDocument = require('pdfkit');
const { getRoomGstRate, getGstRateByItemType, calculateGst, getHsnCode } = require('../utils/gst');
const { recalculateBillingTotals, derivePaymentStatus } = require('../utils/billingUtils');
const { getPagination, getPagingData } = require('../utils/pagination');
const waNotifier = require('../services/whatsapp/hotelNotifier');

// Convert number to Indian currency words
function numberToWords(num) {
  if (num === 0) return 'Zero Only';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function twoDigits(n) {
    if (n < 20) return ones[n];
    return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
  }

  function threeDigits(n) {
    if (n >= 100) return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + twoDigits(n % 100) : '');
    return twoDigits(n);
  }

  const rupees = Math.floor(num);
  const paise = Math.round((num - rupees) * 100);
  let result = '';

  if (rupees >= 10000000) {
    result += threeDigits(Math.floor(rupees / 10000000)) + ' Crore ';
    num = rupees % 10000000;
  } else { num = rupees; }
  if (num >= 100000) {
    result += twoDigits(Math.floor(num / 100000)) + ' Lakh ';
    num = num % 100000;
  }
  if (num >= 1000) {
    result += twoDigits(Math.floor(num / 1000)) + ' Thousand ';
    num = num % 1000;
  }
  if (num > 0) {
    result += threeDigits(num);
  }

  result = 'Indian Rupees ' + result.trim();
  if (paise > 0) {
    result += ' and ' + twoDigits(paise) + ' Paise';
  }
  result += ' Only';
  return result;
}

// GET / - List billings with filters and pagination
const list = async (req, res, next) => {
  try {
    const { Billing, Guest, Reservation, Room } = req.db;
    const { payment_status, status, start_date, end_date, page, size, limit: limitParam, search, active_only } = req.query;
    const { limit, offset } = getPagination(page, size || limitParam);

    const where = {};

    const statusFilter = payment_status || status;
    if (statusFilter) {
      where.payment_status = statusFilter;
    }

    if (start_date || end_date) {
      where.created_at = {};
      if (start_date) {
        where.created_at[Op.gte] = new Date(start_date);
      }
      if (end_date) {
        where.created_at[Op.lte] = new Date(end_date);
      }
    }

    const guestWhere = {};
    const reservationWhere = {};
    const roomWhere = {};

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      where[Op.or] = [
        { invoice_number: { [Op.like]: term } },
        { '$guest.first_name$': { [Op.like]: term } },
        { '$guest.last_name$': { [Op.like]: term } },
        { '$guest.phone$': { [Op.like]: term } },
        { '$guest.email$': { [Op.like]: term } },
        { '$reservation.reservation_number$': { [Op.like]: term } },
        { '$reservation.room.room_number$': { [Op.like]: term } },
      ];
    }

    const data = await Billing.findAndCountAll({
      where,
      limit,
      offset,
      include: [
        { model: Guest, as: 'guest', where: Object.keys(guestWhere).length ? guestWhere : undefined, required: false },
        { model: Reservation, as: 'reservation',
          attributes: ['id', 'group_id', 'room_id', 'reservation_number', 'check_in_date', 'check_out_date', 'status', 'source', 'ota_payment'],
          where: Object.keys(reservationWhere).length ? reservationWhere : undefined,
          required: false,
          include: [{ model: Room, as: 'room', attributes: ['id', 'room_number', 'room_type'], where: Object.keys(roomWhere).length ? roomWhere : undefined, required: false }] },
      ],
      order: [
        [{ model: Reservation, as: 'reservation' }, { model: Room, as: 'room' }, 'room_number', 'ASC'],
        ['created_at', 'DESC'],
      ],
      distinct: true,
      subQuery: false,
    });

    const response = getPagingData(data, page, limit);
    // Provide flat aliases for clients that read totalPages/billings at the top level
    response.billings = response.data;
    response.totalPages = response.pagination.totalPages;
    response.total = response.pagination.total;
    res.json(response);
  } catch (error) {
    next(error);
  }
};

// POST / - Create billing
const create = async (req, res, next) => {
  try {
    const { Billing } = req.db;
    const invoiceNumber = 'INV-' + Date.now();

    const billing = await Billing.create({
      ...req.body,
      invoice_number: invoiceNumber,
      subtotal: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      grand_total: 0,
      paid_amount: 0,
      balance_due: 0,
      payment_status: 'unpaid'
    });

    res.status(201).json(billing);
  } catch (error) {
    next(error);
  }
};

// GET /:id - Get billing by ID with associations
const getById = async (req, res, next) => {
  try {
    const { Billing, BillingItem, Payment, Guest, Reservation, Room, ShiftHandover } = req.db;
    const billing = await Billing.findByPk(req.params.id, {
      include: [
        { model: BillingItem, as: 'items' },
        { model: Payment, as: 'payments' },
        { model: Guest, as: 'guest' },
        {
          model: Reservation,
          as: 'reservation',
          include: [{ model: Room, as: 'room' }]
        }
      ]
    });

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    // Mark each payment with a `locked` flag if a shift handover was saved after it
    const result = billing.toJSON();
    if (result.payments && result.payments.length > 0) {
      const handovers = await ShiftHandover.findAll({
        where: { report_number: { [Op.like]: 'FA-%' } },
        attributes: ['created_at', 'report_number'],
        order: [['created_at', 'ASC']],
        raw: true,
      });
      result.payments = result.payments.map(p => {
        const pTime = new Date(p.created_at || p.createdAt);
        const locking = handovers.find(h => new Date(h.created_at) > pTime);
        return { ...p, locked: !!locking, locked_by: locking?.report_number || null };
      });
    }

    res.json(result);
  } catch (error) {
    next(error);
  }
};

// POST /:id/items - Add billing item
const addItem = async (req, res, next) => {
  try {
    const { Billing, BillingItem } = req.db;
    const billing = await Billing.findByPk(req.params.id);

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const { description, amount, quantity, item_type } = req.body;

    // Enforce extra bed limit per room
    if (item_type === 'service' && description && description.toLowerCase().includes('extra bed')) {
      const { Reservation, Room } = req.db;
      const reservation = await Reservation.findOne({ where: { id: billing.reservation_id } });
      if (reservation) {
        const room = await Room.findByPk(reservation.room_id);
        const maxExtraBeds = room?.max_extra_beds || 1;
        const existingExtraBeds = await BillingItem.count({
          where: {
            billing_id: billing.id,
            item_type: 'service',
            description: { [Op.like]: '%Extra Bed%' },
          },
        });
        if (existingExtraBeds >= maxExtraBeds) {
          return res.status(400).json({ message: `Maximum extra beds (${maxExtraBeds}) already added for this room` });
        }
      }
    }

    const totalAmount = (parseFloat(amount) || 0) * (parseInt(quantity) || 1);
    const gstRate = getGstRateByItemType(item_type || 'room_charge', totalAmount);
    const gstResult = calculateGst(totalAmount, gstRate);
    const hsnCode = getHsnCode(item_type || 'room_charge');

    const item = await BillingItem.create({
      billing_id: billing.id,
      description,
      amount: totalAmount,
      quantity: quantity || 1,
      unit_price: parseFloat(amount) || 0,
      item_type: item_type || 'room',
      gst_rate: gstRate,
      gst_amount: gstResult.totalGst,
      hsn_code: hsnCode,
      date: clock.now(),
    });

    await recalculateBillingTotals(billing, BillingItem);

    const updatedBilling = await Billing.findByPk(billing.id, {
      include: [{ model: BillingItem, as: 'items' }]
    });

    res.status(201).json(updatedBilling);
  } catch (error) {
    next(error);
  }
};

// DELETE /:id/items/:itemId - Remove billing item
const removeItem = async (req, res, next) => {
  try {
    const { Billing, BillingItem } = req.db;
    const billing = await Billing.findByPk(req.params.id);

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const item = await BillingItem.findOne({
      where: { id: req.params.itemId, billing_id: billing.id }
    });

    if (!item) {
      return res.status(404).json({ message: 'Billing item not found' });
    }

    await item.destroy();
    await recalculateBillingTotals(billing, BillingItem);

    const updatedBilling = await Billing.findByPk(billing.id, {
      include: [{ model: BillingItem, as: 'items' }]
    });

    res.json(updatedBilling);
  } catch (error) {
    next(error);
  }
};

// PUT /:id/items/:itemId - Update a billing item (amount/qty/description) and recalc totals
const updateItem = async (req, res, next) => {
  try {
    const { Billing, BillingItem } = req.db;
    const billing = await Billing.findByPk(req.params.id);
    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const item = await BillingItem.findOne({
      where: { id: req.params.itemId, billing_id: billing.id }
    });
    if (!item) {
      return res.status(404).json({ message: 'Billing item not found' });
    }

    const { description, amount, quantity } = req.body;

    const newQty = quantity != null ? Math.max(1, parseInt(quantity) || 1) : (item.quantity || 1);
    const newUnitPrice = amount != null ? Math.max(0, parseFloat(amount) || 0) : parseFloat(item.unit_price) || 0;
    const newAmount = newUnitPrice * newQty;
    const gstRate = parseFloat(item.gst_rate) || 0;
    const gstResult = calculateGst(newAmount, gstRate);

    await item.update({
      description: description != null ? description : item.description,
      quantity: newQty,
      unit_price: newUnitPrice,
      amount: newAmount,
      gst_amount: gstResult.totalGst,
    });

    await recalculateBillingTotals(billing, BillingItem);

    const updatedBilling = await Billing.findByPk(billing.id, {
      include: [{ model: BillingItem, as: 'items' }]
    });
    res.json(updatedBilling);
  } catch (error) {
    next(error);
  }
};

// POST /:id/payments - Record payment
const recordPayment = async (req, res, next) => {
  try {
    const { Billing, Payment, Guest } = req.db;
    const billing = await Billing.findByPk(req.params.id);

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const amount = parseFloat(req.body.amount);
    if (!amount || amount <= 0) {
      return res.status(400).json({ message: 'Amount must be greater than zero' });
    }

    const isRefund = req.body.payment_type === 'refund';

    if (isRefund) {
      // Refund validations
      const refundableAmount = Math.abs(Math.min(0, parseFloat(billing.balance_due) || 0));
      const paidAmount = parseFloat(billing.paid_amount) || 0;
      const maxRefund = refundableAmount > 0 ? refundableAmount : paidAmount;
      if (amount > maxRefund) {
        return res.status(400).json({
          message: `Refund amount (${amount}) exceeds refundable amount (${maxRefund})`,
        });
      }
      if (paidAmount <= 0) {
        return res.status(400).json({ message: 'No payments to refund' });
      }
    }

    if (!isRefund) {
      // Normal payment validations
      const currentBalance = parseFloat(billing.balance_due || billing.grand_total || 0);
      if (amount > currentBalance && currentBalance > 0) {
        return res.status(400).json({
          message: `Payment amount (${amount}) exceeds balance due (${currentBalance})`,
        });
      }

      if (billing.payment_status === 'paid') {
        return res.status(400).json({ message: 'This bill is already fully paid' });
      }
    }

    const payment = await Payment.create({
      billing_id: billing.id,
      ...req.body,
      amount,
      payment_type: isRefund ? 'refund' : 'payment',
    });

    let paidAmount, grandTotal, balanceDue;
    if (isRefund) {
      // Refund: reduce paid amount
      paidAmount = Math.max(0, parseFloat(billing.paid_amount || 0) - amount);
      grandTotal = parseFloat(billing.grand_total) || 0;
      balanceDue = Math.round((grandTotal - paidAmount) * 100) / 100;
    } else {
      // Payment: increase paid amount
      paidAmount = parseFloat(billing.paid_amount || 0) + amount;
      grandTotal = parseFloat(billing.grand_total) || 0;
      // Allow negative balance to indicate refundable amount
      balanceDue = Math.round((grandTotal - paidAmount) * 100) / 100;
    }

    await billing.update({
      paid_amount: paidAmount,
      balance_due: balanceDue,
      payment_status: isRefund && paidAmount === 0 ? 'refunded' : derivePaymentStatus(paidAmount, grandTotal),
    });

    const updatedBilling = await Billing.findByPk(billing.id, {
      include: [{ model: Payment, as: 'payments' }]
    });

    // WhatsApp payment receipt (fire-and-forget)
    if (billing.guest_id) {
      Guest.findByPk(billing.guest_id).then((guest) => {
        if (guest?.phone) {
          waNotifier.notifyPaymentReceipt({
            db: req.db,
            guestId: guest.id,
            reservationId: billing.reservation_id,
            billingId: billing.id,
            userId: req.user?.id,
            guestName: `${guest.first_name} ${guest.last_name}`,
            guestPhone: guest.phone,
            invoiceNumber: billing.invoice_number,
            amount: amount,
            paymentMethod: req.body.payment_method || 'cash',
            balanceDue: Math.max(0, balanceDue),
          }).catch(() => {});
        }
      }).catch(() => {});
    }

    res.status(201).json({ payment, billing: updatedBilling });
  } catch (error) {
    next(error);
  }
};

// GET /stats - Billing statistics (date-scoped business view)
const getStats = async (req, res, next) => {
  try {
    const { Billing, Reservation, sequelize } = req.db;
    const { dayjs } = clock;
    const dateParam = req.query.date;
    const targetDate = (dateParam ? dayjs(dateParam) : dayjs()).format('YYYY-MM-DD');

    // Bookings attributable to the selected day:
    //   business_revenue = SUM(grand_total) of bills whose guest checked in that day
    //   collected        = SUM(LEAST(paid_amount, grand_total)) — caps over-payments so
    //                      the equation business = collected + pending holds
    //   pending          = SUM(GREATEST(grand_total - paid_amount, 0))
    const [bookingRow] = await sequelize.query(
      `SELECT
         COALESCE(SUM(b.grand_total), 0) AS business_revenue,
         COALESCE(SUM(LEAST(b.paid_amount, b.grand_total)), 0) AS collected,
         COALESCE(SUM(GREATEST(b.grand_total - b.paid_amount, 0)), 0) AS pending,
         COALESCE(SUM(GREATEST(b.paid_amount - b.grand_total, 0)), 0) AS over_payment
       FROM billings b
       LEFT JOIN reservations r ON b.reservation_id = r.id
       WHERE DATE(COALESCE(r.check_in_date, b.created_at)) = :targetDate`,
      { replacements: { targetDate }, type: sequelize.QueryTypes.SELECT }
    );
    const collected = parseFloat(bookingRow.collected) || 0;

    // Cash + Digital Received = all money received that day, regardless of which booking
    //   it belongs to. Matches Shift Handover's Cash Advance + Digital Transactions.
    const { Payment } = req.db;
    const dayStart = dayjs(targetDate).startOf('day').toDate();
    const dayEnd = dayjs(targetDate).endOf('day').toDate();
    const cashDigitalReceived = await Payment.sum('amount', {
      where: {
        payment_date: { [Op.between]: [dayStart, dayEnd] },
        payment_type: { [Op.ne]: 'refund' },
        payment_method: { [Op.ne]: 'ota_collected' },
      }
    }) || 0;

    const totalDiscount = await Billing.sum('discount_amount', {
      where: { discount_amount: { [Op.gt]: 0 } }
    }) || 0;

    // Refunds issued on the selected day
    const refund = await Payment.sum('amount', {
      where: {
        payment_type: 'refund',
        payment_date: { [Op.between]: [dayStart, dayEnd] },
      },
    }) || 0;

    res.json({
      // Date-scoped fields
      business_revenue: parseFloat(bookingRow.business_revenue) || 0,
      collected: collected,
      cash_digital_received: parseFloat(cashDigitalReceived) || 0,
      pending: parseFloat(bookingRow.pending) || 0,
      over_payment: parseFloat(bookingRow.over_payment) || 0,
      refund: parseFloat(refund) || 0,
      // Aliases kept for older clients
      total_revenue: collected,
      pending_payments: parseFloat(bookingRow.pending) || 0,
      today_collections: parseFloat(cashDigitalReceived) || 0,
      total_discount: totalDiscount,
      date: targetDate,
    });
  } catch (error) {
    next(error);
  }
};

// GET /:id/invoice/pdf - Generate invoice PDF
const generatePdf = async (req, res, next) => {
  try {
    const { Billing, BillingItem, Payment, Guest, Reservation, Room } = req.db;
    const billing = await Billing.findByPk(req.params.id, {
      include: [
        { model: BillingItem, as: 'items' },
        { model: Payment, as: 'payments' },
        { model: Guest, as: 'guest' },
        {
          model: Reservation,
          as: 'reservation',
          include: [{ model: Room, as: 'room' }]
        }
      ]
    });

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const doc = new PDFDocument({ margin: 50 });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=invoice-${billing.invoice_number}.pdf`
    );

    doc.pipe(res);

    // Hotel name header
    doc.fontSize(22).font('Helvetica-Bold').text('Hotel Management System', { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(14).font('Helvetica').text('TAX INVOICE', { align: 'center' });
    doc.moveDown();

    // Invoice details
    doc.fontSize(10).font('Helvetica');
    doc.text(`Invoice Number: ${billing.invoice_number}`);
    doc.text(`Date: ${new Date(billing.created_at).toLocaleDateString()}`);
    doc.moveDown();

    // Guest info
    if (billing.guest) {
      doc.font('Helvetica-Bold').text('Guest Information:');
      doc.font('Helvetica');
      doc.text(`Name: ${billing.guest.first_name || ''} ${billing.guest.last_name || ''}`);
      doc.text(`Email: ${billing.guest.email || 'N/A'}`);
      doc.text(`Phone: ${billing.guest.phone || 'N/A'}`);
      doc.moveDown();
    }

    // Reservation info
    if (billing.reservation && billing.reservation.room) {
      doc.font('Helvetica-Bold').text('Reservation Details:');
      doc.font('Helvetica');
      doc.text(`Room: ${billing.reservation.room.room_number || 'N/A'}`);
      doc.text(`Check-in: ${billing.reservation.check_in_date || 'N/A'}`);
      doc.text(`Check-out: ${billing.reservation.check_out_date || 'N/A'}`);
      doc.moveDown();
    }

    // Items table header
    const tableTop = doc.y;
    const col1 = 50;
    const col2 = 250;
    const col3 = 340;
    const col4 = 410;
    const col5 = 480;

    doc.font('Helvetica-Bold').fontSize(10);
    doc.text('Description', col1, tableTop);
    doc.text('HSN', col2, tableTop);
    doc.text('Qty', col3, tableTop);
    doc.text('GST %', col4, tableTop);
    doc.text('Amount', col5, tableTop);

    doc.moveTo(col1, tableTop + 15).lineTo(550, tableTop + 15).stroke();

    // Items rows
    let rowY = tableTop + 25;
    doc.font('Helvetica').fontSize(9);

    const items = billing.items || [];
    for (const item of items) {
      if (rowY > 700) {
        doc.addPage();
        rowY = 50;
      }
      doc.text(item.description || '', col1, rowY, { width: 190 });
      doc.text(item.hsn_code || '', col2, rowY);
      doc.text(String(item.quantity || 1), col3, rowY);
      doc.text(`${item.gst_rate || 0}%`, col4, rowY);
      doc.text(`${parseFloat(item.amount || 0).toFixed(2)}`, col5, rowY);
      rowY += 20;
    }

    doc.moveTo(col1, rowY).lineTo(550, rowY).stroke();
    rowY += 15;

    // Totals
    doc.font('Helvetica-Bold').fontSize(10);
    doc.text(`Subtotal:`, 380, rowY);
    doc.text(`${parseFloat(billing.subtotal || 0).toFixed(2)}`, col5, rowY);
    rowY += 18;
    const pdfDiscount = parseFloat(billing.discount_amount || 0);
    if (pdfDiscount > 0) {
      doc.font('Helvetica').fontSize(9);
      doc.text(`Less: Discount:`, 380, rowY);
      doc.text(`-${pdfDiscount.toFixed(2)}`, col5, rowY);
      rowY += 15;
      doc.text(`Taxable Value:`, 380, rowY);
      doc.text(`${(parseFloat(billing.subtotal || 0) - pdfDiscount).toFixed(2)}`, col5, rowY);
      rowY += 18;
    }

    // GST breakdown
    doc.font('Helvetica').fontSize(9);
    const cgstAmount = parseFloat(billing.cgst_amount || 0);
    const sgstAmount = parseFloat(billing.sgst_amount || 0);
    const cgst = cgstAmount.toFixed(2);
    const sgst = sgstAmount.toFixed(2);

    doc.text(`CGST:`, 380, rowY);
    doc.text(`${cgst}`, col5, rowY);
    rowY += 15;

    doc.text(`SGST:`, 380, rowY);
    doc.text(`${sgst}`, col5, rowY);
    rowY += 18;

    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(`Grand Total:`, 380, rowY);
    doc.text(`${parseFloat(billing.grand_total || 0).toFixed(2)}`, col5, rowY);
    rowY += 20;

    doc.font('Helvetica').fontSize(10);
    doc.text(`Paid Amount:`, 380, rowY);
    doc.text(`${parseFloat(billing.paid_amount || 0).toFixed(2)}`, col5, rowY);
    rowY += 18;

    doc.text(`Balance Due:`, 380, rowY);
    doc.text(`${parseFloat(billing.balance_due || 0).toFixed(2)}`, col5, rowY);

    doc.end();
  } catch (error) {
    next(error);
  }
};

// GET /:id/gst-invoice - GST invoice data
const getGstInvoice = async (req, res, next) => {
  try {
    const { Billing, BillingItem, Guest, Reservation, Room } = req.db;
    const billing = await Billing.findByPk(req.params.id, {
      include: [
        { model: BillingItem, as: 'items' },
        { model: Guest, as: 'guest' },
        {
          model: Reservation,
          as: 'reservation',
          include: [{ model: Room, as: 'room' }]
        }
      ]
    });

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const items = billing.items || [];
    const cgstTotal = parseFloat(billing.cgst_amount || 0);
    const sgstTotal = parseFloat(billing.sgst_amount || 0);
    const totalTax = cgstTotal + sgstTotal;

    const gstInvoice = {
      invoice_number: billing.invoice_number,
      invoice_date: billing.created_at || billing.createdAt,
      guest: billing.guest
        ? {
            name: `${billing.guest.first_name || ''} ${billing.guest.last_name || ''}`.trim(),
            email: billing.guest.email,
            phone: billing.guest.phone,
            address: billing.guest.address,
            gstin: billing.guest.gstin || null
          }
        : null,
      reservation: billing.reservation
        ? {
            room_number: billing.reservation.room
              ? billing.reservation.room.room_number
              : null,
            check_in: billing.reservation.check_in_date,
            check_out: billing.reservation.check_out_date
          }
        : null,
      items: items.map((item) => {
        const amount = parseFloat(item.amount || 0);
        const gstRate = item.gst_rate || getGstRateByItemType(item.item_type, amount);
        const gstResult = calculateGst(amount, gstRate);
        return {
          description: item.description,
          hsn_code: item.hsn_code || getHsnCode(item.item_type),
          quantity: item.quantity,
          amount,
          gst_rate: gstRate,
          cgst: gstResult.cgst,
          sgst: gstResult.sgst,
          total_gst: gstResult.totalGst,
          total: amount + gstResult.totalGst
        };
      }),
      subtotal: parseFloat(billing.subtotal || 0),
      cgst: cgstTotal,
      sgst: sgstTotal,
      total_gst: totalTax,
      grand_total: parseFloat(billing.grand_total || 0),
      paid_amount: parseFloat(billing.paid_amount || 0),
      balance_due: parseFloat(billing.balance_due || 0),
      payment_status: billing.payment_status
    };

    res.json(gstInvoice);
  } catch (error) {
    next(error);
  }
};

// GET /:id/invoice - JSON invoice data for React InvoicePage
const getInvoice = async (req, res, next) => {
  try {
    const { Billing, BillingItem, Payment, Guest, Reservation, Room } = req.db;
    const billing = await Billing.findByPk(req.params.id, {
      include: [
        { model: BillingItem, as: 'items' },
        { model: Payment, as: 'payments' },
        { model: Guest, as: 'guest' },
        {
          model: Reservation,
          as: 'reservation',
          include: [{ model: Room, as: 'room' }]
        }
      ]
    });

    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const { HOTEL_INFO } = require('../config/constants');
    const items = billing.items || [];
    const cgstTotal = parseFloat(billing.cgst_amount || 0);
    const sgstTotal = parseFloat(billing.sgst_amount || 0);
    const totalTax = cgstTotal + sgstTotal;

    // Bill discount (OM discount / banquet agreed price) is spread over all lines before GST,
    // the same way recalculateBillingTotals does — so tax lines here match the grand total.
    const listSubtotal = items.reduce((s, it) => s + (parseFloat(it.amount) || 0), 0);
    const billDiscount = Math.min(parseFloat(billing.discount_amount || 0), listSubtotal);
    const discountRatio = listSubtotal > 0 ? Math.max(0, listSubtotal - billDiscount) / listSubtotal : 1;

    // Build per-rate tax breakup
    const taxBreakup = {};
    const invoiceItems = items.map((item) => {
      const amount = parseFloat(item.amount || 0);
      const taxable = Math.round(amount * discountRatio * 100) / 100;
      const gstRate = item.gst_rate != null ? item.gst_rate : getGstRateByItemType(item.item_type, amount);
      const gstResult = calculateGst(taxable, gstRate);

      // Accumulate tax breakup by rate
      if (!taxBreakup[gstRate]) {
        taxBreakup[gstRate] = { rate: gstRate, taxable_amount: 0, cgst: 0, sgst: 0, total_tax: 0 };
      }
      taxBreakup[gstRate].taxable_amount += taxable;
      taxBreakup[gstRate].cgst += gstResult.cgst;
      taxBreakup[gstRate].sgst += gstResult.sgst;
      taxBreakup[gstRate].total_tax += gstResult.totalGst;

      return {
        description: item.description,
        item_type: item.item_type,
        hsn_code: item.hsn_code || getHsnCode(item.item_type),
        quantity: item.quantity,
        rate: amount / (item.quantity || 1),
        amount,
        discount: Math.round((amount - taxable) * 100) / 100,
        taxable,
        gst_rate: gstRate,
        cgst: gstResult.cgst,
        sgst: gstResult.sgst,
        total_gst: gstResult.totalGst,
        total: taxable + gstResult.totalGst,
      };
    });

    const subtotal = parseFloat(billing.subtotal || 0);
    const grandTotal = parseFloat(billing.grand_total || 0);

    const invoice = {
      invoice_number: billing.invoice_number,
      invoice_date: billing.created_at || billing.createdAt,
      hotel: {
        legal_name: HOTEL_INFO.LEGAL_NAME,
        trade_name: HOTEL_INFO.TRADE_NAME,
        gstin: HOTEL_INFO.GSTIN,
        pan: HOTEL_INFO.PAN,
        address: HOTEL_INFO.ADDRESS,
        city: HOTEL_INFO.CITY,
        state: HOTEL_INFO.STATE,
        pincode: HOTEL_INFO.PINCODE,
        state_code: HOTEL_INFO.STATE_CODE,
        phone: HOTEL_INFO.PHONE,
        email: HOTEL_INFO.EMAIL,
        website: HOTEL_INFO.WEBSITE,
        bank_name: HOTEL_INFO.BANK_NAME,
        bank_account: HOTEL_INFO.BANK_ACCOUNT,
        bank_ifsc: HOTEL_INFO.BANK_IFSC,
        bank_branch: HOTEL_INFO.BANK_BRANCH,
      },
      guest: billing.guest
        ? {
            name: `${billing.guest.first_name || ''} ${billing.guest.last_name || ''}`.trim(),
            email: billing.guest.email,
            phone: billing.guest.phone,
            address: billing.guest.address,
            city: billing.guest.city,
            state: billing.guest.state,
            gstin: billing.guest.gstin || null,
            company: billing.guest.company_name || billing.guest.company || null,
          }
        : null,
      reservation: billing.reservation
        ? {
            reservation_number: billing.reservation.reservation_number,
            room_number: billing.reservation.room ? billing.reservation.room.room_number : null,
            room_type: billing.reservation.room ? billing.reservation.room.room_type : null,
            check_in: billing.reservation.check_in_date,
            check_out: billing.reservation.check_out_date,
            nights: billing.reservation.nights,
          }
        : null,
      items: invoiceItems,
      tax_breakup: Object.values(taxBreakup).sort((a, b) => a.rate - b.rate),
      subtotal,
      discount: Math.round(billDiscount * 100) / 100,
      taxable_value: Math.round((subtotal - billDiscount) * 100) / 100,
      cgst: cgstTotal,
      sgst: sgstTotal,
      total_gst: totalTax,
      grand_total: grandTotal,
      amount_in_words: numberToWords(grandTotal),
      paid_amount: parseFloat(billing.paid_amount || 0),
      balance_due: parseFloat(billing.balance_due || 0),
      payment_status: billing.payment_status,
      payments: (billing.payments || []).map((p) => ({
        amount: (p.payment_type === 'refund' ? -1 : 1) * parseFloat(p.amount),
        type: p.payment_type,
        method: p.payment_type === 'refund' ? `${p.payment_method} (refund)` : p.payment_method,
        reference: p.transaction_ref || null,
        date: p.payment_date || p.created_at || p.createdAt,
      })),
    };

    // Banquet hall bill: event details instead of stay details
    if (!billing.reservation && req.db.BanquetBooking) {
      const bq = await req.db.BanquetBooking.findOne({ where: { billing_id: billing.id } });
      if (bq) {
        const { loadConfig } = require('./banquetController');
        const config = await loadConfig(req.db);
        const sess = (config.sessions || []).find(s => s.key === bq.session);
        invoice.banquet = {
          booking_number: bq.booking_number,
          hall_name: config.hall_name,
          event_date: bq.event_date,
          session: sess ? `${sess.label}${sess.time ? ` (${sess.time})` : ''}` : bq.session,
          event_type: bq.event_type,
          expected_guests: bq.expected_guests,
        };
        if (invoice.guest) {
          invoice.guest.gstin = invoice.guest.gstin || bq.gstin || null;
          invoice.guest.company = invoice.guest.company || bq.company_name || null;
        }
      }
    }

    res.json(invoice);
  } catch (error) {
    next(error);
  }
};

const getGroupInvoice = async (req, res, next) => {
  try {
    const { Reservation, Room, Guest, Billing, BillingItem, Payment } = req.db;
    const { groupId } = req.params;

    // Find all reservations in this group (cancelled / no-show rooms are not billed)
    const reservations = await Reservation.findAll({
      where: { group_id: groupId, status: { [Op.notIn]: ['cancelled', 'no_show'] } },
      include: [
        { model: Room, as: 'room' },
        { model: Guest, as: 'guest' },
        { model: Billing, as: 'billing', include: [
          { model: BillingItem, as: 'items' },
          { model: Payment, as: 'payments' },
        ]},
      ],
      order: [['is_group_primary', 'DESC'], ['id', 'ASC']],
    });

    if (!reservations.length) {
      return res.status(404).json({ message: 'No reservations found for this group' });
    }

    const primary = reservations[0];
    const guest = primary.guest;
    const { HOTEL_INFO } = require('../config/constants');

    // Aggregate every room's bill. Each room's discount is spread over its own lines before GST
    // (as recalculateBillingTotals does), and totals are the room bills' own rounded totals.
    const r2 = (n) => Math.round(n * 100) / 100;
    const allInvoiceItems = [];
    const taxBreakup = {};
    let totalSubtotal = 0;
    let totalDiscount = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let grandTotal = 0;
    let totalPaid = 0;

    reservations.forEach(resv => {
      const billing = resv.billing;
      if (!billing) return;

      const roomNum = resv.room ? resv.room.room_number : '?';
      const items = billing.items || [];
      const listSub = items.reduce((s, it) => s + (parseFloat(it.amount) || 0), 0);
      const disc = Math.min(parseFloat(billing.discount_amount || 0), listSub);
      const ratio = listSub > 0 ? Math.max(0, listSub - disc) / listSub : 1;

      items.forEach(item => {
        const amount = parseFloat(item.amount || 0);
        const taxable = r2(amount * ratio);
        const gstRate = item.gst_rate != null ? item.gst_rate : getGstRateByItemType(item.item_type, amount);
        const gstResult = calculateGst(taxable, gstRate);

        if (!taxBreakup[gstRate]) {
          taxBreakup[gstRate] = { rate: gstRate, taxable_amount: 0, cgst: 0, sgst: 0, total_tax: 0 };
        }
        taxBreakup[gstRate].taxable_amount += taxable;
        taxBreakup[gstRate].cgst += gstResult.cgst;
        taxBreakup[gstRate].sgst += gstResult.sgst;
        taxBreakup[gstRate].total_tax += gstResult.totalGst;

        allInvoiceItems.push({
          description: `Room ${roomNum} — ${item.description}`,
          item_type: item.item_type,
          hsn_code: item.hsn_code || getHsnCode(item.item_type),
          quantity: item.quantity,
          rate: amount / (item.quantity || 1),
          amount,
          discount: r2(amount - taxable),
          taxable,
          gst_rate: gstRate,
          cgst: gstResult.cgst,
          sgst: gstResult.sgst,
          total_gst: gstResult.totalGst,
          total: taxable + gstResult.totalGst,
        });
      });

      totalSubtotal += parseFloat(billing.subtotal || 0);
      totalDiscount += disc;
      totalCgst += parseFloat(billing.cgst_amount || 0);
      totalSgst += parseFloat(billing.sgst_amount || 0);
      grandTotal += parseFloat(billing.grand_total || 0);
      totalPaid += parseFloat(billing.paid_amount || 0);
    });

    totalSubtotal = r2(totalSubtotal);
    totalDiscount = r2(totalDiscount);
    totalCgst = r2(totalCgst);
    totalSgst = r2(totalSgst);
    grandTotal = r2(grandTotal);
    totalPaid = r2(totalPaid);
    const totalTax = r2(totalCgst + totalSgst);
    const balanceDue = r2(grandTotal - totalPaid);

    // All payments across all billings (refunds shown as negative)
    const allPayments = [];
    reservations.forEach(resv => {
      if (!resv.billing) return;
      (resv.billing.payments || []).forEach(p => {
        const isRefund = p.payment_type === 'refund';
        allPayments.push({
          amount: (isRefund ? -1 : 1) * parseFloat(p.amount),
          type: p.payment_type,
          method: isRefund ? `${p.payment_method} (refund)` : p.payment_method,
          reference: p.transaction_ref || null,
          date: p.payment_date || p.created_at || p.createdAt,
          room: resv.room ? resv.room.room_number : null,
        });
      });
    });
    allPayments.sort((a, b) => new Date(a.date) - new Date(b.date));

    // Room list for reservation section
    const roomList = reservations.map(r => ({
      room_number: r.room ? r.room.room_number : '?',
      room_type: r.room ? r.room.room_type : '',
      check_in: r.check_in_date,
      check_out: r.check_out_date,
      nights: r.nights,
      rate: parseFloat(r.rate_per_night || 0),
    }));

    const invoice = {
      invoice_number: `GRP-${primary.billing ? primary.billing.invoice_number : groupId}`,
      invoice_date: primary.billing ? (primary.billing.created_at || primary.billing.createdAt) : (primary.created_at || primary.createdAt),
      group_id: groupId,
      hotel: {
        legal_name: HOTEL_INFO.LEGAL_NAME,
        trade_name: HOTEL_INFO.TRADE_NAME,
        gstin: HOTEL_INFO.GSTIN,
        pan: HOTEL_INFO.PAN,
        address: HOTEL_INFO.ADDRESS,
        city: HOTEL_INFO.CITY,
        state: HOTEL_INFO.STATE,
        pincode: HOTEL_INFO.PINCODE,
        state_code: HOTEL_INFO.STATE_CODE,
        phone: HOTEL_INFO.PHONE,
        email: HOTEL_INFO.EMAIL,
        website: HOTEL_INFO.WEBSITE,
        bank_name: HOTEL_INFO.BANK_NAME,
        bank_account: HOTEL_INFO.BANK_ACCOUNT,
        bank_ifsc: HOTEL_INFO.BANK_IFSC,
        bank_branch: HOTEL_INFO.BANK_BRANCH,
      },
      guest: guest ? {
        name: `${guest.first_name || ''} ${guest.last_name || ''}`.trim(),
        email: guest.email,
        phone: guest.phone,
        address: guest.address,
        city: guest.city,
        state: guest.state,
        gstin: guest.gstin || null,
        company: guest.company_name || guest.company || null,
      } : null,
      reservation: {
        reservation_number: `${primary.reservation_number} (Group: ${reservations.length} rooms)`,
        rooms: roomList,
        check_in: primary.check_in_date,
        check_out: primary.check_out_date,
        nights: primary.nights,
        total_rooms: reservations.length,
      },
      items: allInvoiceItems,
      tax_breakup: Object.values(taxBreakup).sort((a, b) => a.rate - b.rate),
      subtotal: totalSubtotal,
      discount: totalDiscount,
      taxable_value: r2(totalSubtotal - totalDiscount),
      cgst: totalCgst,
      sgst: totalSgst,
      total_gst: totalTax,
      grand_total: grandTotal,
      amount_in_words: numberToWords(Math.round(grandTotal)),
      paid_amount: totalPaid,
      balance_due: balanceDue,
      payment_status: balanceDue <= 0 ? 'paid' : totalPaid > 0 ? 'partial' : 'unpaid',
      payments: allPayments,
    };

    res.json(invoice);
  } catch (error) {
    next(error);
  }
};

const recordGroupPayment = async (req, res, next) => {
  try {
    const { Reservation, Billing, Payment, Guest } = req.db;
    const { groupId } = req.params;
    const totalAmount = parseFloat(req.body.amount);
    if (!totalAmount || totalAmount <= 0) {
      return res.status(400).json({ message: 'Payment amount must be greater than zero' });
    }

    // Find all billings for this group
    const reservations = await Reservation.findAll({
      where: { group_id: groupId },
      include: [{ model: Billing, as: 'billing' }],
      order: [['is_group_primary', 'DESC'], ['id', 'ASC']],
    });

    const billings = reservations.map(r => r.billing).filter(Boolean);
    if (!billings.length) {
      return res.status(404).json({ message: 'No billings found for this group' });
    }

    // Check total balance across all billings
    const totalBalance = billings.reduce((sum, b) => sum + (parseFloat(b.balance_due) || parseFloat(b.grand_total) || 0), 0);
    if (totalBalance <= 0) {
      return res.status(400).json({ message: 'All bills in this group are already paid' });
    }
    if (totalAmount > totalBalance) {
      return res.status(400).json({ message: `Payment (${totalAmount}) exceeds total group balance (${totalBalance.toFixed(2)})` });
    }

    // Distribute payment proportionally across billings with outstanding balance
    let remaining = totalAmount;
    const results = [];

    for (const billing of billings) {
      if (remaining <= 0) break;
      const balance = parseFloat(billing.balance_due) || (parseFloat(billing.grand_total) - parseFloat(billing.paid_amount || 0));
      if (balance <= 0) continue;

      const payForThis = Math.min(remaining, balance);
      remaining = Math.round((remaining - payForThis) * 100) / 100;

      const payment = await Payment.create({
        billing_id: billing.id,
        amount: payForThis,
        payment_method: req.body.payment_method || 'cash',
        transaction_ref: req.body.transaction_ref || req.body.reference_number || null,
        payment_date: req.body.payment_date || clock.now(),
        notes: `Group payment (${groupId})`,
      });

      const paidAmount = parseFloat(billing.paid_amount || 0) + payForThis;
      const grandTotal = parseFloat(billing.grand_total) || 0;
      const balanceDue = Math.max(0, grandTotal - paidAmount);
      const paymentStatus = derivePaymentStatus(paidAmount, grandTotal);

      await billing.update({ paid_amount: paidAmount, balance_due: balanceDue, payment_status: paymentStatus });
      results.push({ billing_id: billing.id, paid: payForThis, balance_due: balanceDue, status: paymentStatus });
    }

    // WhatsApp receipt for group (fire-and-forget)
    const primary = reservations[0];
    if (primary?.guest_id) {
      Guest.findByPk(primary.guest_id).then((guest) => {
        if (guest?.phone) {
          waNotifier.notifyPaymentReceipt({
            db: req.db,
            guestId: guest.id,
            reservationId: primary.id,
            userId: req.user?.id,
            guestName: `${guest.first_name} ${guest.last_name}`,
            guestPhone: guest.phone,
            invoiceNumber: `Group ${groupId}`,
            amount: totalAmount,
            paymentMethod: req.body.payment_method || 'cash',
            balanceDue: Math.max(0, totalBalance - totalAmount),
          }).catch(() => {});
        }
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      group_id: groupId,
      total_paid: totalAmount,
      total_balance_remaining: Math.max(0, totalBalance - totalAmount),
      billings: results,
    });
  } catch (error) {
    next(error);
  }
};

// GET|POST /group/:groupId/rebalance - GET shows each room's bill / paid / balance;
// POST moves extra payment from overpaid rooms to rooms that still owe (see utils/groupPayments).
const rebalanceGroupPayments = async (req, res, next) => {
  try {
    const { rebalanceGroup, describeMoves } = require('../utils/groupPayments');
    const { groupId } = req.params;
    const preview = req.method === 'GET';
    const result = await rebalanceGroup(req.db, groupId, { preview, userId: req.user?.id, ip: req.ip });
    if (preview) return res.json({ group_id: groupId, ...result });
    if (!result.moves.length) {
      return res.status(400).json({ message: 'Nothing to adjust — no room has extra payment that another room needs' });
    }
    res.json({ message: 'Payment adjusted: ' + describeMoves(result.moves), ...result });
  } catch (error) {
    next(error);
  }
};

// POST /group/:groupId/settle { action: 'collect'|'refund', amount?, payment_method, transaction_ref? }
const settleGroupPayments = async (req, res, next) => {
  try {
    const { settleGroup, describeMoves } = require('../utils/groupPayments');
    const result = await settleGroup(req.db, req.params.groupId, {
      action: req.body.action, amount: req.body.amount, method: req.body.payment_method,
      ref: req.body.transaction_ref, userId: req.user?.id, ip: req.ip,
    });
    const word = result.action === 'refund' ? 'Refunded' : 'Collected';
    res.json({
      message: `${word} ₹${result.amount} for the group (${result.parts.map(p => `Room ${p.room} ₹${p.amount}`).join(', ')})`
        + (result.moves.length ? `. Also adjusted: ${describeMoves(result.moves)}` : ''),
      ...result,
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
};

// POST /group/:groupId/discount — one discount for the whole group, split across the rooms
// in proportion to their bills. { discount_type: 'amount'|'percent', discount_value, discount_reason }
// A value of 0 removes the discounts from every room of the group.
const applyGroupDiscount = async (req, res, next) => {
  try {
    const { Reservation, Billing, BillingItem, Room } = req.db;
    const { groupId } = req.params;
    const { discount_type, discount_value, discount_reason } = req.body || {};
    const isPct = discount_type === 'percent' || discount_type === 'percentage';
    const val = Number(discount_value) || 0;

    const resvs = await Reservation.findAll({
      where: { group_id: groupId, status: { [Op.notIn]: ['cancelled', 'no_show'] } },
      include: [{ model: Room, as: 'room', attributes: ['room_number'] }],
      order: [['is_group_primary', 'DESC'], ['id', 'ASC']],
    });
    const rooms = [];
    for (const r of resvs) {
      const billing = await Billing.findOne({ where: { reservation_id: r.id } });
      if (billing) rooms.push({ r, billing, roomNo: r.room?.room_number || '?' });
    }
    if (!rooms.length) return res.status(404).json({ message: 'No room bills found for this group' });

    const { logAudit } = require('../utils/auditLogger');
    const { rebalanceGroup, describeMoves } = require('../utils/groupPayments');

    if (val <= 0) {
      for (const x of rooms) {
        await recalculateBillingTotals(x.billing, BillingItem, { discountAmount: 0 });
        if (String(x.billing.notes || '').includes('Discount')) await x.billing.update({ notes: null });
      }
      const rb = await rebalanceGroup(req.db, groupId, { userId: req.user?.id, ip: req.ip }).catch(() => ({ moves: [] }));
      const total = rooms.reduce((s, x) => s + parseFloat(x.billing.grand_total || 0), 0);
      if (req.db.AuditLog) logAudit(req.db.AuditLog, { action: 'group_discount_removed', entity_type: 'Group', entity_id: null, user_id: req.user?.id, ip_address: req.ip, new_values: { group_id: groupId } }).catch(() => {});
      return res.json({ message: `Group discounts removed. Group total ₹${Math.round(total)}` + (rb.moves?.length ? `. Payment adjusted: ${describeMoves(rb.moves)}` : '') });
    }

    if (!String(discount_reason || '').trim()) return res.status(400).json({ message: 'Give a reason for the discount' });

    // Refresh totals, then split the rupees off in proportion to each room's bill
    for (const x of rooms) await recalculateBillingTotals(x.billing, BillingItem);
    const totals = rooms.map(x => Math.max(0, parseFloat(x.billing.grand_total) || 0));
    const groupTotal = totals.reduce((s, t) => s + t, 0);
    if (groupTotal <= 0) return res.status(400).json({ message: 'Nothing left on the group bills to discount' });
    let off = isPct ? Math.round(groupTotal * Math.min(100, val) / 100) : Math.round(val);
    off = Math.min(off, Math.floor(groupTotal));
    if (off <= 0) return res.status(400).json({ message: 'Discount amount is too small' });

    const raw = totals.map(t => (off * t) / groupTotal);
    const shares = raw.map(Math.floor);
    let left = off - shares.reduce((s, n) => s + n, 0);
    raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => {
      if (left > 0 && shares[i] < Math.floor(totals[i])) { shares[i] += 1; left -= 1; }
    });

    const label = `Group discount ${isPct ? `${Math.min(100, val)}% ` : ''}Rs ${off}${discount_reason ? ` (${discount_reason})` : ''}`;
    const parts = [];
    for (let i = 0; i < rooms.length; i++) {
      if (shares[i] <= 0) continue;
      await addInclGstDiscount(rooms[i].billing, BillingItem, { rupees: shares[i], label: `${label} — this room Rs ${shares[i]}` });
      parts.push({ room: rooms[i].roomNo, amount: shares[i], total: parseFloat(rooms[i].billing.grand_total) });
    }
    // A room paid in full may now hold extra money that another room of the group needs
    const rb = await rebalanceGroup(req.db, groupId, { userId: req.user?.id, ip: req.ip }).catch(() => ({ moves: [] }));
    const newTotal = rooms.reduce((s, x) => s + parseFloat(x.billing.grand_total || 0), 0);

    if (req.db.AuditLog) {
      logAudit(req.db.AuditLog, {
        action: 'group_discount', entity_type: 'Group', entity_id: null, user_id: req.user?.id, ip_address: req.ip,
        old_values: { group_id: groupId, group_total: groupTotal },
        new_values: { off, reason: discount_reason, parts, group_total: newTotal },
      }).catch(() => {});
    }
    res.json({
      message: `Group discount ₹${off}: ${parts.map(p => `Room ${p.room} ₹${p.amount}`).join(', ')}. Group total ₹${Math.round(groupTotal)} → ₹${Math.round(newTotal)}`
        + (rb.moves?.length ? `. Payment adjusted: ${describeMoves(rb.moves)}` : ''),
      off, parts, group_total: newTotal,
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  }
};

// PUT /:id/discount - Apply or update OM Discount on a billing
const applyDiscount = async (req, res, next) => {
  try {
    const { Billing, BillingItem } = req.db;
    const billing = await Billing.findByPk(req.params.id);
    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const { discount_type, discount_value, discount_reason } = req.body;
    const discVal = Number(discount_value);
    if (!discVal || discVal <= 0) {
      // Remove discount
      await recalculateBillingTotals(billing, BillingItem, {
        discountAmount: 0,
        discountNotes: null,
      });
      const updated = await Billing.findByPk(billing.id, {
        include: [{ model: BillingItem, as: 'items' }],
      });
      return res.json(updated);
    }

    const isPct = discount_type === 'percent' || discount_type === 'percentage';
    try {
      await addInclGstDiscount(billing, BillingItem, {
        percent: isPct ? discVal : null,
        rupees: isPct ? null : discVal,
        reason: discount_reason,
      });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ message: e.message });
      throw e;
    }
    const updated = await Billing.findByPk(billing.id, {
      include: [{ model: BillingItem, as: 'items' }],
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

/**
 * OM discount on the OVERALL bill (incl. GST), whole rupees, ADDED to any discount already on it.
 * Converted to a pre-GST discount so the new grand total lands on the round figure.
 * Returns the rupees taken off. Throws {status:400} when nothing can be discounted.
 */
async function addInclGstDiscount(billing, BillingItem, { percent = null, rupees = null, reason = '', label: labelOverride = null }) {
  {
    const allItems = await BillingItem.findAll({ where: { billing_id: billing.id } });
    const discVal = percent != null ? Number(percent) : Number(rupees);
    const discount_type = percent != null ? 'percent' : 'amount';
    const discount_reason = reason;

    // OM discount on the OVERALL bill (what the guest pays, incl. GST), in whole rupees, ADDED to
    // any discount already on the bill. Refresh totals first so we work from the current amounts.
    await recalculateBillingTotals(billing, BillingItem, { items: allItems });
    const subtotal = parseFloat(billing.subtotal) || 0;
    const existingDiscount = parseFloat(billing.discount_amount) || 0;
    const currentTotal = parseFloat(billing.grand_total) || 0; // incl. GST, after existing discount
    if (currentTotal <= 0 || subtotal <= 0) {
      throw Object.assign(new Error('Nothing left on this bill to discount'), { status: 400 });
    }

    const isPercent = discount_type === 'percent' || discount_type === 'percentage';
    // Rupees off the overall price (incl. GST), whole rupees, capped to the bill
    let offInclGst = isPercent ? Math.round(currentTotal * (Math.min(100, discVal) / 100)) : Math.round(discVal);
    offInclGst = Math.min(offInclGst, Math.floor(currentTotal));
    if (offInclGst <= 0) {
      throw Object.assign(new Error('Discount amount is too small'), { status: 400 });
    }

    // Billing applies discounts before GST (spread across all items), so convert the incl.-GST
    // rupee amount to its pre-GST equivalent. Round UP to the paisa so the new total lands on the
    // round figure (recalculate ignores up to 10 paise of noise).
    const preGst = subtotal - existingDiscount;
    const inclGst = preGst + (parseFloat(billing.cgst_amount) || 0) + (parseFloat(billing.sgst_amount) || 0) + (parseFloat(billing.igst_amount) || 0);
    let addPre = inclGst > 0 ? Math.ceil(offInclGst * (preGst / inclGst) * 100 - 1e-9) / 100 : offInclGst;
    let discountAmount = Math.round((existingDiscount + addPre) * 100) / 100;
    if (offInclGst >= Math.floor(currentTotal) || discountAmount > subtotal) discountAmount = subtotal;

    const label = labelOverride || `${isPercent ? `${Math.min(100, discVal)}%` : `Rs ${offInclGst}`} off${discount_reason ? ` (${discount_reason})` : ''}`;
    const notes = [billing.notes && existingDiscount > 0 ? billing.notes : null, `OM Discount: ${label}`].filter(Boolean).join(' | ').slice(0, 1000);

    await recalculateBillingTotals(billing, BillingItem, {
      items: allItems,
      discountAmount,
      discountNotes: notes,
    });
    return offInclGst;
  }
}

// PUT /payments/:paymentId — Update payment method/reference (for correcting mistakes)
const updatePayment = async (req, res, next) => {
  try {
    const { Payment, ShiftHandover, Billing, BillingItem } = req.db;
    const { paymentId } = req.params;
    const { payment_method, transaction_ref, amount } = req.body;

    const payment = await Payment.findByPk(paymentId);
    if (!payment) return res.status(404).json({ message: 'Payment not found' });

    // Lock: if a shift handover covers this payment's time, block edits
    const paymentTime = new Date(payment.created_at || payment.createdAt);
    const handover = await ShiftHandover.findOne({
      where: {
        created_at: { [require('sequelize').Op.gt]: paymentTime },
        report_number: { [require('sequelize').Op.like]: 'FA-%' },
      },
      order: [['created_at', 'ASC']],
    });
    if (handover) {
      return res.status(403).json({
        message: `Payment is locked — shift handover ${handover.report_number} was already saved for this period. Edits are not allowed.`,
      });
    }

    const allowedMethods = ['cash', 'card', 'upi', 'bank_transfer', 'ota_collected'];
    if (payment_method && !allowedMethods.includes(payment_method)) {
      return res.status(400).json({ message: `Invalid payment method. Must be one of: ${allowedMethods.join(', ')}` });
    }

    const updates = {};
    if (payment_method) updates.payment_method = payment_method;
    if (transaction_ref !== undefined) updates.transaction_ref = transaction_ref;

    let amountChanged = false;
    if (amount !== undefined && amount !== null && amount !== '') {
      const newAmount = parseFloat(amount);
      if (isNaN(newAmount) || newAmount < 0) {
        return res.status(400).json({ message: 'Amount must be a non-negative number' });
      }
      updates.amount = newAmount;
      amountChanged = true;
    }

    await payment.update(updates);

    // If amount changed, recompute billing.paid_amount from all non-refund payments minus refunds
    if (amountChanged && payment.billing_id) {
      const billing = await Billing.findByPk(payment.billing_id);
      if (billing) {
        const allPayments = await Payment.findAll({ where: { billing_id: billing.id } });
        const newPaid = allPayments.reduce((sum, p) => {
          const amt = parseFloat(p.amount) || 0;
          return p.payment_type === 'refund' ? sum - amt : sum + amt;
        }, 0);
        await billing.update({ paid_amount: Math.round(newPaid * 100) / 100 });
        await recalculateBillingTotals(billing, BillingItem);
      }
    }

    res.json({ message: 'Payment updated', payment });
  } catch (error) {
    next(error);
  }
};

// DELETE /payments/:paymentId — Delete a payment and recalc billing totals
const deletePayment = async (req, res, next) => {
  try {
    const { Payment, ShiftHandover, Billing, BillingItem } = req.db;
    const { paymentId } = req.params;

    const payment = await Payment.findByPk(paymentId);
    if (!payment) return res.status(404).json({ message: 'Payment not found' });

    const paymentTime = new Date(payment.created_at || payment.createdAt);
    const handover = await ShiftHandover.findOne({
      where: {
        created_at: { [Op.gt]: paymentTime },
        report_number: { [Op.like]: 'FA-%' },
      },
      order: [['created_at', 'ASC']],
    });
    if (handover) {
      return res.status(403).json({
        message: `Payment is locked — shift handover ${handover.report_number} was already saved for this period. Deletes are not allowed.`,
      });
    }

    const billingId = payment.billing_id;
    await payment.destroy();

    if (billingId) {
      const billing = await Billing.findByPk(billingId);
      if (billing) {
        const allPayments = await Payment.findAll({ where: { billing_id: billing.id } });
        const newPaid = allPayments.reduce((sum, p) => {
          const amt = parseFloat(p.amount) || 0;
          return p.payment_type === 'refund' ? sum - amt : sum + amt;
        }, 0);
        await billing.update({ paid_amount: Math.round(newPaid * 100) / 100 });
        await recalculateBillingTotals(billing, BillingItem);
      }
    }

    res.json({ message: 'Payment deleted' });
  } catch (error) {
    next(error);
  }
};

// POST /:id/toggle-gst — Mark or unmark billing as GST
const toggleGst = async (req, res, next) => {
  try {
    const { Billing, CheckoutHistory } = req.db;
    const billing = await Billing.findByPk(req.params.id);
    if (!billing) {
      return res.status(404).json({ message: 'Billing not found' });
    }

    const isGst = !billing.gst_bill_number;
    const gstValue = isGst ? 'GST' : null;
    await billing.update({ gst_bill_number: gstValue });

    // Sync to checkout history if record exists
    if (CheckoutHistory) {
      await CheckoutHistory.update(
        { gst_bill_number: gstValue },
        { where: { billing_id: billing.id } }
      );
    }

    res.json({ is_gst: isGst, message: isGst ? 'Marked as GST' : 'GST mark removed' });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  list,
  create,
  getById,
  addItem,
  updateItem,
  removeItem,
  recordPayment,
  recordGroupPayment,
  rebalanceGroupPayments,
  settleGroupPayments,
  getStats,
  generatePdf,
  getGstInvoice,
  getInvoice,
  getGroupInvoice,
  applyDiscount,
  applyGroupDiscount,
  toggleGst,
  updatePayment,
  deletePayment,
};
