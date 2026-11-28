import { z } from "zod";
import { dict } from "@/shared/config";
import {
  AttributeDefinitionEntityType,
  type CreateAttributeDefinitionDto,
} from "@/entities/attribute-definition";

const t = dict.attributeDefinitions.errors;

/**
 * Same stable-token pattern the backend enforces (`ATTRIBUTE_KEY_PATTERN`):
 * starts with a letter, then letters / digits / hyphens, no spaces.
 */
export const ATTRIBUTE_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]*$/;

/**
 * The characters the storefront's `?specs=` filter reserves (TASK-514) —
 * mirrors `SPEC_VALUE_SEPARATORS` in the API's attribute-definition DTOs.
 */
export const SPEC_VALUE_SEPARATORS = /[,;]/;

const TYPES = [
  AttributeDefinitionEntityType.TEXT,
  AttributeDefinitionEntityType.NUMBER,
  AttributeDefinitionEntityType.BOOLEAN,
  AttributeDefinitionEntityType.SELECT,
] as const;

/**
 * The only types a catalogue facet may have — the same rule the API enforces in
 * `AttributeDefinitionService.validateFacetType` (TASK-488 / owner decision
 * B-10: «Фасет — це SELECT або BOOLEAN»).
 *
 * Free text gives one filter value per product («Захист: Посилені кути Air
 * Cushion, бортик над екраном 1.2 мм»), and a numeric facet reads as a bare
 * numeral in the sidebar. Mirrored here so the operator is stopped by the form
 * instead of by a 400 from the server.
 */
export const FACETABLE_TYPES: readonly AttributeDefinitionEntityType[] = [
  AttributeDefinitionEntityType.SELECT,
  AttributeDefinitionEntityType.BOOLEAN,
];

/** Whether a definition of this type may be ticked as a catalogue filter. */
export function isFacetableType(type: AttributeDefinitionEntityType): boolean {
  return FACETABLE_TYPES.includes(type);
}

/**
 * Form schema for a single structured-spec template. `options` is edited as a
 * newline-separated string and split into an array on submit; it is required
 * (non-empty) when the type is SELECT — mirroring the backend rule.
 */
export const attributeDefinitionSchema = z
  .object({
    key: z
      .string()
      .min(1, t.keyRequired)
      .max(60, t.keyMax)
      .regex(ATTRIBUTE_KEY_PATTERN, t.keyPattern),
    label: z.string().min(1, t.labelRequired).max(120, t.labelMax),
    type: z.enum(TYPES),
    unit: z.string().max(20, t.unitMax),
    options: z.string(),
    isFilterable: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.type === AttributeDefinitionEntityType.SELECT) {
      const parsed = splitOptions(values.options);
      if (parsed.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: t.optionsRequired,
        });
      }
      // Same rule the API enforces (`NoSpecValueSeparators`, TASK-514): the
      // catalogue's `?specs=` format splits on «,» and «;» with no escape, so
      // such an option would become two values no product carries. Stopped
      // here so the operator reads WHICH option, not the generic save toast.
      const offending = parsed.find((option) =>
        SPEC_VALUE_SEPARATORS.test(option),
      );
      if (offending !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options"],
          message: t.optionSeparator(offending),
        });
      }
    }
    if (values.isFilterable && !isFacetableType(values.type)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["isFilterable"],
        message: t.filterableType,
      });
    }
  });

export type AttributeDefinitionFormValues = z.infer<
  typeof attributeDefinitionSchema
>;

/** Split the newline-separated options textarea into a trimmed, non-empty array. */
export function splitOptions(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Build the create/update request body from validated form values. */
export function formValuesToDto(
  values: AttributeDefinitionFormValues,
): CreateAttributeDefinitionDto {
  const isSelect = values.type === AttributeDefinitionEntityType.SELECT;
  return {
    key: values.key.trim(),
    label: values.label.trim(),
    type: values.type,
    unit: values.unit.trim() === "" ? null : values.unit.trim(),
    options: isSelect ? splitOptions(values.options) : undefined,
    isFilterable: values.isFilterable,
  };
}

/** Baseline empty values for the create form. */
/** A saved definition onto the form's values. */
export function definitionToFormValues(definition: {
  key: string;
  label: string;
  type: AttributeDefinitionFormValues["type"];
  unit?: string | null;
  options?: string[] | null;
  isFilterable: boolean;
}): AttributeDefinitionFormValues {
  return {
    key: definition.key,
    label: definition.label,
    type: definition.type,
    unit: definition.unit ?? "",
    options: (definition.options ?? []).join("\n"),
    isFilterable: definition.isFilterable,
  };
}

export const EMPTY_ATTRIBUTE_DEFINITION: AttributeDefinitionFormValues = {
  key: "",
  label: "",
  type: AttributeDefinitionEntityType.TEXT,
  unit: "",
  options: "",
  isFilterable: false,
};
