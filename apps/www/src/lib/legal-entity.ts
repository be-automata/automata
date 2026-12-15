/**
 * Who the public pages and the Slack Marketplace listing name as the operator.
 * The privacy page, the /slack page and the listing must agree on these
 * (Slack Marketplace guidelines; spec R7.3, decided 2026-12-15 as OD-4).
 * Change them here only together with the listing at api.slack.com.
 *
 * `site` is the company site, not the app host: it does not serve /privacy or
 * /slack, so the pages set no canonical URL from it.
 */
export const LEGAL_ENTITY = {
  name: "Automata",
  site: "https://www.beautomata.com",
  supportEmail: "support@beautomata.com",
} as const;

/** The Slack app's name as installed and listed (manifest default). */
export const SLACK_APP_NAME = "Automata";
