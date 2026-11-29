"use client";

import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  useDeviceControllerFindBrands,
  useDeviceControllerFindModels,
  useProductControllerUpdateDeviceCompat,
  useProductControllerUpdateGroupDeviceCompat,
} from "@/entities/device";
import {
  fetchFreshProduct,
  getProductControllerFindByIdQueryKey,
  type ProductEntity,
} from "@/entities/product";
import { DeviceSeriesPicker } from "@/features/device-series-picker";
import type { SectionSaveController } from "@/shared/lib/section-save";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";
import { Button, InfoHint, StaleWritePanel } from "@/shared/ui";
import { dict } from "@/shared/config";

const c = dict.productCompat;

interface ProductDeviceCompatManagerProps {
  /**
   * The product whose compat set this is. Omitted in STAGED mode (TASK-442), on
   * `/products/new`: the selection is held by the parent until the product
   * exists, and no save button is offered.
   */
  productId?: string;
  /** The product's group id (null when standalone) — gates the bulk action. */
  groupId?: string | null;
  /** Device model ids the product is currently compatible with. */
  initialModelIds?: string[];
  /**
   * TASK-2537 — the product's `deviceCompatVersion` as loaded: this section's
   * own lock token for its save (`expectedVersion`). The product's fields and
   * specs carry tokens of their own.
   */
  version?: string;
  /**
   * TASK-2537 — the product's `groupDeviceCompatVersion`: the token of
   * «Застосувати до всіх позицій групи». Null without a group.
   */
  groupVersion?: string | null;
  /** STAGED mode: the full next selection, after every tick/untick. */
  onStage?: (deviceModelIds: string[]) => void;
  /**
   * Wave 198 (TASK-1050): the page's one «Зберегти» drives this section — no
   * save button here, `save()` / `discard()` on this handle instead.
   */
  controllerRef?: Ref<SectionSaveController>;
  /** Fired whenever the selection starts or stops differing from the saved set. */
  onDirtyChange?: (dirty: boolean) => void;
}

const NO_MODEL_IDS: string[] = [];

/**
 * The model list is asked for with the endpoint's ceiling (`@Max(200)`): its
 * DEFAULT page is 50, which hid ~150 of the 198 seeded models from this picker
 * (TASK-1134). Past 200 models the picker needs a server-side search — that is
 * the API half of TASK-1134.
 */
const MODEL_LIMIT = 200;

function sameSet(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every((id) => a.has(id));
}

const compatIdsOf = (product: ProductEntity): string[] =>
  (product.compatibleDeviceModels ?? []).map((model) => model.id);

/**
 * forms.md Rule 2a for this section (TASK-2537): when the saved set moves (a
 * refetch, «Залишити мої зміни»), every model the operator has not ticked or
 * unticked follows the server; their own picks stay. Otherwise «Залишити мої
 * зміни» would write the whole set back and undo a colleague's tick on a
 * model this operator never touched.
 */
function followSaved(
  draft: Set<string>,
  before: readonly string[],
  after: readonly string[],
): Set<string> {
  const was = new Set(before);
  const now = new Set(after);
  const next = new Set(draft);
  let changed = false;
  for (const id of new Set([...before, ...after])) {
    if (draft.has(id) !== was.has(id)) continue;
    if (draft.has(id) === now.has(id)) continue;
    changed = true;
    if (now.has(id)) next.add(id);
    else next.delete(id);
  }
  return changed ? next : draft;
}

/** Content key of a set of ids — the parent hands a fresh array every render. */
const idsKey = (ids: readonly string[]) => [...ids].sort().join(",");

