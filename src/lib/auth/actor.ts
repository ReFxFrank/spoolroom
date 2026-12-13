// Who is signed in. Pure types and helpers (no runtime imports), safe for client components.

/** The owner (the one account from /setup) or a household member who joined through an invite. */
export type Actor = { kind: "owner" } | { kind: "member"; memberId: number; displayName: string };

export const OWNER_ACTOR: Actor = Object.freeze({ kind: "owner" }) as Actor;

/** True for the owner. A missing actor (a test double without one) is not the owner. */
export function isOwnerActor(actor: Actor | null | undefined): boolean {
  return actor?.kind === "owner";
}

/**
 * The value written to attribution columns (`created_by_member_id`) and auth rows (`member_id`):
 * the member's id, or null for the owner. A missing actor counts as the owner, the only person who
 * existed before household members.
 */
export function actorMemberId(actor: Actor | null | undefined): number | null {
  return actor?.kind === "member" ? actor.memberId : null;
}

/** Default text for owner-only controls a member sees instead of the control itself. */
export function askOwnerText(ownerName: string, what = "change this"): string {
  const name = ownerName.trim();
  return !name || name.toLowerCase() === "owner" ? `Only the owner can ${what}.` : `Ask ${name} to ${what}.`;
}
