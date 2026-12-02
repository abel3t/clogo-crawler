// reference/keywords.txt, bundled into the Worker as text (wrangler's default rule for .txt). Imported on demand
// (cron, /admin/keywords/sync) so the tests, which run in Node, never load it.
import text from '../../../../reference/keywords.txt';

export default text;
