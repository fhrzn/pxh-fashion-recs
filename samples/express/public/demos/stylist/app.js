/**
 * Perxona Connect Kit — AI Stylist
 *
 * Scaffolded from demos/embed. The avatar speaks the reply of POST /api/stylist
 * (the RAG route in stylist.mjs) and the products it picked appear as cards.
 * Failures go to the console, never the page. Zero dependencies — plain ESM.
 */

import {
  STORAGE_KEY,
  addItem,
  countItems,
  cartCurrency,
  cartSignature,
  formatCents,
  formatPrice,
  lineCents,
  parseStored,
  removeItem,
  setQuantity,
  subtotalCents,
} from "./cart.js";

/** @typedef {import('@perxona/presenter-types').PresenterStatusEvent} PresenterStatusEvent */

/** @type {HTMLElement & import('@perxona/presenter-types').IPresentationWidget} */
const presenter = document.querySelector("sv-presenter");
/** @type {HTMLFormElement} */
const chatForm = document.querySelector("#chat-form");
/** @type {HTMLInputElement} */
const chatInput = document.querySelector("#chat-input");
/** @type {HTMLButtonElement} */
const sendBtn = document.querySelector("#send-btn");
const chatLog = document.getElementById("chat-log");
const side = document.getElementById("side");
const startBtn = document.getElementById("start-btn");
const picksGrid = document.getElementById("picks-grid");
const replyBubble = document.getElementById("reply-bubble");
const chatToggle = document.getElementById("chat-toggle");
const chipsEl = document.getElementById("chips");
const soundBtn = document.getElementById("sound-btn");
const stopBtn = document.getElementById("stop-btn");
const frameBtn = document.getElementById("frame-btn");
const modeEl = document.getElementById("mode");
const cartBtn = document.getElementById("cart-btn");
const cartCount = document.getElementById("cart-count");
const cartPanel = document.getElementById("cart");
const cartTitle = document.getElementById("cart-title");
const cartTitleCount = document.getElementById("cart-title-count");
const cartClearBtn = document.getElementById("cart-clear");
const cartBackBtn = document.getElementById("cart-back");
const cartCheckoutBtn = document.getElementById("cart-checkout");
const cartPlaceBtn = document.getElementById("cart-place");
const cartDemo = document.getElementById("cart-demo");
const cartList = document.getElementById("cart-list");
const cartEmpty = document.getElementById("cart-empty");
const cartFoot = document.getElementById("cart-foot");
const cartSubtotal = document.getElementById("cart-subtotal");
const cartStatus = document.getElementById("cart-status");

/** @type {{role: "user"|"assistant", text: string}[]} */
const history = [];
const MAX_HISTORY_TURNS = 20; // 10 user + 10 assistant
// Lisa's opening: a welcome, then the question as its own line, like any reply.
const GREETING_LINES = [
  { text: "Hi, I'm Lisa! Welcome in, let's find you something you'll love.", emotion: "joy", intensity: "high" },
  { text: "What are you looking for today?", emotion: "curiosity", intensity: "neutral" },
];
const ORDER_THANKS = { text: "Thank you for your purchase! Your order is placed.", emotion: "joy", intensity: "high" };
const FAILURE_REPLY = "Sorry, I couldn't reach the stylist just then.";
const RATE_LIMIT_REPLY = "That's a lot of messages. Give me a minute.";
const PRESENTER_UNAVAILABLE_REPLY =
  "This assistant isn't available right now. Please check back soon.";
const SUGGESTIONS = [
  "Comfortable sneakers for walking",
  "A lightweight jacket for men",
  "A sporty outfit for the gym",
  "Something black under ¥8,000",
];
// Framing: 'fullbody' or 'halfbody', then fine-tuned. Each offset is a step from
// -10 to +10: distance < 0 moves the camera closer, vertical > 0 raises it.
// The Framing button switches between the two; `frame` below is the default.
const FRAMES = {
  fullbody: { distance: 0, horizontal: 0, vertical: 0 },
  halfbody: { distance: 0, horizontal: 0, vertical: 0 },
};
let frame = "halfbody";

