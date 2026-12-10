import type {CloudResource} from '@/types/resource'
import type {FieldSchema} from '@/types/schema'
import {optionLabelOf} from './displayName'

/**
 * The options of a field that names another resource of the same service.
 *
 * <p>The rows of the list are the resources the account holds now, so a field that
 * names one of them offers them rather than a list baked into the schema. A field
 * that may name only some of them says which state the service published, so the
 * choices are the ones the service allows.
 */
export function optionsFromRows(field: FieldSchema, rows: CloudResource[] | undefined): FieldSchema {
  if (!field.optionsFrom) return field;
  const candidates = (rows ?? [])
    .filter((row) => row.type === field.optionsFrom)
    .filter(
      (row) =>
        !field.optionsState ||
        (Object.prototype.hasOwnProperty.call(row.metadata ?? {}, field.optionsState) &&
          row.metadata[field.optionsState] === true),
    );
  const labels = new Map<string, number>();
  for (const row of candidates) {
    const label = optionLabelOf(row);
    labels.set(label, (labels.get(label) ?? 0) + 1);
  }
  const options = candidates.map((row) => {
    const label = optionLabelOf(row);
    const duplicate = (labels.get(label) ?? 0) > 1;
    return { label: duplicate ? `${label} · ${row.id}` : label, value: row.id };
  });
  return { ...field, options };
}

