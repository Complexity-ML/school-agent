import { useState } from "react";
import { ChevronsUpDownIcon, PlugIcon, FolderKanbanIcon, KeyRoundIcon, LogOutIcon, MonitorIcon, MoonIcon, ServerIcon, ShieldIcon, SunIcon, UsersIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { api, type User } from "@/api";
import { PasswordDialog } from "@/components/password-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";

export type Section = "projects" | "services" | "teams" | "connectors" | "admin";

const NAV: { id: Section; label: string; href: string; icon: typeof FolderKanbanIcon }[] = [
  { id: "projects", label: "Mes projets", href: "#/", icon: FolderKanbanIcon },
  { id: "services", label: "Services", href: "#/services", icon: ServerIcon },
  { id: "connectors", label: "Connecteurs", href: "#/connectors", icon: PlugIcon },
  { id: "teams", label: "Équipes", href: "#/teams", icon: UsersIcon },
];

export function AppSidebar({ user, active, onLogout }: { user: User; active: Section; onLogout: () => void }) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <a href="#/">
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary font-heading text-base font-bold text-sidebar-primary-foreground">
                  P
                </div>
                <div className="grid flex-1 text-left leading-tight">
                  <span className="truncate font-semibold">School Agent</span>
                  <span className="truncate text-xs text-muted-foreground">Infra, workflows et agents</span>
                </div>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Espace de travail</SidebarGroupLabel>
          <SidebarMenu>
            {NAV.map((n) => (
              <SidebarMenuItem key={n.id}>
                <SidebarMenuButton asChild isActive={active === n.id} tooltip={n.label}>
                  <a href={n.href}>
                    <n.icon />
                    <span>{n.label}</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
        {user.isAdmin && (
          <SidebarGroup>
            <SidebarGroupLabel>Administration</SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={active === "admin"} tooltip="Comptes">
                  <a href="#/admin">
                    <ShieldIcon />
                    <span>Comptes</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} onLogout={onLogout} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function NavUser({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { isMobile } = useSidebar();
  const { theme, setTheme } = useTheme();
  const [password, setPassword] = useState(false);
  const initial = user.email.slice(0, 1).toUpperCase();
  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
                <Avatar className="size-8 rounded-lg">
                  <AvatarFallback className="rounded-lg">{initial}</AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{user.email}</span>
                  <span className="truncate text-xs text-muted-foreground">{user.isAdmin ? "Administrateur" : "Membre"}</span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-56 rounded-lg" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
              <DropdownMenuLabel className="font-normal">
                <div className="grid text-sm leading-tight">
                  <span className="truncate font-medium">{user.email}</span>
                  <span className="truncate text-xs text-muted-foreground">{user.isAdmin ? "Administrateur de l'instance" : "Membre"}</span>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => setPassword(true)}>
                  <KeyRoundIcon />
                  Changer le mot de passe
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <SunIcon />
                    Thème
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
                      <DropdownMenuRadioItem value="light">
                        <SunIcon /> Clair
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="dark">
                        <MoonIcon /> Sombre
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="system">
                        <MonitorIcon /> Système
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={async () => {
                  await api.logout().catch(() => undefined);
                  onLogout();
                }}
              >
                <LogOutIcon />
                Se déconnecter
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
      <PasswordDialog open={password} onOpenChange={setPassword} />
    </>
  );
}