let audioUnlocked = false;
let unlocking = null;
let muted = false;
let busy = false;
let speaking = false; // the avatar is talking, or about to: the mic stays shut
let config = null;

/**
 * present() returns AUDIO_CONTEXT_UNAVAILABLE until resumeAudioPlayback() has
 * run, and autoplay policy allows that only from a user action. Voice mode
 * sends without a click, so its switch unlocks too.
 */
function unlockAudio() {
  if (audioUnlocked) return Promise.resolve();
  unlocking ??= Promise.resolve(presenter.resumeAudioPlayback?.())
    .then(() => {
      audioUnlocked = true;
    })
    .catch((err) => {
      unlocking = null;
      throw err;
    });
  return unlocking;
}

/**
 * GET without `body`, POST as JSON with it. Throws on non-2xx with a message
 * from whichever error shape reached the browser.
 */
async function request(path, body) {
  const res = await fetch(
    path,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (Array.isArray(data.detail) ? data.detail[0]?.msg : data.detail) ??
      data.details ??
      data.error ??
      res.statusText;
    throw Object.assign(new Error(message), { status: res.status, data });
  }
  return data;
}

// ── Chat rendering (textContent only: nothing from the model or the catalog
//    is ever parsed as HTML) ───────────────────────────────────────────────

function appendMessage(role, text) {
  const li = document.createElement("li");
  li.className = `msg msg--${role}`;
  li.textContent = text;
  chatLog.append(li);
  chatLog.scrollTop = chatLog.scrollHeight;
}

const isWebUrl = (value) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/** A CSS colour for a catalog colour name such as "Light beige melange": the whole name, else the last word CSS knows. */
function swatchColor(name) {
  const words = String(name ?? "").toLowerCase().trim().split(/[\s/]+/);
  const candidates = [words.join(" "), ...words.toReversed()];
  return candidates.find((c) => c && CSS.supports("color", c)) ?? null;
}

/** The product's picture, or a swatch in its colour when it has none (or the picture is dead). */
function productThumb(product) {
  const swatch = document.createElement("div");
  swatch.className = "product-img";
  swatch.style.background = swatchColor(product.color_name) ?? "";
  swatch.textContent = String(product.category ?? "").replaceAll("_", " ");
  if (!isWebUrl(product.image_url)) return swatch;
  const img = document.createElement("img");
  img.className = "product-img";
  img.alt = product.name ?? "";
  img.loading = "lazy";
  img.src = product.image_url;
  img.onerror = () => img.replaceWith(swatch); // dead image: fall back to the swatch
  return img;
}

function productCard(product) {
  const card = document.createElement("div");
  card.className = "product";

  // The picture and text open the product page; the Add button is a sibling,
  // because a button cannot sit inside a link.
  const link = document.createElement(isWebUrl(product.url) ? "a" : "div");
  link.className = "product-link";
  if (link.tagName === "A") {
    link.href = product.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  const body = document.createElement("div");
  body.className = "product-body";
  const name = document.createElement("span");
  name.className = "product-name";
  name.textContent = product.name ?? "";
  const meta = document.createElement("span");
  meta.className = "product-meta";
  const price = Number.isFinite(product.price) ? formatPrice(product.price, product.currency) : "";
  meta.textContent = [price, product.color_name].filter(Boolean).join(" · ");
  body.append(name, meta);
  link.append(productThumb(product), body);

  const add = document.createElement("button");
  add.type = "button";
  add.className = "product-add";
  add.textContent = "Add to cart";
  let revert = 0;
  add.addEventListener("click", () => {
    addToCart(product);
    add.textContent = "Added ✓";
    clearTimeout(revert);
    revert = setTimeout(() => (add.textContent = "Add to cart"), 1200);
  });

  card.append(link, add);
  return card;
}

// ── Shopping cart ───────────────────────────────────────────────────────────
// Kept in the browser (localStorage). Checkout is a demo: nothing is charged.
// The shopper reviews the order, and placing it empties the cart.

function loadCart() {
  try {
    return parseStored(localStorage.getItem(STORAGE_KEY));
  } catch {
    return []; // storage blocked: the cart still works for this visit
  }
}

let cart = loadCart();
let reviewing = false; // the cart panel is showing the order for confirmation
let reviewedSig = ""; // the cart as the shopper was shown it: placing needs it unchanged
let lastOrder = null; // { count, total }, shown in the empty cart after an order
let cartFocus = null; // a re-render drops focus; remember which control to give it back to

const cartSig = () => cartSignature(cart);

/** True only while the shopper is looking at exactly this cart in the review. */
const confirmable = () => reviewing && cart.length > 0 && cartSig() === reviewedSig;

function updateCart(next) {
  cart = next;
  if (cart.length) lastOrder = null;
  else reviewing = false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
  } catch {
    /* storage blocked or full: keep the in-memory cart */
  }
  renderCart();
}

