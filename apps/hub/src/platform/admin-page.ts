// The admin page (GET /admin), bundled into the Worker as text (wrangler's default rule for .html). Imported on demand
// so the tests, which run in Node, never load it. The page itself holds no data: it asks /admin/overview with the
// hub's key the person types in.
import page from './admin-page.html';

export default page;
