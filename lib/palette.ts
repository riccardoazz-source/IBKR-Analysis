// The colours of a dividend's state, the same in every tab, the calendar and
// the iPhone widget: received (amber, the dividends colour), declared or
// accrued (green: fixed, not paid yet), estimated (blue), late (red), and the
// calendar's ex-dates and announcements.
export const DIV = {
  received: "#f59e0b",
  receivedDim: "#fcd9a0",
  text: "#d97706",
  declared: "#16a34a",
  declaredDim: "#bbf7d0",
  estimated: "#3b82f6",
  estimatedBar: "#bfdbfe",
  estimatedDim: "#e0ecfe",
  due: "#dc2626",
  ex: "#8b5cf6",
  announced: "#6b7280",
} as const;
