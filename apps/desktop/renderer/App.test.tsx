import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { clearBridge, installBridge, makeBridge, readySnapshot } from "./test/codex-fixtures";
import { controlSuccess, makeControlBridge, readyControlSnapshot } from "./test/control-fixtures";
import { installDynamicMobileMatchMedia } from "./test/match-media-fixture";

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  clearBridge();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: originalMatchMedia,
  });
});

describe("RBX Control application shell", () => {
  it("defaults to Overview and exposes exactly the six required primary destinations", () => {
    render(<App />);

    expect(screen.getByRole("heading", { level: 1, name: "Overview" })).not.toBeNull();
    const navigation = screen.getByRole("navigation", { name: "Primary navigation" });
    const buttons = within(navigation).getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "⌂Overview",
      "✦Agent",
      "⌁Connections",
      "⌘Context",
      "≋Activity",
      "◇Settings",
    ]);
    expect(
      within(navigation).getByRole("button", { name: "Overview" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByRole("button", { name: "Setup" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("surfaces the validated snapshot project name instead of a generic shell label", async () => {
    const bridge = makeBridge(
      readySnapshot(1, {
        status: {
          state: "ready",
          projectName: "Validated project fixture",
          error: null,
        },
      }),
    );
    const control = makeControlBridge(readyControlSnapshot(1));
    installBridge({ codex: bridge, control });
    render(<App />);

    expect((await screen.findAllByText("Roblox Toolchain Smoke")).length).toBeGreaterThan(0);
    expect(screen.getByText("Roblox project")).not.toBeNull();
    expect(screen.queryByText("Validated project fixture")).toBeNull();
    expect(screen.queryByText("Application control surface")).toBeNull();
  });

  it("navigates every page, leaves one h1 visible, and moves focus to the new page heading", async () => {
    const user = userEvent.setup();
    render(<App />);

    for (const page of [
      "Agent",
      "Connections",
      "Context",
      "Activity",
      "Settings",
      "Overview",
    ] as const) {
      await user.click(screen.getByRole("button", { name: page }));
      const heading = screen.getByRole("heading", { level: 1, name: page });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    }
  });

  it("keeps one root-owned Codex and control subscription across every page", async () => {
    const bridge = makeBridge(readySnapshot(1));
    const control = makeControlBridge(readyControlSnapshot(1));
    const unsubscribeCodex = vi.fn();
    const unsubscribeControl = vi.fn();
    bridge.onSnapshot = vi.fn(() => unsubscribeCodex);
    control.onSnapshot = vi.fn(() => unsubscribeControl);
    installBridge({ codex: bridge, control });
    const user = userEvent.setup();
    const view = render(<App />);

    await waitFor(() => expect(bridge.getSnapshot).toHaveBeenCalledTimes(1));
    for (const page of [
      "Agent",
      "Connections",
      "Context",
      "Activity",
      "Settings",
      "Overview",
    ] as const) {
      await user.click(screen.getByRole("button", { name: page }));
    }

    expect(bridge.getSnapshot).toHaveBeenCalledTimes(1);
    expect(bridge.onSnapshot).toHaveBeenCalledTimes(1);
    expect(control.getSnapshot).toHaveBeenCalledTimes(1);
    expect(control.onSnapshot).toHaveBeenCalledTimes(1);
    expect(unsubscribeCodex).not.toHaveBeenCalled();
    expect(unsubscribeControl).not.toHaveBeenCalled();
    view.unmount();
    expect(unsubscribeCodex).toHaveBeenCalledTimes(1);
    expect(unsubscribeControl).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the control bridge exposes an unexpected operation", () => {
    const control = {
      ...makeControlBridge(readyControlSnapshot(1)),
      execute: vi.fn(),
    };
    installBridge({ codex: makeBridge(readySnapshot(1)), control });
    render(<App />);

    expect(screen.getByText("Control bridge unavailable")).not.toBeNull();
    expect(control.getSnapshot).not.toHaveBeenCalled();
  });

  it("keeps a valid snapshot visible while warning when live subscription fails", async () => {
    const control = makeControlBridge(readyControlSnapshot(1));
    control.onSnapshot = vi.fn(() => {
      throw new Error("listener rejected");
    });
    installBridge({ codex: makeBridge(readySnapshot(1)), control });
    render(<App />);

    expect(await screen.findAllByText("Roblox Toolchain Smoke")).not.toHaveLength(0);
    expect(
      screen.getAllByText(
        "Live Roblox control updates are unavailable; the displayed snapshot may become stale.",
      ),
    ).toHaveLength(2);
  });

  it("shows honest unavailable control state without fake success claims", () => {
    render(<App />);

    expect(screen.getByText("Agent execution is locked")).not.toBeNull();
    expect(
      screen.getAllByText("The Roblox control bridge is unavailable in this renderer.").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("No registered project is selected for observation.")).not.toBeNull();
    expect(screen.queryByText(/^Passed$/u)).toBeNull();
    expect(screen.queryByText(/Connected successfully/iu)).toBeNull();
  });

  it("offers only refresh and cancel-safe observation actions on Connections", async () => {
    const bridge = makeBridge(readySnapshot(1));
    const control = makeControlBridge(readyControlSnapshot(1));
    vi.mocked(control.refresh).mockResolvedValue(controlSuccess(readyControlSnapshot(2)));
    installBridge({ codex: bridge, control });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Connections" }));
    await screen.findByText("Roblox control host");
    const refresh = screen.getByRole("button", { name: "Refresh observations" });
    await user.click(refresh);
    await waitFor(() => expect(control.refresh).toHaveBeenCalledTimes(1));

    expect(screen.queryByRole("button", { name: /Retry Codex/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: /Install/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: /Connect Studio/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry detection/iu })).toBeNull();
  });

  it("filters only the bounded activity records received from the bridge", async () => {
    const bridge = makeBridge(
      readySnapshot(1, {
        timeline: [
          {
            sequence: 1,
            kind: "agent-message",
            phase: "completed",
            title: "Agent response",
            body: "Plain response",
            status: "completed",
            timestamp: 1_700_000_300,
          },
          {
            sequence: 2,
            kind: "command",
            phase: "completed",
            title: "Command record",
            body: "No shell surface is exposed",
            status: "completed",
            timestamp: 1_700_000_301,
          },
          {
            sequence: 3,
            kind: "approval",
            phase: "completed",
            title: "Approval declined",
            body: null,
            status: "declined",
            timestamp: 1_700_000_302,
          },
        ],
      }),
    );
    const control = makeControlBridge(readyControlSnapshot(1));
    installBridge({ codex: bridge, control });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Activity" }));
    await screen.findByText("Agent response");
    await user.selectOptions(screen.getByRole("combobox", { name: "Category" }), "codex");
    await user.selectOptions(screen.getByRole("combobox", { name: "Severity" }), "warning");

    expect(screen.getByText("Approval declined")).not.toBeNull();
    expect(screen.queryByText("Agent response")).toBeNull();
    expect(screen.queryByText("Command record")).toBeNull();
    expect(screen.getByText(/Showing/iu).textContent).toContain("Showing 1 of 4 bounded records.");
  });

  it("applies only working session preferences and does not persist them", async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    const application = container.firstElementChild;

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("radio", { name: "Light" }));
    await user.click(screen.getByRole("radio", { name: "Compact" }));
    await user.click(screen.getByRole("checkbox", { name: /Reduce motion/iu }));
    await user.click(screen.getByRole("checkbox", { name: /Wrap activity text/iu }));
    await user.click(screen.getByRole("checkbox", { name: /Show timestamps/iu }));

    expect(application?.getAttribute("data-theme")).toBe("light");
    expect(application?.getAttribute("data-density")).toBe("compact");
    expect(application?.getAttribute("data-reduce-motion")).toBe("true");
    expect(
      (screen.getByRole("checkbox", { name: /Wrap activity text/iu }) as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (screen.getByRole("checkbox", { name: /Show timestamps/iu }) as HTMLInputElement).checked,
    ).toBe(false);
    expect(screen.getByText("Preferences reset when the app closes")).not.toBeNull();
  });

  it("provides an accessible mobile drawer with focus movement, arrow navigation, and Escape", async () => {
    installDynamicMobileMatchMedia(true);
    const user = userEvent.setup();
    render(<App />);

    const open = screen.getByRole("button", { name: "Open navigation" });
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).toBeNull();
    await user.click(open);

    const overview = screen.getByRole("button", { name: "Overview" });
    await waitFor(() => expect(document.activeElement).toBe(overview));
    fireEvent.keyDown(overview, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Agent" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open navigation" }));
  });

  it("resets an open mobile drawer after widening before the layout becomes compact again", async () => {
    const media = installDynamicMobileMatchMedia(true);
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(screen.getByRole("navigation", { name: "Primary navigation" })).not.toBeNull();

    act(() => media.setMatches(false));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
    });

    act(() => media.setMatches(true));
    expect(screen.getByRole("button", { name: "Open navigation" })).not.toBeNull();
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).toBeNull();
  });

  it("keeps renderer content local and inert", () => {
    const { container } = render(<App />);
    const links = [...container.querySelectorAll("a")];

    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("#workspace");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[dangerouslySetInnerHTML]")).toBeNull();
  });
});
