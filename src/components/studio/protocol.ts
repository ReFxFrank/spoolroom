/** What the page and the studio's worker say to each other. */
import type { Glide, Pack } from "./scene";
import type { Pose, Room } from "./stage";

export type ToWorker =
  | ({ t: "room"; force: boolean } & Room)
  /** A new view, or a new scene for one. `from`: an opening. */
  | { t: "scene"; id: number; to: Pack; glide?: Glide; from?: Pack }
  | { t: "pose"; id: number; aim: Pose; jump: boolean }
  | { t: "size"; id: number; w: number; h: number; rough: number; dense: number }
  | { t: "see"; id: number; on: boolean }
  | { t: "label"; id: number; label: ImageBitmap | null }
  | { t: "got"; ids: number[] }
  | { t: "drop"; id: number };

export type FromWorker =
  | { t: "pictures"; pictures: { id: number; picture: ImageBitmap }[] }
  /** The graphics chip was taken away: what was drawn is gone, new pictures follow. */
  | { t: "blank" }
  /** No 3D on this device. */
  | { t: "off"; why: string };
