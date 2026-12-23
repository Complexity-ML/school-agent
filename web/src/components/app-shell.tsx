import type { ReactNode } from "react";
import type { User } from "@/api";
import { AppSidebar, type Section } from "@/components/app-sidebar";
import { ThemeToggle } from "@/components/theme-toggle";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";

/** Mise en page des écrans hors canevas : barre latérale, en-tête, contenu. */
export function AppShell({
  user,
  section,
  title,
  actions,
  onLogout,
  children,
}: {
  user: User;
  section: Section;
  title: string;
  actions?: ReactNode;
  onLogout: () => void;
  children: ReactNode;
}) {
  return (
    <SidebarProvider>
      <AppSidebar user={user} active={section} onLogout={onLogout} />
      <SidebarInset>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
          <h1 className="text-base font-semibold">{title}</h1>
          <div className="ml-auto flex items-center gap-2">
            {actions}
            <ThemeToggle />
          </div>
        </header>
        <div className="flex flex-1 flex-col gap-6 p-4 md:p-6">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
