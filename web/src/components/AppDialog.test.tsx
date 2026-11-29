import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { initI18n } from "../i18n";
import { AppDialog, DialogShell } from "./AppDialog";

beforeAll(() => {
  initI18n("zh-TW");
});

function show(props: Partial<Parameters<typeof AppDialog>[0]> = {}) {
  const onClose = vi.fn();
  render(
    <AppDialog title="改名" actions={<button type="button">儲存</button>} onClose={onClose} {...props}>
      <input aria-label="名稱" />
    </AppDialog>,
  );
  return onClose;
}
// Kumo renders the backdrop as the second presentation element of the portal, before the popup.
const pressOutside = async () => {
  const backdrop = document
    .querySelector<HTMLElement>(".hx-dialog")!
    .parentElement!.querySelector<HTMLElement>('[role="presentation"].fixed')!;
  await userEvent.click(backdrop);
};

describe("AppDialog closing (DESIGN.md 對話框關閉規則)", () => {
  it("with nothing typed, Esc and the backdrop close it", async () => {
    const onClose = show();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await pressOutside();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("with something typed, the backdrop does not close it and the frame flashes", async () => {
    const onClose = show({ dirty: true });
    await pressOutside();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "輸入的內容還沒儲存。" })).toBeNull();
    expect(document.querySelector(".hx-dialog")).toHaveClass("hx-dialog--flash");
  });

  it("with something typed, Esc asks: keep editing, close without saving, or save and close", async () => {
    const onSaveAndClose = vi.fn();
    const onClose = show({ dirty: true, onSaveAndClose });
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "輸入的內容還沒儲存。" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "儲存" })).toBeNull();
    expect(screen.getByRole("button", { name: "繼續編輯" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "繼續編輯" }));
    // The question does not come back when the clicked button disappears and focus moves.
    expect(screen.queryByRole("group", { name: "輸入的內容還沒儲存。" })).toBeNull();
    expect(screen.getByRole("button", { name: "儲存" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "儲存並關閉" }));
    expect(onSaveAndClose).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "不儲存，關閉" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("what cannot be saved as typed offers no save and close", async () => {
    show({ dirty: true });
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "不儲存，關閉" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "儲存並關閉" })).toBeNull();
  });

  it("while a request runs nothing closes it, typed or not", async () => {
    const onClose = show({ busy: true });
    await userEvent.keyboard("{Escape}");
    await pressOutside();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "輸入的內容還沒儲存。" })).toBeNull();
  });

  it("as a form, Enter in a field submits, but not while the question is open", async () => {
    const onSubmit = vi.fn();
    show({ dirty: true, onSubmit });
    fireEvent.submit(screen.getByLabelText("名稱").closest("form")!);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    fireEvent.submit(screen.getByLabelText("名稱").closest("form")!);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("a dialog that shows something once", () => {
  it("does not close on the backdrop, and closes on Esc without asking", async () => {
    const onClose = show({ noBackdropClose: true });
    await pressOutside();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector(".hx-dialog")).toHaveClass("hx-dialog--flash");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "輸入的內容還沒儲存。" })).toBeNull();
  });
});

describe("DialogShell with its own content", () => {
  it("applies the same rule and shows the question below the content", async () => {
    const onClose = vi.fn();
    render(
      <DialogShell title="輪替" dirty onClose={onClose}>
        <div className="hx-dialog-body">
          <input aria-label="權杖" />
        </div>
      </DialogShell>,
    );
    await pressOutside();
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("權杖")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "不儲存，關閉" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
