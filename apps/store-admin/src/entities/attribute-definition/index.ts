// Attribute-definition entity (TASK-191) — domain types, API hooks, and
// query-key getters. Re-exports the Orval-generated attribute-definition client
// from the shared layer so features depend on `@/entities/attribute-definition`
// rather than reaching into `@/shared/api` directly.

export {
  useAttributeDefinitionControllerFindByCategory,
  useAttributeDefinitionControllerFindEffective,
  useAttributeDefinitionControllerCreate,
  useAttributeDefinitionControllerUpdate,
  useAttributeDefinitionControllerDelete,
  useAttributeDefinitionControllerReorder,
  getAttributeDefinitionControllerFindByCategoryQueryKey,
  // Wave 198 — «зараз N з 6» counts the EFFECTIVE (own + inherited) facets.
  getAttributeDefinitionControllerFindEffectiveQueryKey,
  // TASK-707 — categories of a subtree over the storefront facet ceiling.
  useAttributeDefinitionControllerFacetCeiling,
  getAttributeDefinitionControllerFacetCeilingQueryKey,
} from "@/shared/api";

// TASK-2537: one definition past the cache, for a save refused as stale.
export { fetchFreshAttributeDefinition } from "./lib/fetch-fresh-attribute-definition";

export {
  AttributeDefinitionEntityType,
  CreateAttributeDefinitionDtoType,
} from "@/shared/api";

export type {
  AttributeDefinitionEntity,
  CreateAttributeDefinitionDto,
  UpdateAttributeDefinitionDto,
  ReorderAttributeDefinitionsDto,
  AttributeDefinitionResponse,
  AttributeDefinitionListResponse,
  FacetCeilingReportEntity,
  FacetCeilingCategoryEntity,
} from "@/shared/api";
