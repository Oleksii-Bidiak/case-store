import type { QueryClient } from "@tanstack/react-query";
import {
  getAttributeDefinitionControllerFindByCategoryQueryOptions,
  type AttributeDefinitionEntity,
} from "@/shared/api";

/**
 * One of a category's own characteristics as the server holds it NOW — for a
 * save refused as stale (409 `STALE_WRITE`, TASK-2537). There is no
 * single-definition read, so it comes from the category's list, through that
 * query's own key: the section's rows move with it. `staleTime: 0` is
 * mandatory — the global staleTime would otherwise hand back the very version
 * that was refused. Rejects when the definition is gone.
 */
export async function fetchFreshAttributeDefinition(
  queryClient: QueryClient,
  categoryId: string,
  definitionId: string,
): Promise<AttributeDefinitionEntity> {
  const response = await queryClient.fetchQuery({
    ...getAttributeDefinitionControllerFindByCategoryQueryOptions(categoryId),
    staleTime: 0,
  });
  const definition = response.data.find((item) => item.id === definitionId);
  if (!definition) throw new Error("The characteristic no longer exists");
  return definition;
}
