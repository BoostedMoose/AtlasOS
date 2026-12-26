// Cuts long tool output for the screen and says how much is missing, in lines: that is how code and logs are read.

export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  // whole lines, unless that would drop much of what fits
  const nl = s.lastIndexOf('\n', max);
  const whole = nl > max / 2;
  const rest = s.slice(whole ? nl + 1 : max).replace(/\n+$/, '');
  const lines = rest.split('\n').length;
  // the rest of one long line (minified code, JSON) is not "1 line"
  const missing = whole || lines > 1 ? `${lines} more ${lines === 1 ? 'line' : 'lines'}` : `${s.length - max} more characters`;
  return `${s.slice(0, whole ? nl : max)}\n… (${missing})`;
}
