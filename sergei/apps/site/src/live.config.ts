/**
 * EmDash's query helpers (getEmDashCollection, getEmDashEntry) read through Astro's live
 * collection named `_emdash`; the integration does not register it, so the site must.
 */
import { defineLiveCollection } from "astro:content";
import { emdashLoader } from "emdash/runtime";

export const collections = {
  _emdash: defineLiveCollection({ loader: emdashLoader() }),
};
