// reference/trends.txt, the app's taste and the season's trends, bundled into the Worker as text (wrangler's default
// rule for .txt) and sent with each images task for the style check: editing it takes a hub deploy, not an app
// release. Imported on demand (leasing) so the tests, which run in Node, never load it.
import text from '../../../../reference/trends.txt';

export default text;
