// Product search straight against Qdrant, without a Python service in between.
// It embeds the query, asks Qdrant for the nearest products that match the
// filters, and loosens the soft filters one at a time when too few match.
//
// The filters are the payload fields the collection really fills in: gender,
// category, colour family and price. Add a field here (ALLOWED, buildFilter)
// and to the search_products tool in stylist.mjs when the catalog gets one.
//
// The query is embedded by EMBEDDING_PROVIDER: "ollama" (the default, the same
// model and task prefix fashion-recs indexed with) or "openai". The collection
// must hold vectors made by the SAME model, dimension and prefix: switching the
// provider means re-embedding the catalog into a collection of its own.
//
// The contract stylist.mjs relies on (the fashion-recs service answers the same way):
//   search({ query, filters, limit }) → { hits, dropped_filters } | { error }

/** Dropped in this order, most expendable first, when a search finds too few. */
export const SOFT_FILTERS = ["colors"];

const MAX_LIMIT = 20;
const OVERFETCH = 4; // one product has several points; ask for more, dedupe after

/**
 * What each filter accepts: the values found in the collection's payload. Anything
 * else is refused up front, and stylist.mjs builds the model's tool schema from this.
 * A filter value the catalog does not hold would only return nothing.
 */
export const ALLOWED = {
  gender: ["women", "men", "unisex"],
  categories: [
    "accessories", "dresses", "hoodies_sweatshirts", "jackets_coats", "jeans", "shoes",
    "shorts", "skirts", "socks_tights", "t_shirts", "trousers", "underwear",
  ],
  colors: ["black", "white", "gray", "beige", "blue", "green", "pink", "orange", "multicolor"],
}; // prettier-ignore
const NUMBER_FILTERS = ["price_min", "price_max"];

/** The reason a filters object would be refused, or null. */
export function filterError(filters) {
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    if (NUMBER_FILTERS.includes(key)) {
      if (typeof value !== "number" || !Number.isFinite(value)) return `${key} must be a number`;
    } else if (key === "gender") {
      if (!ALLOWED.gender.includes(value)) return `Unknown gender: ${value}. Allowed: ${ALLOWED.gender.join(", ")}`;
    } else if (ALLOWED[key]) {
      if (!Array.isArray(value)) return `${key} must be a list`;
      const bad = value.find((v) => !ALLOWED[key].includes(v));
      if (bad !== undefined) return `Unknown ${key} value: ${bad}. Allowed: ${ALLOWED[key].join(", ")}`;
    } else {
      return `Unknown filter: ${key}`;
    }
  }
  if (filters.price_min != null && filters.price_max != null && filters.price_min > filters.price_max)
    return "price_min must be less than or equal to price_max";
  return null;
}

const isSet = (value) => (Array.isArray(value) ? value.length > 0 : value != null);

/** The Qdrant filter for a filters object, or undefined when nothing is set. */
export function buildFilter(filters = {}) {
  const must = [];
  const matchAny = (key, any) => must.push({ key, match: { any } });
  // Unisex pieces suit anyone: a men's or women's search keeps them.
  if (filters.gender === "unisex") must.push({ key: "gender", match: { value: "unisex" } });
  else if (filters.gender) matchAny("gender", [filters.gender, "unisex"]);
  if (filters.categories?.length) matchAny("category", filters.categories);
  if (filters.colors?.length) matchAny("color_family", filters.colors);
  if (filters.price_min != null || filters.price_max != null) {
    const range = {};
    if (filters.price_min != null) range.gte = filters.price_min;
    if (filters.price_max != null) range.lte = filters.price_max;
    must.push({ key: "price", range });
  }
  return must.length ? { must } : undefined;
}

