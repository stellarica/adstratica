import {
  getDiscordQueryCompletions,
  type DiscordAutocompleteCatalog,
} from '@adstratica/shared';

export interface DiscordAutocompleteChoice {
  name: string;
  value: string;
}

/**
 * Generates Discord slash command autocomplete choices (max 25, max 100 chars each)
 * directly from the shared queryDsl.ts cursor-aware autocomplete engine.
 */
export function buildSlashQueryAutocompleteChoices(
  focusedInput: string,
  catalog?: DiscordAutocompleteCatalog,
): DiscordAutocompleteChoice[] {
  const result = getDiscordQueryCompletions(focusedInput, focusedInput.length, catalog);
  const prefix = focusedInput.slice(0, result.replaceStart);
  const seen = new Set<string>();
  const choices: DiscordAutocompleteChoice[] = [];

  for (const item of result.items) {
    const combined = `${prefix}${item.insertText}`;
    if (combined.length === 0 || combined.length > 100) continue;
    if (seen.has(combined)) continue;
    seen.add(combined);

    const displayLabel = item.detail ? `${item.label} — ${item.detail}` : item.label;
    const name = displayLabel.length > 100 ? `${displayLabel.slice(0, 97)}...` : displayLabel;
    choices.push({ name, value: combined });
    if (choices.length >= 25) break;
  }

  return choices;
}
