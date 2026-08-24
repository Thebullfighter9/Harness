export type Theme = "dark" | "light";
export type Density = "comfortable" | "compact";

export interface SessionPreferences {
  readonly theme: Theme;
  readonly density: Density;
  readonly reduceMotion: boolean;
  readonly wrapTimeline: boolean;
  readonly showTimestamps: boolean;
}
