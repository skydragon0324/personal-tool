import { act, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";

import { clearUserLocalState } from "@/features/auth/utils/clear-user-state";
import { RequestStub } from "@/test/request-stub";
import { stubGlobal, unstubAllGlobals } from "@/test/stub-globals";

import { useLeaveGuard } from "./navigation";
import { OPEN_TASK_EVENT } from "./open-task-event";
import { readTaskViewStyle, taskHref, taskPageHref, writeTaskViewStyle } from "./task-view-style";
import { confirmDiscardChanges, hasUnsavedChanges, setUnsavedChanges } from "./unsaved-changes";
import { useOpenTask } from "./use-open-task";

const mockPush = jest.fn();
jest.mock("./navigation", () => ({
  ...jest.requireActual<typeof import("./navigation")>("./navigation"),
  useRouter: () => ({ push: mockPush }),
  usePathname: () => "/boards/b1",
}));

beforeEach(() => {
  window.localStorage.clear();
  mockPush.mockClear();
  setUnsavedChanges(false);
});

afterEach(() => {
  jest.restoreAllMocks();
  unstubAllGlobals();
});

describe("task view style", () => {
  it("is a modal unless the user chose a page, until they log out", () => {
    expect(taskHref("b1", "t1")).toBe("/boards/b1?task=t1");
    writeTaskViewStyle("page");
    expect(taskHref("b1", "t1")).toBe("/tasks/t1");
    expect(taskPageHref("t1", "edit")).toBe("/tasks/t1?edit=1");
    clearUserLocalState(window.localStorage);
    expect(readTaskViewStyle()).toBe("modal");
  });

  it("decides how a task opens when its board is already on screen", () => {
    const onEvent = jest.fn();
    window.addEventListener(OPEN_TASK_EVENT, onEvent);
    const { result } = renderHook(() => useOpenTask());

    result.current("b1", "t1");
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();

    writeTaskViewStyle("page");
    result.current("b1", "t1");
    expect(mockPush).toHaveBeenCalledWith("/tasks/t1");
    expect(onEvent).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_TASK_EVENT, onEvent);
  });
});

describe("unsaved changes on a page", () => {
  function openForm() {
    stubGlobal("Request", RequestStub);
    let guard!: ReturnType<typeof useLeaveGuard>;
    function Form() {
      guard = useLeaveGuard();
      return createElement("p", null, guard.blocked ? "asking" : "form");
    }
    const router = createMemoryRouter(
      [
        { path: "/tasks/t1", Component: Form },
        { path: "/other", Component: () => createElement("p", null, "other") },
      ],
      { initialEntries: ["/other", "/tasks/t1"] },
    );
    render(createElement(RouterProvider, { router }));
    return { router, guard: () => guard };
  }

  function closeTab(): boolean {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("stop links and Back until the user chooses", async () => {
    const { router, guard } = openForm();
    setUnsavedChanges(true);
    expect(closeTab()).toBe(true);

    await act(() => router.navigate("/other"));
    expect(screen.getByText("asking")).toBeInTheDocument();
    await act(async () => guard().stay());
    expect(screen.getByText("form")).toBeInTheDocument();
    expect(hasUnsavedChanges()).toBe(true);

    await act(async () => void router.navigate(-1));
    expect(await screen.findByText("asking")).toBeInTheDocument();
    await act(async () => guard().leave());
    expect(await screen.findByText("other")).toBeInTheDocument();
    expect(closeTab()).toBe(false);
  });

  it("do not stop changes after the ?, or leaving right after they are saved", async () => {
    const { router } = openForm();
    setUnsavedChanges(true);
    await act(() => router.navigate("/tasks/t1?edit=1"));
    expect(screen.getByText("form")).toBeInTheDocument();
    setUnsavedChanges(false);
    await act(() => router.navigate("/other"));
    expect(screen.getByText("other")).toBeInTheDocument();
  });

  it("ask before actions that would clear them, such as changing the language", () => {
    const confirm = jest.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmDiscardChanges()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    setUnsavedChanges(true);
    expect(confirmDiscardChanges()).toBe(false);
    expect(hasUnsavedChanges()).toBe(true);
    confirm.mockReturnValue(true);
    expect(confirmDiscardChanges()).toBe(true);
    expect(hasUnsavedChanges()).toBe(false);
  });
});
