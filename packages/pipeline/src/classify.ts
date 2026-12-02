// Gender and garment slot from a title, by the keywords in reference/taxonomy.yaml: the first vote, before the
// vision-language classifier (§5 stage 5). A matching top and bottom sold together is slot `set`; several of the same
// garment sold as a pack ("combo 2 quần", "set 3 áo") is no outfit: null.
import { findKeywords, isBundle, keywordVotes } from './taxonomy.ts';
import type { Category, Gender } from './types.ts';

export type TitleClass = { gender: Gender; category: Category };

// "bộ" as a word, not "bộ sưu tập" (collection), "toàn bộ", "đồng bộ", "bộ phận".
const BO = /(?<!toàn |đồng |một )(?<![\p{L}\p{N}])bộ(?![\p{L}\p{N}])(?!\s*(?:sưu tập|phận|lọc|sạc))/iu;
// A top and a bottom joined in the name: "áo … + quần …", "áo … kèm chân váy", "áo và quần".
const TOP_AND_BOTTOM =
  /(?<![\p{L}])áo(?![\p{L}]).{0,80}?(?:\+|&|(?<![\p{L}])(?:kèm|và|với)(?![\p{L}])).{0,20}?(?<![\p{L}])(?:quần|chân váy)(?![\p{L}])/iu;
// Several of one garment: "combo 2 quần", "set 3 áo", "5 cái", "2 chiếc" (but "set 2 món" / "2 mảnh" is an outfit).
const PACK =
  /(?<![\p{L}])(?:combo|set|sét|bộ|lốc|lố)\s*\d+(?!\s*(?:món|mảnh|chi tiết))|(?<![\p{L}\p{N}])\d+\s*(?:cái|chiếc)(?![\p{L}])|(?<![\p{L}])(?:combo|lốc|lố)\s*(?:\d+\s*)?(?:áo|quần)(?![\p{L}])/iu;

export const isPack = (title: string) => PACK.test(title);
export const isSet = (title: string) =>
  !isPack(title) && (isBundle(title) || BO.test(title) || TOP_AND_BOTTOM.test(title));

// Places named "nam" (south) are not men: "hàng Việt Nam", "miền Nam".
const PLACES = /việt nam|miền nam|nam bộ|nam định|hà nam|quảng nam|nam phi|nam mỹ|đông nam á|nam á|nam hàn/giu;

// The gender the title says, or null when it says none. "nam nữ", "unisex", "cặp đôi" or both words: unisex. A dress or
// a skirt is women's unless the title says men's (an áo dài, filed with dresses, is often men's: "áo dài cách tân nam").
export function titleGender(title: string): Gender | null {
  const t = title.normalize('NFC').toLowerCase().replace(PLACES, ' ');
  const genders = new Set(keywordVotes('gender', t).map((v) => v.key));
  const women = genders.has('women') || /váy|đầm/.test(t);
  const men = genders.has('men');
  return genders.has('unisex') || (women && men) ? 'unisex' : women ? 'women' : men ? 'men' : null;
}

// "Áo dài tay" is a long-sleeved top ("áo thun dài tay"), not an áo dài, unless the name shows a real one: "cách tân",
// "truyền thống", "2 tà", "tứ thân", or the sleeve itself ("áo dài tay phồng", "tay ngắn"). Read as "áo tay dài" for
// the slot, so it is not filed with dresses.
const LONG_SLEEVE = /(?<![\p{L}])áo dài tay(?!\s*(?:phồng|bồng|ngắn|lỡ|cộc|loe|bèo|voan|ren))(?![\p{L}])/giu;
const REAL_AO_DAI = /cách tân|truyền thống|(?:2|hai) tà|tứ thân|ngũ thân|áo dài (?!tay)|tết|du xuân/iu;
export const slotTitle = (title: string) => {
  const t = title.normalize('NFC');
  return REAL_AO_DAI.test(t.replace(LONG_SLEEVE, '')) ? t : t.replace(LONG_SLEEVE, 'áo tay dài');
};

export function classifyTitle(title: string): TitleClass | null {
  if (isPack(title)) return null;
  const slot = isSet(title) ? 'set' : (keywordVotes('slot', slotTitle(title))[0]?.key as Category | undefined);
  if (!slot) return null;
  const said = titleGender(title);
  const gender: Gender = slot === 'dress' ? (said === 'men' ? 'men' : 'women') : (said ?? 'unisex');
  return { gender, category: slot };
}

// A top the title names by its kind ("sơ mi", "polo", "áo thun"): filed under jackets it is still that top, unless the
// title calls it a jacket too ("sơ mi khoác").
const NAMED_TOP = [
  'áo thun',
  'áo phông',
  'thun',
  'polo',
  'sơ mi',
  'somi',
  'croptop',
  'crop top',
  'baby tee',
  'babytee',
  'tank top',
  'ba lỗ',
  'hai dây',
  'sát nách',
  'áo kiểu',
  'blouse',
  'peplum',
  'henley',
  'áo body',
  'tee',
];
// Jackets are sometimes named like tops ("Áo chống nắng", "Áo flannel sơ mi khoác") but filed under their own branch:
// "Áo khoác & Áo choàng", "Áo khoác", "Coats & Jackets". Sweaters and hoodies ("Áo hoodie & Áo len", "Hàng dệt kim")
// stay tops, as the requirements file them (30/11 §5 roi_tren; lop_ngoai is khoác, blazer, cardigan).
const OUTER_CATEGORY = /áo khoác|áo choàng|cardigan|coats?(?![\p{L}])|jackets?/iu;
const JACKET_WORD = /(?<![\p{L}])(?:khoác|khoắc|jacket)(?![\p{L}])/iu;

// The marketplace's own category (the page's breadcrumb, level 2 then the leaf) overrides the title for sets and
// one-pieces: sellers file "Bộ áo … + quần" under "Women's Suits & Sets" even when the name reads like a top. The leaf is
// often wrong ("Bộ áo tim + quần" filed under "… › Quần yếm"), so level 2 decides first.
export function classifyProduct(title: string, categories: string[] = []): TitleClass | null {
  const cls = classifyTitle(title);
  if (!cls) return null;
  const [, level2 = '', leaf = ''] = categories.map((c) => c.toLowerCase());
  // A title that says jacket ("Áo Khoắc Nỉ", misspelt) is one wherever it is filed.
  if (
    cls.category === 'top' &&
    (JACKET_WORD.test(title) ||
      ((OUTER_CATEGORY.test(level2) || OUTER_CATEGORY.test(leaf)) && !findKeywords(title, NAMED_TOP).length))
  )
    return { ...cls, category: 'outerwear' };
  const crumb = /suits? & sets|(?<![\p{L}])bộ (?:đồ|vest)|(?<![\p{L}])sets?(?![\p{L}])/iu.test(level2)
    ? 'set'
    : /chân váy/.test(leaf)
      ? null
      : /(?<![\p{L}])(?:váy|đầm|dress(?:es)?|jumpsuit)/iu.test(level2) || /jumpsuit|playsuit|đầm|váy liền/iu.test(leaf)
        ? 'dress'
        : null;
  if (!crumb || crumb === cls.category) return cls;
  // Only a top, a bottom or a dress is moved (an outerwear or shoe filed oddly stays what its name says).
  if (!['top', 'bottom', 'dress'].includes(cls.category)) return cls;
  return { gender: crumb === 'dress' ? (cls.gender === 'men' ? 'men' : 'women') : cls.gender, category: crumb };
}
