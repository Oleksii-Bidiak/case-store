"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  fetchFreshCategoryTemplate,
  getAddonServiceControllerGetCategoryTemplateQueryKey,
  getAddonServiceControllerResolveCategoryTemplateQueryKey,
  useAddonServiceControllerAdminFindActive,
  useAddonServiceControllerGetCategoryTemplate,
  useAddonServiceControllerResolveCategoryTemplate,
  useAddonServiceControllerSetCategoryTemplate,
  type AddonServiceEntity,
  type ResolvedCategoryTemplateEntity,
} from "@/entities/addon-service";
import {
  useStaleWriteGuard,
  type StaleWriteGuard,
} from "@/shared/lib/use-stale-write-guard";

export interface CategoryAddonTemplateApi {
  /** Active catalogue services to choose from. */
  services: AddonServiceEntity[];
  /** The ticked ids, in the order they were ticked (the PATCH order). */
  selected: string[];
  toggle: (addonServiceId: string) => void;
  /** The selection differs from what the server holds. */
  isDirty: boolean;
  /** Put the selection back to what the server holds. */
  discard: () => void;
  /**
   * Write the selection (a full replacement set — an empty one hands the
   * category back to inheritance). Resolves on success, REJECTS on failure so
   * the form's one «Зберегти» can stop there and say what did not save. A
   * stale 409 (TASK-2537) has opened this section's panel by then — check
   * `isStaleWriteError` before saying anything else.
   */
  save: () => Promise<void>;
  isSaving: boolean;
  isLoading: boolean;
  isError: boolean;
  /** Where the effective set comes from — drives the inheritance note. */
  source: ResolvedCategoryTemplateEntity["source"] | undefined;
  sourceName: string | null | undefined;
  /**
   * TASK-2537: a colleague changed the template since this draft began — the
   * props for `StaleWritePanel`, shown in the picker's own section.
   */
  conflict: StaleWriteGuard<string[]>["panel"];
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * forms.md Rule 2a for a set of ticks (TASK-2537): when the saved template
 * moves, every service the operator has NOT toggled follows the server; the
 * ones they did toggle stay theirs. Without it «Залишити мої зміни» would
 * write the whole draft back and silently undo a colleague's tick.
 */
function followSaved(
  draft: readonly string[],
  before: readonly string[],
  after: readonly string[],
): string[] {
  const touched = (id: string) => draft.includes(id) !== before.includes(id);
  const kept = draft.filter((id) => touched(id) || after.includes(id));
  const added = after.filter((id) => !touched(id) && !draft.includes(id));
  return [...kept, ...added];
}

/**
 * The add-on template of one category (TASK-174) as form state (wave 198,
 * КТ5): the picker renders it, the category form's single «Зберегти» saves it.
 *
 * forms.md: the selection is seeded from ASYNC server data, so it has a
 * render-time sync guard — seeded ONCE per category; after that a newer saved
 * template moves the `baseline` and the untouched ticks (Rule 2a,
 * `followSaved`), never the operator's own. The `baseline` is what the server
 * holds as far as this screen knows.
 *
 * TASK-2537: the write carries `templateVersion` as `expectedVersion` — the
 * template's OWN token, independent of the category's `updatedAt`, so the one
 * «Зберегти» that writes both from a single load never refuses itself. The
 * PATCH answers with the next version, which goes straight into the cache.
 */
export function useCategoryAddonTemplate(
  categoryId: string,
): CategoryAddonTemplateApi {
  const queryClient = useQueryClient();

  const activeServices = useAddonServiceControllerAdminFindActive();
  const ownTemplate = useAddonServiceControllerGetCategoryTemplate(categoryId);
  const resolved = useAddonServiceControllerResolveCategoryTemplate(categoryId);
  const mutation = useAddonServiceControllerSetCategoryTemplate();
  const { mutateAsync } = mutation;

  const persistedIds = ownTemplate.data?.data.addonServiceIds;
  const version = ownTemplate.data?.data.templateVersion ?? "";

  const [selected, setSelected] = useState<string[]>([]);
  const [baseline, setBaseline] = useState<string[]>([]);
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const [syncedIds, setSyncedIds] = useState<string[] | undefined>(undefined);

  if (persistedIds && seededFor !== categoryId) {
    setSeededFor(categoryId);
    setSyncedIds(persistedIds);
    setSelected(persistedIds);
    setBaseline(persistedIds);
  } else if (
    persistedIds &&
    seededFor === categoryId &&
    persistedIds !== syncedIds
  ) {
    setSyncedIds(persistedIds);
    setSelected(followSaved(selected, baseline, persistedIds));
    setBaseline(persistedIds);
  }

  const isDirty = seededFor === categoryId && !sameSet(selected, baseline);

  const stale = useStaleWriteGuard<string[]>({
    isDirty,
    current: version,
    fetchFresh: async () => {
      const fresh = await fetchFreshCategoryTemplate(queryClient, categoryId);
      return { version: fresh.templateVersion, values: fresh.addonServiceIds };
    },
    resetTo: (fresh) => {
      const ids = fresh.values ?? [];
      setSelected(ids);
      setBaseline(ids);
    },
  });
  const { token, onSaveError } = stale;

  const toggle = useCallback((addonServiceId: string) => {
    setSelected((prev) =>
      prev.includes(addonServiceId)
        ? prev.filter((id) => id !== addonServiceId)
        : [...prev, addonServiceId],
    );
  }, []);

  const discard = useCallback(() => setSelected(baseline), [baseline]);

  const save = useCallback(async () => {
    const ids = selected;
    let response;
    try {
      response = await mutateAsync({
        categoryId,
        data: { addonServiceIds: ids, expectedVersion: token },
      });
    } catch (error) {
      // Stale: the panel in the picker; the page's chain still stops.
      onSaveError(error);
      throw error;
    }
    setBaseline(ids);
    // The echoed version, into the cache the token is read from — the next
    // edit must not start from the version this save just replaced.
    queryClient.setQueryData(
      getAddonServiceControllerGetCategoryTemplateQueryKey(categoryId),
      response,
    );
    void queryClient.invalidateQueries({
      queryKey:
        getAddonServiceControllerResolveCategoryTemplateQueryKey(categoryId),
    });
  }, [categoryId, mutateAsync, onSaveError, queryClient, selected, token]);

  return {
    services: activeServices.data?.data ?? [],
    selected,
    toggle,
    isDirty,
    discard,
    save,
    isSaving: mutation.isPending,
    isLoading: activeServices.isLoading || ownTemplate.isLoading,
    isError: activeServices.isError || ownTemplate.isError,
    source: resolved.data?.data.source,
    sourceName: resolved.data?.data.sourceCategoryName,
    conflict: stale.panel,
  };
}
