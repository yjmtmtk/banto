import type { Language } from "./messages.ts";

/**
 * How the pages people see look. Set by whoever runs Obanto, in code.
 * It never comes from the blueprint, so an AI cannot restyle the page a person trusts.
 */
export interface Pages {
  /** Shown at the top of every page. src is an https: or data: URL. */
  logo?: { src: string; alt: string };
  /** Added after the standard styles. The variables to start from are listed in docs/pages.md. */
  css?: string;
  /** Other languages, or other words for English and Japanese: { fr: { approve: "Approuver" } } */
  languages?: Readonly<Record<string, Language>>;
  /** Replaces the confirmation page at /ask/<id>. Load /confirm.js in it to show the request and answer. */
  ask?: (request: Request, id: string) => Response | Promise<Response>;
  /** Other sites that may show and answer confirmations, such as "https://app.example.com". */
  origins?: readonly string[];
}

/** Edit this to change the pages for your installation. */
export const PAGES: Pages = {};