function bumpCartBadge() {
  cartCount.classList.remove("bump");
  void cartCount.offsetWidth; // restart the animation
  cartCount.classList.add("bump");
}

function addToCart(product) {
  updateCart(addItem(cart, product));
  cartStatus.textContent = `Added ${product.name} to your cart. ${countItems(cart)} in cart.`;
  bumpCartBadge();
}

/** What the stylist is told about the screen and the cart, so "the first one" means something. */
function pageContext() {
  return {
    shown: shown.map(({ product_id, name, price, currency, color_name }) => ({ product_id, name, price, currency, color_name })),
    cart: cart.map(({ product_id, name, price, currency, qty }) => ({ product_id, name, price, currency, qty })),
    reviewing: confirmable(),
  };
}

/**
 * Applies the cart changes the stylist made and returns a line for the chat about
 * each. Must run before the cards are replaced: an id it names may be on the old ones.
 */
function applyCartActions(actions = []) {
  const notes = [];
  for (const { action, product_id: id, quantity, product } of actions) {
    if (action === "add") {
      const known = product ?? shown.find((p) => p.product_id === id);
      if (!known) continue;
      updateCart(addItem(cart, known, quantity));
      notes.push(`Added ${quantity > 1 ? `${quantity} × ` : ""}${known.name} to your cart`);
    } else if (action === "remove") {
      const item = cart.find((i) => i.product_id === id);
      if (!item) continue;
      const left = quantity ? item.qty - quantity : 0; // no quantity: the whole line
      updateCart(left > 0 ? setQuantity(cart, id, left) : removeItem(cart, id));
      notes.push(`Removed ${left > 0 ? `${quantity} × ` : ""}${item.name} from your cart`);
    }
  }
  if (notes.length) {
    cartStatus.textContent = `${notes.join(". ")}. ${countItems(cart)} in cart.`;
    bumpCartBadge();
  }
  return notes;
}

/** Opens the cart as an order to confirm. False when there is nothing to check out. */
function openReview() {
  if (!cart.length) return false;
  reviewing = true;
  reviewedSig = cartSig();
  setCartOpen(true);
  renderCart();
  return true;
}

function leaveReview() {
  reviewing = false;
  renderCart();
}

/** Places the order: the demo takes no payment, it empties the cart. Returns its line for the chat. */
function placeOrder() {
  const count = countItems(cart);
  const total = formatCents(subtotalCents(cart), cartCurrency(cart));
  updateCart([]); // an empty cart also ends the review
  lastOrder = { count, total };
  renderCart();
  bumpCartBadge();
  cartStatus.textContent = `Order placed: ${count} ${count === 1 ? "item" : "items"}, ${total}.`;
  return `Order placed: ${count} ${count === 1 ? "item" : "items"}, ${total}`;
}

/**
 * The stylist's checkout step, after its cart changes. "place" only counts when
 * the shopper confirmed this very cart; otherwise they are shown it again.
 * @returns {string[]} lines for the chat
 */
function applyCheckout(step) {
  if (step === "place" && confirmable()) return [placeOrder()];
  if (step === "place" || step === "review") openReview();
  return [];
}

function qtyButton(label, text, key, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.dataset.key = key;
  button.addEventListener("click", () => {
    cartFocus = key;
    onClick();
  });
  return button;
}

