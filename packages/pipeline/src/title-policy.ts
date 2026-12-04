// Prohibited (§3): counterfeit signals, adult, uniforms, bulk / wholesale lots → policy_flag.
export const PROHIBITED =
  /(đồng phục|rep 1:1|hàng rep|like auth|super fake|replica|fake 1|(?<![\p{L}\p{N}])sỉ(?!\p{L})|bán buôn|combo \d+|nội y|đồ lót|áo lót|áo ngực|quần lót|quần chip|(?<![\p{L}\p{N}])(?:sports?|nu)?bra(?![\p{L}\p{N}])|sexy|gợi cảm 18)/iu;

export function prohibitedTitle(title: string): boolean {
  return PROHIBITED.test(title.normalize('NFC'));
}
