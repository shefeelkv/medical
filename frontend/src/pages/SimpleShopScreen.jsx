import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Plus,
  Minus,
  Phone,
  Search,
  Delete,
  CheckCircle2,
  Download,
  MessageCircle,
  MoreVertical,
  ArrowRight,
  Trash2,
  Truck,
  Printer,
} from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { getCache, queueOfflineOrder, removeCacheKey } from '../lib/offlineDb';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { printViaBluetoothBle, printViaBrowser58mm, printViaRawBt } from '../lib/thermalPrint';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatDate, todayISO } from '../lib/format';
import { Modal, SkeletonRows } from '../components/UI';

// Show amounts without .00
function money(val) {
  const n = Number(val || 0);
  const rounded = Math.round(n * 100) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
  }).format(rounded);
}

function formatBillDate(iso) {
  if (!iso) return '';
  const parts = String(iso).slice(0, 10).split('-');
  return parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : String(iso);
}

function isPaymentReceipt(bill) {
  return Boolean(
    bill && (
      bill.is_payment_receipt ||
      (!bill.delivered_items?.length && !bill.pending_items?.length && Number(bill.amount_received) > 0)
    )
  );
}

function isOrderOnlyBill(bill) {
  return Boolean(bill && !bill.delivered_items?.length && bill.pending_items?.length && Number(bill.amount_received) <= 0);
}

function formatMethod(method) {
  if (method === 'BANK_TRANSFER') return 'Bank';
  if (method === 'UPI') return 'UPI';
  return 'Cash';
}

function formatBalanceText(value, dueLabel = 'Balance Due', advLabel = 'Advance Balance') {
  const n = Number(value || 0);
  if (n < 0) return { label: advLabel, value: money(Math.abs(n)), isAdvance: true, isCleared: false };
  if (n === 0) return { label: dueLabel, value: money(0), isAdvance: false, isCleared: true };
  return { label: dueLabel, value: money(n), isAdvance: false, isCleared: false };
}

function buildShareText(bill, { includeGstin = false, plain = false } = {}) {
  const b = (text) => (plain ? text : `*${text}*`);
  const receipt = isPaymentReceipt(bill);
  const orderOnly = isOrderOnlyBill(bill);
  const docTitle = receipt ? 'PAYMENT RECEIPT' : orderOnly ? 'ORDER SUMMARY' : 'SALES BILL';
  const prevBal = formatBalanceText(bill.old_balance, 'Previous Balance', 'Previous Advance');
  const nextBal = formatBalanceText(bill.new_balance, 'Balance Due', 'Advance Balance');

  const lines = [
    b('MY SYNERGY'),
    'Changaramkulam, Malappuram Dt. 679575',
    includeGstin ? 'GSTIN: 32FKQPP8317A1Z3' : null,
    'Ph: +91 96567 13500',
    '',
    b(docTitle),
    `Shop: ${bill.shop_name}`,
    `Date: ${formatBillDate(bill.date)}`,
    receipt && bill.payment_number ? `Receipt No: ${bill.payment_number}` : null,
    !receipt && bill.order_number ? `Order No: ${bill.order_number}` : null,
    !receipt && bill.delivery_number ? `Bill No: ${bill.delivery_number}` : null,
    '------------------------',
  ].filter((x) => x !== null);

  if (bill.delivered_items?.length) {
    lines.push(b('Delivered Items:'));
    for (const i of bill.delivered_items) {
      const unitLabel = i.unit_type === 'BOX' ? 'box' : i.base_unit || 'pc';
      lines.push(`• ${i.name} — ${i.qty} ${unitLabel} = ${money(i.line_total)}`);
    }
    lines.push(`Bill Total: ${money(bill.delivered_total)}`);
    lines.push('');
  }

  if (bill.pending_items?.length) {
    lines.push(b('Pending Delivery:'));
    let pendingTotal = 0;
    for (const i of bill.pending_items) {
      const unitLabel = i.unit_type === 'BOX' ? 'box' : i.base_unit || 'pc';
      const lt = Number(i.line_total || 0);
      pendingTotal += lt;
      lines.push(
        lt > 0
          ? `• ${i.name} — ${i.qty} ${unitLabel} = ${money(lt)}`
          : `• ${i.name} — ${i.qty} ${unitLabel}`
      );
    }
    if (pendingTotal > 0) {
      lines.push(`Pending Total: ${money(pendingTotal)}`);
    }
    lines.push('');
  }

  lines.push(`${prevBal.label}: ${prevBal.value}`);
  if (Number(bill.amount_received) > 0) {
    lines.push(`Received (${formatMethod(bill.payment_method)}): ${money(bill.amount_received)}`);
  }
  if (bill.payment_notes) {
    lines.push(`Note: ${bill.payment_notes}`);
  }
  lines.push('------------------------');
  lines.push(b(`${nextBal.label}: ${nextBal.value}${nextBal.isCleared ? ' (Cleared)' : ''}`));
  lines.push('');
  lines.push('Thank you for your business!');
  return lines.join('\n');
}

function findCachedShop(id) {
  const detail = readCache(`shop_detail:${id}`);
  if (detail) return detail;
  const pools = [
    readCache('shops_list'),
    readCache('sync_shops'),
    readCache('today_summary')?.shops,
  ];
  for (const list of pools) {
    if (Array.isArray(list)) {
      const hit = list.find((s) => String(s.id) === String(id));
      if (hit) return hit;
    }
  }
  return null;
}

