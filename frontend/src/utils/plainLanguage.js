// Plain-language copy for the fraud-screening (F9) feature. The backend keeps
// its technical values (Ticket_Mismatch and the like); everything a General Manager or client reads
// goes through here so the wording stays the same on every page. The wording
// itself lives in shared/i18n/messages.json; these helpers pick the right key.

export const PESO_EXACT = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

// `tv` is the translate-a-backend-value helper from useLocale(). A flag type
// the catalog doesn't know is shown with its underscores replaced by spaces.
export function flagLabel(flagType, tv) {
  const label = tv("flag", flagType);
  return label !== flagType ? label : String(flagType || "").replace(/_/g, " ");
}
