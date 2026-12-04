/**
 * The content image field after TASK-2477: an image is a file uploaded to this
 * store (or picked from its media library) — there is no link box to type in.
 */
import { render, screen, userEvent, within } from "@/shared/test/render";
import { dict } from "@/shared/config";
import {
  ContentImageField,
  type ContentImageFieldProps,
} from "./content-image-field";

const copy = dict.brandForm.logoUpload;
const IMAGE = "http://localhost:3001/uploads/media/logo.webp";

function setup(props: Partial<ContentImageFieldProps> = {}) {
  const onSelectFile = jest.fn();
  const onRemove = jest.fn();
  render(
    <ContentImageField
      id="test-image"
      label="Зображення логотипа"
      copy={copy}
      value=""
      onSelectFile={onSelectFile}
      onRemove={onRemove}
      isUploading={false}
      uploadError={null}
      {...props}
    />,
  );
  return { onSelectFile, onRemove };
}

const group = () => screen.getByRole("group", { name: "Зображення логотипа" });

describe("ContentImageField", () => {
  it("offers no text box to paste a link into", () => {
    setup({ value: IMAGE });

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("is a group named by its visible label", () => {
    setup();

    expect(group()).toHaveAttribute("aria-labelledby", "test-image-label");
    expect(screen.getByText("Зображення логотипа")).toBeVisible();
  });

  it("hands a picked file to the form's upload", async () => {
    const { onSelectFile } = setup();

    await userEvent.upload(
      screen.getByTestId("single-image-upload-input"),
      new File(["x"], "logo.png", { type: "image/png" }),
    );

    expect(onSelectFile).toHaveBeenCalledTimes(1);
    expect(onSelectFile.mock.calls[0][0].name).toBe("logo.png");
  });

  it("renders the media-library picker in the field", () => {
    setup({ picker: <button type="button">З медіатеки</button> });

    expect(
      within(group()).getByRole("button", { name: "З медіатеки" }),
    ).toBeInTheDocument();
    expect(
      within(group()).getByRole("button", { name: copy.upload }),
    ).toBeInTheDocument();
  });

  it("clears the field through «Прибрати» once confirmed", async () => {
    const { onRemove } = setup({ value: IMAGE });

    await userEvent.click(screen.getByRole("button", { name: copy.remove }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: copy.remove }),
    );

    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("is read-only, with the permission hint, without any media key", () => {
    // The real `MediaPicker` renders null for such an operator.
    setup({
      value: IMAGE,
      canUpload: false,
      canPick: false,
      picker: null,
    });

    expect(
      within(group()).getByRole("img", { name: copy.alt }),
    ).toHaveAttribute("src", IMAGE);
    expect(within(group()).queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("single-image-upload-input"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(dict.mediaPicker.fieldNoAccess),
    ).toBeInTheDocument();
  });

  it("shows the empty state read-only when there is no image yet", () => {
    setup({ canUpload: false, canPick: false });

    expect(screen.getByText(copy.empty)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.getByText(dict.mediaPicker.fieldNoAccess),
    ).toBeInTheDocument();
  });

  it("keeps the picker and «Прибрати» for a library reader who cannot upload", () => {
    setup({
      value: IMAGE,
      canUpload: false,
      picker: <button type="button">З медіатеки</button>,
    });

    expect(
      screen.queryByRole("button", { name: copy.replace }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "З медіатеки" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: copy.remove }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(dict.mediaPicker.fieldNoAccess),
    ).not.toBeInTheDocument();
    // No upload button, so no file-format hint either.
    expect(
      screen.getByText(dict.mediaPicker.fieldPickOnly),
    ).toBeInTheDocument();
    expect(screen.queryByText(copy.hint)).not.toBeInTheDocument();
  });

  it("announces the field error and ties it to the group", () => {
    setup({ fieldError: "Помилка поля", describedBy: "own-hint" });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Помилка поля");
    expect(alert).toHaveAttribute("id", "test-image-error");
    expect(group()).toHaveAttribute(
      "aria-describedby",
      "test-image-error own-hint",
    );
    expect(group()).toHaveAccessibleDescription(
      expect.stringContaining("Помилка поля"),
    );
  });
});
