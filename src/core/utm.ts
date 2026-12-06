/**
 * WGS84/ETRS89 geographic -> UTM zone 32N (EPSG:25832), the grid of the Bavarian terrain model.
 * Krüger series to 6th order (sub-millimetre within a zone). GRS80 and WGS84 differ by < 0.1 mm here.
 */
const A = 6378137;
const F = 1 / 298.257222101; // GRS80
const K0 = 0.9996;
const LON0 = (9 * Math.PI) / 180; // zone 32 central meridian
const E0 = 500000;

const n = F / (2 - F);
const n2 = n * n;
const n3 = n2 * n;
const n4 = n3 * n;
const n5 = n4 * n;
const n6 = n5 * n;
const AR = (A / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256);
const alpha = [
  n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5 + (7891 / 37800) * n6,
  (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5 - (1983433 / 1935360) * n6,
  (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5 + (167603 / 181440) * n6,
  (49561 / 161280) * n4 - (179 / 168) * n5 + (6601661 / 7257600) * n6,
  (34729 / 80640) * n5 - (3418889 / 1995840) * n6,
  (212378941 / 319334400) * n6,
];
const e = Math.sqrt(F * (2 - F));

export function toUtm32(lat: number, lon: number): { e: number; n: number } {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180 - LON0;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi1 = Math.atan2(t, Math.cos(lam));
  const eta1 = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let xi = xi1;
  let eta = eta1;
  for (let j = 1; j <= 6; j++) {
    xi += alpha[j - 1] * Math.sin(2 * j * xi1) * Math.cosh(2 * j * eta1);
    eta += alpha[j - 1] * Math.cos(2 * j * xi1) * Math.sinh(2 * j * eta1);
  }
  return { e: E0 + K0 * AR * eta, n: K0 * AR * xi };
}
