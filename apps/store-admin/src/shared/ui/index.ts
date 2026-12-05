// Shared UI — shadcn/ui base components
// Re-export all UI components here as they are created

export { Button, buttonVariants } from "./button";
export { Checkbox } from "./checkbox";
// TASK-484: the project's only `navigator.clipboard` caller — one place that
// knows the API can refuse, so no call site has to remember.
export { CopyButton, type CopyButtonProps } from "./copy-button";
// «#7C1E9A42» for a record without a number of its own (a return).
export { ShortId, type ShortIdProps } from "./short-id";
export { Switch } from "./switch";
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "./dialog";
// TASK-812: the confirm-before-commit modal that replaces `window.confirm`.
export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  useConfirmDialog,
  type ConfirmDialogApi,
  type ConfirmOptions,
} from "./alert-dialog";
export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu";
export { Input } from "./input";
export { Label } from "./label";
export { Badge, badgeVariants } from "./badge";
export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./select";
export { Separator } from "./separator";
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./sheet";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  TableSelectCell,
  TableSelectHead,
} from "./table";
export { TableToolbar, type TableToolbarProps } from "./table-toolbar";
// One search, one filter idiom, one page size across every admin table (TASK-423).
export {
  DEFAULT_PAGE_SIZE,
  FILTER_ALL_VALUE,
  PAGE_SIZE_OPTIONS,
  PAGE_SIZE_PARAM,
  PageSizeSelect,
  SEARCH_DEBOUNCE_MS,
  SELECT_PANEL_CLASS,
  TableFilters,
  TablePagination,
  TableSearch,
  pageSizeFrom,
  type PageSizeSelectProps,
  type TableFilterDef,
  type TableFilterOption,
  type TableFiltersProps,
  type TablePaginationProps,
  type TableSearchProps,
} from "./data-table";
export { Combobox, type ComboboxOption, type ComboboxProps } from "./combobox";
export {
  TreeCombobox,
  treeComboboxItems,
  type TreeComboboxItem,
  type TreeComboboxNode,
  type TreeComboboxProps,
} from "./tree-combobox";
export {
  BulkActionsBar,
  type BulkAction,
  type BulkActionsBarProps,
} from "./bulk-actions-bar";
export { Tabs, TabsList, TabsTrigger, TabsContent } from "./tabs";
export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
  LabelTooltip,
} from "./tooltip";
// TASK-1978: a chip/status explanation reachable by hover, focus AND tap.
export { InfoHint, type InfoHintProps } from "./info-hint";
export { FormActionsBar } from "./form-actions-bar";
export {
  ReorderUndoButton,
  type ReorderUndoButtonProps,
} from "./reorder-undo-button";
export { SortableColumnHeader } from "./sortable-column-header";
export {
  SingleImageUpload,
  type SingleImageUploadLabels,
  type SingleImageUploadProps,
} from "./single-image-upload";
export { Skeleton } from "./skeleton";
export { AdminFormSkeleton } from "./admin-form-skeleton";
export { Textarea } from "./textarea";
export { Toaster } from "./sonner";
export {
  RichTextEditor,
  type RichTextEditorProps,
  type RichTextImage,
} from "./rich-text-editor";
export {
  SeoSnippetPreview,
  type SeoSnippetPreviewProps,
} from "./seo-snippet-preview";
export {
  BannerPlacementPreview,
  type BannerPlacementPreviewProps,
  type BannerPreviewPlacement,
} from "./banner-placement-preview";
export {
  RichTextPreview,
  type RichTextPreviewProps,
} from "./rich-text-preview";
export {
  ANNOUNCE_SETTLE_MS,
  LiveAnnouncer,
  useAnnouncer,
  type AnnounceOptions,
  type AnnouncerApi,
  type LiveAnnouncerProps,
} from "./live-announcer";
export {
  DEFAULT_INDENTATION_WIDTH,
  DISABLED_DND_ANNOUNCEMENTS,
  DropHintPill,
  POINTER_ACTIVATION_CONSTRAINT,
  SortableTree,
  resolveModifiers,
  sanitizeSortableAttributes,
  type SortableTreeAnnouncements,
  type SortableTreeHandleProps,
  type SortableTreeProps,
  type SortableTreeRowRenderProps,
} from "./sortable-tree";

// ── Wave 198: canon primitives ───────────────────────────────────────────────
export { Popover, PopoverContent, PopoverTrigger } from "./popover";
export { FieldError } from "./field-error";
export { FormAlert } from "./form-alert";
export { Callout, calloutVariants, type CalloutProps } from "./callout";
// TASK-1972: a colleague's saved version next to the operator's draft.
export {
  StaleDraftPanel,
  type StaleDraftPanelLabels,
  type StaleDraftPanelProps,
  type StaleDraftRow,
} from "./stale-draft-panel";
// TASK-2537: a save refused as stale — reload or keep the draft.
export {
  StaleWritePanel,
  type StaleWritePanelProps,
} from "./stale-write-panel";
export { ErrorState, type ErrorStateProps } from "./error-state";
export { PasswordInput } from "./password-input";
export {
  PasswordRequirements,
  type PasswordRequirementsProps,
} from "./password-requirements";
export {
  Stepper,
  type StepState,
  type StepperProps,
  type StepperStep,
} from "./stepper";
export { RadioCard, RadioCardGroup, type RadioCardProps } from "./radio-card";
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentedOption,
} from "./segmented-control";
export { NumberStepper, type NumberStepperProps } from "./number-stepper";
export {
  SwatchPicker,
  type SwatchOption,
  type SwatchPickerProps,
} from "./swatch-picker";
// TASK-1956: a category icon from the sprite in `public/icons/categories.svg`.
export {
  CategoryIcon,
  CATEGORY_ICON_SPRITE,
  categoryIconSymbol,
  type CategoryIconProps,
} from "./category-icon";
export {
  StatusDot,
  type StatusDotProps,
  type StatusDotTone,
} from "./status-dot";
export {
  FormSectionNav,
  type FormSection,
  type FormSectionNavProps,
} from "./form-section-nav";
export {
  CollapsibleSection,
  type CollapsibleSectionProps,
} from "./collapsible-section";

// ── Wave 198: the ONE table registry for every admin list (TASK-1043) ────────
export * from "./data-registry";

// ── Wave 198, block «Контент»: route-level section tabs (BlogProposal БЛ1) ───
export {
  SectionTabs,
  type SectionTab,
  type SectionTabsProps,
} from "./section-tabs";

// ── Plan 186 (TASK-667): an [id]/edit page without `:write` — values as text ─
export {
  ReadOnlyBool,
  ReadOnlyEmpty,
  ReadOnlyField,
  ReadOnlyFields,
  ReadOnlyImage,
  ReadOnlyLayout,
  ReadOnlyLink,
  ReadOnlyNotice,
  ReadOnlyRelation,
  ReadOnlyRichText,
  ReadOnlySection,
  ReadOnlySwatch,
  ReadOnlyTags,
  isReadOnlyEmpty,
  type ReadOnlyFieldProps,
  type ReadOnlyImageProps,
  type ReadOnlyLayoutProps,
  type ReadOnlyLinkProps,
  type ReadOnlyNoticeProps,
  type ReadOnlySectionProps,
} from "./read-only-view";
