import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, useId } from "react";
import { NAV_GROUPS, SETTINGS_ITEM, type NavItem } from "@/components/shell/nav-items";
import { SignOutForm } from "@/components/shell/sign-out-form";
import { PageHeader } from "@/components/ui/page-header";
import { Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { loadMenuFacts } from "./_lib/load-menu-facts";
import { menuStatus, type MenuStatus } from "./_lib/menu-status";

export const metadata: Metadata = { title: "More" };

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" />
      {/* The same rows without their status first: nothing jumps when it arrives. */}
      <Suspense fallback={<MoreNav />}>
        <MoreNavNow />
      </Suspense>
      <SignOutForm className="more-out" />
    </>
  );
}

async function MoreNavNow() {
  await requireSession();
  await connection();
  return <MoreNav status={menuStatus(loadMenuFacts(getDb()))} />;
}

function MoreNav({ status = {} }: { status?: Readonly<Record<string, MenuStatus>> }) {
  return (
    <nav aria-label="More" className="more">
      {[...NAV_GROUPS, { label: "App", items: [SETTINGS_ITEM] }].map((group) => (
        <Section key={group.label} title={group.label}>
          <Rows closed>
            {group.items.map((item) => (
              <MoreRow key={item.href} item={item} status={status[item.href]} />
            ))}
          </Rows>
        </Section>
      ))}
    </nav>
  );
}

function MoreRow({ item: { href, label, icon: Icon }, status }: { item: NavItem; status?: MenuStatus }) {
  const id = useId();
  return (
    <li>
      {/* The status describes the link and is no part of its name. */}
      <Link href={href} className="row-main" aria-describedby={status ? id : undefined}>
        <Icon className="more-icon" aria-hidden="true" strokeWidth={1.8} />
        <span className="more-text">
          <span className="more-label">{label}</span>
          {status ? (
            <span id={id} className="more-status" data-hot={status.hot || undefined} aria-hidden="true">
              {status.text}
            </span>
          ) : null}
        </span>
        <ChevronRight className="row-chevron" aria-hidden="true" />
      </Link>
    </li>
  );
}
