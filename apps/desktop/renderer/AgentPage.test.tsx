import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { CodexSnapshot } from "./codex-types";
import {
  clearBridge,
  installBridge,
  makeBridge,
  readySnapshot,
  success,
  threadToken,
} from "./test/codex-fixtures";
import { installDynamicMobileMatchMedia } from "./test/match-media-fixture";

const originalMatchMedia = window.matchMedia;

async function openAgent(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Agent" }));
  expect(screen.getByRole("heading", { level: 1, name: "Agent" })).not.toBeNull();
}

afterEach(() => {
  clearBridge();
  vi.useRealTimers();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: originalMatchMedia,
  });
});

describe("Agent page", () => {
  it.each([
    ["missing", undefined],
    ["malformed", { codex: { getSnapshot: () => undefined } }],
  ])("fails closed when the secure bridge is %s", async (_label, bridgeValue) => {
    installBridge(bridgeValue);
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);

    expect(
      screen.getByText("The secure Codex bridge is unavailable in this renderer."),
    ).not.toBeNull();
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole("button", { name: "Send unavailable" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText("CODEX_RESTRICTED_READ_UNAVAILABLE")).not.toBeNull();
  });

  it("shows legacy threads as metadata-only history with no create, open, or continue action", async () => {
    const bridge = makeBridge(readySnapshot(1, { activeThread: { token: threadToken } }));
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    await screen.findByText("No current-session conversation");

    expect(screen.getAllByText("History only").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("History unavailable")).toHaveLength(1);
    expect(
      screen.getByText(
        "Conversation history is unavailable. Threads cannot be opened or continued.",
      ),
    ).not.toBeNull();
    expect(
      screen.getByText("Selected metadata · history only · continuation blocked"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Create thread/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: /Open thread/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue/iu })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole("button", { name: "Send unavailable" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(bridge.createThread).not.toHaveBeenCalled();
    expect(bridge.openThread).not.toHaveBeenCalled();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps cancellation real for an externally active turn while all prompt actions stay blocked", async () => {
    const initial = readySnapshot(1, {
      activeThread: { token: threadToken },
      activeTurn: { status: "inProgress", startedAt: 1_700_000_300 },
    });
    const bridge = makeBridge(initial);
    vi.mocked(bridge.cancelActiveTurn).mockResolvedValue(
      success(
        readySnapshot(2, {
          activeThread: { token: threadToken },
          activeTurn: { status: "interrupted", startedAt: 1_700_000_300 },
        }),
      ),
    );
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    const cancel = await screen.findByRole("button", { name: "Cancel active turn" });
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    await user.click(cancel);

    await waitFor(() => expect(bridge.cancelActiveTurn).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Interrupted · no cancel")).not.toBeNull();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("renders hostile timeline markup as inert plain text", async () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert("x")</script>';
    const bridge = makeBridge(
      readySnapshot(1, {
        timeline: [
          {
            sequence: 1,
            kind: "agent-message",
            phase: "completed",
            title: "Untrusted-looking content",
            body: hostile,
            status: "completed",
            timestamp: 1_700_000_300,
          },
        ],
      }),
    );
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    const { container } = render(<App />);

    await openAgent(user);
    expect(await screen.findByText(hostile)).not.toBeNull();
    expect(container.querySelector(".timeline-entry img")).toBeNull();
    expect(container.querySelector(".timeline-entry script")).toBeNull();
    expect(container.querySelector(".timeline-entry a")).toBeNull();
  });

  it("offers an optional context panel without remounting the root client", async () => {
    const bridge = makeBridge(readySnapshot(1));
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    expect(screen.queryByRole("heading", { name: "Context" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show context" }));
    expect(await screen.findByRole("heading", { name: "Context" })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Hide context" }));
    expect(screen.queryByRole("heading", { name: "Context" })).toBeNull();
    expect(bridge.getSnapshot).toHaveBeenCalledTimes(1);
    expect(bridge.onSnapshot).toHaveBeenCalledTimes(1);
  });

  it("summarizes the validated Agent session contract without enabling selection", async () => {
    const bridge = makeBridge(readySnapshot(1));
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    const summary = await screen.findByLabelText("Agent session summary");
    expect(within(summary).getByText("Renderer test project")).not.toBeNull();
    expect(within(summary).getByText("New conversation unavailable · history only")).not.toBeNull();
    expect(within(summary).getByText("Test model · 1 available")).not.toBeNull();
    expect(within(summary).getByText("Medium · 1 reported")).not.toBeNull();
    expect(within(summary).getByText("Ready")).not.toBeNull();
    expect(within(summary).getByText("Prompts blocked")).not.toBeNull();
    expect(within(summary).getByText("No active turn")).not.toBeNull();
    expect(screen.queryByRole("combobox", { name: /Model/iu })).toBeNull();
  });

  it("keeps threads in an accessible mobile sheet and restores focus on Escape", async () => {
    installDynamicMobileMatchMedia(true);
    const bridge = makeBridge(readySnapshot(1));
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    await user.click(screen.getByRole("button", { name: "Agent" }));
    expect(screen.getByRole("heading", { name: "Conversation" })).not.toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).not.toBeNull();
    expect(screen.queryByRole("dialog", { name: "Threads" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Context" })).toBeNull();

    const toggle = screen.getByRole("button", { name: "View threads" });
    await user.click(toggle);
    const sheet = screen.getByRole("dialog", { name: "Threads" });
    const close = within(sheet).getByRole("button", { name: "Close thread list" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Threads" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("resets an open thread sheet after widening before the layout becomes compact again", async () => {
    const media = installDynamicMobileMatchMedia(true);
    const bridge = makeBridge(readySnapshot(1));
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    await user.click(screen.getByRole("button", { name: "Agent" }));
    await user.click(screen.getByRole("button", { name: "View threads" }));
    expect(screen.getByRole("dialog", { name: "Threads" })).not.toBeNull();

    act(() => media.setMatches(false));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "View threads" })).toBeNull();
    });

    act(() => media.setMatches(true));
    expect(screen.getByRole("button", { name: "View threads" })).not.toBeNull();
    expect(screen.queryByRole("dialog", { name: "Threads" })).toBeNull();
  });

  it("accepts only increasing snapshot revisions and unsubscribes on teardown", async () => {
    let snapshotListener: ((snapshot: CodexSnapshot) => void) | undefined;
    const unsubscribe = vi.fn();
    const bridge = makeBridge(readySnapshot(5));
    bridge.onSnapshot = vi.fn((listener) => {
      snapshotListener = listener;
      return unsubscribe;
    });
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    const view = render(<App />);

    await openAgent(user);
    await waitFor(() => expect(snapshotListener).toBeDefined());
    act(() => {
      snapshotListener?.(
        readySnapshot(4, {
          timeline: [
            {
              sequence: 1,
              kind: "notice",
              phase: "completed",
              title: "Stale record",
              body: null,
              status: null,
              timestamp: 1_700_000_301,
            },
          ],
        }),
      );
      snapshotListener?.(
        readySnapshot(6, {
          timeline: [
            {
              sequence: 2,
              kind: "notice",
              phase: "completed",
              title: "Current record",
              body: null,
              status: null,
              timestamp: 1_700_000_302,
            },
          ],
        }),
      );
    });

    expect(screen.getByText("Current record")).not.toBeNull();
    expect(screen.queryByText("Stale record")).toBeNull();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("clears a stale operation error when a newer valid snapshot arrives", async () => {
    let snapshotListener: ((snapshot: CodexSnapshot) => void) | undefined;
    const activeSnapshot = readySnapshot(1, {
      activeThread: { token: threadToken },
      activeTurn: { status: "inProgress", startedAt: 1_700_000_300 },
    });
    const bridge = makeBridge(activeSnapshot);
    bridge.onSnapshot = vi.fn((listener) => {
      snapshotListener = listener;
      return () => undefined;
    });
    vi.mocked(bridge.cancelActiveTurn).mockResolvedValue({
      ok: false,
      error: {
        code: "CODEX_TEST_FAILURE",
        message: "Temporary inspection failure.",
        retryable: true,
      },
    });
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    await user.click(await screen.findByRole("button", { name: "Cancel active turn" }));
    expect(await screen.findByText("Temporary inspection failure.")).not.toBeNull();

    act(() => snapshotListener?.(readySnapshot(2)));
    expect(screen.queryByText("Temporary inspection failure.")).toBeNull();
  });

  it("announces throttled turn lifecycle and completed output summaries", async () => {
    let snapshotListener: ((snapshot: CodexSnapshot) => void) | undefined;
    const bridge = makeBridge(readySnapshot(1, { activeThread: { token: threadToken } }));
    bridge.onSnapshot = vi.fn((listener) => {
      snapshotListener = listener;
      return () => undefined;
    });
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    act(() => {
      snapshotListener?.(
        readySnapshot(2, {
          activeThread: { token: threadToken },
          activeTurn: { status: "inProgress", startedAt: 1_700_000_300 },
        }),
      );
      snapshotListener?.(
        readySnapshot(3, {
          activeThread: { token: threadToken },
          activeTurn: { status: "completed", startedAt: 1_700_000_300 },
          timeline: [
            {
              sequence: 1,
              kind: "agent-message",
              phase: "completed",
              title: "Bounded response",
              body: "Done",
              status: "completed",
              timestamp: 1_700_000_302,
            },
          ],
        }),
      );
    });

    const announcement = await screen.findByText(/Codex turn completed\./u, {}, { timeout: 1_000 });
    expect(announcement.textContent).toMatch(
      /Codex added 1 completed item\. Latest: Bounded response\./u,
    );
  });

  it("rejects malformed successful snapshots without rendering invented state", async () => {
    const bridge = makeBridge(readySnapshot(1));
    vi.mocked(bridge.getSnapshot).mockResolvedValue({
      ok: true,
      value: { revision: 99, status: { state: "ready" }, invented: "unsafe" },
    } as never);
    installBridge({ codex: bridge });
    const user = userEvent.setup();
    render(<App />);

    await openAgent(user);
    expect(
      await screen.findByText("Codex returned data outside the renderer contract."),
    ).not.toBeNull();
    expect(screen.queryByText("unsafe")).toBeNull();
    expect((screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).disabled).toBe(
      true,
    );
  });
});
