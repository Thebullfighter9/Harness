import type { Density, SessionPreferences, Theme } from "./app-preferences";
import { StatusBadge } from "./ui-components";

export function SettingsPage({
  preferences,
  onChange,
}: {
  readonly preferences: SessionPreferences;
  readonly onChange: (change: Partial<SessionPreferences>) => void;
}) {
  return (
    <section className="page" aria-labelledby="settings-title" data-page-view="settings">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Local display preferences</p>
          <h1 id="settings-title" tabIndex={-1}>
            Settings
          </h1>
          <p>
            Every control on this page changes the current renderer session immediately. Nothing is
            persisted, and no project, Codex, Studio, or daemon configuration is modified.
          </p>
        </div>
        <StatusBadge label="Session only" tone="unknown" />
      </header>

      <div className="inline-notice" role="status">
        <strong>Preferences reset when the app closes</strong>
        <span>
          This renderer does not expose filesystem, environment, or generic storage access.
        </span>
      </div>

      <div className="settings-grid">
        <fieldset className="settings-card">
          <legend>Appearance</legend>
          <p>Choose the active color theme and interface spacing.</p>

          <div className="setting-group">
            <span className="setting-group__label">Theme</span>
            <div className="segmented-control">
              {(["dark", "light"] as const).map((theme: Theme) => (
                <label key={theme}>
                  <input
                    type="radio"
                    name="theme"
                    value={theme}
                    checked={preferences.theme === theme}
                    onChange={() => onChange({ theme })}
                  />
                  <span>{theme === "dark" ? "Dark" : "Light"}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="setting-group">
            <span className="setting-group__label">Density</span>
            <div className="segmented-control">
              {(["comfortable", "compact"] as const).map((density: Density) => (
                <label key={density}>
                  <input
                    type="radio"
                    name="density"
                    value={density}
                    checked={preferences.density === density}
                    onChange={() => onChange({ density })}
                  />
                  <span>{density === "comfortable" ? "Comfortable" : "Compact"}</span>
                </label>
              ))}
            </div>
          </div>
        </fieldset>

        <fieldset className="settings-card">
          <legend>Reading</legend>
          <p>Adjust motion and bounded plain-text activity presentation.</p>

          <label className="toggle-row">
            <span>
              <strong>Reduce motion</strong>
              <small>Removes interface transitions in addition to the system preference.</small>
            </span>
            <input
              type="checkbox"
              checked={preferences.reduceMotion}
              onChange={(event) => onChange({ reduceMotion: event.currentTarget.checked })}
            />
          </label>

          <label className="toggle-row">
            <span>
              <strong>Wrap activity text</strong>
              <small>Wrap long plain-text records instead of scrolling each record.</small>
            </span>
            <input
              type="checkbox"
              checked={preferences.wrapTimeline}
              onChange={(event) => onChange({ wrapTimeline: event.currentTarget.checked })}
            />
          </label>

          <label className="toggle-row">
            <span>
              <strong>Show timestamps</strong>
              <small>Display localized timestamps in Agent and Activity records.</small>
            </span>
            <input
              type="checkbox"
              checked={preferences.showTimestamps}
              onChange={(event) => onChange({ showTimestamps: event.currentTarget.checked })}
            />
          </label>
        </fieldset>
      </div>

      <section className="section-block" aria-labelledby="security-settings-title">
        <div className="section-heading">
          <div>
            <p className="section-kicker">Read-only policy</p>
            <h2 id="security-settings-title">Runtime boundaries</h2>
          </div>
          <StatusBadge label="Not configurable here" tone="blocked" />
        </div>
        <dl className="boundary-list">
          <div>
            <dt>Prompt execution</dt>
            <dd>Blocked · CODEX_RESTRICTED_READ_UNAVAILABLE</dd>
          </div>
          <div>
            <dt>Renderer network</dt>
            <dd>Unavailable by local content security policy</dd>
          </div>
          <div>
            <dt>Control daemon settings</dt>
            <dd>Unavailable; no validated bridge is connected</dd>
          </div>
          <div>
            <dt>Credential settings</dt>
            <dd>Not exposed to the renderer</dd>
          </div>
        </dl>
      </section>
    </section>
  );
}