function cartRow(item) {
  const li = document.createElement("li");
  li.className = "cart-item";

  const nameEl = document.createElement(isWebUrl(item.url) ? "a" : "span");
  nameEl.className = "cart-item-name";
  nameEl.textContent = item.name;
  if (nameEl.tagName === "A") {
    nameEl.href = item.url;
    nameEl.target = "_blank";
    nameEl.rel = "noopener noreferrer";
  }
  const meta = document.createElement("span");
  meta.className = "cart-item-meta";
  meta.textContent = [formatPrice(item.price, item.currency), item.color_name]
    .filter(Boolean)
    .join(" · ");

  const qty = document.createElement("div");
  qty.className = "qty";
  const count = document.createElement("output");
  count.textContent = String(item.qty);
  qty.append(
    qtyButton(`Fewer ${item.name}`, "−", `${item.product_id}:dec`, () =>
      updateCart(setQuantity(cart, item.product_id, item.qty - 1)),
    ),
    count,
    qtyButton(`More ${item.name}`, "+", `${item.product_id}:inc`, () =>
      updateCart(setQuantity(cart, item.product_id, item.qty + 1)),
    ),
  );

  const body = document.createElement("div");
  body.className = "cart-item-body";
  body.append(nameEl, meta, qty);

  const end = document.createElement("div");
  end.className = "cart-item-end";
  const line = document.createElement("strong");
  line.textContent = formatCents(lineCents(item), item.currency);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "cart-remove";
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", `Remove ${item.name} from the cart`);
  remove.addEventListener("click", () => {
    cartFocus = "close"; // the row is about to vanish
    updateCart(removeItem(cart, item.product_id));
  });
  end.append(line, remove);

  li.append(productThumb(item), body, end);
  return li;
}

function renderCart() {
  const count = countItems(cart);
  cartCount.textContent = String(count);
  cartCount.hidden = count === 0;
  cartBtn.setAttribute("aria-label", `Cart, ${count} ${count === 1 ? "item" : "items"}`);
  cartTitle.textContent = reviewing ? "Review your order" : "Your cart";
  cartTitleCount.textContent = count ? `(${count})` : "";
  cartEmpty.hidden = count > 0;
  cartEmpty.textContent = lastOrder
    ? `Order placed: ${lastOrder.count} ${lastOrder.count === 1 ? "item" : "items"}, ${lastOrder.total}. Thank you!`
    : "Nothing here yet. Add the pieces you like from the recommendations.";
  cartFoot.hidden = count === 0;
  cartClearBtn.hidden = reviewing;
  cartCheckoutBtn.hidden = reviewing;
  cartBackBtn.hidden = !reviewing;
  cartPlaceBtn.hidden = !reviewing;
  cartDemo.hidden = !reviewing;
  cartSubtotal.textContent = formatCents(subtotalCents(cart), cartCurrency(cart));
  cartList.replaceChildren(...cart.map(cartRow));
  if (cartFocus) {
    const target =
      cartFocus === "close"
        ? document.getElementById("cart-close")
        : cartList.querySelector(`[data-key="${CSS.escape(cartFocus)}"]`);
    target?.focus();
    cartFocus = null;
  }
}

function setCartOpen(open) {
  cartPanel.hidden = !open;
  cartBtn.setAttribute("aria-expanded", String(open));
  (open ? document.getElementById("cart-close") : cartBtn).focus();
}

cartBtn.addEventListener("click", () => setCartOpen(cartPanel.hidden));
document.getElementById("cart-close").addEventListener("click", () => setCartOpen(false));
document.getElementById("cart-clear").addEventListener("click", () => {
  cartFocus = "close";
  updateCart([]);
});
/** The shopper clicked to buy what the cart shows: empty it, and Lisa says thank you. */
async function completeOrder() {
  if (!cart.length) return;
  stopBtn.click(); // cut off the avatar if she is still reading the order out
  appendMessage("note", placeOrder());
  appendMessage("assistant", ORDER_THANKS.text);
  try {
    await unlockAudio();
    holdMic(true);
    const result = await speak([ORDER_THANKS]);
    if (!result?.success) holdMic(false);
  } catch (err) {
    holdMic(false);
    console.error(`Stylist: order thanks failed: ${err.message}`);
  }
}

