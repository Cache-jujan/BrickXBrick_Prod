// Money on screen. The server sends pesos as text ("1234.50") and whole centavos as integers: both are formatted by
// moving digits around, never by arithmetic on a float. "-" is a real minus sign so it reads clearly in a column.

function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "1234.5" -> "₱1,234.50", "-80" -> "−₱80.00". Anything that is not an amount shows as an em dash. */
export function peso(text) {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(text ?? "").trim());
  if (!m) return "—";
  const sign = m[1] && (m[2] !== "0" || /[1-9]/.test(m[3] || "")) ? "−" : "";
  return `${sign}₱${group(m[2])}.${(m[3] || "").padEnd(2, "0")}`;
}

/** 123456 (whole centavos) -> "₱1,234.56". */
export function pesoFromCentavos(centavos) {
  const n = Number(centavos);
  if (!Number.isSafeInteger(n)) return "—";
  const abs = Math.abs(n);
  return peso(`${n < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`);
}
