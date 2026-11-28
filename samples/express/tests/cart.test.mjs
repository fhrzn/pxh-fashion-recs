// The cart's arithmetic and what it does with storage it did not write.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_QTY,
  addItem,
  cartSignature,
  countItems,
  formatCents,
  parseStored,
  removeItem,
  setQuantity,
  subtotalCents,
} from "../public/demos/stylist/cart.js";

const jacket = { product_id: "1", name: "Bomber Jacket", price: 34.99, url: "https://example.test/1", color_name: "Black", category: "jackets_coats", image_url: null };
const shirt = { product_id: "2", name: "Shirt", price: 19.99, url: "https://example.test/2", color_name: "White", category: "shirts_blouses" };

describe("addItem", () => {
  it("starts a line at quantity one", () => {
    const cart = addItem([], jacket);
    assert.equal(cart.length, 1);
    assert.equal(cart[0].qty, 1);
    assert.equal(cart[0].name, "Bomber Jacket");
  });

  it("adds several at once, to a new line or an existing one", () => {
    assert.equal(addItem([], jacket, 3)[0].qty, 3);
    assert.equal(addItem(addItem([], jacket), jacket, 2)[0].qty, 3);
    assert.equal(addItem([], jacket, 0)[0].qty, 1);
  });

  it("raises the quantity of a product already in the cart", () => {
    const cart = addItem(addItem([], jacket), jacket);
    assert.equal(cart.length, 1);
    assert.equal(cart[0].qty, 2);
  });

  it("does not change the cart it was given", () => {
    const before = addItem([], jacket);
    addItem(before, jacket);
    assert.equal(before[0].qty, 1);
  });

  it("stops at the maximum", () => {
    let cart = [];
    for (let i = 0; i < MAX_QTY + 5; i++) cart = addItem(cart, jacket);
    assert.equal(cart[0].qty, MAX_QTY);
  });
});

describe("setQuantity and removeItem", () => {
  const cart = addItem(addItem([], jacket), shirt);

  it("sets a quantity", () => {
    assert.equal(setQuantity(cart, "1", 3).find((i) => i.product_id === "1").qty, 3);
  });

  it("removes a line at zero or below", () => {
    assert.deepEqual(setQuantity(cart, "1", 0).map((i) => i.product_id), ["2"]);
    assert.deepEqual(setQuantity(cart, "1", -2).map((i) => i.product_id), ["2"]);
    assert.deepEqual(removeItem(cart, "2").map((i) => i.product_id), ["1"]);
  });

  it("clamps and ignores junk", () => {
    assert.equal(setQuantity(cart, "1", 1000).find((i) => i.product_id === "1").qty, MAX_QTY);
    assert.equal(setQuantity(cart, "1", "abc").length, 1);
  });
});

describe("totals", () => {
  it("counts pieces and sums in cents without float noise", () => {
    let cart = addItem(addItem(addItem([], jacket), jacket), shirt);
    cart = addItem(addItem(cart, shirt), shirt); // shirt x3
    assert.equal(countItems(cart), 5);
    assert.equal(subtotalCents(cart), 3499 * 2 + 1999 * 3);
    assert.equal(formatCents(subtotalCents(cart), "USD"), "$129.95");
    assert.equal(formatCents(990000, "JPY"), "¥9,900"); // yen has no decimals
  });

  it("is zero for an empty cart", () => {
    assert.equal(subtotalCents([]), 0);
    assert.equal(formatCents(0), "¥0");
  });
});

describe("parseStored", () => {
  it("round-trips a cart", () => {
    const cart = addItem(addItem([], jacket), shirt);
    assert.deepEqual(parseStored(JSON.stringify(cart)), cart);
  });

  it("gives an empty cart for missing or broken storage", () => {
    assert.deepEqual(parseStored(null), []);
    assert.deepEqual(parseStored("{not json"), []);
    assert.deepEqual(parseStored('{"a":1}'), []);
  });

  it("drops bad entries, merges duplicates and clamps quantities", () => {
    const raw = JSON.stringify([
      { product_id: "1", name: "A", price: 10, qty: 2 },
      { product_id: "1", name: "A", price: 10, qty: 3 },
      { name: "no id", qty: 1 },
      { product_id: "3", name: "Zero", price: 5, qty: 0 },
      { product_id: "4", name: "Huge", price: "x", qty: 5000 },
      null,
    ]);
    const cart = parseStored(raw);
    assert.deepEqual(cart.map((i) => [i.product_id, i.qty]), [["1", 5], ["4", MAX_QTY]]);
    assert.equal(cart[1].price, 0);
    assert.equal(cart[0].currency, "JPY"); // none stored: the catalog's
  });

  it("keeps a valid currency and replaces a junk one", () => {
    const cart = parseStored(JSON.stringify([
      { product_id: "1", price: 5, currency: "USD", qty: 1 },
      { product_id: "2", price: 5, currency: "<b>", qty: 1 },
    ]));
    assert.deepEqual(cart.map((i) => i.currency), ["USD", "JPY"]);
  });
});

describe("cartSignature", () => {
  it("is the same for the same lines and quantities, in any order", () => {
    const a = addItem(addItem([], jacket), shirt);
    const b = addItem(addItem([], shirt), jacket);
    assert.equal(cartSignature(a), cartSignature(b));
  });

  it("changes with a quantity, a line, or an empty cart", () => {
    const a = addItem(addItem([], jacket), shirt);
    assert.notEqual(cartSignature(a), cartSignature(addItem(a, shirt)));
    assert.notEqual(cartSignature(a), cartSignature(removeItem(a, "2")));
    assert.equal(cartSignature([]), "");
  });
});