// The cart is on screen when it is clicked, so the click is the confirmation.
// The voice route (ask, review, "yes") reaches the same end through applyCheckout.
cartCheckoutBtn.addEventListener("click", completeOrder);
cartPlaceBtn.addEventListener("click", completeOrder);
cartBackBtn.addEventListener("click", leaveReview);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !cartPanel.hidden) setCartOpen(false);
});
renderCart();

// ── Side column: the chat, or the picks with the chat collapsed ─────────────

let hasPicks = false;
let shown = []; // the products on the cards right now, as the server sent them

/** "chat": the conversation fills the column. "picks": products float, chat is just its input. */
function setView(view) {
  side.dataset.view = view;
  chatToggle.hidden = !hasPicks;
  chatToggle.textContent = view === "picks" ? "Show chat" : "Show picks";
  chatLog.scrollTop = chatLog.scrollHeight;
}

/** Products open the picks view; a reply without any brings the chat back. */
function showPicks(products, reply) {
  if (!products?.length) {
    setView("chat");
    return;
  }
  shown = products;
  picksGrid.replaceChildren(...products.map(productCard));
  replyBubble.textContent = reply;
  hasPicks = true;
  setView("picks");
}

chatToggle.addEventListener("click", () =>
  setView(side.dataset.view === "picks" ? "chat" : "picks"),
);

// ── Presenter engine (same guard as Embed) ──────────────────────────────────

// The engine runs with this page's full rights: Perxona's CDN over https, or
// a build you serve locally. Your own CDN? Add its exact host to this list.
// Going live? Drop ...LOCAL_HOSTS, so the page never runs code from a
// visitor's own machine.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const ALLOWED_PRESENTER_HOSTS = new Set(["cdn.perxona.ai", ...LOCAL_HOSTS]);

/** The presenter URL, resolved; throws unless it may load the engine. */
function requireTrustedPresenterUrl(raw) {
  const url = new URL(raw, document.baseURI);
  const { hostname, protocol } = url;
  const refused = `Refusing the presenter engine from ${protocol}//${hostname}`;
  if (!ALLOWED_PRESENTER_HOSTS.has(hostname))
    throw new Error(
      `${refused}: add its host to ALLOWED_PRESENTER_HOSTS in app.js`,
    );
  const local = LOCAL_HOSTS.has(hostname) && protocol === "http:";
  if (protocol !== "https:" && !local)
    throw new Error(`${refused}: it must load over https`);
  return url.href;
}

async function loadPresenterEngine(url) {
  const src = requireTrustedPresenterUrl(url);
  await new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement("script"), {
      type: "module",
      src,
      onload: resolve,
      onerror: () => reject(new Error(`Presenter failed to load: ${url}`)),
    });
    document.head.append(script);
  });
}

function showStageError(reason) {
  document.getElementById("stage-loading")?.remove();
  const stageError = document.getElementById("stage-error");
  stageError.textContent = PRESENTER_UNAVAILABLE_REPLY;
  stageError.parentElement.hidden = false;
  console.error(`Stylist: ${reason}`);
}

function applyFrame() {
  try {
    presenter.updateCameraAngle?.(frame); // resets the offsets, so it goes first
    presenter.updateCameraFOV?.(FRAMES[frame]);
  } catch (err) {
    console.error(`Stylist: camera framing failed: ${err.message}`);
  }
  // The button names the framing a click switches to.
  frameBtn.textContent = frame === "fullbody" ? "Half body" : "Full body";
}

// Attach before initializing: Ready is only ever an event, never readable state.
presenter.addEventListener("PRESENTER_STATUS", (/** @type {CustomEvent<PresenterStatusEvent>} */ event) => {
  if (event.detail?.status === "Failed") showStageError(event.detail.message);
  if (event.detail?.status !== "Ready") return;
  document.getElementById("stage-loading")?.remove();
  applyFrame();
  startBtn.hidden = false; // the greeting waits for this click: no gesture, no audio
});

startBtn.addEventListener("click", () => {
  startBtn.hidden = true;
  greet();
});

// ── Conversation ────────────────────────────────────────────────────────────

function renderChips() {
  chipsEl.replaceChildren(
    ...SUGGESTIONS.map((text) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = text;
      chip.addEventListener("click", () => send(text));
      return chip;
    }),
  );
}

