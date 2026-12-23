import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import "@xyflow/react/dist/style.css";
import "./index.css";
import "./styles.css";
import { api, type Me } from "./api";
import { Services } from "./Services";
import { Login } from "./Login";
import { Editor } from "./Editor";
import { ProjectsPage } from "./pages/Projects";
import { ConnectorsPage } from "./pages/Connectors";
import { TeamsPage } from "./pages/Teams";
import { AdminPage } from "./pages/Admin";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { t } from "@/i18n";

function useHashRoute() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const h = () => setHash(location.hash);
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);
  return hash;
}

function App() {
  const hash = useHashRoute();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () =>
    api
      .me()
      .then((m) => {
        setMe(m);
        setError(null);
        // Retire ?auth_error=… de l'adresse une fois connecté.
        if (m.user && location.search) history.replaceState(null, "", location.pathname + location.hash);
      })
      .catch((e) => setError(String(e)));
  useEffect(() => {
    refresh();
    const out = () => refresh();
    addEventListener("school-agent:logout", out);
    return () => removeEventListener("school-agent:logout", out);
  }, []);
  if (error)
    return (
      <div className="mx-auto max-w-md p-10">
        <Alert variant="destructive">
          <AlertTitle>{t("Serveur injoignable")}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </div>
    );
  if (!me) return null;
  if (!me.user) return <Login me={me} onDone={refresh} />;
  const user = me.user;
  // « environments » : ancienne adresse de la page Services.
  const env = hash.match(/^#\/(?:services|environments)(?:\/([0-9a-f-]{36}))?$/);
  if (env) return <Services user={user} projectId={env[1]} onLogout={refresh} />;
  const m = hash.match(/^#\/p\/([0-9a-f-]{36})/);
  if (m) return <Editor key={m[1]} projectId={m[1]} />;
  if (hash === "#/connectors") return <ConnectorsPage user={user} onLogout={refresh} />;
  if (hash.startsWith("#/teams")) return <TeamsPage user={user} onLogout={refresh} />;
  if (hash.startsWith("#/admin") && user.isAdmin) return <AdminPage user={user} onLogout={refresh} />;
  return <ProjectsPage user={user} onLogout={refresh} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <TooltipProvider>
        <App />
        <Toaster richColors position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);