export default function SimpleShopScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const canSell = hasRole('ADMIN', 'SALES');
  const canDeliver = hasRole('ADMIN', 'DELIVERY');
  const { notify } = useToast();

  const [step, setStep] = useState(1); // 1 Order | 2 Delivery & Payment | 3 Bill
  const [shop, setShop] = useState(() => findCachedShop(id));
  const [nextShop, setNextShop] = useState(() => {
    const cachedToday = readCache('today_summary');
    return cachedToday?.shops?.find((s) => !s.visited_today && String(s.id) !== String(id)) || null;
  });
  const [products, setProducts] = useState(() => readCache('sync_products') || []);
  const [shopPriceMap, setShopPriceMap] = useState(() => {
    const all = readCache('sync_shop_prices');
    return all ? (all[String(id)] || all[Number(id)] || {}) : {};
  });
  const [search, setSearch] = useState('');

  const [cart, setCart] = useState({});
  const [deliveredMap, setDeliveredMap] = useState({});
  const [amountReceived, setAmountReceived] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [saving, setSaving] = useState(false);
  const [savingMode, setSavingMode] = useState(null); // 'order' | 'deliver' | null
  const [savedBill, setSavedBill] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [printingBle, setPrintingBle] = useState(false);
  const [showGstin, setShowGstin] = useState(false);

  // Popovers / Modals
  const [keypadTarget, setKeypadTarget] = useState(null);
  const [priceTarget, setPriceTarget] = useState(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [retForm, setRetForm] = useState({ product: '', qty: '1', unit_price: '', condition: 'GOOD' });
  const [returnSoldItems, setReturnSoldItems] = useState([]);
  const [returnLoading, setReturnLoading] = useState(false);
  const [showReminderModal, setShowReminderModal] = useState(false);
  const [remDays, setRemDays] = useState('26');
  const [remDate, setRemDate] = useState('');

  // Collect payment without new order + History modal
  const [showPayModal, setShowPayModal] = useState(false);
  const [payForm, setPayForm] = useState({ amount: '', method: 'CASH', notes: '' });
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historyItems, setHistoryItems] = useState(() => readCache(`shop_history:${id}`) || []);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Pending orders for this shop (order today -> deliver tomorrow or any later day)
  const [pendingOrders, setPendingOrders] = useState(() => readCache(`pending_orders:${id}`) || []);
  const [deliverOrder, setDeliverOrder] = useState(null);
  const [deliverQtyMap, setDeliverQtyMap] = useState({});
  const [deliverPayAmount, setDeliverPayAmount] = useState('');
  const [deliverPayMethod, setDeliverPayMethod] = useState('CASH');
  const [deliverSaving, setDeliverSaving] = useState(false);

  const load = async () => {
    // 1. Synchronous 0ms hydration from memory/localStorage SWR cache (no waiting, no layout jump!)
    const cachedShop = findCachedShop(id);
    const cachedProds = readCache('sync_products');
    const cachedPriceAll = readCache('sync_shop_prices');
    const cachedPending = readCache(`pending_orders:${id}`);
    const cachedToday = readCache('today_summary');
    if (cachedShop) setShop(cachedShop);
    if (cachedProds?.length) setProducts(cachedProds);
    if (cachedPriceAll) setShopPriceMap(cachedPriceAll[String(id)] || cachedPriceAll[Number(id)] || {});
    if (Array.isArray(cachedPending)) setPendingOrders(cachedPending);
    if (cachedToday?.shops) {
      const up = cachedToday.shops.find((s) => !s.visited_today && String(s.id) !== String(id));
      setNextShop(up || null);
    }

    // 2. Fallback to IndexedDB offline cache if SWR cache is cold
    if (!cachedShop || !cachedProds?.length) {
      const [cShops, cProducts, cPrices] = await Promise.all([
        getCache('shops').catch(() => null),
        getCache('products').catch(() => null),
        getCache('shop_prices').catch(() => null),
      ]);
      const found = (cShops || []).find((s) => String(s.id) === String(id));
      if (found && !cachedShop) setShop(found);
      if (cProducts?.length && !cachedProds?.length) setProducts(cProducts);
      if (cPrices && !cachedPriceAll) setShopPriceMap(cPrices[String(id)] || cPrices[Number(id)] || {});
    }

    // 3. Background refresh with lightweight ?pending=1 query (skips heavy due_today if cached!)
    if (navigator.onLine) {
      try {
        const reqs = [
          api.get(`/shops/${id}/`),
          api.get('/products/sync_snapshot/'),
          api.get(`/orders/?shop=${id}&pending=1&page_size=50`),
        ];
        if (!cachedToday?.shops) reqs.push(api.get('/shops/due_today/?view=summary'));
        const [sRes, snapRes, ordRes, dueRes] = await Promise.all(reqs);

        setShop(sRes.data);
        writeCache(`shop_detail:${id}`, sRes.data);
        setRemDays(String(sRes.data.reminder_days || 26));
        setRemDate(sRes.data.next_visit_date || '');

        const prodList = snapRes.data.products || [];
        const priceAll = snapRes.data.shop_prices || {};
        setProducts(prodList);
        writeCache('sync_products', prodList);
        writeCache('sync_shop_prices', priceAll);
        setShopPriceMap(priceAll[String(id)] || priceAll[Number(id)] || {});

        if (dueRes?.data?.shops) {
          writeCache('today_summary', dueRes.data);
          const upcoming = dueRes.data.shops.find(
            (s) => !s.visited_today && String(s.id) !== String(id)
          );
          setNextShop(upcoming || null);
        }

        const pendList = (ordRes.data?.results || ordRes.data || []).filter(
          (o) =>
            ['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'].includes(o.status) &&
            (o.total_pending_base || 0) > 0
        );
        setPendingOrders(pendList);
        writeCache(`pending_orders:${id}`, pendList);
      } catch {
        // keep cached data if refresh fails
      }
    }
  };

  useEffect(() => {
    setStep(1);
    setCart({});
    setSavedBill(null);
    setDeliverOrder(null);
    setPendingOrders(readCache(`pending_orders:${id}`) || []);
    setHistoryItems(readCache(`shop_history:${id}`) || []);
    load();
  }, [id]);

  const getDefaultShopPrice = (p) => {
    if (!p) return 0;
    const special = shopPriceMap[String(p.id)] ?? shopPriceMap[Number(p.id)];
    return special !== undefined ? Number(special) : Number(p.default_selling_price);
  };

  const getRate = (p) => {
    const e = cart[p.id];
    if (e && e.unit_price !== undefined && e.unit_price !== '') return Number(e.unit_price);
    return getDefaultShopPrice(p);
  };

  const getConv = (p, unitType) => (unitType === 'BOX' ? Number(p.box_conversion_qty || 1) : 1);

  const getMaxDeliverable = (p, orderedQty, unitType) => {
    const conv = getConv(p, unitType);
    const maxUnits = Math.floor(Math.max(0, Number(p.available_stock || 0)) / conv);
    return Math.min(orderedQty, maxUnits);
  };

  const setQty = (productId, newQty) => {
    setCart((prev) => {
      const cur = prev[productId] || { qty: 0, unit_type: 'PIECE' };
      const q = Math.max(0, Math.floor(Number(newQty) || 0));
      return { ...prev, [productId]: { ...cur, qty: q } };
    });
  };

  const updateCart = (productId, patch) => {
    setCart((prev) => {
      const cur = prev[productId] || { qty: 0, unit_type: 'PIECE' };
      return { ...prev, [productId]: { ...cur, ...patch } };
    });
  };

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => p.name.toLowerCase().includes(q) || p.sku?.toLowerCase().includes(q));
  }, [products, search]);

  const selectedList = useMemo(
    () =>
      products
        .filter((p) => (cart[p.id]?.qty || 0) > 0)
        .map((p) => {
          const e = cart[p.id];
          const conv = getConv(p, e.unit_type);
          const rate = getRate(p);
          return {
            product: p,
            qty: e.qty,
            unit_type: e.unit_type,
            conv,
            rate,
            lineTotal: e.qty * conv * rate,
            maxDeliver: getMaxDeliverable(p, e.qty, e.unit_type),
          };
        }),
    [products, cart, shopPriceMap]
  );

  const itemCount = selectedList.length;
  const orderTotal = selectedList.reduce((sum, x) => sum + x.lineTotal, 0);

  const goToStep2 = () => {
    if (!selectedList.length) return;
    const prefilled = {};
    for (const x of selectedList) prefilled[x.product.id] = x.maxDeliver;
    setDeliveredMap(prefilled);
    setAmountReceived('');
    setStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const deliveredTotal = useMemo(
    () =>
      selectedList.reduce((sum, x) => {
        const d = Math.min(x.maxDeliver, Math.max(0, Number(deliveredMap[x.product.id] ?? 0)));
        return sum + d * x.conv * x.rate;
      }, 0),
    [selectedList, deliveredMap]
  );

  const oldBalance = Number(shop?.outstanding_balance || 0);
  const totalDue = oldBalance + deliveredTotal;
  const receivedNum = Number(amountReceived || 0);
  const remainingBalance = totalDue - receivedNum;

  const submitBill = async (orderOnly = false) => {
    if (saving) return;
    setSaving(true);
    setSavingMode(orderOnly ? 'order' : 'deliver');
    try {
      const items = selectedList.map((x) => {
        const dQty = orderOnly
          ? 0
          : Math.min(x.maxDeliver, Math.max(0, Number(deliveredMap[x.product.id] ?? 0)));
        const entry = cart[x.product.id];
        return {
          product: x.product.id,
          unit_type: x.unit_type,
          ordered_qty: x.qty,
          delivered_qty: dQty,
          unit_price: x.rate,
          save_shop_price:
            entry?.unit_price !== undefined
              ? Boolean(entry?.saveForShop ?? true)
              : false,
        };
      });

      if (!navigator.onLine) {
        await queueOfflineOrder({
          shop: Number(id),
          order_date: todayISO(),
          items: items.map((i) => ({
            product: i.product,
            unit_type: i.unit_type,
            ordered_qty: i.ordered_qty,
            unit_price: i.unit_price,
          })),
        });
        setCart({});
        setStep(1);
        notify('Order save ആയി (Offline)', 'info');
        return;
      }

      const { data } = await api.post(`/shops/${id}/quick_bill/`, {
        items,
        amount_received: orderOnly ? 0 : receivedNum,
        payment_method: paymentMethod,
      });

      setSavedBill(data);
      setCart({});
      setDeliveredMap({});
      setAmountReceived('');
      setShowGstin(false);
      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('stock_summary');
      clearCache('deliveries_pending');
      clearCache('sync_shop_prices');
      clearCache('day_close');
      clearCache('pnl');
      clearCache(`pending_orders:${id}`);
      clearCache(`shop_history:${id}`);
      notify(orderOnly ? 'Order save ആയി (Pending delivery)' : 'Order & delivery save ആയി');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
      setSavingMode(null);
    }
  };

  const productStockMap = useMemo(() => {
    const m = {};
    for (const p of products) m[Number(p.id)] = Number(p.available_stock || 0);
    return m;
  }, [products]);

  const openDeliverPending = (order) => {
    const remaining = { ...productStockMap };
    const init = {};
    for (const item of order.items || []) {
      const pend = Number(item.base_quantity_pending || 0);
      if (pend <= 0) continue;
      const pid = Number(item.product);
      const avail = remaining[pid] ?? 0;
      const alloc = Math.min(pend, Math.max(0, avail));
      init[item.id] = alloc;
      remaining[pid] = Math.max(0, avail - alloc);
    }
    setDeliverQtyMap(init);
    setDeliverPayAmount('');
    setDeliverPayMethod('CASH');
    setDeliverOrder(order);
  };

  const deliverModalTotal = useMemo(() => {
    if (!deliverOrder) return 0;
    return (deliverOrder.items || []).reduce((sum, item) => {
      const qty = Math.max(0, Number(deliverQtyMap[item.id] ?? 0));
      return sum + qty * Number(item.unit_price || 0);
    }, 0);
  }, [deliverOrder, deliverQtyMap]);

  const confirmDeliverPending = async () => {
    if (!deliverOrder) return;
    const itemsToSend = (deliverOrder.items || [])
      .map((item) => ({
        item,
        qty: Math.max(0, Number(deliverQtyMap[item.id] ?? 0)),
      }))
      .filter((x) => x.qty > 0);

    if (!itemsToSend.length) {
      notify('കുറഞ്ഞത് 1 quantity എങ്കിലും delivery നൽകുക', 'error');
      return;
    }

    setDeliverSaving(true);
    try {
      const delDate = todayISO();
      const prevBal = oldBalance;
      const { data: delRes } = await api.post('/deliveries/', {
        order: deliverOrder.id,
        delivery_date: delDate,
        notes: 'Delivered from shop screen',
        items: itemsToSend.map((x) => ({
          order_item: x.item.id,
          delivered_base_qty: x.qty,
        })),
      });

      const deliveredAmt = Number(delRes.total_delivered_amount || deliverModalTotal);
      let payAmt = Math.max(0, Number(deliverPayAmount || 0));

      if (payAmt > 0) {
        try {
          await api.post('/finance/payments/', {
            shop: Number(id),
            amount: payAmt,
            payment_method: deliverPayMethod,
            payment_date: delDate,
            notes: `Payment for ${delRes.delivery_number} (${deliverOrder.order_number})`,
          });
        } catch (payErr) {
          payAmt = 0;
          notify(`Delivery saved, but payment failed: ${extractErrorMessage(payErr)}`, 'error');
        }
      }

      const deliveredItems = itemsToSend.map(({ item, qty }) => ({
        name: item.product_name,
        qty,
        unit_type: 'PIECE',
        base_unit: item.base_unit || 'pc',
        unit_price: Number(item.unit_price || 0),
        line_total: qty * Number(item.unit_price || 0),
      }));
      const remainingItems = (deliverOrder.items || [])
        .map((item) => {
          const sent = Number(deliverQtyMap[item.id] ?? 0);
          const rem = Math.max(0, Number(item.base_quantity_pending || 0) - sent);
          return rem > 0
            ? {
                name: item.product_name,
                qty: rem,
                unit_type: 'PIECE',
                base_unit: item.base_unit || 'pc',
                unit_price: Number(item.unit_price || 0),
                line_total: rem * Number(item.unit_price || 0),
              }
            : null;
        })
        .filter(Boolean);

      setSavedBill({
        title: `Delivery save ആയി (${delRes.delivery_number})`,
        shop_name: shop.name,
        shop_phone: shop.phone,
        date: delDate,
        order_number: deliverOrder.order_number,
        old_balance: prevBal,
        delivered_items: deliveredItems,
        pending_items: remainingItems,
        delivered_total: deliveredAmt,
        amount_received: payAmt,
        payment_method: deliverPayMethod,
        new_balance: prevBal + deliveredAmt - payAmt,
      });
      setDeliverOrder(null);
      setDeliverQtyMap({});
      setDeliverPayAmount('');
      setShowGstin(false);
      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('stock_summary');
      clearCache('deliveries_pending');
      clearCache('day_close');
      clearCache('pnl');
      clearCache(`pending_orders:${id}`);
      clearCache(`shop_history:${id}`);
      notify(`Delivery ${delRes.delivery_number} save ആയി`);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setDeliverSaving(false);
    }
  };

  const downloadPdf = async (bill) => {
    setPdfLoading(true);
    try {
      const receipt = isPaymentReceipt(bill);
      const res = await api.post(`/shops/${id}/bill_pdf/`, { ...bill, include_gstin: showGstin }, { responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${receipt ? 'receipt' : 'bill'}_${shop.name.replace(/\s+/g, '_')}_${bill.date}.pdf`;
      a.click();
      window.URL.revokeObjectURL(url);
      notify('PDF download ആയി');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setPdfLoading(false);
    }
  };

  const shareWhatsApp = (bill) => {
    const text = encodeURIComponent(buildShareText(bill, { includeGstin: showGstin, plain: false }));
    const phone = String(bill.shop_phone || '').replace(/\D/g, '');
    const waPhone = phone.length === 10 ? `91${phone}` : phone;
    const webUrl = waPhone ? `https://wa.me/${waPhone}?text=${text}` : `https://wa.me/?text=${text}`;
    const isAndroid = /Android/i.test(navigator.userAgent || '');
    if (isAndroid) {
      const query = waPhone ? `phone=${waPhone}&text=${text}` : `text=${text}`;
      window.location.href = `intent://send?${query}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodeURIComponent(webUrl)};end`;
      return;
    }
    window.open(webUrl, '_blank', 'noopener,noreferrer');
  };

  const openHistory = async () => {
    const cached = readCache(`shop_history:${id}`);
    if (Array.isArray(cached)) {
      setHistoryItems(cached);
      setHistoryLoading(false);
    } else {
      setHistoryItems([]);
      setHistoryLoading(true);
    }
    setShowHistoryModal(true);
    try {
      const { data } = await api.get(`/shops/${id}/history/`);
      const list = data || [];
      setHistoryItems(list);
      writeCache(`shop_history:${id}`, list);
    } catch {
      if (!Array.isArray(cached)) setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleCollectPayment = async (ev) => {
    ev.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payAmt = Number(payForm.amount);
      const payDate = todayISO();
      const prevBal = oldBalance;
      const noteText = (payForm.notes || '').trim();
      const { data: payRes } = await api.post('/finance/payments/', {
        shop: Number(id),
        amount: payAmt,
        payment_method: payForm.method,
        payment_date: payDate,
        notes: noteText,
      });
      const receiptBill = {
        title: `Payment Receipt (${payRes.payment_number})`,
        is_payment_receipt: true,
        shop_id: shop.id,
        shop_name: shop.name,
        shop_phone: shop.phone,
        date: payDate,
        payment_number: payRes.payment_number,
        payment_method: payForm.method,
        payment_notes: noteText,
        old_balance: prevBal,
        delivered_items: [],
        delivered_total: 0,
        pending_items: [],
        amount_received: payAmt,
        new_balance: prevBal - payAmt,
      };
      notify('Payment save ആയി · Receipt ready');
      clearCache(`shop_history:${id}`);
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('day_close');
      clearCache('pnl');
      setShowPayModal(false);
      setPayForm({ amount: '', method: 'CASH', notes: '' });
      setSavedBill(receiptBill);
      setShowGstin(false);
      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelOrder = async (orderId, orderNumber) => {
    if (!window.confirm(`Cancel ${orderNumber}? Stock and shop balance will be reversed.`)) return;
    try {
      await api.post(`/orders/${orderId}/cancel/`, { reason: 'Cancelled from shop history' });
      notify(`${orderNumber} cancelled & reversed`);
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('stock_summary');
      clearCache('deliveries_pending');
      clearCache('day_close');
      clearCache('pnl');
      clearCache(`pending_orders:${id}`);
      clearCache(`shop_history:${id}`);
      openHistory();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  useEffect(() => {
    if (!showReturnModal) return;
    let active = true;
    setReturnLoading(true);
    api
      .get(`/finance/returns/eligible/?shop=${id}`)
      .then(({ data }) => {
        if (!active) return;
        const list = data?.items_by_shop?.[String(id)] || [];
        setReturnSoldItems(list);
      })
      .catch(() => {
        if (active) setReturnSoldItems([]);
      })
      .finally(() => {
        if (active) setReturnLoading(false);
      });
    return () => { active = false; };
  }, [showReturnModal, id]);

  const saveReturn = async (ev) => {
    ev.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const p = products.find((x) => Number(x.id) === Number(retForm.product));
      const price = retForm.unit_price ? Number(retForm.unit_price) : getDefaultShopPrice(p);
      await api.post('/finance/returns/', {
        shop: Number(id),
        return_date: todayISO(),
        reason: `Return (${retForm.condition})`,
        items: [{
          product: Number(retForm.product),
          base_quantity: Number(retForm.qty),
          unit_price: price,
          restock: retForm.condition === 'GOOD',
        }],
      });
      notify('Return save ആയി');
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('stock_summary');
      clearCache(`shop_history:${id}`);
      setShowReturnModal(false);
      setRetForm({ product: '', qty: '1', unit_price: '', condition: 'GOOD' });
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const saveReminder = async (ev) => {
    ev.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await api.patch(`/shops/${id}/`, {
        reminder_days: Number(remDays || 26),
        next_visit_date: remDate || null,
      });
      notify('Reminder save ആയി');
      clearCache('shops_list');
      clearCache('today_summary');
      setShowReminderModal(false);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleKeypadKey = (key) => {
    if (!keypadTarget) return;
    setKeypadTarget((prev) => {
      if (!prev) return null;
      if (key === 'C') return { ...prev, value: '' };
      if (key === 'BACK') return { ...prev, value: prev.value.slice(0, -1) };
      const next = prev.value === '0' ? key : `${prev.value}${key}`;
      return { ...prev, value: next.slice(0, 5) };
    });
  };

  const [isOnline, setIsOnline] = useState(navigator.onLine);
  useEffect(() => {
    const onUp = () => setIsOnline(true);
    const onDown = () => setIsOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  if (!shop) return <SkeletonRows rows={6} />;

  return (
    <div className={step === 1 && itemCount > 0 ? 'space-y-3 pb-24' : 'space-y-3 pb-8'}>
      {!isOnline && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
          Offline Mode — ഇപ്പോൾ എടുക്കുന്ന ഓർഡറുകൾ ഫോണിൽ സേവ് ആകും, ഇന്റർനെറ്റ് വരുമ്പോൾ തനിയെ Sync ആകും.
        </div>
      )}
      {/* Header with subtle More button for rare actions */}
      <div className="flex items-center gap-2">
        {step === 2 ? (
          <button
            type="button"
            onClick={() => setStep(1)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        ) : (
          <Link
            to="/"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold text-brand-900">{shop.name}</h1>
          <p className={`text-xs font-medium ${oldBalance < 0 ? 'text-emerald-700' : 'text-slate-500'}`}>
            {oldBalance < 0
              ? `Advance: ${money(Math.abs(oldBalance))}`
              : `പഴയ ബാക്കി: ${money(oldBalance)}`}
          </p>
        </div>
        {shop.phone && (
          <a
            href={`tel:${shop.phone}`}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-800"
            title={shop.phone}
          >
            <Phone className="h-4 w-4" />
          </a>
        )}
        {(canSell || isAdmin) && (
          <button
            type="button"
            onClick={() => setShowMoreMenu(true)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600"
            title="More"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Top To collect / To give + Quick Collect Payment & History */}
      {step === 1 && (
        <div className={`grid gap-2 ${canSell ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <div className="card p-2.5 text-center">
            <p className="text-[10px] font-bold uppercase text-slate-400">
              {oldBalance >= 0 ? 'To collect' : 'To give'}
            </p>
            <p className={`text-sm font-bold ${oldBalance > 0 ? 'text-rose-600' : oldBalance < 0 ? 'text-emerald-700' : 'text-slate-700'}`}>
              {money(Math.abs(oldBalance))}
            </p>
            {oldBalance > 0 && (
              <button
                type="button"
                onClick={() => {
                  const msg = encodeURIComponent(
                    `Namaskaram ${shop.name},\n\nMY SYNERGY-ലേക്കുള്ള നിലവിലെ ബാക്കി തുക: *${money(oldBalance)}*.\nദയവായി സൗകര്യപ്രദമായ സമയത്ത് പേയ്‌മെന്റ് ചെയ്യുക. നന്ദി!`
                  );
                  const phone = String(shop.phone || '').replace(/\D/g, '');
                  const waPhone = phone.length === 10 ? `91${phone}` : phone;
                  const webUrl = waPhone ? `https://wa.me/${waPhone}?text=${msg}` : `https://wa.me/?text=${msg}`;
                  const isAndroid = /Android/i.test(navigator.userAgent || '');
                  if (isAndroid) {
                    const query = waPhone ? `phone=${waPhone}&text=${msg}` : `text=${msg}`;
                    window.location.href = `intent://send?${query}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodeURIComponent(webUrl)};end`;
                    return;
                  }
                  window.open(webUrl, '_blank', 'noopener,noreferrer');
                }}
                className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <MessageCircle className="h-3 w-3" /> Remind
              </button>
            )}
          </div>
          {canSell && (
            <button
              type="button"
              onClick={() => setShowPayModal(true)}
              className="card flex items-center justify-center p-2.5 text-xs font-bold text-brand-800 hover:bg-brand-50"
            >
              Collect payment
            </button>
          )}
          <button
            type="button"
            onClick={openHistory}
            className="card flex items-center justify-center p-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            History
          </button>
        </div>
      )}

      {/* Step Bar: 1 Order > 2 Delivery & Payment > 3 Bill */}
      {(canSell || step > 1) && (
        <div className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-[11px] font-bold shadow-card">
        <span className={step === 1 ? 'text-brand-800' : step > 1 ? 'text-emerald-700' : 'text-slate-400'}>
          1 Order
        </span>
        <span className="text-slate-300">›</span>
        <span className={step === 2 ? 'text-brand-800' : step > 2 ? 'text-emerald-700' : 'text-slate-400'}>
          2 Delivery & Payment
        </span>
        <span className="text-slate-300">›</span>
        <span className={step === 3 ? 'text-brand-800' : 'text-slate-400'}>
          3 Bill
        </span>
        </div>
      )}

      {step === 1 && (
        <>
          {/* Existing Pending Orders (taken earlier, ready to deliver any day) */}
          {pendingOrders.length > 0 && (
            <div className="card overflow-hidden border-amber-200 bg-amber-50/70">
              <div className="flex items-center justify-between border-b border-amber-200/80 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-amber-900">
                  <Truck className="h-4 w-4 shrink-0" />
                  <span className="text-xs font-bold uppercase tracking-wide">
                    Pending Orders ({pendingOrders.length})
                  </span>
                </div>
                <span className="text-[11px] font-medium text-amber-800">
                  നിലവിലെ Orders
                </span>
              </div>
              <div className="divide-y divide-amber-200/60">
                {pendingOrders.map((o) => {
                  const pendItems = (o.items || []).filter((i) => Number(i.base_quantity_pending || 0) > 0);
                  const pendAmt = pendItems.reduce(
                    (sum, i) => sum + Number(i.base_quantity_pending || 0) * Number(i.unit_price || 0),
                    0
                  );
                  return (
                    <div key={o.id} className="space-y-2 p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900">
                            {o.order_number} · {formatDate(o.order_date)}
                          </p>
                          <p className="text-[11px] font-semibold text-amber-800">
                            {o.status === 'PARTIALLY_DELIVERED' ? 'Partially delivered' : 'Pending delivery'}
                          </p>
                        </div>
                        {canDeliver && (
                          <button
                            type="button"
                            onClick={() => openDeliverPending(o)}
                            className="btn-primary shrink-0 px-3.5 py-2 text-xs font-bold"
                          >
                            <Truck className="h-3.5 w-3.5" /> Deliver
                          </button>
                        )}
                      </div>
                      <div className="space-y-0.5 text-xs text-slate-700">
                        {pendItems.map((i, idx) => (
                          <div key={i.id} className="flex justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="w-5 shrink-0 text-[11px] font-bold text-amber-800/70">{idx + 1}.</span>
                              <span className="truncate">{i.product_name}</span>
                            </span>
                            <span className="shrink-0 font-semibold text-slate-900">
                              {i.base_quantity_pending} {i.base_unit || 'pc'} pending
                            </span>
                          </div>
                        ))}
                      </div>
                      <p className="text-right text-xs font-bold text-brand-900">
                        Pending value: {money(pendAmt)}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {canSell ? (
            <>
          {/* New Order Header when pending orders exist */}
          {pendingOrders.length > 0 && (
            <p className="pt-1 text-xs font-bold uppercase tracking-wide text-slate-500">
              New Order · പുതിയ Order ചേർക്കുക
            </p>
          )}

          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
            <input
              className="input py-2.5 pl-10 text-base"
              placeholder="Product തിരയുക..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {!products.length ? (
            <div className="card p-8 text-center">
              <p className="text-base font-bold text-slate-800">Products ഒന്നുമില്ല</p>
              <p className="mt-1 text-sm text-slate-500">ആദ്യം Stock / Products ചേർക്കുക.</p>
              <Link to="/stock" className="btn-primary mt-4 px-6 py-3">Stock ചേർക്കുക</Link>
            </div>
          ) : (
            <div className="card divide-y divide-slate-100 overflow-hidden">
              {filteredProducts.map((p) => {
                const e = cart[p.id] || { qty: 0, unit_type: 'PIECE' };
                const hasBox = Number(p.box_conversion_qty || 1) > 1;
                const rate = getRate(p);
                const conv = getConv(p, e.unit_type);
                const lineTotal = e.qty * conv * rate;

                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2.5 ${
                      e.qty > 0 ? 'bg-brand-50/50' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-slate-900">{p.name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <button
                          type="button"
                          onClick={() =>
                            setPriceTarget({
                              product: p,
                              value: String(rate),
                              saveForShop: e.saveForShop ?? true,
                            })
                          }
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold active:scale-95 ${
                            rate !== Number(p.default_selling_price)
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-brand-50 text-brand-800'
                          }`}
                          title="Tap to change price for this shop"
                        >
                          {money(rate)}
                          <span className="text-[10px] opacity-75">✎</span>
                        </button>
                        <span>Stock: {p.available_stock}</span>
                        {e.qty > 0 && (
                          <span className="font-bold text-brand-800">{money(lineTotal)}</span>
                        )}
                      </div>
                    </div>

                    {hasBox && (
                      <button
                        type="button"
                        onClick={() =>
                          updateCart(p.id, { unit_type: e.unit_type === 'BOX' ? 'PIECE' : 'BOX' })
                        }
                        className="shrink-0 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-brand-900"
                      >
                        {e.unit_type === 'BOX' ? 'Box' : 'Pc'}
                      </button>
                    )}

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setQty(p.id, e.qty - 1)}
                        className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900 active:scale-95"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setKeypadTarget({ product: p, value: e.qty > 0 ? String(e.qty) : '' })}
                        className="flex h-9 min-w-[2.5rem] items-center justify-center rounded-xl bg-white px-2 text-base font-bold text-slate-900 ring-1 ring-slate-200"
                      >
                        {e.qty}
                      </button>
                      <button
                        type="button"
                        onClick={() => setQty(p.id, e.qty + 1)}
                        className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-800 text-white active:scale-95"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Sticky Bar with ONE main button: Next */}
          {itemCount > 0 && (
            <div className="fixed inset-x-0 bottom-[68px] z-20 px-4 lg:bottom-4 lg:left-56">
              <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-2xl bg-brand-800 px-4 py-3 text-white shadow-xl">
                <div>
                  <p className="text-xs text-brand-200">{itemCount} item{itemCount === 1 ? '' : 's'}</p>
                  <p className="text-lg font-bold text-gold-200">{money(orderTotal)}</p>
                </div>
                <button
                  type="button"
                  onClick={goToStep2}
                  className="btn-gold px-7 py-2.5 text-base font-bold"
                >
                  Next
                </button>
              </div>
            </div>
          )}
            </>
          ) : pendingOrders.length === 0 ? (
            <div className="card p-6 text-center">
              <p className="text-sm font-bold text-slate-800">No pending deliveries</p>
              <p className="mt-1 text-xs text-slate-500">
                ഈ shop-ലേക്ക് delivery ചെയ്യാനുള്ള pending orders ഒന്നുമില്ല.
              </p>
            </div>
          ) : null}
        </>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="card divide-y divide-slate-100 overflow-hidden">
            {selectedList.map((x) => {
              const delQty = Math.min(x.maxDeliver, Math.max(0, Number(deliveredMap[x.product.id] ?? 0)));
              const pendQty = Math.max(0, x.qty - delQty);
              const delAmt = delQty * x.conv * x.rate;
              return (
                <div key={x.product.id} className="space-y-2 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900">{x.product.name}</p>
                      <p className="text-xs text-slate-500">
                        Order: {x.qty} · Stock: {x.product.available_stock}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-bold text-brand-800">{money(delAmt)}</p>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold">
                      <span className="text-brand-800">കൊടുത്തത്</span>
                      {pendQty > 0 && (
                        <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">
                          Pending: {pendQty}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setDeliveredMap((prev) => ({
                            ...prev,
                            [x.product.id]: Math.max(0, delQty - 1),
                          }))
                        }
                        className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-8 text-center text-base font-bold text-slate-900">{delQty}</span>
                      <button
                        type="button"
                        disabled={delQty >= x.maxDeliver}
                        onClick={() =>
                          setDeliveredMap((prev) => ({
                            ...prev,
                            [x.product.id]: Math.min(x.maxDeliver, delQty + 1),
                          }))
                        }
                        className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-800 text-white disabled:opacity-40"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card space-y-2 p-4 text-sm">
            <div className="flex justify-between text-slate-600">
              <span>{oldBalance < 0 ? 'Previous Advance' : 'പഴയ ബാക്കി'}</span>
              <span className={`font-semibold ${oldBalance < 0 ? 'text-emerald-700' : 'text-slate-900'}`}>
                {money(Math.abs(oldBalance))}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Bill തുക</span>
              <span className="font-semibold text-brand-800">+ {money(deliveredTotal)}</span>
            </div>
            <div className="flex justify-between border-t border-gold-200 pt-2 text-base font-bold">
              <span className="text-brand-900">{totalDue < 0 ? 'Advance Balance' : 'ആകെ ബാക്കി'}</span>
              <span className={totalDue < 0 ? 'text-emerald-700' : 'text-brand-900'}>
                {money(Math.abs(totalDue))}
              </span>
            </div>
          </div>

          <div className="card space-y-3 p-4">
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'CASH', label: 'Cash' },
                { id: 'UPI', label: 'UPI' },
                { id: 'BANK_TRANSFER', label: 'Bank' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPaymentMethod(m.id)}
                  className={`rounded-xl py-2.5 text-sm font-bold ${
                    paymentMethod === m.id ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <input
              type="number"
              inputMode="decimal"
              min="0"
              placeholder="കിട്ടിയ തുക"
              className="input py-3 text-xl font-bold"
              value={amountReceived}
              onChange={(e) => setAmountReceived(e.target.value)}
            />

            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setAmountReceived(String(Math.max(0, totalDue)))} className="btn-secondary py-2.5 text-sm font-bold">
                Full
              </button>
              <button type="button" onClick={() => setAmountReceived('0')} className="btn-secondary py-2.5 text-sm font-bold">
                No payment
              </button>
            </div>

            <div className="flex justify-between border-t border-slate-100 pt-3 text-lg font-bold">
              <span className="text-brand-900">{remainingBalance < 0 ? 'Advance Balance' : 'ബാക്കി തുക'}</span>
              <span className={remainingBalance > 0 ? 'text-rose-600' : 'text-emerald-700'}>
                {money(Math.abs(remainingBalance))}
                {remainingBalance === 0 ? ' (Cleared)' : ''}
              </span>
            </div>
          </div>

          {/* Two clear actions: Save Order Only (deliver later) vs Deliver Now & Save */}
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={saving}
              onClick={() => submitBill(true)}
              className="btn-gold w-full py-3.5 text-base font-bold disabled:opacity-60"
            >
              {savingMode === 'order' ? 'Saving...' : 'Save Order Only (പിന്നീട് കൊടുക്കാൻ)'}
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => submitBill(false)}
              className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-60"
            >
              {savingMode === 'deliver' ? 'Saving...' : 'Deliver Now & Save (ഇപ്പോൾ കൊടുക്കുക)'}
            </button>
          </div>
        </div>
      )}

      {step === 3 && savedBill && (() => {
        const receipt = isPaymentReceipt(savedBill);
        const orderOnly = isOrderOnlyBill(savedBill);
        const docBadge = receipt ? 'PAYMENT RECEIPT' : orderOnly ? 'ORDER SUMMARY' : 'SALES BILL';
        const prevBal = formatBalanceText(savedBill.old_balance, 'Previous Balance', 'Previous Advance');
        const nextBal = formatBalanceText(savedBill.new_balance, 'Balance Due', 'Advance Balance');
        const deliveredItems = savedBill.delivered_items || [];
        const pendingItems = savedBill.pending_items || [];
        const pendingTotal = pendingItems.reduce((sum, i) => sum + Number(i.line_total || 0), 0);
        const refNo = receipt
          ? savedBill.payment_number
          : (savedBill.delivery_number || savedBill.order_number);

        return (
          <div className="space-y-4">
            {/* Compact Status Banner */}
            <div className="flex items-center gap-2.5 rounded-2xl bg-emerald-50 p-3.5 text-emerald-900 ring-1 ring-emerald-200">
              <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600" />
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{savedBill.title || (receipt ? 'Payment saved' : orderOnly ? 'Order saved' : 'Bill saved')}</p>
                <p className="text-xs text-emerald-800">
                  {nextBal.label}: <strong>{nextBal.value}</strong>
                  {nextBal.isCleared ? ' · Cleared' : ''}
                </p>
              </div>
            </div>

            {/* Branded Professional Bill / Receipt Card */}
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-card">
              {/* Header Strip */}
              <div className="border-b-2 border-gold-400 bg-brand-800 px-4 py-4 text-white">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white p-1 shadow-sm">
                      <img src="/notif-icon.png" alt="MY SYNERGY" className="h-full w-full object-contain" />
                    </div>
                    <div>
                      <p className="text-base font-bold leading-tight tracking-wide">MY SYNERGY</p>
                      <p className="text-[11px] text-brand-100">Changaramkulam, Malappuram 679575</p>
                      <p className="text-[11px] text-brand-100">+91 96567 13500</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold tracking-wider ${
                      receipt
                        ? 'bg-emerald-100 text-emerald-900'
                        : orderOnly
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-gold-300 text-brand-950'
                    }`}
                  >
                    {docBadge}
                  </span>
                </div>
                {showGstin && (
                  <p className="mt-2 border-t border-white/15 pt-1.5 text-[11px] font-medium text-gold-200">
                    GSTIN: 32FKQPP8317A1Z3
                  </p>
                )}
              </div>

              {/* Metadata Grid */}
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-b border-slate-100 bg-slate-50/70 px-4 py-3 text-xs">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Shop</p>
                  <p className="truncate font-bold text-slate-900">{savedBill.shop_name}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Date</p>
                  <p className="font-bold text-slate-900">{formatBillDate(savedBill.date)}</p>
                </div>
                {refNo && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      {receipt ? 'Receipt No' : savedBill.delivery_number ? 'Bill No' : 'Order No'}
                    </p>
                    <p className="font-semibold text-slate-800">{refNo}</p>
                  </div>
                )}
                {Number(savedBill.amount_received) > 0 && (
                  <div className={refNo ? 'text-right' : ''}>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Mode</p>
                    <p className="font-semibold text-slate-800">{formatMethod(savedBill.payment_method)}</p>
                  </div>
                )}
              </div>

              {/* Delivered Items Table */}
              {deliveredItems.length > 0 && (
                <div className="px-4 py-3">
                  <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-brand-800">Delivered Items</p>
                  <div className="divide-y divide-slate-100">
                    {deliveredItems.map((i, idx) => {
                      const unitLabel = i.unit_type === 'BOX' ? 'box' : i.base_unit || 'pc';
                      return (
                        <div key={idx} className="flex items-center justify-between gap-2 py-2 text-xs">
                          <div className="flex min-w-0 items-start gap-1.5">
                            <span className="w-5 shrink-0 text-[11px] font-bold text-slate-400">{idx + 1}.</span>
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-slate-900">{i.name}</p>
                              <p className="text-[11px] text-slate-500">
                                {i.qty} {unitLabel}{Number(i.unit_price) > 0 ? ` × ${money(i.unit_price)}` : ''}
                              </p>
                            </div>
                          </div>
                          <p className="shrink-0 font-bold text-slate-900">{money(i.line_total)}</p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Pending Items Box */}
              {pendingItems.length > 0 && (
                <div className="mx-4 my-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">
                    Pending Delivery (Not billed yet)
                  </p>
                  <div className="space-y-1 text-xs text-slate-800">
                    {pendingItems.map((i, idx) => {
                      const unitLabel = i.unit_type === 'BOX' ? 'box' : i.base_unit || 'pc';
                      const lt = Number(i.line_total || 0);
                      return (
                        <div key={idx} className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="w-5 shrink-0 text-[11px] font-bold text-amber-700/80">{idx + 1}.</span>
                            <span className="truncate">{i.name} ({i.qty} {unitLabel})</span>
                          </span>
                          {lt > 0 && <span className="shrink-0 font-semibold">{money(lt)}</span>}
                        </div>
                      );
                    })}
                  </div>
                  {pendingTotal > 0 && (
                    <div className="mt-2 flex justify-between border-t border-amber-200/80 pt-1.5 text-xs font-bold text-amber-900">
                      <span>Pending Total</span>
                      <span>{money(pendingTotal)}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Account Summary (zero minus signs!) */}
              <div className="space-y-2 border-t border-slate-100 px-4 py-3.5 text-sm">
                <div className="flex items-center justify-between text-slate-600">
                  <span>{prevBal.label}</span>
                  <span className={`font-semibold ${prevBal.isAdvance ? 'text-emerald-700' : 'text-slate-900'}`}>
                    {prevBal.value}
                  </span>
                </div>

                {Number(savedBill.delivered_total) > 0 && (
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Bill Total</span>
                    <span className="font-semibold text-brand-800">{money(savedBill.delivered_total)}</span>
                  </div>
                )}

                {Number(savedBill.amount_received) > 0 && (
                  <div className="flex items-center justify-between text-slate-600">
                    <span>Amount Received ({formatMethod(savedBill.payment_method)})</span>
                    <span className="font-semibold text-emerald-700">{money(savedBill.amount_received)}</span>
                  </div>
                )}

                {savedBill.payment_notes && (
                  <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                    <span className="font-semibold text-slate-700">Note:</span> {savedBill.payment_notes}
                  </div>
                )}

                <div className="flex items-center justify-between border-t-2 border-gold-300 pt-2.5 text-base font-bold">
                  <span className="text-brand-900">{nextBal.label}</span>
                  <span className={nextBal.isAdvance || nextBal.isCleared ? 'text-emerald-700' : 'text-rose-600'}>
                    {nextBal.value}
                    {nextBal.isCleared && <span className="ml-1.5 text-xs font-semibold">(Cleared)</span>}
                  </span>
                </div>
              </div>

              {/* Clean Footer */}
              <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-center text-[11px] font-medium text-slate-500">
                Thank you for your business!
              </div>
            </div>

            <label className="card flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-sm">
              <div>
                <p className="font-bold text-slate-800">Include GSTIN on bill</p>
                <p className="text-[11px] text-slate-500">Optional · 32FKQPP8317A1Z3</p>
              </div>
              <input
                type="checkbox"
                className="h-5 w-5 accent-brand-800"
                checked={showGstin}
                onChange={(e) => setShowGstin(e.target.checked)}
              />
            </label>

            {/* Primary share action */}
            <button
              type="button"
              onClick={() => shareWhatsApp(savedBill)}
              className="btn-gold w-full py-4 text-lg font-bold"
            >
              <MessageCircle className="h-5 w-5" /> {receipt ? 'Share receipt' : orderOnly ? 'Share order' : 'Share bill'}
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={pdfLoading}
                onClick={() => downloadPdf(savedBill)}
                className="btn-secondary w-full py-3 text-sm font-bold"
              >
                <Download className="h-4 w-4" />{' '}
                {pdfLoading ? 'Generating...' : receipt ? 'PDF Receipt' : orderOnly ? 'PDF Order' : 'PDF Bill'}
              </button>
              <button
                type="button"
                onClick={() => setShowPrintModal(true)}
                className="btn-secondary w-full border-brand-300 bg-brand-50/70 py-3 text-sm font-bold text-brand-900 hover:bg-brand-100"
              >
                <Printer className="h-4 w-4" /> Print
              </button>
            </div>

            {/* Next shop button */}
            {nextShop ? (
              <button
                type="button"
                onClick={() => navigate(`/shops/${nextShop.id}`)}
                className="btn-primary w-full py-3.5 text-base font-bold"
              >
                Next shop: {nextShop.name} <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <Link to="/" className="btn-primary w-full py-3.5 text-base font-bold">
                Today-ലേക്ക് മടങ്ങുക
              </Link>
            )}
          </div>
        );
      })()}

      {/* Mini Thermal / Bluetooth Print Modal */}
      <Modal open={showPrintModal} onClose={() => !printingBle && setShowPrintModal(false)} title="Print Receipt (Mini Printer)">
        {savedBill && (
          <div className="space-y-2.5">
            <p className="text-xs text-slate-500">
              നിങ്ങളുടെ Bluetooth / Portable Thermal Printer (58mm) തിരഞ്ഞെടുക്കുക:
            </p>
            <button
              type="button"
              disabled={printingBle}
              onClick={async () => {
                setPrintingBle(true);
                try {
                  const devName = await printViaBluetoothBle(savedBill, { includeGstin: showGstin });
                  notify(`Printed on ${devName}`);
                  setShowPrintModal(false);
                } catch (err) {
                  notify(err?.message || 'Bluetooth print failed', 'error');
                } finally {
                  setPrintingBle(false);
                }
              }}
              className="btn-primary w-full py-3.5 text-sm font-bold"
            >
              <Printer className="h-4 w-4" />
              {printingBle ? 'Connecting & Printing...' : 'Bluetooth Printer (Direct)'}
            </button>
            <button
              type="button"
              onClick={() => {
                printViaRawBt(savedBill, { includeGstin: showGstin });
                setShowPrintModal(false);
              }}
              className="btn-secondary w-full py-3 text-sm font-bold"
            >
              RawBT App (Classic Bluetooth)
            </button>
            <button
              type="button"
              onClick={() => {
                setShowPrintModal(false);
                printViaBrowser58mm(savedBill, { includeGstin: showGstin });
              }}
              className="btn-secondary w-full py-3 text-sm font-bold"
            >
              Phone Print (58mm Receipt)
            </button>
          </div>
        )}
      </Modal>

      {/* More Menu Modal (rare actions: Return, Reminder, Price Edit) */}
      <Modal open={showMoreMenu} onClose={() => setShowMoreMenu(false)} title="More">
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => { setShowMoreMenu(false); setShowReturnModal(true); }}
            className="btn-secondary w-full justify-start py-3.5 text-sm font-bold"
          >
            Return ചേർക്കുക
          </button>
          <button
            type="button"
            onClick={() => { setShowMoreMenu(false); setShowReminderModal(true); }}
            className="btn-secondary w-full justify-start py-3.5 text-sm font-bold"
          >
            Reminder ({shop.next_visit_date ? formatDate(shop.next_visit_date) : `Every ${shop.reminder_days || 26}d`})
          </button>
          {products.length > 0 && (
            <div className="border-t border-slate-100 pt-2">
              <p className="mb-1.5 text-xs font-bold text-slate-500">ഈ shop-ന്റെ വില മാറ്റുക (Price Edit)</p>
              <select
                className="input py-2.5 text-sm"
                defaultValue=""
                onChange={(e) => {
                  const p = products.find((x) => Number(x.id) === Number(e.target.value));
                  if (p) {
                    setShowMoreMenu(false);
                    setPriceTarget({ product: p, value: String(getRate(p)) });
                  }
                }}
              >
                <option value="">Select product...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({money(getRate(p))})</option>
                ))}
              </select>
            </div>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={async () => {
                setShowMoreMenu(false);
                const ok = window.confirm(
                  `Delete "${shop.name}"?\n\nIf this shop has past orders/payments/ledger history, it will be deactivated safely instead of removed.`
                );
                if (!ok) return;
                try {
                  const { data } = await api.delete(`/shops/${shop.id}/`);
                  notify(data?.detail || `${shop.name} deleted.`);
                  clearCache('shops_list');
                  clearCache('sync_shops');
                  clearCache('today_summary');
                  removeCacheKey('shops');
                  navigate('/shops');
                } catch (err) {
                  notify(extractErrorMessage(err), 'error');
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 py-3 text-sm font-bold text-rose-700 hover:bg-rose-100"
            >
              <Trash2 className="h-4 w-4" /> Delete Shop
            </button>
          )}
        </div>
      </Modal>

      {/* Number Keypad Modal */}
      <Modal
        open={Boolean(keypadTarget)}
        onClose={() => setKeypadTarget(null)}
        title={keypadTarget?.product?.name || 'Quantity'}
      >
        {keypadTarget && (
          <div className="space-y-4">
            <div className="rounded-xl bg-brand-50 py-4 text-center text-3xl font-bold text-brand-900">
              {keypadTarget.value || '0'}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'BACK'].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => handleKeypadKey(k)}
                  className="flex h-14 items-center justify-center rounded-xl bg-slate-100 text-xl font-bold text-slate-900 active:bg-slate-200"
                >
                  {k === 'BACK' ? <Delete className="h-5 w-5" /> : k}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setQty(keypadTarget.product.id, Number(keypadTarget.value || 0));
                setKeypadTarget(null);
              }}
              className="btn-primary w-full py-3.5 text-base font-bold"
            >
              Done
            </button>
          </div>
        )}
      </Modal>

      {/* Edit Price Modal */}
      <Modal
        open={Boolean(priceTarget)}
        onClose={() => setPriceTarget(null)}
        title={priceTarget ? `വില: ${priceTarget.product.name}` : 'Edit Price'}
      >
        {priceTarget && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateCart(priceTarget.product.id, {
                unit_price: priceTarget.value,
                saveForShop: priceTarget.saveForShop ?? true,
              });
              setPriceTarget(null);
            }}
            className="space-y-4"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Default Rate: <strong>{money(priceTarget.product.default_selling_price)}</strong></span>
              <button
                type="button"
                onClick={() =>
                  setPriceTarget({
                    ...priceTarget,
                    value: String(priceTarget.product.default_selling_price),
                  })
                }
                className="font-semibold text-brand-700 underline"
              >
                Reset to Default
              </button>
            </div>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              autoFocus
              className="input py-3 text-2xl font-bold"
              value={priceTarget.value}
              onChange={(e) => setPriceTarget({ ...priceTarget, value: e.target.value })}
            />
            <label className="flex items-center gap-2.5 rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={priceTarget.saveForShop ?? true}
                onChange={(e) => setPriceTarget({ ...priceTarget, saveForShop: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-brand-700"
              />
              <span>ഈ കടയ്ക്ക് സ്ഥിരം റേറ്റ് ആക്കുക (Save for this shop)</span>
            </label>
            <button type="submit" className="btn-primary w-full py-3.5 text-base font-bold">
              Save Price
            </button>
          </form>
        )}
      </Modal>

      {/* Return Modal with Condition: Good / Damaged / Expired */}
      <Modal open={showReturnModal} onClose={() => !saving && setShowReturnModal(false)} title="Return ചേർക്കുക">
        <form onSubmit={saveReturn} className="space-y-3">
          {returnLoading ? (
            <p className="py-4 text-center text-xs text-slate-500">Loading sold items...</p>
          ) : returnSoldItems.length === 0 ? (
            <p className="rounded-xl bg-amber-50 p-3 text-center text-xs font-semibold text-amber-800">
              ഈ shop-ലേക്ക് ഇതുവരെ sale / delivery നടന്നിട്ടില്ല.
            </p>
          ) : (
            <>
              <select
                className="input py-3 text-base"
                required
                value={retForm.product}
                onChange={(ev) => {
                  const p = returnSoldItems.find((x) => Number(x.id) === Number(ev.target.value));
                  setRetForm({ ...retForm, product: ev.target.value, unit_price: p ? String(p.last_price) : '' });
                }}
              >
                <option value="">Select sold product...</option>
                {returnSoldItems.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (Sold: {p.sold_qty})
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: 'GOOD', label: 'Good' },
                  { id: 'DAMAGED', label: 'Damaged' },
                  { id: 'EXPIRED', label: 'Expired' },
                ].map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setRetForm({ ...retForm, condition: c.id })}
                    className={`rounded-xl py-2.5 text-xs font-bold ${
                      retForm.condition === c.id ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                {retForm.condition === 'GOOD'
                  ? 'Good items return to sellable stock.'
                  : 'Kept separately — never sold again.'}
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <input type="number" min="1" required placeholder="Qty" className="input py-3 text-base" value={retForm.qty} onChange={(ev) => setRetForm({ ...retForm, qty: ev.target.value })} />
                <input type="number" step="0.01" placeholder="Price" className="input py-3 text-base" value={retForm.unit_price} onChange={(ev) => setRetForm({ ...retForm, unit_price: ev.target.value })} />
              </div>
              <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
                {saving ? 'Saving...' : 'Save'}
              </button>
            </>
          )}
        </form>
      </Modal>

      {/* Collect Payment Modal (without new order) */}
      <Modal
        open={showPayModal}
        onClose={() => !saving && setShowPayModal(false)}
        title="Collect payment"
        subtitle={shop?.name || ''}
      >
        <form onSubmit={handleCollectPayment} className="space-y-3">
          <div
            className={`rounded-xl border p-3.5 text-center ${
              oldBalance > 0
                ? 'border-rose-200 bg-rose-50/70'
                : oldBalance < 0
                  ? 'border-emerald-200 bg-emerald-50/70'
                  : 'border-slate-200 bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              {oldBalance > 0
                ? 'പഴയ ബാക്കി · Old Balance'
                : oldBalance < 0
                  ? 'Advance Balance'
                  : 'ബാക്കി ഒന്നുമില്ല · Balance'}
            </p>
            <p
              className={`mt-0.5 text-2xl font-bold ${
                oldBalance > 0 ? 'text-rose-600' : oldBalance < 0 ? 'text-emerald-700' : 'text-slate-700'
              }`}
            >
              {money(Math.abs(oldBalance))}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'CASH', label: 'Cash' },
              { id: 'UPI', label: 'UPI' },
              { id: 'BANK_TRANSFER', label: 'Bank' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setPayForm({ ...payForm, method: m.id })}
                className={`rounded-xl py-2.5 text-sm font-bold ${
                  payForm.method === m.id ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <input
            type="number"
            inputMode="decimal"
            min="1"
            step="0.01"
            required
            autoFocus
            placeholder="₹ Amount"
            className="input py-3 text-xl font-bold"
            value={payForm.amount}
            onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
          />
          {Number(payForm.amount) > 0 && (() => {
            const nextBal = formatBalanceText(
              oldBalance - Number(payForm.amount),
              'പുതിയ ബാക്കി',
              'Advance Balance'
            );
            return (
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm">
                <span className="font-semibold text-slate-600">{nextBal.label}</span>
                <span
                  className={`font-bold ${
                    nextBal.isAdvance || nextBal.isCleared ? 'text-emerald-700' : 'text-rose-600'
                  }`}
                >
                  {nextBal.value}
                  {nextBal.isCleared ? ' (Cleared)' : ''}
                </span>
              </div>
            );
          })()}
          <input
            type="text"
            placeholder="Note (optional, e.g. Credit cleared)"
            className="input py-2.5 text-sm"
            value={payForm.notes}
            onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })}
          />
          {oldBalance > 0 && (
            <button
              type="button"
              onClick={() => setPayForm({ ...payForm, amount: String(oldBalance) })}
              className="btn-secondary w-full py-2 text-xs font-bold"
            >
              Full ({money(oldBalance)})
            </button>
          )}
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Save & Generate Receipt'}
          </button>
        </form>
      </Modal>

      {/* History Modal */}
      <Modal open={showHistoryModal} onClose={() => setShowHistoryModal(false)} title="History">
        <div className="space-y-2">
          {historyLoading && !historyItems.length ? (
            <SkeletonRows rows={4} />
          ) : (
            <>
              {historyItems.map((h) => (
                <div key={`${h.type}-${h.id}`} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-900">
                        {h.type} · {h.title}
                      </p>
                      <p className="text-[11px] text-slate-500">{formatDate(h.date)} · {h.subtitle}</p>
                    </div>
                    <p className="text-sm font-bold text-brand-800">{money(h.amount)}</p>
                  </div>
                  <div className="mt-2 flex gap-2">
                    {(h.type === 'BILL' || h.type === 'PAYMENT') && h.bill && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowHistoryModal(false);
                          setSavedBill(h.bill);
                          setShowGstin(false);
                          setStep(3);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="rounded-lg bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-800"
                      >
                        {h.type === 'PAYMENT' ? 'View / Share Receipt' : 'View / Share Bill'}
                      </button>
                    )}
                    {canSell && h.type === 'ORDER' && h.status === 'DELIVERED' && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const firstItem = (h.items || [])[0];
                            const matched = firstItem
                              ? products.find((p) => p.name === firstItem.name)
                              : null;
                            setRetForm({
                              product: matched ? String(matched.id) : '',
                              qty: '1',
                              unit_price: firstItem?.unit_price
                                ? String(firstItem.unit_price)
                                : matched
                                  ? String(getDefaultShopPrice(matched))
                                  : '',
                              condition: 'GOOD',
                            });
                            setShowHistoryModal(false);
                            setShowReturnModal(true);
                          }}
                          className="rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800"
                        >
                          Return
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCancelOrder(h.id, h.title)}
                          className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700"
                        >
                          Cancel / Reverse
                        </button>
                      </>
                    )}
                    {canSell && h.type === 'ORDER' && h.status !== 'DELIVERED' && h.status !== 'CANCELLED' && (
                      <button
                        type="button"
                        onClick={() => handleCancelOrder(h.id, h.title)}
                        className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700"
                      >
                        Cancel Order
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {!historyItems.length && (
                <p className="py-6 text-center text-xs text-slate-400">No history yet.</p>
              )}
            </>
          )}
        </div>
      </Modal>

      {/* Reminder Modal */}
      <Modal open={showReminderModal} onClose={() => !saving && setShowReminderModal(false)} title="അടുത്ത visit reminder">
        <form onSubmit={saveReminder} className="space-y-4">
          <div className="grid grid-cols-5 gap-1.5">
            {['1', '7', '14', '26', '30'].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => { setRemDays(d); setRemDate(''); }}
                className={`rounded-xl py-2.5 text-xs font-bold ${
                  remDays === d && !remDate ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {d === '1' ? 'Daily' : `${d}d`}
              </button>
            ))}
          </div>
          {String(remDays).trim() !== '1' && (
            <input type="date" className="input py-2.5 text-base" value={remDate} onChange={(ev) => setRemDate(ev.target.value)} />
          )}
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Save'}
          </button>
        </form>
      </Modal>

      {/* Deliver Pending Order Modal (full or partial + optional payment) */}
      <Modal
        open={Boolean(deliverOrder)}
        onClose={() => !deliverSaving && setDeliverOrder(null)}
        title={deliverOrder ? `Deliver ${deliverOrder.order_number}` : 'Deliver Order'}
      >
        {deliverOrder && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              Order date: {formatDate(deliverOrder.order_date)} · കൊടുത്ത എണ്ണം മാത്രം stock-ൽ നിന്ന് കുറയും, balance-ൽ കേറും.
            </p>

            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {(deliverOrder.items || [])
                .filter((item) => Number(item.base_quantity_pending || 0) > 0)
                .map((item) => {
                  const pend = Number(item.base_quantity_pending || 0);
                  const avail = productStockMap[Number(item.product)] ?? 0;
                  const maxDel = Math.min(pend, Math.max(0, avail));
                  const qty = Math.min(maxDel, Math.max(0, Number(deliverQtyMap[item.id] ?? 0)));
                  const lineAmt = qty * Number(item.unit_price || 0);
                  return (
                    <div key={item.id} className="space-y-1.5 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">{item.product_name}</p>
                          <p className="text-[11px] text-slate-500">
                            Pending: {pend} {item.base_unit || 'pc'} · Stock:{' '}
                            <span className={avail < pend ? 'font-bold text-rose-600' : 'font-semibold text-emerald-700'}>
                              {avail}
                            </span>
                          </p>
                        </div>
                        <p className="shrink-0 text-sm font-bold text-brand-800">{money(lineAmt)}</p>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-brand-800">ഇന്ന് കൊടുക്കുന്നത്</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setDeliverQtyMap((prev) => ({
                                ...prev,
                                [item.id]: Math.max(0, qty - 1),
                              }))
                            }
                            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                          <span className="w-9 text-center text-base font-bold text-slate-900">{qty}</span>
                          <button
                            type="button"
                            disabled={qty >= maxDel}
                            onClick={() =>
                              setDeliverQtyMap((prev) => ({
                                ...prev,
                                [item.id]: Math.min(maxDel, qty + 1),
                              }))
                            }
                            className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-800 text-white disabled:opacity-40"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>

            {(() => {
              const prev = formatBalanceText(oldBalance, 'പഴയ ബാക്കി', 'Previous Advance');
              const total = formatBalanceText(oldBalance + deliverModalTotal, 'ആകെ ബാക്കി', 'Advance Balance');
              return (
                <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>{prev.label}</span>
                    <span className={`font-semibold ${prev.isAdvance ? 'text-emerald-700' : 'text-slate-900'}`}>{prev.value}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>ഈ Delivery തുക</span>
                    <span className="font-semibold text-brand-800">+ {money(deliverModalTotal)}</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-1 text-sm font-bold">
                    <span className="text-brand-900">{total.label}</span>
                    <span className={total.isAdvance || total.isCleared ? 'text-emerald-700' : 'text-brand-900'}>{total.value}</span>
                  </div>
                </div>
              );
            })()}

            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'CASH', label: 'Cash' },
                  { id: 'UPI', label: 'UPI' },
                  { id: 'BANK_TRANSFER', label: 'Bank' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDeliverPayMethod(m.id)}
                    className={`rounded-xl py-2 text-xs font-bold ${
                      deliverPayMethod === m.id ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                placeholder="കിട്ടിയ തുക (Optional)"
                className="input py-2.5 text-base font-bold"
                value={deliverPayAmount}
                onChange={(e) => setDeliverPayAmount(e.target.value)}
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDeliverPayAmount(String(Math.max(0, oldBalance + deliverModalTotal)))}
                  className="btn-secondary py-2 text-xs font-bold"
                >
                  Full
                </button>
                <button
                  type="button"
                  onClick={() => setDeliverPayAmount('0')}
                  className="btn-secondary py-2 text-xs font-bold"
                >
                  No payment
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={deliverSaving || deliverModalTotal <= 0}
              onClick={confirmDeliverPending}
              className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50"
            >
              {deliverSaving ? 'Saving...' : 'Confirm Delivery'}
            </button>
          </div>
        )}
      </Modal>
    </div>
  );
}
