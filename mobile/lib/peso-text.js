// Pesos on the phone, with a real minus sign for a negative amount (lib/money.ts is for the receipt screens). The server sends amounts as text ("1234.50"): they are formatted by moving digits, not by
// arithmetic on a float. Plain JavaScript so it runs under node --test.
export function peso(text) {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(text ?? "").trim());
  if (!m) return "—";
  const negative = m[1] && (m[2] !== "0" || /[1-9]/.test(m[3] || ""));
  return `${negative ? "−" : ""}₱${m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(m[3] || "").padEnd(2, "0")}`;
}
