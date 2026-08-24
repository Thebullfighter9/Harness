import { useEffect, useRef, useState } from "react";
import { ActivityPage } from "./ActivityPage";
import { AgentPage } from "./AgentPage";
import { controlStatusPresentation } from "./app-model";
import type { SessionPreferences } from "./app-preferences";
import { ConnectionsPage } from "./ConnectionsPage";
import { ContextPage } from "./ContextPage";
import { OverviewPage } from "./OverviewPage";
import { SettingsPage } from "./SettingsPage";
import { BrandMark, StatusBadge } from "./ui-components";
import { useCodexClient } from "./use-codex-client";
import { useControlClient } from "./use-control-client";

type Page = "overview" | "agent" | "connections" | "context" | "activity" | "settings";

const navigation = [
  { id: "overview", label: "Overview", glyph: "⌂" },
  { id: "agent", label: "Agent", glyph: "✦" },
  { id: "connections", label: "Connections", glyph: "⌁" },
  { id: "context", label: "Context", glyph: "⌘" },
  { id: "activity", label: "Activity", glyph: "≋" },
  { id: "settings", label: "Settings", glyph: "◇" },
] as const satisfies readonly {
  readonly id: Page;
  readonly label: string;
  readonly glyph: string;
}[];

const initialPreferences: SessionPreferences = {
  theme: "dark",
  density: "comfortable",
  reduceMotion: false,
  wrapTimeline: true,
  showTimestamps: true,
};

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window.matchMedia !== "function") return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

export function App() {
  const client = useCodexClient();
  const control = useControlClient();
  const [page, setPage] = useState<Page>("overview");
  const [preferences, setPreferences] = useState<SessionPreferences>(initialPreferences);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isMobile = useMediaQuery("(max-width: 760px)");
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const navButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pageFocusReadyRef = useRef(false);
  const controlStatus = controlStatusPresentation(control.snapshot.host);
  const projectName = control.snapshot.selectedProject?.displayName ?? "No project selected";

  useEffect(() => {
    if (!pageFocusReadyRef.current) {
      pageFocusReadyRef.current = true;
      return;
    }
    document.querySelector<HTMLElement>(`#workspace[data-page="${page}"] h1`)?.focus();
  }, [page]);

  useEffect(() => {
    if (!isMobile || !drawerOpen) return;
    const activeIndex = navigation.findIndex((item) => item.id === page);
    navButtonRefs.current[activeIndex]?.focus();
  }, [drawerOpen, isMobile, page]);

  useEffect(() => {
    if (!isMobile) setDrawerOpen(false);
  }, [isMobile]);

  useEffect(() => {
    if (!isMobile || !drawerOpen) return;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setDrawerOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [drawerOpen, isMobile]);

  const updatePreferences = (change: Partial<SessionPreferences>) => {
    setPreferences((current) => ({ ...current, ...change }));
  };

  const selectPage = (nextPage: Page) => {
    setPage(nextPage);
    if (isMobile) {
      setDrawerOpen(false);
      if (nextPage === page) {
        document.querySelector<HTMLElement>(`#workspace[data-page="${nextPage}"] h1`)?.focus();
      }
    }
  };

  const handleNavKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const currentIndex = navButtonRefs.current.indexOf(
      document.activeElement as HTMLButtonElement | null,
    );
    if (currentIndex < 0) return;

    let nextIndex: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % navigation.length;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + navigation.length) % navigation.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = navigation.length - 1;
    } else if (isMobile && event.key === "Tab") {
      if (event.shiftKey && currentIndex === 0) nextIndex = navigation.length - 1;
      if (!event.shiftKey && currentIndex === navigation.length - 1) nextIndex = 0;
    }

    if (nextIndex === null) return;
    event.preventDefault();
    navButtonRefs.current[nextIndex]?.focus();
  };

  const navigationPanel = (
    <aside
      className="sidebar"
      id="primary-navigation-panel"
      aria-label="Application navigation"
      hidden={isMobile && !drawerOpen}
      data-mobile={isMobile || undefined}
      data-mobile-drawer={isMobile || undefined}
    >
      <div className="brand">
        <BrandMark />
        <div>
          <strong>RBX Control</strong>
          <span className="brand-subtitle">Desktop</span>
        </div>
      </div>

      <nav className="primary-nav" aria-label="Primary navigation" onKeyDown={handleNavKeyDown}>
        <span className="nav-label">Workspace</span>
        {navigation.map((item, index) => (
          <button
            className="nav-item"
            type="button"
            aria-current={page === item.id ? "page" : undefined}
            data-page-nav={item.id}
            onClick={() => selectPage(item.id)}
            ref={(element) => {
              navButtonRefs.current[index] = element;
            }}
            key={item.id}
          >
            <span className="nav-item__icon" aria-hidden="true">
              {item.glyph}
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="sidebar__footer">
        <StatusBadge label="Prompts blocked" tone="blocked" />
        <p>Inspection remains available while the conversation security gate is unresolved.</p>
      </div>
    </aside>
  );

  return (
    <div
      className="app"
      data-rbx-control-shell
      data-theme={preferences.theme}
      data-density={preferences.density}
      data-reduce-motion={preferences.reduceMotion || undefined}
    >
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>

      {isMobile ? (
        <header className="mobile-header">
          <div className="brand brand--mobile">
            <BrandMark compact />
            <strong>RBX Control</strong>
          </div>
          <button
            className="mobile-menu-button"
            type="button"
            aria-label={drawerOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={drawerOpen}
            aria-controls="primary-navigation-panel"
            ref={menuButtonRef}
            onClick={() => setDrawerOpen((current) => !current)}
          >
            <span aria-hidden="true">{drawerOpen ? "×" : "☰"}</span>
          </button>
        </header>
      ) : null}

      {navigationPanel}
      {isMobile && drawerOpen ? (
        <button
          className="drawer-backdrop"
          type="button"
          aria-label="Close navigation"
          onClick={() => {
            setDrawerOpen(false);
            menuButtonRef.current?.focus();
          }}
        />
      ) : null}

      <div className="application-area">
        <header className="topbar">
          <div className="project-context">
            <span>Roblox project</span>
            <strong title={projectName}>{projectName}</strong>
          </div>
          <StatusBadge
            label={
              control.loading
                ? "Control service loading"
                : control.bridgeAvailable
                  ? `Control ${controlStatus.label.toLowerCase()}`
                  : "Control bridge unavailable"
            }
            tone={
              control.loading
                ? "pending"
                : control.bridgeAvailable
                  ? controlStatus.tone
                  : "unavailable"
            }
          />
        </header>

        <main id="workspace" className="workspace" data-page={page} tabIndex={-1}>
          {page === "overview" ? <OverviewPage client={client} control={control} /> : null}
          {page === "agent" ? (
            <AgentPage
              active
              client={client}
              compactLayout={isMobile}
              showTimestamps={preferences.showTimestamps}
              wrapText={preferences.wrapTimeline}
            />
          ) : null}
          {page === "connections" ? <ConnectionsPage client={client} control={control} /> : null}
          {page === "context" ? (
            <ContextPage selectedProject={control.snapshot.selectedProject} />
          ) : null}
          {page === "activity" ? (
            <ActivityPage
              client={client}
              control={control}
              showTimestamps={preferences.showTimestamps}
              wrapText={preferences.wrapTimeline}
            />
          ) : null}
          {page === "settings" ? (
            <SettingsPage preferences={preferences} onChange={updatePreferences} />
          ) : null}
        </main>
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {control.announcement}
      </p>
    </div>
  );
}
