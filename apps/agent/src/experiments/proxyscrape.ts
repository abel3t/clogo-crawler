import { parseProxy } from '../network.ts';

export const PROXYSCRAPE_VN =
  'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=text&country=vn';

export function proxyCandidates(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    try {
      const proxy = parseProxy(value);
      if (proxy.username || proxy.password || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(proxy.host)) continue;
      if (proxy.host.split('.').some((part) => Number(part) > 255)) continue;
      // Lists are untrusted input; never let them redirect a trial into the local network.
      const [a = 0, b = 0] = proxy.host.split('.').map(Number);
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      )
        continue;
      found.add(`${proxy.scheme}://${proxy.host}:${proxy.port}`);
    } catch {}
  }
  return [...found].slice(0, 100);
}

export async function freeVietnamProxies() {
  const response = await fetch(PROXYSCRAPE_VN, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`ProxyScrape trả HTTP ${response.status}`);
  const proxies = proxyCandidates(await response.text());
  if (!proxies.length)
    throw new Error('ProxyScrape hiện không trả proxy Việt Nam miễn phí; dừng, không dùng mạng trực tiếp');
  return proxies;
}