function setBusy(value) {
  busy = value;
  sendBtn.disabled = value;
  chatInput.disabled = value;
  // A reply still on its way could contradict an order placed meanwhile.
  cartCheckoutBtn.disabled = value;
  cartPlaceBtn.disabled = value;
  if (!value && !voiceMode) chatInput.focus();
  syncMic();
}

let waitingFollowUp = null; // a question whose bubble is not on screen yet
let spokenLines = 0;

/** Puts the question in the chat, and in the reply bubble above the picks. Safe to call twice. */
function revealFollowUp() {
  if (!waitingFollowUp) return;
  appendMessage("assistant", waitingFollowUp);
  replyBubble.textContent = waitingFollowUp;
  waitingFollowUp = null;
}

/** The reply as audio from POST /api/tts (ElevenLabs), which keeps its key on the server. */
async function fetchSpeech(text) {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw Object.assign(new Error(`/api/tts answered ${res.status}`), { status: res.status });
  return res.arrayBuffer();
}

let speechRun = 0; // Stop and every new reply bump it: a run that is no longer current queues nothing more
let queuing = false; // true while speak() may still add lines; the queue draining then is not the end

/** One line on the avatar: ElevenLabs audio when it came back, else (or if that fails) Perxona's own voice. */
async function playLine({ text, emotion, intensity }, audio) {
  const tone = { emotion, intensity };
  if (audio) {
    try {
      const result = await presenter.presentWithAudio(audio, text, tone);
      if (result?.success) return result;
      console.error(`Stylist: presentWithAudio() failed (${result?.code}): ${result?.message ?? ""}`);
    } catch (err) {
      console.error(`Stylist: presentWithAudio() threw: ${err.message}`);
    }
  }
  return presenter.present(text, tone);
}

/**
 * Speaks the lines of a reply in order. Every clip is requested at once, so the
 * second is usually ready while the first is still playing; each line is queued
 * on the presenter as soon as its clip is there. The avatar keeps its thinking
 * pose until the first one is. Both presenter calls resolve with
 * { success: false, … } rather than rejecting.
 * @param {{ text: string, emotion: string, intensity: string }[]} lines
 */
async function speak(lines) {
  const run = ++speechRun;
  queuing = true;
  const clips = lines.map(async ({ text, audio }) => {
    if (audio) return audio; // fetched ahead of time
    if (!config.tts) return null;
    const started = performance.now();
    try {
      const audio = await fetchSpeech(text);
      console.info(`Stylist: ElevenLabs audio ready in ${Math.round(performance.now() - started)} ms`);
      return audio;
    } catch (err) {
      console.error(`Stylist: ElevenLabs speech failed, using Perxona's voice: ${err.message}`);
      if (err.status === 501) config.tts = false; // not configured: stop asking
      return null;
    }
  });
  let result;
  try {
    for (const [i, line] of lines.entries()) {
      const audio = await clips[i];
      if (run !== speechRun) break; // Stop, or a newer reply
      if (i === 0) presenter.setThinking?.(false);
      result = await playLine(line, audio);
      if (!result?.success) break;
    }
  } finally {
    if (run === speechRun) queuing = false;
  }
  return result;
}

/** The greeting's two clips, requested while the page loads so the click answers at once. */
let greetingAudio = null;

