// Runs inside a TikTok Shop tab (chrome.scripting.executeScript): what the page shows, raw. The agent turns it into
// a product or a list of search cards with the extractor (packages/pipeline); this only reads. Each function is passed to the
// page on its own, so none may use anything outside itself.

// The page's verdict: a challenge to solve, a region block, a login wall, or null when the page is usable.
// The signals a captcha page shows (TikTok's verify widget and its texts).
export function pageState() {
  const title = document.title || '';
  // biome-ignore lint/performance/useDomNodeTextContent: the text a person sees, as the extractor reads it.
  const text = (document.body?.innerText || '').trim();
  if (/^(Security Check|Security Verification|Verify you are human)\b/i.test(title)) return 'captcha';
  for (const el of document.querySelectorAll('[id*="captcha" i], [class*="captcha" i]')) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width >= 250 && r.height >= 150 && st.visibility !== 'hidden' && st.display !== 'none') return 'captcha';
  }
  if (/not currently available in your country or region/i.test(text)) return 'region_blocked';
  if (
    text.length < 1500 &&
    /captcha|are you a robot|verify you are human|xác minh/i.test(`${title} ${text.slice(0, 500)}`)
  ) {
    return 'captcha';
  }
  return null;
}

// A product or search page's data: TikTok's own page data, the visible text, and (search) the cards in order.
export function pageData() {
  const idOf = (href) => href.match(/\/pdp\/(?:[^/?#]+\/)?(\d{10,})/)?.[1] ?? null;
  const cards = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/pdp/"]')) {
    const id = idOf(a.href);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    let card = a;
    while (card.parentElement) {
      const ids = new Set([...card.parentElement.querySelectorAll('a[href*="/pdp/"]')].map((x) => idOf(x.href)));
      if (ids.size > 1 || card.parentElement === document.body) break;
      card = card.parentElement;
    }
    const labels = [];
    for (const el of card.querySelectorAll('*')) {
      const t = el.children.length === 0 ? (el.textContent || '').trim() : '';
      if (t && t.length <= 24 && !labels.includes(t)) labels.push(t);
      const alt = el.tagName === 'IMG' ? (el.getAttribute('alt') || '').trim() : '';
      if (alt && alt.length <= 40 && !labels.includes(alt)) labels.push(alt);
    }
    const name = card.querySelector('h3');
    const icons = name ? [...name.querySelectorAll('img')].map((i) => i.src).filter(Boolean) : [];
    cards.push({
      id,
      url: a.href.split('?')[0],
      title: name?.getAttribute('title') || null,
      // biome-ignore lint/performance/useDomNodeTextContent: the card as shown (sold count, rating), like the extractor.
      text: (card.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      labels: labels.slice(0, 30),
      icons: [...new Set(icons)].slice(0, 5),
      image: card.querySelector('img')?.src ?? null,
    });
  }
  return {
    finalUrl: location.href,
    router: document.getElementById('__MODERN_ROUTER_DATA__')?.textContent ?? null,
    // biome-ignore lint/performance/useDomNodeTextContent: the visible text the extractor reads reviews from.
    pageText: (document.body?.innerText || '').slice(0, 200000),
    cards,
  };
}

// Search results load as the page scrolls: a few screens down, so the cards are there.
export async function scrollResults() {
  for (let i = 0; i < 4; i++) {
    window.scrollBy(0, 2500);
    await new Promise((r) => setTimeout(r, 1200));
  }
}
