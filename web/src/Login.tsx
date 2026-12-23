import { useState } from "react";
import { api, type Me } from "@/api";
import { ThemeToggle } from "@/components/theme-toggle";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";

/** Écran de connexion : email + mot de passe, Google, GitHub. */
export function Login({ me, onDone }: { me: Me; onDone: () => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => new URLSearchParams(location.search).get("auth_error"));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") await api.login(email, password);
      else await api.signup(email, password, invite || undefined);
      onDone();
    } catch (e) {
      setError(t(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const { google, github } = me.providers;
  const login = mode === "login";
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
      <div className="absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="flex w-full max-w-sm flex-col gap-6">
        <a href="#/" className="flex items-center gap-2 self-center font-semibold">
          <img src="/logo.svg" alt="" className="size-9" />
          School Agent
        </a>
        <Card>
          <CardHeader className="text-center">
            <CardTitle className="text-xl">{login ? t("Connexion") : t("Créer un compte")}</CardTitle>
            <CardDescription>{t("Programmez votre agent Minecraft avec des cartes.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <FieldGroup>
                {(google || github) && (
                  <>
                    <Field>
                      {google && (
                        <Button variant="outline" type="button" asChild>
                          <a href="/auth/google">{t("Continuer avec Google")}</a>
                        </Button>
                      )}
                      {github && (
                        <Button variant="outline" type="button" asChild>
                          <a href="/auth/github">{t("Continuer avec GitHub")}</a>
                        </Button>
                      )}
                    </Field>
                    <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">{t("ou avec votre email")}</FieldSeparator>
                  </>
                )}
                {error && (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                <Field>
                  <FieldLabel htmlFor="email">{t("Email")}</FieldLabel>
                  <Input id="email" type="email" required autoComplete="email" placeholder={t("vous@exemple.fr")} value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="password">{t("Mot de passe")}</FieldLabel>
                  <Input
                    id="password"
                    type="password"
                    required
                    minLength={8}
                    autoComplete={login ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  {!login && <FieldDescription>{t("8 caractères minimum.")}</FieldDescription>}
                </Field>
                {!login && me.inviteRequired && (
                  <Field>
                    <FieldLabel htmlFor="invite">{t("Code d'invitation")}</FieldLabel>
                    <Input id="invite" required autoComplete="off" value={invite} onChange={(e) => setInvite(e.target.value)} />
                  </Field>
                )}
                <Field>
                  <Button type="submit" disabled={busy}>
                    {login ? t("Se connecter") : t("Créer mon compte")}
                  </Button>
                  <FieldDescription className="text-center">
                    {login ? t("Pas encore de compte ? ") : t("Vous avez déjà un compte ? ")}
                    <a
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        setError(null);
                        setMode(login ? "signup" : "login");
                      }}
                    >
                      {login ? t("Créer un compte") : t("Se connecter")}
                    </a>
                  </FieldDescription>
                </Field>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
