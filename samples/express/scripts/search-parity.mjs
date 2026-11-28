// Runs the same searches through the Python service (FASHION_SEARCH_URL) and
// through catalog-search.mjs (QDRANT_URL + EMBEDDING_PROVIDER) and reports every
// difference. Needs both backends running; not part of `npm test`.
//   node scripts/search-parity.mjs
// It builds its own settings (local Qdrant, Ollama embeddings) and ignores .env,
// so a QDRANT_URL or EMBEDDING_* set for a deployment cannot skew the comparison.
// Override with PARITY_QDRANT_URL, PARITY_QDRANT_COLLECTION, OLLAMA_URL, FASHION_SEARCH_URL.
import { catalogSearchFromEnv } from "../catalog-search.mjs";

const python = process.env.FASHION_SEARCH_URL ?? "http://localhost:8000";
const node = catalogSearchFromEnv({
  QDRANT_URL: process.env.PARITY_QDRANT_URL ?? "http://localhost:6333",
  QDRANT_COLLECTION: process.env.PARITY_QDRANT_COLLECTION ?? "fashion_products_text",
  EMBEDDING_PROVIDER: "ollama",
  OLLAMA_URL: process.env.OLLAMA_URL,
});
const SCORE_TOLERANCE = 1e-4; // float32 in Python, float64 here

const CASES = [
  { query: "black derby shoes under $60", filters: { gender: "men", price_max: 60 } },
  { query: "summer dress for a wedding", filters: { gender: "women", categories: ["dresses"] } },
  { query: "cozy knitwear", filters: { colors: ["beige"] } },
  { query: "comfortable shoes for walking" },
  { query: "streetwear hoodie", filters: { gender: "men", categories: ["hoodies_sweatshirts"], fits: ["oversized"] } },
  { query: "boho maxi skirt", filters: { gender: "women", lengths: ["maxi"], patterns: ["floral"] } },
  { query: "slim fit white shirt", filters: { gender: "men", colors: ["white"], fits: ["slim"], sleeve_lengths: ["long"] } },
  { query: "formal blazer", filters: { gender: "women", categories: ["blazers_suits"], price_min: 40, price_max: 90 } },
  { query: "swimwear", filters: { gender: "men", colors: ["pink"], patterns: ["animal"], fits: ["skinny"] } }, // forces relaxation
  { query: "red", filters: { gender: "women", colors: ["red"], patterns: ["striped"], lengths: ["ankle"], fits: ["muscle"] } },
  { query: "jeans", filters: { categories: ["jeans"], price_max: 25 }, limit: 10 },
  { query: "jacket", filters: { gender: "men", new_arrival: true }, limit: 3 },
  { query: "something warm for winter hiking", filters: { price_max: 5 } },
  { query: "elegant evening look", limit: 20 },
  { query: "t-shirt", filters: { categories: ["t_shirts"], colors: ["black", "white"] }, limit: 1 },
  { query: "ผ้าคลุมไหล่" }, // non-English
  { query: "   padded   jacket  " }, // untrimmed, as given
  // refused by both:
  { query: "" },
  { query: "dress", filters: { categories: ["capes"] } },
  { query: "dress", filters: { colors: ["navy"] } },
  { query: "dress", filters: { price_min: 90, price_max: 10 } },
  { query: "dress", limit: 21 },
  { query: "dress", limit: 0 },
  { query: "dress", filters: { size: "M" } },
];

async function viaPython(body) {
  const res = await fetch(`${python}/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 422) return { refused: true };
  if (!res.ok) throw new Error(`python answered ${res.status}`);
  return res.json();
}

async function viaNode(body) {
  const out = await node({ limit: 6, ...body });
  return out.error ? { refused: true } : out;
}

const FIELDS = [
  "product_id", "name", "url", "price", "gender", "category", "color_name", "color_family",
  "patterns", "fits", "lengths", "sleeve_lengths", "concepts", "new_arrival", "description",
]; // image_url is left out: Python fills a path of its own server's /images route

function diff(a, b) {
  if (a.refused || b.refused) return a.refused === b.refused ? [] : [`refused: python=${!!a.refused} node=${!!b.refused}`];
  const problems = [];
  if (JSON.stringify(a.dropped_filters) !== JSON.stringify(b.dropped_filters))
    problems.push(`dropped_filters: ${a.dropped_filters} vs ${b.dropped_filters}`);
  if (a.hits.length !== b.hits.length) problems.push(`hit count: ${a.hits.length} vs ${b.hits.length}`);
  a.hits.forEach((hit, i) => {
    const other = b.hits[i];
    if (!other) return;
    if (hit.product_id !== other.product_id) problems.push(`#${i} id: ${hit.product_id} vs ${other.product_id}`);
    if (Math.abs(hit.score - other.score) > SCORE_TOLERANCE)
      problems.push(`#${i} score: ${hit.score} vs ${other.score}`);
    for (const field of FIELDS)
      if (JSON.stringify(hit[field]) !== JSON.stringify(other[field])) problems.push(`#${i} ${field}`);
  });
  return problems;
}

let failed = 0;
for (const c of CASES) {
  const body = { filters: undefined, ...c };
  const label = `${JSON.stringify(c.query)} ${JSON.stringify(c.filters ?? {})}${c.limit ? ` limit=${c.limit}` : ""}`;
  try {
    const [a, b] = [await viaPython({ limit: 6, ...body }), await viaNode(body)];
    const problems = diff(a, b);
    if (problems.length) failed++;
    const note = a.refused ? "both refused" : `${a.hits.length} hits${a.dropped_filters.length ? `, dropped ${a.dropped_filters}` : ""}`;
    console.log(`${problems.length ? "DIFF" : "same"}  ${label}  → ${problems.length ? problems.join("; ") : note}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${label}  → ${err.message}`);
  }
}
console.log(`\n${CASES.length - failed}/${CASES.length} identical`);
process.exit(failed ? 1 : 0);
