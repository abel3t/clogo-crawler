// The account's D1 rows for one UTC day, every database (the app's too), from Cloudflare's GraphQL analytics.
// Needs an API token with "Account Analytics: Read". The numbers lag a few minutes.
const QUERY = `query ($account: string!, $day: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      d1AnalyticsAdaptiveGroups(limit: 1000, filter: { date: $day }) { sum { rowsRead rowsWritten } }
    }
  }
}`;

type Answer = {
  data?: {
    viewer?: { accounts?: { d1AnalyticsAdaptiveGroups?: { sum: { rowsRead: number; rowsWritten: number } }[] }[] };
  };
  errors?: { message: string }[] | null;
};

export async function fetchD1Usage(accountId: string, token: string, day: string) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { account: accountId, day } }),
  });
  const body = (await res.json()) as Answer;
  if (!res.ok || body.errors?.length) throw new Error(`D1 analytics: ${res.status} ${body.errors?.[0]?.message ?? ''}`);
  const groups = body.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups ?? [];
  return {
    rowsRead: groups.reduce((n, g) => n + g.sum.rowsRead, 0),
    rowsWritten: groups.reduce((n, g) => n + g.sum.rowsWritten, 0),
  };
}