/** Lisa's opening, spoken from the Start click. */
async function greet() {
  const unlocked = unlockAudio(); // synchronously: still inside the click
  side.hidden = false;
  appendMessage("assistant", GREETING_LINES[0].text);
  renderChips();
  waitingFollowUp = GREETING_LINES[1].text; // its bubble waits until she says it
  spokenLines = 0;
  setBusy(true);
  holdMic(true);
  try {
    await unlocked;
    while (!config) await new Promise((resolve) => setTimeout(resolve, 50)); // start() is about to finish
    const result = await speak(GREETING_LINES.map((line, i) => ({ ...line, audio: greetingAudio?.[i] })));
    if (!result?.success) throw new Error(`${result?.code}: ${result?.message ?? ""}`);
  } catch (err) {
    revealFollowUp();
    holdMic(false);
    console.error(`Stylist: greeting failed: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

async function send(text) {
  text = text.trim();
  if (!text || busy || !config?.fixedTarget) return;

  chatInput.value = "";
  chipsEl.replaceChildren(); // suggestions are for the first message only
  appendMessage("user", text);
  history.push({ role: "user", text });
  setView("chat"); // the picks collapse; the chat is back while the answer loads
  setBusy(true);
  presenter.setThinking?.(true);

  try {
    // A chip click or the submit is a user action; so is the Voice switch.
    await unlockAudio();

    const {
      reply_text: reply,
      follow_up: followUp,
      cart_actions: cartActions,
      checkout,
      emotion,
      intensity,
      products,
    } = await request("/api/stylist", {
      messages: history
        .slice(-MAX_HISTORY_TURNS)
        .map(({ role, text }) => ({ role, content: text })),
      context: pageContext(),
    });

    const cartNotes = [...applyCartActions(cartActions), ...applyCheckout(checkout)];
    appendMessage("assistant", reply);
    for (const note of cartNotes) appendMessage("note", note);
    // The model should know it asked, so the question goes into the history now;
    // its bubble waits until the avatar gets to it.
    history.push({ role: "assistant", text: followUp ? `${reply} ${followUp.text}` : reply });
    showPicks(products, reply);
    waitingFollowUp = followUp?.text ?? null;
    spokenLines = 0;
    holdMic(true); // until ALL_PERFORMANCE_FINISHED: the mic must not hear the avatar
    const result = await speak([{ text: reply, emotion, intensity }, ...(followUp ? [followUp] : [])]);
    if (!result?.success) {
      revealFollowUp();
      holdMic(false);
      console.error(
        `Stylist: speech failed (${result?.code}): ${result?.message ?? ""}`,
      );
    }
  } catch (err) {
    // Drop the unanswered question, not an answer that may already be pushed.
    if (history.at(-1)?.role === "user") history.pop();
    revealFollowUp();
    holdMic(false);
    presenter.setThinking?.(false);
    appendMessage("error", err.status === 429 ? RATE_LIMIT_REPLY : FAILURE_REPLY);
    setView("chat"); // the error is in the log, which the picks view hides
    console.error(`Stylist: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  send(chatInput.value);
});

soundBtn.addEventListener("click", () => {
  muted = !muted;
  presenter.muteAudio?.(muted);
  soundBtn.textContent = muted ? "Sound off" : "Sound on";
  soundBtn.setAttribute("aria-pressed", String(muted));
});

stopBtn.addEventListener("click", () => {
  speechRun++; // a clip still on its way must not start after Stop
  queuing = false;
  presenter.interruptPresentation?.();
  revealFollowUp();
  holdMic(false); // not every interrupt is followed by ALL_PERFORMANCE_FINISHED
});

// ── Voice mode ──────────────────────────────────────────────────────────────
// Perxona has no microphone input of its own: the presenter only speaks. Voice
// mode uses the browser's SpeechRecognition (Chrome and Safari; the audio goes
// to the browser vendor's speech service). Each recognised sentence goes through
// send(), so it lands in the chat log like a typed message. The mic is open only
// in voice mode, and only while nothing else is going on: not while a reply is
// loading, and not while the avatar talks (it would transcribe itself).

const SPEECH_LANG = "en-US";
const MIC_RESUME_MS = 400; // let the last of the avatar's audio die out
const SPEAKING_FAILSAFE_MS = 60_000; // ALL_PERFORMANCE_FINISHED never came
const IDLE_PLACEHOLDER = chatInput.placeholder;
const recognitionCtor = () =>
  window.SpeechRecognition || window.webkitSpeechRecognition;

let voiceMode = false;
let rec = null;
let micTimer = 0;
let speakingTimer = 0;

/** The avatar starts or stops holding the mic shut. */
function holdMic(on) {
  speaking = on;
  clearTimeout(speakingTimer);
  clearTimeout(micTimer);
  if (on) speakingTimer = setTimeout(() => holdMic(false), SPEAKING_FAILSAFE_MS);
  else micTimer = setTimeout(syncMic, MIC_RESUME_MS);
}

/** Opens or closes the mic so it matches what voice mode wants right now. */
function syncMic() {
  const wanted = voiceMode && !busy && !speaking && !document.hidden;
  if (wanted && !rec) startListening();
  else if (!wanted && rec) {
    rec.discard = true; // an abandoned sentence is not sent
    rec.abort();
  }
}

function startListening() {
  const Recognition = recognitionCtor();
  if (!Recognition) return;
  const r = (rec = new Recognition());
  let heard = "";
  r.lang = SPEECH_LANG;
  r.interimResults = true; // the words appear in the input while you speak
  r.onstart = () => {
    modeEl.dataset.mic = "on";
    chatInput.placeholder = "Listening…";
  };
  r.onspeechstart = () => presenter.setListening?.(true);
  r.onresult = (event) => {
    heard = Array.from(event.results, (res) => res[0].transcript).join("").trim();
    chatInput.value = heard;
  };
  r.onerror = (event) => {
    // "no-speech" and "aborted" are routine: onend reopens the mic.
    const reason = {
      "not-allowed": "Microphone access is blocked. Allow it for this site to use voice mode.",
      "service-not-allowed": "Microphone access is blocked. Allow it for this site to use voice mode.",
      "audio-capture": "No microphone found.",
      network: "Speech recognition couldn't reach its service. Back to chat mode.",
    }[event.error];
    if (!reason) return;
    r.discard = true;
    appendMessage("error", reason);
    setMode("chat");
  };
  r.onend = () => {
    if (rec === r) rec = null;
    modeEl.dataset.mic = "off";
    chatInput.placeholder = IDLE_PLACEHOLDER;
    presenter.setListening?.(false);
    if (chatInput.value === heard) chatInput.value = "";
    if (!r.discard && heard) send(heard); // send() closes the mic through setBusy
    else micTimer = setTimeout(syncMic, MIC_RESUME_MS);
  };
  try {
    r.start();
  } catch (err) {
    rec = null;
    console.error(`Stylist: speech recognition failed to start: ${err.message}`);
  }
}

function setMode(mode) {
  voiceMode = mode === "voice";
  if (voiceMode) unlockAudio().catch(() => {}); // still inside the click
  for (const button of modeEl.querySelectorAll("button"))
    button.setAttribute("aria-checked", String(button.dataset.mode === mode));
  syncMic();
  if (!voiceMode && !busy) chatInput.focus();
}

modeEl.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-mode]");
  if (button && !button.disabled) setMode(button.dataset.mode);
});

