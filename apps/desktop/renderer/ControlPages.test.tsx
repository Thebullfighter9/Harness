import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { ControlResult, ControlSnapshot } from "./control-types";
import { clearBridge, installBridge, makeBridge, readySnapshot } from "./test/codex-fixtures";
import {
  controlSuccess,
  cursorToken,
  makeControlBridge,
  readyControlSnapshot,
  refreshToken,
} from "./test/control-fixtures";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function installSnapshot(snapshot: ControlSnapshot) {
  const codex = makeBridge(readySnapshot(1));
  const control = makeControlBridge(snapshot);
  installBridge({ codex, control });
  return { codex, control };
}

async function openPage(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(screen.getByRole("button", { name }));
  expect(screen.getByRole("heading", { level: 1, name })).not.toBeNull();
}

afterEach(() => {
  clearBridge();
  if (originalClipboardDescriptor === undefined) {
    Reflect.deleteProperty(navigator, "clipboard");
  } else {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  }
});

describe("read-only Roblox control pages", () => {
  it("shows an honest loading state until the first validated host snapshot arrives", async () => {
    let resolveSnapshot: ((result: ControlResult) => void) | undefined;
    const pendingSnapshot = new Promise<ControlResult>((resolve) => {
      resolveSnapshot = resolve;
    });
    const initial = readyControlSnapshot(1);
    const control = makeControlBridge(initial);
    vi.mocked(control.getSnapshot).mockReturnValue(pendingSnapshot);
    installBridge({ codex: makeBridge(readySnapshot(1)), control });
    render(<App />);

    expect(screen.getByText("Loading control-service state")).not.toBeNull();
    expect(
      (screen.getByRole("button", { name: "Refresh observations" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await act(async () => resolveSnapshot?.(controlSuccess(initial)));
    expect(await screen.findAllByText("Roblox Toolchain Smoke")).not.toHaveLength(0);
    expect(screen.queryByText("Loading control-service state")).toBeNull();
  });

  it("renders a ready coherent snapshot with explicit accessible evidence labels", async () => {
    installSnapshot(readyControlSnapshot(1));
    render(<App />);

    expect(
      await screen.findByText("The local control host completed its handshake."),
    ).not.toBeNull();
    expect(screen.getAllByLabelText("Evidence level: Verified").length).toBeGreaterThan(4);
    expect(screen.getByText("2 / 2")).not.toBeNull();
    expect(screen.getAllByText(/Ownership: phaseOwned/u).length).toBeGreaterThan(0);
    expect(screen.getByText("Registered smoke project verified")).not.toBeNull();
  });

  it("keeps degraded and unknown evidence visibly separate from verified readiness", async () => {
    const initial = readyControlSnapshot(1);
    const snapshot = readyControlSnapshot(2, {
      overall: {
        ...initial.overall,
        availability: "degraded",
        evidence: "observed",
        reasonCategory: "provider_degraded",
        reason: "One provider returned partial evidence.",
      },
      host: {
        ...initial.host,
        availability: "ready",
        evidence: "unknown",
        reason: "Host presence was reported without identity evidence.",
      },
    });
    installSnapshot(snapshot);
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Degraded")).not.toBeNull();
    const overviewHostCard = screen
      .getByRole("heading", { level: 3, name: "Roblox control host" })
      .closest("article");
    expect(overviewHostCard).not.toBeNull();
    expect(
      within(overviewHostCard as HTMLElement).getByLabelText("Evidence level: Unknown"),
    ).not.toBeNull();
    expect(within(overviewHostCard as HTMLElement).getByText("Needs verification")).not.toBeNull();

    await openPage(user, "Connections");
    const hostCard = screen
      .getByRole("heading", { name: "Roblox control host" })
      .closest("article");
    expect(hostCard).not.toBeNull();
    expect(within(hostCard as HTMLElement).getByText("Needs verification")).not.toBeNull();
    expect(
      within(hostCard as HTMLElement).getByLabelText("Evidence level: Unknown"),
    ).not.toBeNull();
  });

  it("starts a refresh and preserves an independent cancellation action", async () => {
    const initial = readyControlSnapshot(1);
    const acquiring = readyControlSnapshot(2, {
      refresh: {
        state: "acquiring",
        refreshToken,
        progressPercent: 10,
        progressMessage: "Checking the registered project.",
        startedAt: 1_700_001_020,
        deadlineAt: 1_700_001_050,
      },
    });
    const cancelled = readyControlSnapshot(3, {
      refresh: {
        ...acquiring.refresh,
        state: "cancelled",
        progressMessage: "Refresh cancelled without changing Studio or Rojo.",
      },
    });
    const { control } = installSnapshot(initial);
    vi.mocked(control.refresh).mockResolvedValue(controlSuccess(acquiring));
    vi.mocked(control.cancelRefresh).mockResolvedValue(controlSuccess(cancelled));
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Refresh observations" }));
    const cancel = await screen.findByRole("button", { name: "Cancel refresh" });
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    await user.click(cancel);

    expect(control.refresh).toHaveBeenCalledTimes(1);
    expect(control.cancelRefresh).toHaveBeenCalledWith({ refreshToken });
    expect(await screen.findByText("Roblox control refresh cancelled.")).not.toBeNull();
  });

  it("announces bounded refresh progress with a changing percentage", async () => {
    const running = readyControlSnapshot(1, {
      refresh: {
        state: "running",
        refreshToken,
        progressPercent: 10,
        progressMessage: "Checking local providers.",
        startedAt: 1_700_001_020,
        deadlineAt: 1_700_001_050,
      },
    });
    let listener: ((snapshot: ControlSnapshot) => void) | undefined;
    const { control } = installSnapshot(running);
    control.onSnapshot = vi.fn((nextListener) => {
      listener = nextListener;
      return () => undefined;
    });
    render(<App />);
    await screen.findByText("Checking local providers.");

    act(() => {
      listener?.(
        readyControlSnapshot(2, {
          refresh: {
            ...running.refresh,
            progressPercent: 25,
          },
        }),
      );
    });

    expect(await screen.findByText("Checking local providers. 25% complete.")).not.toBeNull();
    expect(
      screen.getByRole("progressbar", { name: "Observation refresh progress" }),
    ).not.toBeNull();
  });

  it("renders exactly the eight required connection sections with observation-only controls", async () => {
    installSnapshot(readyControlSnapshot(1));
    const user = userEvent.setup();
    render(<App />);
    await openPage(user, "Connections");

    const grid = await screen.findByLabelText("Connection status");
    expect(
      within(grid)
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Desktop bridge",
      "Roblox control host",
      "Registered project",
      "Portable toolchain",
      "Roblox Studio",
      "Rojo",
      "Studio MCP",
      "Codex App Server",
    ]);
    expect(
      screen.queryByRole("button", { name: /^(connect|disconnect|install|restart)(\s|$)/iu }),
    ).toBeNull();
    expect(screen.getByText("RBX Control Smoke")).not.toBeNull();
    expect(screen.getByText("not eligible")).not.toBeNull();
    for (const label of [
      "Source fingerprint",
      "Studio process",
      "Studio ownership",
      "Studio control eligibility",
      "Studio MCP process",
      "Studio MCP client",
      "Studio selection",
      "Place identity",
      "Edit state",
      "Rojo process",
      "Rojo plugin",
      "Connection evidence",
      "Last observation",
    ]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText("match", { selector: "dd" }).length).toBeGreaterThan(1);
  });

  it("does not present unavailable process evidence as a definite absence", async () => {
    installBridge({ codex: makeBridge(readySnapshot(1)) });
    const user = userEvent.setup();
    render(<App />);
    await openPage(user, "Connections");

    for (const name of ["Roblox Studio", "Rojo", "Studio MCP"]) {
      const card = screen.getByRole("heading", { name }).closest("article");
      expect(card).not.toBeNull();
      expect(within(card as HTMLElement).getByText("not observed")).not.toBeNull();
    }
    const studioCard = screen.getByRole("heading", { name: "Roblox Studio" }).closest("article");
    expect(within(studioCard as HTMLElement).getByText("not evaluated")).not.toBeNull();
  });

  it.each([
    {
      label: "project mismatch",
      mutate: (snapshot: ControlSnapshot): ControlSnapshot => ({
        ...snapshot,
        rojo: {
          ...snapshot.rojo,
          availability: "degraded",
          evidence: "verified",
          reasonCategory: "project_mismatch",
          projectMatch: "mismatch",
          reason: "Rojo is running for a different project.",
        },
      }),
      expected: "Rojo is running for a different project.",
      expectedCategory: "project_mismatch",
    },
    {
      label: "ownership unproven",
      mutate: (snapshot: ControlSnapshot): ControlSnapshot => ({
        ...snapshot,
        studio: {
          ...snapshot.studio,
          availability: "degraded",
          evidence: "observed",
          reasonCategory: "ownership_unverified",
          ownership: "unknown",
          controlEligible: false,
          reason: "Studio was detected, but ownership could not be verified.",
        },
      }),
      expected: "Studio was detected, but ownership could not be verified.",
      expectedCategory: "ownership_unverified",
    },
    {
      label: "host unavailable",
      mutate: (snapshot: ControlSnapshot): ControlSnapshot => ({
        ...snapshot,
        host: {
          ...snapshot.host,
          availability: "unavailable",
          evidence: "unknown",
          reasonCategory: "host_unavailable",
          reason: "The local control host is unavailable.",
        },
      }),
      expected: "The local control host is unavailable.",
      expectedCategory: "host_unavailable",
    },
  ])(
    "renders a truthful Connections partial state: $label",
    async ({ mutate, expected, expectedCategory }) => {
      installSnapshot(mutate(readyControlSnapshot(1)));
      const user = userEvent.setup();
      render(<App />);
      await openPage(user, "Connections");

      expect(await screen.findByText(expected)).not.toBeNull();
      expect(screen.getByText(expectedCategory)).not.toBeNull();
    },
  );

  it("loads one opaque activity page and merges it without exposing the cursor", async () => {
    const initial = readyControlSnapshot(1, {
      activity: {
        items: readyControlSnapshot(1).activity.items,
        nextCursorToken: cursorToken,
        truncated: true,
      },
    });
    const olderToken = "00000000-0000-4000-8000-000000000016";
    const olderPage = readyControlSnapshot(2, {
      activity: {
        items: [
          {
            eventToken: olderToken,
            timestamp: 1_700_000_900,
            category: "host",
            severity: "warning",
            message: "Older bounded host event",
            details: [],
          },
        ],
        nextCursorToken: null,
        truncated: true,
      },
    });
    const { control } = installSnapshot(initial);
    let listener: ((snapshot: ControlSnapshot) => void) | undefined;
    control.onSnapshot = vi.fn((nextListener) => {
      listener = nextListener;
      return () => undefined;
    });
    vi.mocked(control.getActivityPage).mockImplementation(async () => {
      listener?.(olderPage);
      return controlSuccess(olderPage);
    });
    const user = userEvent.setup();
    render(<App />);
    await openPage(user, "Activity");

    await user.click(screen.getByRole("button", { name: "Load older activity" }));
    expect(await screen.findByText("Older bounded host event")).not.toBeNull();
    expect(screen.getByText("Registered smoke project verified")).not.toBeNull();
    expect(control.getActivityPage).toHaveBeenCalledWith({ cursorToken });
    expect(screen.queryByText(cursorToken)).toBeNull();
  });

  it("merges an older activity-page response after a newer same-session notification", async () => {
    const initial = readyControlSnapshot(1, {
      activity: {
        items: readyControlSnapshot(1).activity.items,
        nextCursorToken: cursorToken,
        truncated: true,
      },
    });
    const olderPage = readyControlSnapshot(2, {
      host: {
        ...initial.host,
        reason: "This older page must not replace current host state.",
      },
      activity: {
        items: [
          {
            eventToken: "00000000-0000-4000-8000-000000000020",
            timestamp: 1_700_000_800,
            category: "host",
            severity: "warning",
            message: "Older response-only activity page",
            details: [],
          },
        ],
        nextCursorToken: null,
        truncated: true,
      },
    });
    const newerNotification = readyControlSnapshot(3, {
      host: {
        ...initial.host,
        reason: "Newer notification host state remains authoritative.",
      },
      activity: {
        items: [
          {
            eventToken: "00000000-0000-4000-8000-000000000021",
            timestamp: 1_700_001_100,
            category: "refresh",
            severity: "info",
            message: "Newer notification activity",
            details: [],
          },
        ],
        nextCursorToken: cursorToken,
        truncated: true,
      },
    });
    let listener: ((snapshot: ControlSnapshot) => void) | undefined;
    let resolvePage: ((result: ControlResult) => void) | undefined;
    const pendingPage = new Promise<ControlResult>((resolve) => {
      resolvePage = resolve;
    });
    const { control } = installSnapshot(initial);
    control.onSnapshot = vi.fn((nextListener) => {
      listener = nextListener;
      return () => undefined;
    });
    vi.mocked(control.getActivityPage).mockReturnValue(pendingPage);
    const user = userEvent.setup();
    render(<App />);
    await openPage(user, "Activity");

    await user.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(control.getActivityPage).toHaveBeenCalledWith({ cursorToken }));
    act(() => listener?.(newerNotification));
    expect(await screen.findByText("Newer notification activity")).not.toBeNull();
    await act(async () => resolvePage?.(controlSuccess(olderPage)));

    expect(await screen.findByText("Older response-only activity page")).not.toBeNull();
    expect(screen.getByText("Newer notification activity")).not.toBeNull();
    await openPage(user, "Connections");
    expect(screen.getByText("Newer notification host state remains authoritative.")).not.toBeNull();
    expect(screen.queryByText("This older page must not replace current host state.")).toBeNull();
  });

  it("filters by category and severity and copies only inert sanitized text", async () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert("x")</script>';
    const snapshot = readyControlSnapshot(1, {
      activity: {
        items: [
          {
            eventToken: "00000000-0000-4000-8000-000000000017",
            timestamp: 1_700_001_030,
            category: "security",
            severity: "warning",
            message: hostile,
            details: [{ label: "Policy", value: "Observation only" }],
          },
          ...readyControlSnapshot(1).activity.items,
        ],
        nextCursorToken: null,
        truncated: false,
      },
    });
    installSnapshot(snapshot);
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<App />);
    await openPage(user, "Activity");

    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), "security");
    await user.selectOptions(screen.getByRole("combobox", { name: "Severity" }), "warning");
    expect(screen.getByText(hostile)).not.toBeNull();
    expect(container.querySelector(".control-activity-list img")).toBeNull();
    expect(container.querySelector(".control-activity-list script")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy sanitized event" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toContain(hostile);
    expect(writeText.mock.calls[0]?.[0]).toContain("Policy: Observation only");
    expect(await screen.findByText("Copied sanitized control host event.")).not.toBeNull();
  });

  it("omits raw Codex timeline bodies from rendered and copied activity", async () => {
    const windowsPath = "C:\\Users\\operator\\private\\credentials.txt";
    const commandAndPid = 'powershell.exe -Command "Get-Content env:API_TOKEN" (PID 4242)';
    const secretLikeText = "secret_test_sentinel_do_not_display_0123456789";
    const hostileBody = `${windowsPath} | ${commandAndPid} | ${secretLikeText}`;
    const codex = makeBridge(
      readySnapshot(1, {
        timeline: [
          {
            sequence: 1,
            kind: "command",
            phase: "completed",
            title: "Codex command record",
            body: hostileBody,
            status: "failed",
            timestamp: 1_700_001_040,
          },
        ],
      }),
    );
    const control = makeControlBridge(readyControlSnapshot(1));
    installBridge({ codex, control });
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<App />);
    await openPage(user, "Activity");

    const heading = await screen.findByRole("heading", { level: 3, name: "Codex command record" });
    const entry = heading.closest("li");
    expect(entry).not.toBeNull();
    if (entry === null) throw new Error("Expected the Codex activity entry to render.");
    expect(within(entry).getByText("Kind").nextElementSibling?.textContent).toBe("command");
    expect(within(entry).getByText("Phase").nextElementSibling?.textContent).toBe("completed");
    expect(within(entry).getByText("Status").nextElementSibling?.textContent).toBe("failed");
    expect(container.textContent).not.toContain(windowsPath);
    expect(container.textContent).not.toContain(commandAndPid);
    expect(container.textContent).not.toContain(secretLikeText);

    await user.click(within(entry).getByRole("button", { name: "Copy sanitized event" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copiedText = writeText.mock.calls[0]?.[0] ?? "";
    expect(copiedText).toContain("Kind: command");
    expect(copiedText).toContain("Phase: completed");
    expect(copiedText).toContain("Status: failed");
    expect(copiedText).not.toContain(windowsPath);
    expect(copiedText).not.toContain(commandAndPid);
    expect(copiedText).not.toContain(secretLikeText);
  });

  it("clears only the local activity view and leaves host records untouched", async () => {
    const { control } = installSnapshot(readyControlSnapshot(1));
    const user = userEvent.setup();
    render(<App />);
    await openPage(user, "Activity");

    expect(await screen.findByText("Registered smoke project verified")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear local view" }));
    expect(screen.queryByText("Registered smoke project verified")).toBeNull();
    expect(screen.getByText("No activity in this local view")).not.toBeNull();
    expect(control.refresh).not.toHaveBeenCalled();
    expect(control.getActivityPage).not.toHaveBeenCalled();
  });

  it("rejects stale same-session snapshots but accepts a new host session at revision one", async () => {
    let listener: ((snapshot: ControlSnapshot) => void) | undefined;
    const initial = readyControlSnapshot(5);
    const { control } = installSnapshot(initial);
    control.onSnapshot = vi.fn((nextListener) => {
      listener = nextListener;
      return () => undefined;
    });
    render(<App />);
    await screen.findByText("The local control host completed its handshake.");

    act(() => {
      listener?.(
        readyControlSnapshot(4, {
          host: {
            ...initial.host,
            availability: "unavailable",
            reasonCategory: "host_unavailable",
            reason: "Stale unavailable state",
          },
        }),
      );
    });
    expect(screen.queryByText("Stale unavailable state")).toBeNull();

    act(() => {
      listener?.(
        readyControlSnapshot(1, {
          sessionToken: "00000000-0000-4000-8000-000000000099",
          host: {
            ...initial.host,
            availability: "degraded",
            evidence: "observed",
            reasonCategory: "host_recovering",
            reason: "New host session is recovering.",
          },
        }),
      );
    });
    expect(await screen.findByText("New host session is recovering.")).not.toBeNull();
  });
});
