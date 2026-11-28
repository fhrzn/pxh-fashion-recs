/**
 * The shopping cart as plain functions over an array of items, so the page and
 * the tests share them. Nothing here touches the DOM or storage. Items hold only
 * what the cart shows; prices are summed in cents to keep float noise out.
 */

export const STORAGE_KEY = "stylist-cart-v2";
export const MAX_QTY = 99;
export const DEFAULT_CURRENCY = "JPY";

/** @typedef {{product_id: string, name: string, price: number, currency: string, url: string, color_name: string, category: string, image_url: string|null, qty: number}} CartItem */

const clampQty = (qty) => Math.min(MAX_QTY, Math.max(0, Math.trunc(Number(qty)) || 0));

/** A recommended product, cut down to the fields the cart keeps. */
function toItem(product, qty = 1) {
  return {
    product_id: String(product.product_id),
    name: String(product.name ?? ""),
    price: Number.isFinite(Number(product.price)) ? Number(product.price) : 0,
    currency: /^[A-Z]{3}$/.test(product.currency) ? product.currency : DEFAULT_CURRENCY,
    url: String(product.url ?? ""),
    color_name: String(product.color_name ?? ""),
    category: String(product.category ?? ""),
    image_url: product.image_url ? String(product.image_url) : null,
    qty,
  };
}

/** More of this product (one by default): a new line the first time, else its quantity goes up. */
export function addItem(items, product, qty = 1) {
  const id = String(product.product_id);
  const count = clampQty(qty) || 1;
  if (items.some((item) => item.product_id === id))
    return items.map((item) =>
      item.product_id === id ? { ...item, qty: Math.min(MAX_QTY, item.qty + count) } : item,
    );
  return [...items, toItem(product, count)];
}

/** Sets a line's quantity; zero or less removes the line. */
export function setQuantity(items, productId, qty) {
  const next = clampQty(qty);
  return items
    .map((item) => (item.product_id === String(productId) ? { ...item, qty: next } : item))
    .filter((item) => item.qty > 0);
}

export const removeItem = (items, productId) => setQuantity(items, productId, 0);

/** Pieces in the cart, not lines. */
export const countItems = (items) => items.reduce((sum, item) => sum + item.qty, 0);

const cents = (price) => Math.round(price * 100);

export const lineCents = (item) => cents(item.price) * item.qty;
export const subtotalCents = (items) => items.reduce((sum, item) => sum + lineCents(item), 0);
/** Which lines and quantities a cart holds, as one string: two carts are the same order when it matches. */
export const cartSignature = (items) =>
  items.map((item) => `${item.product_id}:${item.qty}`).sort().join(",");

/** The currency a cart is in: its first line's (a catalog has one). */
export const cartCurrency = (items) => items[0]?.currency ?? DEFAULT_CURRENCY;

/** An amount with its symbol: ¥9,900, $34.99. Yen has no minor unit, Intl knows. */
export function formatPrice(amount, currency = DEFAULT_CURRENCY) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export const formatCents = (value, currency = DEFAULT_CURRENCY) => formatPrice(value / 100, currency);

/** The cart out of whatever storage held: anything malformed is dropped, never trusted. */
export function parseStored(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const merged = [];
  for (const entry of data) {
    if (!entry || typeof entry !== "object" || !entry.product_id) continue;
    const qty = clampQty(entry.qty);
    if (qty === 0) continue;
    const same = merged.find((item) => item.product_id === String(entry.product_id));
    if (same) same.qty = Math.min(MAX_QTY, same.qty + qty);
    else merged.push(toItem(entry, qty));
  }
  return merged;
}