if (!recognitionCtor()) {
  const voiceButton = modeEl.querySelector('[data-mode="voice"]');
  voiceButton.disabled = true;
  voiceButton.title = "Voice input isn't supported in this browser. Try Chrome or Safari.";
}

presenter.addEventListener("ALL_PERFORMANCE_FINISHED", () => {
  if (queuing) return; // the first line ended before the second was queued
  revealFollowUp();
  holdMic(false);
});
// The second line of a reply is its question: show it when the avatar starts it.
presenter.addEventListener("PLAYING_SPEECH_TEXT", () => {
  if (waitingFollowUp && ++spokenLines >= 2) revealFollowUp();
});
document.addEventListener("visibilitychange", syncMic);

frameBtn.addEventListener("click", () => {
  frame = frame === "fullbody" ? "halfbody" : "fullbody";
  applyFrame();
});

// Called last: a rejection in top-level await would abort module evaluation
// and leave every handler above unregistered.
async function start() {
  const cfg = await request("/api/config");
  const blocker =
    (cfg.mock && "mock mode cannot drive the presenter") ||
    (!cfg.fixedTarget && "no presenter target — see the server's startup log");
  if (blocker) throw new Error(blocker);
  await loadPresenterEngine(cfg.presenterUrl);
  const { connect_key: connectKey } = await request("/api/connect-key");
  await presenter.initializeWithConnectKey(connectKey, cfg.fixedTarget);
  // The first ElevenLabs request after a quiet spell can take several seconds:
  // fetching the greeting now also warms the voice for the shopper's first answer.
  if (cfg.tts) greetingAudio = GREETING_LINES.map(({ text }) => fetchSpeech(text).catch(() => null));
  return cfg;
}

config = await start().catch((err) => {
  showStageError(err.message);
  return {};
});
