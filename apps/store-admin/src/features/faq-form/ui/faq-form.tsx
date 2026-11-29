"use client";

import { useEffect, useRef, type FormEvent } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  FieldError,
  FormAlert,
  Input,
  Label,
  ReadOnlyBool,
  ReadOnlyField,
  ReadOnlyFields,
  ReadOnlyNotice,
  StaleWritePanel,
  Switch,
  Textarea,
} from "@/shared/ui";
import { cn } from "@/shared/lib/utils";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import { dict } from "@/shared/config";
import {
  FAQ_ANSWER_MAX,
  FAQ_QUESTION_MAX,
  faqSchema,
  type FaqFormInput,
  type FaqFormValues,
} from "../model/faq-schema";
import type { FaqFormSetError } from "../model/save-error";

const f = dict.faqForm;

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface FaqFormLock {
  /** The item's `updatedAt` as loaded. */
  current: string;
  /** The item past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<FaqFormInput>>>;
}

/** What the dialog's save needs from the lock (TASK-2537). */
export interface FaqSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new FAQ item has no saved version"));

interface FaqFormProps {
  /**
   * Entity id (edit mode). The dialog keys the form by it; within one item
   * the form follows `defaultValues` (forms.md Rule 2a, `values` +
   * `keepDirtyValues`): untouched fields refresh, edited ones stay.
   */
  id?: string;
  defaultValues?: Partial<FaqFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save in between is a 409 and the
   * panel above the buttons.
   */
  lock?: FaqFormLock;
  /**
   * The dialog's save. `setError` is how a server refusal lands under its
   * field (TASK-1984, Rule 6b) — hand it to `placeFaqSaveError`.
   */
  onSubmit: (
    values: FaqFormValues,
    setError: FaqFormSetError,
    save: FaqSaveLock,
  ) => void;
  /** The form holds unsaved edits — the dialog asks before closing then. */
  onDirtyChange?: (dirty: boolean) => void;
  isPending: boolean;
  submitLabel?: string;
  /** «Скасувати» (or «Закрити» when read-only). */
  onCancel?: () => void;
  /**
   * No `faq:write` (TASK-667 template): the values as text, the reason in one
   * line, «Закрити» only. Reads only `defaultValues` and `onCancel`.
   */
  readOnly?: boolean;
}

/** Empty form baseline used for create mode and as the merge base in edit mode. */
const EMPTY_VALUES: FaqFormInput = {
  question: "",
  answer: "",
  isActive: true,
};

const errorId = (field: string) => `faq-${field}-error`;

/**
 * Create/edit FAQ form (FaqProposal ЧП4–ЧП8): question and answer with their
 * hints UNDER the field and a counter against the API's own limits, «Показувати
 * на сайті» as a Switch, and a preview of the item as `/info` renders it.
 *
 * TASK-428 removed the "Порядок сортування" number field: the position is set
 * by dragging a row in the FAQ list, and a new question is appended by the
 * server.
 */
export function FaqForm({ readOnly = false, ...props }: FaqFormProps) {
  if (readOnly) {
    const values = { ...EMPTY_VALUES, ...props.defaultValues };
    return (
      <div className="flex flex-col gap-4">
        <ReadOnlyNotice>{dict.readOnlyView.notices.faq}</ReadOnlyNotice>
        <ReadOnlyFields>
          <ReadOnlyField label={f.question}>{values.question}</ReadOnlyField>
          <ReadOnlyField label={f.answer} multiline>
            {values.answer}
          </ReadOnlyField>
          <ReadOnlyField label={f.isActive}>
            <ReadOnlyBool
              value={values.isActive ?? true}
              on={dict.faq.statusActive}
              off={dict.faq.statusInactive}
            />
          </ReadOnlyField>
        </ReadOnlyFields>
        <FaqPreview question={values.question} answer={values.answer} />
        {props.onCancel ? (
          <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={props.onCancel}
              className="max-md:h-11"
            >
              {dict.common.close}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return <EditableFaqForm {...props} />;
}

function EditableFaqForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  onDirtyChange,
  isPending,
  submitLabel = f.submit,
  onCancel,
}: Omit<FaqFormProps, "readOnly">) {
  const seed: FaqFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, submitCount, dirtyFields },
  } = useForm<FaqFormInput, unknown, FaqFormValues>({
    resolver: zodResolver(faqSchema),
    // forms.md Rule 2a in edit mode: follow the item, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  // A DIFFERENT item starts from its own values — `keepDirtyValues` must not
  // carry the previous one's draft over.
  const seededId = useRef(id);
  useEffect(() => {
    if (seededId.current === id) return;
    seededId.current = id;
    reset(seed, { keepDirtyValues: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const isDirty = Object.values(dirtyFields).some(Boolean);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // TASK-2537: the token is the version the operator started editing.
  const stale = useStaleWriteGuard<Partial<FaqFormInput>>({
    isDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (event.target !== event.currentTarget) return;
    void handleSubmit((values) =>
      onSubmit(values, setError, {
        expectedUpdatedAt: stale.token,
        onSaveError: stale.onSaveError,
      }),
    )(event);
  };

  const question = useWatch({ control, name: "question" }) ?? "";
  const answer = useWatch({ control, name: "answer" }) ?? "";
  const hasErrors = Boolean(errors.question || errors.answer);

  const fieldA11y = (field: "question" | "answer", hintId: string) => ({
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": [errors[field] ? errorId(field) : undefined, hintId]
      .filter(Boolean)
      .join(" "),
  });

  return (
    <form onSubmit={onFormSubmit} className="flex flex-col gap-4" noValidate>
      {submitCount > 0 && hasErrors ? (
        <FormAlert>{f.formAlert}</FormAlert>
      ) : null}

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <Label htmlFor="faq-question" required>
              {f.question}
            </Label>
            <Counter
              label={f.question}
              count={question.length}
              max={FAQ_QUESTION_MAX}
            />
          </div>
          <Input
            id="faq-question"
            aria-required="true"
            placeholder={f.questionPlaceholder}
            maxLength={FAQ_QUESTION_MAX}
            {...fieldA11y("question", "faq-question-hint")}
            {...register("question")}
          />
          <FieldError id={errorId("question")}>
            {errors.question?.message}
          </FieldError>
          <p id="faq-question-hint" className="text-xs text-muted-foreground">
            {f.questionHint}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <Label htmlFor="faq-answer" required>
              {f.answer}
            </Label>
            <Counter
              label={f.answer}
              count={answer.length}
              max={FAQ_ANSWER_MAX}
            />
          </div>
          <Textarea
            id="faq-answer"
            rows={4}
            aria-required="true"
            placeholder={f.answerPlaceholder}
            maxLength={FAQ_ANSWER_MAX}
            {...fieldA11y("answer", "faq-answer-hint")}
            {...register("answer")}
          />
          <FieldError id={errorId("answer")}>
            {errors.answer?.message}
          </FieldError>
          <p id="faq-answer-hint" className="text-xs text-muted-foreground">
            {f.answerHint}
          </p>
        </div>

        <div className="flex items-start gap-3">
          <Controller
            control={control}
            name="isActive"
            render={({ field }) => (
              <Switch
                id="faq-active"
                checked={field.value ?? true}
                onCheckedChange={field.onChange}
                onBlur={field.onBlur}
                aria-describedby="faq-active-hint"
                className="mt-0.5"
              />
            )}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="faq-active">{f.isActive}</Label>
            <p id="faq-active-hint" className="text-xs text-muted-foreground">
              {f.isActiveHint}
            </p>
          </div>
        </div>
      </div>

      <FaqPreview question={question} answer={answer} />

      {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

      <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            className="max-md:h-11"
          >
            {dict.common.cancel}
          </Button>
        ) : null}
        <Button
          type="submit"
          disabled={isPending || stale.conflict}
          className="max-md:h-11"
        >
          {isPending ? dict.common.saving : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** ЧП4 — how the item reads on /info, once there is something to read. */
function FaqPreview({
  question,
  answer,
}: {
  question: string;
  answer: string;
}) {
  if (!question.trim() || !answer.trim()) return null;
  return (
    <section
      aria-label={f.preview}
      className="flex flex-col gap-1.5 rounded-md border border-dashed px-3.5 py-3"
    >
      <span className="text-xs text-muted-foreground">{f.preview}</span>
      <p className="flex justify-between gap-2 text-sm font-semibold text-foreground">
        <span className="min-w-0 break-words">{question}</span>
        <span aria-hidden="true">−</span>
      </p>
      <p className="text-sm break-words whitespace-pre-line text-muted-foreground">
        {answer}
      </p>
    </section>
  );
}

/** «24 / 500» next to a label; read in full by a screen reader. */
function Counter({
  label,
  count,
  max,
}: {
  label: string;
  count: number;
  max: number;
}) {
  return (
    <span
      className={cn(
        "text-xs tabular-nums",
        count > max ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span aria-hidden="true">{f.counter(count, max)}</span>
      <span className="sr-only">{f.counterAria(label, count, max)}</span>
    </span>
  );
}
