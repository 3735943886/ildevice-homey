// What a property, its values and its event kinds are called, in each language a catalog is given for.
// The library holds no catalog: the app gives one, in the form of
// https://github.com/3735943886/ildevice-translations (`translations/<language>.json`).
import type { Descriptor, Prop } from '../core/index.ts';

interface Entry {
  readonly name?: string;
  readonly states?: Readonly<Record<string, string>>;
  readonly events?: Readonly<Record<string, string>>;
}
export interface Catalog {
  /** By the slug of the property's title. */
  readonly properties: Readonly<Record<string, Entry>>;
  /** Values by role, for a property whose own entry has none. */
  readonly roles?: Readonly<Record<string, Pick<Entry, 'states'>>>;
}
/** By language (`en`, `ko`). */
export type Catalogs = Readonly<Record<string, Catalog>>;

/** A text by language, as Homey takes it; it shows `en` for a language that is not there. */
export type Texts = { en: string; [language: string]: string };
export const inLanguage = (texts: Texts, language = 'en'): string => texts[language] ?? texts.en;

export const humanize = (name: string): string => {
  const text = name.replaceAll('_', ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The producer's label, else the name; with its sub-unit in front. */
export function propTitle(desc: Descriptor, prop: Prop): string {
  if (prop.label !== null) return prop.label;
  if (prop.group === null) return humanize(prop.name);
  const group = desc.groups.get(prop.group)?.label ?? desc.groupLabels.get(prop.group) ?? humanize(prop.group);
  const rest = prop.name.startsWith(`${prop.group}_`) ? prop.name.slice(prop.group.length + 1) : prop.name;
  return `${group} ${rest.replaceAll('_', ' ')}`;
}

/** Null for a title in another script: the slug would keep only its ASCII part, another property's key. */
const slug = (title: string): string | null =>
  (/[^\p{ASCII}]/u.test(title.replace(/[^\p{L}]/gu, '')) ? null : title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
// The keys come from descriptors: `constructor` is none of ours.
const own = <T>(table: Readonly<Record<string, T>> | undefined, key: string | null): T | undefined =>
  (table && key !== null && Object.hasOwn(table, key) ? table[key] : undefined);

function texts(fallback: string, catalogs: Catalogs | undefined, find: (catalog: Catalog) => string | undefined): Texts {
  const found: Texts = { en: fallback };
  for (const [language, catalog] of Object.entries(catalogs ?? {})) {
    const text = find(catalog);
    if (text !== undefined) found[language] = text;
  }
  return found;
}

/** A title as the catalogs have it, else as it is. */
export const titleTexts = (title: string, catalogs?: Catalogs): Texts =>
  texts(title, catalogs, ({ properties }) => own(properties, slug(title))?.name);

export const propTexts = (desc: Descriptor, prop: Prop, catalogs?: Catalogs): Texts => titleTexts(propTitle(desc, prop), catalogs);

/** One of a select's values or an event's kinds. */
export function valueTexts(desc: Descriptor, prop: Prop, value: string, catalogs?: Catalogs): Texts {
  const key = slug(propTitle(desc, prop));
  return texts(humanize(value), catalogs, ({ properties, roles }) => {
    const entry = own(properties, key);
    return prop.type === 'event' ? own(entry?.events, value)
      : own(entry?.states, value) ?? own(own(roles, prop.role)?.states, value);
  });
}