/** The best-scoring point per product, best first, at most `limit` of them. */
export function bestPerProduct(points, limit) {
  const best = new Map();
  for (const point of points) {
    const id = point.payload?.product_id;
    if (!best.has(id) || point.score > best.get(id).score) best.set(id, point);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** What the rest of the app reads of a point: the payload plus its score. */
export const toHit = (point) => ({
  product_id: point.payload?.product_id ?? "",
  name: point.payload?.name ?? "",
  url: point.payload?.url ?? "",
  price: point.payload?.price ?? 0,
  currency: point.payload?.currency ?? "",
  gender: point.payload?.gender ?? "",
  category: point.payload?.category ?? "",
  color_name: point.payload?.color_name ?? "",
  color_family: point.payload?.color_family ?? "",
  description: point.payload?.description ?? null,
  image_url: point.payload?.image_url ?? null,
  score: point.score,
});

/**
 * @param {{ embed: (text: string) => Promise<number[]>,
 *           queryPoints: (q: { vector: number[], filter?: object, limit: number }) => Promise<{score: number, payload: object}[]> }} deps
 */
export function createCatalogSearch({ embed, queryPoints }) {
  return async function search({ query, filters, limit = 6 }) {
    if (typeof query !== "string" || !query.trim()) return { error: "Query text cannot be empty" };
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      return { error: `limit must be between 1 and ${MAX_LIMIT}` };
    const invalid = filterError(filters ?? {});
    if (invalid) return { error: invalid };

    const vector = await embed(query); // as given, like the Python service
    const dropped = [];
    let current = { ...filters };
    for (;;) {
      const points = await queryPoints({
        vector,
        filter: buildFilter(current),
        limit: limit * OVERFETCH,
      });
      const best = bestPerProduct(points, limit);
      const next = best.length >= limit ? null : SOFT_FILTERS.find((name) => isSet(current[name]));
      if (!next) return { hits: best.map(toHit), dropped_filters: dropped };
      dropped.push(next);
      current = { ...current, [next]: undefined };
    }
  };
}

// ── Real dependencies, from the environment ─────────────────────────────────

const failure = (message) => Object.assign(new Error(message), { status: 502 });

/** Query prefix for embeddinggemma; the index must have been built with its document twin. */
export const OLLAMA_QUERY_PREFIX = "task: search result | query: ";

/** Embeds one query with Ollama: task prefix, then scale to a unit vector. */
export function ollamaEmbedder(env = process.env, fetchImpl = fetch) {
  const base = (env.OLLAMA_URL ?? "http://localhost:11434").replace(/\/+$/, "");
  const model = env.EMBEDDING_MODEL ?? "embeddinggemma-2:440m";
  return async (text) => {
    let res;
    try {
      res = await fetchImpl(`${base}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, input: [OLLAMA_QUERY_PREFIX + text] }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw failure("Query embedding is unreachable");
    }
    if (!res.ok) {
      console.error(`Ollama ${res.status} (${model}): ${(await res.text()).slice(0, 300)}`);
      throw failure(`Query embedding answered ${res.status}`);
    }
    const vector = (await res.json()).embeddings?.[0];
    if (!Array.isArray(vector)) throw failure("Query embedding returned no vector");
    const norm = Math.hypot(...vector);
    return vector.map((x) => x / norm);
  };
}

/** Embeds one query with an OpenAI-compatible /embeddings endpoint (no task prefix). */
export function openAiEmbedder(env = process.env, fetchImpl = fetch) {
  const base = env.EMBEDDING_BASE_URL ?? "https://api.openai.com/v1";
  const key = env.EMBEDDING_API_KEY ?? env.LLM_API_KEY;
  const model = env.EMBEDDING_MODEL ?? "text-embedding-3-small";
  const dimensions = Number(env.EMBEDDING_DIMENSIONS) || undefined;
  return async (text) => {
    let res;
    try {
      res = await fetchImpl(`${base}/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: text, ...(dimensions && { dimensions }) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw failure("Query embedding is unreachable");
    }
    if (!res.ok) {
      // The provider's reason goes to the server log only.
      console.error(`Embedding upstream ${res.status} (${model}): ${(await res.text()).slice(0, 300)}`);
      throw failure(`Query embedding answered ${res.status}`);
    }
    const vector = (await res.json()).data?.[0]?.embedding;
    if (!Array.isArray(vector)) throw failure("Query embedding returned no vector");
    return vector;
  };
}

/** The embedder EMBEDDING_PROVIDER names: "ollama" (default) or "openai". */
export function embedderFromEnv(env = process.env) {
  const provider = (env.EMBEDDING_PROVIDER ?? "ollama").toLowerCase();
  if (provider === "ollama") return ollamaEmbedder(env);
  if (provider === "openai") return openAiEmbedder(env);
  throw failure(`Unknown EMBEDDING_PROVIDER "${provider}": use ollama or openai`);
}

/** Queries one Qdrant collection over REST (a local instance, or Qdrant Cloud with an API key). */
export function qdrantQuery(env = process.env) {
  const base = env.QDRANT_URL.replace(/\/+$/, "");
  const collection = env.QDRANT_COLLECTION ?? "fashion_products_text";
  return async ({ vector, filter, limit }) => {
    let res;
    try {
      res = await fetch(`${base}/collections/${encodeURIComponent(collection)}/points/query`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(env.QDRANT_API_KEY && { "api-key": env.QDRANT_API_KEY }),
        },
        body: JSON.stringify({ query: vector, filter, limit, with_payload: true }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw failure("Product search is unreachable");
    }
    if (!res.ok) {
      console.error(`Qdrant ${res.status} (${collection}): ${(await res.text()).slice(0, 300)}`);
      throw failure(`Product search answered ${res.status}`);
    }
    return (await res.json()).result?.points ?? [];
  };
}

/** The search wired to the environment; only valid when QDRANT_URL is set. */
export const catalogSearchFromEnv = (env = process.env) =>
  createCatalogSearch({ embed: embedderFromEnv(env), queryPoints: qdrantQuery(env) });
