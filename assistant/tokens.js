// Token accounting. ChatGPT reports usage; anything without a figure is estimated.
export const estimate = (text) => Math.ceil(String(text || '').length / 4);

export const sum = (tokens) => (tokens?.in || 0) + (tokens?.out || 0);

export const format = (value) => {
  const number = Math.max(0, Number(value) || 0);
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1)}m`;
  if (number >= 1_000) return `${(number / 1_000).toFixed(1)}k`;
  return String(number);
};
