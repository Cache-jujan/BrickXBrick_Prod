// W2: the pure rules (lib/workforceRules.js): pesos to centavos without floats, dates, names.
const test = require("node:test");
const assert = require("node:assert/strict");
const { pesosToCentavos, centavosToPesos, dayInput, nameTokens, rateKindFor, dayBefore, SEPARATION_REASONS } = require("../src/lib/workforceRules");

test("pesos become whole centavos without float arithmetic", () => {
  assert.equal(pesosToCentavos("650"), 65000);
  assert.equal(pesosToCentavos("650.5"), 65050);
  assert.equal(pesosToCentavos(650.25), 65025);
  assert.equal(pesosToCentavos("0.10"), 10);
  assert.equal(pesosToCentavos("1234.56"), 123456);
  assert.equal(pesosToCentavos(19.99), 1999);
});

test("bad amounts are refused: zero, negative, 3 decimals, text, empty, too large", () => {
  for (const bad of [0, "0.00", -5, "-5", "650.123", "abc", "", null, undefined, "1e3", "650,5", 100001]) {
    assert.throws(() => pesosToCentavos(bad), (e) => e.status === 400, String(bad));
  }
  assert.equal(pesosToCentavos(100000), 10000000);
});

test("centavos are shown as pesos text with two decimals", () => {
  assert.equal(centavosToPesos(65000), "650.00");
  assert.equal(centavosToPesos(65005), "650.05");
  assert.equal(centavosToPesos(5), "0.05");
  assert.equal(centavosToPesos("x"), null);
});

test("days must be real calendar days", () => {
  assert.equal(dayInput("2026-02-28", { field: "d" }), "2026-02-28");
  for (const bad of ["2026-02-30", "26-01-01", "2026/01/01", 20260101, "", null]) {
    assert.throws(() => dayInput(bad, { field: "d" }), (e) => e.status === 400, String(bad));
  }
  assert.equal(dayInput(undefined, { field: "d", required: false }), null);
  assert.equal(dayBefore("2026-03-01"), "2026-02-28");
  assert.equal(dayBefore("2026-01-01"), "2025-12-31");
});

test("first and last word of a name; one word has no tokens; the pay basis follows the group", () => {
  assert.deepEqual(nameTokens("  Juan  Dela Cruz "), { first: "juan", last: "cruz" });
  assert.equal(nameTokens("Juan"), null);
  assert.equal(rateKindFor("immersion"), "weekly_allowance");
  assert.equal(rateKindFor("site"), "daily");
  assert.equal(SEPARATION_REASONS.length, 5);
});
