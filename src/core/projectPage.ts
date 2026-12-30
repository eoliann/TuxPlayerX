/** Public page with the downloads for every system and the Telegram group. ProjectPageQr encodes this same address. */
export const PROJECT_PAGE_URL = 'https://eoliann.github.io/TuxPlayerX/';

/** Android TV: a link is hard to use with a remote, so the page is shown as a QR code (see MainActivity.DeviceKind). */
export function isTvDevice(): boolean {
  const device = (window as Window & { TuxDevice?: { isTv: () => boolean } }).TuxDevice;
  return device?.isTv() ?? false;
}