/**
 * ProductDeviceCompatManager — the admin «Сумісні пристрої» control (TASK-190).
 * Bound to the product's compat set via the dedicated
 * `PUT /products/:id/device-compat` endpoint (compat is not part of the product
 * create/update DTO). When the product belongs to a group, «Застосувати до всіх
 * позицій групи» copies the same set to every sibling position
 * (`PUT /products/group/:groupId/device-compat`) — immediately, as before: it
 * writes OTHER products, so it is not part of this form's save.
 *
 * TASK-1955 (DeviceCompat artboard 1): the models are picked BY SERIES — brand
 * tabs, a tri-state checkbox per series, the «Обрано N моделей» summary and the
 * partial-series reminder — through the shared {@link DeviceSeriesPicker}. The
 * section stays one block of the product form (stacked, not the mockup's two
 * columns: the form already has its own aside), under the page's one «Зберегти».
 *
 * `selected` seeds from `initialModelIds` at mount — the parent only renders
 * this component after the product has loaded (docs/conventions/forms.md) —
 * and then follows the saved set in the models the operator left alone
 * (`followSaved`, TASK-2537).
 *
 * STAGED MODE (TASK-442). Without a `productId` the save and the group action
 * drop away and every tick is reported to the parent instead.
 */
export function ProductDeviceCompatManager({
  productId,
  groupId = null,
  initialModelIds = NO_MODEL_IDS,
  version,
  groupVersion = null,
  onStage,
  controllerRef,
  onDirtyChange,
}: ProductDeviceCompatManagerProps) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialModelIds),
  );

  // Rule 2a (see `followSaved`), render-time — forms.md Rule 1a. Edit mode
  // only: the staged picker has no saved set to follow.
  const initialKey = idsKey(initialModelIds);
  const [synced, setSynced] = useState({
    key: initialKey,
    ids: initialModelIds,
  });
  if (synced.key !== initialKey) {
    setSynced({ key: initialKey, ids: initialModelIds });
    if (productId) {
      setSelected((draft) => followSaved(draft, synced.ids, initialModelIds));
    }
  }

  const { data: brandsData } = useDeviceControllerFindBrands();
  const { data: modelsData, isLoading } = useDeviceControllerFindModels({
    limit: MODEL_LIMIT,
  });
  const brands = useMemo(() => brandsData?.data ?? [], [brandsData]);
  const models = useMemo(() => modelsData?.data ?? [], [modelsData]);

  const update = useProductControllerUpdateDeviceCompat();
  const updateGroup = useProductControllerUpdateGroupDeviceCompat();

  const change = (next: Set<string>) => {
    setSelected(next);
    // STAGED mode: the parent is the only place this selection survives until
    // the product exists, so it learns about every tick as it happens.
    onStage?.([...next]);
  };

  const deviceModelIds = [...selected];

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: getProductControllerFindByIdQueryKey(productId ?? ""),
    });

  const isDirty = Boolean(productId) && !sameSet(selected, initialModelIds);
  const lastDirtyRef = useRef(false);
  useEffect(() => {
    if (lastDirtyRef.current === isDirty) return;
    lastDirtyRef.current = isDirty;
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // TASK-2537: two tokens, one draft. The section's own save is judged by this
  // position's set; «Застосувати до всіх позицій групи» by the WHOLE group's.
  // A refusal of either shows its panel HERE, over the picks it is about —
  // not in the page's bar, which speaks for the product's fields.
  const fetchFresh = async (pick: (fresh: ProductEntity) => string) => {
    if (!productId) throw new Error("A staged picker has no saved set");
    const fresh = await fetchFreshProduct(queryClient, productId);
    return { version: pick(fresh), values: compatIdsOf(fresh) };
  };
  const resetTo = (fresh: { values?: string[] }) =>
    setSelected(new Set(fresh.values ?? []));
  const stale = useStaleWriteGuard<string[]>({
    isDirty,
    current: version ?? "",
    fetchFresh: () => fetchFresh((fresh) => fresh.deviceCompatVersion ?? ""),
    resetTo,
  });
  const groupStale = useStaleWriteGuard<string[]>({
    isDirty,
    current: groupVersion ?? "",
    fetchFresh: () =>
      fetchFresh((fresh) => fresh.groupDeviceCompatVersion ?? ""),
    resetTo,
  });
  const panel = stale.panel ?? groupStale.panel;
  const { token, onSaveError, rebaseAfterSave } = stale;
  const rebaseGroup = groupStale.rebaseAfterSave;

  // Read at CALL time by the page's save chain — hence refs, refreshed after
  // every render.
  const saveRef = useRef<() => Promise<void>>(async () => {});
  const discardRef = useRef<() => void>(() => {});
  const mutateAsync = update.mutateAsync;
  useEffect(() => {
    saveRef.current = async () => {
      if (!productId) return;
      let response;
      try {
        response = await mutateAsync({
          id: productId,
          data: { deviceModelIds, expectedVersion: token },
        });
      } catch (error) {
        // Stale: the panel in this section; the page's chain still stops.
        onSaveError(error);
        throw error;
      }
      // Hold the new versions until the refetch marks the section clean. A
      // position's own set is part of its group's version, so both move.
      rebaseAfterSave(response.data.deviceCompatVersion);
      rebaseGroup(response.data.groupDeviceCompatVersion ?? undefined);
      await queryClient.invalidateQueries({
        queryKey: getProductControllerFindByIdQueryKey(productId),
      });
    };
    discardRef.current = () => setSelected(new Set(initialModelIds));
  });
  useImperativeHandle(
    controllerRef,
    () => ({
      save: () => saveRef.current(),
      discard: () => discardRef.current(),
    }),
    [],
  );

  const handleSave = () => {
    if (!productId) return;
    update.mutate(
      { id: productId, data: { deviceModelIds, expectedVersion: token } },
      {
        onSuccess: (response) => {
          rebaseAfterSave(response.data.deviceCompatVersion);
          rebaseGroup(response.data.groupDeviceCompatVersion ?? undefined);
          void invalidate();
          toast.success(c.toastSaved);
        },
        onError: (error) => {
          if (onSaveError(error)) return;
          toast.error(c.toastSaveFailed);
        },
      },
    );
  };

  const handleApplyToGroup = () => {
    if (!groupId) return;
    updateGroup.mutate(
      {
        groupId,
        data: { deviceModelIds, expectedVersion: groupStale.token },
      },
      {
        onSuccess: (response) => {
          // This position now holds the applied set too.
          rebaseAfterSave(response.data.deviceCompatVersion);
          rebaseGroup(response.data.groupDeviceCompatVersion);
          void invalidate();
          toast.success(c.toastGroupApplied(response.data.updatedCount));
        },
        onError: (error) => {
          if (groupStale.onSaveError(error)) return;
          toast.error(c.toastGroupFailed);
        },
      },
    );
  };

  const blocked =
    update.isPending ||
    updateGroup.isPending ||
    stale.conflict ||
    groupStale.conflict;
  const ready = !isLoading && models.length > 0;

  return (
    <div className="flex flex-col gap-4">
      {panel ? <StaleWritePanel {...panel} /> : null}
      <DeviceSeriesPicker
        models={models}
        brands={brands}
        isLoading={isLoading}
        value={selected}
        onChange={change}
        idPrefix="compat"
        showCounts
      />

      {!ready ? null : productId ? (
        <div className="flex flex-wrap items-center gap-3">
          {controllerRef ? null : (
            <Button type="button" onClick={handleSave} disabled={blocked}>
              {update.isPending ? dict.common.saving : c.save}
            </Button>
          )}
          {groupId && (
            // TASK-1978: the button's click applies, so what it does is told
            // by a separate tappable «ⓘ», not a `title` on the button.
            <span className="inline-flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                onClick={handleApplyToGroup}
                disabled={blocked}
              >
                {c.applyToGroup}
              </Button>
              <InfoHint hint={c.applyToGroupHint} />
            </span>
          )}
        </div>
      ) : (
        // Nothing to save to yet — «Створити товар» carries this selection.
        <p className="text-sm text-muted-foreground">{c.stagedHint}</p>
      )}
    </div>
  );
}
