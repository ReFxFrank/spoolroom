/** Whether this device shows spools in 3D. Kept on the device: an old phone may want the drawings, a new one not. */

/** "off" keeps the drawn pictures; "force" shows 3D even in a browser driven by a test, where it is off. */
const KEY = "spoolroom.3d";
/** On the window, when the choice changes. */
export const STUDIO_CHOICE_EVENT = "spoolroom:3d";

function stored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    // Storage can be blocked: the usual rules then.
    return null;
  }
}

/** The browser has what 3D needs. Whether its graphics chip is up to it shows once it draws. */
export function studioPossible(): boolean {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof ImageBitmapRenderingContext !== "undefined" && "customElements" in window;
}

export const studioForced = (): boolean => stored() === "force";

/** What the switch in Settings shows. */
export const studioChosen = (): boolean => stored() !== "off";

export const studioWanted = (): boolean => studioPossible() && (studioForced() || (studioChosen() && !navigator.webdriver));

export function chooseStudio(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // Then it holds until the page is closed.
  }
  window.dispatchEvent(new Event(STUDIO_CHOICE_EVENT));
}
