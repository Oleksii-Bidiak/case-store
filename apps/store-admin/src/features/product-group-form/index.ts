export {
  ProductGroupForm,
  formatPriceRange,
  type ProductGroupFormLock,
  type ProductGroupFormSetError,
  type ProductGroupSaveLock,
} from "./ui/product-group-form";
export { GroupPositionsSection } from "./ui/group-positions-section";
export {
  placeProductGroupSaveError,
  productGroupFormValuesToDto,
  type ProductGroupFormInput,
  type ProductGroupFormValues,
} from "./model/product-group-schema";
// TASK-2531: create a group from «Перемістити до групи» — same name rule and
// error map as this form, so it lives here rather than in a sibling feature.
export {
  useQuickCreateProductGroup,
  type QuickCreateProductGroupApi,
  type QuickCreatedProductGroup,
} from "./model/use-quick-create-product-group";
export {
  analyzePositions,
  type PositionProblems,
} from "./model/group-positions";
