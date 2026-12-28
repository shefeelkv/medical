// ESC/POS thermal receipt builder + Web Bluetooth (BLE), RawBT (Classic BT), and 58mm Browser Print.

const BLE_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
];

let cachedDevice = null;
let cachedCharacteristic = null;

function formatRs(val) {
  const n = Math.round(Number(val || 0) * 100) / 100;
  return Number.isInteger(n) ? `Rs.${n}` : `Rs.${n.toFixed(2)}`;
}

function formatDateDMY(raw) {
  if (!raw) return '';
  const parts = String(raw).slice(0, 10).split('-');
  return parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : String(raw);
}

function padLine(left, right, width = 32) {
  const l = String(left || '').slice(0, width - 1);
  const r = String(right || '');
  const space = Math.max(1, width - l.length - r.length);
  return `${l}${' '.repeat(space)}${r}`;
}

function cleanAscii(str) {
  return String(str || '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function buildReceiptLines(bill, { includeGstin = false } = {}) {
  const delivered = bill.delivered_items || [];
  const pending = bill.pending_items || [];
  const amtRecv = Number(bill.amount_received || 0);
  const delTotal = Number(bill.delivered_total || 0);
  const oldBal = Number(bill.old_balance || 0);
  const newBal = Number(bill.new_balance || 0);
  const isReceipt = Boolean(bill.is_payment_receipt) || (!delivered.length && !pending.length && amtRecv > 0);
  const isOrderOnly = !delivered.length && pending.length > 0 && amtRecv <= 0;
  const docTitle = isReceipt ? 'PAYMENT RECEIPT' : isOrderOnly ? 'ORDER SUMMARY' : 'SALES BILL';

  const lines = [];
  lines.push({ align: 'center', bold: true, big: true, text: 'MY SYNERGY' });
  lines.push({ align: 'center', text: 'Changaramkulam, Malappuram' });
  lines.push({ align: 'center', text: 'Ph: +91 96567 13500' });
  if (includeGstin) {
    lines.push({ align: 'center', text: 'GSTIN: 32FKQPP8317A1Z3' });
  }
  lines.push({ text: '--------------------------------' });
  lines.push({ align: 'center', bold: true, text: docTitle });
  lines.push({ text: padLine('Date:', formatDateDMY(bill.date)) });
  lines.push({ text: `Shop: ${cleanAscii(bill.shop_name)}` });
  const refNo = isReceipt ? bill.payment_number : (bill.delivery_number || bill.order_number);
  if (refNo) lines.push({ text: `No: ${cleanAscii(refNo)}` });
  lines.push({ text: '--------------------------------' });

  if (delivered.length > 0) {
    lines.push({ bold: true, text: padLine('Item', 'Qty   Amt') });
    lines.push({ text: '--------------------------------' });
    delivered.forEach((it, idx) => {
      const name = cleanAscii(`${idx + 1}.${it.name}`);
      lines.push({ text: name.slice(0, 32) });
      const u = it.unit_type === 'BOX' ? 'bx' : 'pc';
      lines.push({
        text: padLine(`   ${it.qty}${u} x ${formatRs(it.unit_price)}`, formatRs(it.line_total)),
      });
    });
    lines.push({ text: '--------------------------------' });
  }

  if (pending.length > 0) {
    lines.push({ bold: true, text: 'PENDING DELIVERY:' });
    let pTot = 0;
    pending.forEach((it, idx) => {
      const lt = Number(it.line_total || 0);
      pTot += lt;
      const u = it.unit_type === 'BOX' ? 'bx' : 'pc';
      lines.push({ text: cleanAscii(`${idx + 1}.${it.name}`).slice(0, 32) });
      lines.push({ text: padLine(`   ${it.qty}${u}`, lt > 0 ? formatRs(lt) : '') });
    });
    if (pTot > 0) {
      lines.push({ bold: true, text: padLine('Pending Total:', formatRs(pTot)) });
    }
    lines.push({ text: '--------------------------------' });
  }

  if (!(isOrderOnly && oldBal === 0 && amtRecv === 0)) {
    lines.push({
      text: padLine(oldBal < 0 ? 'Prev Advance:' : 'Prev Balance:', formatRs(Math.abs(oldBal))),
    });
    if (delTotal > 0) {
      lines.push({ text: padLine('Bill Total:', formatRs(delTotal)) });
    }
    if (amtRecv > 0) {
      lines.push({ text: padLine('Received:', formatRs(amtRecv)) });
    }
    lines.push({
      bold: true,
      text: padLine(
        newBal < 0 ? 'Advance Bal:' : 'Balance Due:',
        newBal === 0 ? 'Rs.0 (Cleared)' : formatRs(Math.abs(newBal))
      ),
    });
    lines.push({ text: '--------------------------------' });
  }

  lines.push({ align: 'center', text: 'Thank you for your business!' });
  lines.push({ text: '' });
  lines.push({ text: '' });
  return lines;
}

export function buildEscPosBytes(bill, opts = {}) {
  const encoder = new TextEncoder();
  const chunks = [];
  const push = (...bytes) => chunks.push(new Uint8Array(bytes));
  const pushText = (txt) => chunks.push(encoder.encode(`${txt}\n`));

  push(0x1b, 0x40); // ESC @ Initialize
  const lines = buildReceiptLines(bill, opts);
  for (const l of lines) {
    // Align
    if (l.align === 'center') push(0x1b, 0x61, 0x01);
    else push(0x1b, 0x61, 0x00);

    // Bold & Size
    push(0x1b, 0x45, l.bold ? 0x01 : 0x00);
    push(0x1d, 0x21, l.big ? 0x11 : 0x00);

    pushText(l.text || '');
  }
  push(0x1b, 0x61, 0x00, 0x1b, 0x45, 0x00, 0x1d, 0x21, 0x00);
  push(0x1b, 0x64, 0x03); // Feed 3 lines
  push(0x1d, 0x56, 0x42, 0x00); // Partial cut (ignored if printer has no cutter)

  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function getWritableCharacteristic() {
  if (cachedDevice?.gatt?.connected && cachedCharacteristic) {
    return cachedCharacteristic;
  }
  if (!navigator.bluetooth) {
    throw new Error('ഈ browser-ൽ Direct Bluetooth ലഭ്യമല്ല. താഴെയുള്ള RawBT അല്ലെങ്കിൽ Phone Print ഉപയോഗിക്കാം.');
  }

  let device = cachedDevice;
  if (!device) {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_SERVICE_UUIDS,
    });
  }
  const server = await device.gatt.connect();
  const services = await server.getPrimaryServices();
  for (const svc of services) {
    const chars = await svc.getCharacteristics();
    for (const ch of chars) {
      if (ch.properties.writeWithoutResponse || ch.properties.write) {
        cachedDevice = device;
        cachedCharacteristic = ch;
        return ch;
      }
    }
  }
  throw new Error('Printer write channel കണ്ടെത്താനായില്ല. RawBT അല്ലെങ്കിൽ Phone Print ശ്രമിക്കൂ.');
}

