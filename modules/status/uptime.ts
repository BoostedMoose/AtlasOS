// Readable uptime text, e.g. '45 s', '5 min', '2 h 5 min', '3 d 4 h'. Pure, so it can be tested without a server.
export const formatUptime = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) {
    const rest = m % 60;
    return rest ? `${h} h ${rest} min` : `${h} h`;
  }
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return rest ? `${d} d ${rest} h` : `${d} d`;
};
