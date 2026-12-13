import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { NAV_GROUPS, SETTINGS_ITEM, type NavItem } from "@/components/shell/nav-items";
import { SignOutForm } from "@/components/shell/sign-out-form";

export const metadata: Metadata = { title: "More" };

function MoreRow({ item: { href, label, icon: Icon } }: { item: NavItem }) {
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-[3.25rem] items-center gap-3 px-4 text-base font-medium text-fg transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
      >
        <span className="grid size-8 place-items-center rounded-[0.5rem] bg-sunken text-fg-2">
          <Icon className="size-[1.125rem]" aria-hidden="true" strokeWidth={1.9} />
        </span>
        <span className="flex-1">{label}</span>
        <ChevronRight className="size-[1.125rem] text-fg-muted" aria-hidden="true" />
      </Link>
    </li>
  );
}

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" />
      {/* max-w-xl: on desktop this duplicates the sidebar, so keep rows a readable length. */}
      <nav aria-label="More" className="flex max-w-xl flex-col gap-5">
        {[...NAV_GROUPS, { label: "App", items: [SETTINGS_ITEM] }].map((group) => (
          <section key={group.label} aria-labelledby={`more-group-${group.label}`}>
            <h2 id={`more-group-${group.label}`} className="mb-2 px-1 text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">
              {group.label}
            </h2>
            <ul className="surface divide-y divide-line overflow-hidden">
              {group.items.map((item) => (
                <MoreRow key={item.href} item={item} />
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <SignOutForm className="mt-6 max-w-xl" />
    </>
  );
}