export async function printViaBluetoothBle(bill, opts = {}) {
  const ch = await getWritableCharacteristic();
  const bytes = buildEscPosBytes(bill, opts);
  const CHUNK = 100;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.slice(i, i + CHUNK);
    if (ch.properties.writeWithoutResponse) {
      await ch.writeValueWithoutResponse(slice);
    } else {
      await ch.writeValue(slice);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return cachedDevice?.name || 'Bluetooth Printer';
}

export function printViaRawBt(bill, opts = {}) {
  const bytes = buildEscPosBytes(bill, opts);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(bin);
  window.location.href = `rawbt:base64,${b64}`;
}

export function printViaBrowser58mm(bill, opts = {}) {
  const lines = buildReceiptLines(bill, opts);
  const htmlLines = lines
    .map((l) => {
      const style = [
        l.align === 'center' ? 'text-align:center;' : '',
        l.bold ? 'font-weight:700;' : '',
        l.big ? 'font-size:15px;' : 'font-size:11px;',
      ].join('');
      const safe = String(l.text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/ /g, '&nbsp;');
      return `<div style="${style}line-height:1.35;">${safe || '&nbsp;'}</div>`;
    })
    .join('');

  const win = window.open('', '_blank', 'width=320,height=600');
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`<!doctype html><html><head><title>Print Receipt</title>
    <style>
      @page { size: 58mm auto; margin: 2mm; }
      body { font-family: 'Courier New', monospace; width: 54mm; margin: 0 auto; color: #000; }
    </style>
  </head><body>${htmlLines}<script>window.onload=function(){window.print();setTimeout(function(){window.close();},400);};</script></body></html>`);
  win.document.close();
}
