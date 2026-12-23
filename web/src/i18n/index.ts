// Langue de l'interface. Le français est écrit dans le code ; en.ts en donne la traduction.
// Changer de langue recharge la page : les libellés constants suivent sans plomberie React.
import { en } from "./en";

export type Lang = "en" | "fr";
const KEY = "school-agent-lang";

function initial(): Lang {
  const saved = localStorage.getItem(KEY);
  if (saved === "en" || saved === "fr") return saved;
  return navigator.language.toLowerCase().startsWith("fr") ? "fr" : "en";
}

export const lang = initial();
/** Pour les dates et les nombres. */
export const locale = lang === "en" ? "en-US" : "fr-FR";
document.documentElement.lang = locale;

export function setLang(next: Lang) {
  localStorage.setItem(KEY, next);
  if (next !== lang) location.reload();
}

const clean = (s: string) => s.replaceAll("’", "'").replaceAll("\u00a0", " ");
const NUMBER = /\d+/g;
const exact = new Map(Object.entries(en).map(([fr, text]) => [clean(fr), text]));
// « Bois : 8 bûches » vaut aussi pour 12 : l'élève change le quota, le libellé suit.
const masked = new Map([...exact].filter(([fr]) => /\d/.test(fr) && !fr.includes("{")).map(([fr, text]) => [fr.replace(NUMBER, "#"), text]));

/** Ajoute des traductions venues du serveur (le wiki des combos). */
export function addTranslations(more: Record<string, string> = {}) {
  for (const [fr, text] of Object.entries(more)) exact.set(clean(fr), text);
}

function lookup(fr: string): string | undefined {
  const key = clean(fr);
  const found = exact.get(key);
  if (found !== undefined) return found;
  const numbers = key.match(NUMBER);
  let i = 0;
  return numbers ? masked.get(key.replace(NUMBER, "#"))?.replace(NUMBER, (n) => numbers[i++] ?? n) : undefined;
}

/**
 * Traduit un texte français ; {0}, {1}… reçoivent les valeurs. Un texte inconnu (nom choisi par
 * l'élève, message du bot) reste tel quel. « Carte : raison » est traduit morceau par morceau.
 */
export function t(fr: string, ...values: unknown[]): string {
  let text = fr;
  if (lang === "en") {
    const core = fr.trim();
    const found = lookup(core) ?? (core.includes(" : ") ? core.split(" : ").map((part) => lookup(part) ?? part).join(": ") : undefined);
    if (found !== undefined) text = fr.slice(0, fr.indexOf(core)) + found + fr.slice(fr.indexOf(core) + core.length);
  }
  return values.length ? text.replace(/\{(\d)\}/g, (_, i) => String(values[Number(i)] ?? "")) : text;
}
