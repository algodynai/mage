/** Orders two extension versions by SemVer precedence. Free of Node modules, so that the web app can use it. */
export function compareVersions(left: string, right: string): number {
  const split = (v: string) => v.split("+", 1)[0].split(/-(.*)/, 2);
  const [leftVersion, leftPre] = split(left);
  const [rightVersion, rightPre] = split(right);
  const leftNumbers = leftVersion.split(".");
  const rightNumbers = rightVersion.split(".");
  for (let i = 0; i < 3; i++) {
    const difference = Number(leftNumbers[i]) - Number(rightNumbers[i]);
    if (difference) return difference;
  }
  if (leftPre === rightPre) return 0;
  if (!leftPre || !rightPre) return leftPre ? -1 : 1;
  const a = leftPre.split(".");
  const b = rightPre.split(".");
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const aNumeric = /^\d+$/.test(a[i]);
    const bNumeric = /^\d+$/.test(b[i]);
    if (aNumeric && bNumeric) return Number(a[i]) - Number(b[i]);
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}
