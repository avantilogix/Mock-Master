import {fail} from './documents.js';

export const MAX_PHYSICAL_QUANTITY = 5;

function required(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(422, `${label} is required (maximum ${max} characters).`);
  }
  return value.trim();
}

export function physicalQuantity(quantity, stock) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > stock || quantity > MAX_PHYSICAL_QUANTITY) {
    fail(422, 'Choose a valid quantity.');
  }
  return quantity;
}

// Returns the delivery address as the newline-separated block that is stored on the order.
export function shippingAddress(address) {
  if (typeof address !== 'object' || address === null) fail(422, 'Provide a shipping address.');
  const fullName = required(address.fullName, 'Full name', 100);
  const phone = typeof address.phone === 'string' && /^[6-9][0-9]{9}$/.test(address.phone.replace(/\D/g, '')) ?
    address.phone.replace(/\D/g, '') : null;
  if (!phone) fail(422, 'Enter a valid 10-digit delivery mobile number.');
  return [
    fullName, required(address.line1, 'Address', 300), (address.line2 || '').trim(), required(address.city, 'City', 100),
    required(address.state, 'State', 100), required(address.pin, 'PIN code', 6), phone,
  ].filter(Boolean).join('\n');
}

export const PHYSICAL_PAID_NOTE = 'Paid online with Razorpay.';
export const PHYSICAL_NO_STOCK_NOTE = 'Paid online but stock ran out before confirmation. Refund or restock, then approve.';
