export function root(x: number, r = 21): string {
  const angle = ((x * 270 - 135) * Math.PI) / 180;
  return [28 + Math.sin(angle) * r, 28 - Math.cos(angle) * r].join(" ");
}

export function arc(x: number, r = 23): string {
  const largeArc = x > 2 / 3 ? 1 : 0;
  return `M${root(0, r)}A${r} ${r} 0 ${largeArc} 1 ${root(x, r)}`;
}
