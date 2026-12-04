import test from "node:test";
import assert from "node:assert/strict";
import { peso, pesoFromCentavos } from "./money.js";

test("pesos are grouped and always have two decimals", () => {
  assert.equal(peso("0"), "₱0.00");
  assert.equal(peso("650"), "₱650.00");
  assert.equal(peso("1234.5"), "₱1,234.50");
  assert.equal(peso("1234567.89"), "₱1,234,567.89");
});

test("a negative amount shows a minus sign; zero never does", () => {
  assert.equal(peso("-127"), "−₱127.00");
  assert.equal(peso("-0.00"), "₱0.00");
  assert.equal(peso("-0.05"), "−₱0.05");
});

test("whole centavos", () => {
  assert.equal(pesoFromCentavos(65000), "₱650.00");
  assert.equal(pesoFromCentavos(-12526), "−₱125.26");
  assert.equal(pesoFromCentavos(5), "₱0.05");
  assert.equal(pesoFromCentavos(1.5), "—");
});

test("not an amount: an em dash", () => {
  for (const bad of [null, undefined, "", "abc", "1e5", "1.234"]) assert.equal(peso(bad), "—", String(bad));
});
