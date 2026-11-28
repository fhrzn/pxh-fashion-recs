// The Qdrant search with the embedder and Qdrant faked: the filter it builds,
// the dedupe, and the order it loosens filters in.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OLLAMA_QUERY_PREFIX,
  bestPerProduct,
  buildFilter,
  createCatalogSearch,
  embedderFromEnv,
  filterError,
  ollamaEmbedder,
  openAiEmbedder,
} from "../catalog-search.mjs";

const point = (id, score, extra = {}) => ({
  score,
  payload: { product_id: id, name: `Item ${id}`, price: 20, ...extra },
});

/** A Qdrant that answers each call with the next list of points, and records the calls. */
const fakeQdrant = (...answers) => {
  const calls = [];
  const queryPoints = async (q) => {
    calls.push(q);
    return answers[calls.length - 1] ?? [];
  };
  return { calls, queryPoints };
};
const embed = async () => [0.1, 0.2];

describe("buildFilter", () => {
  it("is undefined with nothing set", () => {
    assert.equal(buildFilter({}), undefined);
    assert.equal(buildFilter({ colors: [] }), undefined);
  });

  it("maps each filter onto its payload field", () => {
    assert.deepEqual(
      buildFilter({ gender: "men", categories: ["shoes"], colors: ["black"], price_max: 6000 }).must,
      [
        { key: "gender", match: { any: ["men", "unisex"] } },
        { key: "category", match: { any: ["shoes"] } },
        { key: "color_family", match: { any: ["black"] } },
        { key: "price", range: { lte: 6000 } },
      ],
    );
  });

  it("keeps unisex pieces in a men's or women's search, and only them for unisex", () => {
    assert.deepEqual(buildFilter({ gender: "women" }).must, [{ key: "gender", match: { any: ["women", "unisex"] } }]);
    assert.deepEqual(buildFilter({ gender: "unisex" }).must, [{ key: "gender", match: { value: "unisex" } }]);
  });
});

describe("bestPerProduct", () => {
  it("keeps the best point of each product, best first", () => {
    const out = bestPerProduct([point("1", 0.4), point("2", 0.9), point("1", 0.7)], 5);
    assert.deepEqual(out.map((p) => [p.payload.product_id, p.score]), [["2", 0.9], ["1", 0.7]]);
  });

  it("cuts at the limit", () => {
    assert.equal(bestPerProduct([point("1", 1), point("2", 0.9), point("3", 0.8)], 2).length, 2);
  });
});

describe("createCatalogSearch", () => {
  it("asks for four times the limit and returns the hits", async () => {
    const { calls, queryPoints } = fakeQdrant([point("1", 0.9), point("2", 0.8)]);
    const search = createCatalogSearch({ embed, queryPoints });

    const out = await search({ query: "black jacket", filters: { gender: "men" }, limit: 2 });

    assert.equal(calls[0].limit, 8);
    assert.deepEqual(calls[0].vector, [0.1, 0.2]);
    assert.deepEqual(out.hits.map((h) => h.product_id), ["1", "2"]);
    assert.deepEqual(out.dropped_filters, []);
  });

  it("drops the soft filter until it has enough", async () => {
    const { calls, queryPoints } = fakeQdrant([point("1", 0.9)], [point("1", 0.9), point("2", 0.8)]);
    const search = createCatalogSearch({ embed, queryPoints });

    const out = await search({
      query: "jacket",
      filters: { gender: "men", categories: ["jackets_coats"], colors: ["black"], price_max: 20000 },
      limit: 2,
    });

    assert.deepEqual(out.dropped_filters, ["colors"]);
    assert.equal(out.hits.length, 2);
    // gender, category and price are hard filters: they stay on the last call.
    assert.deepEqual(calls[1].filter.must.map((c) => c.key), ["gender", "category", "price"]);
  });

  it("returns what it found when no soft filter is left", async () => {
    const { queryPoints } = fakeQdrant([point("1", 0.9)], [point("1", 0.9)]);
    const search = createCatalogSearch({ embed, queryPoints });

    const out = await search({ query: "jacket", filters: { colors: ["pink"] }, limit: 3 });

    assert.deepEqual(out.dropped_filters, ["colors"]);
    assert.equal(out.hits.length, 1);
  });

  it("refuses an empty query, a bad limit and an inverted price range", async () => {
    const search = createCatalogSearch({ embed, queryPoints: async () => [] });
    assert.match((await search({ query: "  " })).error, /empty/);
    assert.match((await search({ query: "x", limit: 0 })).error, /limit/);
    assert.match((await search({ query: "x", filters: { price_min: 9, price_max: 1 } })).error, /price_min/);
  });
});

describe("filterError", () => {
  it("accepts what the model's tool schema allows", () => {
    assert.equal(
      filterError({ gender: "women", categories: ["dresses"], colors: ["pink"], price_max: 8000 }),
      null,
    );
  });

  it("refuses a value or key the catalog does not hold", () => {
    assert.match(filterError({ gender: "kids" }), /gender/);
    assert.match(filterError({ categories: ["capes"] }), /categories/);
    assert.match(filterError({ categories: ["swimwear"] }), /categories/);
    assert.match(filterError({ colors: ["navy"] }), /colors/);
    assert.match(filterError({ fits: ["slim"] }), /Unknown filter/);
    assert.match(filterError({ price_max: "60" }), /number/);
    assert.match(filterError({ size: "M" }), /Unknown filter/);
  });
});

describe("embedders", () => {
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  const recording = (answer) => {
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return answer();
    };
    return { sent, fetchImpl };
  };

  it("ollama: prefixes the query and scales the vector to length 1", async () => {
    const { sent, fetchImpl } = recording(reply({ embeddings: [[3, 4]] }));
    const vector = await ollamaEmbedder({}, fetchImpl)("red dress");

    assert.equal(sent[0].url, "http://localhost:11434/api/embed");
    assert.deepEqual(sent[0].body, {
      model: "embeddinggemma-2:440m",
      input: [`${OLLAMA_QUERY_PREFIX}red dress`],
    });
    assert.deepEqual(vector, [0.6, 0.8]);
  });

  it("openai: sends the bare query with the key and dimensions", async () => {
    const { sent, fetchImpl } = recording(reply({ data: [{ embedding: [1, 2] }] }));
    const env = { LLM_API_KEY: "k", EMBEDDING_DIMENSIONS: "256" };
    assert.deepEqual(await openAiEmbedder(env, fetchImpl)("red dress"), [1, 2]);

    assert.equal(sent[0].url, "https://api.openai.com/v1/embeddings");
    assert.deepEqual(sent[0].body, { model: "text-embedding-3-small", input: "red dress", dimensions: 256 });
    assert.equal(sent[0].headers.authorization, "Bearer k");
  });

  it("fails with a 502 and no provider detail", async () => {
    const { fetchImpl } = recording(reply({ error: "secret reason" }, 500));
    await assert.rejects(ollamaEmbedder({}, fetchImpl)("x"), (err) => err.status === 502 && !/secret/.test(err.message));
  });

  it("picks the provider from EMBEDDING_PROVIDER, ollama by default", () => {
    assert.equal(typeof embedderFromEnv({}), "function");
    assert.equal(typeof embedderFromEnv({ EMBEDDING_PROVIDER: "OpenAI" }), "function");
    assert.throws(() => embedderFromEnv({ EMBEDDING_PROVIDER: "cohere" }), /EMBEDDING_PROVIDER/);
  });
});
