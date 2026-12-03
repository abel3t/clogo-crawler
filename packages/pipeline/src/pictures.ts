// What the machine that makes the pictures needs: the cut-out and vector models (SegFormer, FashionSigLIP, about
// 600 MB, downloaded once), the drawing (Codex on the machine's ChatGPT plan, checked by Claude Code), the size chart
// and the try-on pieces. Loaded only by an agent that takes those steps.
export { runClaude } from './claude.ts';
export { TRYON } from './config.ts';
export { isWhiteGarment, withShadow } from './ml/shadow.ts';
export { cutPieces, cutQuality, defaultLength, placePiece, usedPieces } from './ml/tryon.ts';
export { chartLength, readSizeChart } from './sizes.ts';
export { analyse, type ImagesData, loadModels, type Models, type Photo } from './stages/images.ts';
export { pickSource, type RenderOut, renderProduct } from './stages/render.ts';
export { judgeStyle, type StyleScore } from './stages/style.ts';
